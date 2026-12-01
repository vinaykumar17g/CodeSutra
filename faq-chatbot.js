(() => {
  const style = document.createElement("style");
  style.textContent = `
    #app-sutra-chat-launcher{position:fixed;right:22px;bottom:22px;z-index:1000;border:0;border-radius:999px;background:#f97316;color:#fff;padding:14px 19px;font:700 14px Poppins,Arial,sans-serif;box-shadow:0 12px 30px #0f172a35;cursor:pointer}
    #app-sutra-chat-panel{position:fixed;right:22px;bottom:84px;z-index:1001;width:min(380px,calc(100vw - 28px));height:min(560px,calc(100vh - 120px));display:none;flex-direction:column;overflow:hidden;border:1px solid #e2e8f0;border-radius:22px;background:#fff;box-shadow:0 24px 70px #0f172a30;font-family:Poppins,Arial,sans-serif;color:#0f172a}
    #app-sutra-chat-panel.is-open{display:flex}
    .as-chat-head{display:flex;align-items:center;justify-content:space-between;padding:16px 18px;background:#0f172a;color:#fff}
    .as-chat-head strong{font-size:15px}.as-chat-head small{display:block;margin-top:3px;color:#cbd5e1;font-size:11px}
    .as-chat-close{border:0;background:transparent;color:#fff;font-size:24px;cursor:pointer;padding:0 4px}
    .as-chat-body{flex:1;overflow-y:auto;padding:16px;background:#f8fafc}
    .as-chat-msg{max-width:90%;white-space:pre-line;border-radius:15px;padding:11px 13px;margin:0 0 10px;font-size:13px;line-height:1.55}
    .as-chat-msg.bot{background:#fff;border:1px solid #e2e8f0}.as-chat-msg.user{margin-left:auto;background:#0f172a;color:#fff}
    .as-chat-quick{display:flex;flex-wrap:wrap;gap:7px;margin:12px 0 4px}
    .as-chat-quick button{border:1px solid #fed7aa;border-radius:999px;background:#fff7ed;color:#c2410c;padding:7px 10px;font:600 11px Poppins,Arial,sans-serif;cursor:pointer}
    .as-chat-form{display:flex;gap:8px;padding:12px;border-top:1px solid #e2e8f0;background:#fff}
    .as-chat-form input{min-width:0;flex:1;border:1px solid #cbd5e1;border-radius:12px;padding:11px 12px;font:13px Poppins,Arial,sans-serif}
    .as-chat-form button{border:0;border-radius:12px;background:#f97316;color:#fff;padding:0 15px;font:700 13px Poppins,Arial,sans-serif;cursor:pointer}
    .as-chat-wa{display:inline-block;margin-top:8px;color:#c2410c;font-weight:700;text-decoration:underline}
    #app-sutra-chat-launcher:focus-visible,#app-sutra-chat-panel button:focus-visible,#app-sutra-chat-panel input:focus-visible{outline:3px solid #fb923c;outline-offset:2px}
    @media(max-width:480px){#app-sutra-chat-launcher{right:14px;bottom:14px}#app-sutra-chat-panel{right:10px;bottom:76px;height:min(560px,calc(100vh - 100px))}}
  `;
  document.head.append(style);

  const launcher = document.createElement("button");
  launcher.id = "app-sutra-chat-launcher";
  launcher.type = "button";
  launcher.setAttribute("aria-expanded", "false");
  launcher.setAttribute("aria-controls", "app-sutra-chat-panel");
  launcher.textContent = "💬 Ask App Sutra";

  const panel = document.createElement("section");
  panel.id = "app-sutra-chat-panel";
  panel.setAttribute("role", "dialog");
  panel.setAttribute("aria-label", "App Sutra FAQ chat");
  panel.innerHTML = `
    <div class="as-chat-head"><div><strong>App Sutra Help</strong><small>Quick answers about your project</small></div><button class="as-chat-close" type="button" aria-label="Close chat">×</button></div>
    <div class="as-chat-body" aria-live="polite" aria-relevant="additions text"></div>
    <form class="as-chat-form"><input name="question" type="text" maxlength="300" placeholder="Ask about pricing, domain, delivery…" aria-label="Your question" required><button type="submit">Send</button></form>`;
  document.body.append(launcher, panel);

  const body = panel.querySelector(".as-chat-body");
  const input = panel.querySelector("input");
  const faq = [
    { label: "Domain & launch", keys: ["hosting", "host", "domain", "url", "website address", "launch", "deployment"], answer: "App Sutra provides web design and development only. We do not sell hosting or domain services. Clients arrange and pay for their own domain and website deployment directly with providers they choose." },
    { label: "Payments", keys: ["payment", "pay", "upi", "qr", "advance", "deposit", "refund", "razorpay", "stripe"], answer: "Choose Razorpay checkout when the backend is configured, or use the UPI QR. The displayed flow asks for a 50% advance, with the balance after launch approval, unless your written quote says otherwise. Razorpay payments are verified by the server; UPI payments are not auto-confirmed, so share the receipt with App Sutra on WhatsApp. Never share your UPI PIN or OTP." },
    { label: "Delivery time", keys: ["delivery", "deliver", "how long", "timeline", "days", "time take", "launch"], answer: "The website lists a 5-business-day delivery target for the standard website package. Timing depends on the agreed scope and receiving your content and feedback on time. We’ll confirm the schedule in your quote." },
    { label: "Revisions", keys: ["revision", "change", "edit", "update"], answer: "Included revisions depend on the package and agreed scope. We’ll confirm how many review rounds are included in your written quote; requests that add new features or pages may change the price or timeline." },
    { label: "Support", keys: ["support", "maintenance", "help after", "after launch", "care"], answer: "Support depends on the package. Some listed packages include a defined support period. Ongoing maintenance and third-party service fees are agreed separately in your quote." },
    { label: "Starter website", keys: ["1500", "1,500", "2000", "2,000", "static", "starter", "cheap", "budget", "price", "pricing", "cost"], answer: "The Starter Static Website is listed at ₹1,500–₹2,000 based on scope. It covers a simple single-page, mobile-friendly site with your business details and contact links. It does not include a login, database, or admin panel. Clients arrange and manage their own domain and deployment accounts." },
  ];

  function addMessage(text, who = "bot") {
    const msg = document.createElement("div");
    msg.className = `as-chat-msg ${who}`;
    msg.textContent = text;
    body.append(msg);
    body.scrollTop = body.scrollHeight;
  }

  function showWhatsAppLink() {
    const link = document.createElement("a");
    link.className = "as-chat-wa";
    link.href = "https://wa.me/918302109953?text=" + encodeURIComponent("Hi App Sutra, I have a question about a website project.");
    link.target = "_blank";
    link.rel = "noopener noreferrer";
    link.textContent = "Ask us on WhatsApp";
    const msg = document.createElement("div");
    msg.className = "as-chat-msg bot";
    msg.append(link);
    body.append(msg);
    body.scrollTop = body.scrollHeight;
  }

  function answerQuestion(question) {
    addMessage(question, "user");
    const normalized = question.toLowerCase();
    const match = faq.find((item) => item.keys.some((key) => normalized.includes(key)));
    if (match) addMessage(match.answer);
    else {
      addMessage("I don’t have a precise answer for that yet. Send us a message and the App Sutra team can confirm the details for your project.");
      showWhatsAppLink();
    }
  }

  function addQuickQuestions() {
    const row = document.createElement("div");
    row.className = "as-chat-quick";
    faq.slice(0, 5).forEach((item) => {
      const button = document.createElement("button");
      button.type = "button";
      button.textContent = item.label;
      button.addEventListener("click", () => answerQuestion(item.label));
      row.append(button);
    });
    body.append(row);
  }

  launcher.addEventListener("click", () => {
    const opening = !panel.classList.contains("is-open");
    panel.classList.toggle("is-open", opening);
    launcher.setAttribute("aria-expanded", String(opening));
    if (opening && !body.dataset.started) {
      body.dataset.started = "true";
      addMessage("Hi! I can help with common questions about websites and projects. Choose a topic or type your question.");
      addQuickQuestions();
      input.focus();
    }
  });
  panel.querySelector(".as-chat-close").addEventListener("click", () => {
    panel.classList.remove("is-open");
    launcher.setAttribute("aria-expanded", "false");
    launcher.focus();
  });
  panel.querySelector("form").addEventListener("submit", (event) => {
    event.preventDefault();
    const question = input.value.trim();
    if (!question) return;
    input.value = "";
    answerQuestion(question);
    input.focus();
  });
})();
