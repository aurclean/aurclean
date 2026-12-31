# WhatsApp gateway

Each firm links its own WhatsApp number by scanning a QR code. One always-on
gateway process (`/whatsapp-gateway`) holds all firms' connections; the ERP
queues messages in the database and the gateway sends them.

> The gateway uses [Baileys](https://github.com/WhiskeySockets/Baileys), an
> **unofficial** WhatsApp Web client. WhatsApp's terms do not allow such clients
> and WhatsApp can restrict or ban a number that uses one. Do not link a number
> the business cannot afford to lose, and do not send bulk or unsolicited messages.

## Audit: repair or replace?

The integration was called "OpenWA", but no OpenWA software was in use:
`scripts/openwa-server.mjs` was a small home-made server already built on Baileys.
The engine was sound; what surrounded it was not.

| | Previous gateway | This gateway |
|---|---|---|
| Isolation | All firms in one event loop: one uncaught error stopped everyone | One worker thread per firm, restarted alone |
| Logins | Plain files in the working directory; lost with the disk | AES-256-GCM in Postgres, tied to the firm's session |
| Session id | From the firm code, which can change | `firm_<firm id>` |
| Reconnect | Every 4 s for ever, even after being taken over or refused; could open two sockets on one login | Back-off from 2 s to 5 min; stops when retrying cannot help; database lease |
| "Reconnect" button | Logged out and required a new QR scan | Keeps the login |
| Sending | One HTTP attempt; a timeout followed by a manual retry could send twice | Stored queue, retries with the same message id, duplicate prevention |
| Delivery status | Webhook, lost on failure, could go backwards | Written directly, only moves forward |
| Workflows | Order events never reached WhatsApp, although the screen said so | Connected (see below) |

The alternatives considered were repairing the old server, or running the real
OpenWA project, which drives a full Chromium per number (far more memory per firm,
and another moving part). **Decision: keep Baileys, replace the server around it,
and put the ERP behind a provider-independent interface.**

## How it works

```
ERP (Next.js) ── queue row ──▶ Postgres ◀── reads/writes ── Gateway ── one thread per firm ──▶ WhatsApp
      └──────────── status, QR, start/stop (HTTP + API key) ─────────▶┘
```

* **ERP**: `src/lib/whatsapp/gateway.ts` is the interface, `baileys-gateway.ts` the
  client, `src/lib/services/whatsapp.ts` the firm-scoped service everything else uses.
* **Gateway**: `supervisor.mjs` (start, restore, watch, restart), `session-worker.mjs`
  (one firm), `baileys-engine.mjs` (the only file that knows Baileys), `outbox.mjs`
  (queue), `auth-store.mjs` + `crypto.mjs` (logins), `server.mjs` (HTTP).
* **Another provider**: implement `WhatsAppGateway`, register it in `gateway.ts`, set
  `WHATSAPP_PROVIDER`, and have it send that provider's queued rows. A different
  library inside this gateway only needs the engine contract in `baileys-engine.mjs`.

**Automatic messages** go to the customer when an order is booked, a pickup is
scheduled or collected, an order is ready (QC passed), out for delivery or delivered,
a payment is received (counter or online), and for payment reminders. They are **on
by default once a firm links a number**; the switch and the wording are in WhatsApp
Settings. Invoice and challan PDFs are sent when staff press the button. Failed QC is
internal and is not messaged. Incoming messages are not stored.

**Queue**: an automatic message is sent once per order and event per day (per payment
for payments). Temporary failures are retried after 10 s, 30 s, 2, 10 and 30 minutes.
Messages not sent within 24 hours (login codes: when the code expires) fail visibly.
"Sent" means handed to WhatsApp; "Delivered" and "Read" appear when WhatsApp reports
them, which depends on the customer's phone and privacy settings. If the gateway dies in the
instant between sending and recording it, the message is repeated under the same
WhatsApp id; this makes a visible duplicate unlikely, not impossible.

**Who can do what**: a Firm Manager controls only their own firm's account. The
Platform Super Admin sees every firm's connection health, but no QR code, and cannot
link, unlink or send test messages. The QR code exists only in the gateway's memory.

## Deployment requirements

* **An always-on Node.js 20.9+ process or container**: a VPS, or a container service
  with a permanently running instance. **Not** Vercel, Lambda or other serverless
  functions, and not an instance that sleeps when idle. The ERP itself may stay
  where it is.
* **Exactly one gateway instance.** A second one is refused by the database lease
  (safe during a rolling deploy) but adds no capacity. After a hard crash, sessions
  resume once the old lease ends, at most about 45 seconds.
* **The same Postgres database** as the ERP, over a **direct** connection:
  5 connections plus up to 2 per linked firm.
* **Outbound HTTPS/WebSocket** to `web.whatsapp.com` and `*.whatsapp.net`. Inbound:
  only the ERP should reach the port. Put TLS in front if they are on different hosts.
* **Memory**: about 60 MB idle, and about 250 MB with three firms connected to
  WhatsApp and waiting for a scan. Linked numbers with traffic were not measured:
  plan 100 MB per firm and watch it. Each firm's thread is capped at 256 MB of heap.
* **No disk** is needed.

| Variable | ERP | Gateway |
|---|---|---|
| `DATABASE_URL` | ✔ | ✔ |
| `WHATSAPP_GATEWAY_API_KEY` (same value, 24+ characters) | ✔ | ✔ |
| `WHATSAPP_GATEWAY_URL` | ✔ | |
| `WHATSAPP_CREDENTIALS_KEY` (`openssl rand -base64 32`) | never | ✔ |
| `PORT` (default 8080), `WHATSAPP_SEND_INTERVAL_MS` (default 1500) | | optional |

Keep `WHATSAPP_CREDENTIALS_KEY` apart from database backups. A backup without it
exposes no login; without it a restored backup needs new QR scans.

```bash
docker build -t laundry-whatsapp whatsapp-gateway
```

```bash
docker run -d --restart unless-stopped --stop-timeout 30 -p 127.0.0.1:8080:8080 --env-file gateway.env laundry-whatsapp
```

Without Docker: `npm run whatsapp:install`, then `npm run whatsapp:server` under a
supervisor such as systemd. `GET /health` is the health check.

## Moving over from the previous gateway

Nothing in these steps deletes firm data, old session rows or old login files.

1. Back up: `pg_dump -Fc "$DATABASE_URL" > before-whatsapp.dump`, and copy `_whatsapp_auth/`.
2. `npx prisma migrate deploy`. It adds tables and one new, unlinked session per firm.
3. **Stop the previous gateway** and leave it stopped: two programs on one login
   disconnect each other.
4. With the gateway's variables set, preview and then import the existing logins:

   ```bash
   npm run import-legacy --prefix whatsapp-gateway -- --dir "$PWD/_whatsapp_auth"
   ```

   ```bash
   npm run import-legacy --prefix whatsapp-gateway -- --dir "$PWD/_whatsapp_auth" --apply
   ```

   Every imported key is read back, decrypted and compared before it counts.
5. Deploy the ERP and start the new gateway. Imported firms connect without a scan;
   others link from WhatsApp Settings.
6. Check every firm under **Platform → WhatsApp**, then send a test message from each.
7. Keep `_whatsapp_auth/` until every firm has worked for some days. It is an
   unencrypted login: remove it securely afterwards.

To go back **before** step 5, start the previous version again. Afterwards the old
files are out of date and going back may need a new QR scan.

## Checking with real phones

This needs phones and has not been done yet (see test results).

1. Link three firms to three numbers; check the number shown for each.
2. Send a test message and an invoice PDF from each; check the sender on the
   receiving phone, and that the history moves to Delivered.
3. Disconnect one firm. The other two stay connected and can send.
4. Restart the gateway. The two reconnect without a QR code; the third stays disconnected.
5. On one phone, remove the device under Linked devices. That firm shows Disconnected
   with the reason, and the others do not change.

## Test results

`npm run test:whatsapp` runs real gateway processes against a real database, with
real worker threads, encryption, kills and restarts, and a browser for the settings
page. **Only WhatsApp itself is simulated**, at the network socket.

Last run (30 December 2026, Node 22, PostgreSQL 16): **14 of 14 passed**, in about 65 s.

| Checked | Result |
|---|---|
| Three firms link at the same time | Three different QR codes, logins and numbers |
| One firm's connection drops, its thread crashes, or freezes | It returns without a QR code; the other two never reconnect and keep sending |
| Gateway stopped, and killed with SIGKILL | All three return without a QR code; the ERP shows "gateway unavailable" meanwhile |
| One firm disconnected, then gateway restarted | The other two return; the disconnected one stays disconnected and nothing is sent from another number |
| Second gateway started | Refused; running connections untouched |
| Queue | Survives an outage, no doubles, retry with the same id, expiry, delivery status only forward and only from the firm's own session |
| Workflow events | One message each, from the order's own firm; none when switched off or not linked |
| Stored logins | Unreadable in the database; one firm's login does not open as another's |
| Access | Platform admin gets no QR code and cannot operate an account; a firm id sent by the browser is ignored |
| Import of an existing login | Preview, verified import, connects without a QR code, originals byte-identical |

**Against the real WhatsApp service** (31 December 2026, not part of the automated
suite): three firms started together each received their own genuine linking code
from WhatsApp within 2 seconds, and logging one out left the other two waiting for
their scan.

**Not verified:** linking a real phone, and delivery to a real phone.
