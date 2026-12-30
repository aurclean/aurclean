/** The HTTP API the ERP talks to. Every operation names its session; there is no default one. */
import crypto from "node:crypto";
import http from "node:http";

import { createPool, NOW } from "./db.mjs";
import { createSupervisor } from "./supervisor.mjs";

const SESSION = /^\/v1\/sessions\/([A-Za-z0-9_-]{1,120})(?:\/(start|restart|refresh-qr|stop|logout|diagnostics))?$/;

export async function createGateway(config) {
  const pool = createPool(config.databaseUrl, 5);
  await pool.query("SELECT 1");
  const supervisor = createSupervisor({ pool, config });
  const startedAt = new Date();
  const expected = crypto.createHash("sha256").update(config.apiKey).digest();

  const authorised = (req) => {
    const given = String(req.headers["x-api-key"] ?? "");
    return crypto.timingSafeEqual(crypto.createHash("sha256").update(given).digest(), expected);
  };

  const offline = (row) => ({ sessionId: row.name, status: row.linked ? "stopped" : "not_configured", connected: false, linked: row.linked, phoneNumber: null, error: null });

  const diagnostics = async (name) => {
    const [{ rows: [queue] }, { rows: events }, { rows: [login] }] = await Promise.all([
      pool.query(
        `SELECT count(*) FILTER (WHERE l.status = 'QUEUED')::int AS queued, count(*) FILTER (WHERE l.status = 'SENDING')::int AS sending,
                count(*) FILTER (WHERE l.status = 'FAILED' AND l."updatedAt" > ${NOW} - interval '24 hours')::int AS "failed24h",
                count(*) FILTER (WHERE l.status IN ('SENT', 'DELIVERED', 'READ') AND l."sentAt" > ${NOW} - interval '24 hours')::int AS "sent24h",
                extract(epoch FROM ${NOW} - min(l."nextAttemptAt") FILTER (WHERE l.status = 'QUEUED'))::int AS "oldestQueuedSeconds"
         FROM whatsapp_logs l JOIN whatsapp_sessions s ON s."sessionName" = l."sessionId" AND s."firmId" = l."firmId" WHERE l."sessionId" = $1`, [name]),
      pool.query(`SELECT type, detail, to_char("createdAt", 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS at FROM whatsapp_session_events WHERE "sessionName" = $1 ORDER BY "createdAt" DESC LIMIT 20`, [name]),
      pool.query(`SELECT count(*)::int AS keys FROM whatsapp_credentials WHERE "sessionName" = $1`, [name]),
    ]);
    return { queue, events, storedLogin: login.keys > 0 };
  };

  const server = http.createServer(async (req, res) => {
    const send = (status, body) => {
      res.writeHead(status, { "Content-Type": "application/json", "Cache-Control": "no-store" });
      res.end(JSON.stringify(body));
    };
    try {
      const { pathname } = new URL(req.url, "http://gateway");
      if (pathname === "/health") {
        const db = await pool.query("SELECT 1").then(() => true, () => false);
        return send(db ? 200 : 503, { status: db ? "ok" : "database unavailable" });
      }
      if (!authorised(req)) return send(401, { error: "Invalid API key" });

      if (pathname === "/v1/sessions" && req.method === "GET") {
        // Overview for the platform: status only, never a QR code.
        const { rows } = await pool.query(`SELECT "sessionName" AS name, linked FROM whatsapp_sessions WHERE provider = 'baileys'`);
        return send(200, { startedAt, sessions: rows.map((row) => supervisor.snapshot(row.name) ?? offline(row)) });
      }

      const [, name, action] = pathname.match(SESSION) ?? [];
      if (!name) return send(404, { error: "Not found" });
      const row = await supervisor.find(name);
      if (!row) return send(404, { error: "Unknown session" });

      if (req.method === "GET" && !action) return send(200, { ...(supervisor.snapshot(name) ?? offline(row)), qrCode: supervisor.qr(name) });
      if (req.method === "GET" && action === "diagnostics") return send(200, { ...(supervisor.snapshot(name) ?? offline(row)), ...(await diagnostics(name)) });
      if (req.method === "POST") {
        if (action === "start") return send(200, await supervisor.start(name));
        if (action === "restart") return send(200, await supervisor.start(name, { restart: true }));
        if (action === "refresh-qr") return send(200, await supervisor.start(name, { fresh: true }));
        if (action === "stop" || action === "logout") return send(200, await supervisor.stop(name, { logout: action === "logout" }));
      }
      return send(405, { error: "Not supported" });
    } catch (error) {
      if (!error.status) console.error(`[gateway] ${req.method} failed: ${error.message}`);
      send(error.status ?? 500, { error: error.status ? error.message : "Gateway error" });
    }
  });

  await new Promise((resolve, reject) => server.once("error", reject).listen(config.port, resolve));
  await supervisor.restore();

  return {
    supervisor,
    port: server.address().port,
    close: async () => {
      server.close();
      server.closeAllConnections();
      await supervisor.close();
      await pool.end();
    },
  };
}
