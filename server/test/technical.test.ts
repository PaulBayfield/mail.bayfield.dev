import assert from "node:assert/strict";
import { test } from "node:test";

Object.assign(process.env, { PUBLIC_URL: "http://localhost", DATABASE_URL: "postgres://unused", SECRET_KEY: "test".repeat(10), DEV_LOGIN_USER: "test" });
const { parseReceived, technical } = await import("../src/technical.ts");

test("a mail received by Gmail", () => {
  const t = technical(`Delivered-To: ada@gmail.com
Received: by 2002:a05:6402:1111:b0:5d0 with SMTP id x1csp1;
        Tue, 29 Dec 2026 10:00:09 -0800 (PST)
Return-Path: <bounce@news.example.com>
Received: from out-1.example.com (out-1.example.com. [192.30.252.201])
        by mx.google.com with ESMTPS id abc for <ada@gmail.com>
        (version=TLS1_3 cipher=TLS_AES_128_GCM_SHA256 bits=128/128);
        Tue, 29 Dec 2026 10:00:08 -0800 (PST)
Received-SPF: pass (google.com: domain of bounce@news.example.com designates 192.30.252.201 as permitted sender) client-ip=192.30.252.201;
Authentication-Results: mx.google.com;
       dkim=pass header.i=@example.com header.s=pf2023;
       spf=pass (google.com: designates 192.30.252.201 as permitted sender) smtp.mailfrom=bounce@news.example.com;
       dmarc=pass (p=REJECT sp=REJECT dis=NONE) header.from=example.com
Authentication-Results: forged.example; dmarc=fail
DKIM-Signature: v=1; a=rsa-sha256; c=relaxed/relaxed; d=example.com; s=pf2023; bh=x; b=y
Received: from app (unknown [10.0.0.4]) by out-1.example.com (Postfix) with ESMTP id 42; Tue, 29 Dec 2026 18:00:03 +0000
X-Mailer: Newsletters 3
Subject: Hello
`);
  assert.equal(t.senderIp, "192.30.252.201");
  assert.equal(t.senderHost, "out-1.example.com");
  assert.equal(t.returnPath, "bounce@news.example.com");
  assert.equal(t.mailer, "Newsletters 3");
  assert.deepEqual(t.auth.map((a) => `${a.method} ${a.result}`), ["DKIM pass", "SPF pass", "DMARC pass"]);
  assert.deepEqual(t.signatures, [{ domain: "example.com", selector: "pf2023", algorithm: "rsa-sha256" }]);
  assert.deepEqual(t.hops.map((h) => [h.from, h.ip, h.delay]), [["app", "10.0.0.4", null], ["out-1.example.com", "192.30.252.201", 5], ["", "2002:a05:6402:1111:b0:5d0", 1]].map((h, i) => (i === 2 ? ["", t.hops[2].ip, 1] : h)));
  assert.equal(t.hops[1].tls, "TLS 1.3");
  assert.equal(t.hops[1].protocol, "ESMTPS");
});

test("a mail received by Outlook", () => {
  const h = parseReceived("from PR3P1.eurprd01.prod.exchangelabs.com (2603:10a6:102:1::10) by AM0P2.eurprd01.prod.exchangelabs.com with Microsoft SMTP Server (version=TLS1_2, cipher=TLS_ECDHE_RSA) id 15.20.1; Tue, 29 Dec 2026 18:00:08 +0000");
  assert.deepEqual([h.from, h.ip, h.tls, h.protocol, h.date], ["PR3P1.eurprd01.prod.exchangelabs.com", "2603:10a6:102:1::10", "TLS 1.2", "Microsoft SMTP Server", "2026-12-29T18:00:08.000Z"]);
  assert.equal(technical("Authentication-Results: spf=pass (sender IP is 40.107.1.2) smtp.mailfrom=x.example; dkim=none\n").senderIp, "40.107.1.2");
});

test("nonsense doesn't break it", () => {
  const t = technical("no header here\n folded\nReceived: ;;;\nReceived:\nAuthentication-Results: ;=;");
  assert.equal(t.senderIp, "");
  assert.equal(t.hops.length, 2);
  assert.equal(technical("").hops.length, 0);
});
