"""Starts a throwaway backend, runs the k6 load test against it, then writes the Excel/HTML/Markdown report.

    python run_k6.py                 (100 VUs, 1 minute)
    python run_k6.py --vus 50 --duration 30s
Set BACKEND_URL to test an already-running server instead (and set the K6_USERNAME / K6_PASSWORD environment variables if it
requires emailed codes for registration).
"""

import argparse
import asyncio
import os
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent))
import load_test  # noqa: E402  (throwaway backend helpers)


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--vus", default="100")
    ap.add_argument("--duration", default="1m")
    ap.add_argument("--port", type=int, default=8792)
    args = ap.parse_args()
    k6 = shutil.which("k6") or next((p for p in (r"C:\Program Files\k6\k6.exe",) if Path(p).exists()), None)
    if not k6:
        print("k6 is not installed: https://grafana.com/docs/k6/latest/set-up/install-k6/")
        return 2
    summary = HERE / "summary.json"
    proc = work = None
    base = os.environ.get("BACKEND_URL")
    try:
        if not base:
            base = f"http://127.0.0.1:{args.port}"
            work = Path(tempfile.mkdtemp(prefix="finmonitor-k6-"))
            proc = load_test.start_backend(args.port, work)
            asyncio.run(load_test.wait_ready(base, proc))
        code = subprocess.call([k6, "run", "--quiet", "-e", f"BACKEND_URL={base}", "-e", f"VUS={args.vus}", "-e", f"DURATION={args.duration}",
                                f"--summary-export={summary}", str(HERE / "load-test.js")])
        print(f"k6 exit code {code} (non-zero when a threshold is crossed)")
    finally:
        if proc:
            load_test.stop(proc)
        if work:
            shutil.rmtree(work, ignore_errors=True)
    if not summary.exists():
        print("k6 wrote no summary")
        return 1
    return subprocess.call([sys.executable, str(HERE / "parse_k6_summary.py"), str(summary)])


if __name__ == "__main__":
    sys.exit(main())
