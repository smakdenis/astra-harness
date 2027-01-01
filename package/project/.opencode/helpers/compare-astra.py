"""Read-only, paired OpenCode comparison. Does not send prompts or infer quality."""
import argparse
import json
from pathlib import Path
import re
import sqlite3


def require(ok, reason):
    if not ok:
        raise ValueError(reason)


def tokens(t):
    fields = [t[k] for k in ("input", "output", "reasoning")]
    cache = [t["cache"][k] for k in ("read", "write")]
    require(all(type(n) is int and n >= 0 for n in fields + cache) and sum(fields) > 0,
            "Incomplete token meter")
    return sum(fields), sum(cache)


def messages(db, sid):
    return [(kind, mid, json.loads(data)) for kind, mid, data in db.execute(
        "SELECT type,id,data FROM session_message WHERE session_id=? ORDER BY seq", (sid,))]


def task(db, sid, direct):
    rows = messages(db, sid)
    require([x[0] for x in rows] == ["user", "assistant", "idle"] and rows[-1][2]["outcome"] == "succeeded",
            "Expected one completed standalone turn")
    _, mid, user = rows[0]
    _, aid, reply = rows[1]
    require(reply.get("finish") == "stop" and not reply.get("error"), "Unfinished reply")
    model = reply["model"]
    if direct:
        require(model["providerID"] == "openai" and model.get("variant") == "max" and
                re.fullmatch(r"gpt-\d+(?:\.\d+)?-astra", model["id"]), "Expected direct Astra Max")
    else:
        require(model["providerID"] == "astra-auto", "Expected Astra Auto")
    require(not db.execute("SELECT 1 FROM session_part WHERE message_id=? AND type='tool'", (aid,)).fetchone(),
            "Use the artifact benchmark for tools")
    row = db.execute("SELECT permission,parent_id,fork_session_id,revert FROM session_v2 WHERE id=?", (sid,)).fetchone()
    require(row and not any(row[1:]), "Forked, nested or reverted session")
    files = [(f.get("name"), f["mime"], f["data"]) for f in user.get("files", [])]
    require(all(f[2] for f in files) and user["text"].strip(), "Missing prompt or file bytes")
    return (user["text"], files, json.loads(row[0] or "null")), mid, reply


def pair(db, direct, auto):
    original, _, answer = task(db, direct, True)
    candidate, mid, _ = task(db, auto, False)
    require(original == candidate, "Prompt, ordered attachments or permissions differ")
    base, cached = tokens(answer["tokens"])
    suffix = "/turn/" + auto + "/" + mid
    receipts = list(db.execute("SELECT value FROM kv WHERE substr(key, -length(?))=?", (suffix, suffix)))
    require(len(receipts) == 1, "Missing or ambiguous receipt")
    state = json.loads(receipts[0][0])
    bill = state["tokenBill"]
    require(state.get("state") == "accepted" and bill.get("complete") is True, "Unaccepted or unmetered task")
    total = cache = requests = review = 0
    for sid, meta in db.execute("SELECT id,metadata FROM session_v2 WHERE instr(metadata,?)>0", (mid,)):
        link = json.loads(meta)
        if link.get("astraAutoParent") != auto or link.get("astraAutoTurn") != mid:
            continue
        for kind, aid, msg in messages(db, sid):
            if kind != "assistant":
                continue
            require(not db.execute("SELECT 1 FROM session_part WHERE message_id=? AND type='tool'", (aid,)).fetchone(),
                    "Use the artifact benchmark for tools")
            net, extra = tokens(msg["tokens"])
            requests += 1
            total += net
            cache += extra
            if link.get("astraStage") in ("review", "criterion", "design-review"):
                review += net
    require(requests == state["requests"] and total == sum(r["tokens"] for r in bill["rows"]) and
            cache == sum(r["cache"] for r in bill["rows"]), "Child meters disagree with receipt")
    return dict(version=state["version"], baseline=answer["model"]["id"], direct=base, auto=total,
                directCache=cached, autoCache=cache, review=review, requests=requests,
                savingsPct=round(100*(base-total)/base, 2))


def compare(db, pairs):
    seen = set()
    rows = []
    for direct, auto in pairs:
        require(direct != auto and not seen.intersection((direct, auto)), "Repeated session")
        seen.update((direct, auto))
        rows.append(pair(db, direct, auto))
    require(rows and len({(x["version"], x["baseline"]) for x in rows}) == 1, "Mixed releases or baselines")
    totals = {k: sum(x[k] for x in rows) for k in ("direct", "auto", "review", "requests", "directCache", "autoCache")}
    return dict(pairs=rows, **totals, savingsPct=round(100*(1-totals["auto"]/totals["direct"]), 2),
                qualityMeasured=False, newRequests=0)


if __name__ == "__main__":
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("--db", type=Path, default=Path.home()/".local/share/opencode/opencode.db")
    cli.add_argument("--pair", nargs=2, action="append", required=True, metavar=("DIRECT", "AUTO"))
    args = cli.parse_args()
    try:
        with sqlite3.connect(args.db.resolve().as_uri()+"?mode=ro", uri=True) as db:
            db.execute("PRAGMA query_only=ON")
            db.execute("BEGIN")
            print(json.dumps(compare(db, args.pair), indent=2))
    except (sqlite3.Error, KeyError, TypeError, ValueError) as err:
        cli.error(str(err) if type(err) is ValueError else "Unsupported or incomplete local data")
