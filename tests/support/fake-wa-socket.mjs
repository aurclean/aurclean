/**
 * TEST DOUBLE for Baileys' makeWASocket: the only simulated part of the
 * gateway suite. It talks to the pretend WhatsApp server in the test process
 * and behaves like the real socket where it matters: pairing writes the login
 * through the real auth store, then asks for a restart; a login is recognised
 * by the key saved in the database, never by its name.
 */
import { EventEmitter } from "node:events";
import net from "node:net";
import { createInterface } from "node:readline";
import { workerData } from "node:worker_threads";

const port = Number(new URL(import.meta.url).searchParams.get("port"));

export default function makeWASocket({ auth }) {
  const ev = new EventEmitter();
  const wire = net.connect(port, "127.0.0.1");
  const pending = new Map();
  let ended = false;
  let ref = 0;

  const tell = (message) => wire.write(`${JSON.stringify(message)}\n`);
  const ask = (message) => new Promise((resolve, reject) => {
    pending.set(++ref, { resolve, reject });
    tell({ ...message, ref });
  });
  const close = (code) => {
    if (ended) return;
    ended = true;
    wire.destroy();
    for (const { reject } of pending.values()) reject(new Error("Connection Closed"));
    ev.emit("connection.update", { connection: "close", lastDisconnect: { error: Object.assign(new Error("simulated close"), { output: { statusCode: code } }) } });
  };

  wire.on("error", () => {});
  wire.on("close", () => close(428));
  wire.on("connect", () => tell({ type: "hello", session: workerData.sessionName, key: Buffer.from(auth.creds.noiseKey.public).toString("base64"), me: auth.creds.me ?? null }));
  createInterface({ input: wire }).on("line", async (line) => {
    const message = JSON.parse(line);
    if (message.type === "qr") ev.emit("connection.update", { qr: message.qr });
    if (message.type === "paired") {
      await auth.keys.set({ session: { "peer:1.0": Buffer.from(`ratchet of ${message.phone}`) } });
      ev.emit("creds.update", { me: { id: `${message.phone}:7@s.whatsapp.net` }, registered: true });
      setTimeout(() => close(515), 150);
    }
    if (message.type === "open") {
      const kept = (await auth.keys.get("session", ["peer:1.0"]))["peer:1.0"];
      if (!kept || !Buffer.from(kept).toString().startsWith("ratchet of ")) throw new Error("stored session keys are missing");
      sock.user = { id: auth.creds.me.id };
      ev.emit("connection.update", { connection: "open" });
    }
    if (message.type === "close") close(message.code);
    if (message.type === "crash") throw new Error("simulated crash");
    if (message.type === "hang") for (;;);
    if (message.type === "receipt") ev.emit("messages.update", [{ key: { id: message.id, fromMe: true }, update: { status: message.status } }]);
    if (message.type === "answer") {
      const waiting = pending.get(message.ref);
      pending.delete(message.ref);
      if (message.error) waiting?.reject(new Error(message.error));
      else waiting?.resolve(message.result);
    }
  });

  const sock = {
    ev,
    end: () => { ended = true; wire.destroy(); },
    logout: async () => { await ask({ type: "logout" }); close(401); },
    onWhatsApp: (phone) => ask({ type: "lookup", phone }),
    sendMessage: async (jid, content, { messageId }) => {
      await ask({ type: "send", id: messageId, jid, text: content.text ?? content.caption, file: content.document ? { name: content.fileName, bytes: content.document.length, head: Buffer.from(content.document).subarray(0, 5).toString() } : null });
      return { key: { id: messageId }, message: { conversation: content.text ?? "" } };
    },
  };
  return sock;
}
