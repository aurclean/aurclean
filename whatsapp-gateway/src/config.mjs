/** Gateway configuration. Anything missing or weak stops the process at boot. */
import crypto from "node:crypto";
import os from "node:os";

const required = (name, value) => {
  if (!value) throw new Error(`${name} is not set`);
  return value;
};

/** 32 random bytes, as 64 hex characters or base64. */
export function parseCredentialsKey(raw) {
  const text = required("WHATSAPP_CREDENTIALS_KEY", raw).trim();
  const key = /^[0-9a-f]{64}$/i.test(text) ? Buffer.from(text, "hex") : Buffer.from(text, "base64");
  if (key.length !== 32) throw new Error("WHATSAPP_CREDENTIALS_KEY must be 32 bytes (generate it with: openssl rand -base64 32)");
  return key;
}

export function loadConfig(env = process.env) {
  // OPENWA_API_KEY is accepted so an existing deployment keeps its secret.
  const apiKey = required("WHATSAPP_GATEWAY_API_KEY", env.WHATSAPP_GATEWAY_API_KEY || env.OPENWA_API_KEY);
  if (env.NODE_ENV === "production" && apiKey.length < 24) throw new Error("WHATSAPP_GATEWAY_API_KEY must be at least 24 characters");
  return {
    port: Number(env.PORT || env.WHATSAPP_GATEWAY_PORT || 8080),
    apiKey,
    databaseUrl: required("DATABASE_URL", env.DATABASE_URL).replace(/([?&])schema=[^&]*&?/, "$1").replace(/[?&]$/, ""),
    credentialsKey: parseCredentialsKey(env.WHATSAPP_CREDENTIALS_KEY),
    owner: `${os.hostname()}:${process.pid}:${crypto.randomBytes(4).toString("hex")}`,
    leaseSeconds: 45,
    /** Housekeeping: restore sessions, renew leases, expire messages, find stuck sessions. */
    tendMs: 5000,
    /** A session thread that says nothing for this long is replaced. */
    silentMs: 30_000,
    /** Pause between two messages from one number; bursts get numbers restricted. */
    sendIntervalMs: Number(env.WHATSAPP_SEND_INTERVAL_MS || 1500),
    pollMs: 2000,
    retrySeconds: [10, 30, 120, 600, 1800],
    /** First retry delay; doubles each time, up to five minutes. */
    reconnectBaseMs: 2000,
    /** Replaced by the tests only. There is deliberately no environment setting. */
    socketModule: "@whiskeysockets/baileys",
  };
}
