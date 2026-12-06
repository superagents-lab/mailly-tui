// The screen, drawn into a tui frame from the state: tui's Tabs for the lists along the top, Listbox
// for the conversations and drafts, ScrollArea for the open mail, Dialog for confirmations and
// questions. Nothing here talks to Mailly: what a key or a click means goes to `ui`, the handlers
// tui.js passes in. Mail text arrives here already cleaned by model.js.
import {
  center, Dialog, drawLines, Input, Listbox, mergeStyles, paint, ScrollArea, Tabs, text, truncate, widthOf, wrap,
} from "tui";
import { layoutBody } from "./body.js";
import { newLinks } from "./markdown.js";
import { formatBytes, formatFull, formatWhen } from "./model.js";
import { Hotspot, KeyScope, Wheel } from "./parts.js";
import { palette } from "./theme.js";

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

export function inboxRows(state) {
  // A conversation read while the Unread list is open stays in it until you leave, so the list
  // doesn't shift under the selection.
  // Mailly's own Unread list is already unread; an older server's is filtered here.
  if (state.box !== "unread" || state.serverUnread) return state.threads;
  return state.threads.filter((t) => t.unread || state.readHere?.has(t.id));
}

const HINTS = {
  inbox: "↑↓ move · Enter open · 1-4 lists · i address · / search · c new · r refresh · q quit",
  spam: "↑↓ move · Enter open · 1-4 lists · i address · / search · Release mail in Mailly to reply · q quit",
  reader: "↑↓ scroll · a reply · A reply all · o open link · h hand to agent · m read/unread · z quotes · Esc back",
  thread: "↑↓ scroll · a reply · A reply all · o open link · h hand to agent · m read/unread · z quotes · Esc back",
  drafts: "↑↓ move · Enter review · y send · e edit · x discard · r refresh · Esc back",
  draft: "↑↓ scroll · y send · e edit · x discard · Esc back",
};

// ---------------------------------------------------------------------------
// Pieces of text: [{ text, style }] with style a tui StyleInput, laid on one row.

const piece = (value, style = {}) => ({ text: String(value ?? ""), style });
const width = (pieces) => pieces.reduce((n, p) => n + widthOf(p.text), 0);

/** Pieces cut to `columns` cells. */
function fitPieces(pieces, columns) {
  const out = [];
  let left = Math.max(0, columns);
  for (const p of pieces) {
    if (left <= 0) break;
    const w = widthOf(p.text);
    if (w <= left) {
      out.push(p);
      left -= w;
    } else {
      out.push({ ...p, text: truncate(p.text, left) });
      left = 0;
    }
  }
  return out;
}

/** `left` at the start and `right` at the end of a row `columns` wide; `left` gives way first. */
function spread(left, right, columns) {
  const r = fitPieces(right, columns);
  const l = fitPieces(left, Math.max(0, columns - width(r) - 1));
  const gap = Math.max(0, columns - width(l) - width(r));
  return [...l, piece(" ".repeat(gap)), ...r];
}

/** Pieces → a line of tui spans, every piece over `base` (a card's background). */
function toLine(frame, pieces, columns, base = null) {
  const fitted = fitPieces(pieces, columns);
  if (base) fitted.push(piece(" ".repeat(Math.max(0, columns - width(fitted)))));
  return fitted.map((p) => ({ text: p.text, style: frame.styles.style(base ? mergeStyles(base, p.style) : p.style) }));
}

/** Draws pieces at a point, clipped to `columns`, over `base`. */
function drawPieces(frame, x, y, pieces, columns, base = {}) {
  let at = x;
  for (const p of fitPieces(pieces, columns)) at = text(frame, at, y, p.text, mergeStyles(base, p.style));
  return at;
}

// ---------------------------------------------------------------------------
// Focus: tui gives the keys to one part at a time. Which one follows the state (list or mail);
// a click or Tab that moves it is read back into the state.

const FOCUS = {
  inbox: { list: "inbox/content", reader: "reader/viewport", tabs: "lists/list" },
  thread: { reader: "reader/viewport", list: "reader/viewport", tabs: "lists/list" },
  drafts: { list: "drafts/content", reader: "draft/viewport", tabs: "lists/list" },
  draft: { reader: "draft/viewport", list: "draft/viewport", tabs: "lists/list" },
};

function syncFocus(frame, state, wide) {
  if (state.modal || !state.signedIn) {
    state.focusAssigned = null;
    return;
  }
  const ids = { ...(FOCUS[state.view] || FOCUS.inbox) };
  // Only what is drawn can have the keys: a narrow inbox has no mail beside the list.
  if ((state.view === "inbox" && !wide) || (state.view === "drafts" && !(wide && state.drafts.length))) ids.reader = ids.list;
  if (state.focusAssigned && frame.focused && frame.focused !== state.focusAssigned) {
    const moved = Object.entries(ids).find(([, id]) => id === frame.focused)?.[0];
    if (moved) state.focus = moved;
  }
  if (state.view === "thread" || state.view === "draft") {
    if (state.focus !== "tabs") state.focus = "reader";
  }
  const id = ids[state.focus] || ids.list;
  frame.focused = id;
  state.focusAssigned = id;
}

// ---------------------------------------------------------------------------
// Header and footer

function header(frame, state, c, ui) {
  const columns = frame.rect.columns;
  paint(frame, { x: 0, y: 0, columns, rows: 1 }, c.bar);
  const live = state.live === "live" ? piece("● live", c.up)
    : state.live === "offline" ? piece("○ offline", c.down)
      : piece("○ connecting", c.muted);
  drawPieces(frame, 0, 0, spread([piece(" Mailly", c.accentBold), piece(` ${state.me?.email || ""}`, c.muted)], [live, piece(" ")], columns), columns, c.bar);

  const scope = `To: ${state.address?.label || "all addresses"} ▾`;
  const right = [
    ...(state.query ? [piece(`search: ${truncate(state.query, 24)}`, c.warn), piece("  ·  ", c.muted)] : []),
    piece(scope, state.address ? c.accent : c.muted),
  ];
  const rightW = Math.min(width(right), Math.max(0, columns - 2));
  const scopeW = Math.min(widthOf(scope), rightW);
  const x = columns - 1 - rightW;
  drawPieces(frame, x, 1, right, rightW);
  Hotspot.Root(frame, { id: "address", label: "Show mail sent to", onPress: () => ui.chooseAddress() }, (root) => {
    Hotspot.Spot(root, { x: columns - 1 - scopeW, y: 1, columns: scopeW, rows: 1 }, null, { value: "address", label: scope });
  });

  const items = TABS.map((t) => {
    const count = t.id === "drafts" ? state.drafts.length : t.id === "unread" ? state.unreadCount : 0;
    return { value: t.id, label: `${t.key} ${t.label}${count ? ` ${count}${t.id === "unread" && state.unreadMore ? "+" : ""}` : ""}` };
  });
  Tabs.Root(frame, { id: "lists", label: "Lists", items, value: activeTab(state), onValueChange: (v) => ui.showTab(v) }, (root) => {
    Tabs.List(root, { x: 1, y: 1, columns: Math.max(0, x - 2), rows: 1 });
  });
}

function footer(frame, state, c) {
  const { columns, rows } = frame.rect;
  const y = rows - 1;
  paint(frame, { x: 0, y, columns, rows: 1 }, c.bar);
  const toast = state.toast && state.toast.until > state.now ? state.toast : null;
  if (toast) {
    const style = toast.kind === "error" ? c.down : toast.kind === "ok" ? c.up : c.warn;
    drawPieces(frame, 1, y, [piece(toast.text, style)], columns - 2, c.bar);
    return;
  }
  const key = state.view === "inbox" && state.focus === "reader" ? "reader"
    : state.view === "inbox" && state.box === "spam" ? "spam" : state.view;
  drawPieces(frame, 1, y, [piece(HINTS[key] || "", c.muted)], columns - 2, c.bar);
}

// ---------------------------------------------------------------------------
// Lists

function threadPieces(t, columns, c, now) {
  const fromW = Math.max(8, Math.min(22, Math.floor(columns * 0.28)));
  const count = t.count > 1 ? ` ${t.count}` : "";
  const from = truncate(t.from, Math.max(1, fromW - widthOf(count)));
  const pad = " ".repeat(Math.max(0, fromW - widthOf(from) - widthOf(count)));
  const bold = t.unread ? { bold: true } : {};
  const left = [
    piece(" "), piece(t.unread ? "●" : " ", t.unread ? c.accentBold : {}), piece(" "),
    piece(from, bold), piece(count, c.muted), piece(pad), piece(" "),
    piece(t.subject, bold), ...(t.snippet ? [piece(` — ${t.snippet}`, c.muted)] : []),
  ];
  const right = [...(t.attachments ? [piece(" +file", c.muted)] : []), piece(` ${formatWhen(t.at, now)} `, c.muted)];
  return spread(left, right, columns);
}

function draftPieces(d, columns, c, now) {
  const badge = d.status === "failed" ? piece("failed ", c.downBold) : d.status === "sending" ? piece("sending ", c.warn) : piece("review ", c.warn);
  const firstLine = d.text.split("\n").find((l) => l.trim()) || "";
  const whoW = Math.max(8, Math.min(24, Math.floor(columns * 0.28)));
  const who = truncate(d.with ? `To ${d.with}` : "Reply", whoW);
  return spread(
    [piece(" "), badge, piece(who + " ".repeat(Math.max(0, whoW - widthOf(who)))), piece(" "), piece(d.subject), piece(` — ${firstLine}`, c.muted)],
    [piece(`${formatWhen(d.at, now)} `, c.muted)],
    columns,
  );
}

/**
 * A list of rows on tui's Listbox. `rows` are [{ id, pieces }]; `cursor` is the highlighted id.
 * Labels start with a space so the list's typeahead never takes mly's letter keys.
 */
function list(frame, rect, { id, label, rows, cursor, open, c, onHighlight, onPress, empty }) {
  // An empty list is still drawn, so it keeps the keys while it fills.
  if (!rows.length) empty.forEach((line, i) => drawPieces(frame, rect.x + 2, rect.y + 1 + i, [line], rect.columns - 2));
  const items = rows.map((r) => ({ value: r.id, label: ` ${r.label}` }));
  let scroll = () => {};
  Listbox.Root(frame, { id, label, items, highlighted: cursor, value: open ?? "", loop: false, onHighlight, onValueChange: onPress }, (root) => {
    Listbox.Content(root, rect, (content) => {
      const index = Math.max(0, rows.findIndex((r) => r.id === cursor));
      // The wheel scrolls the rows and leaves the highlight where it is; the list follows the
      // highlight again once it moves.
      const moved = content.state.followed !== cursor;
      content.state.followed = cursor;
      const most = Math.max(0, rows.length - rect.rows);
      const offset = moved ? scrollTo(content.state.offset, index, rect.rows, rows.length) : Math.max(0, Math.min(most, content.state.offset));
      content.state.offset = offset;
      for (let row = 0; row < rect.rows && offset + row < rows.length; row++) {
        const r = rows[offset + row];
        Listbox.Item(content, { x: rect.x, y: rect.y + row, columns: rect.columns, rows: 1 }, (item) => {
          // The row the keys are on; the open conversation stays marked while you read it beside the list.
          const base = item.value === cursor ? (content.focused ? c.wash : c.idleWash) : {};
          paint(frame, item.rect, base);
          drawPieces(frame, item.rect.x, item.rect.y, r.pieces, item.rect.columns, base);
        }, items[offset + row]);
      }
      scroll = (step) => { content.state.offset = Math.max(0, Math.min(most, content.state.offset + step)); };
    });
  });
  // Drawn over the list, outside it, so a click still reaches the row beneath.
  Wheel.Root(frame, { id: `${id}-wheel`, label, onWheel: (step) => scroll(step) }, (wheel) => Wheel.Area(wheel, rect, null, { value: "wheel", label }));
}

/** The first row in view, moving as little as it can to show row `index`. */
function scrollTo(offset, index, rows, total) {
  const most = Math.max(0, total - rows);
  let next = offset;
  if (index < next) next = index;
  else if (index >= next + rows) next = index - rows + 1;
  return Math.max(0, Math.min(most, next));
}

function inboxList(frame, rect, state, c, ui) {
  const rows = inboxRows(state);
  const msg = state.loading ? "Loading your inbox…"
    : state.query ? "No conversations match this search."
      : state.box === "unread" ? "Nothing unread."
        : state.box === "spam" ? "Nothing held as spam." : "No mail yet.";
  const listRect = state.cursor && rows.length ? { ...rect, rows: Math.max(1, rect.rows - 1) } : rect;
  list(frame, listRect, {
    id: "inbox", label: "Conversations", c,
    rows: rows.map((t) => ({ id: t.id, label: `${t.from} — ${t.subject}`, pieces: threadPieces(t, rect.columns, c, state.now) })),
    cursor: rows[state.selected]?.id, open: state.thread?.id,
    onHighlight: (id, details) => ui.highlightThread(id, details),
    onPress: (id, details) => ui.pressThread(id, details),
    empty: [piece(msg, c.muted)],
  });
  if (listRect !== rect) drawPieces(frame, rect.x + 2, rect.y + rect.rows - 1, [piece(state.loadingMore ? "Loading more…" : "↓ more", c.muted)], rect.columns - 2);
}

function draftList(frame, rect, state, c, ui) {
  list(frame, rect, {
    id: "drafts", label: "Drafts", c,
    rows: state.drafts.map((d) => ({ id: d.id, label: `${d.with} — ${d.subject}`, pieces: draftPieces(d, rect.columns, c, state.now) })),
    cursor: state.drafts[state.draftSelected]?.id,
    onHighlight: (id, details) => ui.highlightDraft(id, details),
    onPress: (id, details) => ui.pressDraft(id, details),
    empty: state.draftsLoaded
      ? [piece("No drafts waiting for you.", c.muted), piece(""), piece("Reply drafts your agents save (Mailly MCP or CLI) show up here for you to send.", c.muted)]
      : [piece("Loading drafts…", c.muted)],
  });
}

// ---------------------------------------------------------------------------
// The open conversation

/**
 * The conversation as lines of tui spans, `columns` wide. Links are numbered across the whole
 * thread; `links` receives them (links.list[n - 1] is link n) so `o` can open one, and `areas`
 * says where each sits ({ row, x0, x1, n }) so a click can.
 */
export function readerLines(frame, thread, columns, c, { showQuotes = false, canSend = true, links = newLinks() } = {}) {
  const out = [];
  const areas = [];
  const say = (pieces, base = null) => out.push(toLine(frame, pieces, columns, base));
  if (!thread) return { lines: [[], toLine(frame, [piece("  Select a conversation.", c.muted)], columns)], areas };
  if (thread.error) return { lines: [[], toLine(frame, [piece(`  ${thread.error}`, c.down)], columns)], areas };
  if (!thread.messages) return { lines: [[], toLine(frame, [piece("  Loading…", c.muted)], columns)], areas };
  const w = Math.max(10, columns - 2);
  // The mail itself sits indented under a shaded card of who sent it, apart from mly's own text.
  const bw = Math.max(10, columns - 4);
  const card = (pieces) => say([piece(" "), ...pieces], c.card);
  const rule = () => say([piece("─".repeat(Math.max(0, columns)), c.border)]);
  const first = thread.messages[0];
  const subject = first?.subject || "(no subject)";
  for (const line of wrap(subject, w)) say([piece(" "), piece(line, c.accentBold)]);
  say([piece(` ${thread.messages.length} message${thread.messages.length === 1 ? "" : "s"}`, c.muted)]);
  rule();
  thread.messages.forEach((m, index) => {
    const who = [piece(m.from, m.unread ? c.accentBold : { bold: true }), ...(m.outbound ? [piece(" (you)", c.muted)] : [])];
    card(spread(who, [piece(formatFull(m.at), c.muted)], w));
    for (const line of wrap(`To: ${m.to.join(", ")}`, w)) card([piece(line, c.muted)]);
    if (m.cc.length) for (const line of wrap(`Cc: ${m.cc.join(", ")}`, w)) card([piece(line, c.muted)]);
    if (m.subject && index > 0 && m.subject !== subject) card([piece(`Subject: ${truncate(m.subject, w - 9)}`, c.muted)]);
    if (m.held) for (const line of wrap(`Held as spam${m.held === true ? "" : `: ${m.held}`}. Release it in Mailly to reply.`, w)) card([piece(line, c.warn)]);
    if (m.attachments.length) {
      const names = m.attachments.map((a) => `${a.name}${a.size ? ` (${formatBytes(a.size)})` : ""}`).join(", ");
      for (const line of wrap(`Attachments: ${names}`, w)) card([piece(line, c.muted)]);
    }
    out.push([]);
    const body = thread.bodies?.get(m.id);
    if (!body) {
      // Nothing of the mail until its body is here, so the text doesn't change under you.
      say([piece("   Loading…", c.muted)]);
    } else {
      const laid = layoutBody(body, bw, {
        styles: frame.styles, theme: c.theme, showQuotes, links,
        linkStyle: frame.styles.style(c.accent), warnStyle: frame.styles.style(c.warnBold),
      });
      if (!laid.lines.length) say([piece("   (no text)", c.muted)]);
      const top = out.length;
      for (const a of laid.areas) areas.push({ row: top + a.row, x0: a.x0 + 3, x1: a.x1 + 3, n: a.n });
      for (const line of laid.lines) out.push([{ text: "   ", style: 0 }, ...line]);
      // The links' addresses aren't listed under the mail: `o` or a click on one shows where it goes.
    }
    out.push([]);
    rule();
  });
  if (!canSend) say([piece(" Your sign-in can't send mail. Run `mly login` and keep “send” checked.", c.warn)]);
  return { lines: out, areas };
}

/** "To:      value", the value wrapped under itself. */
export function labeled(label, value, columns) {
  const pad = 9;
  return wrap(value, Math.max(4, columns - pad)).map((l, i) => (i ? " ".repeat(pad) : label.padEnd(pad)) + l);
}

export function draftDetailLines(frame, d, route, columns, c) {
  const w = Math.max(10, columns - 2);
  const out = [];
  const say = (pieces) => out.push(toLine(frame, pieces, columns));
  const rule = () => say([piece("─".repeat(Math.max(0, columns)), c.border)]);
  say([piece(" "), ...spread([piece("Reply draft", c.accentBold)], [piece(`revision ${d.revision} · ${d.status}`, c.muted)], w)]);
  if (d.error) for (const line of wrap(`Last attempt: ${d.error}`, w)) say([piece(` ${line}`, c.down)]);
  rule();
  const field = (label, value) => {
    if (!value) return say([piece(` ${label.padEnd(9)}`), piece("(loading…)", c.muted)]);
    for (const line of labeled(label, value, w)) say([piece(` ${line}`)]);
  };
  field("From:", route?.from);
  field("To:", route?.to);
  if (d.cc.length) field("Cc:", d.cc.join(", "));
  field("Subject:", route?.subject || d.subject);
  rule();
  for (const line of wrap(d.text || "(empty)", w)) say([piece(` ${line}`)]);
  rule();
  say([piece(" This is the full text that will be sent.", c.muted)]);
  return out;
}

/** Lines in a ScrollArea whose offset the state keeps. */
function scrolled(frame, rect, { id, label, lines, offset, onOffset, body }) {
  ScrollArea.Root(frame, { id, label, total: lines.length, offset, onOffsetChange: (v) => onOffset(v) }, (root) => {
    ScrollArea.Viewport(root, rect, (viewport) => {
      drawLines(frame, viewport.rect, lines, viewport.api.offset());
      body?.(viewport);
    });
  });
}

function reader(frame, rect, state, c, ui) {
  const { lines, areas } = readerLines(frame, state.thread, rect.columns - 1, c, { showQuotes: state.showQuotes, canSend: state.canSend, links: state.threadLinks });
  state.threadScrollMax = Math.max(0, lines.length - rect.rows);
  const offset = Math.min(state.threadScroll, state.threadScrollMax);
  scrolled(frame, rect, {
    id: "reader", label: "Conversation", lines, offset, onOffset: (v) => ui.scrollReader(v),
    body: (viewport) => {
      // A link in the mail: a click shows where it really goes before it opens, like `o`.
      const shown = areas.filter((a) => a.row >= offset && a.row < offset + viewport.rect.rows && a.x0 < viewport.rect.columns);
      if (!shown.length) return;
      Hotspot.Root(frame, { id: "links", label: "Links", onPress: (n) => ui.pressLink(Number(n)) }, (root) => {
        shown.forEach((a, i) => {
          const spot = { x: viewport.rect.x + a.x0, y: viewport.rect.y + a.row - offset, columns: Math.min(a.x1, viewport.rect.columns) - a.x0, rows: 1 };
          state.linkHits.push({ y: spot.y, x0: spot.x, x1: spot.x + spot.columns, n: a.n });
          Hotspot.Spot(root, spot, null, { value: String(a.n), label: `link ${a.n} #${i}` });
        });
      });
    },
  });
}

function draftDetail(frame, rect, state, c, ui) {
  const d = state.drafts[state.draftSelected];
  const lines = d ? draftDetailLines(frame, d, state.draftRoutes.get(d.id), rect.columns - 1, c) : [[], toLine(frame, [piece("  This draft is gone.", c.muted)], rect.columns)];
  state.draftScrollMax = Math.max(0, lines.length - rect.rows);
  scrolled(frame, rect, { id: "draft", label: "Draft", lines, offset: Math.min(state.draftScroll, state.draftScrollMax), onOffset: (v) => ui.scrollDraft(v) });
}

// ---------------------------------------------------------------------------
// Dialogs

function modalLines(modal, inner, c) {
  const body = [];
  for (const line of modal.lines || []) {
    if (line === "") body.push([]);
    else if (line?.warn) for (const part of wrap(line.warn, inner)) body.push([piece(part, c.warnBold)]);
    else if (typeof line === "object") for (const l of labeled(line.label, line.value, inner)) body.push([piece(l)]);
    else for (const part of wrap(line, inner)) body.push([piece(part)]);
  }
  return body;
}

function modal(frame, state, c, ui) {
  const m = state.modal;
  const { columns, rows } = frame.rect;
  const boxW = Math.max(10, Math.min(columns - 2, Math.max(40, Math.min(78, columns - 8))));
  const inner = boxW - 4;
  let body = [];
  let fieldRows = 0;
  if (m.type === "confirm") body = modalLines(m, inner, c);
  else if (m.type === "input") {
    body = [[piece(m.label || "", c.muted)]];
    fieldRows = 1;
  } else if (m.type === "choice") {
    if (m.label) for (const part of wrap(m.label, inner)) body.push([piece(part, c.muted)]);
    fieldRows = Math.min(m.options.length, 20);
  }
  const maxBody = Math.max(1, Math.min(30, rows - 6 - fieldRows));
  if (body.length > maxBody) body = [...body.slice(0, maxBody - 1), [piece(`… ${body.length - maxBody + 1} more lines`, c.muted)]];
  const height = Math.min(rows, body.length + fieldRows + (m.hint ? 1 : 0) + 4);
  const rect = center(frame.rect, boxW, height);
  Dialog.Root(frame, { id: "modal", label: m.title, title: ` ${truncate(m.title, boxW - 6)} `, open: true, onOpenChange: (open) => { if (!open) ui.modalKey({ name: "escape", text: "", alone: true }); } }, (root) => {
    Dialog.Content(root, rect, (content) => {
      const r = content.rect;
      const x = r.x + 1;
      let y = r.y + 1;
      const room = r.columns - 2;
      for (const line of body) {
        if (y >= r.y + r.rows) break;
        drawPieces(frame, x, y++, line, room);
      }
      if (m.type === "input") {
        Input.Root(frame, {
          id: "modal-input", label: m.title, value: m.value,
          onValueChange: (v, details) => ui.modalInput(v, details),
          onSubmit: (v) => ui.modalKey({ name: "enter", text: "", alone: true, value: v }),
        }, (input) => Input.Field(input, { x, y: y++, columns: room, rows: 1 }));
      } else if (m.type === "choice") {
        const items = m.options.map((o, i) => ({ value: String(i), label: ` ${o.label}` }));
        Listbox.Root(frame, {
          id: "modal-choice", label: m.title, items, highlighted: String(m.selected), loop: false,
          onHighlight: (v) => ui.modalChoose(Number(v), false), onValueChange: (v) => ui.modalChoose(Number(v), true),
        }, (lb) => Listbox.Content(lb, { x, y, columns: room, rows: fieldRows }));
        y += fieldRows;
      } else {
        KeyScope.Root(frame, { id: "modal-keys", label: m.title, onKey: (key) => ui.modalKey(key) }, (scope) => {
          KeyScope.Area(scope, { x, y: r.y, columns: room, rows: r.rows });
        });
      }
      if (m.hint && y < r.y + r.rows) drawPieces(frame, x, r.y + r.rows - 1, [piece(m.hint, c.muted)], room);
    });
  });
}

// ---------------------------------------------------------------------------
// Screens

function signIn(frame, state, c) {
  const { columns } = frame.rect;
  let y = 1;
  const say = (value, style = {}) => { for (const l of wrap(value, Math.max(10, columns - 4))) drawPieces(frame, 2, y++, [piece(l, style)], columns - 4); };
  drawPieces(frame, 2, y++, [piece("Mailly", c.accentBold)], columns - 4);
  y++;
  if (state.signIn?.status === "waiting") {
    say("Finish signing in in your browser.");
    say("If it didn't open, visit:", c.muted);
    drawPieces(frame, 2, y++, [piece(state.signIn.url || "", c.accent)], columns - 4);
    y++;
    say("q quits.", c.muted);
  } else {
    say("Sign in to read and send your Mailly mail from this terminal.");
    y++;
    say("Press Enter to sign in with your browser. mailly-tui asks to read mail, change drafts and read state, and send mail; it never asks to manage your workspace.", c.muted);
    y++;
    say("No browser here (SSH)? Set MAILLY_API_KEY instead.", c.muted);
    y++;
    say("q quits.", c.muted);
    if (state.signIn?.error) {
      y++;
      say(state.signIn.error, c.down);
    }
  }
}

/** Draws the whole screen for `state`. `ui` gets what keys and clicks on its parts mean. */
export function drawScreen(frame, state, ui, colors = palette(true)) {
  const c = colors;
  state.now = state.now ?? Date.now();
  if (!state.signedIn) return signIn(frame, state, c);
  const { columns, rows } = frame.rect;
  syncFocus(frame, state, columns >= WIDE);
  header(frame, state, c, ui);
  const body = { x: 0, y: 2, columns, rows: Math.max(1, rows - 3) };
  const wide = columns >= WIDE;
  state.threadLinks = newLinks();
  state.linkHits = [];
  const listW = Math.max(40, Math.floor(columns * 0.42));
  state.splitAt = wide ? listW : Infinity;
  const left = { ...body, columns: listW };
  const right = { x: listW + 1, y: body.y, columns: columns - listW - 1, rows: body.rows };
  const divider = () => { for (let y = body.y; y < body.y + body.rows; y++) text(frame, listW, y, "│", c.border); };

  if (state.view === "inbox" && wide) {
    inboxList(frame, left, state, c, ui);
    divider();
    reader(frame, right, state, c, ui);
  } else if (state.view === "inbox") {
    inboxList(frame, body, state, c, ui);
  } else if (state.view === "thread") {
    reader(frame, body, state, c, ui);
  } else if (state.view === "drafts" && wide && state.drafts.length) {
    draftList(frame, left, state, c, ui);
    divider();
    draftDetail(frame, right, state, c, ui);
  } else if (state.view === "drafts") {
    draftList(frame, body, state, c, ui);
  } else if (state.view === "draft") {
    draftDetail(frame, body, state, c, ui);
  }
  footer(frame, state, c);
  if (state.modal) modal(frame, state, c, ui);
}
