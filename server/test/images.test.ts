import assert from "node:assert/strict";
import { test } from "node:test";

Object.assign(process.env, { PUBLIC_URL: "http://localhost", DATABASE_URL: "unused", SECRET_KEY: "test".repeat(10), DEV_LOGIN_USER: "test" });
const { fetchImage, isPublic } = await import("../src/images.ts");

test("only public addresses", () => {
  for (const ip of ["127.0.0.1", "10.1.2.3", "192.168.1.1", "172.20.0.1", "169.254.169.254", "100.100.1.1", "0.0.0.0", "::1", "::ffff:127.0.0.1", "fe80::1", "fd00::1", "2002:7f00:1::"]) assert.equal(isPublic(ip), false, ip);
  for (const ip of ["8.8.8.8", "172.32.0.1", "2606:4700:4700::1111"]) assert.equal(isPublic(ip), true, ip);
});

test("a mail can't make the server read its own network", async () => {
  for (const url of ["http://127.0.0.1:8870/api/health", "http://localhost:8870/x.png", "http://[::1]/x.png", "http://2130706433/x.png", "file:///etc/passwd", "nonsense"]) await assert.rejects(fetchImage(url), /can't be loaded/, url);
});
