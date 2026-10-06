# FinMonitor

**Using Classification and Budget Prediction Techniques**

A web app for tracking income and expenses. It adds two traditional machine-learning features:

1. **Expense classification**: suggests a category from a transaction description (for example TF-IDF + Logistic Regression / Naive Bayes).
2. **Budget prediction**: forecasts next month's spending per category from past monthly totals (for example moving averages or regression on lag features).

> This project deliberately uses **no LLMs or generative AI** (no GPT, Gemini, Claude, Llama, LangChain, RAG or chatbots). All the intelligence comes from scikit-learn and statistical methods.

## Status: release v1.0.0-final (Phase 9: full system testing & deployment validated)

| Area | State |
|---|---|
| Auth (register / login / me, JWT) | ✅ working |
| Transactions CRUD + filters | ✅ working |
| Budgets (create / list / get / update) | ✅ working |
| Analytics (summary, monthly, categories) | ✅ working (plain SQL aggregation) |
| Expense classifier (TF-IDF + Logistic Regression) | ✅ trained (v1.0.0), `POST /api/transactions/classify`, suggestions in the transaction form |
| Budget predictor (baselines vs Linear Regression vs Random Forest) | ✅ trained (v1.0.0), `POST /api/predictions/generate`, Predictions page |
| Forecast vs actual | ✅ stored forecasts scored after each month ends (`/api/predictions/evaluation`, `/summary`), Forecast History on the Predictions page |
| Budget monitoring & alerts | ✅ actual vs budget with normal / warning / near-limit / exceeded, plus a separate forecast-vs-budget signal (`/api/budgets/status`), dashboard alerts |
| Classification feedback & review | ✅ accept/override/manual recorded on save as **pending**; reviewer approve/reject; only approved rows are exported |
| Controlled model improvement | ✅ candidate training with reviewed data + provenance, fair production-vs-candidate comparison, explicit activation/rollback, Alembic migrations |
| Real-world validation | ✅ configurable evidence thresholds, real classification benchmark, real forecast evidence, reviewer Evidence page. Currently **insufficient evidence** (no approved feedback or completed forecast months yet) |
| Security & reliability hardening | ✅ audited JWT and passwords, rate limits, body/page limits, security headers and CSP, audit trail, readiness checks, backup/restore, hardened Docker image. See [docs/security.md](docs/security.md) |
| Performance & scalability | ✅ reproducible synthetic benchmark (1k/10k/50k transactions), forecast generation ~2× faster at 50k, budget history in constant queries, code-split frontend (login JS 731 kB → 279 kB). See [docs/performance.md](docs/performance.md) |
| Release validation & deployment | ✅ 431 backend tests, browser end-to-end + security checks on the production build, Docker image built from scratch, backup/restore/rollback exercised. See [docs/release-checklist.md](docs/release-checklist.md) and [docs/deployment.md](docs/deployment.md) |
| Advanced financial analytics | ✅ savings and savings rate, month-over-month and 3/6-month trends, budget and forecast variance, potential recurring expenses, unusual-spending detection |
| Data pipeline (load → clean → monthly series → chronological split) | ✅ working |

> **What this folder contains (verified 2026-10-02, mobile Phase 9 release validation).** It ships `backend/`
> (app, Alembic migrations 0001-0004, tests, the production classifier artifact `artifacts/expense_classifier/1.0.0`),
> `frontend/`, `mobile/`, `data/` (the provided `Transactions_<Month>_2026.csv` / `Budgets_<Month>_2026.csv`
> samples) and `docs/csv-import.md`. It does **not** contain the other `docs/*.md` pages, the offline `ml/` package
> (training / evaluation / dataset commands below), `scripts/` (security, performance and profiling checks),
> `data/raw/` / `data/processed/`, or any Dockerfile; the commands and links that refer to them won't work from this
> copy. The backend test suite currently has 590 tests. Budget forecasts use a per-user model trained from each
> user's own data (saved under `USER_MODELS_DIR`), so there is no global `budget_predictor` artifact to activate.

## Architecture

```
React (Vite, TS, Tailwind, Recharts)
        │  REST + JWT bearer
FastAPI routes (app/api)          ← thin: validate, call a service
        │
Services (app/services)           ← business logic, ownership checks
        │
Repositories (app/repositories)   ← SQLAlchemy queries, always scoped by user_id
        │
SQLite (backend/finance.db)

ML layer (app/ml): classification · prediction · preprocessing · models (artifact registry)
Offline (ml/): notebooks, training, evaluation, artifacts
```

See [docs/architecture.md](docs/architecture.md), [docs/database-design.md](docs/database-design.md), [docs/api-design.md](docs/api-design.md), [docs/ml-classification.md](docs/ml-classification.md) , [docs/ml-prediction.md](docs/ml-prediction.md), [docs/forecast-evaluation.md](docs/forecast-evaluation.md), [docs/budget-monitoring.md](docs/budget-monitoring.md), [docs/feedback-system.md](docs/feedback-system.md), [docs/model-improvement.md](docs/model-improvement.md), [docs/real-world-validation.md](docs/real-world-validation.md), [docs/financial-analytics.md](docs/financial-analytics.md), [docs/security.md](docs/security.md) and [docs/production-hardening.md](docs/production-hardening.md).

## Tech stack

- **Frontend:** React 19, TypeScript, Vite, Tailwind CSS v4, Recharts, React Router
- **Backend:** Python, FastAPI, Pydantic v2, SQLAlchemy 2, PyJWT
- **Database:** SQLite (a single file, no server to install)
- **ML:** pandas, NumPy, scikit-learn, joblib
- **Testing:** pytest, FastAPI TestClient

## Which database?

The application uses **SQLite**. The database is the single file `backend/finance.db`, which is created automatically the first time the backend starts. There's no database server to install or run.
Back up your data by copying that file while the backend is stopped. The tests use their own throwaway SQLite file and never touch `finance.db`.

SQLite fits a personal, single-user app well. If the app is ever hosted for many simultaneous users, it can move to a server database such as PostgreSQL by installing a driver and changing `DATABASE_URL`. The queries are plain SQLAlchemy.

## Setup

Prerequisites: Python 3.12+ and Node 20+.

### 1. Environment variables

```bash
cp backend/.env.example backend/.env     # then set SECRET_KEY
cp frontend/.env.example frontend/.env
```

| Variable | Where | Meaning |
|---|---|---|
| `DATABASE_URL` | backend | Optional. SQLite URL; defaults to `backend/finance.db` |
| `SECRET_KEY` | backend | JWT signing key, at least 32 chars. Generate: `python -c "import secrets; print(secrets.token_urlsafe(48))"` |
| `ACCESS_TOKEN_EXPIRE_MINUTES` | backend | Token lifetime (default 60) |
| `ENVIRONMENT` | backend | `development` / `test` / `production` (production hides `/docs`) |
| `CORS_ORIGINS` | backend | Comma-separated allowed origins (default `http://localhost:5173`) |
| `CLASSIFIER_VERSION` | backend | **Production** classifier version, explicit `X.Y.Z` (default `1.0.0`). Change it only with `python -m app.manage activate` |
| `CLASSIFIER_CONFIDENCE_THRESHOLD` | backend | Below this probability the UI asks the user to confirm a suggestion (default 0.70; a policy, not an accuracy figure) |
| `BUDGET_PREDICTOR_VERSION` | backend | **Production** budget predictor version, explicit `X.Y.Z` (default `1.0.0`) |
| `PREDICTION_MIN_HISTORY_MONTHS` | backend | Consecutive complete months needed before forecasting (default 3, minimum 3) |
| `BUDGET_WARNING_PCT` / `BUDGET_NEAR_LIMIT_PCT` / `BUDGET_EXCEEDED_PCT` | backend | Budget alert thresholds in % (defaults 70 / 90 / 100) |
| `VITE_API_URL` | frontend | Backend base URL (default `http://localhost:8000`) |
| `VITE_CURRENCY` | frontend | ISO currency code for display (default `INR`) |

### 2. Backend

```bash
cd backend
python -m venv .venv
.venv\Scripts\activate            # Windows   (macOS/Linux: source .venv/bin/activate)
pip install -r requirements-dev.txt -c constraints.txt   # exact verified versions; production: -r requirements.txt -c constraints.txt
uvicorn app.main:app --reload --port 8000
```

The database file and its tables are created automatically on the first start.

API docs: http://localhost:8000/docs

### 3. Frontend

```bash
cd frontend
npm install
npm run dev
```

App: http://localhost:5173

## Expense classifier

Train a new model version from the repository root (takes a few seconds):

```bash
backend\.venv\Scripts\python -m ml.training.train_expense_classifier      # Windows
backend/.venv/bin/python -m ml.training.train_expense_classifier         # macOS / Linux
```

This validates `data/raw/expense_descriptions_v1.csv`, trains TF-IDF + Logistic Regression on a stratified 80% split, and prints accuracy, macro and weighted precision/recall/F1, per-class metrics and the confusion matrix. It saves `backend/artifacts/expense_classifier/<new version>.joblib` (plus `.json` metadata and `_confusion_matrix.csv`), and the backend loads the newest version at startup.
Model 1.0.0 scored **87.18% accuracy and 87.40% macro F1** on 156 held-out rows of the synthetic development dataset. See [docs/ml-classification.md](docs/ml-classification.md) for the full results and caveats.

The production model files in `backend/artifacts/` are committed (see `.gitignore`); they are the only copy. If they are missing, suggestions are disabled (503) and the rest of the app works normally.

## Budget predictor

This forecasts the current month's spending per category and in total, from the user's complete past months. The steps:

```bash
# (optional) regenerate the synthetic training data; it is committed and deterministic
backend\.venv\Scripts\python -m ml.datasets.generate_synthetic_transactions
# backtest the baselines, Linear Regression and Random Forest, select by MAE, save a new version
backend\.venv\Scripts\python -m ml.training.train_budget_predictor
```

Model 1.0.0, on 6 rolling-origin test months of **synthetic** data: Random Forest had the lowest category-level MAE (₹1,336, against ₹1,747 for the 3-month-average baseline), and summing its category forecasts gave the best total (MAE ₹4,907 on a mean of ₹70,516). These numbers validate the pipeline; they are not real-world accuracy. See [docs/ml-prediction.md](docs/ml-prediction.md).

A user needs transactions in each of the 3 complete months before the forecast month. With less history, the API says so and returns no numbers.

## Forecast vs actual and budget alerts

- After a forecasted month ends, the Predictions page shows each forecast against what was actually spent: the difference (actual − predicted) and your running MAE/RMSE. These numbers come from **your real transactions** and are separate from the model's offline test on synthetic data. See [docs/forecast-evaluation.md](docs/forecast-evaluation.md).
- The Dashboard and Budgets page show budget usage with deterministic alerts (normal < 70% ≤ warning < 90% ≤ near limit < 100% ≤ exceeded, all configurable). They also show a separate "forecast above budget" note when the stored forecast is higher than the budget. See [docs/budget-monitoring.md](docs/budget-monitoring.md).
- Models are never retrained automatically; training stays an explicit offline command.

## Feedback, review and model management

- When a user saves a transaction, whether they accepted, overrode or skipped the category suggestion is recorded as **pending** feedback. It is never used for training until a reviewer approves it. See [docs/feedback-system.md](docs/feedback-system.md).
- Reviewer access is granted on the server only:
  ```bash
  cd backend
  .venv\Scripts\python -m app.manage set-role someone@example.com reviewer
  ```
  Reviewers get **Review feedback** and **Model status** in the menu.
- Improving the classifier is an explicit offline process: export approved feedback → train a **candidate** → read the comparison report → activate manually → restart. See [docs/model-improvement.md](docs/model-improvement.md).
  ```bash
  backend\.venv\Scripts\python -m ml.datasets.export_reviewed_feedback
  backend\.venv\Scripts\python -m ml.training.train_expense_classifier --reviewed data/processed/expense_classification_reviewed_v1.csv
  backend\.venv\Scripts\python -m ml.evaluation.compare_classifiers
  cd backend && .venv\Scripts\python -m app.manage activate expense_classifier 1.1.0   # rollback: activate 1.0.0
  ```
- Budget predictor, real data:
  ```bash
  backend\.venv\Scripts\python -m ml.evaluation.compare_budget_predictors
  backend\.venv\Scripts\python -m ml.datasets.export_real_forecasts
  ```
- **Database migrations:** Alembic runs automatically when the backend starts. Existing databases are stamped at the baseline and upgraded without losing data.

## Real-world evidence (reviewers)

The **Evidence** page (`/review/evidence`) shows approved feedback progress (e.g. `0 / 50`), completed forecast months and evaluated forecasts, plus each model's production and candidate versions. It labels the state *insufficient evidence*, *early evidence* or *sufficient evidence for comparison*, using thresholds set in `backend/.env` (`EVIDENCE_*`). These labels count data and are not model-quality ratings. Real metrics appear only once evidence is sufficient. See [docs/real-world-validation.md](docs/real-world-validation.md).

```bash
backend\.venv\Scripts\python -m ml.datasets.export_real_benchmark          # approved feedback -> real benchmark CSV
backend\.venv\Scripts\python -m ml.evaluation.compare_classifiers --benchmark data/processed/expense_classification_real_benchmark_v1.csv
backend\.venv\Scripts\python -m ml.evaluation.compare_budget_predictors
```

## Security & operations

```bash
backend\.venv\Scripts\python scripts\security_check.py --deps    # secret scan, .gitignore, bundle scan, pip-audit, npm audit
cd backend
.venv\Scripts\python -m app.manage backup <file>                 # consistent SQLite backup (contains all financial data)
.venv\Scripts\python -m app.manage restore <file>                # stop the backend first
.venv\Scripts\python -m app.manage audit                         # role changes, activations, review decisions
```

Production (`ENVIRONMENT=production`) refuses to start with a placeholder `SECRET_KEY`, `*`/http CORS origins, weak password hashing or disabled rate limiting, and it must be served over HTTPS. See [docs/security.md](docs/security.md) and [docs/production-hardening.md](docs/production-hardening.md).

## Performance

```bash
backend\.venv\Scripts\python scripts\performance_check.py --sizes medium --repeat 10   # synthetic data only, temp DB
backend\.venv\Scripts\python scripts\profile_hotspots.py --size large
```

Method, before/after numbers, concurrency, Docker and limitations: [docs/performance.md](docs/performance.md).

## Tests

```bash
cd backend
pytest                                   # includes tests/test_performance.py (query counts, equivalence)
```


## Project structure

```
backend/app/
  api/            routes (auth, transactions, budgets, analytics, predictions) + deps (auth dependency)
  core/           config, database, security (scrypt + JWT), errors (structured error responses)
  models/         SQLAlchemy models + enums (TransactionType, Category, PaymentMethod)
  schemas/        Pydantic request/response models
  repositories/   DB access, user-scoped
  services/       business logic
  ml/             classification/, prediction/, preprocessing/, models/ (artifact registry)
backend/tests/    pytest suite
frontend/src/     components/ (ui, charts), pages/, layouts/, hooks/, services/api.ts, types/, utils/
data/             raw/, processed/, sample/ (see data/README.md)
ml/               notebooks/, datasets/, training/, evaluation/, artifacts/
docs/             architecture, database and API design
```

## Roadmap (future ML phases)

- ~~**Phase 2: Expense classification.**~~ Done. Next steps for the classifier: train on real, reviewed transactions and collect user corrections in a reviewed feedback dataset.
- ~~**Phase 3: Budget prediction.**~~ Done.
- ~~**Phase 4: Forecast vs actual, budget monitoring & alerts.**~~ Done.
- ~~**Phase 5: Reviewed feedback & controlled model improvement.**~~ Done.
- ~~**Phase 6: Real-world validation & advanced analytics.**~~ Done.
- ~~**Phase 7: Security, reliability & production hardening.**~~ Done.
- ~~**Phase 8: Performance & scalability.**~~ Done.
- ~~**Phase 9: Full system testing & deployment.**~~ Done: release `v1.0.0-final`.
- **Next:** use the app for real until the Evidence page reaches "sufficient evidence" (≥ 50 approved feedback records, ≥ 1 completed forecast month with ≥ 30 evaluated forecasts), then run the comparisons and decide manually.
