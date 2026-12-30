/** AES-256-GCM for stored logins: [version 1][12-byte iv][16-byte tag][ciphertext]. */
import crypto from "node:crypto";

const VERSION = 1;

/** Binds a value to its session and name, so a row copied to another firm will not open. */
const context = (sessionName, name) => Buffer.from(`${sessionName}\0${name}`);

export function seal(key, sessionName, name, plaintext) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", key, iv).setAAD(context(sessionName, name));
  const body = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  return Buffer.concat([Buffer.from([VERSION]), iv, cipher.getAuthTag(), body]);
}

export function open(key, sessionName, name, sealed) {
  if (sealed[0] !== VERSION) throw new Error("Unknown credential format");
  const decipher = crypto.createDecipheriv("aes-256-gcm", key, sealed.subarray(1, 13)).setAAD(context(sessionName, name));
  decipher.setAuthTag(sealed.subarray(13, 29));
  return Buffer.concat([decipher.update(sealed.subarray(29)), decipher.final()]).toString("utf8");
}
