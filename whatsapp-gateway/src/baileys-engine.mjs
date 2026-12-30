/**
 * The only file that knows WhatsApp is reached through Baileys.
 *
 * An engine is `createEngine({ pool, config, sessionName, emit })` returning
 * `{ connect, close, logout, reset, send }`, and it reports through `emit`:
 *   { type: "connecting" } | { type: "qr", qr } | { type: "open", phone }
 *   { type: "close", reason, detail }  reason: see REASONS
 *   { type: "receipt", messageId, status: DELIVERED | READ | FAILED, detail }
 * Another WhatsApp library or self-hosted gateway needs only this contract:
 * supervision, queue, retries and the ERP stay as they are.
 */
import { DisconnectReason, fetchLatestWaWebVersion, isJidBroadcast, isJidGroup, isJidNewsletter, makeCacheableSignalKeyStore } from "@whiskeysockets/baileys";

import { createAuthStore } from "./auth-store.mjs";

/**
 * lost        temporary: reconnect with back-off, login kept
 * restart     WhatsApp asked for a new connection (normal right after pairing)
 * qr_expired  nobody scanned the code
 * logged_out  unlinked from the phone: the login is dead, pair again
 * replaced    another program is using this login: retrying would only fight it
 * blocked     WhatsApp refused the account
 */
export function closeReason(code, qrShown) {
  if (code === DisconnectReason.loggedOut) return "logged_out";
  if (code === DisconnectReason.connectionReplaced) return "replaced";
  if (code === DisconnectReason.forbidden || code === DisconnectReason.multideviceMismatch) return "blocked";
  if (code === DisconnectReason.restartRequired) return "restart";
  if (qrShown && code === DisconnectReason.timedOut) return "qr_expired";
  return "lost";
}

const phoneFrom = (jid) => {
  const digits = String(jid ?? "").replace(/[:@].*$/, "").replace(/\D/g, "");
  return digits ? `+${digits}` : null;
};

/** Failure that retrying cannot fix. */
export class PermanentSendError extends Error {}

const quiet = { level: "silent", child: () => quiet, trace() {}, debug() {}, info() {}, warn() {}, error() {}, fatal() {} };

export async function createEngine({ pool, config, sessionName, emit }) {
  const { default: makeWASocket } = await import(config.socketModule);
  let store = await createAuthStore({ pool, key: config.credentialsKey, sessionName });
  let sock = null;
  let version;
  const recent = new Map(); // sent content, for WhatsApp's own "please resend" requests
  const known = new Map(); // phone -> jid, so each number is looked up once

  const disconnect = () => {
    const old = sock;
    sock = null; // events from a socket that is no longer current are ignored
    try {
      old?.end(undefined);
    } catch {
      /* already closed */
    }
  };

  const connect = async () => {
    disconnect();
    emit({ type: "connecting" });
    const { state, saveCreds } = store;
    const current = makeWASocket({
      ...(version ? { version } : {}),
      auth: { creds: state.creds, keys: makeCacheableSignalKeyStore(state.keys, quiet) },
      logger: quiet,
      browser: ["Laundry OS", "Chrome", "1.0.0"],
      // The phone keeps getting its own notifications, and private chats are
      // neither downloaded nor stored: this account is used for sending only.
      markOnlineOnConnect: false,
      syncFullHistory: false,
      shouldSyncHistoryMessage: () => false,
      shouldIgnoreJid: (jid) => Boolean(isJidGroup(jid) || isJidBroadcast(jid) || isJidNewsletter(jid)),
      getMessage: async (key) => recent.get(key.id),
    });
    sock = current;
    // Without this, "WhatsApp cannot be reached" would be reported as an unscanned code.
    let qrShown = false;

    current.ev.on("creds.update", (update) => {
      Object.assign(state.creds, update);
      // Failing to store the login must be loud: the worker restarts from the last good copy.
      saveCreds().catch((error) => { throw new Error(`Login could not be saved: ${error.message}`); });
    });

    current.ev.on("messages.update", (updates) => {
      for (const { key, update } of updates) {
        if (!key?.fromMe || !key.id || update?.status === undefined || update.status === null) continue;
        const status = update.status >= 4 ? "READ" : update.status === 3 ? "DELIVERED" : update.status === 0 ? "FAILED" : null;
        if (status) emit({ type: "receipt", messageId: key.id, status, detail: status === "FAILED" ? `WhatsApp refused the message (${update.messageStubParameters?.join(" ") || "no reason given"})` : null });
      }
    });

    current.ev.on("connection.update", ({ connection, lastDisconnect, qr }) => {
      if (sock !== current) return;
      if (qr) {
        qrShown = true;
        emit({ type: "qr", qr });
      }
      if (connection === "open") emit({ type: "open", phone: phoneFrom(current.user?.id ?? state.creds.me?.id) });
      if (connection === "close") {
        sock = null;
        const code = lastDisconnect?.error?.output?.statusCode;
        const reason = closeReason(code, qrShown && !state.creds.me?.id);
        const done = () => emit({ type: "close", reason, detail: `${lastDisconnect?.error?.message ?? "Connection closed"}${code ? ` (${code})` : ""}` });
        // 405: WhatsApp no longer accepts this web version. Fetch the current one, then retry as usual.
        if (code === 405) fetchLatestWaWebVersion().then((latest) => { version = latest.version; }).catch(() => {}).finally(done);
        else done();
      }
    });
  };

  const reset = async () => {
    disconnect();
    await store.clear();
    store = await createAuthStore({ pool, key: config.credentialsKey, sessionName });
    known.clear();
  };

  return {
    connect,
    close: disconnect,
    reset,
    /** Unlinks the device at WhatsApp when it can, and always forgets the login. */
    logout: async () => {
      const current = sock;
      sock = null;
      const unlinked = current
        ? await Promise.race([current.logout().then(() => true, () => false), new Promise((resolve) => setTimeout(resolve, 5000, false))])
        : false;
      try {
        current?.end(undefined);
      } catch {
        /* already closed */
      }
      await reset();
      return unlinked;
    },
    send: async ({ messageId, phone, text, document }) => {
      const current = sock;
      if (!current) throw new Error("Connection lost before sending");
      let jid = known.get(phone);
      if (!jid) {
        const [match] = (await current.onWhatsApp(phone)) ?? [];
        if (!match?.exists) throw new PermanentSendError("This number is not on WhatsApp");
        jid = match.jid;
        known.set(phone, jid);
      }
      const content = document ? { document: document.data, mimetype: document.mimeType, fileName: document.fileName, caption: text } : { text };
      const sent = await current.sendMessage(jid, content, { messageId });
      if (sent?.key?.id !== messageId) throw new Error("WhatsApp did not confirm the message");
      recent.set(messageId, sent.message);
      if (recent.size > 200) recent.delete(recent.keys().next().value);
    },
  };
}
