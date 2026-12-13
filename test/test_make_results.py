"""Tests for scripts/make_results.py (FIX 1).

Run: python3 -m pytest test/test_make_results.py  (or unittest via
python3 -m unittest). No third-party packages: plain unittest + importlib.
"""
import importlib.util
import os
import unittest

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
_spec = importlib.util.spec_from_file_location(
    "make_results", os.path.join(ROOT, "scripts", "make_results.py"))
mr = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(mr)


class TestPercentileMedian(unittest.TestCase):
    def test_median_fixture(self):
        self.assertEqual(mr.median([10, 20, 30]), 20)
        self.assertEqual(mr.median([10, 20]), 15)
        self.assertIsNone(mr.median([]))

    def test_p90_fixture(self):
        # 10 values 10..100: p90 position 8.1 -> 90*0.9 + 100*0.1 = 91
        vals = [10 * i for i in range(1, 11)]
        self.assertAlmostEqual(mr.percentile(vals, 0.90), 91.0)
        self.assertIsNone(mr.percentile([], 0.90))
        self.assertEqual(mr.percentile([42], 0.90), 42)


class TestCostSplit(unittest.TestCase):
    def setUp(self):
        self.prices = {
            "cheap": {"in": 0.17, "out": 0.36},
            "strong": {"in": 0.33, "out": 0.71},
        }
        self.mult = {"read": 0.5, "write": 1.0}

    def test_split_sums_to_total(self):
        tokens = {
            "cheap": {"cache_read": 1_000_000, "cache_write": 0, "uncached": 500_000, "output": 100_000},
            "strong": {"cache_read": 2_000_000, "cache_write": 1_000_000, "uncached": 0, "output": 200_000},
        }
        cached, uncached, output, total = mr.cost_split(tokens, self.prices, self.mult)
        self.assertAlmostEqual(cached + uncached + output, total, places=12)
        # cheap cached: 1e6*0.5*0.17/1e6 = 0.085; strong cached: (2e6*0.5+1e6*1.0)*0.33/1e6 = 0.66
        self.assertAlmostEqual(cached, 0.085 + 0.66, places=12)
        self.assertAlmostEqual(uncached, 500_000 * 0.17 / 1_000_000, places=12)
        self.assertAlmostEqual(output, 100_000 * 0.36 / 1_000_000 + 200_000 * 0.71 / 1_000_000, places=12)


class TestPerPassed(unittest.TestCase):
    def test_zero_passed_is_undefined_never_zero_or_nan(self):
        split = {"cached": 0.1, "uncached": 0.2, "output": 0.3}
        for key in ("cached", "uncached", "output"):
            v = mr.per_passed(split, 0, key)
            self.assertEqual(v, "undefined (0 passed)")
            self.assertNotIn("nan", v.lower())
            self.assertNotEqual(v, "$0.000000")

    def test_passed_divides(self):
        split = {"cached": 0.1, "uncached": 0.2, "output": 0.3}
        self.assertEqual(mr.per_passed(split, 2, "cached"), "$0.050000")

    def test_missing_split(self):
        self.assertEqual(mr.per_passed(None, 3, "cached"), "missing")


class TestHeldoutAlignment(unittest.TestCase):
    def test_five_tasks(self):
        self.assertEqual(len(mr.HELDOUT_TASKS), 5)
        for cfg in mr.CONFIGS:
            self.assertEqual(set(mr.VALID_TRIALS[cfg].keys()), set(mr.HELDOUT_TASKS))


if __name__ == "__main__":
    unittest.main()
