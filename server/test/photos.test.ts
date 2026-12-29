import assert from "node:assert/strict";
import { afterEach, test } from "node:test";

Object.assign(process.env, { PUBLIC_URL: "http://localhost", DATABASE_URL: "postgres://unused", SECRET_KEY: "test".repeat(10), DEV_LOGIN_USER: "test" });
const { collect, photosOf } = await import("../src/photos.ts");
const real = globalThis.fetch;
afterEach(() => void (globalThis.fetch = real));

const person = (email: string, url: string, initial = false) => ({ emailAddresses: [{ value: email }], photos: [{ url, default: initial }] });
const PHOTO = "https://lh3.googleusercontent.com/a/";

test("only photos people chose, from Google", () => {
  const found = photosOf([person("Ada@Example.com", `${PHOTO}ada`), person("b@example.com", `${PHOTO}b`, true), person("c@example.com", "http://10.0.0.1/x.png"), { emailAddresses: [{ value: "d@example.com" }] }]);
  assert.deepEqual([...found], [["ada@example.com", `${PHOTO}ada`]]);
});

test("every page is read, and a refused list doesn't lose the other", async () => {
  let deny = false;
  globalThis.fetch = (async (input: string) => {
    const url = new URL(input);
    if (url.pathname.endsWith("/connections")) {
      if (deny) return Response.json({ error: { details: [{ reason: "ACCESS_TOKEN_SCOPE_INSUFFICIENT" }] } }, { status: 403 });
      return Response.json(url.searchParams.get("pageToken") ? { connections: [person("two@example.com", `${PHOTO}2`)] } : { connections: [person("one@example.com", `${PHOTO}1`)], nextPageToken: "n" });
    }
    return Response.json(url.pathname.endsWith("/otherContacts") ? { otherContacts: [person("one@example.com", `${PHOTO}old`), person("three@example.com", `${PHOTO}3`)] } : person("me@example.com", `${PHOTO}me`));
  }) as typeof fetch;
  const all = await collect("t");
  assert.equal(all.state, "ok");
  assert.deepEqual([...all.photos.keys()].sort(), ["me@example.com", "one@example.com", "three@example.com", "two@example.com"]);
  assert.equal(all.photos.get("one@example.com"), `${PHOTO}1`);
  deny = true;
  const some = await collect("t");
  assert.equal(some.state, "denied");
  assert.equal(some.photos.size, 3);
});
