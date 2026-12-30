/** Starts, watches and restarts one worker thread per firm session. */
import { Worker } from "node:worker_threads";
import QRCode from "qrcode";

import { NOW, recordEvent } from "./db.mjs";

const CONNECTING_MS = 120_000;
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const MESSAGES = {
  logged_out: "WhatsApp was unlinked from the phone. Connect again and scan the new QR code.",
  replaced: "Another program is using this WhatsApp login. Stop it, then press Reconnect.",
  blocked: "WhatsApp refused this account. Check WhatsApp on the phone for a notice.",
  qr_expired: "The QR code was not scanned in time. Connect again for a new one.",
};

export function createSupervisor({ pool, config }) {
  /** sessionName -> entry. Nothing in here is shared between two sessions. */
  const sessions = new Map();
  /** One operation at a time per session: two quick clicks cannot start it twice. */
  const chains = new Map();
  let closing = false;
  let commandId = 0;

  const exclusive = (name, work) => {
    const run = (chains.get(name) ?? Promise.resolve()).then(work, work);
    const settled = run.catch(() => {});
    chains.set(name, settled);
    settled.then(() => { if (chains.get(name) === settled) chains.delete(name); });
    return run;
  };

  const find = async (name) =>
    (await pool.query(`SELECT s."sessionName" AS name, s."firmId", s.linked, s."desiredState", f.status AS "firmStatus" FROM whatsapp_sessions s JOIN firms f ON f.id = s."firmId" WHERE s."sessionName" = $1 AND s.provider = 'baileys'`, [name])).rows[0] ?? null;

  const save = (name, values) => {
    const keys = Object.keys(values);
    return pool
      .query(`UPDATE whatsapp_sessions SET ${keys.map((key, i) => `"${key}" = $${i + 2}`).join(", ")}, "lastCheckedAt" = ${NOW}, "updatedAt" = ${NOW} WHERE "sessionName" = $1`, [name, ...Object.values(values)])
      .catch((error) => console.warn(`[${name}] state not saved: ${error.message}`));
  };

  /** Two gateways on one login would knock each other offline, so each session is leased. */
  const lease = async (name) =>
    (await pool.query(
      `UPDATE whatsapp_sessions SET "leaseOwner" = $2, "leaseUntil" = ${NOW} + $3 * interval '1 second'
       WHERE "sessionName" = $1 AND ("leaseOwner" IS NULL OR "leaseOwner" = $2 OR "leaseUntil" < ${NOW})`,
      [name, config.owner, config.leaseSeconds],
    )).rowCount === 1;
  const release = (name) => pool.query(`UPDATE whatsapp_sessions SET "leaseOwner" = NULL, "leaseUntil" = NULL WHERE "sessionName" = $1 AND "leaseOwner" = $2`, [name, config.owner]).catch(() => {});

  const setStatus = (entry, status, extra = {}) => {
    Object.assign(entry, { status, qr: null, since: Date.now(), ...extra });
    save(entry.name, {
      apiStatus: status.toUpperCase(),
      isConnected: status === "ready",
      connectedNumber: status === "ready" ? entry.phone : null,
      reconnectAttempts: entry.attempt,
      lastError: entry.error,
      ...(extra.reason ? { lastDisconnectReason: extra.reason } : {}),
    });
  };

  const onMessage = async (entry, message) => {
    entry.aliveAt = Date.now();
    if (entry.waiting?.id === message.id && message.type === "done") return entry.waiting.resolve(message.result);
    if (entry.stopping) return;
    if (message.type === "connecting" && entry.status !== "qr_ready") setStatus(entry, entry.linked ? "authenticating" : "initializing");
    if (message.type === "qr") {
      const image = await QRCode.toDataURL(message.qr, { margin: 1, width: 320 });
      if (entry.stopping || entry.status === "ready") return;
      if (entry.status !== "qr_ready") setStatus(entry, "qr_ready");
      entry.qr = image; // memory only: a QR code is a key to the account
    }
    if (message.type === "open") {
      Object.assign(entry, { phone: message.phone, linked: true, attempt: 0, crashes: 0, error: null, connectedAt: new Date() });
      setStatus(entry, "ready");
      await pool.query(`UPDATE whatsapp_sessions SET linked = true, "lastConnectedAt" = ${NOW} WHERE "sessionName" = $1`, [entry.name]).catch(() => {});
      recordEvent(pool, entry.name, "CONNECTED");
      console.log(`[${entry.name}] connected`);
    }
    if (message.type === "close") {
      entry.phone = null;
      entry.attempt = message.attempt ?? entry.attempt;
      console.log(`[${entry.name}] closed: ${message.reason}`);
      if (message.reason === "restart") return setStatus(entry, "authenticating", { reason: "restart" });
      recordEvent(pool, entry.name, message.reason.toUpperCase(), message.detail);
      if (message.reason === "lost") {
        entry.error = message.detail;
        return setStatus(entry, "reconnecting", { reason: "lost", nextRetryAt: Date.now() + message.retryInMs });
      }
      entry.error = MESSAGES[message.reason];
      const dead = message.reason === "logged_out" || message.reason === "qr_expired";
      exclusive(entry.name, async () => {
        if (sessions.get(entry.name) !== entry) return;
        await end(entry, message.reason === "logged_out" ? "reset" : "stop");
        if (dead) Object.assign(entry, { linked: message.reason === "qr_expired" && entry.linked });
        setStatus(entry, dead ? "disconnected" : "action_required", { reason: message.reason });
        // An unusable login is not restored at the next start; a replaced or blocked one may be.
        if (dead) await save(entry.name, { linked: entry.linked, desiredState: "STOPPED" });
      });
    }
  };

  const spawn = (entry) => {
    const { credentialsKey, databaseUrl, sendIntervalMs, pollMs, reconnectBaseMs, socketModule, retrySeconds, silentMs } = config;
    const worker = new Worker(new URL("./session-worker.mjs", import.meta.url), {
      workerData: { sessionName: entry.name, firmId: entry.firmId, config: { credentialsKey, databaseUrl, sendIntervalMs, pollMs, reconnectBaseMs, socketModule, retrySeconds, silentMs } },
      env: { TZ: "UTC", NODE_ENV: process.env.NODE_ENV ?? "" }, // no secrets from the parent environment
      resourceLimits: { maxOldGenerationSizeMb: 256 },
    });
    Object.assign(entry, { worker, stopping: false, aliveAt: Date.now() });
    worker.on("message", (message) => onMessage(entry, message).catch((error) => console.warn(`[${entry.name}] ${error.message}`)));
    worker.on("error", (error) => { entry.crash = error.message; });
    worker.on("exit", () => {
      if (entry.worker !== worker) return;
      entry.worker = null;
      if (entry.stopping || closing) return;
      const delay = Math.min(config.reconnectBaseMs * 2 ** entry.crashes++, 300_000);
      entry.error = `Session process stopped unexpectedly: ${entry.crash ?? "no reason given"}`;
      entry.phone = null;
      setStatus(entry, "reconnecting", { reason: "crashed", nextRetryAt: Date.now() + delay });
      recordEvent(pool, entry.name, "CRASHED", entry.crash);
      console.error(`[${entry.name}] worker crashed (${entry.crash}); restarting in ${delay} ms`);
      entry.respawn = setTimeout(() => exclusive(entry.name, async () => {
        if (sessions.get(entry.name) === entry && !entry.worker && !entry.stopping && !closing) spawn(entry);
      }), delay);
    });
  };

  /** Asks the worker to finish; ends it if it does not. Returns the command's result. */
  const end = async (entry, command) => {
    entry.stopping = true;
    clearTimeout(entry.respawn);
    const { worker } = entry;
    if (!worker) return undefined;
    const id = ++commandId;
    const result = await Promise.race([
      new Promise((resolve) => { entry.waiting = { id, resolve }; worker.postMessage({ command, id }); }),
      pause(8000),
    ]);
    await Promise.race([worker.terminate(), pause(2000)]);
    entry.waiting = null;
    entry.worker = null;
    return result;
  };

  const wipe = (name) => pool.query(`DELETE FROM whatsapp_credentials WHERE "sessionName" = $1`, [name]);

  const launch = async (row) => {
    if (closing) throw new Error("The gateway is shutting down");
    if (!(await lease(row.name))) return false;
    const entry = { name: row.name, firmId: row.firmId, linked: row.linked, status: "initializing", qr: null, phone: null, error: null, attempt: 0, crashes: 0, since: Date.now() };
    sessions.set(row.name, entry);
    setStatus(entry, "initializing");
    spawn(entry);
    return true;
  };

  const running = (name) => {
    const entry = sessions.get(name);
    return Boolean(entry && !["disconnected", "action_required"].includes(entry.status));
  };

  const start = (name, { fresh = false, restart = false } = {}) =>
    exclusive(name, async () => {
      const row = await find(name);
      if (!row) return null;
      if (row.firmStatus !== "ACTIVE") throw Object.assign(new Error("This firm is not active"), { status: 409 });
      const entry = sessions.get(name);
      if (fresh && entry?.status === "ready") throw Object.assign(new Error("WhatsApp is already connected. Disconnect it first."), { status: 409 });
      if (running(name) && !fresh && !restart) return snapshot(name);
      if (entry) await end(entry, "stop");
      if (fresh && !row.linked) await wipe(name);
      await save(name, { desiredState: "RUNNING" });
      if (!(await launch(row))) throw Object.assign(new Error("Another gateway instance is running this session. Try again in a minute."), { status: 409 });
      return snapshot(name);
    });

  /** logout: unlink and forget the login. Otherwise pause it, login kept. */
  const stop = (name, { logout }) =>
    exclusive(name, async () => {
      const row = await find(name);
      if (!row) return null;
      const entry = sessions.get(name);
      let unlinked;
      if (entry) {
        unlinked = await end(entry, logout ? "logout" : "stop");
        sessions.delete(name);
      } else if (!(await lease(name))) {
        throw Object.assign(new Error("Another gateway instance is running this session. Try again in a minute."), { status: 409 });
      }
      if (logout) await wipe(name);
      const note = logout && row.linked && !unlinked ? "Login removed here. WhatsApp could not be told: also remove it on the phone under Linked devices." : null;
      await save(name, { desiredState: "STOPPED", isConnected: false, connectedNumber: null, reconnectAttempts: 0, apiStatus: "STOPPED", lastError: note, ...(logout ? { linked: false } : {}) });
      await recordEvent(pool, name, logout ? "UNLINKED" : "STOPPED", note);
      await release(name);
      return { sessionId: name, status: "stopped", connected: false, linked: logout ? false : row.linked, phoneNumber: null, error: note };
    });

  const snapshot = (name) => {
    const entry = sessions.get(name);
    if (!entry) return null;
    return {
      sessionId: name,
      status: entry.status,
      connected: entry.status === "ready",
      linked: entry.linked,
      phoneNumber: entry.status === "ready" ? entry.phone : null,
      connectedSince: entry.status === "ready" ? entry.connectedAt.toISOString() : null,
      reconnectAttempts: entry.attempt,
      nextRetryAt: entry.status === "reconnecting" ? new Date(entry.nextRetryAt).toISOString() : null,
      error: entry.error,
    };
  };

  /** Messages nobody could send in time fail visibly, also for firms that never reconnect. */
  const expire = () =>
    pool.query(
      `WITH expired AS (
         UPDATE whatsapp_logs SET status = 'FAILED', "errorMessage" = 'Not sent: WhatsApp was not connected in time', "lockedAt" = NULL, "updatedAt" = ${NOW}
         WHERE "expiresAt" <= ${NOW} AND (status = 'QUEUED' OR (status = 'SENDING' AND "lockedAt" < ${NOW} - interval '2 minutes')) RETURNING id)
       DELETE FROM whatsapp_payloads WHERE "logId" IN (SELECT id FROM expired)`,
    );

  /** Restores what should be running, renews leases, replaces stuck workers. */
  const tend = async () => {
    await expire();
    const { rows } = await pool.query(
      `SELECT s."sessionName" AS name, s."firmId", s.linked, f.status AS "firmStatus", s."desiredState" FROM whatsapp_sessions s JOIN firms f ON f.id = s."firmId" WHERE s.provider = 'baileys'`,
    );
    await Promise.all(rows.map((row) => {
      const entry = sessions.get(row.name);
      if (!entry) {
        if (row.desiredState !== "RUNNING" || !row.linked || row.firmStatus !== "ACTIVE") return null;
        return exclusive(row.name, () => (sessions.has(row.name) ? null : launch(row)));
      }
      return (async () => {
        const suspended = row.firmStatus !== "ACTIVE";
        if (suspended || !(await lease(row.name))) {
          await exclusive(row.name, async () => {
            await end(entry, "stop");
            sessions.delete(row.name);
            if (suspended) {
              await save(row.name, { isConnected: false, connectedNumber: null, apiStatus: "STOPPED" });
              await release(row.name);
            }
          });
          return;
        }
        if (!entry.worker) return;
        const stuck = ["initializing", "authenticating"].includes(entry.status) && Date.now() - entry.since > CONNECTING_MS;
        if (stuck || Date.now() - entry.aliveAt > config.silentMs) {
          entry.crash = stuck ? "no answer from WhatsApp" : "session stopped responding";
          await entry.worker.terminate(); // its exit handler restarts it
        }
      })();
    }));
  };

  let tending = false;
  let lastDbContact = Date.now();
  const timer = setInterval(async () => {
    if (tending || closing) return;
    tending = true;
    try {
      await tend();
      lastDbContact = Date.now();
    } catch (error) {
      console.warn(`[gateway] housekeeping: ${error.message}`);
      // Leases can no longer be renewed, so another gateway may take over: let go first.
      if (Date.now() - lastDbContact > (config.leaseSeconds - 10) * 1000) {
        for (const entry of [...sessions.values()]) {
          await end(entry, "stop");
          sessions.delete(entry.name);
        }
      }
    } finally {
      tending = false;
    }
  }, config.tendMs);

  return {
    start,
    stop,
    snapshot,
    find,
    qr: (name) => (sessions.get(name)?.status === "qr_ready" ? sessions.get(name).qr : null),
    restore: tend,
    /** Lets every session go without logging out; the next start picks them up. */
    close: async () => {
      closing = true;
      clearInterval(timer);
      await Promise.all([...sessions.values()].map(async (entry) => {
        await end(entry, "stop");
        await save(entry.name, { isConnected: false, connectedNumber: null, apiStatus: "STOPPED" });
        await release(entry.name);
      }));
    },
  };
}
