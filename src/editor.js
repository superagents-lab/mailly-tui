// Writing mail happens in the user's own editor ($VISUAL, then $EDITOR, then vi). The draft lives
// in a private temp file (0600) that is deleted as soon as the editor exits.
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export function editorCommand(env = process.env) {
  const raw = (env.VISUAL || env.EDITOR || (process.platform === "win32" ? "notepad" : "vi")).trim();
  // Editors are often set with flags ("code --wait", "subl -w"): split on spaces outside quotes.
  const parts = raw.match(/"[^"]*"|'[^']*'|\S+/g) || ["vi"];
  return parts.map((p) => p.replace(/^["']|["']$/g, ""));
}

/** Opens `initial` in the editor and resolves with the saved text, or null if the editor failed. */
export function editText(initial, { env = process.env, name = "mail.txt", run = spawnSync } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "mly-"));
  const file = join(dir, name);
  try {
    writeFileSync(file, initial, { mode: 0o600 });
    const [cmd, ...args] = editorCommand(env);
    const res = run(cmd, [...args, file], { stdio: "inherit" });
    if (res.error || (typeof res.status === "number" && res.status !== 0)) return null;
    return readFileSync(file, "utf8");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
