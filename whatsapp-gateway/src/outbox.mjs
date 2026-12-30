/**
 * One session's message queue, read straight from the ERP's message log.
 *
 * Every query is pinned to this session AND its firm, so a worker cannot even
 * see another firm's messages. The WhatsApp message id is stored before the
 * first attempt and reused on every retry: if a crash hides whether a message
 * went out, the repeat carries the same id instead of being a second message.
 */
import crypto from "node:crypto";

import { PermanentSendError } from "./baileys-engine.mjs";
import { NOW } from "./db.mjs";

const SEND_TIMEOUT_MS = 60_000;

const withTimeout = (promise, ms) => {
  let timer;
  return Promise.race([
    promise,
    new Promise((_, reject) => { timer = setTimeout(() => reject(new Error("WhatsApp did not answer in time")), ms); }),
  ]).finally(() => clearTimeout(timer));
};

/** Same rule as formatWhatsAppPhone in the ERP, which has already normalised it. */
const normalise = (phone) => {
  let digits = String(phone).replace(/\D/g, "");
  if (digits.length === 11 && digits.startsWith("0")) digits = digits.slice(1);
  if (digits.length === 13 && digits.startsWith("910")) digits = `91${digits.slice(3)}`;
  return digits.length === 10 ? `91${digits}` : digits;
};

export function createOutbox({ pool, sessionName, firmId, engine, retrySeconds }) {
  const mine = [sessionName, firmId];

  const claim = async () => {
    const { rows } = await pool.query(
      `UPDATE whatsapp_logs SET status = 'SENDING', "lockedAt" = ${NOW}, attempts = attempts + 1, "externalId" = COALESCE("externalId", $3), "updatedAt" = ${NOW}
       WHERE id = (
         SELECT l.id FROM whatsapp_logs l JOIN firms f ON f.id = l."firmId" AND f.status = 'ACTIVE'
         WHERE l."sessionId" = $1 AND l."firmId" = $2 AND (l."expiresAt" IS NULL OR l."expiresAt" > ${NOW})
           AND ((l.status = 'QUEUED' AND l."nextAttemptAt" <= ${NOW}) OR (l.status = 'SENDING' AND l."lockedAt" < ${NOW} - interval '2 minutes'))
         ORDER BY l."nextAttemptAt" LIMIT 1 FOR UPDATE OF l SKIP LOCKED)
       RETURNING id, phone, "messageText" AS text, "externalId" AS "messageId", attempts, "documentName"`,
      [...mine, `3EB0${crypto.randomBytes(9).toString("hex").toUpperCase()}`],
    );
    return rows[0] ?? null;
  };

  const sendNext = async () => {
    const row = await claim();
    if (!row) return false;
    try {
      const { rows: [file] } = await pool.query(`SELECT "fileName", "mimeType", data FROM whatsapp_payloads WHERE "logId" = $1`, [row.id]);
      await withTimeout(engine.send({ messageId: row.messageId, phone: normalise(row.phone), text: row.text, document: file ?? null }), SEND_TIMEOUT_MS);
      // A receipt can overtake this update, hence the status condition.
      await pool.query(`UPDATE whatsapp_logs SET status = 'SENT', "sentAt" = ${NOW}, "lockedAt" = NULL, "errorMessage" = NULL, "updatedAt" = ${NOW} WHERE id = $1 AND status = 'SENDING'`, [row.id]);
      await pool.query(`DELETE FROM whatsapp_payloads WHERE "logId" = $1`, [row.id]);
    } catch (error) {
      const final = error instanceof PermanentSendError || row.attempts > retrySeconds.length;
      await pool.query(
        `UPDATE whatsapp_logs SET status = $2::"WhatsAppMessageStatus", "errorMessage" = $3, "lockedAt" = NULL, "nextAttemptAt" = ${NOW} + $4 * interval '1 second', "updatedAt" = ${NOW}
         WHERE id = $1 AND status = 'SENDING'`,
        [row.id, final ? "FAILED" : "QUEUED", String(error?.message ?? error).slice(0, 300), retrySeconds[row.attempts - 1] ?? 0],
      );
      if (final) await pool.query(`DELETE FROM whatsapp_payloads WHERE "logId" = $1`, [row.id]);
    }
    return true;
  };

  /** Receipts arrive late, repeated and out of order; a status only ever moves forward. */
  const receipt = ({ messageId, status, detail }) => {
    const from = { DELIVERED: ["SENDING", "SENT"], READ: ["SENDING", "SENT", "DELIVERED"], FAILED: ["SENDING", "SENT"] }[status];
    return pool.query(
      `UPDATE whatsapp_logs SET status = $4::"WhatsAppMessageStatus", "updatedAt" = ${NOW}, "errorMessage" = $6,
         "deliveredAt" = CASE WHEN $4 IN ('DELIVERED', 'READ') THEN COALESCE("deliveredAt", ${NOW}) ELSE "deliveredAt" END,
         "readAt" = CASE WHEN $4 = 'READ' THEN ${NOW} ELSE "readAt" END
       WHERE "sessionId" = $1 AND "firmId" = $2 AND "externalId" = $3 AND status::text = ANY($5)`,
      [...mine, messageId, status, from, detail],
    );
  };

  return { sendNext, receipt };
}
