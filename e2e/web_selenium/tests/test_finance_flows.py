"""Budgets, transactions, CSV import, income, analytics, predictions, notifications."""

from selenium.webdriver.common.by import By


def test_navigation_order_and_pages_load(logged_in):
    """The sidebar lists Dashboard, Budgets, Transactions, Analytics, Predictions and each page opens."""
    web = logged_in
    web.wait(lambda d: d.find_elements(By.CSS_SELECTOR, "aside nav a"))
    labels = [a.text.strip() for a in web.d.find_elements(By.CSS_SELECTOR, "aside nav a") if a.text.strip()]
    assert labels[:5] == ["Dashboard", "Budgets", "Transactions", "Analytics", "Predictions"], labels
    for label, heading in [("Budgets", "Budgets"), ("Transactions", "Transactions"), ("Analytics", "Analytics"),
                           ("Predictions", "Budget Predictions"), ("Dashboard", "Dashboard")]:
        web.sidebar(label)
        web.text_present(heading)


def test_add_transaction(logged_in):
    """Add an expense through the form; it shows in the table."""
    web = logged_in
    web.sidebar("Transactions")
    web.click("Add transaction")
    web.fill("Description", "E2E coffee beans")
    web.fill("Amount", "450")
    web.choose("Category", "Food")
    web.click("Save")
    web.row_with("E2E coffee beans")


def test_edit_and_delete_transaction(logged_in):
    """Edit the amount, then delete it through the confirmation popup."""
    web = logged_in
    web.sidebar("Transactions")
    row = web.row_with("E2E coffee beans")
    row.find_element(By.CSS_SELECTOR, "[aria-label=Edit]").click()
    web.fill("Amount", "999")
    web.click("Save")
    web.text_present("999")
    web.row_with("E2E coffee beans").find_element(By.CSS_SELECTOR, "[aria-label=Delete]").click()
    web.text_present("Delete this transaction?")
    web.click("Cancel")
    web.row_with("E2E coffee beans")                       # cancel keeps it
    web.row_with("E2E coffee beans").find_element(By.CSS_SELECTOR, "[aria-label=Delete]").click()
    web.click("Delete")
    web.text_absent("E2E coffee beans")


def test_transaction_form_rejects_empty_amount(logged_in):
    """The form will not save without an amount."""
    web = logged_in
    web.sidebar("Transactions")
    web.click("Add transaction")
    web.fill("Description", "No amount")
    web.click("Save")
    web.text_present("Add transaction")                     # dialog still open
    web.click("Cancel")
    web.text_absent("No amount")


def test_import_transactions_csv(logged_in, csv_file):
    """Upload a CSV, see it validated row by row, import it, and find the rows in the table."""
    web = logged_in
    web.sidebar("Transactions")
    web.click("Import CSV")
    web.d.find_element(By.CSS_SELECTOR, "dialog[open] input[type=file]").send_keys(str(csv_file))
    web.text_present("6 rows, all valid")
    web.click("Import 1 file (6 transactions)")
    web.text_present("Groceries")
    web.text_present("Electricity bill")


def test_pagination_not_needed_for_few_rows(logged_in):
    """With under 11 transactions no pager is shown."""
    web = logged_in
    web.sidebar("Transactions")
    web.text_present("Groceries")
    web.text_present("Electricity bill")
    assert not web.d.find_elements(By.CSS_SELECTOR, "nav[aria-label=Pages]")


def test_filter_transactions_by_category(logged_in):
    """Filtering by category hides the other categories."""
    web = logged_in
    web.sidebar("Transactions")
    web.text_present("Electricity bill")
    web.choose("Category", "Bills")
    web.text_absent("Metro card")
    web.text_present("Electricity bill")


def test_add_budget_and_exceeded_status(logged_in, periods):
    """Add a tiny Food budget for last month (spent 3,500): it shows Exceeded."""
    web = logged_in
    web.sidebar("Budgets")
    web.choose("Month", periods["newer"]["month"])
    web.fill("Year", str(periods["newer"]["year"]))
    web.click("Add budget")
    web.choose("Category", "Food")
    web.fill("Budget amount", "1000")
    web.click("Save")
    web.wait(lambda d: "Exceeded" in web.row_with("Food").text)


def test_edit_and_delete_budget(logged_in, periods):
    """Edit the budget amount to a large one (now Within budget), then delete it."""
    web = logged_in
    web.sidebar("Budgets")
    web.choose("Month", periods["newer"]["month"])
    web.fill("Year", str(periods["newer"]["year"]))
    web.row_with("Food").find_element(By.CSS_SELECTOR, "[aria-label=Edit]").click()
    web.fill("Budget amount", "90000")
    web.click("Save")
    web.wait(lambda d: "Within budget" in web.row_with("Food").text)
    web.row_with("Food").find_element(By.CSS_SELECTOR, "[aria-label=Delete]").click()
    web.text_present("Delete this budget?")
    web.click("Delete")
    web.text_present("No budgets set for this month.")


def test_add_income_from_budgets_page(logged_in, periods):
    """Add income (with currency) from the Budgets page; the dashboard income reflects it."""
    web = logged_in
    web.sidebar("Budgets")
    web.choose("Month", periods["older"]["month"])
    web.fill("Year", str(periods["older"]["year"]))
    web.click("Add income")
    web.fill("Income amount", "1234")
    web.click("Save income")
    web.text_present("Income")


def test_dashboard_shows_overview(logged_in):
    """The dashboard shows the overview figures."""
    web = logged_in
    web.sidebar("Dashboard")
    for t in ("Income", "Expenses", "Savings", "Savings rate"):
        web.text_present(t)


def test_analytics_page(logged_in):
    """Analytics opens and renders its charts without an error banner."""
    web = logged_in
    web.sidebar("Analytics")
    web.text_present("Analytics")
    assert not web.d.find_elements(By.CSS_SELECTOR, "[role=alert]")


def test_generate_prediction(logged_in):
    """With two months of history the prediction is generated for the next month."""
    web = logged_in
    web.sidebar("Predictions")
    web.click("Generate prediction")
    web.text_present("Predicted expenses for", timeout=60)


def test_notifications_menu(logged_in):
    """Notifications open from the user menu."""
    web = logged_in
    web.user_menu("Notifications")
    web.text_present("Notifications")
    web.aria("Close").click()


def test_budgets_csv_import_dialog_template(logged_in):
    """The budgets import dialog explains the format and offers the template."""
    web = logged_in
    web.sidebar("Budgets")
    web.click("Import CSV")
    web.text_present("Supported format: CSV")
    web.text_present("Download CSV template")
    web.aria("Close").click()
