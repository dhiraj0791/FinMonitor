"""Run with the BACKEND's Python (it imports the app). Prints every HTTP route as JSON: method, path, whether it
requires a signed-in user / a reviewer, and whether its handler calls the rate limiter.

The caller sets DATABASE_URL / SECRET_KEY to throwaway values, so importing the app touches no real data.
"""

import inspect
import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "backend"))

from fastapi.routing import APIRoute  # noqa: E402

from app.api.deps import get_current_user, get_reviewer  # noqa: E402
from app.main import app  # noqa: E402


def calls(dependant) -> set:
    found = {dependant.call}
    for d in dependant.dependencies:
        found |= calls(d)
    return found


rows = []
for route in app.routes:
    if not isinstance(route, APIRoute):
        continue
    deps = calls(route.dependant)
    try:
        source = inspect.getsource(route.endpoint)
    except (OSError, TypeError):
        source = ""
    for method in sorted(route.methods):
        rows.append({
            "method": method, "path": route.path, "handler": f"{route.endpoint.__module__}.{route.endpoint.__name__}",
            "auth": get_current_user in deps, "reviewer": get_reviewer in deps,
            "rate_limited": "enforce(" in source, "file": inspect.getsourcefile(route.endpoint) or "",
            "line": inspect.getsourcelines(route.endpoint)[1] if source else 0,
        })
print(json.dumps(rows))
