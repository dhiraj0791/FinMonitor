// k6 baseline load test for the FinMonitor API: 100 virtual users for 1 minute.
//
//   k6 run -e BACKEND_URL=http://127.0.0.1:8792 --summary-export=summary.json k6/load-test.js
//
// setup() creates one test account with three months of data (the server must allow registration without an
// emailed code, as the throwaway server started by run_k6.py does) and every VU uses its token.
// Optional: -e K6_USERNAME=... -e K6_PASSWORD=... to use an existing account instead.
import http from "k6/http";
import { check, sleep } from "k6";

const BASE = (__ENV.BACKEND_URL || "http://127.0.0.1:8792").replace(/\/+$/, "");
const VUS = Number(__ENV.VUS || 100);
const DURATION = __ENV.DURATION || "1m";

export const options = {
  vus: VUS,
  duration: DURATION,
  thresholds: {
    http_req_failed: ["rate<0.05"],       // under 5% failed requests
    http_req_duration: ["p(95)<1500"],    // 95% of requests under 1.5 s
    checks: ["rate>0.95"],
  },
  summaryTrendStats: ["avg", "min", "med", "max", "p(90)", "p(95)", "p(99)"],
};

const JSON_HEADERS = { "Content-Type": "application/json" };

function monthsBack(n) {
  const d = new Date();
  d.setDate(1);
  d.setMonth(d.getMonth() - n);
  return { year: d.getFullYear(), month: d.getMonth() + 1 };
}

export function setup() {
  let username = __ENV.K6_USERNAME;
  const password = __ENV.K6_PASSWORD || "Load-test-123";
  if (!username) {
    username = `k6_${Date.now()}`;
    const reg = http.post(`${BASE}/api/auth/register`, JSON.stringify({
      first_name: "K6", last_name: "Load", email: `${username}@example.com`, username, password,
    }), { headers: JSON_HEADERS });
    if (reg.status !== 201) throw new Error(`registration failed: ${reg.status} ${reg.body}`);
  }
  const login = http.post(`${BASE}/api/auth/login`, JSON.stringify({ email: username, password }), { headers: JSON_HEADERS });
  if (login.status !== 200) throw new Error(`login failed: ${login.status}`);
  const token = login.json("access_token");
  const auth = { headers: { ...JSON_HEADERS, Authorization: `Bearer ${token}` } };
  if (!__ENV.K6_USERNAME) {
    const rows = [["Groceries", "Food", 3200], ["Metro card", "Transportation", 800], ["Electricity bill", "Bills", 2100], ["Rent", "Rent", 15000]];
    for (const back of [3, 2, 1]) {
      const { year, month } = monthsBack(back);
      const mm = String(month).padStart(2, "0");
      http.post(`${BASE}/api/transactions`, JSON.stringify({ date: `${year}-${mm}-01`, description: "Salary", amount: 50000,
        transaction_type: "income", category: "Salary", payment_method: "bank_transfer" }), auth);
      rows.forEach(([description, category, amount], i) => http.post(`${BASE}/api/transactions`, JSON.stringify({
        date: `${year}-${mm}-${String(i + 2).padStart(2, "0")}`, description, amount, transaction_type: "expense", category, payment_method: "upi" }), auth));
    }
    const { year, month } = monthsBack(1);
    http.post(`${BASE}/api/budgets`, JSON.stringify({ category: "Food", month, year, budget_amount: 3000 }), auth);
  }
  return { token };
}

// What the app's screens request, weighted like real use.
const { year: Y, month: M } = monthsBack(1);
const ENDPOINTS = [
  ["/api/transactions?limit=10&offset=0", 25], [`/api/budgets/status?month=${M}&year=${Y}`, 20], ["/api/analytics/overview", 15],
  ["/api/auth/me", 15], ["/api/analytics/trends", 10], ["/api/analytics/categories", 10], ["/api/predictions", 5],
];
const TOTAL = ENDPOINTS.reduce((n, [, w]) => n + w, 0);

function pick() {
  let r = Math.random() * TOTAL;
  for (const [path, w] of ENDPOINTS) { if ((r -= w) < 0) return path; }
  return ENDPOINTS[0][0];
}

export default function (data) {
  const path = pick();
  const res = http.get(`${BASE}${path}`, { headers: { Authorization: `Bearer ${data.token}` }, tags: { name: path.split("?")[0] } });
  check(res, { "status is 200": (r) => r.status === 200 });
  sleep(0.5 + Math.random());   // think time 0.5-1.5 s, like the Python load test
}
