(() => {
  const button = document.getElementById("razorpay-pay-button");
  const amountInput = document.getElementById("deposit-custom");
  if (!button || !amountInput) return;

  const status = document.getElementById("razorpay-payment-status");
  const apiBase = window.APP_SUTRA_API_BASE || (
    window.location.protocol === "file:" || ["localhost", "127.0.0.1"].includes(window.location.hostname)
      ? "http://localhost:4255"
      : window.location.origin
  );
  let configPromise;
  let readyOrder = null;
  let prepareTimer = null;
  let requestVersion = 0;
  let preparing = false;
  const pendingOrderKey = "app-sutra:pending-razorpay-order";

  function setStatus(message, isError = false) {
    if (!status) return;
    status.textContent = message;
    status.classList.toggle("text-red-600", isError);
    status.classList.toggle("text-slate-600", !isError);
  }

  async function apiRequest(path, payload) {
    const response = await fetch(`${apiBase}${path}`, {
      method: payload ? "POST" : "GET",
      headers: payload ? { "Content-Type": "application/json" } : undefined,
      body: payload ? JSON.stringify(payload) : undefined,
      mode: "cors",
      credentials: "omit",
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok && response.status !== 202) throw new Error(data.error || "Payment service is unavailable.");
    return data;
  }

  function currentAmount() {
    return Number(amountInput.value || 0);
  }

  async function prepareOrder() {
    const amount = currentAmount();
    if (!Number.isFinite(amount) || amount < 500 || amount > 1_000_000) {
      readyOrder = null;
      button.disabled = false;
      setStatus("Enter an amount between ₹500 and ₹10,00,000.", true);
      return;
    }

    const version = ++requestVersion;
    readyOrder = null;
    preparing = true;
    button.disabled = true;
    setStatus("Preparing secure checkout…");
    try {
      configPromise ||= apiRequest("/api/razorpay/config");
      const [config, order] = await Promise.all([
        configPromise,
        apiRequest("/api/razorpay/orders", { amount }),
      ]);
      if (version !== requestVersion || amount !== currentAmount()) return;
      readyOrder = { amount, order, config };
      setStatus("Checkout is ready. Tap the button to continue to Razorpay.");
    } catch (error) {
      if (version === requestVersion) setStatus(`${error.message} You can still use the UPI QR below.`, true);
    } finally {
      if (version === requestVersion) {
        preparing = false;
        button.disabled = false;
      }
    }
  }

  // Prepare the order before the payment click so browser popup protections do not
  // interrupt Razorpay Checkout after an asynchronous network request.
  amountInput.addEventListener("input", () => {
    readyOrder = null;
    clearTimeout(prepareTimer);
    prepareTimer = setTimeout(prepareOrder, 350);
  });
  const paymentSection = document.getElementById("online-payment");
  if ("IntersectionObserver" in window && paymentSection) {
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) {
        observer.disconnect();
        prepareOrder();
      }
    }, { rootMargin: "250px" });
    observer.observe(paymentSection);
  } else {
    prepareOrder();
  }

  window.startRazorpayCheckout = function startRazorpayCheckout() {
    const amount = currentAmount();
    if (!Number.isFinite(amount) || amount < 500 || amount > 1_000_000) {
      setStatus("Enter an amount between ₹500 and ₹10,00,000.", true);
      if (typeof window.showToast === "function") window.showToast("Enter an amount between ₹500 and ₹10,00,000.", false);
      return;
    }
    if (!window.Razorpay) {
      setStatus("Razorpay checkout could not load. You can use the UPI QR below.", true);
      return;
    }
    if (!readyOrder || readyOrder.amount !== amount) {
      if (!preparing) prepareOrder();
      setStatus("Preparing your order. Tap Pay Securely again when checkout is ready.");
      return;
    }

    const { order, config } = readyOrder;
    try { sessionStorage.setItem(pendingOrderKey, JSON.stringify({ orderId: order.orderId, createdAt: Date.now() })); } catch {}
    const checkout = new window.Razorpay({
      key: config.keyId,
      amount: order.amount,
      currency: order.currency,
      name: "App Sutra",
      description: "Project booking payment",
      order_id: order.orderId,
      redirect: false,
      config: {
        display: {
          hide: [{ method: "upi" }],
          preferences: { show_default_blocks: true },
        },
      },
      
      theme: { color: "#F97316" },
      modal: {
        ondismiss: () => {
          setStatus("Checkout closed. Checking payment status…");
          recoverPaymentAfterReturn();
        },
      },
      handler: async (paymentResponse) => {
        setStatus("Verifying payment securely…");
        readyOrder = null;
        try {
          const result = await apiRequest("/api/razorpay/verify", paymentResponse);
          setStatus(result.message);
          if (result.paid) { try { sessionStorage.removeItem(pendingOrderKey); } catch {} }
          if (typeof window.showToast === "function") window.showToast(result.message, result.paid);
        } catch (error) {
          setStatus(`${error.message} If your account was debited, contact App Sutra before retrying.`, true);
        }
      },
    });
    checkout.on("payment.failed", (event) => {
      const reason = event.error?.description || "The payment did not complete.";
      setStatus(`${reason} You can retry or use the UPI QR below.`, true);
    });
    // Keep this call synchronous within the user's click gesture.
    checkout.open();
  };

  async function recoverPaymentAfterReturn() {
    let pending;
    try { pending = JSON.parse(sessionStorage.getItem(pendingOrderKey) || "null"); } catch { return; }
    if (!pending?.orderId) return;
    if (!Number.isFinite(pending.createdAt) || Date.now() - pending.createdAt > 30 * 60 * 1000) {
      try { sessionStorage.removeItem(pendingOrderKey); } catch {}
      return;
    }
    setStatus("Checking the status of your recent payment…");
    for (let attempt = 0; attempt < 3; attempt += 1) {
      try {
        const result = await apiRequest(`/api/razorpay/orders/${encodeURIComponent(pending.orderId)}/status`);
        if (result.paid) {
          try { sessionStorage.removeItem(pendingOrderKey); } catch {}
          setStatus(result.message);
          if (typeof window.showToast === "function") window.showToast(result.message, true);
          return;
        }
        if (attempt === 2) setStatus(result.message, true);
      } catch {
        setStatus("We could not check your recent payment. If your account was debited, contact App Sutra before trying again.", true);
        return;
      }
      if (attempt < 2) await new Promise((resolve) => setTimeout(resolve, 1500));
    }
  }

  window.addEventListener("pageshow", (event) => {
    if (event.persisted) recoverPaymentAfterReturn();
  });
  recoverPaymentAfterReturn();})();