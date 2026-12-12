"""Synthetic REL-10A inspection tests; never use personal history."""
import io
import json
import struct
import unittest
import zipfile
from unittest.mock import patch

from history_privacy_inspect import inspect_bytes, inspect_object, render, choices
from history_privacy_review import validate_review


class InspectionTests(unittest.TestCase):
    def test_binary_strings_and_hash(self):
        import hashlib
        value = "synthetic" + "@" + "privacy-fixture.invalid"
        data = b"\0" + value.encode() + b"\0\0" + value.encode("utf-16-le")
        result = inspect_bytes(data)
        self.assertEqual(result["sha256"], hashlib.sha256(data).hexdigest())
        self.assertGreaterEqual(result["rule_counts"]["email-address"], 2)
        self.assertNotIn(value, json.dumps(result))

    def test_pe_header_and_png_metadata(self):
        pe = bytearray(128)
        pe[:2] = b"MZ"
        struct.pack_into("<I", pe, 60, 64)
        pe[64:68] = b"PE\0\0"
        struct.pack_into("<HH", pe, 68, 0x8664, 3)
        self.assertIn("PE machine: 0x8664; sections: 3", inspect_bytes(bytes(pe))["notes"])
        def chunk(tag, payload):
            return struct.pack(">I", len(payload)) + tag + payload + bytes(4)
        png = b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">II", 8, 16) + bytes(5))
        png += chunk(b"tEXt", b"fixture") + chunk(b"IEND", b"")
        result = inspect_bytes(png)
        self.assertIn("Dimensions: 8 x 16", result["notes"])
        self.assertTrue(any("tEXt" in note for note in result["notes"]))

    def test_zip_bounded_no_extraction_or_raw_member_names(self):
        buf = io.BytesIO()
        value = "synthetic" + "@" + "privacy-fixture.invalid"
        with zipfile.ZipFile(buf, "w", compression=zipfile.ZIP_DEFLATED) as archive:
            archive.writestr("../private/" + value, value)
            archive.writestr("big", b"x" * 256)
        with patch("history_privacy_inspect.MAX_MEMBER", 128):
            result = inspect_bytes(buf.getvalue())
        self.assertEqual(result["scan"], "PARTIAL_SCAN")
        self.assertGreaterEqual(result["rule_counts"]["email-address"], 2)
        self.assertNotIn(value, json.dumps(result))
        self.assertNotIn("../private/", json.dumps(result))

    def test_long_strings_are_partial_and_submodules_not_followed(self):
        with patch("history_privacy_inspect.MAX_STRING_CHARS", 10):
            self.assertEqual(inspect_bytes(b"x" * 100)["scan"], "PARTIAL_SCAN")
        with patch("history_privacy_inspect.git") as git:
            result = inspect_object({"object": "a" * 40, "reason": "external-submodule"})
            self.assertEqual(result["scan"], "NOT_INSPECTED")
            git.assert_not_called()

    def test_report_escapes_data_and_preserves_review_contract(self):
        row = {"id": "B000001", "category": "image", "rule": "opaque-object",
               "hint": "inspect-offline", "current_exact_match": "UNKNOWN",
               "decision": "PENDING_REVIEW", "justification": ""}
        review = {"schema": 1, "items": [row]}
        details = [{"id": row["id"], "locations": [{"path": "</pre><script>bad()</script>"}],
                    "detail": {"scan": "PARTIAL_SCAN"}}]
        page = render(review, details, "history-review-fixture.json")
        self.assertNotIn("</pre><script>bad()", page)
        self.assertIn("&lt;script&gt;bad()", page)
        self.assertIn("connect-src", page)
        self.assertEqual(choices(row)[0], "PENDING_REVIEW")
        self.assertEqual(validate_review(review, [row]), {"PENDING_REVIEW": 1})


if __name__ == "__main__":
    unittest.main()
