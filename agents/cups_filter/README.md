# PrintWatch CUPS agent

The Python agent downloads quota policies and keeps the last valid snapshot and
local job reservations in a durable SQLite database. The CUPS filter asks the
agent for a decision over a local Unix socket before forwarding any data.
Successful filter output is queued for authenticated, idempotent API delivery.
Python 3.10+ and the Python SQLite module are required.

**Experimental:** test on an isolated CUPS server and representative printers
before enabling production queues. A filter's success means it forwarded the
data, not that later filters, the backend or the physical printer succeeded.

## Installation

Install the files using CUPS's configured server binary directory
(`cups-config` must be installed):

```sh
sudo agents/cups_filter/install.sh
```

Set a strong `INGEST_SERVICE_TOKEN` on the backend, then create
`/etc/printwatch/agent.json` as root, mode `0600`, in a root-controlled
directory:

```json
{
  "api_base_url": "https://printwatch.example.org/",
  "ingest_token": "REPLACE_WITH_BACKEND_INGEST_SERVICE_TOKEN",
  "sync_interval_seconds": 30
}
```

Remote connections require HTTPS with a trusted certificate. HTTP is allowed
only for loopback. Redirects are rejected. The backend must include the CUPS
policy and idempotent ingestion endpoints from this version of PrintWatch.
Never put the token in a CUPS queue option, environment variable or source
repository.

The service must run as root. Its private state directory
`/var/lib/printwatch` must be root-owned and not writable by other users; the
agent restricts it to mode `0700`. Its configuration and existing state
files must be root-owned, regular files, mode `0600`, and not symlinks.
The agent creates `/var/run/printwatch/agent.sock` in a root-owned directory,
accessible only to root and the configured filter group. Determine the actual
group used by your CUPS filter processes. Only trusted CUPS processes should
belong to it: socket clients can request decisions and submit completions.
Protect parent directories and pre-existing files from untrusted modification.

On Linux with systemd, copy `printwatch-agent.service` to
`/etc/systemd/system/printwatch-agent.service`, adjust `--filter-group lp`
if necessary, then run `systemctl daemon-reload` and
`systemctl enable --now printwatch-agent`. Inspect
`journalctl -u printwatch-agent`.

On macOS, install Python 3 and copy `org.printwatch.agent.plist` to
`/Library/LaunchDaemons/org.printwatch.agent.plist`, owned by root with mode
`0644`. Adjust the Python executable and filter group for the machine, then
load it with `sudo launchctl bootstrap system
/Library/LaunchDaemons/org.printwatch.agent.plist`. Inspect the system log for
agent errors.

Start the agent and verify successful initial policy synchronization before
enabling `pwfilter` in a **test** queue's actual filter chain. CUPS filter-chain
configuration depends on the platform, queue driver, CUPS version and document
MIME type; simply adding a queue option does not ensure the filter executes,
particularly for driverless queues. Verify that every supported print path
passes through the filter and that the CUPS sandbox permits the Unix socket.
Only queues and document types that actually run the filter are enforced.

On systems running OpenPrinting `cups-filters` 2.x (the `universal`
filter), `*cupsPreFilter:` PPD entries are bypassed and `*cupsFilter2:`
PPD entries make `pwfilter` the final filter (so the printer receives raw
input instead of rendered raster). The working approach is a **global
`mime.convs` pre-conversion** that inserts `pwfilter` before the normal
chain. As root, with the spooler stopped (`systemctl stop cups`):

1. Add the passthrough MIME type to `/etc/cups/mime.types`:

   ```
   application/vnd.printwatch-authorized
   ```

2. Create `/etc/cups/mime.convs` with a round-trip pre-conversion for each
   input MIME type: `pwfilter` converts the input to the authorized type
   and a `-` passthrough hands it back to the **same** input type, so the
   normal `universal`/driver chain continues unchanged as if `pwfilter`
   wasn't there:

   ```
   application/pdf	application/vnd.printwatch-authorized	0	pwfilter
   application/vnd.printwatch-authorized	application/pdf	0	-
   application/postscript	application/vnd.printwatch-authorized	0	pwfilter
   application/vnd.printwatch-authorized	application/postscript	0	-
   application/vnd.cups-pdf	application/vnd.printwatch-authorized	0	pwfilter
   application/vnd.printwatch-authorized	application/vnd.cups-pdf	0	-
   application/octet-stream	application/vnd.printwatch-authorized	0	pwfilter
   application/vnd.printwatch-authorized	application/octet-stream	0	-
   application/vnd.cups-raw	application/vnd.printwatch-authorized	0	pwfilter
   application/vnd.printwatch-authorized	application/vnd.cups-raw	0	-
   text/plain	application/vnd.printwatch-authorized	0	pwfilter
   application/vnd.printwatch-authorized	text/plain	0	-
   ```

   `pwfilter` authorizes and forwards the data unchanged; each `-` passthrough
   returns the authorized type to the original input type, so `universal`
   runs the normal conversion to `application/vnd.cups-raster` and the driver
   filter produces the printer's raster format. Restart the spooler
   (`systemctl start cups`) and confirm via `tail -f /var/log/cups/error_log`
   that `pwfilter` appears in the filter chain for a test job **and** that
   `FINAL_CONTENT_TYPE=application/vnd.cups-raster` (not
   `application/vnd.printwatch-authorized`, which would send raw input to the
   printer and produce blank pages).

   **Known limitation — raw jobs bypass `pwfilter`:** when a Windows
   client prints to a CUPS-shared or Samba-shared printer with a
   vendor driver installed locally, it submits the job as
   `application/vnd.cups-raw` (already rendered by the Windows driver
   — "raw print-through" mode, *not* a format CUPS converts). CUPS sends
   raw jobs directly to the backend (a 1-step path that beats the 2-step
   `pwfilter` round-trip), so `pwfilter` is bypassed and raw jobs are not
   authorized or accounted. This is the same for any Windows client using
   a vendor driver against a raw CUPS queue (the traditional CUPS/Samba
   "raw print serving" setup, where `application/octet-stream` is enabled in
   `mime.types`/`mime.convs`). To enforce policy on Windows-originated jobs,
   configure the Windows client to submit PDF (not raw) so the job runs the
   full CUPS filter chain including `pwfilter`, or enforce policy at the
   Windows side.

For PDF page counts, install `pypdf` for the Python interpreter used by CUPS.
The filter copies stdin to a private temporary file before authorization so it
can inspect PDF input; this requires disk space proportional to the document.
Unparseable/non-PDF input or missing `pypdf` yields an unknown page count and a
warning. Color and duplex are best-effort based on common CUPS job options;
driver defaults and other option names may not be reflected. Validate page
counts, copies and options with the target drivers.

## Enforcement and recovery

- Jobs are denied if the agent is unavailable, no valid policy has ever been
  loaded, or the decision cannot be persisted. When the API is unavailable,
  the last valid policy and locally recorded usage remain active.
- Rules are evaluated per user, including department rules, using UTC daily or
  monthly periods. Page usage is pages times copies, with zero limits
  unlimited. Unknown pages or users are allowed and logged; an unknown printer
  still has page quotas checked but its cost cannot be checked.
- Reservations are committed before forwarding. Multiple agents cannot
  coordinate reservations, so shared quotas can be exceeded even when online.
  Stale snapshots and cached printer rates can also differ from the backend.
- A filter invocation is recorded as successful once all its data has been
  written to its output, even if a later stage fails. Multi-document jobs or
  retries can invoke a filter more than once and may be accounted separately.
  Job metadata and document content pass through CUPS and the temporary file;
  protect storage and logs accordingly.
- If the filter or agent crashes, or the completion message is lost, the
  reservation remains charged but is not uploaded. The filter logs the event
  ID when completion cannot be acknowledged. After investigating the actual
  result, stop the service and run, as root:

  ```sh
  python3 /usr/local/lib/printwatch/agent.py --resolve EVENT_ID --outcome success
  ```

  Use `--outcome failed` to release a failed reservation, then restart the
  service. Unresolved event IDs are stored in the `jobs` table of the protected
  SQLite database. Back up the entire state directory; do not delete the
  database to clear reservations, because it also contains offline jobs and
  the cached policy.

Existing deployments of the earlier filter used best-effort HTTP and have no
local retry queue. Reconcile previously missing jobs separately. Existing
ZeroMQ spool volumes are not imported or deleted.

## Tests

```sh
python3 -m unittest discover -s agents/cups_filter/tests -v
```
