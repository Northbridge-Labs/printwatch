#!/usr/bin/env python3
"""CUPS filter: authorize locally before forwarding print data."""
import json
import os
import shlex
import shutil
import signal
import socket
import stat
import sys
import tempfile
from datetime import datetime, timezone
from uuid import UUID

SOCKET_PATH = "/var/run/printwatch/agent.sock"
MAX_RESPONSE = 65536


def _request(message):
    directory = os.lstat(os.path.dirname(SOCKET_PATH))
    endpoint = os.lstat(SOCKET_PATH)
    if (not stat.S_ISDIR(directory.st_mode) or directory.st_uid != 0
            or directory.st_mode & 0o022 or not stat.S_ISSOCK(endpoint.st_mode)
            or endpoint.st_uid != 0):
        raise ValueError("untrusted agent socket")
    with socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as client:
        client.settimeout(5)
        client.connect(SOCKET_PATH)
        client.sendall(json.dumps(message, ensure_ascii=False).encode("utf-8") + b"\n")
        with client.makefile("rb") as stream:
            data = stream.readline(MAX_RESPONSE + 1)
        if not data.endswith(b"\n") or len(data) > MAX_RESPONSE:
            raise ValueError("invalid agent response")
        response = json.loads(data)
        if not isinstance(response, dict):
            raise ValueError("invalid agent response")
        return response


def _page_count(source):
    try:
        # pypdf is the renamed successor of PyPDF2 (>=3.0); PyPDF2 <3.0
        # exposes the same PdfReader/PdfReadError API, so either works.
        from pypdf import PdfReader
        from pypdf.errors import PdfReadError
    except ImportError:
        try:
            from PyPDF2 import PdfReader
            from PyPDF2.errors import PdfReadError
        except ImportError:
            sys.stderr.write("WARNING: PrintWatch cannot count pages: pypdf is not installed\n")
            return 0
    try:
        return len(PdfReader(source).pages)
    except (OSError, ValueError, PdfReadError) as exc:
        sys.stderr.write(f"WARNING: PrintWatch could not count PDF pages: {exc}\n")
        return 0
    finally:
        source.seek(0)


def _options(text):
    options = {}
    for token in shlex.split(text):
        key, separator, value = token.partition("=")
        options[key.lower()] = value.lower() if separator else ""
    color = (options.get("print-color-mode") == "color" or
             options.get("colormodel") in ("rgb", "cmy", "cmyk", "color") or
             options.get("color") in ("true", "yes", "on"))
    duplex = (options.get("sides", "").startswith("two-sided-") or
              options.get("duplex", "") not in ("", "none", "false", "off", "simplex"))
    return color, duplex


class Cancelled(Exception):
    pass


def _cancel(signum, frame):
    raise Cancelled("job cancelled")


def main(argv):
    if len(argv) not in (6, 7):
        sys.stderr.write("ERROR: PrintWatch requires job-id user title copies options [file]\n")
        return 1
    job_id, user, title, copies_text, options = argv[1:6]
    path = argv[6] if len(argv) == 7 else None
    source = None
    try:
        source = open(path, "rb") if path else tempfile.TemporaryFile(mode="w+b")
        if not path:
            shutil.copyfileobj(sys.stdin.buffer, source, length=65536)
            source.seek(0)
    except OSError as exc:
        if source is not None:
            source.close()
        sys.stderr.write(f"ERROR: PrintWatch could not read job: {exc}\n")
        return 1
    try:
        return _process_job(job_id, user, title, copies_text, options, source)
    finally:
        source.close()


def _process_job(job_id, user, title, copies_text, options, source):
    try:
        copies = int(copies_text)
        color, duplex = _options(options)
        job = {
            "source": "cups", "printer": os.environ.get("PRINTER") or os.environ.get("PRINTER_NAME") or "unknown",
            "username": user, "document_name": title, "pages": _page_count(source),
            "copies": copies, "color": color, "duplex": duplex,
            "submitted_at": datetime.now(timezone.utc).isoformat(),
            "raw": {"cups_job_id": job_id, "cups_options": options},
        }
        response = _request({"type": "authorize", "job": job})
        if response.get("allowed") is not True:
            sys.stderr.write(f"ERROR: PrintWatch denied job: {response.get('reason', 'invalid decision')}\n")
            return 1
        event_id = str(UUID(response["id"]))
        if response.get("reason") != "Allowed":
            sys.stderr.write(f"WARNING: PrintWatch: {response.get('reason')}\n")
    except (OSError, ValueError, KeyError, TypeError) as exc:
        sys.stderr.write(f"ERROR: PrintWatch authorization failed: {exc}\n")
        return 1

    success = False
    previous_handler = signal.signal(signal.SIGTERM, _cancel)
    try:
        shutil.copyfileobj(source, sys.stdout.buffer, length=65536)
        sys.stdout.buffer.flush()
        success = True
    except (OSError, Cancelled) as exc:
        sys.stderr.write(f"ERROR: PrintWatch forwarding failed: {exc}\n")
    finally:
        signal.signal(signal.SIGTERM, previous_handler)
        try:
            result = _request({"type": "complete", "id": event_id, "success": success})
            if result.get("ok") is not True:
                raise ValueError("completion not acknowledged")
        except (OSError, ValueError, KeyError, TypeError) as exc:
            sys.stderr.write(f"ERROR: PrintWatch could not record completion for {event_id}: {exc}\n")
    return 0 if success else 1


if __name__ == "__main__":
    sys.exit(main(sys.argv))
