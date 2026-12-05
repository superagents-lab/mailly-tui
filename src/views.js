// Pure renderer: state in, screen lines (and mouse hit rows) out. No I/O, so tests can draw every
// view at many sizes. Mail text arrives here already cleaned by model.js.
import { cells, clip, fit, padEnd, PLAIN, spread, wrap } from "./term.js";
import { bodyLines, newLinks, parseBody, parsePlain } from "./markdown.js";
import { formatBytes, formatFull, formatWhen } from "./model.js";

export const WIDE = 100;
/** The lists along the top. Each tab is its own list; the open conversation is never a tab. */
export const TABS = [
  { key: "1", id: "inbox", label: "Inbox" },
  { key: "2", id: "unread", label: "Unread" },
  { key: "3", id: "drafts", label: "Drafts" },
  { key: "4", id: "spam", label: "Spam" },
];

/** The tab whose list is on screen. */
export const activeTab = (state) => (state.view === "drafts" || state.view === "draft" ? "drafts" : state.box || "inbox");

const rule = (width, colors) => colors.border("─".repeat(Math.max(0, width)));

/** Top bar and the tab row. Writes where each tab and the address picker are to state.tabHits. */
function header(state, width, colors, top = 1) {
  const live = state.live === "live" ? colors.up("● live")
    : state.live === "offline" ? colors.down("○ offline")
      : colors.dim("○ connecting");
  const left = `${colors.brandBold(" Mailly")} ${colors.dim(state.me?.email || "")}`;
  const active = activeTab(state);
  const hits = [];
  let x = 1;
  const tabs = " " + TABS.map((v) => {
    const count = v.id === "drafts" ? state.drafts.length : v.id === "unread" ? state.unreadCount : 0;
    const text = ` ${v.key} ${v.label}${count ? ` ${count}${v.id === "unread" && state.unreadMore ? "+" : ""}` : ""} `;
    hits.push({ y: top, x0: x, x1: x + cells(text), tab: v.id });
    x += cells(text) + 1;
    return active === v.id ? colors.selected(colors.bold(text)) : colors.dim(text);
  }).join(" ");
  const scope = `To: ${state.address?.label || "all addresses"} ▾`;
  const right = [
    state.query ? colors.warn(`search: ${fit(state.query, 24)}`) : "",
    state.address ? colors.brand(scope) : colors.dim(scope),
  ].filter(Boolean).join(colors.dim("  ·  "));
  const scopeW = cells(scope);
  hits.push({ y: top, x0: width - 1 - scopeW, x1: width - 1, address: true });
  state.tabHits = hits;
  return [colors.bar(padEnd(spread(left, live + " ", width), width)), spread(tabs, right + " ", width)];
}

const HINTS = {
  inbox: "↑↓ move · Enter open · 1-4 lists · i address · / search · c new · r refresh · q quit",
  spam: "↑↓ move · Enter open · 1-4 lists · i address · / search · Release mail in Mailly to reply · q quit",
  reader: "↑↓ scroll · a reply · A reply all · o open link · h hand to agent · m read/unread · z quotes · Esc back",
  thread: "↑↓ scroll · a reply · A reply all · o open link · h hand to agent · m read/unread · z quotes · Esc back",
  drafts: "↑↓ move · Enter review · y send · e edit · x discard · r refresh · Esc back",
  draft: "↑↓ scroll · y send · e edit · x discard · Esc back",
};

function footer(state, width, colors) {
  const toast = state.toast;
  if (toast) {
    const paint = toast.kind === "error" ? colors.down : toast.kind === "ok" ? colors.up : colors.warn;
    return colors.bar(padEnd(" " + paint(fit(toast.text, width - 2)), width));
  }
  const key = state.view === "inbox" && state.focus === "reader" ? "reader"
    : state.view === "inbox" && state.box === "spam" ? "spam" : state.view;
  return colors.bar(padEnd(" " + colors.dim(fit(HINTS[key] || "", width - 2)), width));
}

// ---------------------------------------------------------------------------
// Inbox list

export function inboxRows(state) {
  // A conversation read while the Unread list is open stays in it until you leave, so the list
  // doesn't shift under the selection.
  // Mailly's own Unread list is already unread; an older server's is filtered here.
  if (state.box !== "unread" || state.serverUnread) return state.threads;
  return state.threads.filter((t) => t.unread || state.readHere?.has(t.id));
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

/**
 * First row shown. `pinned` is where the mouse wheel left the list (null follows the selection).
 * The result is written to state.listViews so the wheel knows where it starts from.
 */
function listWindow(state, name, count, selected, height, pinned) {
  const max = Math.max(0, count - height);
  const start = pinned != null
    ? Math.max(0, Math.min(pinned, max))
    : Math.max(0, Math.min(selected - Math.floor(height / 2), max));
  state.listViews = { ...state.listViews, [name]: { start, max } };
  return start;
}

function renderInboxList(state, width, height, colors, top) {
  const rows = inboxRows(state);
  const lines = [];
  const hits = [];
  if (!rows.length) {
    const msg = state.loading ? "Loading your inbox…"
      : state.query ? "No conversations match this search."
        : state.box === "unread" ? "Nothing unread."
          : state.box === "spam" ? "Nothing held as spam." : "No mail yet.";
    lines.push("", "  " + colors.dim(msg));
    while (lines.length < height) lines.push("");
    return { lines, hits };
  }
  const start = listWindow(state, "inbox", rows.length, state.selected, height, state.listTop);
  for (let i = start; i < Math.min(rows.length, start + height); i++) {
    const line = threadLine(rows[i], width, colors, state.now);
    const focusedList = state.view === "inbox" && state.focus !== "reader";
    // The open conversation stays marked while you read it beside the list.
    lines.push(i === state.selected ? (focusedList ? colors.selected : colors.selectedIdle)(padEnd(line, width)) : line);
    hits.push({ y: top + lines.length - 1, index: i });
  }
  if (state.cursor && lines.length < height) lines.push("  " + colors.dim(state.loadingMore ? "Loading more…" : "↓ more"));
  while (lines.length < height) lines.push("");
  return { lines, hits };
}

// ---------------------------------------------------------------------------
// Thread reader

// Parsed bodies, kept with the body object they came from.
const parsed = new WeakMap();
function blocksOf(body) {
  if (!parsed.has(body)) parsed.set(body, body.markdown != null ? parseBody(body.markdown) : parsePlain(body.text));
  return parsed.get(body);
}

/**
 * The conversation as lines. Links are numbered across the whole thread; `links` receives them
 * (links.list[n - 1] is link n) so `o` can open one.
 */
export function readerLines(thread, width, colors, { showQuotes = false, canSend = true, links = newLinks() } = {}) {
  if (!thread) return ["", "  " + colors.dim("Select a conversation.")];
  if (thread.error) return ["", "  " + colors.down(thread.error)];
  if (!thread.messages) return ["", "  " + colors.dim("Loading…")];
  const w = Math.max(10, width - 2);
  // The mail itself sits indented under a shaded card of who sent it, apart from mly's own text.
  const bw = Math.max(10, width - 4);
  const card = (line) => colors.card(padEnd(" " + line, width));
  const out = [];
  // areas[i]: where links sit on out[i] ([{ x0, x1, n }]), so a click on one can open it.
  const areas = [];
  out.links = areas;
  const first = thread.messages[0];
  const subject = first?.subject || "(no subject)";
  for (const line of wrap(subject, w)) out.push(" " + colors.brandBold(line));
  out.push(" " + colors.dim(`${thread.messages.length} message${thread.messages.length === 1 ? "" : "s"}`));
  out.push(rule(width, colors));
  thread.messages.forEach((m, index) => {
    const who = m.outbound ? `${m.from} ${colors.dim("(you)")}` : m.from;
    out.push(card(spread(m.unread ? colors.bold(colors.brand(who)) : colors.bold(who), colors.dim(formatFull(m.at)), w)));
    for (const line of wrap(`To: ${m.to.join(", ")}`, w)) out.push(card(colors.dim(line)));
    if (m.cc.length) for (const line of wrap(`Cc: ${m.cc.join(", ")}`, w)) out.push(card(colors.dim(line)));
    if (m.subject && index > 0 && m.subject !== subject) out.push(card(colors.dim(`Subject: ${fit(m.subject, w - 9)}`)));
    if (m.held) for (const line of wrap(`Held as spam${m.held === true ? "" : `: ${m.held}`}. Release it in Mailly to reply.`, w)) out.push(card(colors.warn(line)));
    if (m.attachments.length) {
      const list = m.attachments.map((a) => `${a.name}${a.size ? ` (${formatBytes(a.size)})` : ""}`).join(", ");
      for (const line of wrap(`Attachments: ${list}`, w)) out.push(card(colors.dim(line)));
    }
    out.push("");
    const body = thread.bodies?.get(m.id);
    if (!body) {
      // Nothing of the mail until its body is here, so the text doesn't change under you.
      out.push("   " + colors.dim("Loading…"));
    } else {
      const laid = bodyLines(blocksOf(body), bw, colors, { showQuotes, links });
      if (!laid.lines.length) out.push("   " + colors.dim("(no text)"));
      laid.lines.forEach((line, i) => {
        areas[out.length] = laid.areas[i].map((a) => ({ x0: a.x0 + 3, x1: a.x1 + 3, n: a.n }));
        out.push("   " + line);
      });
      // The links' addresses aren't listed under the mail: `o` or a click on one shows where it goes.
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
  const start = listWindow(state, "drafts", state.drafts.length, state.draftSelected, height, state.draftListTop);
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
  // The mail itself sits indented under a shaded card of who sent it, apart from mly's own text.
  const bw = Math.max(10, width - 4);
  const card = (line) => colors.card(padEnd(" " + line, width));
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
      else if (line?.warn) for (const part of wrap(line.warn, inner)) body.push(colors.warnBold(part));
      else if (typeof line === "object") body.push(...labeled(line.label, line.value, inner));
      else for (const part of wrap(line, inner)) body.push(part);
    }
  } else if (modal.type === "input") {
    body.push(colors.dim(modal.label || ""));
    body.push(colors.bold(fit(modal.value, inner - 1)) + colors.brand("▏"));
  } else if (modal.type === "choice") {
    if (modal.label) for (const part of wrap(modal.label, inner)) body.push(colors.dim(part));
    // Long lists show a window around the selection.
    const room = 20;
    const start = Math.max(0, Math.min(modal.selected - Math.floor(room / 2), modal.options.length - room));
    if (start > 0) body.push(colors.dim(`  ↑ ${start} more`));
    modal.options.slice(start, start + room).forEach((o, k) => {
      const i = start + k;
      const text = fit(o.label, inner - 2);
      body.push(i === modal.selected ? colors.selected(padEnd(`› ${text}`, inner)) : `  ${text}`);
    });
    const after = modal.options.length - start - room;
    if (after > 0) body.push(colors.dim(`  ↓ ${after} more`));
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
    say("Press Enter to sign in with your browser. mailly-tui asks to read mail, change drafts and read state, and send mail; it never asks to manage your workspace.", colors.dim);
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
  state.threadLinks = newLinks();
  state.linkHits = [];
  /** Screen positions of the links in the reader, for clicks: [{ y, x0, x1, n }]. */
  const linkHits = (lines, scroll, left, maxX) => {
    lines.links?.forEach((row, i) => {
      const y = top + i - scroll;
      if (!row || y < top || y >= top + bodyH) return;
      for (const a of row) if (a.x0 < maxX) state.linkHits.push({ y, x0: left + a.x0, x1: left + Math.min(a.x1, maxX), n: a.n });
    });
  };
  const readerOpts = { showQuotes: state.showQuotes, canSend: state.canSend, links: state.threadLinks };

  const listW = Math.max(40, Math.floor(width * 0.42));
  state.splitAt = wide ? listW : Infinity;
  if (state.view === "inbox" && wide) {
    const readerW = width - listW - 1;
    const list = renderInboxList(state, listW, bodyH, colors, top);
    const reader = readerLines(state.thread, readerW, colors, readerOpts);
    const r = scrolled(reader, state.threadScroll, bodyH);
    linkHits(reader, r.top, listW + 1, readerW);
    state.threadScrollMax = r.max;
    hits = list.hits;
    body = list.lines.map((l, i) => padEnd(l, listW) + colors.border("│") + clip(r.view[i], readerW));
  } else if (state.view === "inbox") {
    const list = renderInboxList(state, width, bodyH, colors, top);
    body = list.lines;
    hits = list.hits;
  } else if (state.view === "thread") {
    const reader = readerLines(state.thread, width, colors, readerOpts);
    const r = scrolled(reader, state.threadScroll, bodyH);
    linkHits(reader, r.top, 0, width);
    state.threadScrollMax = r.max;
    body = r.view;
  } else if (state.view === "drafts" && wide && state.drafts.length) {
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
    state.linkHits = [];
  }
  return { lines: lines.slice(0, height).map((l) => clip(l, width)), hits };
}
