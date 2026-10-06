# FinMonitor API baseline load test

100 virtual users hit the API continuously for 1 minute and the results go to an Excel workbook.

```
cd e2e\load_testing
python load_test.py                              (100 users, 60 s, 0.5-1.5 s think time)
python load_test.py --users 200 --duration 120   (any size)
python load_test.py --think-max 0                (no pauses: maximum throughput)
```

The script starts its own throwaway backend: a separate SQLite file and temp folders, no email, and higher rate
limits so the limiter does not answer 429. It then seeds 10 test accounts with three months of data. Each virtual
user signs in once and loops over the screens' read endpoints (transactions, budget status, overview, me, trends,
categories, predictions), weighted like real use. Your real database is never touched.

Report: `reports/load_test_latest.xlsx` (plus a timestamped copy):
- **Summary**: users, duration, total requests, requests per second, average / min / max / p50 / p90 / p95 / p99
  response time, error rate, and a PASS/FAIL verdict (avg <= 500 ms, p95 <= 1000 ms, errors <= 1%).
- **Endpoints**: the same figures for each endpoint.
- **Timeline**: requests and response time for every second, with charts.
- **Requests**: every single request (time, user, endpoint, HTTP status, response time, error).
