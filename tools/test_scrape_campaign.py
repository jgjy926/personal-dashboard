#!/usr/bin/env python3
"""Unit tests for the promo selection rule in tools/scrape_campaign.py — no network.

    python -m unittest discover -s tools -p 'test_*.py'

The bug this guards: the bank adds new promos at the TOP of its listing, so a fixed
"first N cards" window pushed older promos out, and the merge then deleted them
along with the summaries written for them — while they were still live. The feed
sat at exactly 15 even after 19 promos had been summarised.
"""
from __future__ import annotations

import os
import sys
import types
import unittest

# The test job installs no scraper deps; selection is pure, so stub the imports.
for mod in ("requests", "bs4"):
    if mod not in sys.modules:
        try:
            __import__(mod)
        except ImportError:
            stub = types.ModuleType(mod)
            stub.BeautifulSoup = object
            sys.modules[mod] = stub

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import scrape_campaign as sc  # noqa: E402


def cards(n, prefix="p"):
    return [{"id": f"{prefix}{i}", "title": f"Promo {i}", "rank": i} for i in range(n)]


def ranked(ids):
    return [{"id": pid, "rank": i} for i, pid in enumerate(ids)]


class TestSelectPromos(unittest.TestCase):
    def test_window_alone_keeps_the_top_of_the_listing(self):
        got = sc.select_promos(cards(30), 15, set())
        self.assertEqual([c["id"] for c in got], [f"p{i}" for i in range(15)])

    def test_summarised_promo_pushed_past_the_window_is_kept(self):
        # Two new promos land on top; the summarised p13/p14 slide to 15/16.
        listed = ranked(["new1", "new2"] + [f"p{i}" for i in range(20)])
        got = [c["id"] for c in sc.select_promos(listed, 15, {"p13", "p14", "p19"})]
        self.assertEqual(len(got), 18)
        for pid in ("new1", "new2", "p13", "p14", "p19"):
            self.assertIn(pid, got)
        self.assertNotIn("p15", got, "unsummarised promos past the window stay out")

    def test_listing_order_is_preserved(self):
        got = [c["id"] for c in sc.select_promos(cards(20), 3, {"p10", "p5"})]
        self.assertEqual(got, ["p0", "p1", "p2", "p5", "p10"])

    def test_summarised_promo_the_bank_delisted_is_not_resurrected(self):
        got = [c["id"] for c in sc.select_promos(cards(5), 15, {"gone"})]
        self.assertNotIn("gone", got)

    def test_zero_window_means_everything(self):
        self.assertEqual(len(sc.select_promos(cards(40), 0, set())), 40)

    def test_window_applies_to_each_listing_not_the_joined_list(self):
        # The credit listing runs 130+ cards; a window over credit + debit joined end
        # to end never reached the debit listing, so debit-only promos were never
        # scraped. main() interleaves the two by rank; each keeps its own top N.
        listed = sorted(cards(130, "c") + cards(90, "d"), key=lambda c: c["rank"])
        got = {c["id"] for c in sc.select_promos(listed, 15, set())}
        self.assertIn("d3", got, "a debit-only promo near the top is kept")
        self.assertEqual(got, {f"c{i}" for i in range(15)} | {f"d{i}" for i in range(15)})


class TestChangedPromo(unittest.TestCase):
    def test_a_promo_waiting_for_a_new_summary_keeps_its_place(self):
        self.assertTrue(sc.has_summary({"tnc_summary": "", "old_summary": "s"}))
        self.assertTrue(sc.has_summary({"tnc_summary": "s"}))
        self.assertFalse(sc.has_summary({"tnc_summary": ""}))

    def test_a_page_that_cannot_be_read_is_marked_as_having_no_poster(self):
        class Down:
            def get(self, *a, **k):
                raise OSError("connection closed")
        promo = {"link": "https://x/p/", "image": "crop_s.jpg"}
        sc.fetch_detail(Down(), promo)
        self.assertEqual(promo, {"link": "https://x/p/", "image": "crop_s.jpg", "thumb_only": True})


class TestListingsLookMoved(unittest.TestCase):
    """2026-10-16: the bank cut its credit/debit listings to ~25 cards and moved the
    rest to a hub page; one run dropped 27 of 34 summarised promos. The guard stops
    that draft from being written."""

    def test_most_summaries_vanishing_at_once_is_flagged(self):
        summarised = {f"s{i}" for i in range(34)}
        self.assertTrue(sc.listings_look_moved({"s0", "s1", "s2", "x"}, summarised))

    def test_a_few_promos_ending_is_normal(self):
        summarised = {f"s{i}" for i in range(34)}
        self.assertFalse(sc.listings_look_moved(summarised - {"s1", "s2", "s3"}, summarised))

    def test_no_summaries_yet_never_blocks(self):
        self.assertFalse(sc.listings_look_moved(set(), set()))

    def test_the_combined_hub_is_read(self):
        self.assertTrue(any("credit-debit-cards-promotions" in u for u, _ in sc.LISTINGS))

    def test_the_full_catalogue_is_read(self):
        # 2026-10-29: the hub shrank to 5 cards and the catalogue moved here.
        self.assertTrue(any("latest-promotions" in u for u, _ in sc.LISTINGS))


class TestNonCardProducts(unittest.TestCase):
    """latest-promotions covers the whole bank, not just its cards."""

    @staticmethod
    def card(cid, title, rank=0):
        return {"id": cid, "title": title, "rank": rank}

    def test_new_non_card_products_are_skipped(self):
        listed = [self.card("fd", "PB Special Fixed Deposit Campaign"),
                  self.card("efd", "PB eFD Via FPX Campaign"),
                  self.card("hp", "Hire Purchase Step-Up Financing"),
                  self.card("visa", "Enrich Your Travels with PB Visa Credit Card")]
        self.assertEqual([c["id"] for c in sc.select_promos(listed, 15, set())], ["visa"])

    def test_a_summarised_promo_is_never_filtered(self):
        listed = [self.card("fd", "PB Special Fixed Deposit Campaign")]
        self.assertEqual([c["id"] for c in sc.select_promos(listed, 15, {"fd"})], ["fd"])


if __name__ == "__main__":
    unittest.main()
