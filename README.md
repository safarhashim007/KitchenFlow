# KitchenFlow · v1.0 portfolio release

Self-hosted restaurant KOT and operations workspace. No runtime npm dependencies. Node.js 22.13+ (24 recommended).

## Try it

```sh
npm run demo
```
Open http://localhost:8080 and create an administrator with a password of at least 12 characters. Demo data is isolated in `demo-data/`; virtual tickets never contact physical printers. Sample payments are enabled in demo mode. Use Settings → Print queue → Ticket text to inspect output. See [portfolio walkthrough](docs/PORTFOLIO.md).

For a non-demo local instance run `npm start` (or use the Windows/Mac launchers). Billing and physical printing are disabled by default. Set `PORT` if 8080 is busy. To use tablets on a trusted LAN, set `HOST=0.0.0.0` after local administrator setup and configure the firewall; do not expose the application to the public internet.

## Docker demo

`docker compose up --build` starts a loopback-only published demo with persistent storage. First administrator setup is allowed through the Docker bridge in this demo configuration only. Docker execution has not been verified in the build environment.

## Verification

```sh
npm test
npm run scenario
```
The scenario starts a temporary HTTP server and database, sends concurrent duplicate requests, routes dishes to three stations, adds and voids items, marks a ticket ready, checks a downloaded backup with SQLite integrity_check, and verifies data after restart. Set `SCENARIO_ORDERS=480` for a larger synthetic run. This is not a production benchmark.

Optional browser smoke: install Python Playwright and its Chromium (`pip install playwright`, `playwright install chromium`), then `python scripts/browser-smoke.py`. Set `CHROMIUM` to use an installed browser. Screenshots are written to docs when successful. Browser execution was blocked by the build environment's navigation policy; no passing browser result is claimed.

## Architecture and scope

- `server.mjs`: HTTP routes, SQLite schema, authentication, order transactions, reporting, queue persistence.
- `printer.mjs`: ESC/POS encoding and bounded TCP transport. Sent means socket completion, not confirmed paper output. Ambiguous failures require manual inspection before retry.
- `app.js`, `style.css`: responsive staff workspace and virtual ticket inspection.
- `scripts/`: isolated demo, HTTP scenario and optional browser smoke.
- `.github/workflows/ci.yml`: Node tests and scenario across three operating systems; remote runs not yet verified.

## Recovery

Download a snapshot from Settings as admin. Stop the server, preserve the existing database and its WAL/SHM files in a separate folder, then copy the snapshot to the configured database path (default `restaurant.sqlite`). Do not mix old WAL/SHM files with a restored snapshot. Restart and verify orders. Keep backups off-device separately; snapshots contain staff account hashes and operational data. Automatic snapshots are created every 24 hours while running; no cloud sync or retention policy is implemented.

## Limits

Portfolio release, not certified POS or live deployment. UAE VAT/payment logic is illustrative and not compliance-verified. No payment gateway, Windows spooler integration, USB transport, offline order submission, or automatic first-floor routing. Latest external printer trial sources were unavailable; six-line feed and TCP changes are based on the supplied baseline and documented observations, not a verified merge. Physical hardware, Windows/macOS installers, Docker and remote CI remain unverified. Use HTTPS and a security review before real deployment. Sample data is fictional; no restaurant branding or actual network configuration is bundled.
