# Item master import: Marnemi Katte and Falneer

Loads the laundry price list into one shared catalogue, with a menu and stock for each of the two branches. The import only adds records; it never updates or deletes one.

> Do **not** run `npm run db:seed` on a live database. That is the development seed, and it clears customers, orders, invoices, payments and staff.

## Run it

`DATABASE_URL` in `.env` chooses the database. Back it up first.

```bash
npm run db:deploy                      # apply the new migration (before deploying the new code)
npm run db:seed-items                  # dry run: full report, nothing saved
npm run db:seed-items -- --apply       # write
```

Options: `--firm=CODE` (default `FALNIR`) and `--no-opening-stock`.

The import runs in one transaction, so a failure saves nothing. A branch whose name already matches "Marnemi" or "Falneer/Falnir" is reused; otherwise `MNK` or `FLN` is created.

Read the dry-run report before applying. It lists every rate that already exists at a different price; those keep their current price.

## What is in the data

Source: `public/Item Details .xls` (919 rows), converted to `prisma/data/laundry-items.json`. Edit the JSON to correct a name, price or grouping before importing.

| Rows | Result |
|---|---|
| 862 | imported as service × garment rates |
| 9 | same service, garment and price as another row; merged (listed under `merged`) |
| 48 | zero sale price; left out (listed under `skippedZeroPrice`) |

Each name was split into a service and a garment by pattern. 159 names with no service wording are under **Standard Service**, whose only processing stage is packing. Review these, and names with typos carried over from the sheet.

## Verification (local test database)

Run against an empty PostgreSQL-compatible database (PGlite) with all migrations and the development seed applied.

| Branch | Items on menu | Switched off | Branch price overrides | Stock rows |
|---|---|---|---|---|
| Marnemi Katte | 862 | 0 | 0 | 18 |
| Falneer | 862 | 0 | 0 | 18 |

- A second `--apply` created nothing.
- The schema matched the migrations.
- In the browser: a Marnemi Katte price of ₹250 applied there while Falneer stayed at ₹199, and switching a garment off at Falneer removed it from that branch's order form.
- It has **not** been run against the live database.

## Manage a branch

Settings → Services & garments → open a service. Each rate has a tick box (offered at that branch) and a price (blank follows the firm-wide rate). Corporate rate cards still take priority over branch prices.

## Limits

- **Existing branches** other than these two also offer the new items, at the firm-wide rate.
- **Services with a base price** still list every garment at order entry, charging the base price where there is no rate.
- **GST** is the single firm-wide `gst_rate` setting (18% if unset). SAC codes are noted in service descriptions; confirm them and the rate with your accountant.
- **Online prices** and item codes are stored on each rate. No order channel charges the online price.
- **Purchase prices** (5 rows) are kept in the JSON only. Services have no purchase cost in this app.
- **Stock quantities in the sheet** are mostly negative and were not imported.
- **Opening stock** for the 18 consumables is an estimate. Correct it after a physical count.
- **Minimum stock level** is shared by all branches, and there is no separate reorder level.
- **Restaurant features** (KOT, veg/non-veg, kitchen departments, barcodes) do not apply to this app and were not added.
