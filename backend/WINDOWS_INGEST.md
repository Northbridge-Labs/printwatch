# Agent ingest protocol

Both endpoints require the configured, nonempty `INGEST_SERVICE_TOKEN` in
`X-Ingest-Token`. Deploy behind TLS and restrict token distribution. An absent,
empty or incorrect token returns 401. Paths do not end in a slash.
Valid service-token requests bypass the public per-user throttle so agents
can replay backlogs; invalid tokens remain throttled. Also protect these
endpoints with network access controls and an appropriate reverse-proxy limit.

`GET /api/ingest/windows/policy` returns an unpaginated, no-store JSON object:
`GET /api/ingest/cups/policy` returns the same snapshot.

```json
{
  "schema_version": 1,
  "generated_at": "2026-07-27T12:00:00Z",
  "users": [{"id": 1, "username": null, "email": "a@example.com", "department_id": 1}],
  "printers": [{"name": "P", "cost_per_page_bw": "0.1000", "cost_per_page_color": "0.5000"}],
  "rules": [{"id": 1, "scope": "department", "user_id": null, "department_id": 1,
             "period": "daily", "page_limit": 100, "cost_limit": "0.0000",
             "active_from": "2026-07-01", "active_until": null}],
  "usage": [{"user_id": 1, "date": "2026-07-27", "pages": 6, "cost": "0.6000"}]
}
```

All users, printers, and rules are included, including future and expired
rules. Usage is grouped by user and UTC date for the current UTC calendar
month, using matched print/copy jobs only. Pages are `pages * copies`; cost is
the sum of stored job costs. Scans and unmatched jobs do not contribute.
Username and email matching is case-insensitive; ambiguous matches are logged
as unmatched rather than assigned to an arbitrary user.
Limits of zero disable that dimension; nonzero limits are breached when usage
exceeds them. Dates are inclusive; each department rule applies separately to
each member, not to pooled department usage. All applicable user and department
rules apply. Rules apply on each day within their active interval; the selected
daily or monthly usage is for the full calendar period, not truncated to the
rule's active dates. Existing invalid legacy rules are not repaired by the API.
The separate database reads are not a point-in-time database snapshot; other
writes can occur during generation.

`POST /api/ingest/windows/jobs` accepts the existing internal job fields:
`event_id` (required UUID), `printer`, `username`, `pages`, `submitted_at`
(ISO datetime), optional `job_type` (`print`, `copy`, or `scan`, default
`print`), `document_name` (default empty), `copies` (default 1), `color` and
`duplex` (default false), `raw` (default `{}`), and optional `source` (must
be `windows`). Unknown fields are rejected. A new job returns 201 and a
matching retry returns 200, both with `id`, `uuid`, `cost` and `flags`. An
event ID reused with different normalized job content returns 409. Validation
errors return 400; failures are not acknowledged. The event UUID is the
database-unique job UUID and the job transaction commits before success. Keep
event UUIDs stable across retries and do not delete jobs whose retry identities
must remain reserved. Asynchronous quota/alert dispatch is scheduled after
commit, but is not a transactional outbox: broker failures are logged and
can lose those follow-up tasks.

Usage snapshots only contain committed backend jobs: agents must account for
their own not-yet-ingested jobs when operating offline. No cross-agent offline
reservation is provided. Polling, caching the last valid snapshot, and
enforcement are agent responsibilities.

`POST /api/ingest/cups/jobs` uses the same contract and retry semantics, but
its `source`, if provided, must be `cups`. Its recorded source is always
`cups`. CUPS filter completion means data was forwarded, not that physical
printing succeeded.
