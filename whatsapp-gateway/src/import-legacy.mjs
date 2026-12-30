/**
 * Copies logins from the previous gateway's `_whatsapp_auth` folder into the
 * encrypted store, so firms already connected do not scan again.
 *
 *   npm run import-legacy -- --dir ../_whatsapp_auth            (preview)
 *   npm run import-legacy -- --dir ../_whatsapp_auth --apply
 *
 * STOP the previous gateway first: two programs on one login disconnect each
 * other. The folder is only read, never changed or deleted.
 */
import fs from "node:fs";
import path from "node:path";
import { BufferJSON } from "@whiskeysockets/baileys";

import { parseCredentialsKey } from "./config.mjs";
import { open, seal } from "./crypto.mjs";
import { createPool, NOW, recordEvent } from "./db.mjs";

const args = process.argv.slice(2);
const dir = args.includes("--dir") ? path.resolve(args[args.indexOf("--dir") + 1]) : null;
const apply = args.includes("--apply");
if (!dir || !fs.existsSync(dir)) {
  console.error("Usage: npm run import-legacy -- --dir <path to _whatsapp_auth> [--apply]");
  process.exit(1);
}
const key = parseCredentialsKey(process.env.WHATSAPP_CREDENTIALS_KEY);
const pool = createPool(process.env.DATABASE_URL.replace(/[?&]schema=[^&]*/, ""), 2);
// Before sessions had folders of their own, one login sat in the root.
const rootSession = process.env.OPENWA_LEGACY_SESSION_ID || "aurclean_session";

const { rows } = await pool.query(
  `SELECT f.name AS firm, o."sessionName" AS old, b."sessionName" AS new, b.linked,
          (SELECT count(*)::int FROM whatsapp_credentials c WHERE c."sessionName" = b."sessionName") AS keys
   FROM whatsapp_sessions o JOIN whatsapp_sessions b ON b."firmId" = o."firmId" AND b.provider = 'baileys' JOIN firms f ON f.id = o."firmId"
   WHERE o.provider = 'openwa' ORDER BY f.name`,
);

let problems = 0;
for (const row of rows) {
  const own = path.join(dir, row.old);
  const folder = fs.existsSync(path.join(own, "creds.json")) ? own : row.old === rootSession && fs.existsSync(path.join(dir, "creds.json")) ? dir : null;
  if (!folder) { console.log(`- ${row.firm}: no saved login, nothing to import`); continue; }
  if (row.keys || row.linked) { console.log(`- ${row.firm}: already has a login in the new gateway, skipped`); continue; }
  try {
    const files = fs.readdirSync(folder).filter((name) => name.endsWith(".json") && fs.statSync(path.join(folder, name)).isFile());
    const entries = files.map((file) => {
      const text = fs.readFileSync(path.join(folder, file), "utf8");
      JSON.parse(text, BufferJSON.reviver); // refuses a truncated file
      return [file.slice(0, -5), text];
    });
    const creds = JSON.parse(entries.find(([name]) => name === "creds")[1], BufferJSON.reviver);
    if (!creds.me?.id) { console.log(`- ${row.firm}: login was never completed, nothing to import`); continue; }
    if (!apply) { console.log(`- ${row.firm}: would import ${entries.length} keys into ${row.new}`); continue; }

    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await client.query(
        `INSERT INTO whatsapp_credentials ("sessionName", name, data, "updatedAt") SELECT $1, n, d, ${NOW} FROM unnest($2::text[], $3::bytea[]) AS t(n, d)`,
        [row.new, entries.map(([name]) => name), entries.map(([name, text]) => seal(key, row.new, name, text))],
      );
      // Read everything back and compare before it counts.
      const stored = await client.query(`SELECT name, data FROM whatsapp_credentials WHERE "sessionName" = $1`, [row.new]);
      const source = new Map(entries);
      if (stored.rowCount !== entries.length || stored.rows.some((r) => open(key, row.new, r.name, r.data) !== source.get(r.name))) throw new Error("the stored copy does not match the original");
      await client.query(`UPDATE whatsapp_sessions SET linked = true, "desiredState" = 'RUNNING', "updatedAt" = ${NOW} WHERE "sessionName" = $1`, [row.new]);
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
    await recordEvent(pool, row.new, "IMPORTED", `${entries.length} keys from ${row.old}`);
    console.log(`- ${row.firm}: imported and verified ${entries.length} keys into ${row.new}`);
  } catch (error) {
    problems++;
    console.error(`- ${row.firm}: NOT imported: ${error.message}`);
  }
}
if (!apply) console.log("Preview only. Stop the previous gateway, then add --apply.");
await pool.end();
process.exit(problems ? 1 : 0);
