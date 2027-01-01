#!/usr/bin/env python3
"""
scrape_campaign.py — Public Bank card-promo PARSER (no LLM, no API key, $0).

Scrapes the two card-specific listing pages (credit + debit), each a grid of
`.grid-item` cards — real title, real detail link, and (from the detail page)
the bank's own full CAMPAIGN POSTER as `image` — not the small landscape crop
the listing thumbnail uses, but the actual flyer graphic (`..._wb.jpg`,
~860x1300-1800px) with the offer, minimum spend, and campaign period printed
on it. That poster is the real source of truth for what a promo actually
offers, since this site publishes almost no separate inline T&C text.

`tnc_link` is captured separately (usually a PDF, occasionally an external
campaign site) — that's the AUTHORITATIVE legal document; the poster is
marketing copy. Enrichment (writing tnc_summary/period) is therefore best done
by VIEWING the poster (a human, or a vision-capable AI via the dashboard's
Card Promos -> Console) rather than trying to parse the PDF. The handful of
promos that DO carry real on-page body text are still captured to
data/campaign_raw/ and folded into campaign_prompt.txt as a secondary path.

Usage:
  pip install requests beautifulsoup4
  python tools/scrape_campaign.py --max 20

Outputs:
  data/campaign_raw/<id>.txt   raw detail-page text per promo (where non-trivial)
  data/promos/pbb.draft.json   title/image(poster)/link/tnc_link/category, tnc_summary ""
  data/campaign_prompt.txt     paste-ready block for the promos with real body text

Then: python tools/merge_campaign.py   (folds into data/promos/pbb.json, keeping
any tnc_summary you already wrote for a given id).
"""
from __future__ import annotations

import argparse
import io
import os
import re
import sys
from datetime import date

try:
    import requests
    from bs4 import BeautifulSoup
except ImportError:
    sys.exit("Missing deps. Run:  pip install requests beautifulsoup4")

# OCR is OPTIONAL — the scraper works fine without it (falls back to whatever
# inline page text exists, usually nothing). Install for best-effort text
# extraction from each poster: `pip install pytesseract Pillow` + the
# Tesseract OCR engine itself (Windows: winget install UB-Mannheim.TesseractOCR;
# Debian/Ubuntu incl. GitHub Actions: apt-get install tesseract-ocr).
try:
    import pytesseract
    from PIL import Image, ImageEnhance, ImageOps
    HAS_OCR = True
except ImportError:
    HAS_OCR = False

from promo_feed import BANKS, HEADERS, ROOT, draft_path, guess_category, prior_promos, promo_id, save

DATA = os.path.join(ROOT, "data")
RAW_DIR = os.path.join(DATA, "campaign_raw")
FEED = "pbb"

BASE = "https://www.pbebank.com"
# Listings to read. All four render real `.grid-item` cards (re-verified 2026-11-01).
#
# Around 2026-10-16 Public Bank cut the credit and debit listings down to a short
# curated set (~25 cards each, down from 130+), moving the catalogue to the combined
# hub. Around 2026-10-29 it cut the hub to 5 cards too; the full catalogue (~140,
# incl. the merchant "PB Privileges" deals) now lives ONLY on latest-promotions.
# The card listings stay first so their default category (Credit/Debit Card) wins
# for the promos they carry; latest-promotions fills in everything else.
LISTINGS = [
    (f"{BASE}/en/promotions/credit-cards-promotions/", "Credit Card"),
    (f"{BASE}/en/promotions/debit-cards-promotions/", "Debit Card"),
    (f"{BASE}/en/promotions/credit-debit-cards-promotions/", "Credit Card"),
    (f"{BASE}/en/promotions/latest-promotions/", "Credit Card"),
]

# latest-promotions covers the whole bank and its filter links are client-side only
# (the server returns all ~140 for any query), so deposits, loans and the like are
# told apart by title. Used only for promos with no summary yet.
_NON_CARD_RE = re.compile(
    r"fixed deposit|\beFD\b|PowerInvest|\beGold\b|first home|hire purchase|vehicle financing"
    r"|dream car|insurance|MyPB App|digital invoicing|update your personal details", re.I)

# Refuse to write a draft when fewer than this share of the promos already
# summarised are still found in the listings. A real bank clear-out removes a few
# at a time; losing most of them at once means the site moved its listings again,
# and writing that draft would delete every summary with it.
MIN_SUMMARISED_KEPT = 0.5


def _abs(url: str) -> str:
    if not url:
        return ""
    return url if url.startswith("http") else f"{BASE}{url}"


def scrape_listing(session, url: str) -> list[dict]:
    """Real cards live in `.grid-item` — a thumbnail <a> (image via data-src,
    lazy-loaded) + an <h3><a> title + a detail link. This is the fix for the
    original bug: scraping *every* `<a href*=/promotions/>` on the page picked
    up top-nav / category-filter links first, which have no image and no body
    text (that's why promos showed up with a blank picture and no T&C)."""
    r = session.get(url, headers=HEADERS, timeout=20)
    r.raise_for_status()
    soup = BeautifulSoup(r.text, "html.parser")
    out = []
    for card in soup.find_all(class_="grid-item"):
        h3 = card.find("h3")
        a_title = h3.find("a", href=True) if h3 else None
        if not a_title:
            continue
        title = a_title.get_text(strip=True)
        link = _abs(a_title["href"])
        img = card.find("img")
        image = ""
        if img:
            image = _abs(img.get("data-src") or img.get("src") or "")
        out.append({"title": title, "link": link, "image": image})
    return out


_ICON_HINT_RE = re.compile(r"icon|logo|floater|favicon", re.I)


def _best_poster(soup) -> str:
    """The listing's `.grid-item` thumbnail (data-src, `..._s.jpg`) is a small,
    cropped landscape preview. Every detail page also lazy-loads a MUCH larger
    poster (`..._wb.jpg`, verified ~860x1300-1800px) as the first non-icon
    `<img class="lazy">` in the page — this is the bank's actual campaign
    flyer, with the offer, minimum spend, and campaign period printed on it as
    a designed graphic (confirmed across multiple promos). That's the real
    "full picture" a user expects, not the small crop, so it's preferred here."""
    for img in soup.find_all("img", class_="lazy"):
        src = img.get("data-src") or img.get("src") or ""
        if not src or _ICON_HINT_RE.search(src) or src.lower().endswith(".svg"):
            continue
        return _abs(src)
    return ""


def ocr_poster_text(session, image_url: str) -> str:
    """Best-effort text extraction from a promo's poster, via local Tesseract
    OCR — free, no API, runs entirely offline. Real-world tested against the
    live posters: it reads plain/small text well (body copy, footers, and
    often the campaign-period line) but FREQUENTLY MISSES large stylized
    numerals — the actual RM amount or "%" is often a huge decorative graphic,
    not real text, and OCR just drops it. So this is a supplementary text
    layer for the free copy-paste-to-any-AI path (campaign_prompt.txt), not a
    substitute for actually looking at the poster — the Console's primary
    flow still hands the AI the image itself so amounts are read correctly.
    Returns "" (never raises) if OCR isn't installed or anything goes wrong."""
    if not HAS_OCR or not image_url:
        return ""
    try:
        r = session.get(image_url, headers=HEADERS, timeout=20)
        r.raise_for_status()
        img = Image.open(io.BytesIO(r.content)).convert("RGB")
        # Grayscale + contrast boost + 2x upscale measurably improved recall in
        # testing against these specific posters (low-contrast text over photo/
        # gradient backgrounds); PSM 11 (sparse text, no layout assumptions)
        # suits a graphic-design poster better than the default "assume a
        # uniform block of text" mode.
        gray = ImageOps.grayscale(img)
        boosted = ImageEnhance.Contrast(gray).enhance(2.5)
        w, h = boosted.size
        upscaled = boosted.resize((w * 2, h * 2))
        text = pytesseract.image_to_string(upscaled, config="--psm 11")
    except Exception:
        return ""
    # OCR noise cleanup: drop very short "lines" (single stray characters from
    # misread decorative graphics/icons are the dominant noise source here)
    # and collapse blank runs.
    lines = [ln.strip() for ln in text.splitlines()]
    lines = [ln for ln in lines if len(ln) >= 3]
    return "\n".join(lines).strip()


def fetch_detail(session, promo: dict) -> tuple[str, str]:
    """Return (raw_body_text, tnc_link). The bank's terms live behind a
    "Terms and Conditions — Click here" link inside `.content` (usually a PDF,
    sometimes an external campaign site) rather than as inline page text, so
    tnc_link is captured as its own field — that's what the card should point
    to for the AUTHORITATIVE legal terms (the poster is marketing copy, not
    the legal document). The poster image itself replaces the small listing
    thumbnail whenever the detail page has one (see _best_poster); og:image is
    a last-resort fallback only if neither is found.

    Sets promo["thumb_only"] when no poster was read, so merge_campaign.py doesn't
    take the listing thumbnail for a new poster (and drops the flag again)."""
    promo["thumb_only"] = True
    try:
        r = session.get(promo["link"], headers=HEADERS, timeout=20)
        r.raise_for_status()
    except Exception as e:
        return f"(could not fetch detail page: {e})", ""
    soup = BeautifulSoup(r.text, "html.parser")

    poster = _best_poster(soup)
    if poster:
        promo["image"] = poster
        del promo["thumb_only"]
    elif not promo.get("image"):
        og = soup.find("meta", property="og:image")
        if og and og.get("content"):
            promo["image"] = _abs(og["content"])

    tnc_link = ""
    content = soup.find(class_="content")
    if content:
        for a in content.find_all("a", href=True):
            label = a.get_text(strip=True).lower()
            if "click here" in label or "terms" in label or a["href"].lower().endswith(".pdf"):
                tnc_link = _abs(a["href"])
                break

    for tag in soup(["script", "style", "nav", "footer", "header"]):
        tag.decompose()
    main = soup.find(class_="content") or soup.find("main")
    text = re.sub(r"\s+\n", "\n", main.get_text(separator=" ", strip=True)) if main else ""
    return text[:4000], tnc_link


_BOILERPLATE_RE = re.compile(
    r"terms\s+and\s+conditions\s*(click here|apply)?", re.I)


def has_real_body(title: str, raw: str) -> bool:
    """Most promos on this site carry NO inline description — the detail page's
    `.content` block is just the title echoed back + a bare "Terms and
    Conditions — Click here" link (captured separately as tnc_link). Strip that
    known boilerplate and the title, and only call it "real body text" if a
    meaningful amount of *other* content remains — otherwise every promo would
    falsely qualify for the LLM-summary flow with nothing worth summarising."""
    if "could not fetch" in raw:
        return False
    stripped = _BOILERPLATE_RE.sub("", raw)
    stripped = stripped.replace(title, "", 1).strip()
    return len(stripped) > 60


def has_summary(promo: dict) -> bool:
    """Summarised at some point: a promo sent back for a new summary (old_summary, see
    merge_campaign.py) must not drop out of the window while it waits."""
    return bool(promo.get("tnc_summary") or promo.get("old_summary"))


def select_promos(listed: list[dict], window: int, summarised_ids: set[str]) -> list[dict]:
    """The top `window` cards of EACH listing (by `rank`, a card's position in the
    listing it sits highest in), PLUS every card that already has a summary in the
    live feed, wherever it now sits (window <= 0 = all).

    The window alone used to be the whole rule, and it silently deleted work: the
    bank adds new promos at the TOP of the listing, so each one pushed the oldest
    card out of the window, and merge_campaign.py then dropped it — summary and
    all — even though the promo was still live. A summary is the one expensive
    field (a human or vision AI reading the poster), so a summarised promo now
    stays for as long as the bank still lists it. The window only bounds how many
    NOT-yet-summarised promos the feed carries.

    The window is per listing, not over the credit + debit listings joined end to
    end: the credit listing alone runs 130+ cards, so a joined window never got
    past it and a debit-only promo (e.g. "RM80 Cash Back on Online Transactions
    with PB Visa Debit Card", 4th on the debit listing) was never scraped.

    A card with no summary yet is also skipped when its title marks it as a non-card
    product (see _NON_CARD_RE)."""
    return [c for c in listed
            if c["id"] in summarised_ids
            or ((window <= 0 or c["rank"] < window) and not _NON_CARD_RE.search(c.get("title", "")))]


def listings_look_moved(listed_ids: set[str], summarised_ids: set[str]) -> bool:
    """True when most already-summarised promos have vanished from the listings at
    once — the signature of the bank moving its pages (as on 2026-10-16), not of
    promos ending. The caller then keeps the live feed instead of overwriting it."""
    if not summarised_ids:
        return False
    return len(summarised_ids & listed_ids) < MIN_SUMMARISED_KEPT * len(summarised_ids)


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--max", type=int, default=20,
                    help="Per-listing window (credit and debit each) for promos without a "
                         "summary (0 = all). Promos already summarised in promotions.json "
                         "are kept wherever they sit.")
    args = ap.parse_args()

    os.makedirs(RAW_DIR, exist_ok=True)
    session = requests.Session()
    today = date.today().isoformat()

    try:
        prior = prior_promos(FEED)
    except Exception:
        prior = {}
    prior_first_seen = {pid: p["first_seen"] for pid, p in prior.items() if p.get("first_seen")}
    summarised_ids = {pid for pid, p in prior.items() if has_summary(p)}

    # Read the WHOLE listing (two page loads, cheap) so a summarised promo that has
    # slid past the window is still recognised as live; the per-promo detail fetch
    # and OCR below are the expensive part, and only run for the selection.
    by_link: dict[str, dict] = {}
    for url, default_cat in LISTINGS:
        print(f"[scrape] listing: {url}")
        for rank, card in enumerate(scrape_listing(session, url)):
            if not card["link"]:
                continue
            if card["link"] in by_link:  # on both listings: keep its higher position
                by_link[card["link"]]["rank"] = min(by_link[card["link"]]["rank"], rank)
                continue
            card["id"] = promo_id(card["link"])
            card["bank"] = FEED
            card["category"] = guess_category(card["title"], default_cat)
            card["rank"] = rank
            by_link[card["link"]] = card
    # Newest first across both listings — the feed's order is the dashboard's order.
    listed = sorted(by_link.values(), key=lambda c: c["rank"])

    if listings_look_moved({c["id"] for c in listed}, summarised_ids):
        still_listed = summarised_ids & {c["id"] for c in listed}
        print(f"[scrape] only {len(still_listed)}/{len(summarised_ids)} already-summarised "
              f"promos are still in the listings ({len(listed)} cards read) — the site has "
              "probably moved its listings. NOT writing a draft, so the live feed and its "
              "summaries stay as they are. Check LISTINGS against pbebank.com.")
        return 1

    promos = select_promos(listed, args.max, summarised_ids)
    if not promos:
        print("[scrape] no promo cards found — the page structure may have changed. "
              "Inspect a listing page's HTML and adjust scrape_listing()'s selector "
              "(currently `.grid-item`).")
        return 1
    beyond = sum(1 for c in promos if args.max > 0 and c["rank"] >= args.max)
    print(f"[scrape] {len(listed)} cards listed; keeping {len(promos)} "
          f"(top {args.max} of each listing + {beyond} already summarised further down), "
          "fetching detail pages…")
    for p in promos:
        del p["rank"]  # selection-only; shifts daily, so keep it out of the feed

    if not HAS_OCR:
        print("[scrape] note: pytesseract/Pillow/Tesseract not installed — skipping OCR "
              "(campaign_prompt.txt will only include the rare promo with real inline text). "
              "pip install pytesseract Pillow, plus the Tesseract engine itself, to enable it.")

    prompt_blocks = []
    ocr_count = 0
    for p in promos:
        raw, tnc_link = fetch_detail(session, p)
        p["period"] = ""
        p["first_seen"] = prior_first_seen.get(p["id"], today)
        p["tnc_link"] = tnc_link
        p["tnc_summary"] = ""

        # OCR only feeds the summary prompt, so skip it for promos that have one.
        ocr_text = "" if prior.get(p["id"], {}).get("tnc_summary") else ocr_poster_text(session, p.get("image", ""))
        if ocr_text:
            ocr_count += 1
        combined = (raw + "\n\n" + ocr_text).strip() if ocr_text else raw
        has_body = has_real_body(p["title"], combined)
        if has_body:
            with open(os.path.join(RAW_DIR, f"{p['id']}.txt"), "w", encoding="utf-8") as f:
                f.write(f"TITLE: {p['title']}\nLINK: {p['link']}\nTNC: {tnc_link}\n\n"
                        f"PAGE TEXT:\n{raw}\n\n"
                        f"OCR OF POSTER (best-effort — often misses large stylized numbers/amounts "
                        f"drawn as graphics; verify amounts against the image itself):\n{ocr_text}\n")
            prompt_blocks.append(
                f"### id: {p['id']}\nTITLE: {p['title']}\nPAGE TEXT: {raw[:1000]}\n"
                f"OCR OF POSTER (noisy, may miss large numbers — verify against the image): {ocr_text[:1500]}\n")
        src = "page" if has_real_body(p["title"], raw) else ("ocr" if ocr_text else "none")
        tag = f"poster+{src}-text" if has_body else ("poster only" if p.get("image") else "no image/T&C found")
        print(f"   • {p['id']}  {p['title'][:50]:<50} [{tag}]")

    new_today = sum(1 for p in promos if p["first_seen"] == today)
    draft = {
        "meta": {"bank": FEED, "bank_name": BANKS[FEED], "kind": "campaign",
                 "source": LISTINGS[0][0], "count": len(promos),
                 "today": today, "new_today": new_today,
                 "note": "Each promo's `image` is the bank's full campaign poster (offer, minimum "
                         "spend and period are printed on it); tnc_summary/period are read from it "
                         "and the T&C by summarize_campaign.py or the Console. tnc_link is the "
                         "authoritative terms."},
        "promotions": promos,
    }
    save(draft_path(FEED), draft)

    if prompt_blocks:
        instruction = (
            "You are summarising Malaysian credit-card promotions from a mix of page text and "
            "OCR'd poster text. The OCR text is NOISY and frequently MISSES large stylized numbers "
            "(the RM amount or %% is often a big decorative graphic OCR can't read) — if an amount "
            "is unclear or missing, say so rather than guessing. For EACH id below, return STRICT "
            "JSON: an object mapping id -> {\"period\": \"<campaign period or ''>\", \"tnc_summary\": "
            "\"<=60 words covering the main offer, minimum spend/criteria, cap, and expiry>\"}. "
            "Do not invent terms not present in the text.\n\n"
        )
        with open(os.path.join(DATA, "campaign_prompt.txt"), "w", encoding="utf-8") as f:
            f.write(instruction + "\n".join(prompt_blocks))
        print(f"\n[scrape] {len(prompt_blocks)}/{len(promos)} promos have usable text (page and/or OCR) "
              "-> data/campaign_prompt.txt")
        print("Optional (free): paste it into any AI (vision not required for this path) for summaries, then merge.")
    if ocr_count:
        print(f"[scrape] OCR extracted text from {ocr_count}/{len(promos)} posters.")
    print(f"[scrape] Every promo's poster image is captured as `image` — enrich via the dashboard's "
          "Card Promos -> Console (view each poster with a vision-capable AI) for the main path.")

    print("[scrape] wrote data/promos/pbb.draft.json" + (", data/campaign_raw/*.txt" if prompt_blocks else ""))
    print("Next: python tools/merge_campaign.py")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
