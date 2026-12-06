import assert from "node:assert/strict";
import { test } from "node:test";
import { createTestApp } from "tui";
import { createAgent } from "tui/agent";
import { agentAllow } from "../src/agent.js";
import { palette } from "../src/theme.js";
import { keyOf } from "../src/tui.js";
import { drawScreen } from "../src/views.js";

const signedIn = { signedIn: true, modal: null };
const allowIn = (state) => agentAllow({ getState: () => state, keyOf });
const press = (...args) => ({ ref: "", component: "", label: "", action: "press", args });
const on = (ref, action, ...args) => ({ ref, component: "", label: "", action, args });

test("an agent can look, move, mark read and open the link dialog; never send, discard, edit, reply or hand off", () => {
  const allow = allowIn(signedIn);
  for (const keys of [["j"], ["k"], ["down", "enter"], ["2"], ["/"], ["escape"], ["z"], ["space"], ["m"], ["o"]]) assert.equal(allow(press(...keys)), true, keys.join(" "));
  for (const keys of [["y"], ["x"], ["e"], ["a"], ["A"], ["c"], ["h"], ["q"], ["ctrl+c"], ["j", "y"]]) assert.equal(allow(press(...keys)), false, keys.join(" "));
  assert.equal(allow(on("", "type", "y")), false);
  assert.equal(allow(on("inbox", "select", "t1")), true);
  assert.equal(allow(on("reader", "scrollTo", "5")), true);
  assert.equal(allow(on("links", "press")), false);
});

test("an agent can show a draft but not ask to send it", () => {
  const allow = allowIn({ signedIn: true, modal: null, view: "drafts" });
  assert.equal(allow(on("drafts", "highlight", "d1")), true);
  assert.equal(allow(on("drafts", "select", "d1")), false);
  assert.equal(allow(press("enter")), false);
  assert.equal(allow(press("j")), true);
});

test("in a confirmation an agent can only cancel", () => {
  const allow = allowIn({ signedIn: true, modal: { type: "confirm", title: "Send this draft?" } });
  assert.equal(allow(press("enter")), false);
  assert.equal(allow(press("e")), false);
  assert.equal(allow(on("modal-keys", "press", "enter")), false);
  assert.equal(allow(press("escape")), true);
  assert.equal(allow(on("modal", "close")), true);
  const handOff = allowIn({ signedIn: true, modal: { type: "choice", title: "Hand this conversation to…" } });
  assert.equal(handOff(on("modal-choice", "select", "0")), false);
});

test("an agent can copy a link but not open it", () => {
  const allow = allowIn({ signedIn: true, modal: { type: "confirm", title: "Link 1", agentKeys: ["c"] } });
  assert.equal(allow(press("c")), true);
  assert.equal(allow(press("enter")), false);
  assert.equal(allow(press("escape")), true);
});

test("an agent can search and choose an address", () => {
  const allow = allowIn({ signedIn: true, modal: { type: "input", agent: true } });
  assert.equal(allow(on("", "type", "ada")), true);
  assert.equal(allow(press("enter")), true);
  assert.equal(allow(on("modal-input", "submit")), true);
  assert.equal(allowIn({ signedIn: true, modal: { type: "choice", agent: true } })(on("modal-choice", "select", "1")), true);
});

test("an agent can't sign in", () => {
  assert.equal(allowIn({ signedIn: false })(press("enter")), false);
});

test("a refused step doesn't run", () => {
  const calls = [];
  const ui = new Proxy({}, { get: (_, name) => (...args) => { calls.push(name); return true; } });
  const state = { signedIn: true, me: { email: "me@example.com" }, view: "drafts", focus: "list", threads: [], drafts: [], draftsLoaded: true, draftSelected: 0, draftScroll: 0, draftRoutes: new Map(), box: "inbox", query: "", live: "live", now: Date.now() };
  const colors = palette(true);
  const app = createTestApp({ columns: 100, rows: 30, theme: colors.theme, keys: (key) => { calls.push(`key ${key.text || key.name}`); return true; }, view: (frame) => drawScreen(frame, state, ui, colors) });
  const agent = createAgent(app, { allow: allowIn(state) });
  assert.ok(agent.snapshot().components.some((c) => c.ref === "lists"));
  const refused = agent.act({ steps: [{ ref: "", action: "press", args: ["y"] }] });
  assert.equal(refused.ok, false);
  assert.match(refused.error, /refused/);
  assert.ok(!calls.includes("key y"));
});
