// Demo mailboxes for development and screenshots: invented people, never synced with any server.
//   npm run seed    (the demo user is DEV_LOGIN_USER; running it again starts over)

import { DEV_LOGIN_USER } from "../src/config.ts";
import { migrate, sql } from "../src/db.ts";
import { htmlToText, makeSnippet } from "../src/mime.ts";
import { indexMessages } from "../src/sync.ts";

const user = DEV_LOGIN_USER ?? "demo";
await migrate();
await sql`INSERT INTO users (id, name) VALUES (${user}, 'Alex Martin') ON CONFLICT (id) DO UPDATE SET name = excluded.name`;
// Only the demo accounts: a real one connected while developing stays.
await sql`DELETE FROM accounts WHERE user_id = ${user} AND provider = 'demo'`;

const ACCOUNTS = [
  { key: "personal", email: "alex.martin@gmail.example", label: "Personal", color: "#4285f4", folders: ["Travel", "Receipts"] },
  { key: "work", email: "alex@northwind.example", label: "Northwind", color: "#33b679", folders: ["Clients", "Invoices"] },
  { key: "uni", email: "a.martin@outlook.example", label: "University", color: "#8e24aa", folders: ["Thesis"] },
];
const ROLES = [["INBOX", "INBOX", "inbox"], ["Sent", "Sent", "sent"], ["Archive", "Archive", "archive"], ["Junk", "Spam", "junk"], ["Trash", "Trash", "trash"]] as const;

const folder = new Map<string, string>();
const account = new Map<string, { id: string; email: string }>();
for (const [i, a] of ACCOUNTS.entries()) {
  const [{ id }] = await sql<{ id: string }[]>`
    INSERT INTO accounts (user_id, provider, email, name, label, color, position, status, synced_at, signature, encryption)
    VALUES (${user}, 'demo', ${a.email}, 'Alex Martin', ${a.label}, ${a.color}, ${i}, 'ok', now(), ${"Alex Martin"}, ${a.key === "uni" ? "TLS 1.3, P-384" : "TLS 1.3, X25519MLKEM768"}) RETURNING id`;
  account.set(a.key, { id, email: a.email });
  for (const [path, name, role] of [...ROLES, ...a.folders.map((f) => [f, f, null] as const)]) {
    const [f] = await sql<{ id: string }[]>`INSERT INTO folders (account_id, path, name, role) VALUES (${id}, ${path}, ${name}, ${role}) RETURNING id`;
    folder.set(`${a.key}/${role ?? path}`, f.id);
  }
}

interface Msg {
  from: [string, string] | "me";
  to?: [string, string][];
  cc?: [string, string][];
  hours: number;
  html: string;
  unread?: boolean;
  star?: boolean;
  files?: [string, string, number][];
  unsubscribe?: string;
}
let n = 0;
async function thread(key: string, where: string, subject: string, messages: Msg[]) {
  const a = account.get(key)!;
  const threadId = `${a.id}-demo${++n}`;
  const ids: string[] = [];
  const others = messages.flatMap((m) => (m.from === "me" ? [] : [m.from]));
  for (const [i, m] of messages.entries()) {
    const mine = m.from === "me";
    const from = m.from === "me" ? (["Alex Martin", a.email] as const) : m.from;
    const to = (m.to ?? (mine ? [others[0] ?? ["Camille Roy", "camille@harbor.example"]] : [["Alex Martin", a.email]])).map(([name, address]) => ({ name, address }));
    const text = htmlToText(m.html);
    const box = folder.get(`${key}/${mine ? "sent" : where}`)!;
    const parts = { text: [], html: [], attachments: (m.files ?? []).map(([name, type, size], j) => ({ part: String(j + 2), name, type, size, encoding: "base64", cid: "", inline: false })) };
    const [{ id }] = await sql<{ id: string }[]>`
      INSERT INTO messages ${sql({
        accountId: a.id, folderId: box, remoteFolderId: box, messageId: `<demo-${n}-${i}@mail.example>`, threadId, subject: i ? `Re: ${subject}` : subject,
        fromName: from[0], fromAddress: from[1], recipients: sql.json({ to, cc: (m.cc ?? []).map(([name, address]) => ({ name, address })), bcc: [], replyTo: [] } as never),
        date: new Date(Date.now() - m.hours * 3600_000), seen: !m.unread, flagged: !!m.star, parts: sql.json(parts as never), hasAttachments: !!m.files?.length,
        unsubscribe: m.unsubscribe ?? "", snippet: makeSnippet(text), bodyText: text, bodyHtml: m.html, bodyLoaded: true,
      } as never)} RETURNING id`;
    ids.push(id);
    if (!mine)
      await sql`INSERT INTO contacts (user_id, address, name, received, last_at) VALUES (${user}, ${from[1]}, ${from[0]}, 1, now()) ON CONFLICT (user_id, address) DO UPDATE SET received = contacts.received + 1`;
  }
  await indexMessages(ids);
}

const p = (...lines: string[]) => lines.map((l) => `<p>${l}</p>`).join("");
const CAMILLE: [string, string] = ["Camille Roy", "camille@harbor.example"];
const JONAS: [string, string] = ["Jonas Weber", "jonas.weber@northwind.example"];
const PRIYA: [string, string] = ["Priya Nair", "priya@northwind.example"];
const SAM: [string, string] = ["Sam Okafor", "sam.okafor@gmail.example"];
const PROF: [string, string] = ["Dr. Helen Marsh", "h.marsh@university.example"];

const newsletter = (brand: string, color: string, title: string, items: [string, string][]) => `
<body style="margin:0;background:#f4f4f2"><table width="100%" cellpadding="0" cellspacing="0" style="background:#f4f4f2"><tr><td align="center" style="padding:24px 12px">
<table width="560" cellpadding="0" cellspacing="0" style="background:#ffffff;border-radius:8px;font-family:Georgia,serif;color:#222">
<tr><td style="background:${color};color:#fff;padding:22px 28px;border-radius:8px 8px 0 0;font:700 20px Arial,sans-serif">${brand}</td></tr>
<tr><td style="padding:28px"><h1 style="font-size:26px;line-height:1.25;margin:0 0 18px">${title}</h1>
${items.map(([h, t]) => `<h2 style="font-size:17px;margin:18px 0 6px">${h}</h2><p style="margin:0;font-size:15px;line-height:1.6;color:#444">${t}</p>`).join("")}
<p style="margin:26px 0 0"><a href="https://example.com" style="background:${color};color:#fff;text-decoration:none;padding:10px 18px;border-radius:5px;font:600 14px Arial,sans-serif">Read online</a></p>
<img src="https://example.com/open.gif" width="1" height="1" alt=""></td></tr></table></td></tr></table></body>`;

await thread("work", "inbox", "Harbor redesign: final round", [
  { from: CAMILLE, hours: 27, html: p("Hi Alex,", "We went through the prototype with the whole team this morning, and everyone loves the new booking flow. Two things came up:", "1. The calendar on the ferry page feels a little cramped on phones.<br>2. Could the confirmation email use the same illustration as the home page?", "Do you think both could make it before the launch?", "Camille"), files: [["Feedback round 3.pdf", "application/pdf", 842_000]] },
  { from: "me", hours: 24, html: p("Hi Camille,", "That's great to hear, thank you! Yes to both: the calendar is a quick fix, and I'll export the illustration for the email today.", "I'll send you a new link tomorrow morning.", "Alex") },
  { from: CAMILLE, cc: [JONAS], hours: 0.4, unread: true, html: p("Perfect, thank you!", "I've attached the copy for the confirmation email, already approved by legal. Shall we keep <strong>Thursday at 10:00</strong> for the final review? Jonas can join too.", "Camille"), files: [["Confirmation email copy.docx", "application/vnd.openxmlformats-officedocument.wordprocessingml.document", 48_200], ["ferry-illustration.png", "image/png", 1_310_000]] },
]);
await thread("personal", "inbox", "Cabin weekend in February?", [
  { from: SAM, hours: 30, html: p("Hey!", "Mia found a cabin near the lake that fits eight of us, 13 to 15 February. It has a sauna and it's a ten-minute walk from the slopes.", "Are you in? We'd need to book before Friday.") },
  { from: "me", hours: 28, html: p("Count me in! I can take the car, there's room for three more and the skis.") },
  { from: SAM, hours: 1.6, unread: true, html: p("Amazing. I've booked it! 🎿", "That's 74 each. I'll make a list for the food, tell me if there's something you don't eat."), star: true },
]);
await thread("work", "inbox", "Q1 roadmap: your notes before Monday", [
  { from: PRIYA, to: [["Alex Martin", "alex@northwind.example"], JONAS], hours: 3.2, unread: true, html: p("Hi both,", "The draft of the roadmap is ready. Could you each add your estimates before Monday?") + "<ul><li>Search: Alex</li><li>Offline mode: Jonas</li><li>Billing migration: me</li></ul>" + p("Nothing needs to be exact, we'll go through it together.", "Priya") },
]);
await thread("uni", "inbox", "Comments on your second chapter", [
  { from: PROF, hours: 5.5, html: p("Dear Alex,", "I have read your second chapter with pleasure. The method is now much clearer, and the comparison in section 2.3 works well.", "My main remark concerns the sample: please explain why you left out the 2019 survey. My other comments are in the attached file.", "I am available on Wednesday afternoon if you would like to discuss it.", "Kind regards,<br>Helen Marsh"), files: [["Chapter 2 - annotated.pdf", "application/pdf", 2_460_000]], star: true },
]);
await thread("personal", "inbox", "Five quiet places to read about this winter", [
  { from: ["The Slow Traveller", "hello@slowtraveller.example"], hours: 7, unsubscribe: "https://example.com/unsubscribe", html: newsletter("The Slow Traveller", "#2f6f62", "Five quiet places for a winter weekend", [["A lighthouse in Brittany", "Three rooms, one stove and the best storm-watching window on the coast. The baker comes by on Saturdays."], ["The night train to Lapland", "Leave on Friday evening, wake up among white forests. We tell you which side of the train to pick."], ["A village without cars", "Forty houses, two inns and a sledge run that ends at the station."]]) },
]);
await thread("work", "inbox", "Invoice 2026-118 has been paid", [
  { from: ["Ledgerly", "billing@ledgerly.example"], hours: 9, html: p("Hello Alex,", "Harbor Ferries has paid invoice <strong>2026-118</strong> (4,200.00). The money should reach your account within two working days.", '<a href="https://example.com">View the invoice</a>'), files: [["invoice-2026-118.pdf", "application/pdf", 96_400]] },
]);
await thread("personal", "inbox", "Your parcel arrives tomorrow", [{ from: ["Parcelo", "no-reply@parcelo.example"], hours: 22, html: p("Good news! Your parcel will be delivered tomorrow between 9:00 and 12:00.", "Not at home? Leave it with a neighbour or pick another day in the app.") }]);
await thread("work", "inbox", "Offline mode: a first demo", [
  { from: JONAS, hours: 49, html: p("Hi Alex,", "I got offline mode to work on the notes screen. Changes are kept in a queue and sent when the connection comes back:") + "<pre>queue.push(change);\nif (navigator.onLine) await flush(queue);</pre>" + p("Want to see it after lunch?") },
  { from: "me", hours: 47.5, html: p("Very nice! Yes, let's say 14:00.") },
  { from: JONAS, hours: 47, html: p("See you then.") },
]);
await thread("uni", "inbox", "Library: two books due on Friday", [{ from: ["University Library", "library@university.example"], hours: 52, html: p("Dear reader,", "The following loans are due this Friday:") + "<ul><li>Survey Methodology, 2nd edition</li><li>The Craft of Research</li></ul>" + p("You can renew them once from your account.") }]);
await thread("personal", "inbox", "Dinner on Sunday", [{ from: ["Marie Martin", "marie.martin@gmail.example"], hours: 74, html: p("Hello darling,", "Are you coming on Sunday? Your brother will be there with the little ones. I'm making the lemon tart.", "Love,<br>Mum") }, { from: "me", hours: 73, html: p("Of course! I'll bring the bread and some cheese. See you on Sunday x") }]);
await thread("work", "inbox", "New sign-in to your account", [{ from: ["Cloudbase", "security@cloudbase.example"], hours: 98, html: p("We noticed a new sign-in from Firefox on Windows.", "If this was you, there's nothing to do. Otherwise, change your password right away.") }]);
await thread("uni", "inbox", "Seminar schedule for the spring term", [{ from: ["Graduate School", "graduate@university.example"], hours: 122, html: p("Dear students,", "The schedule of the spring seminars is out. The first one takes place on 14 January in room B204.") }]);

await thread("personal", "archive", "Your train tickets to Lyon", [{ from: ["RailGo", "tickets@railgo.example"], hours: 260, html: p("Thank you for your booking. Your tickets are attached."), files: [["tickets.pdf", "application/pdf", 182_000]] }]);
await thread("work", "Clients", "Contract signed", [{ from: CAMILLE, hours: 700, html: p("Hi Alex,", "Here is the signed contract. We're very happy to start this project with you!"), files: [["Contract - signed.pdf", "application/pdf", 512_000]], star: true }]);
await thread("personal", "Travel", "Your booking is confirmed", [{ from: ["Lakeside Cabins", "stay@lakeside.example"], hours: 27, html: p("Your cabin is booked from 13 to 15 February. Check-in starts at 16:00.") }]);
await thread("uni", "Thesis", "Survey data, cleaned", [{ from: ["Noor Haddad", "noor@university.example"], hours: 400, html: p("Here's the cleaned data. I removed the 42 incomplete answers."), files: [["survey-2025.csv", "text/csv", 1_900_000]] }]);
await thread("personal", "junk", "You have won!!!", [{ from: ["Prize Center", "winner@prizes.example"], hours: 12, unread: true, html: p("Congratulations! Click here to claim your prize.") }]);
await thread("work", "trash", "Webinar: last seats", [{ from: ["Growthly", "events@growthly.example"], hours: 60, html: p("Only a few seats are left for our webinar.") }]);
for (let i = 0; i < 40; i++) {
  await thread(["personal", "work", "uni"][i % 3], "archive", ["Weekly summary", "Meeting notes", "Course material", "Photos from the hike", "Release notes"][i % 5] + ` #${40 - i}`, [
    { from: [SAM, PRIYA, PROF, CAMILLE, JONAS][i % 5], hours: 200 + i * 19, html: p("Hi Alex,", "Here's what we talked about. Let me know if anything is missing.") },
  ]);
}
await sql`UPDATE contacts SET sent = 5 WHERE user_id = ${user} AND address = ANY(${[CAMILLE[1], JONAS[1], PRIYA[1], SAM[1]]})`;
console.log(`Demo mailboxes ready for "${user}".`);
await sql.end();
