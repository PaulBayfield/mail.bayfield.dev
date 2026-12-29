import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import tls from "node:tls";
import { describe, preferPostQuantum } from "../src/quantum.ts";

let pair: { key: Buffer; cert: Buffer };
before(() => {
  const dir = mkdtempSync(join(tmpdir(), "mail-tls-"));
  const [key, cert] = [join(dir, "key.pem"), join(dir, "cert.pem")];
  // The double slash: Git Bash would make a path of "/CN=…".
  execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", key, "-out", cert, "-days", "1", "-subj", process.platform === "win32" ? "//CN=localhost" : "/CN=localhost"], { stdio: "ignore" });
  pair = { key: readFileSync(key), cert: readFileSync(cert) };
  rmSync(dir, { recursive: true });
});
const was = tls.DEFAULT_ECDH_CURVE;
after(() => void (tls.DEFAULT_ECDH_CURVE = was));

async function negotiated(options: tls.TlsOptions) {
  const server = tls.createServer({ ...pair, ...options }, (s) => s.on("error", () => {}));
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  try {
    return await new Promise<string>((resolve, reject) => {
      const s = tls.connect({ host: "127.0.0.1", port: (server.address() as AddressInfo).port, ca: pair.cert, checkServerIdentity: () => undefined }, () => {
        resolve(describe(s));
        s.destroy();
      });
      s.on("error", reject);
    });
  } finally {
    server.close();
  }
}

test("ML-KEM is used with a server that has it, and only then", async () => {
  preferPostQuantum();
  assert.equal(await negotiated({ ecdhCurve: "X25519MLKEM768" }), "TLS 1.3, X25519MLKEM768");
  assert.equal(await negotiated({ ecdhCurve: "X25519:X25519MLKEM768" }), "TLS 1.3, X25519MLKEM768");
  assert.equal(await negotiated({ ecdhCurve: "X25519" }), "TLS 1.3, X25519");
  assert.match(await negotiated({ ecdhCurve: "P-256", maxVersion: "TLSv1.2" }), /^TLS 1\.2, (prime256v1|P-256)$/);
});
