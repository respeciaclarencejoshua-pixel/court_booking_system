# Pickle Me Court

A single-venue pickleball booking starter: React and Vite frontend, Node.js API, and Supabase Auth/Postgres. The interface is ready to connect to a Supabase project; checkout stays unavailable until a payment provider and verified webhook are configured.

## Run locally

1. Use Node.js 22 or newer and create a Supabase project.
2. Copy `.env.example` to `.env`. Set the Supabase URL and **publishable/anon key** in `VITE_SUPABASE_URL` and `VITE_SUPABASE_ANON_KEY`; set the same URL and a **server-only service-role or secret key** in `SUPABASE_URL` and either `SUPABASE_SERVICE_ROLE_KEY` or `SUPABASE_SECRET_KEY`. Never expose a secret key as a `VITE_` variable.
3. Apply every SQL file in `supabase/migrations` in filename order in Supabase SQL Editor. The later migrations create the admin booking, payment, and reporting functions; applying only `0001_booking_system.sql` leaves those operations unavailable. Enable email confirmation in Supabase Auth.
4. Install and start: `npm install`, then `npm run dev`. Open `http://localhost:5173` (API: `http://localhost:3001/api/health`).

Without Supabase credentials the marketing and booking screens load, but account, booking, and API actions are intentionally disabled.

## Vercel deployment

Deploy from this project directory so Vercel detects the root `api/` functions and `vercel.json` rewrite. Add `VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY`, `SUPABASE_URL`, one server-only Supabase key, and `WEB_ORIGIN` (the deployed site URL) to the Vercel project for the environments you deploy. Add `PAYMONGO_SECRET_KEY` and `PAYMONGO_WEBHOOK_SECRET` only when enabling gateway checkout; these are not needed for staff-recorded cash payments. After deploying, `/api/health` should return JSON with `status: "ok"` and `configured: true`.

## Docker development

After creating `.env`, run `docker compose up --build` and open `http://localhost:5173`. The container runs Vite and the watched Node API together. Stop with `docker compose down`.

## Booking and payments

Players must verify email or phone before a booking hold. `create_booking_hold` checks venue hours, booking limits, maintenance windows, current holds, and overlapping confirmed reservations in a database transaction. A hold lasts ten minutes by default; expired holds are cancelled and the court is released. Schedule the migration's `expire-booking-holds` pg_cron job (every minute) for release when the app is idle. Late payments keep their booking cancelled and are marked `REVIEW_REQUIRED`; staff can record an applied payment or arranged refund without creating player credit.

Compare Xendit and PayMongo for merchant eligibility, GCash/bank/QR coverage, checkout, current fees, settlement, and refunds before selecting a provider. Add provider secrets only on the server. Implement and verify that provider's signed webhook, idempotency and event mapping before enabling checkout; a browser redirect is not payment confirmation. The API deliberately does not accept client-reported payment success.

The migration includes staff/admin data structures, audit log, support and booking requests, saved policy snapshots, an optional reminder scheduler, and role-protected API routes. Create the first owner by updating that user's `profiles.role` to `ADMIN` in Supabase SQL Editor. Add staff the same way with `STAFF`; staff cannot access admin settings or revenue endpoints. The owner can manage court prices, active courts, policies, reminder timing, and team roles from Venue settings. Staff can review cancellation requests and see booking/payment review items. Schedule the migration's reminder job if pg_cron is enabled, then connect an email sender to unsent `notification_log` entries. Phone verification and provider-specific checkout still need deployment configuration before production use. Rescheduling approval records its decision and note; staff should create and link the replacement booking as part of that workflow.

## Email setup

Booking confirmations are sent through the Mailgun API after an online payment is confirmed, a staff payment confirms a held booking, or an admin creates a confirmed booking. Add these server-only values to `.env` locally and to the API deployment environment:

- `MAILGUN_API_KEY` — a Mailgun API key; never use a `VITE_` variable.
- `MAILGUN_DOMAIN` — the sending domain shown in Mailgun.
- `MAILGUN_FROM` — a verified sender, such as `Pickle Me Court <bookings@your-domain.com>`.
- `MAILGUN_API_BASE_URL` — `https://api.mailgun.net` for the US region, or `https://api.eu.mailgun.net` for EU.

Account-verification emails are sent by Supabase Auth, so configure Mailgun as custom SMTP in **Supabase Dashboard → Authentication → SMTP Settings**: host `smtp.mailgun.org`, port `587`, the Mailgun domain's SMTP username and SMTP password, and a sender address on that domain. The SMTP password is separate from the Mailgun API key. Keep **Confirm email** enabled under Auth Providers. In **URL Configuration**, set the production Site URL and allow the site's redirect URLs; local development also needs `http://localhost:5173/**`. Signup verification links return to the current site origin.

Mailgun sandbox domains can only deliver to authorized recipient addresses. For real customers, verify a sending domain and publish its required DNS records in Mailgun before relying on delivery. Do not paste API or SMTP credentials into source control or chat.

## Useful commands

- `npm run dev` — Vite and Node API with reload
- `npm run build` — production frontend build
- `npm start` — API server
- `npm run check` — Node syntax checks
- `node --test server/lib/mailgun.test.js` — booking email and Mailgun API tests

Do not deploy until RLS is reviewed against your operational workflow, provider webhooks are fully implemented, Supabase Auth redirects are configured, and live booking/payment flows are verified.

