# App Sutra Razorpay backend

This folder contains the payment API called by the homepage checkout. It creates Razorpay orders on the server, verifies payment signatures and status, and validates signed webhooks. Razorpay API keys are kept in the ignored `.env` file and never sent to the browser.

## Run locally

1. Install Node.js 20.11 or newer.
2. The local ignored `.env` has the Razorpay Test Mode credentials previously supplied. If changing accounts, copy `.env.example` to `.env` and add fresh Test Mode API keys. Never commit `.env` or put the key secret in frontend files.
3. Open a terminal in this `backend` folder and run `npm start`. This backend uses Node built-ins and needs no npm package install. It listens at `http://localhost:4255`.
4. Serve the project root with a local web server such as VS Code Live Server on port 5500, or open `index.html` in a browser. The checkout uses `http://localhost:4255` during local development. Visit `http://localhost:4255/api/health`; `gatewayConfigured` should be `true`.
5. Use Razorpay test payment methods in Test Mode. Test Mode does not move real money.

## API routes

- `GET /api/health` reports whether gateway credentials are configured.
- `GET /api/razorpay/config` returns only the public key ID.
- `GET /api/razorpay/orders/:orderId/status` checks a previous order after a browser returns from an external UPI app.
- `POST /api/razorpay/orders` creates a server-side INR order from ₹1 to ₹10,00,000 (Razorpay's minimum order amount is ₹1).
- `POST /api/razorpay/verify` validates the checkout HMAC, then checks the payment with Razorpay before confirming captured payments.
- `POST /api/razorpay/webhook` validates the signature against the raw request body and handles `payment.captured` and `order.paid` events.

Payment records are written outside the website folder so Live Server and similar tools do not reload the page whenever an order changes. On Windows the default is `%LOCALAPPDATA%\\App Sutra\\payment-backend\\payment-records.json`; on other local systems it uses the OS temp directory. The backend migrates the old `backend/data/payment-records.json` once if it finds one. For production, set `APP_SUTRA_DATA_DIR` to a persistent directory or mounted volume outside the website root. Back up and protect that data. For a multi-instance or high-volume deployment, replace the file store with a transactional database.

## Production deployment

Deploy this API to a publicly reachable HTTPS Node host. Set `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET`, `RAZORPAY_WEBHOOK_SECRET`, `NODE_ENV=production`, `PORT`, and `FRONTEND_ORIGINS` to the production frontend's exact origin. In the Razorpay Dashboard, configure the webhook URL as `https://YOUR-API-HOST/api/razorpay/webhook`, use the same webhook secret, and subscribe to `payment.captured` and `order.paid`. If the frontend and API use different domains, define `window.APP_SUTRA_API_BASE = "https://YOUR-API-HOST"` before `backend/razorpay-checkout.js` loads.

Keep Test Mode keys for testing. Switch to Live Mode only after completing Razorpay account activation/KYC and replacing all credentials with Live Mode keys and a new webhook secret. The existing UPI QR remains available as a fallback payment option.## Vercel deployment

The `api/` folder contains Vercel Web Handler functions for the payment endpoints. If your Vercel project Root Directory is the repository root, use the root `api/` folder. If its Root Directory is `backend`, use `backend/api/`. Both layouts are included so either setting can expose `/api/...` on the same backend domain.

In the Vercel project settings, add `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET`, and `RAZORPAY_WEBHOOK_SECRET` for the Test environment, then redeploy. Test keys should use the `rzp_test_` prefix. The API is stateless across Vercel function invocations: each order returns a server-signed proof, and verification/status endpoints fetch order/payment details directly from Razorpay. This avoids relying on Vercel's temporary filesystem.

After redeploy, check `https://YOUR-VERCEL-DOMAIN/api/health` and `https://YOUR-VERCEL-DOMAIN/api/razorpay/config`. The first should report `gatewayConfigured: true`; the second should return the public key ID. Do not share the key secret or add it to frontend code.
