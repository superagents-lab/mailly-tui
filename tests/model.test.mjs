import assert from "node:assert/strict";
import { test } from "node:test";
import { readableBody } from "../src/body.js";
import {
  collapseQuotes, composeTemplate, draftRow, formatWhen, messageView, parseCompose, parseReply,
  replyAnchor, replyRoute, replyTemplate, reSubject, threadRow,
} from "../src/model.js";
import { fixtureData } from "./fixtures/mock-api.mjs";

const ESC = /[\x1b\x07\x9b\x9d‮]/;

test("thread rows and message views carry no escape sequences from mail", () => {
  const { messages } = fixtureData();
  const evil = messages.find((m) => m.id === "m2");
  const row = threadRow({ thread_id: "t2", message_count: 1, unread_count: 1, last_received_at: evil.received_at, latest_message: evil });
  for (const v of Object.values(row)) assert.ok(!ESC.test(String(v)), String(v));
  const view = messageView(evil);
  assert.ok(!ESC.test(JSON.stringify(view)));
  assert.equal(view.subject, "Urgent invoicefdp.exe");
  assert.equal(view.text, "Pay now or else\nOverwritten");
  assert.equal(view.attachments[0].name, "invoicefdp.exe");
});

test("a body quoted in a reply is plain text, with links listed by number", () => {
  assert.equal(readableBody("Click [https://yourbank.example/login](https://evil.example/steal) now."),
    "Click https://yourbank.example/login[1] (goes to evil.example) now.\n\n[1] evil.example/steal");
  assert.equal(readableBody("mail [me@x.io](mailto:me@x.io) e\\-mail"), "mail me@x.io e-mail");
  assert.equal(readableBody("![Acme](https://x/y.png) hi\n\n> old"), "[image: Acme] hi\n\n│ old");
});

test("quotes collapse into one marker per run", () => {
  assert.equal(collapseQuotes("a\n> b\n> c\nd\n> e"), "a\n… 2 quoted lines (z shows them)\nd\n… 1 quoted line (z shows them)");
});

test("reply goes to the newest message someone else sent", () => {
  const { messages } = fixtureData();
  const t3 = messages.filter((m) => m.thread_id === "t3");
  const anchor = replyAnchor(t3);
  assert.equal(anchor.id, "m3");
  assert.deepEqual(replyRoute(anchor), { to: "xm@example.cn", from: "me@example.com", subject: "Re: 关于数据同步的问题" });
  assert.equal(replyRoute({ ...anchor, reply_to_address: "replies@example.cn" }).to, "replies@example.cn");
  // Only outbound mail in the thread: continue to whoever it went to.
  assert.deepEqual(replyRoute(t3[1]).to, "xm@example.cn");
  assert.equal(reSubject("RE: hi"), "RE: hi");
});

test("reply template round-trips; comments and the quote are left out", () => {
  const tpl = replyTemplate({ route: { to: "a@b.co", from: "me@x.io", subject: "Re: x" }, quoted: "old line\n> older" });
  const filled = tpl.replace("Cc: \n\n", "Cc: c@d.co, e@f.co\n\nThanks!\n");
  assert.deepEqual(parseReply(filled), { cc: ["c@d.co", "e@f.co"], text: "Thanks!", errors: [] });
  assert.equal(parseReply(tpl).text, "", "untouched template means cancel");
  assert.deepEqual(parseReply("Cc: nope\n\nhi").errors, ["Not an email address: nope"]);
  assert.equal(parseReply("Just text\nCc: not a header").text, "Just text\nCc: not a header");
});

test("compose template parses headers and checks them", () => {
  const tpl = composeTemplate({ from: "me@x.io" });
  assert.equal(parseCompose(tpl).text, "");
  const filled = tpl.replace("To: ", "To: a@b.co, c@d.co").replace("Subject: ", "Subject: Hello").replace(/\n\n$/, "\n\nBody here\n");
  const parsed = parseCompose(filled);
  assert.deepEqual({ ...parsed }, { from: "me@x.io", to: ["a@b.co", "c@d.co"], cc: [], subject: "Hello", text: "Body here", errors: [] });
  const bad = parseCompose("From: me@x.io\nTo: nobody\nSubject:\n\nhi");
  assert.deepEqual(bad.errors, ["Not an email address: nobody", "Subject is empty"]);
});

test("draft rows clean the agent's text but keep the raw draft to send", () => {
  const raw = { id: "d", thread_id: "t", anchor_email_id: "m", text: "hi\x1b[31m there", revision: 2, status: "pending", cc: ["a@b.co"] };
  const row = draftRow(raw, new Map([["t", { subject: "S", from: "Ada" }]]));
  assert.equal(row.text, "hi there");
  assert.equal(row.raw.text, raw.text);
  assert.equal(row.subject, "S");
});

test("formatWhen", () => {
  const now = new Date(2026, 11, 5, 15, 0).getTime();
  const at = (d) => Math.floor(d.getTime() / 1000);
  assert.equal(formatWhen(at(new Date(2026, 11, 5, 9, 7)), now), "09:07");
  assert.equal(formatWhen(at(new Date(2026, 11, 3, 9, 7)), now), "Thu");
  assert.equal(formatWhen(at(new Date(2026, 2, 4)), now), "Mar 4");
  assert.equal(formatWhen(at(new Date(2025, 2, 4)), now), "2025-03-04");
});
