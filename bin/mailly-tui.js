#!/usr/bin/env node
// mailly-tui (also `mly`): the interactive inbox, plus a few subcommands for shells and agents.
// No subcommand can send mail; sending happens only in the interactive screen.
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { ApiError, MaillyClient } from "../src/api.js";
import { AuthError, credentialsPath, login, logout, Session } from "../src/auth.js";
import { runningCount, sendCommand } from "../src/control.js";
import { installRex, uninstallRex } from "../src/install.js";
import { draftRow, PENDING_DRAFT, threadRow } from "../src/model.js";

const packageRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const pkg = JSON.parse(readFileSync(resolve(packageRoot, "package.json"), "utf8"));

const EXIT = { ok: 0, error: 1, usage: 2, signedOut: 3, notRunning: 4 };

function help() {
  console.log(`mailly-tui ${pkg.version} — Mailly in your terminal (command: mly)

Usage:
  mly                      Open your inbox
  mly login                Sign in with your browser (OAuth; never asks to manage your workspace)
  mly logout               Sign out and revoke this terminal's access
  mly doctor               Show who you're signed in as and what this sign-in can do
  mly status [--json]      Unread conversations and drafts waiting for you
  mly drafts [--json]      Reply drafts waiting for you to send
  mly open <thread_id>     Show a conversation in the mly that's already running
  mly mcp                  MCP server that lets an agent look at and move around the running mly
                           (it can never send, discard, edit or hand off)
  mly rex install          Add Mailly actions to Rex (Cmd+Shift+P, type "Mailly")
  mly rex uninstall        Remove them

Options:
  --view drafts            Start on the drafts
  --thread <thread_id>     Start on a conversation
  --theme dark|light       Colors (default: follow the terminal)
  --no-auto-read           Don't mark a conversation read when you open it
  --api-url <url>          Another Mailly API (default https://api.mailly.site)
  -v, --version            Print the version
  -h, --help               Show this help

Environment:
  MAILLY_API_KEY           Use an API key instead of signing in (e.g. over SSH)
  MAILLY_TUI_HOME          Where the sign-in is kept (default ~/.config/mailly-tui)
  MLY_HANDOFF              What "h" types into your agent's pane; {thread_id} is replaced

Exit codes: 0 ok, 1 error, 2 usage, 3 not signed in, 4 no mailly-tui running (open).`);
}

function parseArgs(argv) {
  const positionals = [];
  const opts = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "-h" || arg === "--help") opts.help = true;
    else if (arg === "-v" || arg === "--version") opts.version = true;
    else if (arg === "--json") opts.json = true;
    else if (arg === "--no-auto-read") opts.noAutoRead = true;
    else if (arg === "--view" && argv[i + 1]) opts.view = argv[++i];
    else if (arg === "--thread" && argv[i + 1]) opts.thread = argv[++i];
    else if (arg === "--theme" && argv[i + 1]) opts.theme = argv[++i];
    else if (arg === "--api-url" && argv[i + 1]) opts.apiUrl = argv[++i];
    else if (arg.startsWith("-")) throw new UsageError(`Unknown option ${arg}`);
    else positionals.push(arg);
  }
  return { command: positionals[0] || "tui", rest: positionals.slice(1), opts };
}

class UsageError extends Error {}

function client(opts) {
  const session = new Session({ apiUrl: opts.apiUrl });
  if (!session.signedIn) throw new AuthError("Not signed in. Run `mly login`.", { needsLogin: true });
  return new MaillyClient(session);
}

async function status(opts) {
  const api = client(opts);
  const [threads, drafts] = await Promise.all([api.threads({ limit: 100 }), api.drafts()]);
  const unread = threads.threads.map(threadRow).filter((t) => t.unread);
  const pending = drafts.drafts.filter((d) => PENDING_DRAFT.has(d.status));
  if (opts.json) {
    console.log(JSON.stringify({
      unread_threads: unread.length,
      unread_threads_counted_in_latest: threads.threads.length,
      drafts_waiting: pending.length,
      running: runningCount() > 0,
    }, null, 2));
    return;
  }
  console.log(`${unread.length} unread conversation${unread.length === 1 ? "" : "s"} (of the latest ${threads.threads.length})`);
  console.log(`${pending.length} draft${pending.length === 1 ? "" : "s"} waiting for you`);
}

async function drafts(opts) {
  const api = client(opts);
  const res = await api.drafts();
  // review_url lets anyone with it send the draft without signing in: never print it.
  const list = res.drafts.filter((d) => PENDING_DRAFT.has(d.status)).map((d) => {
    const row = draftRow(d);
    return { id: row.id, thread_id: row.threadId, anchor_email_id: row.anchorId, revision: row.revision, status: row.status, cc: row.cc, text: row.text, updated_at: row.at };
  });
  if (opts.json) {
    console.log(JSON.stringify({ drafts: list }, null, 2));
    return;
  }
  if (!list.length) return console.log("No drafts waiting for you.");
  for (const d of list) {
    const first = d.text.split("\n").find((l) => l.trim()) || "";
    console.log(`${d.id}  ${d.status}  rev ${d.revision}  ${first.slice(0, 70)}`);
  }
  console.log("\nRead and send them in mailly-tui (run mly, then press 3).");
}

async function doctor(opts) {
  const session = new Session({ apiUrl: opts.apiUrl });
  console.log(`mailly-tui ${pkg.version}`);
  console.log(`api        ${session.apiUrl}`);
  if (!session.signedIn) {
    console.log("signed in  no  (run `mly login`, or set MAILLY_API_KEY)");
    process.exitCode = EXIT.signedOut;
    return;
  }
  console.log(`credential ${session.kind === "api_key" ? "MAILLY_API_KEY" : `OAuth (${credentialsPath()})`}`);
  const me = await new MaillyClient(session).me();
  console.log(`account    ${me.email}`);
  const scopes = me.scopes || [];
  const can = (s) => (scopes.includes(s) ? "yes" : "no");
  console.log(`read mail  ${can("mail:read")}`);
  console.log(`drafts     ${can("mail:draft")}  (edit and discard drafts, mark read)`);
  console.log(`send       ${can("mail:send")}`);
}

async function main() {
  let parsed;
  try {
    parsed = parseArgs(process.argv.slice(2));
  } catch (err) {
    console.error(`mly: ${err.message}\nRun \`mly --help\`.`);
    process.exitCode = EXIT.usage;
    return;
  }
  const { command, rest, opts } = parsed;
  if (opts.help || command === "help") return help();
  if (opts.version) return console.log(pkg.version);

  switch (command) {
    case "login": {
      const creds = await login({ apiUrl: opts.apiUrl });
      const me = await new MaillyClient(new Session({ apiUrl: creds.api_url })).me();
      console.log(`Signed in as ${me.email}.`);
      if (!(me.scopes || []).includes("mail:send")) console.log("This sign-in can't send mail; run `mly login` again and keep “send” checked to send from mly.");
      return;
    }
    case "logout": {
      const res = await logout();
      console.log(!res.existed ? "Not signed in." : res.revoked ? "Signed out; this terminal's access is revoked." : "Signed out (removed the saved sign-in).");
      return;
    }
    case "mcp": {
      // An MCP server on stdin/stdout for an agent to look at the mly running in a terminal.
      const { mlyAgentServer } = await import("../src/agent.js");
      mlyAgentServer().serve();
      return;
    }
    case "doctor":
      return doctor(opts);
    case "status":
      return status(opts);
    case "drafts":
      return drafts(opts);
    case "open": {
      const id = rest[0];
      if (!id) throw new UsageError("Usage: mly open <thread_id>");
      if (!runningCount()) {
        console.error("mailly-tui isn't running. Start it with `mly --thread " + id + "`.");
        process.exitCode = EXIT.notRunning;
        return;
      }
      sendCommand({ action: "open", thread_id: id });
      return;
    }
    case "rex": {
      if (rest[0] === "install") {
        const res = installRex({ packageRoot });
        console.log(`Added Mailly to ${res.file}. In Rex press Cmd+Shift+P and type "Mailly".`);
        return;
      }
      if (rest[0] === "uninstall") {
        const res = uninstallRex();
        console.log(res.removed ? `Removed Mailly from ${res.file}.` : `No Mailly block in ${res.file}.`);
        return;
      }
      throw new UsageError("Usage: mly rex install | mly rex uninstall");
    }
    case "tui": {
      if (!process.stdin.isTTY || !process.stdout.isTTY) {
        throw new UsageError("mly needs a terminal. For scripts, use `mly status --json` or `mly drafts --json`.");
      }
      const { runTui } = await import("../src/tui.js");
      const code = await runTui({
        theme: opts.theme,
        apiUrl: opts.apiUrl,
        noAutoRead: opts.noAutoRead,
        initialView: opts.view,
        initialThread: opts.thread,
      });
      process.exit(code || 0);
    }
    default:
      throw new UsageError(`Unknown command ${command}`);
  }
}

main().catch((err) => {
  console.error(`mly: ${err.message || err}`);
  process.exitCode = err instanceof UsageError ? EXIT.usage
    : err instanceof AuthError && err.needsLogin ? EXIT.signedOut
      : err instanceof ApiError ? EXIT.error : EXIT.error;
});
