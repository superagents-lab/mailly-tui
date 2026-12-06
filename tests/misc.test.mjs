import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { register, runningCount, sendCommand, watchCommands } from "../src/control.js";
import { editorCommand, editText } from "../src/editor.js";
import { removeBlock, renderBlock, upsertBlock } from "../src/install.js";
import { otherPanes, typeInto } from "../src/rex.js";
import { createKeyReader } from "tui";
import { keyOf } from "../src/tui.js";

test("a running mly picks up `mly open` and nothing else", async () => {
  const env = { MAILLY_TUI_HOME: mkdtempSync(join(tmpdir(), "mly-ctl-")) };
  assert.equal(runningCount(env), 0);
  const unregister = register(env);
  assert.equal(runningCount(env), 1);
  const got = [];
  const stop = watchCommands((cmd) => got.push(cmd.thread_id), { env, intervalMs: 20 });
  sendCommand({ action: "open", thread_id: "t42" }, env);
  sendCommand({ action: "send", thread_id: "t1" }, env);
  await new Promise((r) => setTimeout(r, 120));
  stop();
  unregister();
  assert.deepEqual(got, ["t42"]);
  assert.equal(runningCount(env), 0);
});

test("editor command splits flags and the temp file is read back", () => {
  assert.deepEqual(editorCommand({ EDITOR: "code --wait" }), ["code", "--wait"]);
  assert.deepEqual(editorCommand({ VISUAL: '"/Applications/My Editor/bin/ed" -w', EDITOR: "vi" }), ["/Applications/My Editor/bin/ed", "-w"]);
  let seen;
  const out = editText("hello", {
    env: { EDITOR: "fake --flag" },
    run: (cmd, args) => {
      seen = [cmd, ...args.slice(0, -1)];
      return { status: 0 };
    },
  });
  assert.deepEqual(seen, ["fake", "--flag"]);
  assert.equal(out, "hello");
  assert.equal(editText("x", { env: { EDITOR: "fake" }, run: () => ({ status: 1 }) }), null);
});

test("Rex block is added, replaced and removed without touching the rest", () => {
  const block = renderBlock({ luaPath: "/p/lua/mailly.lua", bin: ["/n/node", "/p/bin/mailly-tui.js"] });
  const once = upsertBlock("-- mine\nrex.bind('x','y')\n", block);
  assert.match(once, /^-- mine\nrex\.bind\('x','y'\)\n\n-- >>> mailly-tui >>>/);
  assert.equal(upsertBlock(once, block), once);
  assert.equal(removeBlock(once).content, "-- mine\nrex.bind('x','y')\n");
});

test("hand-off lists only other terminal panes in this window and never presses Enter", () => {
  const blocks = [
    { block_id: "me", window_id: "w1", placement: "placed", flavor: "com.superlogical.terminal.shell", label: "Mailly" },
    { block_id: "agent", window_id: "w1", placement: "placed", flavor: "com.superlogical.terminal.shell", label: "claude" },
    { block_id: "other-window", window_id: "w2", placement: "placed", flavor: "com.superlogical.terminal.shell", label: "codex" },
    { block_id: "browser", window_id: "w1", placement: "placed", flavor: "com.superlogical.browser", label: "web" },
  ];
  const run = () => ({ status: 0, stdout: JSON.stringify({ blocks }) });
  assert.deepEqual(otherPanes({ env: { REX_BLOCK: "me" }, run }).map((b) => b.block_id), ["agent"]);
  assert.deepEqual(otherPanes({ env: {}, run }), []);
  let sent;
  typeInto("agent", "line one\nline two\r\n", { run: (cmd, args) => { sent = args; return { status: 0 }; } });
  assert.deepEqual(sent, ["send", "-b", "agent", "line one line two "]);
});

test("keys, wheel and clicks reach mly's handlers as it reads them", () => {
  const reader = createKeyReader();
  const read = (data) => reader.read(data).map(keyOf).map(({ name, text, x, y }) => ({ name, ...(text ? { text } : {}), ...(x != null ? { x, y } : {}) }));
  assert.deepEqual([...read("j"), ...read("\x1b[A"), ...read("\r"), ...read("\x03")], [{ name: "text", text: "j" }, { name: "up" }, { name: "enter" }, { name: "interrupt" }]);
  assert.deepEqual([...read("\x1b[<0;5;7M"), ...read("\x1b[<64;1;1M")], [{ name: "click", x: 4, y: 6 }, { name: "wheel-up", x: 0, y: 0 }]);
});

test("an Enter inside a paste never counts as pressing Enter", () => {
  const keys = createKeyReader().read("\x1b[200~looks fine\r\x1b[201~").map(keyOf);
  assert.ok(!keys.some((k) => k.name === "enter" && k.alone !== false), JSON.stringify(keys));
  const burst = createKeyReader().read("y\r").map(keyOf);
  assert.ok(burst.every((k) => k.alone === false), "keys that arrive together aren't presses of their own");
});

test("the Rex block points at Node's stable symlink, not a versioned directory", async () => {
  const { stablePath } = await import("../src/install.js");
  const { mkdtempSync, mkdirSync, writeFileSync, symlinkSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const root = mkdtempSync(tmpdir() + "/mly-node-");
  mkdirSync(`${root}/node/v22.1.0/lib/mailly-tui/lua`, { recursive: true });
  writeFileSync(`${root}/node/v22.1.0/lib/mailly-tui/lua/mailly.lua`, "");
  symlinkSync(`${root}/node/v22.1.0`, `${root}/node/current`);
  assert.equal(stablePath(`${root}/node/v22.1.0/lib/mailly-tui/lua/mailly.lua`), `${root}/node/current/lib/mailly-tui/lua/mailly.lua`);
  mkdirSync(`${root}/node/v20.0.0/lib`, { recursive: true });
  writeFileSync(`${root}/node/v20.0.0/lib/x`, "");
  assert.equal(stablePath(`${root}/node/v20.0.0/lib/x`), `${root}/node/v20.0.0/lib/x`, "current points elsewhere");
});
