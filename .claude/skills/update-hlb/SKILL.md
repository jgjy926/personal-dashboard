---
name: update-hlb
description: Update the Hong Leong Bank card promos (data/promos/hlb.json) by reading the bank's promotions page in the browser. Use when the user asks to update, refresh or check the Hong Leong / HLB promos.
---

# Update the Hong Leong Bank promos

HLB's firewall blocks scripts (HTTP 567) but shows the page to browsers, so this feed is
updated by hand, when the user asks. Limits that keep it that way:

- Run it only on the user's request. Don't put it on an unattended schedule.
- Read pages as a visitor would, in the built-in browser. Don't disguise a script as a
  browser, call the site's JSON servlet from the page, or use a proxy.
- If the browser gets a block page or a CAPTCHA, stop and tell the user.

## Steps

1. Open https://www.hlb.com.my/en/personal-banking/promotions.html, click **Cards**, then
   **Show More Promotions** under *Latest Promotions* and under *Ending Soon* if shown.
   Element refs go stale after each click, so find the button again each time.
2. Compare *Latest* + *Ending Soon* with `data/promos/hlb.json`, by link without the `?icp=`
   part. Ignore *Past Promotions*, and entries with no offer in them (e.g. the "safer
   checkouts" App OTP notice).
3. Open each promo's page. For known ones check that the period AND the summary still match:
   the bank reuses a page for next month's offer (`cards-acquisition-promotion.html` does),
   and the merge carries the old summary over. For new ones read the offer, period, poster
   and T&C link; amounts are often printed in images, so look at a screenshot. Leave out
   anything you can't read with confidence.
4. Write `data/promos/hlb.draft.json`: `meta` as in the live feed with `today` updated, and
   `promotions` holding every current promo in page order. Copy known entries over whole
   (fixing a changed `period` and its `end_date`), drop the ones that are gone, and add new
   ones with `id` = `promo_feed.promo_id(link)`, `bank`, `title`, `desc`, `link`, `image`,
   `category`, `period`, `first_seen` (today), `tnc_link`, `tnc_summary` (1-3 factual
   sentences). Then:

   ```bash
   python tools/merge_campaign.py
   echo "[hlb] N card promos, read from the bank's page by hand" > <tmpdir>/log-hlb.txt
   python tools/write_status.py --trigger local --step hlb=0 --logdir <tmpdir>
   ```

   Do this even when nothing changed: it resets the 30-day reminder on the Status tab.
5. Tell the user what was added, removed or changed, and ask before committing or pushing.
   The site only updates once it is on `main`.
