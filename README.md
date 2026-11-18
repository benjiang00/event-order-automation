# Event Order Automation

A Google Apps Script system that runs food and beverage ordering for a multi-day corporate convention at a 900+ room Manhattan luxury hotel. Guests order through a web form. The script then invoices each order, sends revised invoices when an order changes, builds the kitchen and service sheets the operations team works from, and prints one delivery ticket per drop.

I built it for an annual pharmaceutical industry convention with about 140 client companies ordering catering to their meeting suites across the week. The hotel and event names have been removed from this copy, and all the data in `sample-data/` is made up.

## The problem

Before this system, every step after a guest submitted an order was done by hand.

- Typing each order into an invoice, exporting a PDF and emailing it
- Reading emailed change requests and re-doing the invoice by hand
- Building pivot tables to count items for the chefs and purchasing
- Grouping deliveries by hand into breakfast, breaks and lunch, and refresh rounds
- Copying each delivery into a Word document, one page per ticket, in large print

With 1,100+ form submissions in a week, this took days and invited errors.

## What it does now

The script runs on a timer every few minutes, with nobody watching. Each run works through these steps.

1. **Reads every order** on the form responses tab and spots new or edited ones by hashing each row.
2. **Invoices new orders.** It fills the invoice template, saves a PDF to Drive and emails it to the guest with a link to edit their own order.
3. **Handles changes.** An edited order gets a revised invoice automatically. After the change cutoff date, edits are held for staff approval instead.
4. **Rebuilds the working tabs** the team uses during the event, listed below.

| Tab | What it shows |
| --- | --- |
| Dashboard | Orders, sales and counts for the week, compared with last year |
| Run Sheet | Every delivery for each day, sorted by time and room |
| Clear Schedule | When to clear each room, and what to clear |
| Kitchen Counts | Each item by hour of delivery, split into morning and afternoon waves |
| Weekly Counts | Week totals and sales by service and item |
| Order Lines | One clean row per room, day and item |
| Check These | Unreadable times, missing delivery times, duplicate rooms and other problems |
| Changes | Where staff type phone or email changes (new time, new quantity, cancel), applied on the next rebuild |

From the sheet's menu, staff can also **create delivery tickets** for any day. That makes one Google Doc page per drop with the time, room and items in large print, and the guest's allergies and dietary notes when there are any.

### Safety features

- **Safety limit.** If more orders than expected suddenly have no invoice on record, nothing is sent and the owner gets an alert. This stops a bad sheet edit from emailing every guest.
- **Test mode.** `mode: 'TEST'` sends every email to a test address instead of guests.
- **Script lock.** Overlapping runs can't double-send.
- **Time budget.** Each run stops starting new invoices before Apps Script's time limit and picks up where it left off on the next run.

## How it fits together

```mermaid
flowchart LR
    A[Guest fills out web form] --> B[Form responses tab in Google Sheets]
    B --> C{Timer runs every 5 min}
    C -->|New order| D[Fill invoice template]
    C -->|Edited order| E{Before change cutoff?}
    E -->|Yes| D
    E -->|No| F[Hold for staff approval]
    D --> G[Save PDF to Drive]
    G --> H[Email guest with PDF and edit link]
    C --> I[Rebuild working tabs]
    I --> J[Dashboard, Run Sheet, Clear Schedule, Kitchen Counts, Weekly Counts]
    I --> K[Delivery tickets, one page per drop]
```

## Code layout

```
src/
  Automation.gs   the system itself, in three parts
                    1. order logic (pure JavaScript, no Google calls)
                    2. Sheets, Drive, Docs and Gmail
                    3. a custom spreadsheet function used by the invoice template
  Settings.gs     the only file a user edits: folder, dates, cutoff, mode
  Brand.gs        logo and banner images as base64 (placeholders in this copy)
tests/
  order-logic.test.js   tests for part 1, run in Node
sample-data/
  sample-responses.csv  three made-up orders in the same shape as the real form
```

Part 1 makes no Google calls, so the core logic (reading the form's columns, building order lines, sorting tickets, kitchen counts, staff changes) can be tested outside Apps Script with Node.

```
node --test tests/*.test.js
```

## Setup in your own Google account

1. Connect a form (Jotform here) to a Google Sheet so responses land on a tab named `Form Responses`.
2. Add an `Invoice Template` tab laid out to match the `INVOICE` cell map near the top of `Automation.gs`.
3. In the Sheet, open **Extensions > Apps Script** and add the three files from `src/`.
4. In `Settings.gs`, set `driveFolderId`, the event name and dates, and leave `mode: 'TEST'` until you've checked a few invoices.
5. Reload the Sheet and use the **Event Orders > Setup** menu to prepare the template, mark existing orders as already invoiced, and turn on automatic checking.

## Built with

Google Apps Script (JavaScript), Google Sheets, Google Drive, Google Docs, Gmail and Jotform.
