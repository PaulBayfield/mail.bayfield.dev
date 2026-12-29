import assert from "node:assert/strict";
import { test } from "node:test";

Object.assign(process.env, { PUBLIC_URL: "http://localhost", DATABASE_URL: "postgres://unused", SECRET_KEY: "test".repeat(10), DEV_LOGIN_USER: "test" });
const { companyDomain, iconsOf } = await import("../src/faces.ts");

test("whose icon goes with an address", () => {
  assert.equal(companyDomain("a@mail.notifications.example.com"), "example.com");
  assert.equal(companyDomain("a@shop.example.co.uk"), "example.co.uk");
  for (const a of ["a@gmail.com", "a@hotmail.fr", "a@yahoo.co.uk", "a@localhost", "a@10.0.0.1", "nonsense"]) assert.equal(companyDomain(a), null, a);
});

test("the best icon of a page", () => {
  const html = `<link rel="stylesheet" href="/x.css"><link rel="icon" href="/logo.svg"><link rel="icon" sizes="32x32" href="/32.png"><link href='https://cdn.example/a.png?x=1&amp;y=2' rel='apple-touch-icon'><link rel=icon sizes=192x192 href=/192.png>`;
  assert.deepEqual(iconsOf(html, "https://example.com/"), ["https://cdn.example/a.png?x=1&y=2", "https://example.com/192.png", "https://example.com/32.png"]);
});
