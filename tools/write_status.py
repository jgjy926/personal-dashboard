#!/usr/bin/env python3
"""
write_status.py — record what each data source did on this CI run, for the
dashboard's Status tab. Stdlib only, no network.

Every fetch/scrape step in refresh.yml is best-effort (continue-on-error), and
each refuses to overwrite its feed when it gets nothing back. That keeps the
site up, but it also hides a broken source: the previous feed survives and
looks fine. Freshness catches a feed that stops changing, but not one that is
limping — Public Bank's listings moving on 2026-10-16 still produced a feed,
just with 31 promos missing. So each run writes down, per source:

  result       "ok" | "degraded" | "fail" for the last run that actually tried this
               source; "degraded" is a step that exited 0 but ingested under half
               its series (the macro engine scores on stale data rather than fail)
  at           when that was
  error        the failing line from the step's log (fail and degraded only)
  note         the step's own one-line summary, e.g. "136 cards listed" (ok only)
  last_ok_at   the last run it fully succeeded, carried across runs
  fail_streak  consecutive failed or degraded runs, carried across runs
  via          "local" when the run was tools/refresh_local.py on a PC, not CI

A source the run skipped (the push-triggered fast path skips the promo scrape
and the engine) keeps its previous record untouched, so the page always shows
the last real attempt.

Usage (refresh.yml, after every fetch step, `if: always()`):
  python tools/write_status.py --trigger push \
      --step macro=success --step engine=skipped \
      --outcomes "$RUNNER_TEMP/scrape-outcomes" --logdir "$RUNNER_TEMP"

--step takes a GitHub step outcome (success/failure/cancelled/skipped) or an
exit code; --outcomes is a file of `key=exitcode` lines (the per-bank scrapers
share one step); --logdir holds `log-<key>.txt` files to pull errors/notes from.
"""
from __future__ import annotations

import argparse
import json
import os
import re
import sys
from datetime import datetime, timezone

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
STATUS = os.path.join(ROOT, "data", "status.json")

_ERROR_HINT = re.compile(r"fail|error|refus|may have changed|moved|not found|timed? ?out|exception", re.I)
# A step's summary line: "[scrape] 136 cards listed; keeping 53 …", "[hlb] 7 card promos -> …",
# "[merge] pbb.json: 53 promos, …". Tagged and carrying a number.
_NOTE_LINE = re.compile(r"^\[\w+\]\s.*\d")
_NOISE = re.compile(r"^(Next:|Optional|hint:|::)", re.I)
# The engine's ingest summary, after its logger's timestamp prefix:
# "… INFO    [ingest] 1/84 series OK, 0 new obs, 1 revisions, FAILED: PERMIT, HOUST, …"
_INGEST = re.compile(r"\[ingest\] (\d+)/(\d+) series OK.*")
_INGEST_FAILED = re.compile(r"\[ingest\] \S+: FAILED -- (.*)")
INGEST_DEGRADED_BELOW = 0.5     # share of series ingested; "most failed" = degraded


def normalise(outcome: str) -> str | None:
    """'ok' / 'fail', or None for a step that did not run this time."""
    o = (outcome or "").strip().lower()
    if o in ("", "skipped"):
        return None
    if o in ("success", "0"):
        return "ok"
    return "fail"   # failure, cancelled, any non-zero exit code


def read_log(logdir: str | None, key: str) -> list[str]:
    if not logdir:
        return []
    path = os.path.join(logdir, f"log-{key}.txt")
    try:
        with open(path, encoding="utf-8", errors="replace") as f:
            return [ln.strip() for ln in f.read().splitlines() if ln.strip()]
    except OSError:
        return []


def error_line(lines: list[str]) -> str:
    """The line that says what broke: the last one that sounds like an error
    (a traceback's final line qualifies), else simply the last line."""
    lines = [ln for ln in lines if not _NOISE.match(ln)]
    for ln in reversed(lines):
        if _ERROR_HINT.search(ln):
            return ln[:300]
    return lines[-1][:300] if lines else ""


def note_line(lines: list[str]) -> str:
    for ln in lines:
        if _NOTE_LINE.match(ln) and not _NOISE.match(ln):
            return ln[:200]
    return ""


def ingest_summary(lines: list[str]) -> re.Match | None:
    """The last ingest summary in a step's log, or None for a step without one."""
    for ln in reversed(lines):
        m = _INGEST.search(ln)
        if m:
            return m
    return None


def degraded_error(summary: re.Match | None, lines: list[str]) -> str:
    """Why an ok-exiting step is really degraded, or "" if it is not. The engine
    exits 0 and rebuilds its feed however little it ingested, so its outcome alone
    reported ok through a week of 1/84 series (2026-10-26 onwards)."""
    if not summary:
        return ""
    good, total = int(summary[1]), int(summary[2])
    if not total or good / total >= INGEST_DEGRADED_BELOW:
        return ""
    cause = next((m[1] for m in map(_INGEST_FAILED.search, lines) if m), "")
    return f"only {good}/{total} series ingested" + (f": {cause}" if cause else "")


def update(prior: dict, result: str | None, lines: list[str], now: str, trigger: str = "") -> dict:
    """The new record for one source. A skipped source keeps its prior record."""
    if result is None:
        return prior
    summary = ingest_summary(lines) if result == "ok" else None
    degraded = degraded_error(summary, lines)
    if degraded:
        result = "degraded"
    rec = {"result": result, "at": now,
           "last_ok_at": now if result == "ok" else prior.get("last_ok_at", ""),
           "fail_streak": 0 if result == "ok" else int(prior.get("fail_streak", 0)) + 1}
    if trigger == "local":
        rec["via"] = "local"
    if result == "fail":
        rec["error"] = error_line(lines) or "step failed (no log captured)"
    elif degraded:
        rec["error"] = degraded[:300]
    else:
        note = summary[0][:200] if summary else note_line(lines)
        if note:
            rec["note"] = note
    return rec


def parse_pairs(items: list[str]) -> dict[str, str]:
    out = {}
    for item in items:
        k, _, v = item.partition("=")
        if k.strip():
            out[k.strip()] = v.strip()
    return out


def merge_docs(a: dict, b: dict) -> dict:
    """Two runs' status.json, combined: per source the record with the later `at`,
    and the later run's header. Every run rewrites the file, so two overlapping runs
    (a push during the daily refresh) always conflict on it; a line merge of JSON is
    meaningless, and before this the conflict aborted commit_feeds.sh's rebase and
    lost the later run's whole feed commit."""
    newer = b if b.get("generated_at", "") >= a.get("generated_at", "") else a
    sources = dict(a.get("sources") or {})
    for k, rec in (b.get("sources") or {}).items():
        if rec.get("at", "") >= sources.get(k, {}).get("at", ""):
            sources[k] = rec
    return {**newer, "sources": dict(sorted(sources.items()))}


def merge_driver(ours: str, theirs: str) -> int:
    """git merge driver (`%A %B`): writes the merged doc over `ours`. Wired up by
    tools/commit_feeds.sh with .gitattributes `data/status.json merge=status-json`."""
    docs = []
    for path in (ours, theirs):
        try:
            with open(path, encoding="utf-8") as f:
                docs.append(json.load(f))
        except (OSError, ValueError):
            docs.append({})
    with open(ours, "w", encoding="utf-8") as f:
        json.dump(merge_docs(*docs), f, indent=2, ensure_ascii=False)
        f.write("\n")
    return 0


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--step", action="append", default=[], help="key=outcome (repeatable)")
    ap.add_argument("--outcomes", help="file of key=exitcode lines")
    ap.add_argument("--logdir", help="directory holding log-<key>.txt files")
    ap.add_argument("--trigger", default="", help="github.event_name, or `local`")
    ap.add_argument("--out", default=STATUS)
    ap.add_argument("--merge-driver", nargs=2, metavar=("OURS", "THEIRS"),
                    help="act as a git merge driver for status.json instead")
    args = ap.parse_args(argv)
    if args.merge_driver:
        return merge_driver(*args.merge_driver)

    steps = parse_pairs(args.step)
    if args.outcomes:
        try:
            with open(args.outcomes, encoding="utf-8") as f:
                steps.update(parse_pairs(f.read().split()))
        except OSError:
            pass   # the scrape step did not run (fast path)

    try:
        with open(args.out, encoding="utf-8") as f:
            prior = json.load(f)
    except (OSError, ValueError):
        prior = {}
    sources = dict(prior.get("sources") or {})

    now = datetime.now(timezone.utc).replace(microsecond=0).isoformat()
    for key, outcome in steps.items():
        if normalise(outcome) is None and key not in sources:
            continue   # skipped, and never run before: nothing to record yet
        sources[key] = update(sources.get(key) or {}, normalise(outcome),
                              read_log(args.logdir, key), now, args.trigger)

    server, repo, run_id = (os.environ.get(k, "") for k in
                            ("GITHUB_SERVER_URL", "GITHUB_REPOSITORY", "GITHUB_RUN_ID"))
    doc = {
        "generated_at": now,
        "run": {"trigger": args.trigger,
                "url": f"{server}/{repo}/actions/runs/{run_id}" if run_id else ""},
        "sources": dict(sorted(sources.items())),
    }
    os.makedirs(os.path.dirname(args.out), exist_ok=True)
    with open(args.out, "w", encoding="utf-8") as f:
        json.dump(doc, f, indent=2, ensure_ascii=False)
        f.write("\n")
    ran = {k: v for k, v in steps.items() if normalise(v)}
    failed = [k for k in ran if sources[k]["result"] != "ok"]
    print(f"[status] {len(ran)} sources ran, {len(failed)} failed"
          + (f": {', '.join(failed)}" if failed else "") + f" -> {os.path.relpath(args.out, ROOT)}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
