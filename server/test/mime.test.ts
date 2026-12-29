import assert from "node:assert/strict";
import { test } from "node:test";
import { bareSubject, decodeText, htmlToText, makeSnippet, readStructure, searchable } from "../src/mime.ts";

const part = (encoding: string, charset = "utf-8", flowed = false) => ({ part: "1", encoding, charset, flowed });

test("decodes transfer encodings and charsets", () => {
  assert.equal(decodeText(Buffer.from("caf=C3=A9 =\r\nau lait"), part("quoted-printable")), "café au lait");
  assert.equal(decodeText(Buffer.from("caf=E9"), part("quoted-printable", "iso-8859-1")), "café");
  assert.equal(decodeText(Buffer.from("Y2Fmw6k=\r\n"), part("base64")), "café");
  assert.equal(decodeText(Buffer.from("plain"), part("7bit", "no-such-charset")), "plain");
  assert.equal(decodeText(Buffer.from("a\0b"), part("7bit")), "ab");
});

test("format=flowed joins soft line breaks, but not the signature", () => {
  assert.equal(decodeText(Buffer.from("one \r\ntwo\r\n-- \r\nAda"), part("7bit", "utf-8", true)), "one two\n-- \nAda");
});

test("finds the text and the attachments", () => {
  const parts = readStructure({
    type: "multipart/mixed",
    childNodes: [
      { part: "1", type: "multipart/related", childNodes: [
        { part: "1.1", type: "multipart/alternative", childNodes: [
          { part: "1.1.1", type: "text/plain", encoding: "7bit", parameters: { charset: "us-ascii" } },
          { part: "1.1.2", type: "text/html", encoding: "quoted-printable" },
        ] },
        { part: "1.2", type: "image/png", encoding: "base64", id: "<logo@x>", disposition: "inline", size: 1000 },
      ] },
      { part: "2", type: "text/plain", disposition: "attachment", dispositionParameters: { filename: "notes.txt" } },
      { part: "3", type: "message/rfc822", childNodes: [{ part: "3.1", type: "text/plain" }], envelope: { subject: "Fwd" } },
    ],
  } as never);
  assert.deepEqual(parts.text.map((p) => p.part), ["1.1.1"]);
  assert.deepEqual(parts.html.map((p) => p.part), ["1.1.2"]);
  assert.deepEqual(parts.attachments.map((a) => [a.part, a.name, a.inline]), [["1.2", "attachment.png", true], ["2", "notes.txt", false], ["3", "Fwd.eml", false]]);
});

test("text out of HTML", () => {
  assert.equal(htmlToText("<style>p{}</style><p>Hello&nbsp;&amp; <b>bye</b></p><ul><li>one<li>two</ul>&#233;"), "Hello & bye\n\n- one\n- two\né");
  assert.equal(makeSnippet("> quoted\nHi\u200c\u200c  there https://x.y/z ok"), "Hi there ok");
  assert.equal(searchable("Élodie <e.b@x.fr>"), "elodie e b x fr");
  assert.equal(bareSubject("RE: Fwd: Re[2]: Hello"), "Hello");
});
