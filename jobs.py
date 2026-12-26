"""Private, synchronous entry points for Sprites exec and Studio."""
import argparse
import asyncio
import datetime as dt
import json
import time

import archive
import cut_client
import editor
import providers
import store as s
import weave


async def execute(kind, *, scheduled=False, **options):
    started = time.time()
    origin = "scheduled" if scheduled else "manual"
    if kind in ("nightly", "sunday"):
        options["period"] = options.get("period") or weave.closed_period(
            kind, dt.datetime.fromtimestamp(started, archive.ZONE))
        if not scheduled:
            origin = "manual recovery"
    result = {}
    status = "interrupted"
    try:
        async with asyncio.timeout((58 if kind == "sync" else 585) if scheduled else 85):
            if kind == "sync":
                result, _ = await archive.sync()
            elif kind == "recover":
                result = await weave.recover(options["ident"])
            else:
                result = await weave.run(kind, origin=origin, **options)
        status = result.get("status", "synced")
        return result
    except (cut_client.CutError, providers.ProviderError, editor.EditorError, s.DeskError, TimeoutError) as exc:
        status = str(exc) or "Request timed out."
        if isinstance(exc, s.DeskError):
            raise
        raise s.DeskError(status, getattr(exc, "status_code", 503)) from None
    finally:
        with s.db(write=True) as con:
            entries = s.get(con, "jobs", [])
            entry = {"kind": kind, "at": started, "elapsed_ms": round((time.time()-started)*1000),
                         "origin": origin, "status": status, "period": str(options.get("period") or ""),
                         "reason": result.get("reason"), "episode": result.get("id") or options.get("ident")}
            s.put(con, "jobs", [entry, *entries[:19]])


async def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("task", nargs="?", choices=["sync", "nightly", "sunday", "check", "setup-box", "setup-index"])
    parser.add_argument("--period", type=dt.date.fromisoformat)
    parser.add_argument("--scheduled", action="store_true")
    parser.add_argument("--consent", choices=[editor.NOTICE])
    parser.add_argument("--recover", metavar="EPISODE_ID")
    args = parser.parse_args()
    if bool(args.task) == bool(args.recover):
        parser.error("Choose one task or --recover EPISODE_ID.")
    if args.scheduled and (args.task not in ("nightly", "sunday", "sync") or args.consent):
        parser.error("Automation uses the configured schedule consent.")
    if args.task not in ("nightly", "sunday") and (args.period or args.consent):
        parser.error("Only nightly and sunday accept a period or consent.")
    if args.task in ("nightly", "sunday") and not args.scheduled and not (args.period and args.consent):
        parser.error("Manual recovery requires --period and --consent.")
    s.init()
    if args.task == "setup-box":
        await providers.folders(create=True)
    elif args.task == "setup-index":
        await providers.ensure_index(create=True)
    elif args.task == "check":
        for label, call in (("connectors", providers.connected), ("cutter", cut_client.health),
                            ("editor", editor.health)):
            try:
                result = await call()
                if label == "connectors":
                    with s.db(write=True) as con:
                        s.put(con, "connectors_connected", result)
                print(label, result)
            except RuntimeError:
                print(label, "unavailable")
    else:
        if args.recover:
            result = await execute("recover", ident=args.recover)
        else:
            result = await execute(args.task, scheduled=args.scheduled, period=args.period, consent=args.consent)
        print(json.dumps({"result": result.get("status", "synced")}))


if __name__ == "__main__":
    try:
        asyncio.run(main())
    except (s.DeskError, providers.ProviderError) as exc:
        raise SystemExit(str(exc)) from None
