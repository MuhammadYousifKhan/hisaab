# Hisaab

A micro-lender's repayments arrive through JazzCash, Easypaisa, Raast and cash agents. Hisaab matches each payment to an installment and to a bank deposit, holds anything it can't match safely for review, explains every adjustment in English or Urdu, keeps confirmed money apart from projections, and proves the books balance.

Built with Next.js 16, React 19, TypeScript, Drizzle ORM and PostgreSQL, with an embedded Postgres for local use.

## Run it

Requires Node.js 22.12 or newer. (The app itself runs on Node.js 20.9, but the test suite needs 22.12.)

```bash
git clone https://github.com/MuhammadYousifKhan/hisaab.git
cd hisaab
npm install
npm run dev        # http://localhost:3000
```

No database setup is needed: by default the app runs an embedded Postgres ([PGlite](https://pglite.dev)) in `.data/pglite`. Set `DATABASE_URL` to use a hosted Postgres (Supabase, Neon, …). The schema and triggers are created or upgraded on first start.

| Command | What it does |
|---|---|
| `npm run dev` | Development server |
| `npm run build && npm start` | Production build and server |
| `npm test` | Test suite |
| `npm run test:e2e` | Screen tests in Microsoft Edge |
| `npm run typecheck` / `npm run lint` | TypeScript and ESLint |

## Configuration

Nothing here is needed for local development. To change a setting, put it in a `.env.local` file in the project root, which git ignores.

| Variable | Purpose | Default |
|---|---|---|
| `DATABASE_URL` | Hosted Postgres. Needed on Vercel, or data resets with the server. | embedded PGlite |
| `PGLITE_DIR` | Folder for the embedded database, used when `DATABASE_URL` is not set. `memory://` keeps nothing after a restart. | `.data/pglite` |
| `SESSION_SECRET` | Signs sign-in cookies. | fixed key in development; production requires at least 32 characters |
| `OPS_USERNAME`, `OPS_PASSWORD`, `OPS_NAME` | The first staff account, created on first start only. | development: `sana` / `hisaab-ops`. Production first start requires `OPS_PASSWORD`; no credentials are logged. |
| `INGEST_TOKEN` | Bearer token for the webhooks and bank-statement API. | development: `hisaab-dev-ingest-token`. Production: webhooks refuse everything until set. |
| `BANK_INGEST_TOKEN` | A separate token for `/api/bank/statement`. Recommended: otherwise a channel holding `INGEST_TOKEN` can also post the bank lines that settle its own batches. | uses `INGEST_TOKEN` |
| `SIMULATOR_ENABLED` | The simulator and sandbox write made-up payments into the append-only ledger. | on in development, **off in production** unless `true` |
| `PUBLIC_BASE_URL` | The app’s own HTTPS address, used for shared record links and message delivery receipts. | taken from request headers |
| `TRUST_PROXY_HEADERS` | Set `true` only behind a proxy that replaces incoming forwarding headers. Enables per-address limits on sign-in and applications. | off |
| `LATE_FEES_ENABLED`, `LATE_FEE_POLICY_REFERENCE`, `LATE_FEE_MAX_RUPEES` | Late fees need all three. The maximum is a lifetime ceiling per loan. | off |
| `TWILIO_*`, `REMINDER_*` | Payment reminders, below. | off |

## Pages

Each page has one name, used by the menu, the page heading and the browser tab. They are defined once, in `lib/ui/pages.ts`.

| Page | Address | Who sees it |
|---|---|---|
| Home | `/` | Everyone: an introduction for visitors, a daily overview for staff, the balance for borrowers |
| Dashboard | `/console` | Staff. Tabs: Review Queue, Transactions, Settlements, Journal, Add Payments |
| Borrowers | `/borrowers` | Staff: applications, accounts, PINs |
| Loans, Loan Account | `/loans`, `/loans/{borrowerId}` | Staff. Tabs: Portfolio, Issue a Loan, Loan Products |
| Payments | `/payments` | Staff. Tabs: History, Overdue, Refunds, Late Fees, Reminders |
| My Loan, My Payments | `/borrower/{borrowerId}`, `/payments` | Borrowers (staff open My Loan as Borrower View) |
| Loan Calculator | `/calculator` | Everyone |
| Audit | `/proof` | Staff |
| Simulator | `/simulate` | Staff, where it is switched on |
| Settings | `/settings` | Staff: password, staff accounts, what is switched on |
| Apply for a Loan, Sign In | `/apply`, `/login` | Visitors |
| Repayment Record | `/verify/{code}` | Anyone holding a borrower’s link |

Staff get a sidebar with counts of what is waiting; on phones it slides in from a menu button, with a tab bar along the bottom. Older links to the borrower list (`/console?tab=people`) lead to Borrowers.

## Using it

**Apply** at `/apply` (no sign-in, no credit history needed), in English or Urdu: name, mobile number, work, how long they have done it, monthly income, an optional reference, amount, weeks and a PIN. Staff see all of that under Borrowers, with one guide: whether the weekly installment stays within a quarter of the applicant's weekly income (declared, not verified). They approve or decline; approving opens the account with the applicant's own PIN and issues the loan.

**Sign in** at `/login`, in English or Urdu. One form: a mobile number and PIN opens a borrower's account; a username and password opens the staff pages. An applicant who signs in before approval is told the application is still being reviewed.

### Test accounts

| Role | Sign in with | Password / PIN |
|---|---|---|
| Lender staff | username `sana` | `hisaab-ops` |
| Borrower | the mobile number on the account | the PIN chosen when applying, or set by staff |
| Sandbox borrowers | the numbers listed after running the sandbox scenario | `1234` |

Staff change their password, add colleagues and switch accounts off under Settings. New passwords need at least 10 characters, and the app shows a warning while the published password is in use. A password change or a PIN reset signs out every older session.

The staff account is created on the first start of a database. Locally (`npm run dev`) it exists automatically. On a hosted deployment, set `OPS_USERNAME=sana` and `OPS_PASSWORD=hisaab-ops` **before the first start**, or initialization refuses to create the staff account. These are shared test credentials for reviewers; replace them before any real use.

To try the borrower side: apply at `/apply` with any mobile number and a PIN, sign in as staff and approve the application under Borrowers, then sign in with that number and PIN. Or run the sandbox scenario (below) and use one of its borrowers.

**Staff**
1. Borrowers: add a borrower (a mobile number and a PIN), then issue a loan (with interest, from Loans › Issue a Loan). The disbursement is posted to the journal.
2. Payments arrive by webhook, by file upload (Dashboard › Add Payments), or from the Simulator, which stands in for the channels and the bank until they are connected.
3. Dashboard › Review Queue: anything that couldn't be matched safely waits here. Each decision is recorded under the signed-in staff member, with an optional reason in their own words that stays with the entry.
4. Cases end with money moving, not a tick box. A shortfall is a claim on the channel until the channel pays it back (a bank credit quoting `CLAIM-<batch>` is matched automatically, or staff link a deposit or an over-settlement to the claim) or staff accept the rest as a fee. A refund, or an over-settlement owed back to a channel, becomes a *refund to pay out* until staff record the payout and its reference; only then does it leave the books.
5. Dashboard › Settlements shows fees, shortfalls, claims paid back, over-settlements and money in transit per channel.

**Borrowers** see what they owe, where each payment is, why the balance changed, their installment schedule, a repayment record, and can report a missing payment. English and Urdu.

**Verified record.** From My Loan › My Record a borrower copies a link. Whoever opens it (`/verify/…`, no sign-in) sees the record recomputed from the ledger at that moment: first name, loan size and payment record, nothing else. The link is signed with `SESSION_SECRET`, so a borrower ID can't be turned into a valid link and the record can't be edited. It is a record with this one lender, not a credit score.

**Sandbox scenario.** (Needs the simulator: always on in development, and in production only with `SIMULATOR_ENABLED=true`.) Simulator › Run sandbox scenario adds four sandbox borrowers and sends one of every payment situation through the real intake: normal, repeat delivery, paid twice, failed, partial, overpaid, reversed, paid from an unknown phone (with the borrower's report), wrong loan reference, pending, malformed, bank deposit with no record, short, over, exact and missing settlements, and a channel paying back part of a shortfall. It then checks each one, plus the ledger and traceability checks, and lists the result. The Simulator can also send any single event on its own.

**Audit** (`/proof`, staff sign-in required) runs live: ledger consistency (balances, trial balance, replay, and each of suspense, claims and refunds payable explained to the paisa by open items), traceability (every entry back to the payload or bank line it came from, every settlement to one bank line, every bank credit accounted for, every staff decision attributed, every borrower-visible change explained in English and Urdu), and database guards. A table lists each exceptional payment state, how many this book has seen and whether each was handled as designed. On an empty book it says so; run the sandbox scenario first.

## Loans and payment management

**Rates.** Stored as a nominal annual rate. A product can be set up per year, per month or per week, and all three figures are shown to staff and borrowers (annual ÷ 12 and ÷ 52, **not APR**). The calculator and loan account also show the yearly cost including charges, worked out from the cash flows.

**Interest.** Flat (charged on the original principal) or declining balance (level payments), weekly or calendar-month, rounded each period to whole paisa. The public calculator shows both methods side by side with a chart and the full schedule.

**Products** (Loans › Loan Products). Rate, method, frequency, smallest and largest amount, fewest and most installments, service charge, early-payment rebate and late-fee policy. Editing saves a new version and archives the old one. Each loan keeps its own copy of the terms. Applications can be approved onto a product or onto the original service-charge loan.

**Servicing** (Loan Account). Each change is previewed with the same functions the ledger uses, needs a reason, and is refused if the balances moved since the page was loaded. Changes only use money already received, by webhook or through Add Payments.

| Change | What happens |
|---|---|
| Part repayment | Pay upcoming installments (no interest saved), or pay what is due and take the rest off principal to **finish sooner** or **pay less each time**. Interest for the current period is charged in full; the saving starts after it. |
| Early settlement | Owed, less interest not yet earned (pro rata by day for the current period), unless the loan’s terms give no rebate. Service charges are not rebated. |
| Restructure | New number of installments, dates, frequency and rate. Principal is re-amortised. Charges, late fees and earned interest carry over without earning interest; only the change in interest is posted. |
| Waive | Late fees only, or late fees, charges and interest. Principal is never waived. |
| Refund credit | Unused credit moves to refunds payable until the payout is recorded. |

Money paid into an installment covers late fee, then charges, then interest, then principal. If a payment is later reversed, whatever it bought is undone: the interest saving it earned returns, credit it created is taken back from the installments it paid, an unpaid refund of it is cancelled, and if the money had already been paid out it is added back to what is owed. Restructured accounts say so on the shared verified record, and rows that aren’t real installments don’t count towards “paid on time”.

**Payments** (`/payments`).
- **History:** search and filter by status, channel and date; paged; CSV export; PDF receipts. Statements for any period (PDF or CSV, with a running balance) and repayment schedules.
- **Overdue:** aging bands (1–7, 8–30, 31–60, 61–90, over 90 days), accounts to follow up, a permanent log of follow-up notes and promises, CSV export.
- **Refunds:** payout with method and reference, cancellation (the money goes back where it came from), unused credit, voucher PDFs.
- **Late Fees:** proposals from each loan’s own policy after its grace days, at most one automatic fee per installment, nothing charged until staff record it, within the lifetime ceiling. Waivers and history.
- **Reminders:** a preview of exactly what would go out today, a delivery log, and retry for messages the provider clearly refused.

Borrowers see their rates and terms, today’s settlement figure, plan changes, refunds, receipts and statements, in English or Urdu. They can download only their own records. CSV fields are protected against spreadsheet formula injection. PDFs are in English; the built-in PDF writer has no Urdu font.

### Reminder delivery setup

Borrowers opt in under My Payments › Reminders and choose SMS or WhatsApp, in English or Urdu. Every consent change is logged. A reminder goes the day before an installment is due and on the day; if it is missed, 1, 3 and 7 days late, then weekly, stopping after 60 days. At most one a day, between 09:00 and 20:00 Pakistan time (`REMINDER_HOURS`, e.g. `9-20`). Nothing is sent from a book whose date the simulator has moved.

Set `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN` and a `REMINDER_SECRET` of at least 32 characters. For SMS set `TWILIO_SMS_FROM`. For WhatsApp set `TWILIO_WHATSAPP_FROM` (with the `whatsapp:` prefix) and `TWILIO_WHATSAPP_CONTENT_SID`, an approved template whose variables `1` and `2` are the amount and due date; `TWILIO_WHATSAPP_OVERDUE_CONTENT_SID` can name a second template worded for late payments.

To run them, have a scheduler POST `/api/reminders` during sending hours with `Authorization: Bearer <REMINDER_SECRET>`, or on a single long-running server set `REMINDER_AUTORUN=true` (checks every 30 minutes). With an HTTPS `PUBLIC_BASE_URL`, signed delivery receipts update the log.

`accepted` means Twilio took the request, not that it arrived. Interrupted and uncertain sends are never retried automatically, so an unclear network failure can’t send twice. **No real message has been sent from this code:** tests use a stand-in for Twilio. See [Twilio’s Message resource](https://www.twilio.com/docs/messaging/api/message-resource) for sender and template requirements.

### Late fees

Off by default. Enable only under an approved applicable policy with all three of `LATE_FEES_ENABLED=true`, `LATE_FEE_POLICY_REFERENCE` and `LATE_FEE_MAX_RUPEES`. The server requires an overdue installment and keeps each fee within the overdue balance and the lifetime ceiling. This is an operating control, not a finding that a fee is legally permitted. Interest and fees use the existing charge-income account.

### Security

Every page, server action and API checks the caller itself. Sessions end when the password or PIN changes or the account is switched off. Wrong borrower PINs lock the account for 5 minutes, doubling each time up to a day; staff sign-in has a daily ceiling. Pages carry a per-request nonce Content-Security-Policy (`proxy.ts`), with HSTS in production. Banner messages carried in links are signed. A configured ingest token is never printed in a page. The database rejects updates, deletes and truncation of the ledger and logs. The Audit page’s tamper trials always roll back.

Known limits, not addressed:
- Applications don’t verify that the applicant owns the phone number (that needs a one-time code from a messaging provider), and payments from a registered number are matched automatically.
- Payments with no loan reference or known phone can be matched by account name alone when only one borrower has it.
- There is one staff role, with no second-person approval for waivers, refunds or restructures, and one loan per borrower.
- Anyone can lock a known account out for a while by guessing at it.
- Verified record links don’t expire and can’t be withdrawn.
- Webhooks use bearer tokens, not per-message signatures.

This source review and test suite are not an independent penetration test or a legal or accounting certification. Deployment still needs provider credentials, scheduling, lender policy approval, HTTPS, production secrets, backups and monitoring.

### Verification

`npm test`, `npm run typecheck`, `npm run lint`, `npm run build`. The money rules have regression tests and a randomised test that mixes payments, reversals and every loan change, running all ledger checks after each step. `npm run test:e2e` drives the screens in Microsoft Edge (page names, staff accounts, loans, payments, phone and tablet widths) against an in-memory database on port 3017; don’t point it at a real ledger. Screenshots and traces go to `test-results/`, which is ignored.

## Sending payments in

- **Webhooks:** `POST /api/channels/{easypaisa|jazzcash|raast|agent}` with `Authorization: Bearer $INGEST_TOKEN`. One payload, or an array of up to 500. A single payload answers `202` accepted, `200` repeat delivery or `422` quarantined. An array answers `200` with a count of each and the result for every payload. Either way, `401` means a bad token, `404` an unknown channel and `400` a body that can't be read. Payload shapes are in `lib/ingest/payloads.ts`.
- **Bank statement:** `POST /api/bank/statement` with a JSON array of up to 2,000 `{ date, time?, amount, narration, ref?, bank_ref? }` lines, or upload a CSV under Dashboard › Add Payments. Only credits are taken. Re-sending a statement adds nothing. A `ref` such as `EP-SETL-2026-11-08` or `RAAST-<id>` settles that batch; `CLAIM-<batch id>` pays back that batch's shortfall; any other credit is held as a deposit with no record.
- **Agent file:** Dashboard › Add Payments takes the daily CSV (`receipt_no, agent_id, customer_ref, customer_name, amount, status, collected_at`).

## How it works

```
Webhooks / uploads → channel adapters (Zod) → raw event store (append-only)
  → normalizer + dedupe gate → matcher → double-entry ledger → views
                                   └─ no safe match → review queue → recorded decision ─┘
```

- **Event-sourced.** Borrowers, loans, channel events, bank lines and human decisions are stored exactly as received, each numbered in arrival order. The journal is rebuilt from them, so the stored entries are always an exact prefix of any later replay. Each stored entry carries a SHA-256 hash, which the Audit page checks.
- **Double-entry, integer paisa.** The engine's `post()` refuses an unbalanced entry, and so does Postgres: a deferred constraint trigger checks each entry at commit.
- **Append-only.** Triggers reject `UPDATE`, `DELETE` and `TRUNCATE` on the journal, raw events, bank lines, decisions, borrowers and loans. Corrections are new reversing entries.
- **Channel contradictions.** Transaction IDs are kept per channel. A reversal that arrives before its payment is applied when the payment does. A later status that contradicts a recorded one, or a repeat with a different amount, posts nothing and raises a review item. A malformed payload doesn’t block the corrected resend.
- **Matching.** By loan reference, then registered phone, then account name (never when two borrowers share a name). Daily channel batches are settled against bank lines: batch total − fee − reversals = deposit. A payment that reaches a batch after it settled goes into a follow-up batch (`…-2`). Shortfalls, over-settlements and refunds each have a lifecycle that ends in a posted entry (`CLAIM_RECOVERED`, `FEE_ACCEPTED`, `CHANNEL_RETURN_DUE`, `REFUND_PAID`).
- **Actual vs projection.** Projections come from a separate function, are drawn dashed and hatched, and are never posted or added to actual totals.

| Area | Files |
|---|---|
| Ledger and matching | `lib/engine/` |
| Database | `lib/db/` (tables and triggers in `schema.ts`) |
| Incoming payments | `lib/ingest/`, `app/api/` |
| Sign-in | `lib/auth/`, `app/login/` |
| Verified record links | `lib/record.ts`, `app/verify/` |
| Screens | `app/` (Dashboard is `app/console`, Audit is `app/proof`), `components/` |
| Frame, menu, page names and theme | `components/shell/`, `components/home/`, `lib/ui/`, `app/theme.css` |
| English and Urdu text | `lib/content/strings.ts` (borrower app), `lib/content/forms.ts` (apply, sign-in), `lib/engine/explain.ts` (journal) |
| Loan products, schedules and servicing | `lib/loans/`, `app/loans/` |
| Payment history, overdue, reminders, documents | `lib/payments/`, `lib/documents/`, `app/payments/` |
| Security headers and settings | `proxy.ts`, `next.config.ts`, `lib/security/` |
| Tests | `tests/` |

## Deploying

On Vercel, set `DATABASE_URL` to a hosted Postgres (otherwise data resets with the server), and set `SESSION_SECRET`, `OPS_USERNAME`, `OPS_PASSWORD` and `INGEST_TOKEN` (and ideally `BANK_INGEST_TOKEN` and `PUBLIC_BASE_URL`). **A demo deployment for reviewers now also needs `SIMULATOR_ENABLED=true`**, or the Simulator and sandbox are turned off. Sign-in cookies are `Secure` in production, so serve it over HTTPS. Real Easypaisa, JazzCash and Raast connections replace the Simulator by posting to the webhook addresses above.
