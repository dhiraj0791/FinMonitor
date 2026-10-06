"""Turns k6's --summary-export JSON into Excel, HTML and a Markdown table (also appended to $GITHUB_STEP_SUMMARY).

    python parse_k6_summary.py summary.json [--out reports]

k6 versions differ in shape: a metric may be {"values": {"avg": ...}} or flat {"avg": ...}, and a rate may be
"value" or "rate". Every read goes through metric() so a missing field shows as "n/a" instead of crashing.
"""

import argparse
import json
import os
import sys
from pathlib import Path

from openpyxl import Workbook
from openpyxl.styles import Font, PatternFill

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))
from reporting.html_report import markdown_table, render  # noqa: E402


def metric(metrics: dict, name: str, *keys: str):
    """The first of `keys` found on the metric, in the nested or the flat layout; None when absent."""
    m = metrics.get(name) or {}
    for source in (m.get("values") or {}, m):
        for k in keys:
            if isinstance(source.get(k), (int, float)):
                return source[k]
    return None


def fmt(v, unit="", digits=1):
    return "n/a" if v is None else f"{v:,.{digits}f}{unit}"


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("summary")
    ap.add_argument("--out", default=str(Path(__file__).resolve().parents[1] / "reports"))
    args = ap.parse_args()
    data = json.loads(Path(args.summary).read_text(encoding="utf-8"))
    m = data.get("metrics", {})

    rps = metric(m, "http_reqs", "rate")
    total = metric(m, "http_reqs", "count")
    fail_rate = metric(m, "http_req_failed", "rate", "value")
    check_rate = metric(m, "checks", "rate", "value")
    vus = metric(m, "vus_max", "max", "value")
    d = {k: metric(m, "http_req_duration", *alias) for k, alias in
         {"avg": ("avg",), "min": ("min",), "med": ("med",), "max": ("max",), "p90": ("p(90)",), "p95": ("p(95)",), "p99": ("p(99)",)}.items()}

    # Thresholds: k6 marks each one ok / not ok (key "ok" or "thresholds" -> {expr: {"ok": bool}} or {expr: bool}).
    rules = []
    for name, metric_obj in m.items():
        for expr, res in (metric_obj.get("thresholds") or {}).items():
            ok = res.get("ok", not res.get("fails", False)) if isinstance(res, dict) else not res   # summary-export: true = crossed
            rules.append([name, expr, "PASS" if ok else "FAIL"])
    verdict = "PASS" if rules and all(r[2] == "PASS" for r in rules) else ("FAIL" if rules else "UNKNOWN")

    rows = [["Virtual users (max)", fmt(vus, digits=0)], ["Total requests", fmt(total, digits=0)], ["Requests per second", fmt(rps)],
            ["Failed requests", fmt(None if fail_rate is None else fail_rate * 100, "%", 2)],
            ["Checks passed", fmt(None if check_rate is None else check_rate * 100, "%", 2)],
            ["Average (ms)", fmt(d["avg"])], ["Min (ms)", fmt(d["min"])], ["Median (ms)", fmt(d["med"])], ["Max (ms)", fmt(d["max"])],
            ["p90 (ms)", fmt(d["p90"])], ["p95 (ms)", fmt(d["p95"])], ["p99 (ms)", fmt(d["p99"])]]

    out = Path(args.out)
    out.mkdir(parents=True, exist_ok=True)
    wb = Workbook()
    ws = wb.active
    ws.title = "k6 Summary"
    ws["A1"] = "FinMonitor API: k6 load test"
    ws["A1"].font = Font(bold=True, size=16, color="020617")
    for i, (k, v) in enumerate(rows + [["Verdict", verdict]], 3):
        ws.cell(i, 1, k).font = Font(bold=True)
        ws.cell(i, 2, v)
    ws.cell(len(rows) + 3, 2).fill = PatternFill("solid", fgColor="C6EFCE" if verdict == "PASS" else "FFC7CE")
    ws.column_dimensions["A"].width, ws.column_dimensions["B"].width = 28, 22
    wt = wb.create_sheet("Thresholds")
    wt.append(["Metric", "Threshold", "Result"])
    for r in rules:
        wt.append(r)
    for c in wt[1]:
        c.font = Font(bold=True, color="FFFFFF")
        c.fill = PatternFill("solid", fgColor="020617")
    wt.column_dimensions["A"].width, wt.column_dimensions["B"].width = 22, 22
    wb.save(out / "k6_load_test_latest.xlsx")

    (out / "k6_load_test_latest.html").write_text(render("FinMonitor API: k6 load test", "k6 summary export", [
        ("Verdict", verdict, "ok" if verdict == "PASS" else "bad"), ("Requests / second", fmt(rps), ""), ("Total requests", fmt(total, digits=0), ""),
        ("Average", fmt(d["avg"], " ms"), ""), ("Min", fmt(d["min"], " ms"), ""), ("Max", fmt(d["max"], " ms"), ""), ("p95", fmt(d["p95"], " ms"), ""),
        ("Failed", fmt(None if fail_rate is None else fail_rate * 100, "%", 2), "")],
        [("Figures", ["Measure", "Value"], rows, None), ("Thresholds", ["Metric", "Threshold", "Result"], rules, 2)]), encoding="utf-8")

    md = "\n".join([f"## Load test (k6): {verdict}", "", markdown_table(["Measure", "Value"], rows), "",
                    "### Thresholds", "", markdown_table(["Metric", "Threshold", "Result"], rules), ""])
    (out / "k6_summary.md").write_text(md, encoding="utf-8")
    if os.environ.get("GITHUB_STEP_SUMMARY"):
        with open(os.environ["GITHUB_STEP_SUMMARY"], "a", encoding="utf-8") as f:
            f.write(md + "\n")
    print(md)
    return 0 if verdict == "PASS" else 1


if __name__ == "__main__":
    sys.exit(main())
