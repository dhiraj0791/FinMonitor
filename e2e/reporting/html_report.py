"""One self-contained HTML page per report (inline CSS, no scripts), in the app's navy palette.

    render(title, subtitle, cards, sections) -> str
      cards:    [(label, value, tone)]           tone: "ok" | "bad" | "warn" | ""
      sections: [(heading, columns, rows, status_col)]   status_col: index of a column to colour, or None
"""

import html
from datetime import datetime

TONES = {"PASSED": "ok", "PASS": "ok", "OK": "ok", "FAILED": "bad", "FAIL": "bad", "ERROR": "bad", "CRITICAL": "bad",
         "HIGH": "bad", "MEDIUM": "warn", "SKIPPED": "warn", "LOW": "info", "INFO": ""}

CSS = """
*{box-sizing:border-box}body{margin:0;font-family:-apple-system,Segoe UI,Roboto,Arial,sans-serif;background:#f1f5f9;color:#0f172a}
header{background:#020617;color:#fff;padding:28px 32px}header h1{margin:0;font-size:24px}header p{margin:6px 0 0;color:#cbd5e1;font-size:14px}
main{max-width:1200px;margin:0 auto;padding:24px 16px}
.cards{display:grid;grid-template-columns:repeat(auto-fill,minmax(170px,1fr));gap:12px;margin-bottom:24px}
.card{background:#fff;border:1px solid #e2e8f0;border-radius:10px;padding:14px 16px}
.card .l{font-size:12px;color:#64748b;text-transform:uppercase;letter-spacing:.04em}.card .v{font-size:22px;font-weight:700;margin-top:4px}
.card.ok{border-left:4px solid #16a34a}.card.bad{border-left:4px solid #dc2626}.card.warn{border-left:4px solid #d97706}
section{background:#fff;border:1px solid #e2e8f0;border-radius:10px;padding:16px;margin-bottom:20px;overflow-x:auto}
section h2{margin:0 0 12px;font-size:16px}table{border-collapse:collapse;width:100%;font-size:13px}
th{background:#020617;color:#fff;text-align:left;padding:8px;white-space:nowrap}td{padding:7px 8px;border-bottom:1px solid #f1f5f9;vertical-align:top}
tr:nth-child(even) td{background:#f8fafc}.b{display:inline-block;padding:2px 8px;border-radius:999px;font-size:12px;font-weight:600}
.b.ok{background:#dcfce7;color:#166534}.b.bad{background:#fee2e2;color:#991b1b}.b.warn{background:#fef3c7;color:#92400e}.b.info{background:#e0f2fe;color:#075985}
.b.{background:#e2e8f0;color:#334155}footer{color:#64748b;font-size:12px;text-align:center;padding:16px}
"""


def _cell(value, badge: bool) -> str:
    text = html.escape("" if value is None else str(value))
    if badge:
        return f'<span class="b {TONES.get(str(value).upper(), "")}">{text}</span>'
    return text


def render(title: str, subtitle: str, cards: list, sections: list) -> str:
    card_html = "".join(f'<div class="card {tone}"><div class="l">{html.escape(str(label))}</div>'
                        f'<div class="v">{html.escape(str(value))}</div></div>' for label, value, tone in cards)
    sec_html = ""
    for heading, columns, rows, status_col in sections:
        head = "".join(f"<th>{html.escape(str(c))}</th>" for c in columns)
        body = "".join("<tr>" + "".join(f"<td>{_cell(v, i == status_col)}</td>" for i, v in enumerate(r)) + "</tr>" for r in rows)
        sec_html += f"<section><h2>{html.escape(heading)}</h2><table><thead><tr>{head}</tr></thead><tbody>{body}</tbody></table></section>"
    return (f"<!doctype html><html lang=en><head><meta charset=utf-8><meta name=viewport content='width=device-width,initial-scale=1'>"
            f"<title>{html.escape(title)}</title><style>{CSS}</style></head><body><header><h1>{html.escape(title)}</h1>"
            f"<p>{html.escape(subtitle)}</p></header><main><div class=cards>{card_html}</div>{sec_html}</main>"
            f"<footer>Generated {datetime.now():%Y-%m-%d %H:%M:%S}</footer></body></html>")


def markdown_table(columns: list, rows: list) -> str:
    out = ["| " + " | ".join(map(str, columns)) + " |", "|" + "---|" * len(columns)]
    out += ["| " + " | ".join(str(v).replace("|", "\\|").replace("\n", " ") for v in r) + " |" for r in rows]
    return "\n".join(out)
