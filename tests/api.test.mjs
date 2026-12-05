import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { ApiError, MaillyClient } from "../src/api.js";
import { AuthError, Session } from "../src/auth.js";
import { startMockApi } from "./fixtures/mock-api.mjs";

const clientFor = (api, key = "test-key") => new MaillyClient(new Session({
  apiUrl: api.url,
  env: { MAILLY_API_KEY: key, MAILLY_TUI_HOME: mkdtempSync(join(tmpdir(), "mly-api-")) },
}));

test("reads threads, a thread and bodies as text and HTML", async () => {
  const api = await startMockApi();
  try {
    const c = clientFor(api);
    const list = await c.threads();
    assert.deepEqual(list.threads.map((t) => t.thread_id), ["t1", "t2", "t3"]);
    const thread = await c.thread("t3");
    assert.equal(thread.messages.length, 2);
    const body = await c.content("m2", { stripQuotes: true });
    assert.match(body.content.html, /yourbank/);
    assert.doesNotMatch(body.content.html, /quoted/);
    assert.equal(api.log.at(-1).query.format, undefined);
    const ua = api.log.at(-1).headers["user-agent"];
    assert.match(ua, /^mailly-tui\//);
  } finally {
    await api.close();
  }
});

test("a reply carries an idempotency key, and retrying with it doesn't send twice", async () => {
  const api = await startMockApi();
  try {
    const c = clientFor(api);
    await c.reply("m1", { text: "Yes", cc: ["x@y.co"], replyAll: true }, "key-1");
    await c.reply("m1", { text: "Yes", cc: ["x@y.co"], replyAll: true }, "key-1");
    assert.equal(api.data.replies.length, 1);
    assert.deepEqual(api.data.replies[0], { anchor: "m1", key: "key-1", text: "Yes", cc: ["x@y.co"], reply_all: true });
  } finally {
    await api.close();
  }
});

test("approving a draft sends its revision and exact text; a changed draft is a 409", async () => {
  const api = await startMockApi();
  try {
    const c = clientFor(api);
    const d = api.data.drafts[0];
    await assert.rejects(c.approveDraft("d1", { revision: d.revision, text: "something else" }), (e) => e instanceof ApiError && e.status === 409);
    await c.approveDraft("d1", { revision: d.revision, text: d.text });
    assert.equal(d.status, "sent");
  } finally {
    await api.close();
  }
});

test("errors keep their status; a 401 asks to sign in", async () => {
  const api = await startMockApi({ failNext: { "GET /inbox/threads": 503 } });
  try {
    const err = await clientFor(api).threads().catch((e) => e);
    assert.ok(err instanceof ApiError && err.status === 503);
    const denied = await clientFor(api, "wrong").me().catch((e) => e);
    assert.ok(denied instanceof AuthError && denied.needsLogin);
  } finally {
    await api.close();
  }
});

test("new mail goes out as transactional with a comma-separated Cc", async () => {
  const api = await startMockApi();
  try {
    await clientFor(api).sendEmail({ from: "me@x.io", to: ["a@b.co"], cc: ["c@d.co", "e@f.co"], subject: "Hi", text: "Body" });
    assert.deepEqual(api.data.sent[0], { fromEmail: "me@x.io", to: ["a@b.co"], subject: "Hi", text: "Body", emailType: "transactional", cc: "c@d.co,e@f.co" });
  } finally {
    await api.close();
  }
});

test("editing a draft needs its current revision and returns the next one", async () => {
  const api = await startMockApi();
  try {
    const c = clientFor(api);
    const res = await c.editDraft("d1", { text: "Changed", revision: 1 });
    assert.equal(res.draft.revision, 2);
    await assert.rejects(c.editDraft("d1", { text: "Again", revision: 1 }), (e) => e instanceof ApiError && e.status === 409);
    await assert.rejects(c.discardDraft("d1", 1), (e) => e instanceof ApiError && e.status === 409);
    await c.discardDraft("d1", 2);
    assert.equal(api.data.drafts[0].status, "discarded");
  } finally {
    await api.close();
  }
});

test("spam is its own folder, and lists narrow to one address", async () => {
  const api = await startMockApi();
  try {
    const c = clientFor(api);
    const spam = await c.threads({ folder: "quarantine" });
    assert.deepEqual(spam.threads.map((t) => t.thread_id), ["t5"]);
    assert.equal(api.log.at(-1).query.folder, "quarantine");
    const held = await c.thread("t5", { folder: "quarantine" });
    assert.equal(held.messages[0].quarantine_reason, "Failed SPF and DMARC");
    await c.setThreadRead("t5", true, { folder: "quarantine" });
    assert.deepEqual(api.data.readState.at(-1), { thread: "t5", is_read: true, folder: "quarantine" });
    await c.threads({ addressId: "a1" });
    assert.equal(api.log.at(-1).query.address_id, "a1");
    assert.equal(api.log.at(-1).query.folder, undefined, "inbox is the default, not sent");
  } finally {
    await api.close();
  }
});

test("Unread is Mailly's own list, with the total on the first page", async () => {
  const api = await startMockApi();
  try {
    const c = clientFor(api);
    const all = await c.threads();
    assert.equal(all.unread_threads, 2);
    const unread = await c.threads({ unread: true });
    assert.deepEqual(unread.threads.map((t) => t.thread_id), ["t1", "t2"]);
    assert.equal(api.log.at(-1).query.unread, "true");
    await c.threads();
    assert.equal(api.log.at(-1).query.unread, undefined);
  } finally {
    await api.close();
  }
});
