"""Credit ledger shared by every paid call. Nothing refills it, and no day can spend another day's share."""
import datetime as dt
import os
from contextlib import contextmanager
from contextvars import ContextVar

import store as s

_usage = ContextVar("usage", default=None)
_free = ContextVar("free", default=())
# The largest supported Sonnet request is 64 KiB in and 1,024 tokens out.
# Hold a conservative amount until Anthropic returns its token counts.
CLAUDE_HOLD = 150_000  # microdollars


def _whole(key):
    value = os.getenv(key, "")
    return int(value) if value.isascii() and value.isdigit() and len(value) <= 9 else 0


def free_status(con, provider):
    """Verified capacity: what is left, spread evenly over the days until the credit ends."""
    until, today = os.getenv("SPOOL_CREDITS_UNTIL", ""), dt.datetime.now(dt.UTC).date()
    try:
        days = (dt.date.fromisoformat(until) - today).days + 1
    except ValueError:
        days = 0
    limit = {"deepgram": _whole("SPOOL_DEEPGRAM_FREE_SECONDS"),
             "claude": _whole("SPOOL_CLAUDE_FREE_CENTS") * 10_000}[provider]
    used = s.get(con, "free_used:" + provider, 0)
    paused = bool(until) and s.get(con, "credit_pause:" + provider) == until
    enabled = (days > 0 and limit > 0 and used <= limit
               and os.getenv("SPOOL_FREE_ONLY_VERIFIED") == "1"
               and os.getenv("SPOOL_BUDGET_STOP", "1") == "0"
               and os.getenv("SPOOL_LOCAL_PREVIEW") != "1"
               and not s.get(con, "budget_stop", False)
               and not paused)
    day, before = s.get(con, "free_day:" + provider, ("", 0))
    before = before if day == today.isoformat() else used
    share = before + (limit - before) // max(1, days)
    return {"enabled": enabled, "billing_declined": paused, "until_utc": until, "limit": limit, "used": used,
            "unit": "seconds" if provider == "deepgram" else "microdollars", "day": (today.isoformat(), before),
            "today": share - before, "remaining": max(0, min(limit, share) - used) if enabled else 0}


def left(con, provider, spare=0):
    """What may still be used today by work that must leave a share of the day for stories."""
    account = free_status(con, provider)
    return account["remaining"] - int(account["today"] * spare)


def reserve_free(con, provider, units, spare=0):
    account = free_status(con, provider)
    if not con.in_transaction or type(units) is not int or not 0 < units <= left(con, provider, spare):
        raise s.DeskError("Verified credit unavailable.")
    s.put(con, "free_day:" + provider, account["day"])
    s.put(con, "free_used:" + provider, account["used"] + units)


def credit_declined(provider):
    if provider in _free.get():
        with s.db(write=True) as con:
            s.put(con, "credit_pause:" + provider, os.getenv("SPOOL_CREDITS_UNTIL"))


def cost(counters):
    """What Claude has used so far, in microdollars."""
    return (2 * counters.get("claude_input_tokens", 0) + 10 * counters.get("claude_output_tokens", 0)
            + 4 * counters.get("claude_cache_creation_input_tokens", 0)
            + 2 * counters.get("claude_cache_read_input_tokens", 0))


@contextmanager
def usage(*providers):
    counters = {}
    free, token = _free.set(providers), _usage.set(counters)
    try:
        check()
        yield counters
    finally:
        _usage.reset(token)
        _free.reset(free)
        with s.db(write=True) as con:
            total = s.get(con, "usage", {})
            for key, amount in counters.items():
                total[key] = total.get(key, 0) + amount
            s.put(con, "usage", total)
            # A missing usage report, cancellation or ambiguous charge keeps the hold. Nothing sent, nothing owed.
            if "claude" in providers and counters.get("claude_sent", 0) == counters.get("claude_told", 0):
                s.put(con, "free_used:claude", s.get(con, "free_used:claude", 0) - CLAUDE_HOLD + cost(counters))


def note(key, amount=1):
    counters = _usage.get()
    if counters is not None and type(amount) is int and amount >= 0:
        counters[key] = counters.get(key, 0) + amount


def check():
    if _usage.get() is not None:
        with s.db() as con:
            if not all(free_status(con, name)["enabled"] for name in _free.get()):
                raise s.DeskError("Verified credit stopped.")
