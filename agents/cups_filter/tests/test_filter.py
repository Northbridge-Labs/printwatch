import importlib.util
import io
import os
import sys
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch
from uuid import uuid4

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import pw_filter


class FilterTests(unittest.TestCase):
    def run_filter(self, response, data=b"print data", options="sides=two-sided-long-edge print-color-mode=color"):
        output = io.BytesIO()
        errors = io.StringIO()
        requests = []

        def request(message):
            requests.append(message)
            if isinstance(response, Exception):
                raise response
            return response if message["type"] == "authorize" else {"ok": True}

        with patch.object(pw_filter, "_request", side_effect=request), \
             patch.object(pw_filter, "_page_count", return_value=0), \
             patch.dict(os.environ, {"PRINTER": "office"}), \
             patch.object(sys, "stdin", SimpleNamespace(buffer=io.BytesIO(data))), \
             patch.object(sys, "stdout", SimpleNamespace(buffer=output)), \
             patch.object(sys, "stderr", errors):
            result = pw_filter.main(["pwfilter", "42", "alice", "report", "2", options])
        return result, output.getvalue(), errors.getvalue(), requests

    def test_allowed_job_forwards_unchanged_and_reports_completion(self):
        event_id = str(uuid4())
        result, output, errors, requests = self.run_filter(
            {"allowed": True, "id": event_id, "reason": "Allowed"}, b"\x00print\xff"
        )
        self.assertEqual((result, output, errors), (0, b"\x00print\xff", ""))
        job = requests[0]["job"]
        self.assertEqual((job["source"], job["printer"], job["username"], job["copies"]),
                         ("cups", "office", "alice", 2))
        self.assertEqual(job["pages"], 0)
        self.assertTrue(job["color"])
        self.assertTrue(job["duplex"])
        self.assertEqual(requests[1], {"type": "complete", "id": event_id, "success": True})

    def test_denial_and_agent_failure_do_not_forward_data(self):
        for response in ({"allowed": False, "reason": "Quota exceeded"}, OSError("offline")):
            with self.subTest(response=response):
                result, output, errors, requests = self.run_filter(response)
                self.assertEqual((result, output), (1, b""))
                self.assertIn("ERROR:", errors)
                self.assertEqual(len(requests), 1)

    def test_output_failure_releases_reservation(self):
        event_id = str(uuid4())
        calls = []

        def request(message):
            calls.append(message)
            return {"allowed": True, "id": event_id, "reason": "Allowed"} if message["type"] == "authorize" else {"ok": True}

        class BrokenOutput:
            def write(self, data):
                raise BrokenPipeError("downstream closed")

        with patch.object(pw_filter, "_request", side_effect=request), \
             patch.object(pw_filter, "_page_count", return_value=0), \
             patch.object(sys, "stdin", SimpleNamespace(buffer=io.BytesIO(b"data"))), \
             patch.object(sys, "stdout", SimpleNamespace(buffer=BrokenOutput())), \
             patch.object(sys, "stderr", io.StringIO()):
            result = pw_filter.main(["pwfilter", "42", "alice", "report", "1", ""])
        self.assertEqual(result, 1)
        self.assertEqual(calls[-1], {"type": "complete", "id": event_id, "success": False})

    def test_missing_completion_ack_reports_reservation(self):
        event_id = str(uuid4())
        calls = []

        def request(message):
            calls.append(message)
            if message["type"] == "complete":
                raise OSError("disconnected")
            return {"allowed": True, "id": event_id, "reason": "Allowed"}

        stderr = io.StringIO()
        with patch.object(pw_filter, "_request", side_effect=request), \
             patch.object(pw_filter, "_page_count", return_value=0), \
             patch.object(sys, "stdin", SimpleNamespace(buffer=io.BytesIO(b"data"))), \
             patch.object(sys, "stdout", SimpleNamespace(buffer=io.BytesIO())), \
             patch.object(sys, "stderr", stderr):
            result = pw_filter.main(["pwfilter", "42", "alice", "report", "1", ""])
        self.assertEqual(result, 0)
        self.assertIn(event_id, stderr.getvalue())

    def test_seekable_stdin_is_counted_before_forwarding(self):
        event_id = str(uuid4())
        calls = []

        def count(source):
            self.assertEqual(source.read(), b"document")
            source.seek(0)
            return 3

        def request(message):
            calls.append(message)
            return {"allowed": True, "id": event_id, "reason": "Allowed"} if message["type"] == "authorize" else {"ok": True}

        output = io.BytesIO()
        with patch.object(pw_filter, "_request", side_effect=request), \
             patch.object(pw_filter, "_page_count", side_effect=count), \
             patch.object(sys, "stdin", SimpleNamespace(buffer=io.BytesIO(b"document"))), \
             patch.object(sys, "stdout", SimpleNamespace(buffer=output)), \
             patch.object(sys, "stderr", io.StringIO()):
            result = pw_filter.main(["pwfilter", "42", "alice", "report", "2", ""])
        self.assertEqual(result, 0)
        self.assertEqual(calls[0]["job"]["pages"], 3)
        self.assertEqual(output.getvalue(), b"document")

    @unittest.skipUnless(importlib.util.find_spec("pypdf") or importlib.util.find_spec("PyPDF2"),
                       "pypdf is not installed")
    def test_pdf_page_count_and_malformed_input(self):
        try:
            from pypdf import PdfWriter
        except ImportError:
            from PyPDF2 import PdfWriter

        writer = PdfWriter()
        writer.add_blank_page(width=72, height=72)
        writer.add_blank_page(width=72, height=72)
        pdf = io.BytesIO()
        writer.write(pdf)
        pdf.seek(0)
        self.assertEqual(pw_filter._page_count(pdf), 2)
        self.assertEqual(pdf.tell(), 0)
        invalid = io.BytesIO(b"not a PDF")
        with patch.object(sys, "stderr", io.StringIO()):
            self.assertEqual(pw_filter._page_count(invalid), 0)
        self.assertEqual(invalid.tell(), 0)


if __name__ == "__main__":
    unittest.main()
