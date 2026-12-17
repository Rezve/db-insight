# DB Insight

A self-hosted database analysis tool built with Next.js. Connect to a SQL Server, PostgreSQL, MySQL, MongoDB or Amazon DocumentDB database and explore its schema, run queries, analyze table distributions, inspect indexes, and visualize execution plans — all from a browser UI with credentials that never leave your machine.

> Built for developers and DBAs who want a lightweight, local-first alternative to heavyweight SQL Server Management Studio, pgAdmin, MySQL Workbench or MongoDB Compass features. No telemetry, no cloud dependency — your credentials stay on your machine.

**Supports:** SQL Server 2016+ / Azure SQL, PostgreSQL 12+, MySQL 8+, MongoDB, and
Amazon DocumentDB ([untested against a live cluster](#amazon-documentdb)).

Not every feature exists on every engine. Each driver declares what it supports and
the UI hides the rest — see [Engine support](#engine-support).

<!-- Add a screenshot here: docs/screenshot.png -->

---

## Contents

- [Features](#features)
- [Engine support](#engine-support)
- [Running with Docker (recommended)](#running-with-docker-recommended)
- [Running Locally (development)](#running-locally-development)
- [Configuration](#configuration)
- [Security Notes](#security-notes)
- [Health Check](#health-check)
- [Troubleshooting](#troubleshooting)
- [Tech Stack](#tech-stack)
- [Project Structure](#project-structure)

---

## Features

- **Secure connection management** — credentials stored server-side in memory, never exposed to the browser; saved connections encrypted with AES-256-GCM
- **SQL Editor** — Monaco-based editor with SQL autocomplete, run selected text, execution plan visualization, and STATISTICS IO/TIME capture
- **Table Analysis** — per-table tabs for overview, data distribution charts, index details, and missing index recommendations
  - Three sample sizes available: Small (TOP 1000), Medium (TOP 10000), Full (warns if >500k rows)
- **Index Insights** — current index structure and usage metrics (SQL Server DMVs, `pg_stat_user_indexes`, MySQL `performance_schema`), plus SQL Server's missing index suggestions
- **Column Distribution** — selectivity analysis and data distribution histograms using column statistics
- **First-run setup wizard** — guides you through configuration on first launch; no manual config files required
- **Dark mode** support

---

## Engine support

| Feature | SQL Server | PostgreSQL | MySQL | MongoDB / DocumentDB |
|---|---|---|---|---|
| Tables / collections, views, sizes, row counts | ✓ | ✓ | ✓ | ✓ |
| Stored procedures | ✓ | ✓ | ✓ | — |
| Triggers, foreign keys | ✓ | ✓ | ✓ | — |
| Schema tab | Declared columns | Declared columns | Declared columns | Fields inferred from sampled documents |
| Data preview, column distribution | ✓ | ✓ | ✓ | ✓ |
| Index list, sizes and usage | ✓ | ✓ | ✓ | ✓ |
| Missing-index advisor | ✓ | — | — | — |
| Alter table (columns, keys) | ✓ | ✓ | ✓ | — |
| Index maintenance | Drop, disable, rebuild, reorganize | Drop, rebuild, reorganize | Drop, rebuild, reorganize | Drop only |
| Query editor | T-SQL | SQL | SQL | mongosh-style shell syntax |
| Execution plan | Graphical + text | `EXPLAIN` text | `EXPLAIN` text | `explain()` JSON |
| STATISTICS IO/TIME | ✓ | — | — | — |
| Inline edit in the results grid | ✓ | ✓ | ✓ | `find` results, top-level fields, by `_id` |
| MCP server (read-only tools) | ✓ | ✓ | ✓ | ✓ |

### MongoDB

- **Connecting.** Fill in host, port, user and password, or paste a `mongodb://` /
  `mongodb+srv://` connection string. When both are given, a username/password typed
  into the form overrides the one in the connection string, and the database field
  overrides its path. Credentials are optional for instances without authentication.
  A CA certificate (PEM) can be pasted for TLS verification.
- **Editor.** Queries are written in mongosh style, for example
  `db.orders.find({ status: "paid" }).sort({ createdAt: -1 }).limit(50)`. The text is
  parsed, never evaluated as JavaScript: `find`, `findOne`, `aggregate`,
  `countDocuments`, `distinct`, `getIndexes`, `stats`, the insert/update/replace/delete
  methods, `createIndex` and `dropIndex` are supported, with literals such as
  `ObjectId(...)`, `ISODate(...)`, `NumberLong(...)` and `NumberDecimal(...)`.
  Functions, operators, variables and `db.runCommand` are rejected. Collections whose
  names are not plain identifiers are written `db.getCollection("audit.events")`.
- **Results.** Documents can be shown as coloured, foldable **JSON**, as a **Tree** of
  field / value / type rows, or as a flat **Table**. The choice is remembered in the
  browser. Values and whole documents can be copied in shell syntax; editing is done in
  the table.
- **Schema is inferred.** MongoDB has no declared schema, so the Schema tab, editor
  autocomplete and the MCP `get_schema` tool sample up to 1,000 documents per
  collection and report each field path, the types seen and how often it is present.
  Fields that occur only outside the sample are not listed.
- **MCP.** `run_query` accepts read methods only, and every aggregation stage is
  checked against an allowlist (so `$out`, `$merge`, `$where` and `$function` are
  refused, including inside `$lookup` / `$unionWith` / `$facet`). MongoDB has no
  engine-level read-only mode, so for a hard guarantee connect with a read-only user.

### Azure DocumentDB

Azure DocumentDB (formerly Azure Cosmos DB for MongoDB vCore) is a different product from
Amazon DocumentDB. Choose the **MongoDB** engine and paste the connection string from the
Azure portal, replacing its password placeholder or typing the password into the form.
Alternatively enter `<cluster>.global.mongocluster.cosmos.azure.com` as the server and
leave the port empty. TLS, SCRAM-SHA-256 and `retryWrites=false` are applied automatically.
Your client IP must be allowed in the cluster's networking settings. Microsoft Entra ID
authentication is not supported.

### Amazon DocumentDB

DocumentDB uses the same driver as MongoDB with different defaults: TLS on,
`retryWrites=false`, no `mongodb+srv://`, and no `$facet` / `$bucket` in the queries the
app issues. **This path was written from AWS's documented differences and has not been
tested against a live cluster** — treat it as experimental and please report what breaks.
IAM authentication is not supported. Clusters are reachable only from inside their VPC,
so run DB Insight there or through a tunnel, and paste the Amazon RDS CA bundle into the
CA certificate field to verify TLS.

---

## Running with Docker (recommended)

> **Note:** The Docker image is not yet published. To use this method, build the image locally first:
> ```bash
> docker build -t db-insight .
> ```
> Then replace `yourdockerhubuser/db-insight` with `db-insight` in the commands below.

### Quick start

```bash
docker run -d \
  -p 3000:3000 \
  -v /your/host/path:/data \
  yourdockerhubuser/db-insight
```

The `-d` flag runs the container in the background — your terminal is free immediately. Open [http://localhost:3000](http://localhost:3000) and the setup wizard will appear on first visit.

To stop the container:

```bash
docker stop <container-id>
```

Get the container ID with `docker ps`.

### Using Docker Compose

Clone the repo and run:

```bash
docker-compose up -d
```

The default `docker-compose.yml` uses a named Docker volume (`db-insight-data`) mapped to `/data` inside the container. All persistent state lives there.

### Updating to a new version

```bash
docker-compose pull
docker-compose up -d
```

Your data, saved connections, and encryption key are preserved across every update — the volume is independent of the container image. Schema migrations run automatically on startup.

### Rolling back

Pin a specific version tag in `docker-compose.yml`:

```yaml
image: yourdockerhubuser/db-insight:0.1.0
```

---

## Running Locally (development)

### Prerequisites

- Node.js 20+
- Access to a SQL Server, PostgreSQL, MySQL or MongoDB instance

### Setup

```bash
npm install
npm run dev
```

Open [http://localhost:3000](http://localhost:3000). The setup wizard will appear on first run and write its config to `./data/config.json`.

To skip the wizard, create a `.env.local` file before starting:

```env
SESSION_SECRET=your-32-char-or-longer-secret-here
```

### Production build (local)

```bash
npm run build
npm run start
```

This also uses `./data/` for storage — the same folder as `npm run dev`, so your saved connections carry over.

### Test databases for development

To work on multi-engine support without pointing at a real server, start seeded
PostgreSQL, MySQL and MongoDB instances:

```bash
docker compose -f docker-compose.dev-databases.yml up -d
```

PostgreSQL and MySQL are seeded with the same small schema (tables, a view, foreign
keys, indexes, a generated column and a stored routine), so every panel has something
to show. MongoDB gets the equivalent collections plus nested documents, mixed-type and
sparse fields, a view, and collections with awkward names (`audit.events`):

| Engine | Host | Port | User | Password | Database |
|---|---|---|---|---|---|
| PostgreSQL | localhost | 55432 | dbinsight | dbinsight | demo |
| MySQL | localhost | 33306 | dbinsight | dbinsight | demo |
| MongoDB | localhost | 57017 | dbinsight | dbinsight | demo |

There is no local stand-in for Amazon DocumentDB; it only runs inside AWS.

The ports are deliberately non-standard so they do not collide with a server
already installed on the machine. Stop them with
`docker compose -f docker-compose.dev-databases.yml down` (add `-v` to discard the data).

---

## Configuration

All options are passed as environment variables (Docker) or via `.env.local` (local dev):

| Variable | Default | Description |
|---|---|---|
| `DATA_DIR` | `/data` | Path inside the container where the database, encryption key, and config are stored. Mount a volume here. |
| `SESSION_SECRET` | _(wizard)_ | Session cookie signing secret. Min 32 characters. If set, the setup wizard is skipped. Generate one with `openssl rand -hex 32`. |
| `PORT` | `3000` | HTTP port the server listens on. |

**Skipping the setup wizard** (useful for automated deployments):

```yaml
environment:
  SESSION_SECRET: "your-secret-here-minimum-32-characters"
```

### Persistent data

Everything is stored in `DATA_DIR`:

| File | Contents |
|---|---|
| `config.json` | Session secret and setup metadata |
| `editor.db` | Saved connections, editor tabs, query history |
| `.key` | AES-256-GCM encryption key for stored passwords |

---

## Security Notes

- Credentials are stored in a server-side `Map` keyed by session ID — never serialized into the cookie or sent to the client
- Saved connection passwords are encrypted with AES-256-GCM before being written to SQLite; the key lives in `DATA_DIR/.key`
- The iron-session cookie is `httpOnly`, `sameSite: strict`, and `secure` in production
- This tool is designed for **personal or trusted-network use** — place it behind a reverse proxy with authentication if exposing it more broadly

---

## Health Check

`GET /api/health` returns the current status without authentication:

```json
{
  "status": "ok",
  "appVersion": "0.1.0",
  "setupComplete": true,
  "dataDir": "accessible",
  "timestamp": "2026-05-05T10:00:00.000Z"
}
```

Useful for Docker Compose health checks, uptime monitors, and reverse proxy probes.

---

## Troubleshooting

**Setup wizard appears on every restart**
Ensure the data volume is mounted correctly. The wizard re-runs when `config.json` is missing or unreadable. For Docker, confirm your volume mapping with `docker inspect <container>`.

**I forgot my SESSION_SECRET / want to reset setup**
Delete `data/config.json` (or `DATA_DIR/config.json` in Docker) and restart. The setup wizard will re-run and generate a new secret. Existing saved connections are preserved in `editor.db`.

**Can't connect to SQL Server**
- Confirm TCP/IP is enabled in SQL Server Configuration Manager
- Check that port 1433 (or your custom port) is open in the firewall
- For Azure SQL, verify the server firewall allows your IP address
- Try `sa` or a SQL auth account first to rule out Windows auth issues in a containerized environment

**Query runs slowly / times out**
Use the Small sample size for initial exploration on large tables. Full scans on tables >500k rows will warn before executing.

---

## Tech Stack

| Layer | Technology |
|---|---|
| Framework | Next.js 16 (App Router) + React 19 + TypeScript |
| Styling | Tailwind CSS v4 + shadcn/ui |
| Editor | Monaco Editor with SQL and mongosh-syntax autocomplete |
| Charts | Recharts |
| Database | mssql v11 (SQL Server / Azure SQL), pg (PostgreSQL), mysql2 (MySQL), mongodb v7 (MongoDB / DocumentDB) |
| Local storage | better-sqlite3 (saved connections, editor tabs, query history) |
| Session | iron-session (encrypted cookie, server-side pool store) |
| Encryption | AES-256-GCM (saved connection passwords) |

---

## Project Structure

<details>
<summary>Expand (for contributors)</summary>

```
src/
├── app/
│   ├── setup/                # First-run setup wizard
│   ├── connect/              # Connection page
│   ├── dashboard/            # Database overview (tables + views)
│   │   ├── editor/           # Query editor
│   │   ├── history/          # Database snapshot history
│   │   ├── mcp/              # MCP server settings, approvals, audit log
│   │   ├── settings/         # App settings
│   │   ├── tables/[name]/    # Per-table analysis
│   │   ├── views/[name]/     # View definition
│   │   ├── procedures/[name]/# Stored procedure definition
│   │   └── triggers/...      # Trigger detail
│   └── api/
│       ├── setup/            # First-run config endpoint
│       ├── health/           # Health check (GET /api/health)
│       ├── connect/          # Authenticate + create connection pool
│       ├── disconnect/       # Close session
│       ├── query/            # Execute a query + return plan / statistics
│       ├── update/           # Inline edits from the results grid
│       ├── connections/      # Saved connection CRUD
│       ├── schema/           # Tables, columns, procedures, functions, DDL
│       ├── analysis/         # Row count, table size, indexes, distribution
│       ├── summary/          # Database summary + history snapshots
│       └── mcp/              # MCP endpoint, status, approvals, log
├── components/
│   ├── editor/               # SqlEditor, ResultsTable, QueryPlanVisualizer
│   ├── analysis/             # ColumnDistribution, IndexList, MissingIndexes
│   ├── connect/              # Connection form components
│   ├── dashboard/            # Header, Sidebar, TableCard
│   └── ui/                   # shadcn/ui primitives
└── lib/
    ├── config.ts             # DATA_DIR, session secret, setup state
    ├── session.ts            # iron-session config
    ├── session-store.ts      # In-memory credential + pool stores
    ├── editor-db.ts          # SQLite: saved connections, editor tabs
    ├── stats-db.ts           # SQLite: database snapshots
    ├── crypto.ts             # AES-256-GCM encrypt/decrypt
    ├── engine-options.ts     # Per-engine connect-form defaults
    ├── table-ref.ts          # Splits "schema.table" / "db.collection" refs
    ├── mongo-uri.ts          # Browser-safe MongoDB URI parsing + redaction
    ├── mongo-shell/          # mongosh-syntax lexer, parser, printer,
    │                         #   read-only guard, Monaco language (no `mongodb` import)
    ├── mcp/                  # MCP tools, read-only guard, approvals
    └── db/
        ├── types.ts          # DbDriver contract + capability flags
        ├── registry.ts       # Engine → driver (server only)
        ├── ddl-registry.ts   # Engine → DDL builders / quoting (browser-safe)
        ├── index.ts          # runIntrospection(), runPrepared(), pool helpers
        └── drivers/
            ├── sqlserver/    # index.ts, queries.ts, ddl.ts
            ├── postgres/
            ├── mysql/
            └── mongodb/      # MongoDB + DocumentDB: introspect, infer,
                              #   execute, materialize, edit, normalize
```

</details>
