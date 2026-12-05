// `mly open <thread>` from a shell (or an agent) shows a conversation in the mly already running.
// Each running mly registers itself in <home>/running/<pid>; a command is a small JSON file in
// <home>/control/ that every running mly acts on once; command files expire after ten seconds.
// Commands can only navigate: nothing here can send mail.
import { mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { join } from "node:path";
import { homeDir } from "./auth.js";

const runningDir = (env) => join(homeDir(env), "running");
const controlDir = (env) => join(homeDir(env), "control");
const COMMAND_TTL_MS = 10_000;

function alive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err.code === "EPERM";
  }
}

export function register(env = process.env) {
  const dir = runningDir(env);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const file = join(dir, String(process.pid));
  writeFileSync(file, String(Date.now()), { mode: 0o600 });
  return () => rmSync(file, { force: true });
}

export function runningCount(env = process.env) {
  let names = [];
  try {
    names = readdirSync(runningDir(env));
  } catch {
    return 0;
  }
  let count = 0;
  for (const name of names) {
    const pid = Number(name);
    if (Number.isInteger(pid) && alive(pid)) count++;
    else rmSync(join(runningDir(env), name), { force: true });
  }
  return count;
}

export function sendCommand(command, env = process.env) {
  const dir = controlDir(env);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const file = join(dir, `${Date.now()}-${process.pid}-${randomBytes(4).toString("hex")}.json`);
  writeFileSync(file, JSON.stringify({ ...command, at: Date.now() }), { mode: 0o600 });
  return file;
}

/** Calls `onCommand` for each fresh command once. Returns a stop function. */
export function watchCommands(onCommand, { env = process.env, intervalMs = 500 } = {}) {
  const dir = controlDir(env);
  const seen = new Set();
  const started = Date.now();
  const tick = () => {
    let names = [];
    try {
      names = readdirSync(dir).filter((n) => n.endsWith(".json")).sort();
    } catch {
      return;
    }
    for (const name of names) {
      const file = join(dir, name);
      let mtime = 0;
      try {
        mtime = statSync(file).mtimeMs;
      } catch {
        continue;
      }
      if (Date.now() - mtime > COMMAND_TTL_MS) {
        rmSync(file, { force: true });
        continue;
      }
      if (seen.has(name) || mtime < started - 1000) continue;
      seen.add(name);
      try {
        const cmd = JSON.parse(readFileSync(file, "utf8"));
        if (cmd.action === "open" && typeof cmd.thread_id === "string" && cmd.thread_id.length <= 200) onCommand(cmd);
      } catch {}
    }
  };
  const timer = setInterval(tick, intervalMs);
  timer.unref?.();
  return () => clearInterval(timer);
}
