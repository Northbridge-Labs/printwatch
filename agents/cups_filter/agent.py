#!/usr/bin/env python3
"""Privileged CUPS policy agent."""
import argparse
import json
import logging
import os
import signal
import socketserver
import sqlite3
import stat
import threading
from urllib.parse import urlsplit
from urllib.request import HTTPRedirectHandler, Request, build_opener

from agent_store import Store

LOG = logging.getLogger("printwatch")
MAX_REQUEST = 65536


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


class Api:
    def __init__(self, config):
        base = config["api_base_url"]
        token = config["ingest_token"]
        if not isinstance(base, str) or not isinstance(token, str):
            raise ValueError("invalid configuration")
        uri = urlsplit(base)
        if (uri.scheme not in ("https", "http") or not uri.hostname or uri.username is not None
                or uri.password is not None or uri.query or uri.fragment
                or (uri.scheme == "http" and uri.hostname not in ("localhost", "127.0.0.1", "::1"))
                or not token or any(ord(c) < 33 or ord(c) > 126 for c in token)):
            raise ValueError("invalid API URL or token")
        self.base = base.rstrip("/") + "/"
        self.token = token
        self.opener = build_opener(NoRedirect())

    def request(self, path, body=None):
        data = json.dumps(body).encode("utf-8") if body is not None else None
        request = Request(self.base + path, data=data,
                          headers={"X-Ingest-Token": self.token, "Content-Type": "application/json"},
                          method="POST" if body is not None else "GET")
        with self.opener.open(request, timeout=15) as response:
            if response.status not in ((200, 201) if body is not None else (200,)):
                raise ValueError(f"unexpected HTTP status {response.status}")
            content = response.read(16 * 1024 * 1024 + 1)
            if len(content) > 16 * 1024 * 1024:
                raise ValueError("API response too large")
            return json.loads(content)


def synchronize(store, api, stop=None):
    delivered = []
    for job in store.pending():
        if stop is not None and stop.is_set():
            return
        response = api.request("api/ingest/cups/jobs", job)
        if str(response.get("uuid")) != job["event_id"]:
            raise ValueError("API returned incorrect event ID")
        delivered.append(job["event_id"])
    if stop is not None and stop.is_set():
        return
    snapshot = api.request("api/ingest/cups/policy")
    store.apply_sync(snapshot, delivered)


class Handler(socketserver.StreamRequestHandler):
    def handle(self):
        self.request.settimeout(5)
        try:
            line = self.rfile.readline(MAX_REQUEST + 1)
            if not line.endswith(b"\n") or len(line) > MAX_REQUEST:
                raise ValueError("invalid request length")
            request = json.loads(line)
            if request["type"] == "authorize":
                response = self.server.store.authorize(request["job"])
                if response["reason"] != "Allowed":
                    LOG.warning("Authorization: %s", response["reason"])
            elif request["type"] == "complete":
                self.server.store.complete(request["id"], request["success"])
                response = {"ok": True}
            else:
                raise ValueError("unknown request")
            self.wfile.write(json.dumps(response).encode("utf-8") + b"\n")
        except (ValueError, KeyError, TypeError, OSError, sqlite3.Error, RuntimeError) as exc:
            LOG.error("Agent request failed: %s", exc)

def make_server(path, store):
    class Server(socketserver.ThreadingUnixStreamServer):
        daemon_threads = False
        block_on_close = True

    server = Server(path, Handler)
    server.store = store
    return server


def secure_directory(path, mode, gid=None):
    os.makedirs(path, mode=mode, exist_ok=True)
    info = os.lstat(path)
    if not stat.S_ISDIR(info.st_mode) or info.st_uid != 0 or info.st_mode & 0o022:
        raise ValueError(f"untrusted directory: {path}")
    os.chown(path, 0, gid if gid is not None else 0)
    os.chmod(path, mode)


def open_private(path, flags):
    fd = os.open(path, flags | os.O_NOFOLLOW, 0o600)
    info = os.fstat(fd)
    if not stat.S_ISREG(info.st_mode) or info.st_uid != 0 or info.st_mode & 0o077:
        os.close(fd)
        raise ValueError(f"untrusted private file: {path}")
    return fd


def main():
    import fcntl
    import grp

    parser = argparse.ArgumentParser()
    parser.add_argument("--config", default="/etc/printwatch/agent.json")
    parser.add_argument("--state-dir", default="/var/lib/printwatch")
    parser.add_argument("--filter-group", default="lp")
    parser.add_argument("--resolve")
    parser.add_argument("--outcome", choices=("success", "failed"))
    args = parser.parse_args()
    if bool(args.resolve) != bool(args.outcome):
        parser.error("--resolve and --outcome must be supplied together")
    logging.basicConfig(level=logging.INFO)
    if os.geteuid() != 0:
        raise RuntimeError("agent must run as root")
    os.umask(0o077)
    secure_directory(args.state_dir, 0o700)
    lock_file = os.fdopen(open_private(os.path.join(args.state_dir, "agent.lock"),
                                      os.O_CREAT | os.O_RDWR), "a", encoding="utf-8")
    fcntl.flock(lock_file, fcntl.LOCK_EX | fcntl.LOCK_NB)
    database_path = os.path.join(args.state_dir, "agent.sqlite3")
    os.close(open_private(database_path, os.O_CREAT | os.O_RDWR))
    if args.resolve:
        store = Store(database_path)
        try:
            store.complete(args.resolve, args.outcome == "success")
        finally:
            store.close()
            lock_file.close()
        return
    group = grp.getgrnam(args.filter_group).gr_gid
    socket_dir = "/var/run/printwatch"
    secure_directory(socket_dir, 0o750, group)
    with os.fdopen(open_private(args.config, os.O_RDONLY), encoding="utf-8") as file:
        config = json.load(file)
    api = Api(config)
    interval = config.get("sync_interval_seconds", 30)
    if type(interval) is not int or interval < 1:
        raise ValueError("invalid sync interval")
    store = Store(database_path)
    path = os.path.join(socket_dir, "agent.sock")
    if os.path.lexists(path):
        info = os.lstat(path)
        if not stat.S_ISSOCK(info.st_mode) or info.st_uid != 0:
            raise ValueError("untrusted socket path")
        os.unlink(path)
    stop = threading.Event()
    try:
        with make_server(path, store) as server:
            os.chown(path, 0, group)
            os.chmod(path, 0o660)

            def sync_loop():
                synced = False
                while not stop.is_set():
                    try:
                        synchronize(store, api, stop)
                        if not synced:
                            LOG.info("Policy synchronized successfully")
                            synced = True
                    except (OSError, ValueError, KeyError, TypeError, sqlite3.Error, RuntimeError) as exc:
                        LOG.error("Policy synchronization failed; retaining local state: %s", exc)
                    stop.wait(interval)

            worker = threading.Thread(target=sync_loop)
            worker.start()

            def terminate(signum, frame):
                stop.set()
                threading.Thread(target=server.shutdown, daemon=True).start()

            signal.signal(signal.SIGTERM, terminate)
            try:
                server.serve_forever()
            except KeyboardInterrupt:
                pass
            finally:
                stop.set()
                worker.join()
    finally:
        store.close()
        lock_file.close()
        if os.path.lexists(path):
            os.unlink(path)


if __name__ == "__main__":
    main()
