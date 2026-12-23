# KitchenFlow case study & architecture

**Problem:** Restaurant staff need to send a single table or takeaway order to multiple kitchen stations (`Main`, `Tandoor`, `Chinese`) without manually copying tickets, while preventing duplicate slips during retries and keeping billing totals transparent.

**Design:** A zero-dependency Node.js HTTP server coordinates tablet/desktop clients, transactional SQLite (WAL) order writes, station-based KOT routing, and a durable print queue with deduplication keys. Billing supports discounts, UAE 5% inclusive VAT breakdown, optimistic total checks, and explicitly labeled payment recording (distinguished from live payment gateway processing).

## Complete order-to-ticket-to-bill flow

1. **Setup & routing:** Admin configures staff roles, dining tables, printers, and menu items. Every menu item carries a station tag (`Main`, `Tandoor`, or `Chinese`) shown in Orders, Cart, and Settings → Menu.
2. **Mixed order creation:** Waiter adds dishes from multiple stations to a table or takeaway order with optional preparation notes.
3. **Idempotent submission:** Client sends the order with a unique submission `key`. Server executes a single SQLite transaction creating/updating the order, generating separate `NEW` / `ADD` KOT tickets per station, and inserting deduplicated `print_jobs` (`dedupe_key = ticket:<id>`). Duplicate retries return the original order without creating duplicate tickets.
4. **Kitchen & print queue:** Kitchen marks tickets ready or acknowledges `VOID` tickets. Settings → Print queue shows status counts, filters (`All`, `Needs attention`, `Queued`, `Sent`, `Virtual`), clear state badges (`Queued`, `Sending`, `Sent (socket ack)`, `Virtual (demo)`, `Failed`, `Uncertain · inspect paper`, `No printer IP`), attempt counts, and `Retry` / `Reprint` controls (blocking duplicate active retries).
5. **Discount, tax, and payment recording:** Cashier reviews subtotal, applies an optional validated discount with reason, verifies 5% inclusive VAT breakdown (when TRN is set), checks the optimistic `expectedTotal`, and records `Cash` or `Card` (explicitly labeled as manually recorded, not charged via a gateway). A deduplicated receipt job (`dedupe_key = bill:<orderId>`) is queued with full breakdown.
6. **Reporting & backups:** Daily reports summarize open orders, tickets, voids, net popular items, and recorded paid sales. Admin can download consistent SQLite snapshots from Settings.

## Architecture

```mermaid
flowchart LR
  subgraph Clients
    W[Waiter Tablet]
    K[Kitchen Display]
    C[Cashier Desk]
    A[Admin Settings]
  end

  W & K & C & A --> H[Node.js HTTP API]
  H --> S[Session & RBAC]
  S --> O[Transactional Order Service]
  O --> R{Station Router}
  R --> M[Main KOT]
  R --> T[Tandoor KOT]
  R --> CH[Chinese KOT]
  M & T & CH --> D[(SQLite WAL)]
  O --> B[Billing: Discounts, VAT & Payment Recording]
  B --> D
  D --> Q[Durable Print Queue\ndedupe_key + retry_of]
  Q --> V[Virtual Ticket Preview]
  Q --> P[ESC/POS TCP Transport]
  D --> RP[Daily Reports & Backups]
```

## Verification & screenshots

- **Automated tests (`npm test`):**
  - `test.mjs`: auth, RBAC, tables, printer add/remove/permissions, routing, idempotency, voids, holds, reports, audit, logout.
  - `printer.test.mjs`: ESC/POS initialization, 6-line feed before cut, control command sanitization.
  - `workflow.test.mjs`: end-to-end mixed order (`Main` + `Tandoor` + `Chinese`), duplicate submission safety, void recalculation, discount validation, stale `expectedTotal` protection, UAE 5% VAT invoice calculation, recorded Card payment receipt text, and linked reprint job tracking.
- **Screenshots:** Automated screenshot capture could not be executed in this environment because Chrome remote debugging (`DevToolsActivePort`) was unavailable and Python Playwright is not installed. Run `python scripts/browser-smoke.py` locally with Playwright installed to capture `docs/desktop.png`, `docs/order.png`, and `docs/tablet.png`.

## Field notes

Earlier prototype testing used physical Ethernet thermal printers. An outdated DHCP address and short feed before cutting were investigated; short tickets printed cleanly after the feed adjustment. This portfolio release has not been verified against physical hardware or a live payment gateway.
