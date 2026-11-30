import crypto from "node:crypto";
import fs from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
function loadEnv(source) {
  for (const line of source.split(/\r?\n/)) {
    const entry = line.trim();
    if (!entry || entry.startsWith("#")) continue;
    const separator = entry.indexOf("=");
    if (separator < 1) continue;
    const name = entry.slice(0, separator).trim();
    let value = entry.slice(separator + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    )
      value = value.slice(1, -1);
    if (process.env[name] === undefined) process.env[name] = value;
  }
}
try {
  loadEnv(await fs.readFile(path.join(here, ".env"), "utf8"));
} catch (error) {
  if (error.code !== "ENOENT") throw error;
}

const port = Number(process.env.PORT || 4255);
const keyId = process.env.RAZORPAY_KEY_ID || "";
const keySecret = process.env.RAZORPAY_KEY_SECRET || "";
const webhookSecret = process.env.RAZORPAY_WEBHOOK_SECRET || "";
const production = process.env.NODE_ENV === "production";
const configured = Boolean(keyId && keySecret);
const configuredDataDir = process.env.APP_SUTRA_DATA_DIR;
if (production && !configuredDataDir) {
  throw new Error(
    "Set APP_SUTRA_DATA_DIR to a persistent directory outside the website root in production.",
  );
}
const allowedOrigins = new Set([
  "https://appsutra-pi.vercel.app",
  "http://localhost:5500",
  "http://127.0.0.1:5500",
  "http://localhost:5501",
  "http://127.0.0.1:5501",
  ...(process.env.FRONTEND_ORIGINS || "")
    .split(",")
    .map((origin) => origin.trim().replace(/\/$/, ""))
    .filter(Boolean),
]);
const localDataRoot =
  process.env.LOCALAPPDATA || process.env.APPDATA || os.tmpdir();
const storageDirectory = configuredDataDir
  ? path.resolve(configuredDataDir)
  : path.join(localDataRoot, "App Sutra", "payment-backend");
await fs.mkdir(storageDirectory, { recursive: true });
const storagePath = path.join(storageDirectory, "payment-records.json");
const legacyStoragePath = path.join(here, "data", "payment-records.json");
const maximumBodyBytes = 32 * 1024;

let store = { orders: {}, webhookEvents: [] };
let loadedLegacyStore = false;
try {
  const saved = JSON.parse(await fs.readFile(storagePath, "utf8"));
  if (saved && typeof saved === "object") {
    store.orders =
      saved.orders && typeof saved.orders === "object" ? saved.orders : {};
    store.webhookEvents = Array.isArray(saved.webhookEvents)
      ? saved.webhookEvents
      : [];
  }
} catch (error) {
  if (error.code !== "ENOENT")
    throw new Error(`Could not read payment records: ${error.message}`);
  try {
    const legacySaved = JSON.parse(
      await fs.readFile(legacyStoragePath, "utf8"),
    );
    if (legacySaved && typeof legacySaved === "object") {
      store.orders =
        legacySaved.orders && typeof legacySaved.orders === "object"
          ? legacySaved.orders
          : {};
      store.webhookEvents = Array.isArray(legacySaved.webhookEvents)
        ? legacySaved.webhookEvents
        : [];
      loadedLegacyStore = true;
    }
  } catch (legacyError) {
    if (legacyError.code !== "ENOENT")
      throw new Error(
        `Could not read legacy payment records: ${legacyError.message}`,
      );
  }
}
let writeQueue = Promise.resolve();
function persistStore() {
  writeQueue = writeQueue.then(async () => {
    const temporaryPath = `${storagePath}.tmp`;
    await fs.writeFile(temporaryPath, JSON.stringify(store, null, 2), {
      mode: 0o600,
    });
    await fs.rename(temporaryPath, storagePath);
  });
  return writeQueue;
}
if (loadedLegacyStore) await persistStore();

function sendJson(response, status, data) {
  const body = JSON.stringify(data);
  response.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(body),
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "no-referrer",
    "X-Frame-Options": "DENY",
  });
  response.end(body);
}
function readBody(request, limit = maximumBodyBytes) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    request.on("data", (chunk) => {
      size += chunk.length;
      if (size > limit) {
        reject(
          Object.assign(new Error("Request body is too large."), {
            status: 413,
          }),
        );
        request.destroy();
        return;
      }
      chunks.push(chunk);
    });
    request.on("end", () => resolve(Buffer.concat(chunks)));
    request.on("error", reject);
  });
}
function safeSignatureEqual(expected, received) {
  if (typeof received !== "string" || !/^[a-f0-9]{64}$/i.test(received))
    return false;
  const expectedBuffer = Buffer.from(expected, "hex");
  const receivedBuffer = Buffer.from(received, "hex");
  return (
    expectedBuffer.length === receivedBuffer.length &&
    crypto.timingSafeEqual(expectedBuffer, receivedBuffer)
  );
}
const rateBuckets = new Map();
function checkRateLimit(request) {
  const now = Date.now();
  const address = request.socket.remoteAddress || "unknown";
  const bucket = rateBuckets.get(address);
  if (!bucket || now - bucket.start >= 60_000) {
    rateBuckets.set(address, { start: now, count: 1 });
    return true;
  }
  bucket.count += 1;
  return bucket.count <= 20;
}
async function razorpayRequest(resource, method = "GET", payload) {
  const credentials = Buffer.from(`${keyId}:${keySecret}`).toString("base64");
  const response = await fetch(`https://api.razorpay.com/v1/${resource}`, {
    method,
    headers: {
      Authorization: `Basic ${credentials}`,
      Accept: "application/json",
      ...(payload ? { "Content-Type": "application/json" } : {}),
    },
    ...(payload ? { body: JSON.stringify(payload) } : {}),
    signal: AbortSignal.timeout(15_000),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    const error = new Error(
      `Razorpay API request failed with status ${response.status}.`,
    );
    error.status = response.status;
    throw error;
  }
  return data;
}

async function handle(request, response) {
  const origin = request.headers.origin;
  if (
    origin &&
    !allowedOrigins.has(origin) &&
    !(origin === "null" && !production)
  ) {
    return sendJson(response, 403, { error: "Origin not allowed." });
  }
  if (origin) {
    response.setHeader("Access-Control-Allow-Origin", origin);
    response.setHeader("Vary", "Origin");
  }
  response.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
  response.setHeader(
    "Access-Control-Allow-Headers",
    "Content-Type, X-App-Sutra-Order-Proof, X-App-Sutra-Proof-Expires, X-Razorpay-Signature",
  );
  if (request.method === "OPTIONS") {
    response.writeHead(204);
    return response.end();
  }

  const url = new URL(
    request.url,
    `http://${request.headers.host || "localhost"}`,
  );
  if (request.method === "GET" && url.pathname === "/api/health") {
    return sendJson(response, 200, { ok: true, gatewayConfigured: configured });
  }
  if (request.method === "GET" && url.pathname === "/api/razorpay/config") {
    if (!configured)
      return sendJson(response, 503, {
        configured: false,
        error: "Razorpay keys are missing from backend/.env.",
      });
    return sendJson(response, 200, {
      configured: true,
      keyId,
      currency: "INR",
    });
  }

  const statusMatch = url.pathname.match(
    /^\/api\/razorpay\/orders\/([^/]+)\/status$/,
  );
  if (statusMatch && request.method === "GET") {
    if (!configured)
      return sendJson(response, 503, {
        error: "Razorpay keys are missing from backend/.env.",
      });
    let orderId;
    try {
      orderId = decodeURIComponent(statusMatch[1]);
    } catch {
      return sendJson(response, 400, { error: "Invalid order ID." });
    }
    const record = store.orders[orderId];
    if (!record) return sendJson(response, 404, { error: "Order not found." });
    const order = await razorpayRequest(
      `orders/${encodeURIComponent(orderId)}`,
    );
    if (order.amount !== record.amount || order.currency !== record.currency) {
      return sendJson(response, 400, { error: "Order details do not match." });
    }
    const paid = order.status === "paid" && order.amount_paid === record.amount;
    if (paid) {
      record.status = "captured";
      record.capturedAt ||= new Date().toISOString();
      await persistStore();
    }
    return sendJson(response, 200, {
      paid,
      status: paid ? "captured" : order.status,
      message: paid
        ? "Payment received and verified. Thank you!"
        : "We could not confirm a completed payment for this order yet.",
    });
  }
  if (url.pathname === "/api/razorpay/webhook" && request.method === "POST") {
    if (!webhookSecret)
      return sendJson(response, 503, {
        error: "Webhook secret is not configured.",
      });
    const rawBody = await readBody(request, 1_048_576);
    const signature = request.headers["x-razorpay-signature"] || "";
    const expected = crypto
      .createHmac("sha256", webhookSecret)
      .update(rawBody)
      .digest("hex");
    if (!safeSignatureEqual(expected, signature))
      return sendJson(response, 400, { error: "Invalid webhook signature." });

    let event;
    try {
      event = JSON.parse(rawBody.toString("utf8"));
    } catch {
      return sendJson(response, 400, { error: "Invalid JSON payload." });
    }
    const eventId = request.headers["x-razorpay-event-id"];
    if (eventId && store.webhookEvents.includes(eventId))
      return sendJson(response, 200, { received: true, duplicate: true });
    const payment = event.payload?.payment?.entity;
    const order = event.payload?.order?.entity;
    const orderId = payment?.order_id || order?.id;
    const record = orderId ? store.orders[orderId] : null;
    if (
      record &&
      (event.event === "payment.captured" || event.event === "order.paid")
    ) {
      const amountMatches = payment
        ? payment.amount === record.amount &&
          payment.currency === record.currency
        : order?.amount_paid === record.amount &&
          order?.currency === record.currency &&
          order?.amount_due === 0;
      if (amountMatches) {
        record.status = "captured";
        if (payment?.id) record.paymentId = payment.id;
        record.capturedAt = new Date().toISOString();
      }
    }
    if (eventId) store.webhookEvents.push(eventId);
    if (store.webhookEvents.length > 1000)
      store.webhookEvents = store.webhookEvents.slice(-1000);
    await persistStore();
    return sendJson(response, 200, { received: true });
  }

  if (url.pathname === "/api/razorpay/orders" && request.method === "POST") {
    if (!checkRateLimit(request))
      return sendJson(response, 429, {
        error: "Too many payment attempts. Please wait and try again.",
      });
    if (!configured)
      return sendJson(response, 503, {
        error:
          "Payment gateway is not configured. Add Razorpay test keys to backend/.env.",
      });
    const rawBody = await readBody(request);
    let body;
    try {
      body = JSON.parse(rawBody.toString("utf8"));
    } catch {
      return sendJson(response, 400, {
        error: "Request body must be valid JSON.",
      });
    }
    const amount = Number(body?.amount);
    if (
      !Number.isFinite(amount) ||
      amount < 500 ||
      amount > 1_000_000 ||
      Math.round(amount * 100) !== amount * 100
    ) {
      return sendJson(response, 400, {
        error:
          "Amount must be between ₹500 and ₹10,00,000, with up to two decimal places.",
      });
    }
    const receipt = `as_${crypto.randomUUID().replaceAll("-", "").slice(0, 24)}`;
    const order = await razorpayRequest("orders", "POST", {
      amount: Math.round(amount * 100),
      currency: "INR",
      receipt,
      notes: { merchant: "App Sutra" },
    });
    store.orders[order.id] = {
      orderId: order.id,
      amount: order.amount,
      currency: order.currency,
      status: "created",
      createdAt: new Date().toISOString(),
    };
    await persistStore();
    return sendJson(response, 201, {
      orderId: order.id,
      amount: order.amount,
      currency: order.currency,
    });
  }

  if (url.pathname === "/api/razorpay/verify" && request.method === "POST") {
    if (!checkRateLimit(request))
      return sendJson(response, 429, {
        verified: false,
        error: "Too many payment attempts. Please wait and try again.",
      });
    if (!configured)
      return sendJson(response, 503, {
        verified: false,
        error: "Razorpay keys are missing from backend/.env.",
      });
    const rawBody = await readBody(request);
    let body;
    try {
      body = JSON.parse(rawBody.toString("utf8"));
    } catch {
      return sendJson(response, 400, {
        verified: false,
        error: "Request body must be valid JSON.",
      });
    }
    const orderId = body?.razorpay_order_id;
    const paymentId = body?.razorpay_payment_id;
    const signature = body?.razorpay_signature;
    if (
      ![orderId, paymentId, signature].every(
        (value) =>
          typeof value === "string" && value.length > 0 && value.length <= 128,
      )
    ) {
      return sendJson(response, 400, {
        verified: false,
        error: "Payment verification details are incomplete.",
      });
    }
    const record = store.orders[orderId];
    if (!record)
      return sendJson(response, 404, {
        verified: false,
        error: "This order was not created by this App Sutra server.",
      });
    const expected = crypto
      .createHmac("sha256", keySecret)
      .update(`${record.orderId}|${paymentId}`)
      .digest("hex");
    if (!safeSignatureEqual(expected, signature))
      return sendJson(response, 400, {
        verified: false,
        error: "Razorpay payment signature could not be verified.",
      });
    const payment = await razorpayRequest(
      `payments/${encodeURIComponent(paymentId)}`,
    );
    if (
      payment.order_id !== record.orderId ||
      payment.amount !== record.amount ||
      payment.currency !== record.currency
    ) {
      return sendJson(response, 400, {
        verified: false,
        error: "Payment details do not match the original order.",
      });
    }
    record.paymentId = paymentId;
    record.status = payment.status;
    record.verifiedAt = new Date().toISOString();
    await persistStore();
    if (payment.status !== "captured") {
      return sendJson(response, 202, {
        verified: true,
        paid: false,
        status: payment.status,
        message: "Payment was verified and is awaiting capture confirmation.",
      });
    }
    return sendJson(response, 200, {
      verified: true,
      paid: true,
      status: payment.status,
      message: "Payment received and verified. Thank you!",
    });
  }

  return sendJson(response, 404, { error: "API endpoint not found." });
}

const server = http.createServer((request, response) => {
  handle(request, response).catch((error) => {
    console.error("Payment API request failed:", error.message);
    if (!response.headersSent)
      sendJson(response, error.status === 413 ? 413 : 502, {
        error:
          error.status === 413
            ? "Request body is too large."
            : "Payment service is temporarily unavailable. Please try again or use UPI.",
      });
    else response.destroy();
  });
});
server.listen(port, () => {
  console.log(
    `App Sutra payment API listening on port ${port} (${configured ? "Razorpay configured" : "Razorpay keys missing"}).`,
  );
  if (production && !webhookSecret)
    console.warn(
      "RAZORPAY_WEBHOOK_SECRET is unset; webhook payment updates are disabled.",
    );
});
