"""Durable local policy, reservations and delivery queue."""
import json
import sqlite3
import threading
import uuid

from policy import _timestamp, evaluate, validate_job, validate_policy


class Store:
    def __init__(self, path):
        self.lock = threading.RLock()
        self.db = sqlite3.connect(path, check_same_thread=False)
        self.db.execute("PRAGMA synchronous=FULL")
        self.db.executescript("""
            CREATE TABLE IF NOT EXISTS policy (id INTEGER PRIMARY KEY CHECK(id=1), body TEXT NOT NULL);
            CREATE TABLE IF NOT EXISTS jobs (
                id TEXT PRIMARY KEY, body TEXT NOT NULL, user_id INTEGER, cost TEXT,
                status TEXT NOT NULL CHECK(status IN ('reserved', 'success', 'failed'))
            );
        """)
        row = self.db.execute("SELECT body FROM policy WHERE id=1").fetchone()
        self.policy = validate_policy(json.loads(row[0])) if row else None
        self.healthy = True

    def close(self):
        with self.lock:
            self.db.close()

    def authorize(self, job):
        with self.lock:
            if not self.healthy or self.policy is None:
                return {"allowed": False, "reason": "No valid policy is available"}
            validate_job(job)
            pending = [
                {"job": json.loads(body), "user_id": user_id, "cost": cost}
                for body, user_id, cost in self.db.execute(
                    "SELECT body, user_id, cost FROM jobs WHERE status IN ('reserved', 'success')"
                )
            ]
            allowed, reason, user_id, cost = evaluate(self.policy, job, pending)
            if not allowed:
                return {"allowed": False, "reason": reason}
            event_id = str(uuid.uuid4())
            job = {**job, "event_id": event_id}
            try:
                with self.db:
                    self.db.execute(
                        "INSERT INTO jobs VALUES (?, ?, ?, ?, 'reserved')",
                        (event_id, json.dumps(job, ensure_ascii=False), user_id,
                         str(cost) if cost is not None else None),
                    )
            except sqlite3.Error:
                self.healthy = False
                raise
            return {"allowed": True, "id": event_id, "reason": reason}

    def complete(self, event_id, success):
        if not isinstance(event_id, str) or type(success) is not bool:
            raise ValueError("invalid completion")
        uuid.UUID(event_id)
        with self.lock:
            if not self.healthy:
                raise RuntimeError("Agent state is unavailable")
            try:
                with self.db:
                    row = self.db.execute("SELECT status FROM jobs WHERE id=?", (event_id,)).fetchone()
                    if row is None:
                        raise ValueError("unknown reservation")
                    status = "success" if success else "failed"
                    if row[0] not in ("reserved", status):
                        raise ValueError("conflicting completion")
                    self.db.execute("UPDATE jobs SET status=? WHERE id=?", (status, event_id))
            except sqlite3.Error:
                self.healthy = False
                raise

    def pending(self):
        with self.lock:
            if not self.healthy:
                raise RuntimeError("Agent state is unavailable")
            return [json.loads(row[0]) for row in self.db.execute(
                "SELECT body FROM jobs WHERE status='success' ORDER BY rowid"
            )]

    def apply_sync(self, policy, delivered):
        validate_policy(policy)
        with self.lock:
            if not self.healthy:
                raise RuntimeError("Agent state is unavailable")
            if self.policy and _timestamp(policy["generated_at"]) < _timestamp(self.policy["generated_at"]):
                raise ValueError("policy snapshot is older than cached policy")
            try:
                with self.db:
                    self.db.execute("INSERT OR REPLACE INTO policy(id, body) VALUES(1, ?)",
                                    (json.dumps(policy, ensure_ascii=False),))
                    self.db.executemany("DELETE FROM jobs WHERE id=? AND status='success'",
                                        [(event_id,) for event_id in delivered])
                    self.db.execute("DELETE FROM jobs WHERE status='failed'")
            except sqlite3.Error:
                self.healthy = False
                raise
            self.policy = policy
