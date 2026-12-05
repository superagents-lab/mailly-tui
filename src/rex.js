// The few Rex calls mailly-tui makes, only when it runs inside Rex (REX_BLOCK is set):
// listing the other panes in this window, and typing a hand-off line into one of them.
import { spawnSync } from "node:child_process";

export const inRex = (env = process.env) => Boolean(env.REX_BLOCK);

function rex(args, { input, run = spawnSync } = {}) {
  return run("rex", args, { encoding: "utf8", timeout: 10_000, input });
}

/** Other terminal panes in the same Rex window as this one. */
export function otherPanes({ env = process.env, run } = {}) {
  const self = env.REX_BLOCK;
  if (!self) return [];
  const res = rex(["block", "ls", "-s", self, "--json", "--short=false"], { run });
  if (res.error || res.status !== 0) return [];
  let blocks = [];
  try {
    blocks = JSON.parse(res.stdout).blocks || [];
  } catch {
    return [];
  }
  const mine = blocks.find((b) => b.block_id === self);
  return blocks.filter((b) => b.block_id !== self
    && b.placement === "placed"
    && String(b.flavor || "").includes("terminal")
    && (!mine || b.window_id === mine.window_id));
}

/** Types `text` into a pane without pressing Enter: the person adds to it and submits. */
export function typeInto(blockId, text, { run } = {}) {
  const res = rex(["send", "-b", blockId, text.replace(/[\r\n]+/g, " ")], { run });
  return !res.error && res.status === 0;
}

/** OSC 52: puts `text` on the clipboard in terminals that allow it. */
export function clipboardSequence(text) {
  return `\x1b]52;c;${Buffer.from(String(text), "utf8").toString("base64")}\x07`;
}
