// Installs and removes the mailly-tui block in Rex's init.lua.
// Only touches lines between `-- >>> mailly-tui >>>` and `-- <<< mailly-tui <<<`.
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { homedir } from "node:os";

export const START = "-- >>> mailly-tui >>>";
export const END = "-- <<< mailly-tui <<<";

export function configPath(env = process.env) {
  if (env.REX_CONFIG) return env.REX_CONFIG;
  const xdg = env.XDG_CONFIG_HOME || join(homedir(), ".config");
  return join(xdg, "rex", "init.lua");
}

function luaQuote(value) {
  return `"${String(value).replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
}

/**
 * Prefers a version manager's stable symlink (…/node/current/…) over the versioned directory it
 * points to, so the Rex block keeps working after Node is upgraded. Used for both node and the
 * package, since a global install lives under the same versioned directory.
 */
export function stablePath(path) {
  const m = /^(.+\/node)\/([^/]+)(\/.+)$/.exec(path);
  if (m && m[2] !== "current") {
    const candidate = `${m[1]}/current${m[3]}`;
    try {
      if (existsSync(candidate) && realpathSync(candidate) === realpathSync(path)) return candidate;
    } catch {}
  }
  return path;
}
export const stableNodePath = (execPath = process.execPath) => stablePath(execPath);

export function renderBlock({ luaPath, bin }) {
  const binLua = `{ ${bin.map(luaQuote).join(", ")} }`;
  return [
    START,
    "-- Managed by `mailly-tui rex install`; `mailly-tui rex uninstall` removes it.",
    `dofile(${luaQuote(luaPath)}).setup({ bin = ${binLua} })`,
    END,
  ].join("\n");
}

export function upsertBlock(source, block) {
  const text = source || "";
  const startIdx = text.indexOf(START);
  const endIdx = text.indexOf(END);
  if (startIdx >= 0 && endIdx > startIdx) {
    const before = text.slice(0, startIdx);
    const after = text.slice(endIdx + END.length);
    return `${before}${block}${after}`;
  }
  const trimmed = text.replace(/\s+$/, "");
  return trimmed ? `${trimmed}\n\n${block}\n` : `${block}\n`;
}

export function removeBlock(source) {
  const text = source || "";
  const startIdx = text.indexOf(START);
  const endIdx = text.indexOf(END);
  if (startIdx < 0 || endIdx <= startIdx) return { content: text, removed: false };
  const before = text.slice(0, startIdx).replace(/\n+$/, "");
  const after = text.slice(endIdx + END.length).replace(/^\n+/, "");
  const merged = before && after ? `${before}\n\n${after}\n` : before ? `${before}\n` : after ? `${after}\n` : "";
  return { content: merged, removed: true };
}

function runRex(args) {
  return spawnSync("rex", args, { encoding: "utf8", timeout: 15_000 });
}

export function installRex({ packageRoot, env = process.env } = {}) {
  const luaPath = stablePath(resolve(packageRoot, "lua", "mailly.lua"));
  const entryPath = stablePath(resolve(packageRoot, "bin", "mailly-tui.js"));
  const bin = [stableNodePath(), entryPath];
  const file = configPath(env);
  const existed = existsSync(file);
  const previous = existed ? readFileSync(file, "utf8") : "";

  mkdirSync(dirname(file), { recursive: true });
  const next = upsertBlock(previous, renderBlock({ luaPath, bin }));
  writeFileSync(file, next, "utf8");

  const check = runRex(["config", "check"]);
  if (check.error) {
    writeFileSync(file, previous, "utf8");
    throw new Error(`Could not run \`rex config check\`: ${check.error.message}`);
  }
  if (check.status !== 0) {
    writeFileSync(file, previous, "utf8");
    const detail = (check.stderr || check.stdout || "").trim();
    throw new Error(`\`rex config check\` failed (reverted ${file}): ${detail}`);
  }

  runRex(["config", "reload"]);
  return { file, luaPath, bin };
}

export function uninstallRex({ env = process.env } = {}) {
  const file = configPath(env);
  if (!existsSync(file)) return { file, removed: false };
  const previous = readFileSync(file, "utf8");
  const { content, removed } = removeBlock(previous);
  if (!removed) return { file, removed: false };

  writeFileSync(file, content, "utf8");
  const check = runRex(["config", "check"]);
  if (check.status !== 0) {
    writeFileSync(file, previous, "utf8");
    throw new Error(`\`rex config check\` failed after uninstall (reverted ${file})`);
  }
  runRex(["config", "reload"]);
  return { file, removed: true };
}
