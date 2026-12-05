// Pure helpers between the API's JSON and what the screen shows: every string from an email goes
// through cleanLine/cleanText here, so the views never touch raw mail. No I/O.
import { bodyLines, parseBody } from "./markdown.js";
import { PLAIN } from "./term.js";
import { cleanLine, cleanText } from "./sanitize.js";

export const PENDING_DRAFT = new Set(["pending", "failed", "sending"]);

/** "Name <addr>" or just the address; both cleaned. */
export function person(name, address) {
  const n = cleanLine(name);
  const a = cleanLine(address);
  if (n && a && n.toLowerCase() !== a.toLowerCase()) return `${n} <${a}>`;
  return a || n || "(unknown)";
}

export function shortPerson(name, address) {
  return cleanLine(name) || cleanLine(address) || "(unknown)";
}

export function threadRow(thread) {
  const m = thread.latest_message || {};
  const outbound = m.direction === "outbound";
  return {
    id: thread.thread_id,
    from: outbound ? `To: ${shortPerson(null, m.to_address)}` : shortPerson(m.from_name, m.from_address),
    subject: cleanLine(m.subject) || "(no subject)",
    snippet: cleanLine(m.snippet),
    at: Number(thread.last_received_at || m.received_at || 0),
    count: Number(thread.message_count || 1),
    unread: Number(thread.unread_count || 0),
    attachments: Array.isArray(m.attachments) ? m.attachments.length : 0,
  };
}

/** "14:05" today, "Mon" this week, "Mar 4" this year, "2025-03-04" before. */
export function formatWhen(unixSeconds, now = Date.now()) {
  if (!unixSeconds) return "";
  const d = new Date(unixSeconds * 1000);
  const n = new Date(now);
  const pad = (v) => String(v).padStart(2, "0");
  if (d.toDateString() === n.toDateString()) return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  const days = (n - d) / 86_400_000;
  if (days >= 0 && days < 6) return d.toLocaleDateString("en-US", { weekday: "short" });
  if (d.getFullYear() === n.getFullYear()) return d.toLocaleDateString("en-US", { month: "short", day: "numeric" });
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

export function formatFull(unixSeconds) {
  if (!unixSeconds) return "";
  const d = new Date(unixSeconds * 1000);
  const pad = (v) => String(v).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function formatBytes(n) {
  const v = Number(n) || 0;
  if (v < 1024) return `${v} B`;
  if (v < 1024 * 1024) return `${Math.round(v / 1024)} KB`;
  return `${(v / 1024 / 1024).toFixed(1)} MB`;
}

const recipients = (list) => (Array.isArray(list) ? list : [])
  .map((r) => (typeof r === "string" ? cleanLine(r) : person(r?.name, r?.address || r?.email)))
  .filter(Boolean);

export function messageView(m) {
  const to = recipients(m.to_recipients);
  return {
    id: m.id,
    outbound: m.direction === "outbound",
    from: person(m.from_name, m.from_address),
    to: to.length ? to : [cleanLine(m.to_address)].filter(Boolean),
    cc: recipients(m.cc_recipients),
    subject: cleanLine(m.subject),
    at: Number(m.received_at || 0),
    unread: !m.is_read && m.direction !== "outbound",
    attachments: (Array.isArray(m.attachments) ? m.attachments : []).map((a) => ({
      name: cleanLine(a?.filename || a?.name) || "(attachment)",
      size: a?.size,
    })),
    text: cleanText(m.text_body || ""),
    snippet: cleanLine(m.snippet),
    // Mail Mailly held as spam: the reason it gives, or true.
    held: m.folder === "quarantine" ? cleanLine(m.quarantine_reason) || true : false,
  };
}

/**
 * A body's Markdown as plain text, for quoting in a reply: laid out the way the reader shows it
 * (tables in columns, quotes kept), with the links listed by number under it.
 */
export function readableBody(markdown, width = 72) {
  const { lines, footnotes } = bodyLines(parseBody(cleanText(markdown)), width, PLAIN, { showQuotes: true });
  return [...lines, ...(footnotes.length ? ["", ...footnotes] : [])].join("\n").trim();
}

/** Collapses each run of quoted (">") lines into one marker line. */
export function collapseQuotes(text) {
  const out = [];
  let run = 0;
  const flush = () => {
    if (run) out.push(`… ${run} quoted line${run === 1 ? "" : "s"} (z shows them)`);
    run = 0;
  };
  for (const line of String(text).split("\n")) {
    if (/^\s*>/.test(line)) run++;
    else {
      flush();
      out.push(line);
    }
  }
  flush();
  return out.join("\n").replace(/\n+$/, "");
}

export const reSubject = (subject) => {
  const s = cleanLine(subject);
  return /^re:/i.test(s) ? s : `Re: ${s || "(no subject)"}`;
};

/** The message a reply in this thread answers: the newest one somebody else sent, else the newest. */
export function replyAnchor(messages) {
  const list = Array.isArray(messages) ? messages : [];
  for (let i = list.length - 1; i >= 0; i--) if (list[i].direction !== "outbound") return list[i];
  return list[list.length - 1] || null;
}

/** Who a reply to `anchor` goes to, and from which address. Mirrors Mailly's reply pipeline. */
export function replyRoute(anchor) {
  if (!anchor) return { to: "", from: "", subject: "" };
  const outbound = anchor.direction === "outbound";
  return {
    to: cleanLine(outbound ? anchor.to_address : (anchor.reply_to_address || anchor.from_address)),
    from: cleanLine(outbound ? anchor.from_address : anchor.to_address),
    subject: reSubject(anchor.subject),
  };
}

export function draftRow(draft, threadsById = new Map()) {
  const t = threadsById.get(draft.thread_id);
  return {
    id: draft.id,
    threadId: draft.thread_id,
    anchorId: draft.anchor_email_id,
    revision: draft.revision,
    status: draft.status,
    error: cleanLine(draft.error),
    text: cleanText(draft.text),
    cc: (Array.isArray(draft.cc) ? draft.cc : []).map(cleanLine).filter(Boolean),
    subject: t?.subject || "(loading…)",
    with: t?.from || "",
    at: Number(draft.updated_at || draft.created_at || 0),
    raw: draft,
  };
}

// ---------------------------------------------------------------------------
// Editor templates. Lines starting with "#" are instructions and are dropped.

const parseList = (value) => String(value || "").split(/[,;]/).map((s) => s.trim()).filter(Boolean);
const EMAIL = /^[^\s@<>,;]+@[^\s@<>,;]+\.[^\s@<>,;]+$/;
export const isEmail = (s) => EMAIL.test(String(s).trim());

export function replyTemplate({ route, quoted = "" }) {
  const quote = quoted ? `\n\n# ---- Earlier message (not sent) ----\n${quoted.split("\n").slice(0, 40).map((l) => `# > ${l}`).join("\n")}\n` : "\n";
  return [
    `# Reply to: ${route.to}`,
    `# From:     ${route.from}`,
    `# Subject:  ${route.subject}`,
    "# Write your reply below. Lines starting with # are left out.",
    "# Save and quit to review it before sending; leave it empty to cancel.",
    "Cc: ",
    "",
    "",
  ].join("\n") + quote;
}

/** { cc, text } from a saved reply template; text "" means cancelled. */
export function parseReply(source) {
  const lines = String(source).replace(/\r\n?/g, "\n").split("\n").filter((l) => !l.startsWith("#"));
  let cc = [];
  const ccIndex = lines.findIndex((l) => l.trim() !== "");
  if (ccIndex >= 0 && /^cc:/i.test(lines[ccIndex].trim())) {
    cc = parseList(lines[ccIndex].trim().slice(3));
    lines.splice(ccIndex, 1);
  }
  const bad = cc.filter((a) => !isEmail(a));
  return { cc, text: lines.join("\n").trim(), errors: bad.length ? [`Not an email address: ${bad.join(", ")}`] : [] };
}

export function composeTemplate({ from = "" } = {}) {
  return [
    "# New email. Fill in To and Subject, then write below the blank line.",
    "# Separate several addresses with commas. Lines starting with # are left out.",
    "# Save and quit to review it before sending; leave the body empty to cancel.",
    `From: ${from}`,
    "To: ",
    "Cc: ",
    "Subject: ",
    "",
    "",
  ].join("\n");
}

/** { from, to, cc, subject, text, errors } from a saved compose template. */
export function parseCompose(source) {
  const lines = String(source).replace(/\r\n?/g, "\n").split("\n").filter((l) => !l.startsWith("#"));
  const headers = {};
  let i = 0;
  for (; i < lines.length; i++) {
    const line = lines[i];
    if (line.trim() === "") break;
    const m = /^([A-Za-z-]+):\s*(.*)$/.exec(line);
    if (!m) break;
    headers[m[1].toLowerCase()] = m[2].trim();
  }
  const out = {
    from: headers.from || "",
    to: parseList(headers.to),
    cc: parseList(headers.cc),
    subject: cleanLine(headers.subject || ""),
    text: lines.slice(i).join("\n").trim(),
  };
  const errors = [];
  if (out.text) {
    if (!isEmail(out.from)) errors.push("From must be one of your sending addresses");
    if (!out.to.length) errors.push("To is empty");
    const bad = [...out.to, ...out.cc].filter((a) => !isEmail(a));
    if (bad.length) errors.push(`Not an email address: ${bad.join(", ")}`);
    if (!out.subject) errors.push("Subject is empty");
  }
  return { ...out, errors };
}
