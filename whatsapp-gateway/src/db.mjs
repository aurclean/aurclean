import crypto from "node:crypto";
import pg from "pg";

/** The ERP stores UTC in timezone-less columns; never depend on a session timezone. */
export const NOW = "(now() at time zone 'utc')";

export function createPool(databaseUrl, max) {
  const pool = new pg.Pool({ connectionString: databaseUrl, max, connectionTimeoutMillis: 10_000, idleTimeoutMillis: 30_000 });
  // An idle connection dropping is routine; the next query opens another.
  pool.on("error", (error) => console.warn(`[db] idle connection lost: ${error.message}`));
  return pool;
}

export async function recordEvent(pool, sessionName, type, detail = null) {
  await pool
    .query(`INSERT INTO whatsapp_session_events (id, "sessionName", type, detail, "createdAt") VALUES ($1, $2, $3, $4, ${NOW})`, [
      `wse_${crypto.randomUUID()}`, sessionName, type, detail && String(detail).slice(0, 300),
    ])
    .catch((error) => console.warn(`[${sessionName}] event not recorded: ${error.message}`));
}
