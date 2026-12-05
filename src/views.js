// Pure renderer: state in, screen lines (and mouse hit rows) out. No I/O, so tests can draw every
// view at many sizes. Mail text arrives here already cleaned by model.js.
import { cells, clip, fit, padEnd, PLAIN, spread, wrap } from "./term.js";
import { collapseQuotes, formatBytes, formatFull, formatWhen } from "./model.js";

export const WIDE = 100;
export const VIEWS = [
  { key: "1", id: "inbox", label: "Inbox" },
  { key: "2", id: "thread", label: "Thread" },
  { key: "3", id: "drafts", label: "Drafts" },
];

const rule = (width, colors) => colors.border("─".repeat(Math.max(0, width)));

function header(state, width, colors) {
  const live = state.live === "live" ? colors.up("● live")
    : state.live === "offline" ? colors.down("○ offline")
      : colors.dim("○ connecting");
  const unread = state.threads.reduce((n, t) => n + (t.unread ? 1 : 0), 0);
  const drafts = state.drafts.length;
  const right = [
    unread ? colors.brandBold(`${unread} unread`) : colors.dim("0 unread"),
    drafts ? colors.warnBold(`${drafts} to review`) : colors.dim("0 to review"),
    live,
  ].join(colors.dim("  ·  "));
  const left = `${colors.brandBold(" Mailly")} ${colors.dim(state.me?.email || "")}`;
  const tabs = " " + VIEWS.map((v) => {
    const text = `${v.key} ${v.label}${v.id === "drafts" && drafts ? ` (${drafts})` : ""}`;
    return state.view === v.id || (v.id === "thread" && state.view === "inbox" && state.focus === "reader")
      ? colors.selected(colors.bold(` ${text} `))
      : colors.dim(` ${text} `);
  }).join(" ");
  const filter = [
    state.unreadOnly ? colors.warn("unread only") : "",
    state.query ? colors.warn(`search: ${fit(state.query, 24)}`) : "",
  ].filter(Boolean).join(colors.dim(" · "));
  return [spread(left, right + " ", width), spread(tabs, filter ? filter + " " : "", width)];
}

const HINTS = {
  inbox: "↑↓ move · Enter open · / search · u unread · c new · 3 drafts · r refresh · q quit",
  reader: "↑↓ scroll · a reply · A reply all · h hand to agent · m read/unread · z quotes · Esc back",
  thread: "↑↓ scroll · a reply · A reply all · h hand to agent · m read/unread · z quotes · Esc back",
  drafts: "↑↓ move · Enter review · y send · e edit · x discard · r refresh · Esc back",
  draft: "↑↓ scroll · y send · e edit · x discard · Esc back",
};

function footer(state, width, colors) {
  const toast = state.toast;
  if (toast) {
    const paint = toast.kind === "error" ? colors.down : toast.kind === "ok" ? colors.up : colors.warn;
    return " " + paint(fit(toast.text, width - 2));
  }
  const key = state.view === "inbox" && state.focus === "reader" ? "reader" : state.view;
  return " " + colors.dim(fit(HINTS[key] || "", width - 2));
}

// ---------------------------------------------------------------------------
// Inbox list

export function inboxRows(state) {
  return state.unreadOnly ? state.threads.filter((t) => t.unread) : state.threads;
}

function threadLine(t, width, colors, now) {
  const when = formatWhen(t.at, now);
  const mark = t.unread ? colors.brandBold("●") : " ";
  const fromW = Math.max(8, Math.min(22, Math.floor(width * 0.28)));
  const count = t.count > 1 ? colors.dim(` ${t.count}`) : "";
  const fromText = fit(t.from, fromW - cells(count.replace(/\x1b\[[0-9;]*m/g, "")));
  const from = padEnd((t.unread ? colors.bold(fromText) : fromText) + count, fromW);
  const clip2 = t.attachments ? colors.dim(" +file") : "";
  const subject = t.unread ? colors.bold(t.subject) : t.subject;
  const rest = `${subject}${t.snippet ? colors.dim(` — ${t.snippet}`) : ""}`;
  return spread(` ${mark} ${from} ${rest}`, `${clip2} ${colors.dim(when)} `, width);
}

function listWindow(count, selected, height) {
  if (count <= height) return 0;
  return Math.max(0, Math.min(selected - Math.floor(height / 2), count - height));
}

function renderInboxList(state, width, height, colors, top) {
  const rows = inboxRows(state);
  const lines = [];
  const hits = [];
  if (!rows.length) {
    const msg = state.loading ? "Loading your inbox…"
      : state.query ? "No conversations match this search."
        : state.unreadOnly ? "Nothing unread." : "No mail yet.";
    lines.push("", "  " + colors.dim(msg));
    while (lines.length < height) lines.push("");
    return { lines, hits };
  }
  const start = listWindow(rows.length, state.selected, height);
  for (let i = start; i < Math.min(rows.length, start + height); i++) {
    const line = threadLine(rows[i], width, colors, state.now);
    const focusedList = state.view === "inbox" && state.focus !== "reader";
    lines.push(i === state.selected ? (focusedList ? colors.selected(padEnd(line, width)) : colors.bold(line)) : line);
    hits.push({ y: top + lines.length - 1, index: i });
  }
  if (state.cursor && lines.length < height) lines.push("  " + colors.dim(state.loadingMore ? "Loading more…" : "↓ more"));
  while (lines.length < height) lines.push("");
  return { lines, hits };
}

// ---------------------------------------------------------------------------
// Thread reader

export function readerLines(thread, width, colors, { showQuotes = false, canSend = true } = {}) {
  if (!thread) return ["", "  " + colors.dim("Select a conversation.")];
  if (thread.error) return ["", "  " + colors.down(thread.error)];
  if (!thread.messages) return ["", "  " + colors.dim("Loading…")];
  const w = Math.max(10, width - 2);
  const out = [];
  const first = thread.messages[0];
  const subject = first?.subject || "(no subject)";
  for (const line of wrap(subject, w)) out.push(" " + colors.brandBold(line));
  out.push(" " + colors.dim(`${thread.messages.length} message${thread.messages.length === 1 ? "" : "s"}`));
  out.push(rule(width, colors));
  thread.messages.forEach((m, index) => {
    const who = m.outbound ? `${m.from} ${colors.dim("(you)")}` : m.from;
    out.push(" " + spread(m.unread ? colors.bold(colors.brand(who)) : colors.bold(who), colors.dim(formatFull(m.at)), w));
    for (const line of wrap(`To: ${m.to.join(", ")}`, w)) out.push(" " + colors.dim(line));
    if (m.cc.length) for (const line of wrap(`Cc: ${m.cc.join(", ")}`, w)) out.push(" " + colors.dim(line));
    if (m.subject && index > 0 && m.subject !== subject) out.push(" " + colors.dim(`Subject: ${fit(m.subject, w - 9)}`));
    if (m.attachments.length) {
      const list = m.attachments.map((a) => `${a.name}${a.size ? ` (${formatBytes(a.size)})` : ""}`).join(", ");
      for (const line of wrap(`Attachments: ${list}`, w)) out.push(" " + colors.dim(line));
    }
    out.push("");
    const body = thread.bodies?.get(m.id);
    let text = body ?? m.text ?? m.snippet;
    if (body === undefined && !m.text) text = m.snippet ? `${m.snippet}\n\n(loading…)` : "(loading…)";
    if (!showQuotes) text = collapseQuotes(text);
    for (const line of wrap(text || "(no text)", w)) {
      out.push(/^… \d+ quoted line/.test(line) || /^\s*>/.test(line) ? " " + colors.dim(line) : " " + line);
    }
    out.push("");
    out.push(rule(width, colors));
  });
  if (!canSend) out.push(" " + colors.warn("Your sign-in can't send mail. Run `mly login` and keep “send” checked."));
  return out;
}

function scrolled(lines, scroll, height) {
  const max = Math.max(0, lines.length - height);
  const top = Math.max(0, Math.min(scroll, max));
  const view = lines.slice(top, top + height);
  while (view.length < height) view.push("");
  return { view, top, max };
}

// ---------------------------------------------------------------------------
// Drafts

/** "To:      value", the value wrapped under itself. */
export function labeled(label, value, width) {
  const pad = 9;
  return wrap(value, Math.max(4, width - pad)).map((l, i) => (i ? " ".repeat(pad) : label.padEnd(pad)) + l);
}

function draftLine(d, width, colors, now) {
  const badge = d.status === "failed" ? colors.downBold("failed ")
    : d.status === "sending" ? colors.warn("sending ")
      : colors.warn("review ");
  const firstLine = d.text.split("\n").find((l) => l.trim()) || "";
  const who = fit(d.with ? `To ${d.with}` : "Reply", Math.max(8, Math.min(24, Math.floor(width * 0.28))));
  return spread(` ${badge}${padEnd(who, Math.max(8, Math.min(24, Math.floor(width * 0.28))))} ${d.subject}${colors.dim(` — ${firstLine}`)}`, `${colors.dim(formatWhen(d.at, now))} `, width);
}

function renderDraftList(state, width, height, colors, top) {
  const lines = [];
  const hits = [];
  if (!state.drafts.length) {
    lines.push("", "  " + colors.dim(state.draftsLoaded ? "No drafts waiting for you." : "Loading drafts…"));
    lines.push("", "  " + colors.dim("Reply drafts your agents save (Mailly MCP or CLI) show up here for you to send."));
    while (lines.length < height) lines.push("");
    return { lines, hits };
  }
  const start = listWindow(state.drafts.length, state.draftSelected, height);
  for (let i = start; i < Math.min(state.drafts.length, start + height); i++) {
    const line = draftLine(state.drafts[i], width, colors, state.now);
    lines.push(i === state.draftSelected ? colors.selected(padEnd(line, width)) : line);
    hits.push({ y: top + lines.length - 1, index: i });
  }
  while (lines.length < height) lines.push("");
  return { lines, hits };
}

export function draftDetailLines(d, route, width, colors) {
  const w = Math.max(10, width - 2);
  const out = [];
  out.push(" " + spread(colors.brandBold("Reply draft"), colors.dim(`revision ${d.revision} · ${d.status}`), w));
  if (d.error) for (const line of wrap(`Last attempt: ${d.error}`, w)) out.push(" " + colors.down(line));
  out.push(rule(width, colors));
  const field = (label, value) => labeled(label, value || colors.dim("(loading…)"), w).map((l) => " " + l);
  out.push(...field("From:", route?.from));
  out.push(...field("To:", route?.to));
  if (d.cc.length) out.push(...field("Cc:", d.cc.join(", ")));
  out.push(...field("Subject:", route?.subject || d.subject));
  out.push(rule(width, colors));
  for (const line of wrap(d.text || "(empty)", w)) out.push(" " + line);
  out.push(rule(width, colors));
  out.push(" " + colors.dim("This is the full text that will be sent."));
  return out;
}

// ---------------------------------------------------------------------------
// Modal

function modalBox(modal, width, colors) {
  const boxW = Math.min(width - 4, Math.max(40, Math.min(78, width - 8)));
  const inner = boxW - 4;
  const body = [];
  if (modal.type === "confirm") {
    for (const line of modal.lines || []) {
      if (line === "") body.push("");
      else if (typeof line === "object") body.push(...labeled(line.label, line.value, inner));
      else for (const part of wrap(line, inner)) body.push(part);
    }
  } else if (modal.type === "input") {
    body.push(colors.dim(modal.label || ""));
    body.push(colors.bold(fit(modal.value, inner - 1)) + colors.brand("▏"));
  } else if (modal.type === "choice") {
    if (modal.label) for (const part of wrap(modal.label, inner)) body.push(colors.dim(part));
    modal.options.forEach((o, i) => {
      const text = fit(o.label, inner - 2);
      body.push(i === modal.selected ? colors.selected(padEnd(`› ${text}`, inner)) : `  ${text}`);
    });
  }
  const maxBody = 30;
  const shown = body.length > maxBody ? [...body.slice(0, maxBody - 1), colors.dim(`… ${body.length - maxBody + 1} more lines`)] : body;
  const titleColor = modal.danger ? colors.downBold : colors.brandBold;
  const top = colors.border("╭─ ") + titleColor(fit(modal.title, boxW - 6)) + " " + colors.border("─".repeat(Math.max(0, boxW - 5 - cells(fit(modal.title, boxW - 6)))) + "╮");
  const lines = [top];
  for (const line of ["", ...shown, ""]) lines.push(colors.border("│ ") + padEnd(line, inner) + colors.border(" │"));
  if (modal.hint) lines.push(colors.border("│ ") + padEnd(colors.dim(fit(modal.hint, inner)), inner) + colors.border(" │"));
  lines.push(colors.border("╰" + "─".repeat(boxW - 2) + "╯"));
  return { lines, boxW };
}

function overlay(base, modal, width, height, colors) {
  const { lines, boxW } = modalBox(modal, width, colors);
  const left = Math.max(0, Math.floor((width - boxW) / 2));
  const topRow = Math.max(0, Math.floor((height - lines.length) / 2));
  const out = base.slice();
  lines.forEach((line, i) => {
    const row = topRow + i;
    if (row >= out.length) return;
    out[row] = " ".repeat(left) + line;
  });
  return out;
}

// ---------------------------------------------------------------------------
// Screens

export function renderSignIn(state, width, height, colors = PLAIN) {
  const lines = ["", `  ${colors.brandBold("Mailly")}`, ""];
  const say = (text, paint = (t) => t) => { for (const l of wrap(text, Math.max(10, width - 4))) lines.push("  " + paint(l)); };
  if (state.signIn?.status === "waiting") {
    say("Finish signing in in your browser.");
    say("If it didn't open, visit:", colors.dim);
    lines.push("  " + colors.brand(clip(state.signIn.url || "", Math.max(10, width - 4))));
    lines.push("");
    say("q quits.", colors.dim);
  } else {
    say("Sign in to read and send your Mailly mail from this terminal.");
    lines.push("");
    say("Press l to sign in with your browser. mailly-tui asks to read mail, change drafts and read state, and send mail; it never asks to manage your workspace.", colors.dim);
    lines.push("");
    say("No browser here (SSH)? Set MAILLY_API_KEY instead.", colors.dim);
    lines.push("");
    say("q quits.", colors.dim);
    if (state.signIn?.error) {
      lines.push("");
      say(state.signIn.error, colors.down);
    }
  }
  while (lines.length < height) lines.push("");
  return { lines: lines.slice(0, height).map((l) => clip(l, width)), hits: [] };
}

export function renderScreen(state, width, height, colors = PLAIN) {
  if (!state.signedIn) return renderSignIn(state, width, height, colors);
  const head = header(state, width, colors);
  const bodyH = Math.max(1, height - head.length - 1);
  const top = head.length;
  let body = [];
  let hits = [];
  const wide = width >= WIDE;
  const readerOpts = { showQuotes: state.showQuotes, canSend: state.canSend };

  if (state.view === "inbox" && wide) {
    const listW = Math.max(40, Math.floor(width * 0.42));
    const readerW = width - listW - 1;
    const list = renderInboxList(state, listW, bodyH, colors, top);
    const r = scrolled(readerLines(state.thread, readerW, colors, readerOpts), state.threadScroll, bodyH);
    state.threadScrollMax = r.max;
    hits = list.hits;
    body = list.lines.map((l, i) => padEnd(l, listW) + colors.border("│") + clip(r.view[i], readerW));
  } else if (state.view === "inbox") {
    const list = renderInboxList(state, width, bodyH, colors, top);
    body = list.lines;
    hits = list.hits;
  } else if (state.view === "thread") {
    const r = scrolled(readerLines(state.thread, width, colors, readerOpts), state.threadScroll, bodyH);
    state.threadScrollMax = r.max;
    body = r.view;
  } else if (state.view === "drafts" && wide && state.drafts.length) {
    const listW = Math.max(40, Math.floor(width * 0.42));
    const detailW = width - listW - 1;
    const list = renderDraftList(state, listW, bodyH, colors, top);
    const d = state.drafts[state.draftSelected];
    const r = scrolled(d ? draftDetailLines(d, state.draftRoutes.get(d.id), detailW, colors) : [], state.draftScroll, bodyH);
    state.draftScrollMax = r.max;
    hits = list.hits;
    body = list.lines.map((l, i) => padEnd(l, listW) + colors.border("│") + clip(r.view[i], detailW));
  } else if (state.view === "drafts") {
    const list = renderDraftList(state, width, bodyH, colors, top);
    body = list.lines;
    hits = list.hits;
  } else if (state.view === "draft") {
    const d = state.drafts[state.draftSelected];
    const r = scrolled(d ? draftDetailLines(d, state.draftRoutes.get(d.id), width, colors) : ["", "  " + colors.dim("This draft is gone.")], state.draftScroll, bodyH);
    state.draftScrollMax = r.max;
    body = r.view;
  }

  let lines = [...head, ...body.slice(0, bodyH), footer(state, width, colors)];
  if (state.modal) {
    lines = overlay(lines, state.modal, width, height, colors);
    hits = [];
  }
  return { lines: lines.slice(0, height).map((l) => clip(l, width)), hits };
}
