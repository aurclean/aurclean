/**
 * Baileys login storage in Postgres, encrypted, one row per key.
 *
 * It outlives the gateway's own disk: a restart or a redeploy to another
 * machine resumes the session without a new QR scan.
 */
import { BufferJSON, initAuthCreds, proto } from "@whiskeysockets/baileys";

import { NOW } from "./db.mjs";
import { open, seal } from "./crypto.mjs";

/** The file naming Baileys itself uses, so old login folders import unchanged. */
export const keyName = (type, id) => `${type}-${id}`.replace(/\//g, "__").replace(/\\/g, "__").replace(/:/g, "-");

export async function createAuthStore({ pool, key, sessionName }) {
  const read = async (names) => {
    const { rows } = await pool.query(`SELECT name, data FROM whatsapp_credentials WHERE "sessionName" = $1 AND name = ANY($2)`, [sessionName, names]);
    return new Map(rows.map((row) => [row.name, JSON.parse(open(key, sessionName, row.name, row.data), BufferJSON.reviver)]));
  };

  /** All or nothing: a half-written key batch would corrupt the login. */
  const write = async (entries) => {
    const kept = entries.filter(([, value]) => value !== null && value !== undefined);
    const removed = entries.filter(([, value]) => value === null || value === undefined).map(([name]) => name);
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      if (kept.length) {
        await client.query(
          `INSERT INTO whatsapp_credentials ("sessionName", name, data, "updatedAt")
           SELECT $1, n, d, ${NOW} FROM unnest($2::text[], $3::bytea[]) AS t(n, d)
           ON CONFLICT ("sessionName", name) DO UPDATE SET data = excluded.data, "updatedAt" = excluded."updatedAt"`,
          [sessionName, kept.map(([name]) => name), kept.map(([name, value]) => seal(key, sessionName, name, JSON.stringify(value, BufferJSON.replacer)))],
        );
      }
      if (removed.length) await client.query(`DELETE FROM whatsapp_credentials WHERE "sessionName" = $1 AND name = ANY($2)`, [sessionName, removed]);
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK").catch(() => {});
      throw error;
    } finally {
      client.release();
    }
  };

  const retrying = async (work) => {
    for (let attempt = 1; ; attempt++) {
      try {
        return await work();
      } catch (error) {
        if (attempt === 5) throw error;
        await new Promise((resolve) => setTimeout(resolve, attempt * 400));
      }
    }
  };

  const creds = (await retrying(() => read(["creds"]))).get("creds") ?? initAuthCreds();

  return {
    state: {
      creds,
      keys: {
        get: async (type, ids) => {
          const found = await retrying(() => read(ids.map((id) => keyName(type, id))));
          const result = {};
          for (const id of ids) {
            let value = found.get(keyName(type, id));
            if (value === undefined) continue;
            if (type === "app-state-sync-key") value = proto.Message.AppStateSyncKeyData.fromObject(value);
            result[id] = value;
          }
          return result;
        },
        set: (data) =>
          retrying(() => write(Object.entries(data).flatMap(([type, records]) => Object.entries(records ?? {}).map(([id, value]) => [keyName(type, id), value])))),
      },
    },
    saveCreds: () => retrying(() => write([["creds", creds]])),
    clear: () => retrying(() => pool.query(`DELETE FROM whatsapp_credentials WHERE "sessionName" = $1`, [sessionName])),
  };
}
