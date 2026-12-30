#!/usr/bin/env python3
"""
refresh_local.py — refresh the Public Bank promos from your own PC and publish them.

Since 2026-12-18 www.pbebank.com closes the connection on every GitHub Actions run
(12 in a row, whatever region the runner was in) while it still answers a home
connection normally. So refresh.yml no longer scrapes Public Bank; this does the same
three steps here instead and pushes the result, which redeploys the site:

    scrape_campaign.py  ->  merge_campaign.py  ->  write_status.py  ->  git push

Your checkout is never touched: the work happens in a temporary git worktree of
origin/main, so it doesn't matter which branch you are on or what is uncommitted, and
the scraper that runs is always the published one. If somebody pushes meanwhile (the
daily CI run, a Console publish) the draft is merged again into THEIR feed, so a
summary published during the scrape is kept.

Usage:
  pip install requests beautifulsoup4
  python tools/refresh_local.py             # scrape, commit, push
  python tools/refresh_local.py --dry-run   # everything except the push

Exit code: 0 published (or nothing changed), 1 the scrape failed (recorded on the
Status tab), 2 git could not reach or update GitHub.
"""
from __future__ import annotations

import argparse
import os
import shutil
import subprocess
import sys
import tempfile

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
FEED = "pbb"
SCRAPE = ["tools/scrape_campaign.py", "--max", "15"]
MESSAGE = "chore: refresh Public Bank promos (local run)"
PUSH_ATTEMPTS = 4
# UTF-8 output, because a promo title outside the Windows code page would otherwise
# crash the scraper's print() once its output goes to a pipe. No git password prompt:
# nobody is there to answer one in a scheduled run.
ENV = {**os.environ, "PYTHONUTF8": "1", "GIT_TERMINAL_PROMPT": "0"}


def git(*args: str, cwd: str, check: bool = True) -> subprocess.CompletedProcess:
    return subprocess.run(["git", *args], cwd=cwd, env=ENV, check=check, timeout=120,
                          capture_output=True, text=True, encoding="utf-8", errors="replace")


def tool(tree: str, *args: str) -> None:
    subprocess.run([sys.executable, *args], cwd=tree, env=ENV, check=True, timeout=120)


def scrape(tree: str, logdir: str) -> int:
    """Run the scraper, showing its output and keeping it for write_status.py."""
    with open(os.path.join(logdir, f"log-{FEED}.txt"), "w", encoding="utf-8") as log:
        p = subprocess.Popen([sys.executable, "-u", *SCRAPE], cwd=tree, env=ENV, text=True,
                             encoding="utf-8", errors="replace",
                             stdout=subprocess.PIPE, stderr=subprocess.STDOUT)
        for line in p.stdout:
            print(line, end="")
            log.write(line)
        return p.wait()


def publish(tree: str, work: str, rc: int, dry_run: bool) -> bool:
    """Commit this run's result on top of the newest origin/main and push it. When the
    push loses a race, start again from what landed rather than rebase: the feeds are
    generated files, and merging the draft is repeatable."""
    draft = os.path.join(tree, "data", "promos", f"{FEED}.draft.json")
    kept = os.path.join(work, "draft.json")
    if rc == 0:
        shutil.move(draft, kept)
    for attempt in range(1, PUSH_ATTEMPTS + 1):
        git("fetch", "origin", "main", cwd=tree)
        git("reset", "--hard", "FETCH_HEAD", cwd=tree)
        if rc == 0:
            shutil.copyfile(kept, draft)
            tool(tree, "tools/merge_campaign.py")
        tool(tree, "tools/write_status.py", "--trigger", "local",
             "--step", f"{FEED}={rc}", "--logdir", work)
        git("add", f"data/promos/{FEED}.json", "data/status.json", cwd=tree)
        if git("diff", "--cached", "--quiet", cwd=tree, check=False).returncode == 0:
            print("[local] nothing changed")
            return True
        git("commit", "-m", MESSAGE, cwd=tree)
        if dry_run:
            print(git("show", "--stat", "--format=%s", "HEAD", cwd=tree).stdout.strip())
            print("[local] dry run: not pushed")
            return True
        pushed = git("push", "origin", "HEAD:main", cwd=tree, check=False)
        if pushed.returncode == 0:
            print("[local] pushed; the site redeploys in about a minute")
            return True
        print(f"[local] push rejected ({attempt}/{PUSH_ATTEMPTS}): {pushed.stderr.strip()[-300:]}")
    return False


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__,
                                 formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--dry-run", action="store_true", help="do everything except the push")
    args = ap.parse_args()

    work = tempfile.mkdtemp(prefix="promo-refresh-")
    tree = os.path.join(work, "tree")
    try:
        git("fetch", "origin", "main", cwd=ROOT)
        git("worktree", "add", "--detach", tree, "FETCH_HEAD", cwd=ROOT)
        rc = scrape(tree, work)
        if rc != 0:
            print(f"[local] the scrape failed (exit {rc}); the live feed stays as it is")
        if not publish(tree, work, rc, args.dry_run):
            print("[local] could not push; nothing was published")
            return 2
        return 0 if rc == 0 else 1
    except (subprocess.CalledProcessError, subprocess.TimeoutExpired) as e:
        print(f"[local] {' '.join(map(str, e.cmd))} failed: {str(e.stderr or e).strip()[-400:]}")
        return 2
    finally:
        git("worktree", "remove", "--force", tree, cwd=ROOT, check=False)
        shutil.rmtree(work, ignore_errors=True)


if __name__ == "__main__":
    raise SystemExit(main())
