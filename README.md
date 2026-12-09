# PrintWatch (Beta)

## This software is in beta version.

Printer management & print job logging platform.
Captures print/scan/copy jobs from CUPS (Linux/macOS) and Windows spoolers,
stores them in PostgreSQL, computes cost, enforces quotas, raises alerts,
and exposes a developer API for third-party printer apps to log jobs.

## Why choose PrintWatch?

- Open source: PrintWatch is open source, so you can customize it, integrate with other applications, adapt it to your business' needs, to different manufacturers, models, etc.
- Flexible: PrintWatch is designed in a modular architecture, so it's as easy as to create a new Django app to add new features and customizations to it. 
- Multiplatform: PrintWatch is multiplaform. Currently runs on Windows, Linux and macOS.
- Corporate support: Northbridge Labs provide corporate support and customization services for this app. Get in touch to know more about our services.
- REST API: PrintWatch provides API and docs, so you can integrate it with your own app.
  
## Stack

- **Backend**: Python 3.12, Django 5, DRF, SimpleJWT, drf-spectacular
- **Architecture**: modular monolith — one Django app per bounded context
  (`accounts`, `printers`, `jobs`, `quotas`, `reporting`, `alerts`, `ingest`)
- **Layering** (per app): View → Service → Repository → Model, with
  framework-agnostic `domain/` records + interfaces (Protocols). SOLID,
  Strategy/Factory/Repository/Facade/Chain-of-Responsibility/Adapter/Command
  patterns, minimal custom DI container.
- **Cache / broker**: Valkey
- **DB**: PostgreSQL 16
- **Async**: Celery + beat
- **Ingest**: authenticated HTTP API for native agents.
- **Frontend**: React 18 + TypeScript + Vite + Material UI

## Quick start

```bash
cp .env.example .env
docker compose up --build
```

Services:

| Service | Port | Purpose |
|---|---|---|
| `db` | 5432 | PostgreSQL |
| `cache` | 6379 | Valkey |
| `backend` | 8000 | DRF + Swagger |
| `worker` | — | Celery worker |
| `beat` | — | Celery beat (periodic alerts/quota recompute) |
| `frontend` | 5173 | Vite dev server |

First run:

```bash
docker compose exec backend python manage.py migrate
docker compose exec backend python manage.py createsuperuser
```

Open:

- Frontend: http://localhost:5173
- API + Swagger: http://localhost:8000/api/docs/
- Admin: http://localhost:8000/admin/

## API surface

### Internal (not in Swagger)

- `GET /api/ingest/cups/policy` and `POST /api/ingest/cups/jobs` —
  CUPS policy synchronization and idempotent job delivery.
- `GET /api/ingest/windows/policy` and `POST /api/ingest/windows/jobs` —
  Windows policy synchronization and idempotent job delivery.

### Admin / user (JWT)

- `POST /api/auth/login`, `/api/auth/refresh`, `GET /api/auth/me`
- `GET /api/users` — operator/admin user selection for quota rules
- `GET/POST /api/printers`, `/api/printers/<id>`
- `GET/POST /api/departments`, `/api/departments/<id>`
- `GET /api/jobs`, `/api/jobs/<id>`
- `GET/POST /api/quotas/rules`, `/api/quotas/rules/<id>`, `GET /api/quotas/usage`
- `GET/POST /api/alerts/rules`, `/api/alerts/rules/<id>`, `GET /api/alerts/events`
- `GET /api/reporting/{summary,pages-by-user,pages-by-printer,jobs-by-type,cost-trend}`
- `GET/POST /api/developer-tokens`, `POST /api/developer-tokens/<id>/revoke`

### Developer (versioned, in Swagger under "Developer API")

- `POST /api/v1/jobs/log` — log a print/scan/copy job. Auth: long-lived
  developer JWT (Bearer). Throttled 60/min. Synchronous 201 response.

Mint a developer token from the admin UI ("Developer Tokens" page) or
`POST /api/developer-tokens` — the JWT is returned once.

## Native agents

### CUPS agent and filter (Linux/macOS)

```bash
sudo agents/cups_filter/install.sh
```

See `agents/cups_filter/README.md`.

### Windows print processor

The x64 Windows print processor is implemented in C++; its agent is a .NET 10
Windows service:

```powershell
Set-Location agents\windows
cmake -S . -B build -A x64
cmake --build build --config Release
ctest --test-dir build -C Release --output-on-failure
dotnet publish agent\PrintWatch.Agent.csproj -c Release -r win-x64 --self-contained true -o package\agent
dotnet run --project tests\agent\AgentTests.csproj -c Release
```

The print processor is experimental and has not yet been validated through a
real Windows spooler. See `agents/windows/print_processor/README.md` and
`agents/windows/agent/README.md` for test deployment and limitations.
Pre-print quota enforcement only applies where the Windows print processor or
the CUPS filter is actually installed in the relevant queue's print path.
## Architecture notes

- **SOLID**: each layer has a single responsibility; services depend on
  Protocols, not ORM. New job types/sources are added by registering a new
  Strategy, without modifying existing code (OCP).
- **Patterns**:
  - *Strategy* — `CostStrategy` (per `job_type`), `IngestionProcessor` (per source)
  - *Factory* —   `CostStrategyFactory`, `IngestionProcessorFactory`
  - *Repository* — `Django*Repository` per app
  - *Service Layer* — business logic in `services/`
  - *Facade* — `JobIngestionFacade` (single entry used by the ingest APIs)
  - *Chain of Responsibility* — post-ingest pipeline (quota → alert)
  - *Command* — Celery tasks
- **DI**: tiny custom container in `apps/common/container.py`. Apps register
  their services in `containers.py`, wired in `AppConfig.ready()`.
- **Events**: direct calls in the facade (no signals, no event bus) —
  explicit and easy to trace.

## Testing

```bash
docker compose exec backend pytest
```

Unit tests for services run without a database (services depend on
injected interfaces, fakes are used in tests). Integration tests run
against a test PostgreSQL.

## Developer integration guide

1. Get an admin to mint a developer token (Dashboard → Developer Tokens).
2. Use the token as `Authorization: Bearer <token>`.
3. `POST /api/v1/jobs/log` with the JSON body documented in Swagger.
4. Inspect the full schema at `/api/schema/` for client codegen
   (`openapi-generator-cli generate -i http://localhost:8000/api/schema/ -g typescript-axios`).

## Corporate support

Get in touch for corporate support: contato@northbridgelabs.com.br

## License

MIT.
