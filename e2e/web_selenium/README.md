# FinMonitor web end-to-end tests (Selenium)

Drives Chrome through the real web app. The tests start their own throwaway backend (own SQLite file, temp
model/upload folders, no real email: codes are read from the server log) and the Vite dev server, so your real
database and Gmail account are never touched.

Covered: registration with OTP, login by email/username, wrong password, forgot password, logout, navigation order,
transactions (add, edit, delete, validation, filter, CSV import), budgets (add, Exceeded/Within status, edit, delete,
import dialog), income, dashboard, analytics, prediction, notifications, profile (rename, password change, email
change with OTP, photo, CSV export, delete account).

## Run
```
pip install -r requirements.txt
cd e2e\web_selenium
python -m pytest            (HEADED=1 to watch the browser)
```
Report: `reports/web_e2e_report_latest.xlsx` (plus a timestamped copy) with Summary, Results, Analysis and Failures
sheets; screenshots of failed tests are in `reports/screenshots/`.
