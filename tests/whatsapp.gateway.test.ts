/**
 * Multi-firm WhatsApp gateway suite.
 *
 *   (server running on BASE_URL)  DATABASE_URL=... AUTH_SECRET=... npm run test:whatsapp
 *
 * Real: the gateway (separate processes that are really killed and restarted),
 * its worker threads, encrypted login storage, leases, queue, the database,
 * the ERP services and the settings page in a browser.
 * Simulated: WhatsApp itself. tests/support/fake-wa-socket.mjs replaces the
 * network socket only, so this proves everything up to WhatsApp's door. That a
 * real phone can be linked must be checked with a real phone.
 */
import assert from "node:assert/strict";
import { execFile, spawn, type ChildProcess } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import { createRequire } from "node:module";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { createInterface } from "node:readline";
import test, { after, before } from "node:test";
import { promisify } from "node:util";

/* eslint-disable @typescript-eslint/no-explicit-any */
const BASE = process.env.BASE_URL ?? "http://localhost:3000";
const URL_BASE = process.env.WHATSAPP_GATEWAY_URL ?? process.env.OPENWA_BASE_URL ?? "http://localhost:8080";
const API_KEY = process.env.WHATSAPP_GATEWAY_API_KEY ?? process.env.OPENWA_API_KEY ?? "";
const PORT = Number(new URL(URL_BASE).port);
const LOGIN_KEY = crypto.randomBytes(32).toString("base64");
const RUN = Date.now().toString(36);
const ROOT = path.resolve(import.meta.dirname, "..");
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

type Found<T> = Exclude<T, false | null | undefined | "">;
async function until<T>(what: string, check: () => T | Promise<T>, ms = 15_000): Promise<Found<T>> {
  for (const end = Date.now() + ms; ; ) {
    const value = await check();
    if (value) return value as Found<T>;
    if (Date.now() > end) throw new Error(`Timed out waiting for: ${what}`);
    await sleep(60);
  }
}

// ---------------------------------------------------------------- pretend WhatsApp
interface Line { session: string; key: string; phone: string | null; tell: (message: object) => void; live: boolean }
const lines: Line[] = [];
const accounts = new Map<string, string>(); // login key -> phone
const sent: { from: string; id: string; jid: string; text: string; file: any }[] = [];
const notOnWhatsApp = new Set<string>();
const failNext: string[] = [];
let qrCount = 0;
let offline = false;

const whatsapp = net.createServer((socket) => {
  const line: Line = { session: "", key: "", phone: null, live: true, tell: (message) => void (socket.destroyed || socket.write(`${JSON.stringify(message)}\n`)) };
  socket.on("error", () => {});
  socket.on("close", () => { line.live = false; });
  createInterface({ input: socket }).on("line", (raw) => {
    const message = JSON.parse(raw);
    const answer = (body: object) => line.tell({ type: "answer", ref: message.ref, ...body });
    if (message.type === "hello") {
      Object.assign(line, { session: message.session, key: message.key });
      lines.push(line);
      if (offline && !message.me) return line.tell({ type: "close", code: 408 });
      if (!message.me) return line.tell({ type: "qr", qr: `qr-${++qrCount}-${crypto.randomUUID()}` });
      const phone = accounts.get(message.key);
      if (!phone) return line.tell({ type: "close", code: 401 });
      // As the real service does: the same login twice knocks the older one off.
      for (const other of lines) if (other !== line && other.live && other.key === line.key) other.tell({ type: "close", code: 440 });
      line.phone = phone;
      line.tell({ type: "open" });
    }
    if (message.type === "lookup") answer({ result: [{ exists: !notOnWhatsApp.has(message.phone), jid: `${message.phone}@s.whatsapp.net` }] });
    if (message.type === "logout") { accounts.delete(line.key); answer({ result: true }); }
    if (message.type === "send") {
      const error = failNext.shift();
      if (error) return answer({ error });
      sent.push({ from: line.phone!, id: message.id, jid: message.jid, text: message.text, file: message.file });
      answer({ result: true });
    }
  });
});
const lineOf = (session: string) => lines.filter((line) => line.session === session && line.live).at(-1);
const scan = async (firm: Firm) => {
  const line = await until(`QR for ${firm.name}`, () => lineOf(firm.session));
  accounts.set(line.key, firm.phone);
  line.tell({ type: "paired", phone: firm.phone });
};

// ---------------------------------------------------------------- gateway process
let simPort = 0;
const processes: ChildProcess[] = [];
const gatewayLog: string[] = [];
async function startGateway(port = PORT) {
  const child = spawn(process.execPath, [path.join(ROOT, "tests/support/run-gateway.mjs")], {
    env: { ...process.env, PORT: String(port), SIM_PORT: String(simPort), WHATSAPP_GATEWAY_API_KEY: API_KEY, WHATSAPP_CREDENTIALS_KEY: LOGIN_KEY },
    stdio: ["ignore", "pipe", "pipe"],
  });
  processes.push(child);
  let listening = false; // its own word for it: another program could be answering on this port
  for (const stream of [child.stdout, child.stderr]) stream.on("data", (chunk) => { gatewayLog.push(String(chunk)); listening ||= String(chunk).includes("listening"); });
  await until("gateway to listen", () => {
    assert.equal(child.exitCode, null, `gateway exited: ${gatewayLog.join("")}`);
    return listening;
  });
  return child;
}
const stopGateway = async (child: ChildProcess, signal: NodeJS.Signals) => {
  const gone = new Promise((resolve) => child.once("exit", resolve));
  child.kill(signal);
  await gone;
};
const api = async (route: string, method = "GET", key = API_KEY, port = PORT) => {
  const response = await fetch(`http://localhost:${port}${route}`, { method, headers: { "X-API-Key": key } });
  return { status: response.status, body: (await response.json()) as any };
};

// ---------------------------------------------------------------- fixtures
interface Firm { id: string; name: string; session: string; phone: string; orderId: string; orderNumber: string; customerId: string }
let prisma: typeof import("@/lib/prisma").prisma;
let wa: typeof import("@/lib/services/whatsapp");
let notify: typeof import("@/lib/services/notifications").notify;
let issueAccessCode: typeof import("@/lib/access-code").issueAccessCode;
let A: Firm, B: Firm, C: Firm, D: Firm;
const userIds: string[] = [];
let gateway: ChildProcess;

async function makeFirm(tag: string, phone: string): Promise<Firm> {
  const firm = await prisma.firm.create({ data: { code: `W${tag}${RUN}`.toUpperCase(), name: `WA Test ${tag}` } });
  const branch = await prisma.branch.create({ data: { firmId: firm.id, code: `WB${tag}${RUN}`, name: "Main", addressLine: "Road", city: "Mangaluru", pincode: "575001", phone: "9000000000" } });
  const customer = await prisma.customer.create({ data: { firmId: firm.id, code: `WC${tag}${RUN}`, branchId: branch.id, name: `Customer ${tag}`, phone: "9812345670" } });
  const order = await prisma.order.create({
    data: { firmId: firm.id, orderNumber: `WO-${tag}-${RUN}`, branchId: branch.id, customerId: customer.id, customerName: customer.name, customerPhone: customer.phone, expectedDeliveryAt: new Date("2027-01-05T10:00:00Z"), subtotal: 300, totalAmount: 300, outstandingAmount: 200, paidAmount: 100 },
  });
  const { sessionName } = await wa.getOrCreateFirmSession(firm.id);
  return { id: firm.id, name: firm.name, session: sessionName, phone, orderId: order.id, orderNumber: order.orderNumber, customerId: customer.id };
}
const ready = (firm: Firm) => until(`${firm.name} connected`, async () => { const s = await wa.getWhatsAppStatus(firm.id); return s.connected && s; }, 20_000);
const settled = (id: string, status: string) => until(`message ${status}`, async () => { const row = await prisma.whatsAppLog.findUniqueOrThrow({ where: { id } }); return row.status === status && row; }, 20_000);
const text = (firm: Firm, messageText: string, phone = "9812345670") => ({ firmId: firm.id, phone, messageType: "CUSTOM" as const, messageText });

before(async () => {
  await new Promise<void>((resolve) => whatsapp.listen(0, "127.0.0.1", resolve));
  simPort = (whatsapp.address() as net.AddressInfo).port;
  ({ prisma } = await import("@/lib/prisma"));
  wa = await import("@/lib/services/whatsapp");
  ({ notify } = await import("@/lib/services/notifications"));
  ({ issueAccessCode } = await import("@/lib/access-code"));
  [A, B, C, D] = await Promise.all([makeFirm("A", "919000000001"), makeFirm("B", "919000000002"), makeFirm("C", "919000000003"), makeFirm("D", "919000000004")]);
  gateway = await startGateway();
});

after(async () => {
  for (const child of processes) if (child.exitCode === null && child.signalCode === null) await stopGateway(child, "SIGTERM");
  whatsapp.close();
  const firmId = { in: [A, B, C, D].filter(Boolean).map((firm) => firm.id) };
  await prisma.loginEvent.deleteMany({ where: { OR: [{ firmId }, { userId: { in: userIds } }] } });
  await prisma.whatsAppLog.deleteMany({ where: { firmId } });
  await prisma.whatsAppTemplate.deleteMany({ where: { firmId } });
  await prisma.whatsAppSession.deleteMany({ where: { firmId } }); // logins and events go with it
  await prisma.notification.deleteMany({ where: { orderId: { in: [A, B, C, D].map((firm) => firm.orderId) } } });
  await prisma.auditLog.deleteMany({ where: { OR: [{ firmId }, { userId: { in: userIds } }] } });
  await prisma.setting.deleteMany({ where: { firmId } });
  await prisma.order.deleteMany({ where: { firmId } });
  await prisma.customer.deleteMany({ where: { firmId } });
  await prisma.user.deleteMany({ where: { id: { in: userIds } } });
  await prisma.branch.deleteMany({ where: { firmId } });
  await prisma.firm.deleteMany({ where: { id: firmId } });
  await prisma.$disconnect();
});

test("1. three firms link at the same time, each with its own QR code, login and number", async () => {
  for (const firm of [A, B, C]) assert.equal(firm.session, `firm_${firm.id}`, "session id comes from the immutable firm id");
  await Promise.all([A, B, C].map((firm) => wa.connectWhatsAppSession(firm.id)));
  const codes = await Promise.all([A, B, C].map((firm) => until("QR", async () => (await wa.getWhatsAppStatus(firm.id)).qrCode)));
  assert.equal(new Set(codes).size, 3, "three different QR codes");
  for (const code of codes) assert.match(code, /^data:image\/png;base64,/);
  assert.ok(!(await wa.getWhatsAppStatus(A.id)).connected, "a QR code is not a connection");

  await Promise.all([A, B, C].map(scan));
  const states = await Promise.all([A, B, C].map(ready));
  assert.deepEqual(states.map((s) => s.phoneNumber), ["+919000000001", "+919000000002", "+919000000003"]);
  assert.ok(states.every((s) => s.qrCode === null));
  assert.equal((await wa.getWhatsAppStatus(D.id)).connected, false, "a firm that linked nothing shows nothing");
});

test("2. stored logins are encrypted and cannot be opened as another firm's", async () => {
  const rows = await prisma.whatsAppCredential.findMany({ where: { sessionName: { in: [A.session, B.session, C.session] } } });
  assert.equal(new Set(rows.map((row) => row.sessionName)).size, 3);
  for (const row of rows) assert.doesNotMatch(Buffer.from(row.data).toString("latin1"), /noiseKey|ratchet|registrationId|919000/);
  const { open } = (await import("../whatsapp-gateway/src/crypto.mjs" as string)) as any;
  const key = Buffer.from(LOGIN_KEY, "base64");
  const own = Buffer.from(rows.find((row) => row.sessionName === A.session && row.name === "creds")!.data);
  assert.match(open(key, A.session, "creds", own), /919000000001/);
  assert.throws(() => open(key, B.session, "creds", own), "A's login does not open under B's session");
  assert.throws(() => open(crypto.randomBytes(32), A.session, "creds", own));
});

test("3. messages and PDFs leave from the sending firm's own number", async () => {
  const pdf = Buffer.from("%PDF-1.4 test").toString("base64");
  const results = await Promise.all([A, B, C].map((firm) => wa.sendWhatsAppMessage({ ...text(firm, `hello from ${firm.name}`), messageType: "INVOICE", documentName: `${firm.name}.pdf`, documentBase64: pdf })));
  assert.ok(results.every((r) => r.status === "SENT"));
  for (const firm of [A, B, C]) {
    const mine = sent.filter((message) => message.text === `hello from ${firm.name}`);
    assert.equal(mine.length, 1);
    assert.equal(mine[0].from, firm.phone);
    assert.equal(mine[0].jid, "919812345670@s.whatsapp.net");
    assert.deepEqual(mine[0].file, { name: `${firm.name}.pdf`, bytes: 13, head: "%PDF-" });
    assert.ok((await wa.getWhatsAppHistory(firm.id)).every((row: any) => row.firmId === firm.id));
  }
  assert.equal(await prisma.whatsAppPayload.count({ where: { log: { firmId: { in: [A.id, B.id, C.id] } } } }), 0, "PDF copies are removed once sent");
  await assert.rejects(wa.sendWhatsAppMessage({ ...text(A, "x"), orderId: B.orderId }), /Order not found/);
});

test("4. a drop, a crash and a freeze in one firm leave the other two untouched", async () => {
  const others = [lineOf(B.session)!, lineOf(C.session)!];
  for (const fault of [{ type: "close", code: 428 }, { type: "crash" }, { type: "hang" }]) {
    const broken = lineOf(A.session)!;
    const qrs = qrCount;
    broken.tell(fault);
    await until("A to go down", async () => !(await wa.getWhatsAppStatus(A.id)).connected);
    const [b, c] = await Promise.all([B, C].map((firm) => wa.sendWhatsAppMessage(text(firm, `during ${JSON.stringify(fault)}`))));
    assert.deepEqual([b.status, c.status], ["SENT", "SENT"], "others keep sending");
    await ready(A);
    assert.notEqual(lineOf(A.session), broken);
    assert.equal(qrCount, qrs, "A came back without a new QR code");
  }
  assert.deepEqual([lineOf(B.session), lineOf(C.session)], others, "B and C never reconnected");
});

test("5. a restarted gateway, gracefully or killed, restores every firm without a QR scan", async () => {
  const qrs = qrCount;
  for (const signal of ["SIGTERM", "SIGKILL"] as const) {
    await stopGateway(gateway, signal);
    const down = await wa.getWhatsAppStatus(A.id);
    assert.deepEqual([down.connected, down.status], [false, "gateway_unavailable"], "no stale 'connected' while the gateway is down");
    gateway = await startGateway();
    const states = await Promise.all([A, B, C].map(ready));
    assert.deepEqual(states.map((s) => s.phoneNumber), [A, B, C].map((firm) => `+${firm.phone}`));
  }
  assert.equal(qrCount, qrs);
});

test("6. a second gateway cannot take over sessions that are running", async () => {
  const before = [A, B, C].map((firm) => lineOf(firm.session));
  const second = await startGateway(PORT + 1);
  const refused = await api(`/v1/sessions/${A.session}/restart`, "POST", API_KEY, PORT + 1);
  assert.equal(refused.status, 409);
  await sleep(2500);
  await stopGateway(second, "SIGTERM");
  assert.deepEqual([A, B, C].map((firm) => lineOf(firm.session)), before);
});

test("7. queue: survives an outage, never doubles, retries, expires, and tracks delivery", async () => {
  // Written while the gateway is down, delivered once when it returns.
  await stopGateway(gateway, "SIGTERM");
  const waiting = await wa.queueWhatsAppMessage(text(B, "queued during outage"));
  const late = await wa.queueWhatsAppMessage(text(B, "too late"), { ttlMs: 1 });
  gateway = await startGateway();
  await settled(waiting.id, "SENT");
  assert.equal(sent.filter((m) => m.text === "queued during outage").length, 1);
  assert.match((await settled(late.id, "FAILED")).errorMessage!, /not connected in time/i);
  assert.ok(!sent.some((m) => m.text === "too late"));

  // Double click, and the same event raised twice.
  await ready(B);
  const twice = await Promise.all([1, 2].map(() => wa.sendWhatsAppMessage(text(B, "double click"))));
  assert.equal(twice[0].messageId, twice[1].messageId);
  assert.equal(sent.filter((m) => m.text === "double click").length, 1);
  const keyed = await Promise.all([1, 2].map(() => wa.queueWhatsAppMessage(text(B, "event"), { dedupeKey: "same" })));
  assert.equal(keyed[0].id, keyed[1].id);
  assert.notEqual((await wa.queueWhatsAppMessage(text(C, "event"), { dedupeKey: "same" })).id, keyed[0].id, "keys are per firm");
  await settled(keyed[0].id, "SENT");

  // A passing failure is retried with the same WhatsApp message id; a hopeless one is not.
  failNext.push("Timed Out");
  const retried = await wa.sendWhatsAppMessage(text(B, "second try"));
  const row = await settled(retried.messageId, "SENT");
  assert.equal(row.attempts, 2);
  assert.equal(sent.find((m) => m.text === "second try")!.id, row.externalId);
  notOnWhatsApp.add("919812300000");
  await assert.rejects(wa.sendWhatsAppMessage(text(B, "nobody", "9812300000")), /not on WhatsApp.*FALLBACK_URL/);

  // Receipts move forward only, and only from the firm's own session.
  lineOf(C.session)!.tell({ type: "receipt", id: row.externalId, status: 4 });
  await sleep(400);
  assert.equal((await prisma.whatsAppLog.findUniqueOrThrow({ where: { id: row.id } })).status, "SENT", "C cannot mark B's message");
  lineOf(B.session)!.tell({ type: "receipt", id: row.externalId, status: 3 });
  await settled(row.id, "DELIVERED");
  lineOf(B.session)!.tell({ type: "receipt", id: row.externalId, status: 4 });
  await settled(row.id, "READ");
  lineOf(B.session)!.tell({ type: "receipt", id: row.externalId, status: 3 });
  await sleep(400);
  assert.equal((await settled(row.id, "READ")).status, "READ");
});

test("8. order, pickup, QC, delivery and payment events message the customer from the order's own firm", async () => {
  const events = [["ORDER_RECEIVED", "ORDER_CREATED"], ["PICKUP_SCHEDULED", "PICKUP_SCHEDULED"], ["PICKUP_COMPLETED", "PICKUP_COMPLETED"], ["ORDER_READY", "ORDER_READY"], ["OUT_FOR_DELIVERY", "OUT_FOR_DELIVERY"], ["DELIVERED", "ORDER_DELIVERED"], ["PAYMENT_RECEIVED", "PAYMENT_RECEIVED"], ["PAYMENT_REMINDER", "PAYMENT_PENDING"]] as const;
  const raise = (firm: Firm, event: (typeof events)[number][0]) =>
    notify({ event, orderId: firm.orderId, recipientName: "Customer", recipientPhone: "9812345670", variables: {}, whatsapp: { reference: event === "PAYMENT_RECEIVED" ? "pay-1" : undefined, amount: 100, scheduledAt: new Date("2027-01-02T05:00:00Z") } });
  for (const [event] of events) { await raise(A, event); await raise(A, event); }
  await raise(D, "ORDER_READY");
  const rows = await until("all events sent", async () => {
    const found = await prisma.whatsAppLog.findMany({ where: { orderId: A.orderId, status: "SENT" } });
    return found.length === events.length && found;
  });
  assert.deepEqual(rows.map((row) => row.messageType).sort(), events.map(([, type]) => type).sort(), "one message per event, repeats ignored");
  for (const row of rows) {
    assert.match(row.messageText, new RegExp(A.orderNumber));
    assert.doesNotMatch(row.messageText, /\{\{/);
    assert.equal(sent.find((m) => m.id === row.externalId)!.from, A.phone);
  }
  assert.match(rows.find((row) => row.messageType === "PICKUP_SCHEDULED")!.messageText, /10:30/, "shop time, not UTC");
  assert.equal(await prisma.whatsAppLog.count({ where: { firmId: D.id } }), 0, "a firm without WhatsApp sends nothing");
  await prisma.setting.create({ data: { firmId: B.id, key: "whatsapp_auto_messages", value: "false", category: "whatsapp" } });
  await raise(B, "ORDER_READY");
  assert.equal(await prisma.whatsAppLog.count({ where: { firmId: B.id, orderId: B.orderId } }), 0, "switched off means off");
});

test("9. disconnecting one firm unlinks only that firm, also after a restart", async () => {
  const others = [lineOf(B.session), lineOf(C.session)];
  const state = await wa.disconnectWhatsAppSession(A.id);
  assert.deepEqual([state.connected, state.linked, state.phoneNumber], [false, false, null]);
  assert.ok(![...accounts.values()].includes(A.phone), "WhatsApp was told to unlink the device");
  assert.equal(await prisma.whatsAppCredential.count({ where: { sessionName: A.session } }), 0);
  assert.deepEqual([lineOf(B.session), lineOf(C.session)], others);
  const count = sent.length;
  await assert.rejects(wa.sendWhatsAppMessage(text(A, "must not leave")), /not connected for this firm.*FALLBACK_URL/);
  assert.equal(sent.length, count, "no other firm's number was used");

  await stopGateway(gateway, "SIGTERM");
  gateway = await startGateway();
  await Promise.all([B, C].map(ready));
  assert.equal((await wa.getWhatsAppStatus(A.id)).connected, false);
  assert.equal(lineOf(A.session), undefined);
});

test("10. unlinked from the phone, or taken over elsewhere: stops and says so, without looping", async () => {
  const c = lineOf(C.session);
  lineOf(B.session)!.tell({ type: "close", code: 440 });
  const replaced = await until("B stopped", async () => { const s = await wa.getWhatsAppStatus(B.id); return s.status === "action_required" && s; });
  assert.match(replaced.error!, /Another program/);
  const attempts = lines.length;
  await sleep(1500);
  assert.equal(lines.length, attempts, "no reconnect loop");
  await wa.reconnectWhatsAppSession(B.id);
  await ready(B); // the login was kept
  accounts.delete(lineOf(B.session)!.key);
  lineOf(B.session)!.tell({ type: "close", code: 401 });
  const out = await until("B unlinked", async () => { const s = await wa.getWhatsAppStatus(B.id); return s.status === "disconnected" && s; });
  assert.equal(out.linked, false);
  assert.match(out.error!, /unlinked from the phone/);
  assert.equal(lineOf(C.session), c);
});

test("10b. an unscanned QR code expires; an unreachable WhatsApp is not reported as one", async () => {
  await wa.connectWhatsAppSession(A.id);
  await until("QR", async () => (await wa.getWhatsAppStatus(A.id)).qrCode);
  lineOf(A.session)!.tell({ type: "close", code: 408 });
  const expired = await until("expiry", async () => { const s = await wa.getWhatsAppStatus(A.id); return s.status === "disconnected" && s; });
  assert.match(expired.error!, /not scanned in time/);
  offline = true;
  await wa.connectWhatsAppSession(A.id);
  const unreachable = await until("retry", async () => { const s = await wa.getWhatsAppStatus(A.id); return s.status === "reconnecting" && s; });
  assert.doesNotMatch(unreachable.error!, /scanned/);
  offline = false;
  await until("QR once reachable", async () => (await wa.getWhatsAppStatus(A.id)).qrCode);
  await wa.disconnectWhatsAppSession(A.id);
});

test("11. gateway API: key required, unknown sessions refused, no QR code in the overview", async () => {
  await wa.connectWhatsAppSession(B.id);
  await until("QR", async () => (await wa.getWhatsAppStatus(B.id)).qrCode);
  assert.equal((await api("/v1/sessions", "GET", "wrong")).status, 401);
  assert.equal((await api("/v1/sessions/firm_nobody/start", "POST")).status, 404);
  const { body } = await api("/v1/sessions");
  assert.equal(body.sessions.find((s: any) => s.sessionId === B.session).status, "qr_ready");
  assert.doesNotMatch(JSON.stringify(body), /data:image|qrCode|creds/);
  assert.doesNotMatch(JSON.stringify(await wa.getAllFirmsWhatsAppStatus()), /data:image/);
  assert.doesNotMatch(gatewayLog.join(""), new RegExp(`${LOGIN_KEY.slice(0, 12)}|data:image`), "nothing secret in the log");
});

test("12. a Firm Manager links from the settings page; the platform admin sees health but never the QR", async () => {
  const [manager, admin, field] = await Promise.all((["FIRM_MANAGER", "PLATFORM_SUPER_ADMIN", "FIELD_MANAGER"] as const).map(async (role, i) => {
    const user = await prisma.user.create({ data: { name: `WA ${role}`, email: `wa-${i}-${RUN}@e2e.test`, role, employeeCode: `WA${i}${RUN}`, firmId: role === "PLATFORM_SUPER_ADMIN" ? null : B.id } });
    userIds.push(user.id);
    return issueAccessCode(user.id);
  }));
  const playwright = createRequire(import.meta.url)("playwright") as any;
  const browser = await playwright.chromium.launch();
  try {
    const signIn = async (code: string) => {
      const page = await (await browser.newContext({ ...playwright.devices["iPhone 13"], baseURL: BASE })).newPage();
      await page.goto("/login");
      await page.getByLabel("Access code").fill(code);
      await page.getByRole("button", { name: "Continue" }).click();
      await page.waitForURL((u: URL) => !u.pathname.startsWith("/login"), { timeout: 30_000 });
      return page;
    };
    const [m, p, f] = await Promise.all([signIn(manager), signIn(admin), signIn(field)]);
    assert.match((await (await m.request.get("/api/whatsapp/status")).json()).qrCode, /^data:image/);
    assert.notEqual((await f.request.get("/api/whatsapp/status", { maxRedirects: 0 })).status(), 200, "field staff have no access");

    await p.goto("/platform/whatsapp");
    await p.getByText(B.name).first().waitFor();
    assert.doesNotMatch(await p.content(), /data:image\/png;base64/);
    // Even inside the firm, the platform admin gets no QR code and cannot operate the account.
    await p.goto(`/firms/${B.id}/whatsapp`);
    assert.doesNotMatch(await p.content(), /data:image\/png;base64/);
    const denied = await p.request.post("/api/whatsapp/session", { data: { action: "disconnect", firmId: B.id }, maxRedirects: 0 });
    assert.notEqual(denied.status(), 200);

    await m.goto("/settings/whatsapp");
    await m.locator('img[src^="data:image/png"]').first().waitFor();
    if (process.env.SHOTS) await m.screenshot({ path: `${process.env.SHOTS}/wa-qr.png`, fullPage: true });
    await scan(B);
    await m.getByText("+919000000002").first().waitFor({ timeout: 20_000 });
    await m.reload();
    // The tab bar makes this page slightly wider than a phone, which offsets Playwright's own
    // click position; so check that nothing covers the control, then activate it.
    await m.getByText("Diagnostics", { exact: true }).evaluate((element: HTMLElement) => {
      element.scrollIntoView({ block: "center" });
      const box = element.getBoundingClientRect();
      if (!element.contains(document.elementFromPoint(box.x + 20, box.y + box.height / 2))) throw new Error("Diagnostics is covered");
      element.click();
    });
    await m.getByText(/login stored \(encrypted\)/).waitFor();
    if (process.env.SHOTS) await m.screenshot({ path: `${process.env.SHOTS}/wa-connected.png`, fullPage: true });
    // A firm id sent by the browser is ignored: the manager stays on their own firm.
    await m.request.post("/api/whatsapp/session", { data: { action: "disconnect", firmId: C.id, sessionId: C.session } });
    assert.equal((await wa.getWhatsAppStatus(C.id)).connected, true, "C is not reachable from B");
  } finally {
    await browser.close();
  }
});

test("13. an existing login moves into the new gateway without a new QR scan, originals untouched", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "wa-legacy-"));
  const old = `whatsapp_wd${RUN}`;
  const baileys = (await import("../whatsapp-gateway/node_modules/@whiskeysockets/baileys/lib/index.js" as string)) as any;
  // Written by Baileys' own file store, exactly as the previous gateway did.
  const { state, saveCreds } = await baileys.useMultiFileAuthState(path.join(dir, old));
  state.creds.me = { id: `${D.phone}:7@s.whatsapp.net` };
  await saveCreds();
  await state.keys.set({ session: { "peer:1.0": Buffer.from("ratchet of old") } });
  accounts.set(Buffer.from(state.creds.noiseKey.public).toString("base64"), D.phone);
  await prisma.whatsAppSession.create({ data: { firmId: D.id, provider: "openwa", sessionName: old, displayName: D.name } });
  const digest = () => fs.readdirSync(path.join(dir, old)).sort().map((f) => [f, crypto.createHash("sha256").update(fs.readFileSync(path.join(dir, old, f))).digest("hex")]);
  const original = digest();

  const run = (...args: string[]) =>
    promisify(execFile)(process.execPath, [path.join(ROOT, "whatsapp-gateway/src/import-legacy.mjs"), "--dir", dir, ...args], { env: { ...process.env, WHATSAPP_CREDENTIALS_KEY: LOGIN_KEY } });
  assert.match((await run()).stdout, /WA Test D: would import 2 keys/);
  assert.equal(await prisma.whatsAppCredential.count({ where: { sessionName: D.session } }), 0, "a preview changes nothing");
  const qrs = qrCount;
  assert.match((await run("--apply")).stdout, /WA Test D: imported and verified 2 keys/);
  assert.equal((await ready(D)).phoneNumber, `+${D.phone}`);
  assert.equal(qrCount, qrs);
  assert.match((await run("--apply")).stdout, /WA Test D: already has a login/);
  assert.deepEqual(digest(), original);
  assert.ok(await prisma.whatsAppSession.findUnique({ where: { sessionName: old } }), "the old session row is still there");
  fs.rmSync(dir, { recursive: true });
});
