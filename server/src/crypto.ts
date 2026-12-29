// Random tokens, hashes, and the encryption of mail credentials, on node:crypto.

import { createCipheriv, createDecipheriv, createHash, hkdfSync, randomBytes } from "node:crypto";
import { SECRET_KEY } from "./config.ts";

export const randomToken = (bytes = 32) => randomBytes(bytes).toString("base64url");
export const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");

const key = Buffer.from(hkdfSync("sha256", SECRET_KEY, "", "mail credentials", 32));

/** AES-256-GCM: iv, tag and ciphertext together, in base64. */
export function encrypt(value: unknown): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const data = Buffer.concat([cipher.update(JSON.stringify(value), "utf8"), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), data]).toString("base64");
}

export function decrypt<T>(stored: string): T {
  const raw = Buffer.from(stored, "base64");
  try {
    const decipher = createDecipheriv("aes-256-gcm", key, raw.subarray(0, 12), { authTagLength: 16 });
    decipher.setAuthTag(raw.subarray(12, 28));
    return JSON.parse(Buffer.concat([decipher.update(raw.subarray(28)), decipher.final()]).toString("utf8")) as T;
  } catch {
    throw new Error("The saved credentials can't be read: SECRET_KEY changed. Connect this account again.");
  }
}
