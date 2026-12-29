// Post-quantum key agreement, for every connection this server opens (mail servers, OAuth, SSO).
//
// X25519MLKEM768: X25519 and ML-KEM-768 (FIPS 203) together, so what's recorded today can't be read
// by a quantum computer later, nor if ML-KEM turned out to be weak. Offered first, with the classical
// curves after it: the other end chooses, and some (Microsoft, for one) don't have it yet.
//
// Not everything can be: public CAs sign with ECDSA or RSA only. What's stored needs nothing more:
// AES-256-GCM and SHA-256 aren't meaningfully weakened.

import tls from "node:tls";

export const HYBRID = "X25519MLKEM768";
export const CURVES = `${HYBRID}:X25519:P-256:P-384:P-521`;

export function preferPostQuantum() {
  tls.DEFAULT_ECDH_CURVE = CURVES;
}

/** How a connection is protected: "TLS 1.3, X25519MLKEM768". Empty when it isn't encrypted. */
export function describe(socket: unknown): string {
  if (!(socket instanceof tls.TLSSocket)) return "";
  const version = socket.getProtocol()?.replace("TLSv", "TLS ") ?? "";
  const key = socket.getEphemeralKeyInfo() as { name?: string; type?: string } | null;
  // Node names the classical curves only. In TLS 1.3 there's always a group: unnamed, it's the hybrid,
  // the only other one offered.
  const group = key?.name ?? key?.type ?? (version === "TLS 1.3" && key ? HYBRID : "");
  return [version, group].filter(Boolean).join(", ");
}
