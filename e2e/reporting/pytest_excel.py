"""pytest plugin shared by the Selenium (web) and Appium (mobile) suites: every test result is collected and
written to an Excel workbook (Summary, Results, Analysis, Failures) when the session ends.

Settings (pytest.ini): e2e_platform = "Web (Selenium)", e2e_report_dir = reports.
A screenshot is saved for every failed test when the test used a `driver` fixture.
"""

import re
from collections import OrderedDict
from datetime import datetime
from pathlib import Path

import pytest
from openpyxl import Workbook
from openpyxl.chart import BarChart, PieChart, Reference
from openpyxl.styles import Alignment, Font, PatternFill
from openpyxl.utils import get_column_letter

from reporting.html_report import markdown_table, render

GREEN, RED, AMBER, NAVY = "C6EFCE", "FFC7CE", "FFEB9C", "020617"
FILL = {"PASSED": GREEN, "FAILED": RED, "SKIPPED": AMBER, "ERROR": RED}


def pytest_addoption(parser):
    parser.addini("e2e_platform", "Name shown in the report", default="E2E")
    parser.addini("e2e_report_dir", "Folder for the Excel report and screenshots", default="reports")


def pytest_configure(config):
    config._e2e_rows = []
    config._e2e_started = datetime.now()


def _error_line(rep) -> str:
    if rep.longrepr is None:
        return ""
    lines = str(getattr(rep, "longreprtext", rep.longrepr)).strip().splitlines()
    return next((ln for ln in reversed(lines) if ln.startswith("E ")), lines[-1] if lines else "")[:500]


def _screenshot(item) -> str:
    drv = item.funcargs.get("driver")
    if drv is None:
        return ""
    folder = Path(item.config.rootpath) / item.config.getini("e2e_report_dir") / "screenshots"
    folder.mkdir(parents=True, exist_ok=True)
    path = folder / (re.sub(r"[^A-Za-z0-9_.-]", "_", item.name) + ".png")
    try:
        drv.save_screenshot(str(path))
        return str(path)
    except Exception:
        return ""


@pytest.hookimpl(hookwrapper=True)
def pytest_runtest_makereport(item, call):
    outcome = yield
    rep = outcome.get_result()
    rows = item.config._e2e_rows
    if rep.when == "call" or (rep.when == "setup" and rep.outcome in ("failed", "skipped")):
        status = {"passed": "PASSED", "failed": "FAILED", "skipped": "SKIPPED"}[rep.outcome]
        if rep.when == "setup" and rep.outcome == "failed":
            status = "ERROR"
        doc = (item.function.__doc__ or "").strip().splitlines()
        rows.append(OrderedDict(
            module=Path(str(item.fspath)).stem.replace("test_", "").replace("_", " ").title(),
            name=item.name, description=doc[0] if doc else item.name.replace("_", " "),
            status=status, seconds=round(rep.duration, 2),
            message=_error_line(rep) if status != "SKIPPED" else str(rep.longrepr[-1] if rep.longrepr else "")[:500],
            screenshot=_screenshot(item) if status in ("FAILED", "ERROR") else "",
        ))
    elif rep.when == "teardown":
        for r in reversed(rows):
            if r["name"] == item.name:
                r["seconds"] = round(r["seconds"] + rep.duration, 2)
                break


def _verdict(passed: int, bad: int) -> str:
    return "FAIL" if bad else "PASS" if passed else "NOT RUN (all skipped)"


def _style_header(ws, row=1):
    for c in ws[row]:
        c.font = Font(bold=True, color="FFFFFF")
        c.fill = PatternFill("solid", fgColor=NAVY)
        c.alignment = Alignment(vertical="center", wrap_text=True)


def _widths(ws, widths):
    for i, w in enumerate(widths, 1):
        ws.column_dimensions[get_column_letter(i)].width = w


def pytest_sessionfinish(session, exitstatus):
    config = session.config
    rows = config._e2e_rows
    if not rows:
        return
    platform = config.getini("e2e_platform")
    folder = Path(config.rootpath) / config.getini("e2e_report_dir")
    folder.mkdir(parents=True, exist_ok=True)
    finished = datetime.now()
    total = len(rows)
    count = lambda s: sum(1 for r in rows if r["status"] == s)
    passed, failed, errors, skipped = count("PASSED"), count("FAILED"), count("ERROR"), count("SKIPPED")
    executed = total - skipped
    rate = passed / executed if executed else 0

    wb = Workbook()
    # ---- Summary
    ws = wb.active
    ws.title = "Summary"
    ws["A1"] = f"FinMonitor end-to-end test report: {platform}"
    ws["A1"].font = Font(bold=True, size=16, color=NAVY)
    info = [("Platform", platform), ("Started", config._e2e_started.strftime("%Y-%m-%d %H:%M:%S")),
            ("Finished", finished.strftime("%Y-%m-%d %H:%M:%S")),
            ("Duration (s)", round((finished - config._e2e_started).total_seconds(), 1)),
            ("Total tests", total), ("Passed", passed), ("Failed", failed), ("Errors", errors), ("Skipped", skipped),
            ("Pass rate (of executed)", rate)]
    for i, (k, v) in enumerate(info, 3):
        ws.cell(i, 1, k).font = Font(bold=True)
        ws.cell(i, 2, v)
    ws.cell(12, 2).number_format = "0.0%"
    ws.cell(12, 2).fill = PatternFill("solid", fgColor=GREEN if failed + errors == 0 else RED)
    ws.cell(13, 1, "Overall verdict").font = Font(bold=True)
    ws.cell(13, 2, _verdict(passed, failed + errors)).font = Font(bold=True)
    _widths(ws, [28, 30])
    pie = PieChart()
    pie.title = "Results"
    pie.add_data(Reference(ws, min_col=2, min_row=8, max_row=11), titles_from_data=False)
    pie.set_categories(Reference(ws, min_col=1, min_row=8, max_row=11))
    pie.height, pie.width = 7, 10
    ws.add_chart(pie, "D3")

    # ---- Results
    wr = wb.create_sheet("Results")
    wr.append(["ID", "Module", "Test case", "Description", "Status", "Duration (s)", "Error", "Screenshot"])
    prefix = "TC-" + ("WEB" if "web" in platform.lower() else "APP")
    for i, r in enumerate(rows, 1):
        wr.append([f"{prefix}-{i:03d}", r["module"], r["name"], r["description"], r["status"], r["seconds"], r["message"], r["screenshot"]])
        wr.cell(i + 1, 5).fill = PatternFill("solid", fgColor=FILL[r["status"]])
        for col in (4, 7):
            wr.cell(i + 1, col).alignment = Alignment(wrap_text=True, vertical="top")
    _style_header(wr)
    _widths(wr, [12, 22, 44, 52, 11, 13, 60, 40])
    wr.freeze_panes = "A2"
    wr.auto_filter.ref = wr.dimensions

    # ---- Analysis
    wa = wb.create_sheet("Analysis")
    wa.append(["Module", "Tests", "Passed", "Failed/Error", "Skipped", "Pass rate", "Total time (s)", "Avg time (s)"])
    modules = OrderedDict()
    for r in rows:
        m = modules.setdefault(r["module"], {"n": 0, "p": 0, "f": 0, "s": 0, "t": 0.0})
        m["n"] += 1
        m["p"] += r["status"] == "PASSED"
        m["f"] += r["status"] in ("FAILED", "ERROR")
        m["s"] += r["status"] == "SKIPPED"
        m["t"] += r["seconds"]
    for i, (name, m) in enumerate(modules.items(), 2):
        ran = m["n"] - m["s"]
        wa.append([name, m["n"], m["p"], m["f"], m["s"], (m["p"] / ran) if ran else 0, round(m["t"], 2), round(m["t"] / m["n"], 2)])
        wa.cell(i, 6).number_format = "0.0%"
        wa.cell(i, 6).fill = PatternFill("solid", fgColor=GREEN if m["f"] == 0 else RED)
    _style_header(wa)
    _widths(wa, [26, 9, 9, 14, 10, 11, 15, 13])
    bar = BarChart()
    bar.title, bar.type = "Passed vs failed per module", "col"
    bar.add_data(Reference(wa, min_col=3, max_col=4, min_row=1, max_row=len(modules) + 1), titles_from_data=True)
    bar.set_categories(Reference(wa, min_col=1, min_row=2, max_row=len(modules) + 1))
    bar.height, bar.width = 8, 16
    wa.add_chart(bar, "J2")
    start = len(modules) + 4
    wa.cell(start, 1, "Slowest 5 tests").font = Font(bold=True)
    for j, r in enumerate(sorted(rows, key=lambda x: -x["seconds"])[:5], start + 1):
        wa.cell(j, 1, r["name"])
        wa.cell(j, 2, r["seconds"])

    # ---- Failures
    wf = wb.create_sheet("Failures")
    wf.append(["Module", "Test case", "Status", "Error", "Screenshot"])
    for r in rows:
        if r["status"] in ("FAILED", "ERROR"):
            wf.append([r["module"], r["name"], r["status"], r["message"], r["screenshot"]])
    if wf.max_row == 1:
        wf.append(["No failures", "", "", "", ""])
    _style_header(wf)
    _widths(wf, [22, 44, 10, 80, 40])

    tag = platform.split()[0].lower()
    out = folder / f"{tag}_e2e_report_{finished.strftime('%Y%m%d_%H%M%S')}.xlsx"
    wb.save(out)
    wb.save(folder / f"{tag}_e2e_report_latest.xlsx")

    # The same results as an HTML page and a Markdown summary (used as the CI step summary).
    verdict = _verdict(passed, failed + errors)
    cards = [("Verdict", verdict, {"PASS": "ok", "FAIL": "bad"}.get(verdict, "warn")), ("Total tests", total, ""), ("Passed", passed, "ok"),
             ("Failed + errors", failed + errors, "bad" if failed + errors else "ok"), ("Skipped", skipped, "warn" if skipped else ""),
             ("Pass rate", f"{rate:.1%}", ""), ("Duration", f"{(finished - config._e2e_started).total_seconds():.1f} s", "")]
    mod_rows = [[name, m["n"], m["p"], m["f"], m["s"], f"{(m['p'] / (m['n'] - m['s'])) if m['n'] - m['s'] else 0:.1%}", round(m["t"], 2)]
                for name, m in modules.items()]
    test_rows = [[f"{prefix}-{i:03d}", r["module"], r["description"], r["status"], r["seconds"], r["message"]] for i, r in enumerate(rows, 1)]
    page = render(f"FinMonitor end-to-end tests: {platform}", f"Run {config._e2e_started:%Y-%m-%d %H:%M}", cards, [
        ("By module", ["Module", "Tests", "Passed", "Failed/Error", "Skipped", "Pass rate", "Time (s)"], mod_rows, None),
        ("Test cases", ["ID", "Module", "Description", "Status", "Time (s)", "Error / reason"], test_rows, 3)])
    html_path = folder / f"{tag}_e2e_report_latest.html"
    html_path.write_text(page, encoding="utf-8")
    md = [f"## {platform}: {verdict}", "", markdown_table(["Total", "Passed", "Failed", "Errors", "Skipped", "Pass rate"],
                                                          [[total, passed, failed, errors, skipped, f"{rate:.1%}"]]), ""]
    bad = [[r["name"], r["status"], r["message"]] for r in rows if r["status"] in ("FAILED", "ERROR")]
    if bad:
        md += ["### Failures", "", markdown_table(["Test", "Status", "Error"], bad), ""]
    (folder / f"{tag}_summary.md").write_text("\n".join(md), encoding="utf-8")
    print(f"\nExcel report: {out}\nHTML report: {html_path}")
