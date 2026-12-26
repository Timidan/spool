"""Conservative, shared admission ledger. No automatic refunds or calendar resets."""
import datetime as dt
import os
from contextlib import contextmanager
from contextvars import ContextVar
from zoneinfo import ZoneInfo

import store as s

_usage = ContextVar("usage", default=None)
_guard = ContextVar("guard", default=None)


def cents(key):
    value = os.getenv("SPOOL_" + key + "_CENTS", "0")
    return int(value) if value.isascii() and value.isdigit() and len(value) <= 5 else -1


def status(con):
    limit = cents("BUDGET")
    protected = cents("OWNER_RESERVE")
    until = os.getenv("SPOOL_BUDGET_UNTIL", "")
    try:
        valid = dt.datetime.now(ZoneInfo("Africa/Lagos")).date() <= dt.date.fromisoformat(until)
    except ValueError:
        valid = False
    stopped = s.get(con, "budget_stop", False)
    enabled = (valid and 0 < limit <= 3000 and 0 <= protected <= limit and not stopped
               and os.getenv("SPOOL_BUDGET_STOP", "0") == "0" and os.getenv("SPOOL_LOCAL_PREVIEW") != "1")
    reserved = s.get(con, "reserved", 0)
    return {"enabled": enabled, "stopped": stopped, "until": until, "limit": limit, "reserved": reserved,
                "remaining": max(0, limit - reserved) if enabled else 0, "protected": protected}


def available(con, kind):
    state = status(con)
    cost = cents(kind.upper())
    margin = 0 if kind == "owner" else state["protected"]
    return state["enabled"] and kind in ("owner", "clips", "live", "ask", "drill") and 0 < cost <= state["remaining"] - margin


def reserve(con, kind):
    """Call in the same BEGIN IMMEDIATE transaction as any public attempt slot."""
    if not con.in_transaction or not available(con, kind):
        raise s.DeskError("Editing budget unavailable. Review the limit and deadline.")
    s.put(con, "reserved", s.get(con, "reserved", 0) + cents(kind.upper()))
    attempts = s.get(con, "reservations", {})
    attempts[kind] = attempts.get(kind, 0) + 1
    s.put(con, "reservations", attempts)


@contextmanager
def usage():
    counters = {}
    token = _usage.set(counters)
    try:
        check()
        yield counters
    finally:
        _usage.reset(token)
        with s.db(write=True) as con:
            total = s.get(con, "usage", {})
            for key, amount in counters.items():
                total[key] = total.get(key, 0) + amount
            s.put(con, "usage", total)


def note(key, amount=1):
    counters = _usage.get()
    if counters is not None and type(amount) is int and amount >= 0:
        counters[key] = counters.get(key, 0) + amount


@contextmanager
def guard(validate):
    token = _guard.set(validate)
    try:
        yield
    finally:
        _guard.reset(token)


def check():
    if _usage.get() is not None:
        with s.db() as con:
            state = status(con)
            if not state["enabled"] or state["reserved"] > state["limit"]:
                raise s.DeskError("Editing budget stopped.")
    if validate := _guard.get():
        validate()
