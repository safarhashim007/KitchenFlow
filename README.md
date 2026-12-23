# KitchenFlow

A self-hosted restaurant Kitchen Order Ticket (KOT) and operations workspace built with zero runtime npm dependencies. It routes table and takeaway orders to kitchen stations, maintains a durable print queue with deduplication, tracks voids and discounts, and provides role-based staff views for waiters, kitchen staff, cashiers, and administrators.

> **Portfolio release:** Uses fictional generic menu data (`menu.txt`) and ships with no real restaurant data, user accounts, databases, credentials, or network configuration.

## What it does

- **Station-based KOT routing:** A single mixed order is split automatically into separate kitchen tickets by station (`Main`, `Tandoor`, `Chinese`).
- **Idempotent order submission:** Clients attach a unique submission key so duplicate retries return the existing order instead of creating duplicate tickets or print jobs.
- **Role-based access control (RBAC):** Separate permissions for `admin`, `waiter`, `kitchen`, and `cashier`.
- **Safe first-run setup:** On a fresh database, no accounts or default passwords exist. The first administrator must be created locally (`127.0.0.1` / `::1`) with a password of 12–128 characters.
- **Voids, holds, and discounts:** Tracks partial/full line voids via `VOID` tickets, supports validated discounts with notes, and enforces optimistic total checks (`expectedTotal`) before recording a payment.
- **UAE 5% inclusive VAT breakdown (illustrative):** Optional TRN and address settings calculate net and VAT breakdowns on receipts and invoices.
- **Durable print queue:** Tracks `pending`, `sending`, `sent`, `virtual`, `failed`, `uncertain`, and `unconfigured` states with `dedupe_key` deduplication and linked `retry_of` reprints.
- **Daily reporting & backups:** Summarizes open orders, tickets, voids, popular items, and recorded sales, with consistent SQLite `VACUUM INTO` snapshot downloads and daily automatic snapshots.

## Tech stack

- **Runtime:** Node.js 22.13+ (24 recommended), zero runtime npm dependencies
- **Backend:** Built-in `node:http`, `node:sqlite` (`DatabaseSync` with WAL mode), `node:net`, `node:crypto` (`scrypt` password hashing, `timingSafeEqual`, SHA-256 session token digests)
- **Frontend:** Vanilla HTML, CSS, and ES modules (`index.html`, `style.css`, `app.js`)
- **Testing:** Built-in `node:test`, `node:assert/strict`, plus an HTTP concurrency/persistence scenario script (`scripts/scenario.mjs`)
- **Container & CI:** Dockerfile + Compose (loopback-only demo) and GitHub Actions workflow across Linux, Windows, and macOS

## Quick start

### Virtual printing demo (recommended)

```sh
npm run demo
```

Open http://localhost:8080 and create the first administrator account (password must be at least 12 characters).

Demo mode (`KOT_DEMO=1`, `KOT_BILLING=1`):
- Stores all data inside `demo-data/` (git-ignored) so it stays isolated from any local instance.
- Uses **virtual printing mode**: tickets and receipts are stored as `virtual` jobs in the queue and never contact physical printers. Inspect ticket text under **Settings → Print queue → Ticket text**.
- Enables sample payment recording and receipt generation.

### Standard local instance

```sh
npm start
```

Or use the launchers (`start.command` on macOS, `start-windows.cmd` on Windows). By default, both billing and physical printing are disabled (`KOT_BILLING` and `KOT_PRINTING` unset).

| Variable | Default | Description |
| --- | --- | --- |
| `PORT` | `8080` | HTTP port (`8081` in launcher scripts) |
| `HOST` | `127.0.0.1` | Bind address (only use `0.0.0.0` on a trusted LAN after local admin setup) |
| `KOT_DB` | `./restaurant.sqlite` | SQLite database path (supports `:memory:` for tests) |
| `KOT_BACKUPS` | `./backups` | Directory for automatic and downloaded snapshots |
| `KOT_DEMO` | unset | Set to `1` for virtual printing mode (no physical TCP writes) |
| `KOT_BILLING` | unset | Set to `1` to enable discounts, tax settings, and payment recording |
| `KOT_PRINTING` | unset | Set to `1` (when not in demo mode) to enable ESC/POS TCP dispatch |
| `KOT_DEMO_SETUP` | unset | Set to `1` with `KOT_DEMO=1` to allow first admin setup through the Docker bridge |
| `KOT_SECURE_COOKIE` | unset | Set to `1` when serving over HTTPS |

### Docker demo

```sh
docker compose up --build
```

Runs a loopback-only (`127.0.0.1:8080`) demo container with persistent storage mounted at `/data`. Docker execution has not been verified in the current environment.

## Recorded payments vs. payment processing

Recording a **Cash** or **Card** payment in KitchenFlow logs that an operator has already accepted payment outside the app (for example, on a cash drawer or standalone card terminal). **KitchenFlow does not integrate with any payment gateway, process live card charges, or verify settlement.** Receipts and invoices explicitly note `not gateway-charged`.

## Virtual printing vs. physical printing

- **Virtual printing (`KOT_DEMO=1`):** Every kitchen ticket, void slip, test print, and receipt is saved in `print_jobs` with status `virtual`. No network sockets are opened. You can inspect the exact formatted text in **Settings → Print queue → Ticket text**.
- **Physical printing (`KOT_PRINTING=1`, non-demo):** `printer.mjs` encodes printable ASCII text with ESC/POS initialization, a 6-line feed, and a cut command, then sends it over a bounded TCP connection (4s timeout).
- **Delivery guarantee:** A `sent` status means **the TCP socket closed without error after writing bytes**. It **does not guarantee the ticket printed on paper** (a printer may be out of paper, jammed, or misbehaving after accepting the bytes). Errors occurring after socket connection are marked `uncertain` and must be checked visually at the printer before manually retrying.

## Architecture

- `server.mjs` — HTTP API, security headers, scrypt authentication & session handling, RBAC, SQLite WAL schema, transactional order/void/billing logic, durable print queue, daily reporting, and backups.
- `printer.mjs` — ESC/POS byte encoding (control-character sanitization, 6-line feed, cut) and bounded TCP transport.
- `app.js`, `style.css`, `index.html` — Responsive staff UI for dining room/orders, kitchen display, cashier desk, reports, and settings/print queue.
- `menu.txt` — Generic fictional demo menu loaded automatically when the `menu` table is empty.
- `scripts/demo.mjs` — Isolated demo launcher using `demo-data/`.
- `scripts/scenario.mjs` — Spawns a temporary HTTP server + database to verify concurrent duplicate requests, multi-station routing, additions, voids, backup integrity (`PRAGMA integrity_check`), and restart persistence.
- `scripts/browser-smoke.py` — Optional Playwright smoke test for desktop and tablet screenshots (requires Python Playwright and Chromium).
- `docs/PORTFOLIO.md` — Case study and Mermaid architecture diagram.
- `docs/FIELD-NOTES.md` — Summary of earlier Ethernet thermal printer observations.
- `.github/workflows/ci.yml` — Runs `npm test` and `npm run scenario` on Ubuntu, Windows, and macOS.

## Testing

```sh
npm test
npm run scenario
```

`npm test` runs:
- `test.mjs` — Authentication, RBAC, table CRUD, printer add/remove/rename, routing, idempotency, voids, billing/printing holds, reports, audit log, and logout.
- `printer.test.mjs` — ESC/POS initialization, note preservation, 6-line feed before cut, and control-character sanitization.
- `workflow.test.mjs` — End-to-end mixed-station order, duplicate key safety, void recalculation, discount validation, optimistic `expectedTotal` check, UAE 5% VAT calculation, recorded Card receipt text, and linked reprint tracking.

`npm run scenario` starts a temporary server with a fresh SQLite database and exercises concurrent duplicate submissions, additions, voids, ticket completion, backup download integrity, and persistence after restart. Set `SCENARIO_ORDERS=480` for a larger synthetic run (not a production benchmark).

## Backup and recovery

Administrators can download a consistent snapshot from **Settings → Database backups**. Automatic snapshots run every 24 hours while the server is running (no cloud sync or retention policy). To restore:

1. Stop the server.
2. Move the existing database and its `-wal` / `-shm` files to a separate folder.
3. Copy the snapshot to the configured `KOT_DB` path (default `restaurant.sqlite`).
4. Do not mix old `-wal` / `-shm` files with a restored snapshot.
5. Restart the server and verify orders.

Snapshots contain staff password hashes and operational data—store them securely.

## Current limitations

- Portfolio release only; not a certified POS system or compliance-verified tax solution.
- No live payment gateway or card terminal integration.
- A `sent` print job indicates socket completion only, not physical paper confirmation.
- No Windows print spooler integration, USB printer transport, offline order submission, or automatic first-floor printer routing.
- UAE 5% VAT calculations are illustrative and have not been compliance-verified.
- No HTTPS termination, cloud backup sync, or backup retention cleanup built in.
- Physical printer hardware, Docker Compose execution, optional Playwright screenshots, and remote GitHub Actions runs are not verified in the local environment.
