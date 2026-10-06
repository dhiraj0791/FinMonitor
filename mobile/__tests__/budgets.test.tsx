import { act, fireEvent, renderRouter, screen, waitFor, within } from "expo-router/testing-library";

import type { Budget, BudgetCategoryStatus, BudgetStatus } from "@/types/api";
import { monthLabel, shiftMonth, thisMonth } from "@/utils/format";

// Real Budgets screen / form -> hooks -> services/finance -> services/api; fetch + auth mocked.
const API = "https://api.example.test";
jest.mock("@/services/config", () => ({
  config: { apiUrl: "https://api.example.test", error: null, isDev: true, requestTimeoutMs: 1000, currency: "INR" },
}));
const store = { token: "jwt-alice" as string | null };
jest.mock("@/services/auth", () => ({
  tokenStore: { get: async () => store.token, set: async (t: string) => { store.token = t; }, clear: async () => { store.token = null; } },
  authApi: { login: jest.fn(), register: jest.fn(), me: async () => ({ id: 1, name: "Asha", email: "a@x.co", role: "user", created_at: "" }) },
}));

const now = thisMonth();
const prev = shiftMonth(now, -1);
const cat = (budget_id: number, category: string, budget: number, spent: number, status: string): BudgetCategoryStatus => ({
  budget_id, category: category as BudgetCategoryStatus["category"], budget, spent, remaining: budget - spent, variance: spent - budget,
  utilization_percentage: (spent / budget) * 100, status: status as BudgetCategoryStatus["status"],
  predicted: null, forecast_variance: null, forecast_status: "no_forecast", forecast_model_version: null,
});
const status = (p: { year: number; month: number }, categories: BudgetCategoryStatus[]): BudgetStatus => ({
  year: p.year, month: p.month, period_status: "in_progress", as_of: "", thresholds: { warning: 75, near_limit: 90, exceeded: 100 },
  categories,
  totals: categories.length ? {
    budget: categories.reduce((n, c) => n + c.budget, 0), spent: categories.reduce((n, c) => n + c.spent, 0),
    remaining: 1, variance: -1, utilization_percentage: 77.7, status: "warning", predicted: null, forecast_variance: null, forecast_status: "no_forecast",
  } : null,
});
let budgets: Record<number, Budget>;
let routes: Record<string, (body: any, url: string) => { status: number; body?: unknown } | Promise<{ status: number; body?: unknown }>>;
const fetchMock = jest.fn();
const sent = (method: string, pathRe: RegExp) => fetchMock.mock.calls.filter(([u, i]) => i.method === method && pathRe.test(String(u).replace(API, "")));
const lastBody = (method: string, re: RegExp) => JSON.parse(sent(method, re).at(-1)![1].body);
const statusCalls = () => sent("GET", /^\/api\/budgets\/status\?/);

beforeEach(() => {
  store.token = "jwt-alice";
  budgets = { 7: { id: 7, user_id: 1, category: "Food", month: now.month, year: now.year, budget_amount: 5000, created_at: "", updated_at: "" } };
  routes = {
    "GET /api/budgets/status": (_, url) => {
      const m = Number(url.match(/month=(\d+)/)?.[1]);
      return { status: 200, body: m === now.month ? status(now, [
        cat(7, "Food", 5000, 4200, "warning"), cat(8, "Shopping", 2000000, 1234567.89, "normal"),
        cat(9, "Entertainment", 2000, 2600, "exceeded"),
      ]) : status(prev, []) };
    },
    "POST /api/budgets": (b) => ({ status: 201, body: { id: 50, user_id: 1, created_at: "", updated_at: "", ...b } }),
    "GET /api/budgets/7": () => ({ status: 200, body: budgets[7] }),
    "PUT /api/budgets/7": (b) => ({ status: 200, body: { ...budgets[7], ...b } }),
    "GET /api/analytics/overview": () => ({ status: 500, body: {} }),
  };
  fetchMock.mockReset().mockImplementation(async (url: string, init: { method: string; body?: string }) => {
    const path = url.replace(API, "").split("?")[0];
    const r = await (routes[`${init.method} ${path}`]?.(init.body ? JSON.parse(init.body) : undefined, url)
      ?? { status: 404, body: { error: { code: "not_found", message: "Budget not found" } } });
    return { ok: r.status < 400, status: r.status, json: async () => (r.body === undefined ? Promise.reject(new SyntaxError()) : structuredClone(r.body)) };
  });
  globalThis.fetch = fetchMock as unknown as typeof fetch;
});

const open = (url = "/budgets") => renderRouter("./app", { initialUrl: url });
const loaded = () => screen.findByTestId("budget-Food");
const chip = (group: string, label: string) => fireEvent.press(screen.getByLabelText(`${group}: ${label}`));

describe("budget list", () => {
  test("one status request for the current month; server values, most-used first, text status labels", async () => {
    open();
    await loaded();
    expect(statusCalls().map(([u]) => String(u))).toEqual([`${API}/api/budgets/status?year=${now.year}&month=${now.month}`]);
    expect(screen.getByTestId("budget-month")).toHaveTextContent(monthLabel(now.year, now.month));
    const ids = screen.getAllByTestId(/^budget-(Food|Shopping|Entertainment)$/).map((n) => n.props.testID);
    expect(ids).toEqual(["budget-Entertainment", "budget-Food", "budget-Shopping"]);
    const ent = within(screen.getByTestId("budget-Entertainment"));
    expect(ent.getByText("Exceeded")).toBeTruthy();                 // text, not colour alone
    expect(ent.getByText("Over by ₹600.00")).toBeTruthy();          // the server's variance
    expect(ent.getByText("130% used")).toBeTruthy();
    const food = within(screen.getByTestId("budget-Food"));
    expect(food.getByText("Within budget")).toBeTruthy();           // server "warning" = within budget, like the web
    expect(food.getByText("₹800.00 remaining")).toBeTruthy();
    expect(within(screen.getByTestId("budget-totals")).getByText("78% used")).toBeTruthy(); // the server's totals
    expect(within(screen.getByTestId("budget-Shopping")).getByText(/₹1,234,567\.89/)).toBeTruthy(); // large amounts in full
  });

  test("month navigation requests only the chosen month; an older answer never overwrites it", async () => {
    open();
    await loaded();
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    const original = routes["GET /api/budgets/status"];
    routes["GET /api/budgets/status"] = async (b, url) => { if (url.includes(`month=${prev.month}&`) || url.endsWith(`month=${prev.month}`)) await gate; return original(b, url); };
    fireEvent.press(screen.getByLabelText("Previous month"));    // slow
    expect(screen.getByTestId("budget-month")).toHaveTextContent(monthLabel(prev.year, prev.month));
    fireEvent.press(screen.getByLabelText("Next month"));        // back to now: fast
    await loaded();
    await act(async () => release());
    expect(screen.queryByText("No budgets for this period.")).toBeNull();   // the slow empty month didn't win
    expect(statusCalls()).toHaveLength(3);
    expect(String(statusCalls()[1][0])).toContain(`year=${prev.year}&month=${prev.month}`);
  });

  test("empty month: not an error, offers Add Budget for that month", async () => {
    const app = open();
    await loaded();
    fireEvent.press(screen.getByLabelText("Previous month"));
    expect(await screen.findByText("No budgets for this period.")).toBeTruthy();
    expect(screen.getByText("Create a budget to start monitoring your spending.")).toBeTruthy();
    expect(screen.queryByText("Something went wrong")).toBeNull();
    fireEvent.press(screen.getByText("Add Budget"));
    await waitFor(() => expect(app.getPathname()).toBe("/budget/new"));
    expect(await screen.findByTestId("budget-form-month")).toHaveTextContent(monthLabel(prev.year, prev.month));
  });

  test("server error: generic message, retry works", async () => {
    const original = routes["GET /api/budgets/status"];
    routes["GET /api/budgets/status"] = () => ({ status: 503, body: { error: { code: "service_unavailable", message: "db locked at /srv" } } });
    open();
    expect(await screen.findByText("The server is unavailable right now. Please try again shortly.")).toBeTruthy();
    expect(screen.queryByText(/srv/)).toBeNull();
    routes["GET /api/budgets/status"] = original;
    fireEvent.press(screen.getByText("Try Again"));
    await loaded();
  });

  test("401 signs out through Phase 2 handling", async () => {
    routes["GET /api/budgets/status"] = () => ({ status: 401, body: { error: { code: "unauthorized", message: "x" } } });
    const app = open();
    await waitFor(() => expect(app.getPathname()).toBe("/login"));
  });
});

describe("add budget", () => {
  async function openForm() {
    const app = open();
    await loaded();
    fireEvent.press(screen.getByTestId("add-budget"));
    await waitFor(() => expect(app.getPathname()).toBe("/budget/new"));
    await screen.findByTestId("save-budget");
    return app;
  }

  test("Salary is never offered as a budget category", async () => {
    await openForm();
    expect(screen.getByLabelText("Category: Food")).toBeTruthy();
    expect(screen.queryByLabelText("Category: Salary")).toBeNull();
  });

  test("validation blocks the request", async () => {
    await openForm();
    fireEvent.changeText(screen.getByLabelText("Budget amount"), "-5");
    fireEvent.press(screen.getByTestId("save-budget"));
    expect(await screen.findByText("Choose a category.")).toBeTruthy();
    expect(screen.getByText("Enter an amount above 0 with up to 2 decimal places.")).toBeTruthy();
    expect(sent("POST", /^\/api\/budgets$/)).toHaveLength(0);
  });

  test("valid budget: exact BudgetIn body, one POST despite a double tap, back to a refreshed list", async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    const original = routes["POST /api/budgets"];
    routes["POST /api/budgets"] = async (b, u) => { await gate; return original(b, u); };
    const app = await openForm();
    const before = statusCalls().length;
    chip("Category", "Bills");
    fireEvent.press(screen.getByLabelText("Next month"));
    fireEvent.changeText(screen.getByLabelText("Budget amount"), "4,500.50");
    fireEvent.press(screen.getByTestId("save-budget"));
    fireEvent.press(screen.getByTestId("save-budget"));
    await act(async () => release());
    await waitFor(() => expect(app.getPathname()).toBe("/budgets"));
    const next = shiftMonth(now, 1);
    expect(sent("POST", /^\/api\/budgets$/)).toHaveLength(1);
    expect(lastBody("POST", /^\/api\/budgets$/)).toEqual({ category: "Bills", month: next.month, year: next.year, budget_amount: 4500.5 });
    await waitFor(() => expect(statusCalls().length).toBe(before + 1));
  });

  test("duplicate (409): the server's message, shown on the category", async () => {
    routes["POST /api/budgets"] = () => ({ status: 409, body: { error: { code: "conflict", message: "A budget for this category and month already exists" } } });
    const app = await openForm();
    chip("Category", "Food");
    fireEvent.changeText(screen.getByLabelText("Budget amount"), "100");
    await act(async () => { fireEvent.press(screen.getByTestId("save-budget")); });
    expect((await screen.findAllByText("A budget for this category and month already exists")).length).toBe(2); // banner + field
    expect(app.getPathname()).toBe("/budget/new");
  });
});

describe("delete and income on the list", () => {
  test("trash icon asks first; Confirm deletes that budget and reloads the month", async () => {
    routes["DELETE /api/budgets/9"] = () => ({ status: 204 });
    open();
    await loaded();
    const before = statusCalls().length;
    fireEvent.press(screen.getByTestId("delete-budget-Entertainment"));
    expect(await screen.findByText("Delete this budget?")).toBeTruthy();
    expect(screen.getByText(/The Entertainment budget of ₹2,000\.00 for .* will be permanently deleted\./)).toBeTruthy();
    fireEvent.press(screen.getByTestId("confirm-action"));
    await waitFor(() => expect(sent("DELETE", /^\/api\/budgets\/9$/)).toHaveLength(1));
    await waitFor(() => expect(statusCalls().length).toBe(before + 1));
  });

  test("a delete the server refuses keeps the dialog open with its message", async () => {
    routes["DELETE /api/budgets/9"] = () => ({ status: 500, body: { error: { code: "internal_error", message: "boom" } } });
    open();
    await loaded();
    fireEvent.press(screen.getByTestId("delete-budget-Entertainment"));
    fireEvent.press(await screen.findByTestId("confirm-action"));
    expect(await screen.findByText("The server is unavailable right now. Please try again shortly.")).toBeTruthy();
    expect(screen.getByText("Delete this budget?")).toBeTruthy();
  });

  test("Add income opens the income screen on the month shown", async () => {
    const app = open();
    await loaded();
    fireEvent.press(screen.getByTestId("add-income"));
    await waitFor(() => expect(app.getPathname()).toBe("/income"));
    expect(await screen.findByTestId("income-month")).toHaveTextContent(monthLabel(now.year, now.month));
  });

  test("income is saved as a Salary income transaction on the 1st of the chosen month", async () => {
    routes["POST /api/transactions"] = (b) => ({ status: 201, body: { id: 77, user_id: 1, created_at: "", updated_at: "", ...b } });
    const app = open("/income");
    fireEvent.changeText(await screen.findByLabelText("Income amount"), "60,000");
    await act(async () => { fireEvent.press(screen.getByTestId("save-income")); });
    await waitFor(() => expect(sent("POST", /^\/api\/transactions$/)).toHaveLength(1));
    expect(lastBody("POST", /^\/api\/transactions$/)).toEqual({
      date: `${now.year}-${String(now.month).padStart(2, "0")}-01`, description: "Monthly income", amount: 60000,
      transaction_type: "income", category: "Salary", payment_method: null,
    });
    await waitFor(() => expect(app.getPathname()).not.toBe("/income"));
  });

  test("income needs a valid amount: no request", async () => {
    open("/income");
    await screen.findByLabelText("Income amount");
    fireEvent.press(screen.getByTestId("save-income"));
    expect(await screen.findByText("Enter the income amount.")).toBeTruthy();
    expect(sent("POST", /^\/api\/transactions$/)).toHaveLength(0);
  });

  test("more than 10 budgets are shown 10 per page", async () => {
    const many = Array.from({ length: 12 }, (_, i) => cat(100 + i, "Food", 1000, 100 + i, "normal"));
    routes["GET /api/budgets/status"] = () => ({ status: 200, body: status(now, many) });
    open();
    await screen.findAllByTestId("budget-Food");
    expect(screen.getAllByTestId("budget-Food")).toHaveLength(10);
    expect(screen.getByText("Showing 1–10 of 12")).toBeTruthy();
    fireEvent.press(screen.getByTestId("page-2"));
    expect(await screen.findByText("Showing 11–12 of 12")).toBeTruthy();
    expect(screen.getAllByTestId("budget-Food")).toHaveLength(2);
  });
});

describe("edit budget", () => {
  test("tap a budget: pre-filled from GET, PUT with the changes", async () => {
    const app = open();
    await loaded();
    fireEvent.press(screen.getByTestId("budget-Food"));
    await waitFor(() => expect(app.getPathname()).toBe("/budget/edit/7"));
    expect(await screen.findByDisplayValue("5000")).toBeTruthy();
    expect(screen.getByLabelText("Category: Food")).toBeChecked();
    expect(screen.queryByText(/Budgets can't be deleted/)).toBeNull();
    const before = statusCalls().length;
    fireEvent.changeText(screen.getByLabelText("Budget amount"), "6000");
    await act(async () => { fireEvent.press(screen.getByTestId("save-budget")); });
    await waitFor(() => expect(app.getPathname()).toBe("/budgets"));
    expect(lastBody("PUT", /^\/api\/budgets\/7$/)).toEqual({ category: "Food", month: now.month, year: now.year, budget_amount: 6000 });
    await waitFor(() => expect(statusCalls().length).toBe(before + 1));
    expect(fetchMock.mock.calls.some(([, i]) => i.method === "DELETE")).toBe(false); // saving never deletes
  });

  test("delete from the edit screen: asks first, Cancel deletes nothing, Confirm sends one DELETE and goes back", async () => {
    routes["DELETE /api/budgets/7"] = () => ({ status: 204 });
    const app = open();
    await loaded();
    fireEvent.press(screen.getByTestId("budget-Food"));
    await screen.findByDisplayValue("5000");
    fireEvent.press(screen.getByTestId("delete-budget"));
    expect(await screen.findByText("Delete this budget?")).toBeTruthy();
    fireEvent.press(screen.getByText("Cancel"));
    expect(sent("DELETE", /^\/api\/budgets\/7$/)).toHaveLength(0);
    fireEvent.press(screen.getByTestId("delete-budget"));
    await act(async () => { fireEvent.press(screen.getByTestId("confirm-action")); fireEvent.press(screen.getByTestId("confirm-action")); });
    await waitFor(() => expect(app.getPathname()).toBe("/budgets"));
    expect(sent("DELETE", /^\/api\/budgets\/7$/)).toHaveLength(1);        // a double tap sends one request
  });

  test("another user's budget id (server 404) shows 'Budget not found'", async () => {
    open("/budget/edit/999");
    expect(await screen.findByText("Budget not found")).toBeTruthy();
    expect(screen.queryByTestId("save-budget")).toBeNull();
  });

  test("422 field errors land on the form", async () => {
    routes["PUT /api/budgets/7"] = () => ({ status: 422, body: { error: { code: "validation_error", message: "x",
      details: [{ field: "budget_amount", message: "Decimal input should have no more than 12 digits in total" }] } } });
    open("/budget/edit/7");
    await screen.findByDisplayValue("5000");
    await act(async () => { fireEvent.press(screen.getByTestId("save-budget")); });
    expect(await screen.findByText("Decimal input should have no more than 12 digits in total")).toBeTruthy();
  });
});

test("budget mutations make Home refetch on its next focus", async () => {
  const overview = () => sent("GET", /^\/api\/analytics\/overview$/).length;
  const app = open("/home");
  await waitFor(() => expect(overview()).toBe(1));
  fireEvent.press(screen.getByRole("button", { name: /Budgets/ }));
  await loaded();
  fireEvent.press(screen.getByRole("button", { name: /Home/ }));
  expect(overview()).toBe(1);
  fireEvent.press(screen.getByRole("button", { name: /Budgets/ }));
  fireEvent.press(screen.getByTestId("budget-Food"));
  await screen.findByDisplayValue("5000");
  await act(async () => { fireEvent.press(screen.getByTestId("save-budget")); });
  await waitFor(() => expect(app.getPathname()).toBe("/budgets"));
  fireEvent.press(screen.getByRole("button", { name: /Home/ }));
  await waitFor(() => expect(overview()).toBe(2));
});
