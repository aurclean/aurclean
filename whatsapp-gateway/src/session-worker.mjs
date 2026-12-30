/**
 * One firm's WhatsApp session, alone in its own thread. A crash, memory leak
 * or endless loop here ends this thread only; the supervisor starts it again.
 */
import { parentPort, workerData } from "node:worker_threads";

import { createEngine } from "./baileys-engine.mjs";
import { createPool } from "./db.mjs";
import { createOutbox } from "./outbox.mjs";

const { config, sessionName, firmId } = workerData;
config.credentialsKey = Buffer.from(config.credentialsKey);

const report = (message) => parentPort.postMessage(message);
const pool = createPool(config.databaseUrl, 2);
let ready = false;
let attempt = 0;
let retry;
let stableTimer;
let stopping = false;

const reconnect = (delay) => {
  clearTimeout(retry);
  retry = setTimeout(() => engine.connect().catch((error) => onEvent({ type: "close", reason: "lost", detail: error.message })), delay);
};

function onEvent(event) {
  if (stopping) return;
  if (event.type === "receipt") {
    outbox.receipt(event).catch((error) => console.warn(`[${sessionName}] receipt not stored: ${error.message}`));
    return;
  }
  if (event.type === "open") {
    ready = true;
    // Only a connection that holds resets the back-off.
    stableTimer = setTimeout(() => { attempt = 0; }, 60_000);
  }
  if (event.type === "close") {
    ready = false;
    clearTimeout(stableTimer);
    if (event.reason === "restart") reconnect(250);
    else if (event.reason === "lost") {
      const delay = Math.min(config.reconnectBaseMs * 2 ** attempt++, 300_000);
      event.retryInMs = Math.round(delay * (0.8 + Math.random() * 0.4));
      event.attempt = attempt;
      reconnect(event.retryInMs);
    }
  }
  report(event);
}

const engine = await createEngine({ pool, config, sessionName, emit: onEvent });
const outbox = createOutbox({ pool, sessionName, firmId, engine, retrySeconds: config.retrySeconds });

(async function drain() {
  for (;;) {
    let sent = false;
    try {
      if (ready && !stopping) sent = await outbox.sendNext();
    } catch (error) {
      console.warn(`[${sessionName}] queue: ${error.message}`);
    }
    await new Promise((resolve) => setTimeout(resolve, sent ? config.sendIntervalMs * (0.8 + Math.random() * 0.4) : config.pollMs));
  }
})();

setInterval(() => report({ type: "alive" }), config.silentMs / 6);

parentPort.on("message", async ({ command, id }) => {
  let result;
  stopping = true;
  ready = false;
  clearTimeout(retry);
  try {
    if (command === "logout") result = await engine.logout();
    else if (command === "reset") result = await engine.reset();
    else engine.close();
  } finally {
    report({ type: "done", id, result });
    await pool.end().catch(() => {});
    process.exit(0); // ends this thread, not the gateway
  }
});

await engine.connect();
