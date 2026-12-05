import assert from "node:assert/strict";
import { test } from "node:test";
import { draftRow, messageView, threadRow } from "../src/model.js";
import { cleanText } from "../src/sanitize.js";
import { cells, palette, PLAIN, strip } from "../src/term.js";
import { inboxRows, renderScreen } from "../src/views.js";
import { fixtureData } from "./fixtures/mock-api.mjs";

function baseState() {
  const data = fixtureData();
  const byThread = new Map();
  for (const m of data.messages.filter((x) => !x.folder)) byThread.set(m.thread_id, [...(byThread.get(m.thread_id) || []), m]);
  const threads = [...byThread.entries()].map(([id, list]) => threadRow({
    thread_id: id, message_count: list.length, unread_count: list.filter((m) => !m.is_read).length,
    last_received_at: list.at(-1).received_at, latest_message: list.at(-1),
  }));
  const raw = byThread.get("t2");
  const thread = { id: "t2", raw, messages: raw.map(messageView), bodies: new Map(raw.map((m) => [m.id, { markdown: cleanText(m.markdown) }])) };
  const drafts = data.drafts.filter((d) => d.status === "pending").map((d) => draftRow(d, new Map(threads.map((t) => [t.id, t]))));
  return {
    signedIn: true, me: { email: "me@example.com" }, canSend: true, canDraft: true,
    view: "inbox", focus: "list", threads, cursor: null, loading: false, query: "", box: "inbox", selected: 1,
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
  { box: "unread" },
  { box: "spam" },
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

test("the reader flags a link whose words name another site, and collapses quotes", () => {
  const state = { ...baseState(), view: "thread" };
  const text = renderScreen(state, 120, 60, PLAIN).lines.join("\n");
  assert.match(text, /https:\/\/yourbank\.example\/login\[1\] \(goes to evil\.example\)/);
  assert.equal(state.threadLinks.list[0], "https://evil.example/steal", "o and a click show the real address");
  assert.doesNotMatch(text, /earlier quoted line/);
  assert.match(text, /… 2 quoted lines/);
  const shown = renderScreen({ ...baseState(), view: "thread", showQuotes: true, thread: { ...baseState().thread, bodies: new Map([["m2", { markdown: "> earlier quoted line" }]]) } }, 120, 60, PLAIN).lines.join("\n");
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

test("a list scrolled with the wheel stays put and keeps its selection", () => {
  const state = baseState();
  const many = Array.from({ length: 40 }, (_, i) => ({ ...state.threads[0], id: `t${i}`, subject: `Subject ${i}` }));
  const s = { ...state, threads: many, selected: 0, listTop: 20 };
  const { lines, hits } = renderScreen(s, 80, 12, PLAIN);
  assert.equal(hits[0].index, 20);
  assert.ok(!lines.join("\n").includes("Subject 0 "));
  assert.equal(s.selected, 0);
  assert.deepEqual(s.listViews.inbox, { start: 20, max: 31 });
  renderScreen({ ...s, listTop: 99 }, 80, 12, PLAIN);
  const pinned = { ...s, listTop: 99 };
  renderScreen(pinned, 80, 12, PLAIN);
  assert.equal(pinned.listViews.inbox.start, 31, "clamped to the end");
});

test("the selected conversation stays marked while the mail beside it has the keys", () => {
  const colors = palette(true);
  const rowOf = (focus) => renderScreen({ ...baseState(), focus }, 140, 30, colors).lines.find((l) => strip(l).includes("Mallory"));
  assert.match(rowOf("list"), /\x1b\[48;2;27;42;61m/);
  assert.match(rowOf("reader"), /\x1b\[48;2;38;42;50m/);
});

test("a message's sender sits on a shaded card and its text is indented under it; nothing shows before the body", () => {
  const colors = palette(true);
  const s = { ...baseState(), focus: "reader" };
  const lines = renderScreen(s, 140, 30, colors).lines;
  assert.ok(lines.some((l) => /\x1b\[48;2;24;29;37m/.test(l) && strip(l).includes("Mallory")), "card");
  assert.match(lines[0], /\x1b\[48;2;33;38;46m/, "top bar");
  assert.match(lines.at(-1), /\x1b\[48;2;33;38;46m/, "hint bar");
  const loading = renderScreen({ ...s, thread: { ...s.thread, bodies: new Map() } }, 140, 30, PLAIN).lines.join("\n");
  assert.doesNotMatch(loading, /Pay now/);
  assert.match(loading, /│ {3}Loading…/);
});

test("the tabs are the lists, counted, and know where they are on screen", () => {
  const s = { ...baseState(), drafts: [{}, {}], unreadCount: 2, unreadMore: true };
  const lines = renderScreen(s, 140, 30, PLAIN).lines;
  assert.match(lines[1], /1 Inbox {3}2 Unread 2\+ {3}3 Drafts 2 {3}4 Spam/);
  assert.match(lines[1], /To: all addresses ▾ $/);
  assert.doesNotMatch(lines[0], /unread|to review/);
  const spam = s.tabHits.find((h) => h.tab === "spam");
  assert.equal(lines[1].slice(spam.x0, spam.x1), " 4 Spam ");
  const picker = s.tabHits.find((h) => h.address);
  assert.equal(lines[1].slice(picker.x0, picker.x1), "To: all addresses ▾");
  const narrowed = renderScreen({ ...s, address: { id: "a2", label: "sales@example.com" } }, 140, 30, PLAIN).lines;
  assert.match(narrowed[1], /To: sales@example\.com ▾/);
});

test("mail held as spam says so on its card", () => {
  const raw = [{ ...fixtureData().messages.find((m) => m.id === "m5") }];
  const s = { ...baseState(), box: "spam", focus: "reader", thread: { id: "t5", raw, messages: raw.map(messageView), bodies: new Map([["m5", { text: "Claim it now" }]]) } };
  const text = renderScreen(s, 140, 30, PLAIN).lines.join("\n");
  assert.match(text, /Held as spam: Failed SPF and DMARC\. Release it in Mailly to reply\./);
});

test("Unread from Mailly is shown as it came; from an older server it's filtered here", () => {
  const s = { ...baseState(), box: "unread" };
  const read = s.threads.filter((t) => !t.unread).length;
  assert.ok(read > 0);
  assert.equal(inboxRows({ ...s, serverUnread: true }).length, s.threads.length);
  assert.equal(inboxRows({ ...s, serverUnread: false }).length, s.threads.length - read);
});

test("links in the reader are clickable where they are on screen", () => {
  const raw = [{ ...fixtureData().messages.find((m) => m.id === "m1") }];
  const s = { ...baseState(), focus: "reader", thread: { id: "t1", raw, messages: raw.map(messageView), bodies: new Map([["m1", { markdown: raw[0].markdown }]]) } };
  const { lines } = renderScreen(s, 140, 30, PLAIN);
  assert.equal(s.linkHits.length, 1);
  for (const h of s.linkHits) assert.equal(lines[h.y].slice(h.x0, h.x1), "our pricing[1]");
  assert.doesNotMatch(lines.join("\n"), /example\.com\/pricing|Links \(/, "no list of addresses under the mail");
  assert.equal(s.threadLinks.list[s.linkHits[0].n - 1], "https://example.com/pricing");
});

test("a warning in a confirmation is shown in its own color", () => {
  const colors = palette(true);
  const text = renderScreen({ ...baseState(), modal: { type: "confirm", title: "Link 1 goes somewhere else", danger: true, lines: [{ warn: "Careful: the link's text says a.example, but it goes to b.example." }, "", { label: "Site:", value: "b.example" }] } }, 120, 30, colors).lines.join("\n");
  assert.match(strip(text), /Careful: the link's text says a\.example, but it goes to b\.example\./);
  assert.match(text, /\x1b\[1;38;2;240;176;74mCareful/);
});
