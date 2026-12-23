# Pickle Me Court

A single-venue pickleball booking starter: React and Vite frontend, Node.js API, and Supabase Auth/Postgres. The interface is ready to connect to a Supabase project; checkout stays unavailable until a payment provider and verified webhook are configured.

## Run locally

1. Use Node.js 22 or newer and create a Supabase project.
2. Copy `.env.example` to `.env`. Set the Supabase URL and **publishable/anon key** in `VITE_SUPABASE_URL` and `VITE_SUPABASE_ANON_KEY`; set the same URL and a **server-only service-role or secret key** in `SUPABASE_URL` and either `SUPABASE_SERVICE_ROLE_KEY` or `SUPABASE_SECRET_KEY`. Never expose a secret key as a `VITE_` variable.
3. Apply every SQL file in `supabase/migrations` in filename order in Supabase SQL Editor. The later migrations create the admin booking, payment, and reporting functions; applying only `0001_booking_system.sql` leaves those operations unavailable. Enable email confirmation in Supabase Auth.
4. Install and start: `npm install`, then `npm run dev`. Open `http://localhost:5173`; this starts the Vite frontend and the standalone Express API together, with `/api` requests proxied to port 3001. Run `npm run dev:web` and `npm run dev:api` separately only if you prefer two terminals.

Without Supabase credentials the development server still loads the marketing and booking screens, but account, booking, and API actions are intentionally disabled. Production builds require both public `VITE_SUPABASE_*` variables and stop with an explicit error if either is missing.

## Vercel deployment

Deploy from this project directory so Vercel detects the root `api/` functions and `vercel.json` rewrite. Add `VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY`, `SUPABASE_URL`, one server-only Supabase key, and `WEB_ORIGIN` (the deployed site URL) to the Vercel project for the environments you deploy. Add `PAYMONGO_SECRET_KEY` and `PAYMONGO_WEBHOOK_SECRET` only when enabling gateway checkout; these are not needed for staff-recorded cash payments. After deploying, `/api/health` should return JSON with `status: "ok"` and `configured: true`.

## Docker development

After creating `.env`, run `docker compose up --build` and open `http://localhost:5173`. The Vite development server runs the site and local Worker API together. Stop with `docker compose down`.

## Booking and payments

Players must verify email or phone before a booking hold. `create_booking_hold` checks venue hours, booking limits, maintenance windows, current holds, and overlapping confirmed reservations in a database transaction. A hold lasts ten minutes by default; expired holds are cancelled and the court is released. Schedule the migration's `expire-booking-holds` pg_cron job (every minute) for release when the app is idle. Late payments keep their booking cancelled and are marked `REVIEW_REQUIRED`; staff can record an applied payment or arranged refund without creating player credit.

Compare Xendit and PayMongo for merchant eligibility, GCash/bank/QR coverage, checkout, current fees, settlement, and refunds before selecting a provider. Add provider secrets only on the server. Implement and verify that provider's signed webhook, idempotency and event mapping before enabling checkout; a browser redirect is not payment confirmation. The API deliberately does not accept client-reported payment success.

The migration includes staff/admin data structures, audit log, support and booking requests, saved policy snapshots, an optional reminder scheduler, and role-protected API routes. Create the first owner by updating that user's `profiles.role` to `ADMIN` in Supabase SQL Editor. Add staff the same way with `STAFF`; staff cannot access admin settings or revenue endpoints. The owner can manage court prices, active courts, policies, reminder timing, and team roles from Venue settings. Staff can review cancellation requests and see booking/payment review items. Schedule the migration's reminder job if pg_cron is enabled, then connect an email sender to unsent `notification_log` entries. Phone verification and provider-specific checkout still need deployment configuration before production use. Rescheduling approval records its decision and note; staff should create and link the replacement booking as part of that workflow.

To delete an Auth user while retaining booking and payment history, apply every migration first. The account-deletion migration anonymizes the user's booking/contact references and detaches profile references while preserving financial records. Before deleting the Auth user in **Authentication → Users**, remove any objects owned by that user from the private `payment-receipts` bucket using the Storage API or dashboard; Supabase Auth cannot delete users who still own Storage objects.

## Email setup

Booking confirmations are sent through the Mailgun API after an online payment is confirmed, a staff payment confirms a held booking, or an admin creates a confirmed booking. Add these server-only values to `.env` locally and to the API deployment environment:

- `MAILGUN_API_KEY` — a Mailgun API key; never use a `VITE_` variable.
- `MAILGUN_DOMAIN` — the sending domain shown in Mailgun.
- `MAILGUN_FROM` — a verified sender, such as `Pickle Me Court <bookings@your-domain.com>`.
- `MAILGUN_API_BASE_URL` — `https://api.mailgun.net` for the US region, or `https://api.eu.mailgun.net` for EU.

Account-verification emails are sent by Supabase Auth, so configure Mailgun as custom SMTP in **Supabase Dashboard → Authentication → SMTP Settings**: host `smtp.mailgun.org`, port `587`, the Mailgun domain's SMTP username and SMTP password, and a sender address on that domain. The SMTP password is separate from the Mailgun API key. Keep **Confirm email** enabled under Auth Providers. In **URL Configuration**, set the production Site URL and allow the site's redirect URLs; local development also needs `http://localhost:5173/**`. Signup verification links return to the current site origin.

For a branded verification email, open **Authentication → Email Templates → Confirm signup**. Set the subject to `Welcome to Pickle Me Court — confirm your email`, then replace the email body with [`supabase/templates/confirm-signup.html`](./supabase/templates/confirm-signup.html). Keep Supabase's `{{ .ConfirmationURL }}` variable intact so the verification button and fallback link work.

Mailgun sandbox domains can only deliver to authorized recipient addresses. For real customers, verify a sending domain and publish its required DNS records in Mailgun before relying on delivery. Do not paste API or SMTP credentials into source control or chat.

## Full-stack Cloudflare deployment

The Cloudflare Vite plugin builds the React site and an API Worker. The Worker adapts the existing Express API using Cloudflare's Node.js HTTP server compatibility, so the existing API routes can remain in place. Keep the current Vercel deployment until the Cloudflare deployment passes the checks below.

1. In Cloudflare Workers & Pages, connect this Git repository and use the repository root. Set the build command to `npm run build` and the deploy command to `npx wrangler deploy --keep-vars` so dashboard-managed runtime variables are preserved. The root `wrangler.jsonc` configures the Worker and routes `/api/*` to it; the Vite build produces the deployment config and client assets.
2. In the Cloudflare project's **Build variables**, set `VITE_SUPABASE_URL` and `VITE_SUPABASE_ANON_KEY`. These public values must be present during the Vite build; setting them only as Worker runtime variables or secrets does not configure browser sign-in. A build missing either variable now fails before deployment instead of publishing a site with broken account access.
3. In the deployed Worker's **Settings → Variables and Secrets**, add server-only values: `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY` (or `SUPABASE_SECRET_KEY`), `WEB_ORIGIN` (the exact `https://…workers.dev` site URL), and the Mailgun variables from `.env.example`. Add `PAYMONGO_SECRET_KEY` and `PAYMONGO_WEBHOOK_SECRET` only when enabling checkout. Never put service-role keys or provider secrets in `VITE_` variables or `wrangler.jsonc`.
4. Deploy once, copy the exact `workers.dev` URL, set it as `WEB_ORIGIN`, and redeploy. In Supabase **Authentication → URL Configuration**, set the Site URL to that address and add `https://<your-workers.dev-host>/**` to the redirect allow list. Keep the existing Mailgun SMTP settings and **Confirm email** enabled.
5. Test `https://<your-workers.dev-host>/api/health` and verify it returns `{"status":"ok","configured":true}`. Then test signup/verification, booking holds, admin routes, and booking confirmation emails. Update the PayMongo webhook URL to `https://<your-workers.dev-host>/api/webhooks/paymongo` if using PayMongo.
6. Only after those checks pass should you switch your public domain or stop using Vercel. Mailgun sandbox recipients are still restricted until Mailgun approves a verified sending domain.

## Useful commands

- `npm run dev` — Vite and the local Cloudflare Worker API
- `npm run dev:api` — standalone Node/Express API for local debugging
- `npm run build` — production frontend build
- `npm start` — API server
- `npm run check` — Node syntax checks
- `node --test server/lib/mailgun.test.js` — booking email and Mailgun API tests

Do not deploy until RLS is reviewed against your operational workflow, provider webhooks are fully implemented, Supabase Auth redirects are configured, and live booking/payment flows are verified.

