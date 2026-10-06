"""Simple sliding-window rate limiting for abuse-prone endpoints.

    login / register        per client IP and per email     RATE_LIMIT_AUTH_PER_MINUTE
    classify                per user                        RATE_LIMIT_CLASSIFY_PER_MINUTE
    forecast generation     per user                        RATE_LIMIT_GENERATE_PER_MINUTE
    feedback submission     per user                        RATE_LIMIT_FEEDBACK_PER_MINUTE
    review decisions        per reviewer                    RATE_LIMIT_REVIEW_PER_MINUTE

Exceeding a limit returns 429 with Retry-After. No accounts are locked, so an attacker can't lock
a victim out; they only slow themselves down.

ponytail: in-memory and per process. Behind several workers or servers each keeps its own
counters (effective limit x workers); move to a shared store (e.g. Redis) when scaling out.
Behind a reverse proxy, run uvicorn with --proxy-headers so request.client is the real IP.
"""

import math
import threading
import time
from collections import defaultdict, deque

from fastapi import Request

from app.core.config import get_settings
from app.core.errors import AppError

WINDOW_SECONDS = 60.0


class RateLimitedError(AppError):
    status_code = 429
    code = "rate_limited"

    def __init__(self, retry_after: int) -> None:
        super().__init__("Too many requests. Please wait and try again.")
        self.retry_after = retry_after


class SlidingWindowLimiter:
    def __init__(self) -> None:
        self._hits: dict[str, deque[float]] = defaultdict(deque)
        self._lock = threading.Lock()

    def hit(self, key: str, limit: int, window: float = WINDOW_SECONDS, now: float | None = None) -> None:
        now = time.monotonic() if now is None else now
        with self._lock:
            q = self._hits[key]
            while q and q[0] <= now - window:
                q.popleft()
            if len(q) >= limit:
                raise RateLimitedError(max(1, math.ceil(q[0] + window - now)))
            q.append(now)
            if len(self._hits) > 100_000:  # bound memory: drop idle keys
                for k in [k for k, v in self._hits.items() if not v]:
                    del self._hits[k]

    def reset(self) -> None:
        with self._lock:
            self._hits.clear()


limiter = SlidingWindowLimiter()


def client_ip(request: Request) -> str:
    return request.client.host if request.client else "unknown"


def enforce(scope: str, key: str, setting: str) -> None:
    s = get_settings()
    if s.RATE_LIMIT_ENABLED:
        limiter.hit(f"{scope}:{key}", getattr(s, setting))
