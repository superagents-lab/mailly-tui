import assert from "node:assert/strict";
import { test } from "node:test";
import { draftRow, messageView, readableBody, threadRow } from "../src/model.js";
import { cells, palette, PLAIN, strip } from "../src/term.js";
import { renderScreen } from "../src/views.js";
import { fixtureData } from "./fixtures/mock-api.mjs";

function baseState() {
  const data = fixtureData();
  const byThread = new Map();
  for (const m of data.messages) byThread.set(m.thread_id, [...(byThread.get(m.thread_id) || []), m]);
  const threads = [...byThread.entries()].map(([id, list]) => threadRow({
    thread_id: id, message_count: list.length, unread_count: list.filter((m) => !m.is_read).length,
    last_received_at: list.at(-1).received_at, latest_message: list.at(-1),
  }));
  const raw = byThread.get("t2");
  const thread = { id: "t2", raw, messages: raw.map(messageView), bodies: new Map(raw.map((m) => [m.id, readableBody(m.markdown)])) };
  const drafts = data.drafts.filter((d) => d.status === "pending").map((d) => draftRow(d, new Map(threads.map((t) => [t.id, t]))));
  return {
    signedIn: true, me: { email: "me@example.com" }, canSend: true, canDraft: true,
    view: "inbox", focus: "list", threads, cursor: null, loading: false, query: "", unreadOnly: false, selected: 1,
    thread, threadScroll: 0, showQuotes: false, drafts, draftsLoaded: true, draftSelected: 0, draftScroll: 0,
    draftRoutes: new Map([["d1", { to: "ada@example.com", from: "me@example.com", subject: "Re: Question about the Pro plan" }]]),
    live: "live", toast: null, modal: null, now: Date.now(),
  };
}

const SIZES = [[20, 6], [40, 10], [60, 20], [80, 24], [99, 30], [100, 30], [160, 50], [240, 70]];
const VARIANTS = [
  {},
  { focus: "reader" },
  { view: "thread" },
  { view: "thread", showQuotes: true, threadScroll: 5 },
  { view: "drafts" },
  { view: "draft" },
  { unreadOnly: true },
  { threads: [], loading: true },
  { drafts: [], view: "drafts" },
  { toast: { text: "Sent to ada@example.com.", kind: "ok", until: Infinity } },
  { modal: { type: "confirm", title: "Send this reply?", lines: ["To: a@b.co", "", "Hello\nthere"], hint: "Enter send · e edit · Esc cancel" } },
  { modal: { type: "input", title: "Search", label: "Sender", value: "ada 你好" } },
  { modal: { type: "choice", title: "Hand to", options: [{ label: "claude" }, { label: "codex" }], selected: 1 } },
  { signedIn: false },
  { signedIn: false, signIn: { status: "waiting", url: "https://api.mailly.site/api/auth/oauth2/authorize?client_id=x" } },
];

for (const colorsName of ["plain", "color"]) {
  test(`every line fits its width, at every size (${colorsName})`, () => {
    const colors = colorsName === "plain" ? PLAIN : palette(true);
    for (const [w, h] of SIZES) {
      for (const variant of VARIANTS) {
        const state = { ...baseState(), ...variant };
        const { lines } = renderScreen(state, w, h, colors);
        assert.ok(lines.length <= h, `${w}x${h} ${JSON.stringify(variant).slice(0, 60)}: ${lines.length} lines`);
        for (const line of lines) {
          assert.ok(cells(line) <= w, `${w}x${h} ${JSON.stringify(variant).slice(0, 60)}: "${strip(line)}" is ${cells(line)} wide`);
        }
      }
    }
  });
}

test("hostile mail never puts its own escape sequences on screen", () => {
  for (const [w, h] of SIZES) {
    for (const variant of VARIANTS) {
      const { lines } = renderScreen({ ...baseState(), ...variant }, w, h, PLAIN);
      // PLAIN draws no colors; the only escape allowed is clip()'s own reset where it cuts a line.
      for (const line of lines) assert.ok(!/[\x00-\x1f\x7f-\x9f‮]/.test(line.replaceAll("\x1b[0m", "")), JSON.stringify(line));
    }
  }
});

test("the reader shows the real link target and collapses quotes", () => {
  const text = renderScreen({ ...baseState(), view: "thread" }, 120, 60, PLAIN).lines.join("\n");
  assert.match(text, /https:\/\/yourbank\.example\/login <https:\/\/evil\.example\/steal>/);
  assert.doesNotMatch(text, /earlier quoted line/);
  const shown = renderScreen({ ...baseState(), view: "thread", showQuotes: true, thread: { ...baseState().thread, bodies: new Map([["m2", "> earlier quoted line"]]) } }, 120, 60, PLAIN).lines.join("\n");
  assert.match(shown, /earlier quoted line/);
});

test("the draft view shows recipients and the full text", () => {
  const text = renderScreen({ ...baseState(), view: "draft" }, 80, 40, PLAIN).lines.join("\n");
  assert.match(text, /To:\s+ada@example\.com/);
  assert.match(text, /Yes, Pro includes price alerts\./);
  assert.match(text, /revision 1/);
});

test("mouse rows map to list items", () => {
  const { hits } = renderScreen(baseState(), 80, 24, PLAIN);
  assert.equal(hits[0].y, 2);
  assert.deepEqual(hits.map((h) => h.index), [0, 1, 2]);
});
