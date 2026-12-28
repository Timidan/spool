"""Setup and checks, run by hand on the Sprite, and the nights, run by Fly's alarm."""
import argparse
import asyncio

import httpx

import cut_client
import editor
import night
import providers
import store as s


async def nights():
    """The server does the listening, so that its locks and limits hold. This knocks once and waits for it to finish."""
    await providers._until(providers.folder, 400)   # without Box no story can be made, and the next hour is soon enough
    async with httpx.AsyncClient(base_url="http://127.0.0.1:8080", trust_env=False, timeout=840) as server:
        for _ in range(30):   # it starts together with the Sprite
            try:
                await server.get("/health")
                break
            except httpx.TransportError:
                await asyncio.sleep(1)
        reply = await server.post("/api/night/all", headers={
            "Origin": s.ORIGIN, "X-Spool-Night": (s.DATA / "night.key").read_text()})
    print(reply.status_code, reply.text[:300])
    raise SystemExit(reply.status_code != 200)


async def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("task", choices=["setup", "check", "night"])
    task = parser.parse_args().task
    if task == "night":
        await nights()
    if task == "setup":
        await providers.folder(create=True)
        await providers.ensure_index(create=True)
        await providers.index_sentences([{"id": note["ref"], "version": note["ref"], "text": " ".join(note["lines"])}
                                         for note in night.sample_notes()])
    for label, call in (("connectors", providers.connected), ("box folder", providers.folder),
                        ("pinecone", providers.ensure_index), ("cutter", cut_client.health), ("editor", editor.health)):
        try:
            print(label, await call() or "ok")
        except RuntimeError as error:
            print(label, "unavailable:", error)


if __name__ == "__main__":
    asyncio.run(main())
