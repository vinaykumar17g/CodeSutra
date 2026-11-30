import crypto from "node:crypto";

const KEY_ID = process.env.RAZORPAY_KEY_ID || "";
const KEY_SECRET = process.env.RAZORPAY_KEY_SECRET || "";
const WEBHOOK_SECRET = process.env.RAZORPAY_WEBHOOK_SECRET || "";
const rateBuckets = new Map();
const MAX_AMOUNT_RUPEES = 1_000_000;

function response(request, status, data, extraHeaders = {}) {
  const headers = new Headers({
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "no-referrer",
    "X-Frame-Options": "DENY",
    ...extraHeaders,
  });
  const origin = request.headers.get("origin");
  if (origin) {
    headers.set("Access-Control-Allow-Origin", origin);
    headers.set("Vary", "Origin");
  }
  return new Response(JSON.stringify(data), { status, headers });
}

function corsError(request) {
  const origin = request.headers.get("origin");
  if (!origin) return null;
  const requestOrigin = new URL(request.url).origin;
  const allowed = new Set([
    "https://appsutra-pi.vercel.app",
    "http://localhost:5500",
    "http://127.0.0.1:5500",
    "http://localhost:5501",
    "http://127.0.0.1:5501",
    ...(process.env.FRONTEND_ORIGINS || "").split(",").map((item) => item.trim().replace(/\/$/, "")).filter(Boolean),
  ]);
  if (origin === requestOrigin || allowed.has(origin) || (origin === "null" && process.env.NODE_ENV !== "production")) return null;
  return response(request, 403, { error: "Origin not allowed." });
}

export function withApi(handler) {
  return async function handle(request) {
    const blocked = corsError(request);
    if (blocked) return blocked;
    if (request.method === "OPTIONS") {
      const headers = new Headers({
        "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
        "Access-Control-Allow-Headers": "Content-Type, X-App-Sutra-Order-Proof, X-Razorpay-Signature",
        "Access-Control-Max-Age": "600",
      });
      const origin = request.headers.get("origin");
      if (origin) {
        headers.set("Access-Control-Allow-Origin", origin);
        headers.set("Vary", "Origin");
      }
      return new Response(null, { status: 204, headers });
    }
    try {
      return await handler(request);
    } catch (error) {
      console.error("App Sutra Razorpay API error:", error.message);
      return response(request, error.status || 502, {
        error: error.status && error.status < 500
          ? error.message
          : "Payment service is temporarily unavailable. Please try again or use UPI.",
      });
    }
  };
}

function requireKeys(request) {
  if (!KEY_ID || !KEY_SECRET) return response(request, 503, { error: "Razorpay API keys are missing from Vercel environment variables." });
  return null;
}

function checkRateLimit(request) {
  const forwardedFor = request.headers.get("x-forwarded-for") || "unknown";
  const address = forwardedFor.split(",")[0].trim();
  const now = Date.now();
  const bucket = rateBuckets.get(address);
  if (!bucket || now - bucket.start >= 60_000) {
    rateBuckets.set(address, { start: now, count: 1 });
    return true;
  }
  bucket.count += 1;
  return bucket.count <= 20;
}

async function readJson(request) {
  try { return await request.json(); } catch {
    const error = new Error("Request body must be valid JSON.");
    error.status = 400;
    throw error;
  }
}

async function razorpayRequest(resource, method = "GET", payload) {
  const unavailable = !KEY_ID || !KEY_SECRET;
  if (unavailable) {
    const error = new Error("Razorpay API keys are missing from Vercel environment variables.");
    error.status = 503;
    throw error;
  }
  const auth = Buffer.from(`${KEY_ID}:${KEY_SECRET}`).toString("base64");
  const result = await fetch(`https://api.razorpay.com/v1/${resource}`, {
    method,
    headers: {
      Authorization: `Basic ${auth}`,
      Accept: "application/json",
      ...(payload ? { "Content-Type": "application/json" } : {}),
    },
    ...(payload ? { body: JSON.stringify(payload) } : {}),
    signal: AbortSignal.timeout(15_000),
  });
  const data = await result.json().catch(() => ({}));
  if (!result.ok) {
    const error = new Error(`Razorpay rejected the request (${result.status}).`);
    error.status = result.status >= 400 && result.status < 500 ? 400 : 502;
    throw error;
  }
  return data;
}

function hmac(value, secret = KEY_SECRET) {
  return crypto.createHmac("sha256", secret).update(value).digest("hex");
}
function matchesSignature(expected, supplied) {
  if (typeof supplied !== "string" || !/^[a-f0-9]{64}$/i.test(supplied)) return false;
  const expectedBytes = Buffer.from(expected, "hex");
  const suppliedBytes = Buffer.from(supplied, "hex");
  return expectedBytes.length === suppliedBytes.length && crypto.timingSafeEqual(expectedBytes, suppliedBytes);
}
function createOrderProof(orderId, amount, currency, expiresAt) {
  return hmac(`${orderId}|${amount}|${currency}|${expiresAt}`);
}
function isValidOrderProof(orderId, amount, currency, expiresAt, suppliedProof) {
  const expiry = Number(expiresAt);
  if (!Number.isFinite(expiry) || expiry < Date.now() || expiry > Date.now() + 25 * 60 * 60 * 1000) return false;
  return matchesSignature(createOrderProof(orderId, amount, currency, expiry), suppliedProof);
}

export const health = withApi(async (request) => response(request, 200, {
  ok: true,
  gatewayConfigured: Boolean(KEY_ID && KEY_SECRET),
}));

export const config = withApi(async (request) => {
  const missing = requireKeys(request);
  if (missing) return missing;
  return response(request, 200, { configured: true, keyId: KEY_ID, currency: "INR" });
});

export const createOrder = withApi(async (request) => {
  const missing = requireKeys(request);
  if (missing) return missing;
  if (request.method !== "POST") return response(request, 405, { error: "Method not allowed." });
  if (!checkRateLimit(request)) return response(request, 429, { error: "Too many payment attempts. Please wait and try again." });
  const body = await readJson(request);
  const amount = Number(body?.amount);
  if (!Number.isFinite(amount) || amount < 500 || amount > MAX_AMOUNT_RUPEES || Math.round(amount * 100) !== amount * 100) {
    return response(request, 400, { error: "Amount must be between ₹500 and ₹10,00,000, with up to two decimal places." });
  }
  const order = await razorpayRequest("orders", "POST", {
    amount: Math.round(amount * 100),
    currency: "INR",
    receipt: `as_${crypto.randomUUID().replaceAll("-", "").slice(0, 24)}`,
    notes: { merchant: "App Sutra" },
  });
  const proofExpiresAt = Date.now() + 24 * 60 * 60 * 1000;
  const orderProof = createOrderProof(order.id, order.amount, order.currency, proofExpiresAt);
  return response(request, 201, {
    orderId: order.id,
    amount: order.amount,
    currency: order.currency,
    orderProof,
    proofExpiresAt,
  });
});

export const verifyPayment = withApi(async (request) => {
  const missing = requireKeys(request);
  if (missing) return missing;
  if (request.method !== "POST") return response(request, 405, { verified: false, error: "Method not allowed." });
  if (!checkRateLimit(request)) return response(request, 429, { verified: false, error: "Too many payment attempts. Please wait and try again." });
  const body = await readJson(request);
  const orderId = body?.razorpay_order_id;
  const paymentId = body?.razorpay_payment_id;
  const signature = body?.razorpay_signature;
  if (![orderId, paymentId, signature].every((value) => typeof value === "string" && value.length > 0 && value.length <= 128)) {
    return response(request, 400, { verified: false, error: "Payment verification details are incomplete." });
  }
  if (!matchesSignature(hmac(`${orderId}|${paymentId}`), signature)) {
    return response(request, 400, { verified: false, error: "Razorpay payment signature could not be verified." });
  }
  const [payment, order] = await Promise.all([
    razorpayRequest(`payments/${encodeURIComponent(paymentId)}`),
    razorpayRequest(`orders/${encodeURIComponent(orderId)}`),
  ]);
  if (payment.order_id !== order.id || payment.amount !== order.amount || payment.currency !== order.currency) {
    return response(request, 400, { verified: false, error: "Payment details do not match the original order." });
  }
  if (body.orderProof && !isValidOrderProof(order.id, order.amount, order.currency, body.proofExpiresAt, body.orderProof)) {
    return response(request, 400, { verified: false, error: "Order proof is invalid or expired." });
  }
  const paid = payment.status === "captured" && order.status === "paid" && order.amount_paid === order.amount;
  return response(request, paid ? 200 : 202, {
    verified: true,
    paid,
    status: payment.status,
    message: paid ? "Payment received and verified. Thank you!" : "Payment was verified and is awaiting capture confirmation.",
  });
});

export const orderStatus = withApi(async (request) => {
  const missing = requireKeys(request);
  if (missing) return missing;
  if (request.method !== "GET") return response(request, 405, { error: "Method not allowed." });
  const orderId = new URL(request.url).pathname.match(/\/orders\/([^/]+)\/status\/?$/)?.[1];
  const orderProof = request.headers.get("x-app-sutra-order-proof") || "";
  const proofExpiresAt = request.headers.get("x-app-sutra-proof-expires") || "";
  if (!orderId || !orderProof) return response(request, 400, { error: "Payment status proof is missing." });
  const order = await razorpayRequest(`orders/${encodeURIComponent(orderId)}`);
  if (!isValidOrderProof(order.id, order.amount, order.currency, proofExpiresAt, orderProof)) {
    return response(request, 403, { error: "Payment status proof is invalid or expired." });
  }
  const paid = order.status === "paid" && order.amount_paid === order.amount;
  return response(request, 200, {
    paid,
    status: paid ? "captured" : order.status,
    message: paid ? "Payment received and verified. Thank you!" : "We could not confirm a completed payment for this order yet.",
  });
});

export const webhook = withApi(async (request) => {
  if (!WEBHOOK_SECRET) return response(request, 503, { error: "Razorpay webhook secret is missing from Vercel environment variables." });
  if (request.method !== "POST") return response(request, 405, { error: "Method not allowed." });
  const rawBody = Buffer.from(await request.arrayBuffer());
  const supplied = request.headers.get("x-razorpay-signature") || "";
  if (!matchesSignature(hmac(rawBody, WEBHOOK_SECRET), supplied)) return response(request, 400, { error: "Invalid webhook signature." });
  try { JSON.parse(rawBody.toString("utf8")); } catch { return response(request, 400, { error: "Invalid JSON payload." }); }
  return response(request, 200, { received: true });
});
