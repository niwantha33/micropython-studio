"""Synthetic regression tests for the local historical remediation manager."""
import copy
import unittest
from unittest.mock import patch

from history_privacy_review import prepare, validate_review, binary_category


class ReviewTests(unittest.TestCase):
    def setUp(self):
        self.commit = "a" * 40
        self.oid = "b" * 40
        self.line = "synthetic" + " fixture credential"
        self.location = {"commit": self.commit, "path": "test/fixture.py",
                         "line": 1, "object": self.oid}
        self.triage = {
            "privacy_groups": [{"id": "P000001", "kind": "source-line",
                                "rule": "literal-credential", "status": "PENDING_REVIEW",
                                "locations": [self.location]}],
            "secret_locations": [{"id": "S000001", "rule": "generic-api-key",
                                  "status": "PENDING_REVIEW", "commit": self.commit,
                                  "path": "sample.py", "line": 1}],
            "opaque_objects": [{"id": "B000001", "object": self.oid, "reason": "binary",
                                "status": "PENDING_REVIEW", "locations": [
                                    {"commit": self.commit, "path": "sample.uf2"}]}],
        }

    def prepared(self, skipped=0):
        with patch("history_privacy_review.historical_line", return_value=self.line):
            return prepare(self.triage, ({"sample.uf2": self.oid}, {self.line}, skipped))

    def test_hints_do_not_accept_findings(self):
        rows = self.prepared()
        self.assertEqual(rows[0]["hint"], "possible-synthetic-fixture")
        self.assertEqual(rows[1]["hint"], "manual-review")
        self.assertEqual(rows[2]["category"], "firmware-or-binary")
        self.assertTrue(all(row["current_exact_match"] == "YES" for row in rows))
        self.assertTrue(all(row["decision"] == "PENDING_REVIEW" for row in rows))
        self.assertNotIn(self.line, str(rows))

    def test_absence_with_uninspected_content_is_unknown(self):
        with patch("history_privacy_review.historical_line", return_value=self.line):
            rows = prepare(self.triage, ({}, set(), 1))
        self.assertTrue(all(row["current_exact_match"] == "UNKNOWN" for row in rows))

    def test_valid_review_requires_reason(self):
        expected = self.prepared()
        review = {"items": copy.deepcopy(expected)}
        choices = ("CREDENTIAL_INVALIDATED", "FALSE_POSITIVE", "BINARY_REVIEWED")
        for row, choice in zip(review["items"], choices):
            row.update(decision=choice, justification="Owner-reviewed synthetic fixture")
        self.assertEqual(validate_review(review, expected), {choice: 1 for choice in choices})
        review["items"][0]["justification"] = ""
        with self.assertRaises(ValueError):
            validate_review(review, expected)

    def test_cannot_waive_credentials_or_edit_inventory(self):
        expected = self.prepared()
        review = {"items": copy.deepcopy(expected)}
        review["items"][0].update(decision="RESIDUAL_RISK_ACCEPTED", justification="test")
        with self.assertRaises(ValueError):
            validate_review(review, expected)
        review = {"items": copy.deepcopy(expected)}
        review["items"][0]["current_exact_match"] = "NO"
        with self.assertRaises(ValueError):
            validate_review(review, expected)
        with self.assertRaises(ValueError):
            validate_review({"items": expected[:-1]}, expected)

    def test_mixed_binary_types_are_not_guessed(self):
        row = {"reason": "binary", "locations": [{"path": "a.png"}, {"path": "a.zip"}]}
        self.assertEqual(binary_category(row), "mixed")
        self.assertEqual(binary_category({"reason": "external-submodule"}), "external-submodule")


if __name__ == "__main__":
    unittest.main()
