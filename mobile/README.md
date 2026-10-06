# FinMonitor Mobile

Android client for the **AI-Based Personal Finance Monitoring System**. It talks to the **existing FastAPI backend**
(`../backend`) over the same REST API and JWT auth as the web frontend. It has no backend, database, ML
model or business logic of its own. Classification (TF-IDF + Logistic Regression) and budget prediction (Random Forest)
stay on the server. No LLM or generative AI is used.

**Status: Phase 8 (security, reliability & UX hardening).** Real authentication, the Home dashboard, transactions
with the server's expense classifier, budgets, CSV import, predictions, analytics, the user's own classification
feedback, and the reviewer workflow for reviewer accounts. Phase 8 added no features; see "Hardening" below.

## Technology stack

Expo SDK 57 · React Native 0.86 (New Architecture) · TypeScript (strict) · Expo Router (file-based navigation) ·
expo-secure-store (token storage) · Jest + jest-expo + React Native Testing Library.
React Context is used for state. No state-management library.

## Setup

Prerequisites: Node 20+ and npm. To run on Android you need either the **Expo Go** app on a phone or an
**Android emulator** (Android Studio → Device Manager).

```bash
cd mobile
npm install
cp .env.example .env        # then set EXPO_PUBLIC_API_URL (see below)
```

Start the backend as usual (from `backend/`). For a physical phone it must listen on the LAN:

```bash
uvicorn app.main:app --host 0.0.0.0 --port 8000
```

## Running

```bash
npm start              # Expo dev server (scan the QR code with Expo Go)
npm run android        # dev server + open on a running emulator / connected device
npm run web            # browser preview (useful for layout checks only)
npm run typecheck      # tsc --noEmit
npm test               # Jest
npx expo-doctor        # dependency / config health check
```

To use the app, sign in or register against a running backend. There is no bypass or preview mode.

### Live backend test

`__tests__/live-auth.test.tsx` runs the real `AuthProvider` and API client against a **running** backend. It covers
register, login, restore, logout, 401, expiry and two-user isolation. It is skipped unless `LIVE_API_URL` is set.
It registers users, so point it at a **throwaway** database:

```bash
# from mobile/: a disposable server whose DB, JWT key and USER_MODELS_DIR all live in one temp folder
bash scripts/live-backend.sh > live.env &    # prints the LIVE_* exports (uvicorn logs may follow)
eval "$(grep '^export' live.env)"            # load only the export lines
npx jest live-                               # all live suites
```

Without a folder argument the script creates one with `mktemp` and deletes it (and stops the server) on exit,
Ctrl+C or TERM. A folder you pass (`bash scripts/live-backend.sh <folder>`) is the caller's and is kept for inspection.

`__tests__/live-dashboard.test.tsx` seeds transactions and budgets through the API on the same throwaway server.
It checks that the overview, budget status, recent transactions and the rendered Home screen show the server's
figures, and that a second user sees none of them.

`__tests__/live-transactions.test.tsx` covers create, read, update and delete, server filters and paging, and the
real classifier. It also checks that the server verifies feedback, and that user B gets a 404 for user A's
transaction on read, update and delete. It drives the real form from suggestion to save.

`__tests__/live-budgets-import.test.tsx` covers:
- budget create, read and update, the 409 and Salary rules, and the missing delete route (405);
- budget status figures;
- transaction and budget CSV preview and confirm, duplicates, row errors and the all-or-nothing import;
- file-level rejections, user isolation, and the real import screen.

Its uploads go through the app's own `uploadForm` with React Native's `{uri, name, type}` FormData semantics
(`test-utils/nodeFetch.ts`).

`__tests__/live-insights.test.tsx` covers:
- insufficient history for a new user;
- generating a prediction, waiting out `training` as the server asks, and checking the stored run;
- model info;
- overview and trends against seeded rows;
- recurring and unusual spending found by the server's own rules;
- budget history, two-user isolation, 401s, and the real Predictions and Analytics screens.

Every live suite calls `assertIsolatedServer()` (`test-utils/liveEnv.ts`) and fails closed. It refuses to run unless:
- `LIVE_USER_MODELS_DIR` is set and lies outside `backend/artifacts`;
- `LIVE_DATABASE_URL` is set, is a `sqlite:///` file, lies outside `backend/` (relative paths are resolved from
  `backend/`, the server's working directory), and isn't the `DATABASE_URL` configured in `backend/.env`.

The live predictions suite also proves that the
server writes its per-user model only to that temp folder, and that the real `backend/artifacts/budget_predictor/`
is unchanged afterwards.

**Always set `USER_MODELS_DIR` for a throwaway server** (the script does).
- By default, per-user prediction models are saved to the real `backend/artifacts/budget_predictor/<user_id>.joblib`.
- A test user's model could then be loaded for the real user with the same id.
- This happened once during Phase 6 testing. The stray files were removed, and the artifacts folder was verified
  identical to its original state.

`__tests__/live-review.test.tsx` covers:
- accepted, overridden and manual feedback, and every feedback error code;
- 403 for normal users on reviewer endpoints;
- approve with a note, and reject;
- self-review 403, and a real two-reviewer race (one 200, one 409);
- the audit log, through `app.manage audit`;
- the real reviewer and "My feedback" screens.

Reviewers are promoted with `app.manage set-role` against the throwaway database only.

`LIVE_JWT_SECRET` is optional. It lets the two expiry tests mint genuinely expired tokens. It belongs to the test
server only and is never part of the app.

## Home dashboard

Three read-only requests, sent concurrently. There is no new backend endpoint and no client-side financial math:

| Section | Endpoint | Fields used |
|---|---|---|
| Header period, summary cards | `GET /api/analytics/overview` (server's current month) | `year`, `month`, `period_status`, `income`, `expenses`, `savings`, `savings_rate_pct`, `expenses_vs_previous_month` |
| Spending by category | same response | `category_changes[].current` (categories with spending > 0, largest first) |
| Budget status | `GET /api/budgets/status` (server's current month) | `totals`, `categories[]` (most-used first, top 4) |
| Recent transactions | `GET /api/transactions?limit=5` | server order: date desc, id desc |

- **Same meaning as the web dashboard.** The status labels are only "Within budget" and "Exceeded", as on the web.
  The server's warning and near-limit levels count as within budget. Thresholds stay on the server.
- **Two server definitions.** `overview.expenses` counts every expense dated in the month. `category_changes` and
  budget `spent` use the backend's "actual spending" definition (`monthly_actuals`). That definition excludes
  future-dated entries and Salary booked as an expense, so category totals can sum to less than Expenses. The web
  shows the same split.
- **Requests.**
  - First load: 3.
  - Returning to Home: 0 if the data is under 60s old, otherwise 3.
  - Pull-to-refresh or the refresh button: always 3.
  - A newer load always wins over a slower older one.
  - Nothing is cached on disk.
- **Failures.**
  - A failed section shows its own *Try Again*; the other sections still render.
  - A failed refresh keeps the earlier data and shows a banner.
  - A 401 goes through the Phase 2 session handling.
- **Display.** Money is formatted with `Intl` in `EXPO_PUBLIC_CURRENCY` (default INR, like the web's `VITE_CURRENCY`).

## Transactions & classification

| Action | Endpoint (unchanged backend) |
|---|---|
| List | `GET /api/transactions?start_date&end_date&category&transaction_type&limit&offset` |
| Details / edit pre-fill | `GET /api/transactions/{id}` |
| Add | `POST /api/transactions` (TransactionIn) |
| Edit | `PUT /api/transactions/{id}` (full replace) |
| Delete | `DELETE /api/transactions/{id}` (204), after a confirmation dialog |
| Suggest category | `POST /api/transactions/classify` (the TF-IDF + Logistic Regression model runs on the server) |
| Record accept / override | `POST /api/classification-feedback` (stored as pending; the server re-derives the prediction) |

- **List.**
  - 50 rows per page, with "Load more" and infinite scroll by offset.
  - Month, category and type filters are sent to the server.
  - **Search and payment method are applied on the device, to the loaded pages only.** The API has no
    parameters for them, and the screen says how many loaded rows it searched.
- **Classification.**
  - Suggestions come only from the explicit "Suggest category" button: one request per press, none while typing.
  - Editing the description clears the suggestion.
  - The app shows the server's category, confidence and alternatives, and never applies a suggestion by itself.
  - When the server says `requires_confirmation` (confidence < its threshold, 0.70 by default), saving is blocked
    until the user picks a category. The web only warns here; mobile is deliberately stricter.
  - The saved category is always the user's choice.
- **Feedback rule (same as the web).** After a save:
  - a suggestion was shown: `accepted` if the category equals it, otherwise `overridden`;
  - a new transaction without a suggestion: `manual`;
  - an edit without a suggestion: no feedback.

  A feedback failure never blocks the save.
- **Category.** A new transaction starts with **no** category selected, so the user must choose. The web
  pre-selects "Other".
- **Payment methods** are the backend's values: cash, debit_card, credit_card, bank_transfer, upi, other. Mobile
  shows "UPI" where the web title-cases it as "Upi".
- **Dashboard invalidation.** A successful create, edit or delete calls `markFinanceChanged()`
  (`hooks/financeVersion.ts`). Home, the list and the details screen compare that version on focus and
  refetch, so changes appear immediately instead of after the 60-second freshness window.
- **Ownership.** No user id is ever sent. Another user's transaction id answers 404 ("Transaction not found")
  for read, edit, delete and feedback.

## Budgets

| Action | Endpoint (unchanged backend) |
|---|---|
| Month view | `GET /api/budgets/status?month&year`: one request per month. It returns spent, remaining, variance, utilization and status per category, plus `budget_id` |
| Edit pre-fill | `GET /api/budgets/{id}` |
| Add | `POST /api/budgets` (`category, month, year, budget_amount`) |
| Edit | `PUT /api/budgets/{id}` (full replace) |

- **No delete.** The backend has no budget delete route (a `DELETE` request returns 405), so the app offers none and
  the edit screen says so. Adding a delete endpoint is a backend decision.
- **Server rules.** Every figure and status comes from the server. The thresholds (75/90/100 by default) stay there.
  Like the web, the app shows two labels, "Within budget" and "Exceeded", always as text with an icon, never by
  colour alone.
- **Errors.** One budget per category and month (409), and Salary is rejected (422). The app shows the server's
  messages, and the category picker never offers Salary.

## CSV import (`/import/transactions`, `/import/budgets`)

1. **Format.** `GET /api/{kind}/import/format` returns the columns, limits (5 MB, 10,000 rows by default) and the
   template.
   - **The transaction CSV uses a `type` column** (the server maps it to `transaction_type`), and `payment_method` is
     optional.
   - **The budget CSV uses `year,month,category,amount`**, with no Salary.
2. **Pick.** The file comes from `expo-document-picker`, copied to the app cache. The app only checks the `.csv`
   extension and the server's size limit before uploading.
3. **Preview.** `POST /api/{kind}/import/preview` (multipart field `file`) saves nothing. The server parses every row
   and returns counts, row errors (row, column, message; at most 100 listed), the first 10 valid rows exactly as they
   will be saved, and (for transactions) whether this exact file was already imported.
4. **Confirm.** `POST /api/{kind}/import/confirm` re-sends the same file with the preview's `file_sha256`. The server
   re-validates and saves every row or none.
   - 409 means the file changed after the preview or was already imported.
   - 422 means there are invalid rows.
   - The app never reports success unless the server returned 201.
5. **Done.** The app shows the imported count and calls `markFinanceChanged()`, so Home, Transactions and Budgets
   refetch.

The cached CSV copy is deleted on cancel, when another file is picked, after a successful import and when the
screen closes. CSV contents are never logged or stored. The web imports several files at once; the mobile app
imports one file per run.

## Predictions (`/predictions`, from More)

| Purpose | Endpoint (unchanged backend) |
|---|---|
| Latest run | `GET /api/predictions?limit=22` (newest run first; a run has at most 10 categories plus Total; rows of a run share `created_at`) |
| History | `GET /api/predictions?category=Total&limit=12` (one row per run) |
| Model | `GET /api/predictions/model`. Untyped on the server; typed here from `prediction_service.model_info` |
| Generate | `POST /api/predictions/generate`. Returns `completed`, `insufficient_history` or `training` (a background per-user model; try again in seconds) |

- **When forecasts run.** Only an explicit **Generate Prediction** tap starts a forecast; opening the screen never
  does. A ref guard makes repeated taps send one request.
- **What the server decides.** It forecasts the **current** month. The model (per user: Random Forest, or a baseline
  when history is short) runs only on the server, which also picks the production model.
- **What the app shows.** Each amount, including the total, is the stored server value; nothing is summed on the
  device. Status messages are the server's text.

## Analytics (`/analytics`, from More)

Five independent sections, loaded concurrently. Each loads, fails and retries on its own:

| Section | Endpoint | Refetches when |
|---|---|---|
| Overview + category spending | `GET /api/analytics/overview?month&year` | the month changes |
| Unusual spending | `GET /api/analytics/anomalies?month&year` | the month changes |
| Spending trends (expenses / income / savings) | `GET /api/analytics/trends?months=6\|12` | the range changes (the metric switch is local) |
| Budget history | `GET /api/analytics/budget-history?months=6\|12` | the range changes |
| Potential recurring expenses | `GET /api/analytics/recurring` | never (no parameters) |

- **Server rules only.** Recurring detection, unusual-spending rules and budget history all stay on the server. Unusual
  spending is labelled as a comparison with the user's own history, **not fraud detection**.
- **Budget history has no status field.** Its months carry `variance` and `categories_exceeded`, which the app shows
  instead of inventing a status.
- **Charts** are plain horizontal bars. Every value is printed as text, so nothing depends on colour or tiny axis
  labels.
- **Caching (`hooks/useResource.ts`).** Answers are kept in memory, keyed by endpoint and parameters.
  - Reopening within 60 s costs 0 requests.
  - Any transaction, budget or import change (`financeVersion`), or 60 s passing, makes the next open refetch.
  - The cache is cleared on sign-out and whenever a session starts, so one user never sees another's cached data.

## Classification feedback & review

| Purpose | Endpoint (unchanged backend) | Who |
|---|---|---|
| Record a decision on a suggestion (sent automatically on save, Phase 4) | `POST /api/classification-feedback` `{transaction_id, final_category, feedback_type}` | any user, own transactions |
| My feedback (bounded, newest first) | `GET /api/classification-feedback?status&limit=50` | any user, own rows only |
| Review queue (oldest first) | `GET /api/review/classification-feedback?status=pending\|approved\|rejected&limit=50` | reviewer |
| Approve / reject a pending item | `POST /api/review/classification-feedback/{id}` `{decision, note?}` (note at most 500 characters) | reviewer, not the submitter |
| Evidence (aggregate counts and readiness, all users) | `GET /api/review/evidence` | reviewer |

- **Roles.**
  - The role comes only from `GET /api/auth/me`.
  - Reviewers see a "Review feedback" entry on **More**. A fifth tab would truncate "Transactions" on 320–360 dp phones.
  - Showing the entry is a convenience only: the server answers 403 to non-reviewers on every reviewer endpoint.
  - The role can only be granted server-side (`python -m app.manage set-role <email> reviewer`, audited). The app
    has no role control.
- **Server-owned fields.** The server derives the user, the original prediction, the confidence and the model
  version. It masks long digit runs in stored descriptions, and rejects extra body fields (422).
- **Feedback status codes:**
  - 201 recorded as pending;
  - 409 already recorded;
  - 422 when the type contradicts the server's own prediction, or the category isn't the saved one;
  - 404 for another user's transaction;
  - 503 without a classifier.

  The transaction form never lets a feedback failure block a save, as on the web.
- **Review outcomes.**
  - Each decision is confirmed in-app first, because the server makes it final.
  - Self-review returns 403 "Reviewers can't review their own feedback", and the item stays pending.
  - If another reviewer decided first, the server answers 409. The app says so and reloads the queue and counts from
    the server, with no local count arithmetic.
  - Every decision and denial is written to the server's audit log.
- **No per-item evidence endpoint.** `/api/review/evidence` is an aggregate readiness view. Per-item evidence
  (description, prediction, confidence, user choice, model, timestamps) comes from the queue item itself.
- **Model training.** Approved feedback is data for the separate, controlled model-improvement workflow. Nothing in
  the app trains, approves automatically, or activates a model.
- **Caching.** Queue, evidence and "my feedback" use the same in-memory, per-session cache as Analytics. It is
  cleared on sign-out and whenever a session starts.

## Authentication

| Flow | What happens |
|---|---|
| Launch | Read the token from SecureStore. None: signed out. Present: `GET /api/auth/me`. 200: signed in. 401: token deleted, login with "session expired". Server unreachable: token kept, *Try again / Sign out* |
| Login | `POST /api/auth/login`, then `GET /api/auth/me` with the new token. Only then is the token written to SecureStore |
| Register | `POST /api/auth/register` (returns the user, no token), then a real `POST /api/auth/login` with the same credentials |
| Logout | Token deleted from SecureStore, user cleared, back to login. The backend has no revoke endpoint, so the JWT stays valid server-side until it expires |
| Any 401 | The API client reports which token was rejected. If it is the current one, the session ends once with "Your session has expired". A late 401 for a previous user's token is ignored |
| Foreground | The app re-checks `/me` when it returns to the foreground, so an expired token sends the user to login right away (no refresh tokens exist) |

- **Route guards.** The root navigator mounts only after the session check. The `(auth)` and `(tabs)` groups are
  `Stack.Protected`, so a deep link resolves against the real auth state.
- **Error messages.** Screens show `userMessage(e)`. Backend 4xx messages are written for users and pass through.
  5xx, malformed responses and network failures get generic text, so no server detail reaches the UI.
  422 field errors are shown under the matching input.
- **Storage.** The password is never stored. The token is never rendered or logged.
- **Web preview.** `expo-secure-store` has no web implementation. On web the token is kept in memory only (never
  localStorage), and a reload signs out.

## API configuration

The backend URL is read in exactly one place, [services/config.ts](services/config.ts), from `EXPO_PUBLIC_API_URL`:

| Where the app runs | `EXPO_PUBLIC_API_URL` |
|---|---|
| Android emulator | `http://10.0.2.2:8000` (the emulator's alias for the host PC) |
| Phone on the same Wi-Fi (Expo Go) | `http://<PC LAN IP>:8000` |
| Production build | `https://<api domain>`. **https is required.** `config.ts` rejects `http://` outside dev |

- `EXPO_PUBLIC_*` values are **compiled into the app and public**. Never put secrets, keys or tokens in `.env`.
  The mobile app needs no secrets: the user's JWT is obtained at login.
- The JWT is stored in the OS keystore via `expo-secure-store`, not in AsyncStorage.
- Restart `npm start` after changing `.env`.
- CORS doesn't apply to the native app (no browser origin), so the backend's `CORS_ORIGINS` needs no change.
  Only `npm run web` (origin `http://localhost:8081`) needs that origin allowed. Set it on a **dev** backend via the
  `CORS_ORIGINS` env var. The web preview is for layout checks and E2E only, not a supported client.
- Release builds block clear-text HTTP on Android. That is another reason production must use https.

## Folder structure

```
mobile/
├── app/                      Routes (Expo Router: every file is a screen)
│   ├── _layout.tsx           Providers + root Stack with auth-guarded groups (Stack.Protected)
│   ├── index.tsx             Auth gate: /login, /home, or "server unreachable" retry
│   ├── (auth)/               login.tsx, register.tsx      (only reachable when signed out)
│   ├── (tabs)/               home (dashboard), transactions (list), budgets, more  (signed in only)
│   ├── transaction/          new, [id] (details), edit/[id]                         (signed in only)
│   ├── budget/               new, edit/[id]                                         (signed in only)
│   ├── import/[kind].tsx     CSV import for transactions | budgets                  (signed in only)
│   ├── predictions.tsx       Latest run, generate, model, history                   (signed in only)
│   ├── feedback.tsx          My classification feedback                             (signed in only)
│   ├── review.tsx            Reviewer queue, evidence, approve / reject             (reviewer role; server-enforced)
│   └── analytics.tsx         Overview, categories, trends, recurring, unusual, budget history
├── components/
│   ├── ui/                   Button (Primary/Secondary/Danger), TextInput, Card, ChipGroup, MonthStepper
│   ├── layout/               ScreenContainer, AppHeader
│   ├── dashboard/            Home sections: summary, budget status, category spending, recent transactions
│   ├── transactions/         TransactionRow, TransactionForm (+ classification panel), FilterSheet
│   ├── budgets/              BudgetForm
│   ├── review/               FeedbackCard, StatusBadge (feedback state as text + icon)
│   └── feedback/             LoadingView, EmptyState, ErrorState, Banner, ConfirmDialog
├── constants/theme.ts        Design tokens: colors, spacing, radius, typography, shadow, sizes
├── hooks/useAuth.tsx         AuthProvider: restore, signIn, register, signOut, 401/expiry, status
├── hooks/useDashboard.ts     Dashboard data: 3 concurrent requests, staleness, refresh, race guard
├── hooks/useTransactions.ts  Paged list with server filters; useTransaction.ts: one row by id
├── hooks/useBudgetStatus.ts  One month's budget status (race-guarded, refetch after mutations)
├── hooks/useResource.ts      One independently loaded section + the in-memory 60s cache (cleared per session)
├── hooks/financeVersion.ts   Mutation counter that makes Home / lists / details / analytics refetch
├── utils/authValidation.ts   Instant form validation (mirrors backend limits; server stays authoritative)
├── utils/format.ts           Money / month / day formatting, payment labels (presentation only)
├── utils/transactionValidation.ts  Instant form checks (mirror TransactionIn; server is authoritative)
├── utils/tempFile.ts         Deletes the picker's cached CSV copy
├── utils/navigation.ts       leave / leaveTo helpers for pushed screens
├── utils/predictions.ts      Groups stored prediction rows into the latest run (no arithmetic)
├── services/
│   ├── config.ts             API base URL + validation (single source)
│   ├── api.ts                request<T>() client, ApiError, 401 handling, timeout, userMessage, fieldErrors
│   ├── auth.ts               Secure token storage + /api/auth endpoints
│   └── finance.ts            Analytics, predictions, budgets, transactions, classify, feedback, review, CSV import (shape-checked)
├── types/api.ts              TypeScript mirrors of backend Pydantic schemas
├── __tests__/                Unit (auth, API, validation, components, navigation, dashboard) + live suites
├── scripts/live-backend.sh   Throwaway backend for live tests (temp DB, key and USER_MODELS_DIR)
└── test-utils/               nodeFetch (real HTTP + React Native FormData) and liveEnv (isolation guard, CLI)
```

Routes: `/` (gate), `/login`, `/register`, `/home`, `/transactions`, `/budgets`, `/more`. Route groups in
parentheses don't appear in the URL.

## Backend contract notes (from inspecting `backend/app`)

The mobile types mirror `backend/app/schemas/*` and `frontend/src/types`. Things a later phase must not get wrong:

- **Transaction type is `transaction_type`**, not `type` (`"income" | "expense"`). `amount` is always positive.
- **Login returns only `{access_token, token_type}`.** The user comes from `GET /api/auth/me`.
  **Register returns the user, not a token**, so log in after registering.
- **No refresh tokens.** Access tokens expire after `ACCESS_TOKEN_EXPIRE_MINUTES` (default 60). On a 401 the app
  signs out. Re-login is the only renewal path.
- **Errors** always look like `{"error": {"code", "message", "details"}}`. For 422, `details` is
  `[{field, message}]`. 429 responses carry `Retry-After`. Login/register are rate-limited per IP and per email.
- **Money** is a server-side Decimal serialized as a JSON number.
- **Budgets:** no `DELETE` endpoint exists (create/list/get/update + `/status` + CSV import only). `Salary` is
  rejected as a budget category. One budget per category, month and year.
- **Roles:** `user.role` (`user` / `reviewer`) is informational. Reviewer endpoints (`/api/review/*`) are
  authorized on the server.
- **CSV import** is a two-step `multipart/form-data` flow (`/import/preview`, then `/import/confirm` with the
  preview's `file_sha256`). On mobile this needs a document picker (later phase).
- **Unclear / to confirm later:** `GET /api/review/evidence`, `GET /api/review/models` and `GET /api/predictions/model`
  declare no `response_model`, so their response shape isn't fixed by a schema. Read it from the service code
  before typing it. The production backend hides `/openapi.json`, so generate types against a dev server.

## Hardening (Phase 8)

- **Sessions:** the in-memory resource cache has a session epoch. A request still in flight when a user signs out
  (or a POST answer that arrives afterwards) is dropped, never cached for or shown to the next user.
- **One tap, one request:** login, register, save, delete, CSV confirm, generate and review decisions use a
  synchronous ref guard, so a double tap can't send twice. Failed mutations are never retried automatically.
- **CSV:** a slow preview of an earlier file can't replace a newer one. Only the document picker's own copies in the
  app cache (`…/cache/…/DocumentPicker/…`) are ever deleted.
- **Config:** `EXPO_PUBLIC_API_URL` must be `scheme://host[:port][/path]` (no credentials, query, fragment or
  wildcard; `https` in production). An invalid `EXPO_PUBLIC_CURRENCY` falls back to INR. A startup failure shows its
  cause with Try Again / Sign out.
- **Responses:** every 200 is shape-checked; a malformed one becomes "unexpected response", never a crash.
- Tests: `__tests__/hardening.test.ts` (session cache, malformed responses, config, temp files, live-test guard) and
  `__tests__/error-matrix.test.tsx` (every data screen × 401 / network / 5xx / empty / retry).

## Known limitations

- Budgets can't be deleted (no backend endpoint).
- CSV import handles one file at a time on mobile.

- Search and the payment-method filter cover the loaded pages only (the API has no parameters for them).
- The date picker is the native one on Android and iOS (`@react-native-community/datetimepicker`). The web preview
  uses a `YYYY-MM-DD` text field.

- Sign-out is client-side only. The backend has no token revocation, so a copied JWT stays valid until it expires.
- No "remember me" or refresh: sessions last `ACCESS_TOKEN_EXPIRE_MINUTES` (default 60), then the user signs in again.
- Login/register are rate-limited by the server (10/min per IP and per email by default). The app shows the server's
  "Too many requests" message.
- Light theme only (`userInterfaceStyle: "light"`). Portrait only.
- Placeholder app icon/splash from the Expo template.
- No offline support, push notifications or bank integrations (out of scope).
