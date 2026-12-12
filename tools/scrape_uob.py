#!/usr/bin/env python3
"""
scrape_uob.py — UOB Malaysia card promotions, as two feeds:

  data/promos/uob.draft.json        the featured CAMPAIGNS on
                                    uob.com.my/personal/promotions/index.page
                                    (bank-run, e.g. "Travel further with daily
                                    cashback"); summarised like the other banks'.
  data/promos/uob-deals.draft.json  the card MERCHANT DEALS behind its Dining /
                                    Shopping / Travel / Lifestyle / Others pages,
                                    a few hundred of them.

Each deal page now loads its deals client-side from a static JSON file

    GET https://www.uob.com.my/web-resources/json/prod/personal/<slug>.json
        (diningdeals, shoppingdeals, traveldeals, lifestyledeals, otherdeals)

listing every deal of the category. Each object's `description` is the same HTML
the old deal cards carried — the offer text, "Offer period: …" and a link to the
deal's terms page — so deals still need no AI step: the bank's own words become
tnc_summary (summary_source "bank") and the period gives end_date. The file also
lists expired deals, so we drop any whose expiryDate has passed, as the site does.

Usage:
  pip install requests beautifulsoup4
  python tools/scrape_uob.py && python tools/merge_campaign.py

--only campaigns|deals runs one feed, so CI can record each feed's result on its own.
"""
from __future__ import annotations

import argparse
import html as htmllib
import re
import sys
from datetime import date
from urllib.parse import urljoin, urlsplit

try:
    import requests
    from bs4 import BeautifulSoup
except ImportError:
    sys.exit("Missing deps. Run:  pip install requests beautifulsoup4")

from promo_feed import BANKS, HEADERS, draft_path, find_period, guess_category, prior_promos, promo_id, save

BASE = "https://www.uob.com.my"
LANDING = f"{BASE}/personal/promotions/index.page"
DEALS_JSON = f"{BASE}/web-resources/json/prod/personal"   # /<slug>.json per category
# (the category's JSON slug, the label the tab shows, the public page)
DEAL_CATEGORIES = [
    ("diningdeals", "Dining", f"{BASE}/personal/promotions/dining-deals.page"),
    ("shoppingdeals", "Shopping", f"{BASE}/personal/promotions/shopping-deals.page"),
    ("traveldeals", "Travel", f"{BASE}/personal/promotions/travel-deals.page"),
    ("lifestyledeals", "Lifestyle", f"{BASE}/personal/promotions/lifestyle-deals.page"),
    ("otherdeals", "Others", f"{BASE}/personal/promotions/other-deals.page"),
]
# Site-wide PDFs every UOB page links in its chrome; never a campaign's T&C.
_CHROME_PDF = re.compile(r"cctips|stc-governing|service-guide|privacy|pn-web-cookies", re.I)
# A tile's button_name is "find out more" or, since 2026-10-31, "<tile name>:find out
# more" with the name often blank. The site's header and footer use the same scheme.
_FEATURED_CTA = re.compile(r"^(?!header|footer|searchbar)[^:]*:?\s*find out more\s*$", re.I)


def _get(session, url, **kw) -> str:
    r = session.get(url, headers=HEADERS, timeout=60, **kw)
    r.raise_for_status()
    r.encoding = "utf-8"   # the server omits the charset; requests would guess Latin-1
    return r.text


def _get_json(session, url, **kw):
    r = session.get(url, headers=HEADERS, timeout=60, **kw)
    r.raise_for_status()
    return r.json()


# ── featured campaigns ──────────────────────────────────────────────────────
def featured_links(landing_html: str) -> list[dict]:
    """The landing page's 'Find out more' tiles: link, heading, blurb."""
    soup = BeautifulSoup(landing_html, "html.parser")
    out, seen = [], set()
    for a in soup.find_all("a", href=True, attrs={"button_name": _FEATURED_CTA}):
        link = urljoin(BASE, a["href"]).split("?")[0]
        if link in seen:
            continue
        seen.add(link)
        box = a
        for _ in range(6):
            box = box.parent
            if box is None or box.find("img"):
                break
        heading = box.find(["h1", "h2", "h3", "h4", "h5"]) if box else None
        para = box.find("p") if box else None
        out.append({"link": link,
                    "title": heading.get_text(" ", strip=True) if heading else "",
                    "desc": para.get_text(" ", strip=True) if para else ""})
    return out


# The landing page sometimes carries a tile staged for another UOB market: e.g. on
# 2026-12-09 "Capture magical moments with UOB Cards" (a Singapore campaign) whose
# go.uob.com/DisneyMY shortlink was never set up and so bounced to uobgroup.com and
# on to uob.com.sg. A tile whose link leaves uob.com.my is not a Malaysian campaign.
_MY_HOST = re.compile(r"(^|\.)uob\.com\.my$", re.I)


def not_malaysian(final_url: str) -> str:
    """Why a featured tile is not a UOB Malaysia campaign, or "" when it is:
    its link ends up outside uob.com.my."""
    host = urlsplit(final_url or "").hostname or ""
    if host and not _MY_HOST.search(host):
        return f"link lands on {host}"
    return ""


def parse_campaign(page_html: str) -> dict:
    soup = BeautifulSoup(page_html, "html.parser")
    meta = lambda prop: (soup.find("meta", property=prop) or {}).get("content", "")  # noqa: E731
    title = re.sub(r"\s*\|.*$", "", meta("og:title") or (soup.title.get_text() if soup.title else ""))
    tnc = ""
    for a in soup.find_all("a", href=True):
        href = a["href"]
        if href.lower().split("?")[0].endswith(".pdf") and not _CHROME_PDF.search(href):
            tnc = urljoin(BASE, href)
            if re.search(r"tnc|terms|t-c", href + a.get_text(" "), re.I):
                break
    for tag in soup(["script", "style"]):
        tag.decompose()
    return {"title": title.strip(), "image": urljoin(BASE, meta("og:image")) if meta("og:image") else "",
            "tnc_link": tnc, "period": find_period(soup.get_text(" "))}


def page_gone(session, url: str) -> bool:
    """True only when the bank has clearly removed a page. A timeout or server error
    says nothing about the campaign, so it does not count."""
    try:
        r = session.get(url, headers=HEADERS, timeout=60)
    except requests.RequestException:
        return False
    return r.status_code in (404, 410) or r.url.split("?")[0] != url


def still_running(prior: dict, featured: set[str], today: str, is_gone) -> list[dict]:
    """Known campaigns the landing page no longer features but whose stated period has
    not ended. The landing page is a short rotating carousel, so leaving it does not
    end a campaign, and the merge would otherwise drop the promo and its summary."""
    return [p for p in prior.values()
            if p.get("link") not in featured
            and (p.get("end_date") or "") >= today
            and not is_gone(p.get("link", ""))]


def scrape_campaigns(session, today: str) -> list[dict]:
    prior = prior_promos("uob")
    promos = []
    featured = featured_links(_get(session, LANDING))
    if not featured:   # a layout change, not an empty campaign list: leave the feed alone
        return []
    for f in featured:
        final_url = f["link"]
        try:
            r = session.get(f["link"], headers=HEADERS, timeout=60)
            r.raise_for_status()
            r.encoding = "utf-8"
            final_url = r.url
            c = parse_campaign(r.text)
        except Exception as e:  # noqa: BLE001
            print(f"   ! {f['link']}: {type(e).__name__}")
            c = {"title": "", "image": "", "tnc_link": "", "period": ""}
        why = not_malaysian(final_url)
        if why:
            print(f"   - skip {f['link']}  {f['title'][:50]} [not a UOB Malaysia campaign: {why}]")
            continue
        pid = promo_id(f["link"])
        title = f["title"] or c["title"]
        promos.append({
            "id": pid, "bank": "uob", "title": title, "desc": f["desc"], "link": f["link"],
            "image": c["image"], "category": guess_category(f"{title} {f['desc']}", "Credit Card"),
            "period": c["period"], "first_seen": (prior.get(pid) or {}).get("first_seen") or today,
            "tnc_link": c["tnc_link"], "tnc_summary": "",
        })
        print(f"   • campaign {pid}  {title[:60]}")
    kept = still_running(prior, {f["link"] for f in featured}, today, lambda u: page_gone(session, u))
    for p in kept:
        print(f"   • campaign {p['id']}  {p.get('title', '')[:60]} [off the landing page, still running]")
    return promos + kept


# ── merchant deals ──────────────────────────────────────────────────────────
def parse_offer(desc_html: str) -> tuple[str, str, str]:
    """A deal card's hidden description -> (offer text, period, terms link)."""
    soup = BeautifulSoup(htmllib.unescape(desc_html or ""), "html.parser")
    a = soup.find("a", href=True)
    link = urljoin(BASE, a["href"]) if a else ""
    # The CMS wraps the whole text in an outer <p>; the lines are the innermost
    # paragraphs and any bullet points (some offers are a <ul>/<ol> of options).
    lines = [" ".join(el.get_text(" ").split()) for el in soup.find_all(["p", "li"])
             if el.name == "li" or not el.find(["p", "li"])]
    lines = [ln for ln in lines if ln]
    offer, period, take_period = [], "", False
    for ln in lines:
        low = ln.lower()
        if low.startswith("for full terms"):
            continue
        m = re.match(r"offer period\s*:?\s*(.*)", ln, re.I)
        if m:
            period = m.group(1).strip()
            take_period = not period
            continue
        if take_period:
            period, take_period = ln, False
            continue
        offer.append(ln)
    return " · ".join(offer), period, link


def deal_key(link: str, title: str) -> str:
    """A deal's stable id across categories: the slug of its own T&C page
    (…/promotions/<slug>.page), or the lower-cased heading when it links to none.
    The old feed keyed on the card's hidden id, which the JSON no longer carries;
    first_seen is instead carried over by T&C link in scrape_deals."""
    if link:
        slug = re.sub(r"\.page$", "", link.split("?")[0].rstrip("/").rsplit("/", 1)[-1], flags=re.I)
        if slug:
            return slug
    return title.lower()


def _root_list(data: dict) -> list:
    """The deals list in a category file: its one key other than totalCount."""
    for k, v in (data or {}).items():
        if k != "totalCount" and isinstance(v, list):
            return v
    return []


def _live(items: list[dict], today_slash: str) -> list[dict]:
    """Drop deals whose expiryDate has passed, exactly as the site's
    category-page-filter.js does (keep when no expiryDate, or expiryDate >= today).
    The JSON file lists every deal ever published, long-expired ones included."""
    return [it for it in items
            if not (it.get("expiryDate") or "").strip()
            or (it.get("expiryDate") or "").strip() >= today_slash]


def parse_deals(items: list[dict], label: str, page: str) -> list[dict]:
    """One category's deal objects (already expiry-filtered) -> deal dicts. Each
    object's `description` is the same HTML the old deal cards carried, so
    parse_offer still turns it into the offer text, period and T&C link."""
    out = []
    for it in items:
        title = " ".join((it.get("heading") or "").split())
        if not title:
            continue
        offer, period, link = parse_offer(it.get("description", ""))
        subs = [s.strip() for s in (it.get("subCategory") or []) if s and s.strip()]
        img = it.get("image") or ""
        out.append({
            "key": deal_key(link, title),
            "title": title,
            "subcategory": ", ".join(subs).title(),
            "category": label,
            "image": urljoin(BASE, img) if img else "",
            "offer": offer, "period": period,
            "link": link or page, "tnc_link": link,
        })
    return out


def scrape_deals(session, today: str) -> list[dict]:
    prior = prior_promos("uob-deals")
    by_link = {p["tnc_link"]: p for p in prior.values() if p.get("tnc_link")}
    today_slash = today.replace("-", "/")
    promos, seen = [], set()
    for slug, label, page in DEAL_CATEGORIES:
        items = _live(_root_list(_get_json(session, f"{DEALS_JSON}/{slug}.json")), today_slash)
        deals = parse_deals(items, label, page)
        print(f"   • {label}: {len(deals)} deals")
        for d in deals:
            if d["key"] in seen:   # listed under two categories: keep the first
                continue
            seen.add(d["key"])
            pid = promo_id(f"uob-deal|{d['key']}")
            # Join on the id, then fall back to the T&C link so a deal keeps its
            # first_seen across the 2026-11 move from card ids to page-slug keys.
            earlier = prior.get(pid) or by_link.get(d["tnc_link"]) or {}
            promos.append({
                "id": pid, "bank": "uob", "title": d["title"], "link": d["link"], "image": d["image"],
                "category": label, "subcategory": d["subcategory"], "period": d["period"],
                "first_seen": earlier.get("first_seen") or today,
                "tnc_link": d["tnc_link"], "tnc_summary": d["offer"], "summary_source": "bank",
            })
    return promos


def run_campaigns(session, today: str) -> int:
    try:
        campaigns = scrape_campaigns(session, today)
    except Exception as e:  # noqa: BLE001 - the deals are independent
        print(f"[uob] campaigns failed: {type(e).__name__}: {e}")
        return 1
    if not campaigns:
        print("[uob] no featured campaigns found on the landing page — its layout may have changed.")
        return 1
    save(draft_path("uob"), {
        "meta": {"bank": "uob", "bank_name": BANKS["uob"], "kind": "campaign", "source": LANDING,
                 "count": len(campaigns), "today": today,
                 "note": "UOB's featured card campaigns. tnc_summary is written from the "
                         "banner + T&C by summarize_campaign.py or the Console."},
        "promotions": campaigns,
    })
    print(f"[uob] {len(campaigns)} campaigns -> data/promos/uob.draft.json. Next: python tools/merge_campaign.py")
    return 0


def run_deals(session, today: str) -> int:
    try:
        deals = scrape_deals(session, today)
    except Exception as e:  # noqa: BLE001
        print(f"[uob] deals failed: {type(e).__name__}: {e}")
        return 1
    if not deals:
        print("[uob] no deals parsed — the deal pages' layout may have changed.")
        return 1
    save(draft_path("uob-deals"), {
        "meta": {"bank": "uob", "bank_name": BANKS["uob"], "kind": "deal",
                 "source": f"{BASE}/personal/promotions/index.page",
                 "count": len(deals), "today": today,
                 "note": "UOB card merchant deals. tnc_summary is the bank's own offer text "
                         "from the deal card (summary_source 'bank'), not an AI summary."},
        "promotions": deals,
    })
    print(f"[uob] {len(deals)} deals -> data/promos/uob-deals.draft.json. Next: python tools/merge_campaign.py")
    return 0


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--only", choices=["campaigns", "deals"], help="run just this feed (default: both)")
    args = ap.parse_args()
    session = requests.Session()
    today = date.today().isoformat()
    status = 0
    if args.only != "deals":
        status |= run_campaigns(session, today)
    if args.only != "campaigns":
        status |= run_deals(session, today)
    return status


if __name__ == "__main__":
    raise SystemExit(main())
