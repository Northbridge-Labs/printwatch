# PrintWatch Windows agent

The .NET 10 Windows service evaluates quota policies for the print processor,
stores the last valid policy and local job reservations on disk, and sends
completed jobs to the backend over authenticated HTTP. Policy and jobs are
stored in `%ProgramData%\PrintWatch\agent.sqlite3`. It runs as LocalSystem;
the processor connects through a local named pipe restricted to that account.

This implementation is experimental. Validate it on an isolated print server
and representative printers before using it on a production queue.

## Build and configure

Install the .NET 10 SDK and publish from `agents\windows`:

```powershell
dotnet publish agent\PrintWatch.Agent.csproj -c Release -r win-x64 --self-contained true -o package\agent
dotnet run --project tests\agent\AgentTests.csproj -c Release
```

In an administrator-controlled `%ProgramData%\PrintWatch` directory, create
`agent.json`:

```json
{
  "api_base_url": "https://printwatch.example.com/",
  "ingest_token": "replace-with-the-configured-ingest-service-token",
  "sync_interval_seconds": 30
}
```

Use the backend's `INGEST_SERVICE_TOKEN` and HTTPS. Plain HTTP is permitted
only for loopback. Provision the directory and configuration file so only
LocalSystem and administrators can access them, before placing the token
there. The service restricts its data and completion directories to these
accounts at startup; pre-existing files must also be trusted and protected.
Do not use a directory containing untrusted files or reparse points.

Install the published executable as a LocalSystem service:

```powershell
sc.exe create PrintWatchAgent binPath= '"C:\Program Files\PrintWatch\printwatch-agent.exe"' start= auto
sc.exe start PrintWatchAgent
```

Copy the published directory to `C:\Program Files\PrintWatch` first. Service
errors are recorded in the Windows Application event log. Start the service
and confirm its initial policy sync before assigning the print processor to a
test queue.

When replacing the older agent, stop it before installing the new service.
Back up and reconcile its existing `jobs.jsonl`, checkpoint, and spool files
first: the new service does not import or replay them. The old ZeroMQ
transport did not provide end-to-end acknowledgments, so reconciliation may
require checking for duplicates as well as missing jobs.

When upgrading from the JSON-state version, stop the service and back up the
entire data directory first. On first startup, the service validates and
transactionally imports `agent-state.json`, including its policy and pending
reservations. The JSON file remains as a backup and is not updated afterwards;
do not use it to downgrade or restore state without reconciliation. A failed
import prevents startup and is retried on the next start. Back up the SQLite
database with the service stopped, together with the completion directory.

## Decisions and recovery

- The agent denies jobs if it cannot load a valid policy, cannot persist its
  decision, or cannot be reached. The processor also denies jobs when required
  spooler metadata is unavailable.
- A valid downloaded policy is persisted and remains in use when the API is
  unavailable. Rules and accumulated local usage are evaluated without network
  access. Agents synchronize periodically and do not coordinate reservations;
  limits shared across agents can therefore be exceeded even while connected,
  and especially while offline.
- User and department rules both apply per user. Daily and monthly limits
  use UTC dates. Page usage is pages multiplied by copies; zero limits mean
  unlimited. Unknown page counts and unknown or ambiguous users are allowed
  and logged. When the printer is unknown or ambiguous, the agent allows
  unknown cost but still enforces any calculable page limit.
- Printer names are matched exactly, as in backend ingestion. Check names and
  configure rates for automatically created printers before relying on cost
  limits; their default rates are zero.
- Offline cost uses the cached printer rates. The backend calculates cost
  when it receives a job, so usage can change on synchronization if rates
  changed while the agent was offline.
- Approved jobs are reserved before printing, preventing concurrent jobs from
  spending the same local quota. On completion, a durable result is written
  for the agent to ingest. HTTP retries use an idempotency key; a job remains
  locally accounted until an acknowledged upload and subsequent policy
  snapshot have both been persisted.
- A spooler crash or an error writing the completion file can leave an
  unresolved reservation. It remains charged conservatively and requires
  administrator investigation. Once the actual outcome is known, an
  administrator can atomically place a UTF-8 JSON file named `<event_id>.json`
  in the `completed` directory containing `{"id":"<event_id>","success":true}`
  (or `false` for a failed job). With the service stopped, an administrator can
  inspect reserved IDs using the SQLite CLI:

  ```powershell
  sqlite3 "$env:ProgramData\PrintWatch\agent.sqlite3" "SELECT id FROM jobs WHERE json_extract(body, '$.status') = 'reserved';"
  ```

  The service processes completion files on its next sync. Do not delete the
  database: it also contains offline jobs and the cached policy.

`winprint` success does not prove that paper was physically printed. Page
counts and DEVMODE flags may be unavailable or inaccurate for some drivers.
The agent state contains usernames and document names and must be protected
and backed up accordingly.
