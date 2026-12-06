import assert from "node:assert/strict";
import { test } from "node:test";
import { createTestApp } from "tui";
import { draftRow, messageView, threadRow } from "../src/model.js";
import { cleanText } from "../src/sanitize.js";
import { palette } from "../src/theme.js";
import { drawScreen, inboxRows } from "../src/views.js";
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

/** Handlers that record what the screen asked for. */
function recorder() {
  const calls = [];
  const ui = new Proxy({}, { get: (_, name) => (...args) => { calls.push([name, ...args]); return true; } });
  return { ui, calls };
}

/** The state drawn on a test terminal: its screen as text, cells and all. */
function show(state, columns, rows, { colors = palette(true), ui = recorder().ui } = {}) {
  const app = createTestApp({ columns, rows, mouse: true, theme: colors.theme, view: (frame) => drawScreen(frame, state, ui, colors) });
  app.settle();
  return app;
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

test("every view draws at every size, mail and all", () => {
  for (const [w, h] of SIZES) {
    for (const variant of VARIANTS) {
      const app = show({ ...baseState(), ...variant }, w, h);
      assert.equal(app.screen().length, h, `${w}x${h} ${JSON.stringify(variant).slice(0, 60)}`);
    }
  }
});

test("nothing from mail becomes a terminal hyperlink or an escape sequence", () => {
  for (const [w, h] of SIZES) {
    for (const variant of VARIANTS) {
      const app = show({ ...baseState(), ...variant }, w, h);
      for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) assert.equal(app.cell(x, y).link, "", `${w}x${h} ${JSON.stringify(variant).slice(0, 60)} (${x},${y})`);
      }
      for (const line of app.screen()) assert.ok(!/[\x00-\x1f\x7f-\x9f\u202e\u2061-\u2064]/.test(line), JSON.stringify(line));
    }
  }
});

test("the reader flags a link whose words name another site, and collapses quotes", () => {
  const state = { ...baseState(), view: "thread" };
  const text = show(state, 120, 60).screen().join("\n");
  assert.match(text, /https:\/\/yourbank\.example\/login\[1\] \(goes to evil\.example\)/);
  assert.equal(state.threadLinks.list[0], "https://evil.example/steal", "o and a click show the real address");
  assert.doesNotMatch(text, /earlier quoted line/);
  assert.match(text, /… 2 quoted lines/);
  const shown = show({ ...baseState(), view: "thread", showQuotes: true, thread: { ...baseState().thread, bodies: new Map([["m2", { markdown: "> earlier quoted line" }]]) } }, 120, 60).screen().join("\n");
  assert.match(shown, /earlier quoted line/);
});

test("the warning about where a link goes is in the warning color", () => {
  const colors = palette(true);
  const app = show({ ...baseState(), view: "thread" }, 120, 60, { colors });
  const at = app.find("(goes to evil.example)");
  assert.ok(at);
  assert.equal(app.cell(at.x + 1, at.y).fg, colors.warnBold.fg);
  assert.equal(app.cell(at.x + 1, at.y).bold, true);
});

test("the draft view shows recipients and the full text", () => {
  const text = show({ ...baseState(), view: "draft" }, 80, 40).screen().join("\n");
  assert.match(text, /To:\s+ada@example\.com/);
  assert.match(text, /Yes, Pro includes price alerts\./);
  assert.match(text, /revision 1/);
});

test("a click on a conversation in the list goes to its handler", () => {
  const { ui, calls } = recorder();
  const app = show(baseState(), 80, 24, { ui });
  const at = app.find("Re: 关于");
  app.click(at.x, at.y);
  assert.deepEqual(calls.filter(([n]) => n === "highlightThread" || n === "pressThread").map(([n, id, d]) => [n, id, d.source]), [
    ["highlightThread", "t3", "mouse"], ["pressThread", "t3", "mouse"],
  ]);
});

test("the wheel scrolls the list and leaves the highlight where it is", () => {
  const { ui, calls } = recorder();
  const state = baseState();
  state.threads = Array.from({ length: 30 }, (_, i) => ({ ...state.threads[0], id: `w${i}`, subject: `Wheel subject ${i}` }));
  state.cursor = "w0";
  const app = show(state, 80, 14, { ui });
  const first = app.find("Wheel subject 0");
  for (let i = 0; i < 3; i++) app.wheel(first.x, first.y, "down");
  assert.equal(app.find("Wheel subject 0"), null);
  assert.ok(app.find("Wheel subject 3"));
  assert.deepEqual(calls.filter(([n]) => n === "highlightThread"), []);
});

test("letter keys are mly's: the list's typeahead never takes them", () => {
  const { ui, calls } = recorder();
  const app = show(baseState(), 80, 24, { ui });
  for (const ch of "amxyz") app.press(ch);
  assert.deepEqual(calls.filter(([n]) => n === "highlightThread"), []);
});

test("the selected conversation stays marked while the mail beside it has the keys", () => {
  const colors = palette(true);
  const rowBg = (focus) => {
    const state = { ...baseState(), focus };
    const app = show(state, 140, 30, { colors });
    const at = app.find("Mallory");
    return app.cell(at.x, at.y).bg;
  };
  assert.equal(rowBg("list"), colors.wash.bg);
  assert.equal(rowBg("reader"), colors.idleWash.bg);
});

test("a message's sender sits on a shaded card; the bars are shaded; nothing shows before the body", () => {
  const colors = palette(true);
  const s = { ...baseState(), focus: "reader" };
  const app = show(s, 140, 30, { colors });
  const screen = app.screen();
  const cardRow = screen.findIndex((l, y) => y > 2 && l.slice(60).includes("Mallory"));
  assert.ok(cardRow > 0);
  assert.equal(app.cell(139 - 2, cardRow).bg, colors.card.bg, "card");
  assert.equal(app.cell(139, 0).bg, colors.bar.bg, "top bar");
  assert.equal(app.cell(139, 29).bg, colors.bar.bg, "hint bar");
  const loading = show({ ...s, thread: { ...s.thread, bodies: new Map() } }, 140, 30).screen().join("\n");
  assert.doesNotMatch(loading, /Click/);
  assert.match(loading, /│ {3}Loading…/);
});

test("the tabs are the lists, counted, and a click on one opens it", () => {
  const { ui, calls } = recorder();
  const s = { ...baseState(), drafts: [{}, {}], unreadCount: 2, unreadMore: true };
  const app = show(s, 140, 30, { ui });
  const lines = app.screen();
  assert.match(lines[1], /1 Inbox {2}2 Unread 2\+ {2}3 Drafts 2 {2}4 Spam/);
  assert.match(lines[1], /To: all addresses ▾$/);
  const spam = app.find("4 Spam");
  app.click(spam.x, spam.y);
  const picker = app.find("To: all addresses");
  app.click(picker.x, picker.y);
  assert.deepEqual(calls.filter(([n]) => n === "showTab" || n === "chooseAddress").map(([n, v]) => [n, v ?? null]), [["showTab", "spam"], ["chooseAddress", null]]);
  const narrowed = show({ ...s, address: { id: "a2", label: "sales@example.com" } }, 140, 30).screen();
  assert.match(narrowed[1], /To: sales@example\.com ▾/);
});

test("mail held as spam says so on its card", () => {
  const raw = [{ ...fixtureData().messages.find((m) => m.id === "m5") }];
  const s = { ...baseState(), box: "spam", focus: "reader", thread: { id: "t5", raw, messages: raw.map(messageView), bodies: new Map([["m5", { text: "Claim it now" }]]) } };
  const text = show(s, 140, 30).screen().join("\n");
  assert.match(text, /Held as spam: Failed SPF and DMARC\. Release it in Mailly to reply\./);
});

test("Unread from Mailly is shown as it came; from an older server it's filtered here", () => {
  const s = { ...baseState(), box: "unread" };
  const read = s.threads.filter((t) => !t.unread).length;
  assert.ok(read > 0);
  assert.equal(inboxRows({ ...s, serverUnread: true }).length, s.threads.length);
  assert.equal(inboxRows({ ...s, serverUnread: false }).length, s.threads.length - read);
});

test("a click on a link in the mail asks to show where it goes", () => {
  const raw = [{ ...fixtureData().messages.find((m) => m.id === "m1") }];
  const { ui, calls } = recorder();
  const s = { ...baseState(), focus: "reader", thread: { id: "t1", raw, messages: raw.map(messageView), bodies: new Map([["m1", { markdown: raw[0].markdown }]]) } };
  const app = show(s, 140, 30, { ui });
  assert.equal(s.linkHits.length, 1);
  const lines = app.screen();
  const hit = s.linkHits[0];
  assert.equal([...lines[hit.y]].join("").slice(hit.x0, hit.x1), "our pricing[1]");
  assert.doesNotMatch(lines.join("\n"), /example\.com\/pricing/, "no list of addresses under the mail");
  app.click(hit.x0 + 2, hit.y);
  assert.deepEqual(calls.filter(([n]) => n === "pressLink"), [["pressLink", 1]]);
  assert.equal(s.threadLinks.list[0], "https://example.com/pricing");
});

test("a warning in a confirmation is shown in its own color, and its keys go to the dialog", () => {
  const colors = palette(true);
  const { ui, calls } = recorder();
  const app = show({ ...baseState(), modal: { type: "confirm", title: "Link 1 goes somewhere else", danger: true, lines: [{ warn: "Careful: the link's text says a.example, but it goes to b.example." }, "", { label: "Site:", value: "b.example" }] } }, 120, 30, { colors, ui });
  const at = app.find("Careful");
  assert.ok(at);
  assert.equal(app.cell(at.x, at.y).fg, colors.warnBold.fg);
  app.press("enter");
  app.press("c");
  assert.deepEqual(calls.filter(([n]) => n === "modalKey").map(([, k]) => k.name === "char" ? k.text : k.name), ["enter", "c"]);
});
