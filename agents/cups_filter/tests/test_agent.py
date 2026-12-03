import copy
import json
import os
import socket
import stat
import sys
import tempfile
import threading
import unittest
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import pw_filter
from agent import Api, make_server, synchronize
from agent_store import Store
from policy import validate_policy


def snapshot():
    return {
        "schema_version": 1, "generated_at": datetime.now(timezone.utc).isoformat(),
        "users": [{"id": 1, "username": "alice", "email": "alice@example.test", "department_id": 7}],
        "printers": [{"name": "office", "cost_per_page_bw": "0.2500", "cost_per_page_color": "1.0000"}],
        "rules": [{"id": 1, "scope": "department", "user_id": None, "department_id": 7,
                   "period": "daily", "page_limit": 5, "cost_limit": "0",
                   "active_from": "2020-01-01", "active_until": None}],
        "usage": [],
    }


def job(**overrides):
    return {"source": "cups", "printer": "office", "username": "alice",
            "document_name": "report", "pages": 2, "copies": 2, "color": False,
            "duplex": False, "submitted_at": datetime.now(timezone.utc).isoformat(), "raw": {},
            **overrides}


class AgentTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.path = str(Path(self.temp.name) / "state.sqlite3")
        self.store = Store(self.path)

    def tearDown(self):
        self.store.close()
        self.temp.cleanup()

    def test_policy_persistence_reservations_and_failure(self):
        self.assertFalse(self.store.authorize(job())["allowed"])
        self.store.apply_sync(snapshot(), [])
        first = self.store.authorize(job())
        self.assertTrue(first["allowed"])
        self.assertFalse(self.store.authorize(job())["allowed"])
        self.store.close()
        self.store = Store(self.path)
        self.assertFalse(self.store.authorize(job())["allowed"])
        self.store.complete(first["id"], False)
        self.assertTrue(self.store.authorize(job())["allowed"])

    def test_parallel_jobs_do_not_spend_quota_twice(self):
        self.store.apply_sync(snapshot(), [])
        with ThreadPoolExecutor(max_workers=8) as pool:
            results = list(pool.map(lambda _: self.store.authorize(job()), range(8)))
        self.assertEqual(sum(result["allowed"] for result in results), 1)

    def test_unknowns_and_cost_limit(self):
        policy = snapshot()
        policy["rules"][0].update(page_limit=0, cost_limit="1")
        self.store.apply_sync(policy, [])
        self.assertTrue(self.store.authorize(job())["allowed"])
        self.assertFalse(self.store.authorize(job(pages=1, copies=1))["allowed"])
        self.assertTrue(self.store.authorize(job(pages=0))["allowed"])
        self.assertTrue(self.store.authorize(job(username="unknown"))["allowed"])
        self.assertTrue(self.store.authorize(job(printer="unknown"))["allowed"])
        self.assertTrue(self.store.authorize(job(printer="Office"))["allowed"])

    def test_unknown_printer_still_enforces_page_quota(self):
        self.store.apply_sync(snapshot(), [])
        self.assertTrue(self.store.authorize(job())["allowed"])
        self.assertFalse(self.store.authorize(job(printer="unknown"))["allowed"])

    def test_invalid_or_old_snapshot_does_not_replace_cache(self):
        policy = snapshot()
        self.store.apply_sync(policy, [])
        invalid = copy.deepcopy(policy)
        del invalid["printers"][0]["cost_per_page_color"]
        with self.assertRaises((ValueError, KeyError)):
            self.store.apply_sync(invalid, [])
        old = copy.deepcopy(policy)
        old["generated_at"] = "2020-01-01T00:00:00Z"
        with self.assertRaises(ValueError):
            self.store.apply_sync(old, [])
        self.assertTrue(self.store.authorize(job())["allowed"])

    def test_retry_uses_same_id_and_reconciles_only_after_snapshot(self):
        policy = snapshot()
        self.store.apply_sync(policy, [])
        decision = self.store.authorize(job())
        self.store.complete(decision["id"], True)

        class Api:
            requests = []
            attempt = 0

            def request(self, path, body=None):
                self.requests.append((path, body))
                if body:
                    return {"uuid": body["event_id"]}
                self.attempt += 1
                if self.attempt == 1:
                    raise OSError("offline")
                result = copy.deepcopy(policy)
                result["usage"] = [{"user_id": 1, "date": datetime.now(timezone.utc).date().isoformat(),
                                    "pages": 4, "cost": "1"}]
                return result

        api = Api()
        with self.assertRaises(OSError):
            synchronize(self.store, api)
        self.assertEqual(len(self.store.pending()), 1)
        self.assertFalse(self.store.authorize(job())["allowed"])
        synchronize(self.store, api)
        posts = [body for _, body in api.requests if body]
        self.assertEqual([x["event_id"] for x in posts], [decision["id"]] * 2)
        self.assertEqual(self.store.pending(), [])
        self.assertTrue(self.store.authorize(job(pages=1, copies=1))["allowed"])
        self.assertFalse(self.store.authorize(job())["allowed"])

    def test_malformed_snapshot_fails(self):
        value = snapshot()
        value["rules"][0]["cost_limit"] = "NaN"
        with self.assertRaises(ValueError):
            validate_policy(value)

    def test_http_sync_uses_token_and_idempotent_cups_endpoint(self):
        self.store.apply_sync(snapshot(), [])
        decision = self.store.authorize(job())
        self.store.complete(decision["id"], True)
        received = []
        policy = snapshot()

        class HttpHandler(BaseHTTPRequestHandler):
            def do_POST(self):
                body = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
                received.append((self.path, self.headers.get("X-Ingest-Token"), body))
                self.respond({"uuid": body["event_id"]}, 201)

            def do_GET(self):
                received.append((self.path, self.headers.get("X-Ingest-Token"), None))
                self.respond(policy, 200)

            def respond(self, body, status):
                self.send_response(status)
                self.end_headers()
                self.wfile.write(json.dumps(body).encode())

            def log_message(self, *args):
                pass

        server = ThreadingHTTPServer(("127.0.0.1", 0), HttpHandler)
        worker = threading.Thread(target=server.serve_forever)
        worker.start()
        try:
            api = Api({"api_base_url": f"http://127.0.0.1:{server.server_port}",
                       "ingest_token": "test-token"})
            synchronize(self.store, api)
            self.assertEqual(received[0][0:2], ("/api/ingest/cups/jobs", "test-token"))
            self.assertEqual(received[0][2]["event_id"], decision["id"])
            self.assertEqual(received[1][0:2], ("/api/ingest/cups/policy", "test-token"))
            self.assertEqual(self.store.pending(), [])
        finally:
            server.shutdown()
            server.server_close()
            worker.join()

    @unittest.skipUnless(hasattr(socket, "AF_UNIX") and os.name == "posix", "requires Unix sockets")
    def test_filter_and_daemon_exchange_decision_and_completion(self):
        self.store.apply_sync(snapshot(), [])
        path = str(Path(self.temp.name) / "agent.sock")
        server = make_server(path, self.store)
        worker = threading.Thread(target=server.serve_forever)
        worker.start()
        try:
            def trusted_stat(name):
                mode = stat.S_IFSOCK | 0o660 if name == path else stat.S_IFDIR | 0o750
                return SimpleNamespace(st_mode=mode, st_uid=0)

            with patch.object(pw_filter, "SOCKET_PATH", path), \
                 patch.object(pw_filter.os, "lstat", side_effect=trusted_stat):
                decision = pw_filter._request({"type": "authorize", "job": job()})
                self.assertTrue(decision["allowed"])
                self.assertEqual(pw_filter._request(
                    {"type": "complete", "id": decision["id"], "success": True}
                ), {"ok": True})
            self.assertEqual(self.store.pending()[0]["event_id"], decision["id"])
        finally:
            server.shutdown()
            server.server_close()
            worker.join()


if __name__ == "__main__":
    unittest.main()
