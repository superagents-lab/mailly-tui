// Mail bodies as the terminal shows them. HTML mail is turned into Markdown first (html.js); this
// reads that Markdown into blocks of styled spans (parseBody), then lays them out at a width
// (bodyLines). Data tables arrive as one TABLE_MARK line and are laid out in columns, or as
// "Header: value" lines when the pane is too narrow for them. Links become numbered footnotes so long tracking URLs don't flood the text, and a link
// whose words name a different site than it goes to is flagged in place. Images collapse into short
// placeholders. Input must already be clean (cleanText): this module adds styling, never escapes
// from the mail.
import { cells } from "./term.js";

// ---------------------------------------------------------------------------
// Inline Markdown → spans

/** Starts a line that holds a table: TABLE_MARK + JSON { rows: [{ head, cells: [{ text, span }] }] }. */
export const TABLE_MARK = "\uE010";

const ESCAPABLE = /[\\`*_{}[\]()#+\-.!=~|<>"'&$%^,:;?@]/;
const GENERIC_ALT = /^(?:alternate text|alt|image|img|logo|icon|spacer|pixel|banner|photo|picture|header|footer|\s*)$/i;

/** Finds the `)` that closes a Markdown link target starting at `from` (just after `(`). */
function closeParen(s, from) {
  let depth = 0;
  for (let i = from; i < s.length; i++) {
    const c = s[i];
    if (c === "\\") { i++; continue; }
    if (c === "(") depth++;
    else if (c === ")") {
      if (!depth) return i;
      depth--;
    }
  }
  return -1;
}

/** Finds the `]` that closes link text starting at `from` (just after `[`), allowing nested [..]. */
function closeBracket(s, from) {
  let depth = 0;
  for (let i = from; i < s.length; i++) {
    const c = s[i];
    if (c === "\\") { i++; continue; }
    if (c === "[") depth++;
    else if (c === "]") {
      if (!depth) return i;
      depth--;
    }
  }
  return -1;
}

/** `url "title"` → url. */
const targetUrl = (inside) => inside.trim().replace(/\s+(["'(]).*$/, "").replace(/^<|>$/g, "");

const isWordChar = (c) => Boolean(c) && /[\p{L}\p{N}]/u.test(c);

/** Whether a `*`/`_` run at i can open or close emphasis (CommonMark's flanking rules, simplified). */
function flanking(s, i, len) {
  const before = s[i - 1] ?? " ";
  const after = s[i + len] ?? " ";
  const open = !/\s/.test(after) && (s[i] === "*" || !isWordChar(before));
  const close = !/\s/.test(before) && (s[i] === "*" || !isWordChar(after));
  return { open, close };
}

export function parseInline(src) {
  const spans = [];
  const style = { bold: false, italic: false, strike: false };
  let text = "";
  const flush = () => {
    if (text) spans.push({ text, bold: style.bold, italic: style.italic, strike: style.strike });
    text = "";
  };
  const s = String(src);
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c === "\\" && i + 1 < s.length && ESCAPABLE.test(s[i + 1])) {
      text += s[++i];
      continue;
    }
    if (c === "`") {
      const end = s.indexOf("`", i + 1);
      if (end > i) {
        flush();
        spans.push({ text: s.slice(i + 1, end), code: true });
        i = end;
        continue;
      }
    }
    if (c === "!" && s[i + 1] === "[") {
      const close = closeBracket(s, i + 2);
      if (close > 0 && s[close + 1] === "(") {
        const end = closeParen(s, close + 2);
        if (end > 0) {
          flush();
          spans.push({ image: true, alt: parseInline(s.slice(i + 2, close)).map((x) => x.text || "").join("").trim(), url: targetUrl(s.slice(close + 2, end)) });
          i = end;
          continue;
        }
      }
    }
    if (c === "[") {
      const close = closeBracket(s, i + 1);
      if (close > 0 && s[close + 1] === "(") {
        const end = closeParen(s, close + 2);
        if (end > 0) {
          flush();
          const url = targetUrl(s.slice(close + 2, end));
          const inner = parseInline(s.slice(i + 1, close));
          for (const span of inner) {
            if (span.image) spans.push({ ...span, link: url });
            else spans.push({ ...span, bold: span.bold || style.bold, italic: span.italic || style.italic, strike: span.strike || style.strike, link: url });
          }
          if (!inner.length || inner.every((x) => !x.image && !x.text.trim())) spans.push({ text: "", link: url });
          i = end;
          continue;
        }
      }
    }
    if (c === "<") {
      const m = /^<((?:https?|mailto):[^>\s]+)>/i.exec(s.slice(i));
      if (m) {
        flush();
        spans.push({ text: m[1].replace(/^mailto:/i, ""), link: m[1] });
        i += m[0].length - 1;
        continue;
      }
    }
    if (c === "~" && s[i + 1] === "~") {
      const { open, close } = flanking(s, i, 2);
      if ((style.strike && close) || (!style.strike && open && s.indexOf("~~", i + 2) > 0)) {
        flush();
        style.strike = !style.strike;
        i += 1;
        continue;
      }
    }
    if (c === "*" || c === "_") {
      const len = s[i + 1] === c ? 2 : 1;
      const { open, close } = flanking(s, i, len);
      const key = len === 2 ? "bold" : "italic";
      if ((style[key] && close) || (!style[key] && open && s.indexOf(c.repeat(len), i + len) > 0)) {
        flush();
        style[key] = !style[key];
        i += len - 1;
        continue;
      }
    }
    text += c;
  }
  flush();
  return spans;
}

// ---------------------------------------------------------------------------
// Blocks

/**
 * Markdown → blocks: { type: "text" | "heading" | "item" | "quote" | "rule" | "code" | "images" | "gap" }.
 * Each source line stays its own line (mail relies on its line breaks); blank lines become one gap.
 */
export function parseBody(markdown) {
  const blocks = [];
  const lines = String(markdown ?? "").split("\n");
  let fence = null;
  const push = (block) => {
    if (block.type === "gap" && (!blocks.length || blocks.at(-1).type === "gap")) return;
    blocks.push(block);
  };
  for (const raw of lines) {
    const line = raw.replace(/\s+$/, "");
    if (fence) {
      if (/^\s*(```|~~~)/.test(line)) fence = null;
      else push({ type: "code", text: line });
      continue;
    }
    if (/^\s*(```|~~~)/.test(line)) { fence = true; continue; }
    if (!line.trim()) { push({ type: "gap" }); continue; }
    if (line.startsWith(TABLE_MARK)) {
      const table = parseTable(line);
      if (table) push(table);
      continue;
    }
    let m;
    if ((m = /^\s{0,3}(#{1,6})\s*(.*?)\s*#*$/.exec(line))) {
      const spans = parseInline(m[2]);
      if (spans.some((x) => x.image || x.text?.trim())) push({ type: "heading", level: m[1].length, spans });
      continue;
    }
    if (/^\s{0,3}([-*_])(\s*\1){2,}\s*$/.test(line)) { push({ type: "rule" }); continue; }
    if ((m = /^((?:\s*>)+)\s?(.*)$/.exec(line))) {
      push({ type: "quote", spans: parseInline(m[2]) });
      continue;
    }
    if ((m = /^(\s*)([-*+]|\d{1,3}[.)])\s+(.*)$/.exec(line))) {
      const depth = Math.min(4, Math.floor(m[1].replace(/\t/g, "    ").length / 2));
      const marker = /\d/.test(m[2]) ? m[2] : "•";
      push({ type: "item", depth, marker, spans: parseInline(m[3]) });
      continue;
    }
    const spans = parseInline(line.trim());
    if (spans.length && spans.every((x) => x.image || !x.text.trim())) {
      const images = spans.filter((x) => x.image);
      if (!images.length) continue;
      // Consecutive lines of only images (gaps between them too) become one placeholder.
      const prev = blocks.at(-1)?.type === "gap" && blocks.at(-2)?.type === "images" ? blocks.at(-2)
        : blocks.at(-1)?.type === "images" ? blocks.at(-1) : null;
      if (prev) {
        if (blocks.at(-1).type === "gap") blocks.pop();
        prev.images.push(...images);
      } else push({ type: "images", images });
      continue;
    }
    push({ type: "text", spans });
  }
  while (blocks.at(-1)?.type === "gap") blocks.pop();
  while (blocks[0]?.type === "gap") blocks.shift();
  return blocks;
}

/** A TABLE_MARK line → { type: "table", rows: [{ head, cells: [{ span, lines: [spans] }] }] }, or null. */
function parseTable(line) {
  let data;
  try {
    data = JSON.parse(line.slice(TABLE_MARK.length));
  } catch {
    return null;
  }
  if (!Array.isArray(data?.rows)) return null;
  const rows = data.rows.filter((r) => Array.isArray(r?.cells) && r.cells.length).map((r) => ({
    head: Boolean(r.head),
    cells: r.cells.map((c) => ({
      span: Math.max(1, Math.min(50, Math.floor(Number(c?.span)) || 1)),
      lines: String(c?.text ?? "").split("\n").map((l) => l.trim()).filter(Boolean).map(parseInline),
    })),
  }));
  return rows.length ? { type: "table", rows } : null;
}

/** Plain text (no Markdown) → the same blocks, without reading `*`, `_` or links. */
export function parsePlain(text) {
  const blocks = [];
  for (const line of String(text ?? "").split("\n")) {
    if (!line.trim()) {
      if (blocks.length && blocks.at(-1).type !== "gap") blocks.push({ type: "gap" });
    } else if (/^\s*>/.test(line)) blocks.push({ type: "quote", spans: [{ text: line.replace(/^\s*>\s?/, "") }] });
    else blocks.push({ type: "text", spans: [{ text: line.replace(/\s+$/, "") }] });
  }
  while (blocks.at(-1)?.type === "gap") blocks.pop();
  return blocks;
}

// ---------------------------------------------------------------------------
// Links

/** host of a URL, lowercased, without "www." ("" when it isn't one). */
export function hostOf(url) {
  try {
    const u = new URL(url);
    if (u.protocol === "mailto:") return "";
    return u.hostname.toLowerCase().replace(/^www\./, "");
  } catch {
    return "";
  }
}

/** The host link text claims, if the text looks like an address ("bank.com/login", "https://…"). */
function claimedHost(text) {
  const t = text.trim();
  const m = /^(?:https?:\/\/)?((?:[a-z0-9-]+\.)+[a-z]{2,})(?::\d+)?(?:[/?#]\S*)?$/i.exec(t);
  return m ? m[1].toLowerCase().replace(/^www\./, "") : "";
}

/**
 * The registrable part of a host ("click.mail.bank.com" → "bank.com", "shop.example.co.uk" →
 * "example.co.uk"), close enough to tell one site from another without a public-suffix list.
 */
export function siteOf(host) {
  const labels = host.split(".");
  const twoPart = /^(?:co|com|net|org|gov|edu|ac|ne|or)$/.test(labels.at(-2) || "") && (labels.at(-1) || "").length === 2;
  return labels.slice(twoPart ? -3 : -2).join(".");
}

/** Whether the link goes to the site its words name (a tracker on another subdomain of it counts). */
const sameSite = (host, claimed) => siteOf(host) === siteOf(claimed);

/** A link as shown in the footnotes: no "https://", everything else kept. */
export function shortUrl(url) {
  return url.replace(/^https:\/\//i, "").replace(/^mailto:/i, "");
}

// ---------------------------------------------------------------------------
// Layout

const imageLabel = (images) => {
  const named = images.filter((x) => !GENERIC_ALT.test(x.alt) && !/\.(png|jpe?g|gif|webp|svg)$/i.test(x.alt));
  if (images.length === 1) return named.length ? `[image: ${named[0].alt}]` : "[image]";
  return `[${images.length} images]`;
};

/** Rendered lines that carry, in `.areas`, where links sit on each of them. */
const rowsOf = () => Object.assign([], { areas: [] });
const put = (target, rows) => {
  for (let i = 0; i < rows.length; i++) {
    target.push(rows[i]);
    target.areas.push(rows.areas?.[i] || []);
  }
};

/**
 * Lays blocks out at `width`. `links` numbers links across calls (pass the same object for every
 * message in a thread so numbers don't repeat): { list: [url], index: Map(url → n) }.
 * Returns { lines, footnotes, areas } where footnotes are the numbers this body used, in order, and
 * areas[i] lists where links sit on lines[i]: [{ x0, x1, n }] in cells, so a click can open link n.
 */
export function bodyLines(blocks, width, colors, { showQuotes = false, links = newLinks() } = {}) {
  const lines = rowsOf();
  const used = [];
  const number = (url) => {
    if (!links.index.has(url)) {
      links.list.push(url);
      links.index.set(url, links.list.length);
    }
    const n = links.index.get(url);
    if (!used.includes(n)) used.push(n);
    return n;
  };

  /** Spans → styled words, with footnote marks and warnings added. */
  const words = (spans, base = {}) => {
    const out = [];
    // Text with no space between it and the word before (a style change mid-word, a closing quote
    // after bold text) joins that word, so a line never breaks inside it.
    // `link` is the number of the link this text belongs to, so a click on it can open that link.
    const add = (text, paint, link) => {
      for (const tok of String(text).match(/\s+|[^\s]+/gu) || []) {
        const last = out.at(-1);
        if (/^\s+$/.test(tok)) out.push({ space: true });
        else if (last && !last.space) last.parts.push({ text: tok, paint, link });
        else out.push({ parts: [{ text: tok, paint, link }] });
      }
    };
    /** A footnote mark goes right after the link's last word, even when the link text ended in a space. */
    const glue = (text, paint, link) => {
      while (out.at(-1)?.space) out.pop();
      add(text, paint, link);
    };
    let i = 0;
    while (i < spans.length) {
      const span = spans[i];
      if (span.link && !/^mailto:/i.test(span.link)) {
        // A run of spans with the same link is one link.
        let j = i;
        const run = [];
        while (j < spans.length && spans[j].link === span.link) run.push(spans[j++]);
        const label = run.map((x) => (x.image ? imageLabel([x]) : x.text)).join("").replace(/\s+/g, " ").trim();
        const n = number(span.link);
        for (const x of run) {
          if (x.image) add(imageLabel([x]), colors.dim, n);
          else add(x.text, (t) => colors.brand(x.strike ? colors.strike(x.bold ? colors.bold(t) : t) : x.bold ? colors.bold(t) : t), n);
        }
        if (!label) add(`link`, colors.brand, n);
        glue(`[${n}]`, colors.dim, n);
        const claimed = claimedHost(label);
        const host = hostOf(span.link);
        if (claimed && host && !sameSite(host, claimed)) {
          add(" ", null);
          add(`(goes to ${host})`, colors.warnBold, n);
          links.claims?.set(n, claimed);
        }
        i = j;
        continue;
      }
      if (span.link) {
        // mailto: show the address the words stand for when they differ.
        const text = span.image ? imageLabel([span]) : span.text;
        add(text, colors.brand);
        const address = span.link.replace(/^mailto:/i, "").split("?")[0];
        if (text.trim() !== address) add(` <${address}>`, colors.dim);
        i++;
        continue;
      }
      if (span.image) {
        let j = i;
        const run = [];
        while (j < spans.length && spans[j].image && !spans[j].link) run.push(spans[j++]);
        add(imageLabel(run), colors.dim);
        i = j;
        continue;
      }
      const style = base.paint && (span.bold || !span.italic) ? base.paint
        : span.code ? colors.dim
          : span.bold && span.italic ? (t) => colors.bold(colors.italic(t))
            : span.bold ? colors.bold
              : span.italic ? colors.italic : base.paint;
      const paint = span.strike ? (t) => colors.strike(style ? style(t) : t) : style;
      add(span.text, paint);
      i++;
    }
    return out;
  };

  /** Word-wraps styled words; continuation lines start with `hang`. */
  const flow = (ws, first, hang, max) => {
    const rows = rowsOf();
    let row = [];
    // Where link n sits on the row being built; touching or one-space-apart pieces join up.
    const mark = (x0, x1, n) => {
      if (!n || x1 <= x0) return;
      const last = row.at(-1);
      if (last && last.n === n && x0 <= last.x1 + 1) last.x1 = x1;
      else row.push({ x0, x1, n });
    };
    const next = () => {
      rows.push(line);
      rows.areas.push(row);
      row = [];
    };
    // Indents give way in very narrow panes rather than push text past the edge.
    if (cells(first.replace(/\x1b\[[0-9;]*m/g, "")) > max / 2) first = "";
    if (cells(hang.replace(/\x1b\[[0-9;]*m/g, "")) > max / 2) hang = "";
    let line = first;
    let used = cells(first.replace(/\x1b\[[0-9;]*m/g, ""));
    const start = used;
    const hangW = cells(hang.replace(/\x1b\[[0-9;]*m/g, ""));
    const room = Math.max(1, max);
    let pendingSpace = false;
    const paintPart = (p, text) => (p.paint ? p.paint(text) : text);
    for (const w of ws) {
      if (w.space) { pendingSpace = used > start; continue; }
      const tw = w.parts.reduce((n, p) => n + cells(p.text), 0);
      const gap = pendingSpace ? 1 : 0;
      pendingSpace = false;
      if (used + gap + tw > room && used > start && hangW + tw <= room) {
        next();
        line = hang;
        used = hangW;
      } else if (gap) {
        line += " ";
        used += 1;
      }
      // Lay the word out character by character only when it can't fit a line (a URL, long CJK).
      for (const p of w.parts) {
        if (used + cells(p.text) <= room) {
          line += paintPart(p, p.text);
          mark(used, used + cells(p.text), p.link);
          used += cells(p.text);
          continue;
        }
        let chunk = "";
        let from = used;
        for (const ch of p.text) {
          const cw = cells(ch);
          if (used + cw > room && used > hangW) {
            line += paintPart(p, chunk);
            mark(from, used, p.link);
            next();
            line = hang;
            used = hangW;
            from = used;
            chunk = "";
          }
          chunk += ch;
          used += cw;
        }
        line += paintPart(p, chunk);
        mark(from, used, p.link);
      }
    }
    next();
    return rows;
  };

  const visible = (text) => cells(text.replace(/\x1b\[[0-9;]*m/g, ""));
  /** Width of styled words laid on one line. */
  const natural = (ws) => {
    let w = 0;
    let space = false;
    for (const x of ws) {
      if (x.space) { space = w > 0; continue; }
      w += (space ? 1 : 0) + x.parts.reduce((n, p) => n + cells(p.text), 0);
      space = false;
    }
    return w;
  };
  const NUMERIC = /^[-+(]?[$€£¥]?\s?[\d.,]+\s?[%KMBkmb]?\)?$|^[—–-]$/;
  const GAP = 2;

  /** A data table: columns when they fit the pane, else one "Header: value" line per cell. */
  const table = (rows) => {
    const out = rowsOf();
    const ncols = Math.max(...rows.map((r) => r.cells.reduce((n, c) => n + c.span, 0)));
    // Each cell: its column, and its lines as styled words.
    const grid = rows.map((r) => {
      let x = 0;
      return r.cells.map((c) => {
        const cell = { x, span: c.span, lines: c.lines.map((spans) => words(spans, r.head ? { paint: colors.bold } : {})) };
        cell.text = c.lines.map((spans) => spans.map((p) => p.text || "").join("")).join(" ").trim();
        x += c.span;
        return cell;
      });
    });
    const widths = Array(ncols).fill(0);
    const numeric = Array(ncols).fill(true);
    grid.forEach((row, i) => {
      for (const c of row) {
        if (c.span !== 1) continue;
        widths[c.x] = Math.max(widths[c.x], ...c.lines.map(natural), 0);
        if (!rows[i].head && c.text && !NUMERIC.test(c.text)) numeric[c.x] = false;
      }
    });
    const shown = widths.map((w) => w > 0);
    const gaps = () => GAP * Math.max(0, shown.filter(Boolean).length - 1);
    let total = widths.reduce((a, b) => a + b, 0) + gaps();
    const least = widths.map((w) => Math.min(w, 10));
    while (total > width) {
      let widest = -1;
      widths.forEach((w, x) => { if (w > least[x] && (widest < 0 || w > widths[widest])) widest = x; });
      if (widest < 0) break;
      widths[widest]--;
      total--;
    }

    if (total <= width) {
      const room = (c) => {
        let w = 0;
        let count = 0;
        for (let x = c.x; x < Math.min(ncols, c.x + c.span); x++) if (shown[x]) { w += widths[x]; count++; }
        return w + GAP * Math.max(0, count - 1);
      };
      const headEnd = rows.findIndex((r) => !r.head);
      grid.forEach((row, i) => {
        const laid = row.map((c) => {
          const w = room(c);
          const laidOut = rowsOf();
          if (w > 0) for (const ws of c.lines) put(laidOut, flow(ws, "", "", w));
          return { c, w, lines: laidOut };
        });
        const height = Math.max(1, ...laid.map((l) => l.lines.length));
        for (let k = 0; k < height; k++) {
          let line = "";
          let at = 0;
          const lineAreas = [];
          for (const l of laid) {
            if (!l.w) continue;
            // Columns the row has no cell for are left empty.
            let start = 0;
            for (let x = 0; x < l.c.x; x++) if (shown[x]) start += widths[x] + GAP;
            if (start > at) line += " ".repeat(start - at);
            const text = l.lines[k] ?? "";
            const pad = Math.max(0, l.w - visible(text));
            const right = l.c.span === 1 && numeric[l.c.x] && !rows[i].head;
            line += right ? " ".repeat(pad) + text : text + " ".repeat(pad);
            const shift = start + (right ? pad : 0);
            for (const a of l.lines.areas[k] || []) lineAreas.push({ x0: a.x0 + shift, x1: a.x1 + shift, n: a.n });
            at = start + l.w;
          }
          out.push(line.replace(/ +$/, ""));
          out.areas.push(lineAreas);
        }
        if (i + 1 === headEnd && headEnd > 0) put(out, [colors.border("─".repeat(Math.min(width, total)))]);
      });
      return out;
    }

    // Too wide: each row as lines of "Header: value", or "a · b · c" when there is no header row.
    const header = rows[0].head ? grid[0] : null;
    const label = (x) => header?.find((c) => x >= c.x && x < c.x + c.span)?.text || "";
    grid.slice(header ? 1 : 0).forEach((row, i) => {
      if (i) put(out, [""]);
      const filled = row.filter((c) => c.text);
      if (header && filled.length > 1) {
        for (const c of filled) {
          const name = label(c.x);
          const ws = [...(name ? words([{ text: `${name}: ` }], { paint: colors.dim }) : []), ...c.lines.flatMap((l) => [...l, { space: true }])];
          put(out, flow(ws, "", "  ", width));
        }
      } else {
        const ws = [];
        filled.forEach((c, k) => {
          if (k) ws.push({ space: true }, { parts: [{ text: "·", paint: colors.dim }] }, { space: true });
          ws.push(...c.lines.flatMap((l) => [...l, { space: true }]));
        });
        put(out, flow(ws, "", "  ", width));
      }
    });
    return out;
  };

  let quoteRun = 0;
  const flushQuotes = () => {
    if (quoteRun && !showQuotes) put(lines, flow(words([{ text: `… ${quoteRun} quoted line${quoteRun === 1 ? "" : "s"} (z shows them)` }], { paint: colors.dim }), "", "", width));
    quoteRun = 0;
  };
  for (const block of blocks) {
    if (block.type === "quote") {
      quoteRun++;
      if (showQuotes) put(lines, flow(words(block.spans, { paint: colors.dim }), colors.border("│ "), colors.border("│ "), width));
      continue;
    }
    flushQuotes();
    switch (block.type) {
      case "gap":
        if (lines.length && lines.at(-1) !== "") put(lines, [""]);
        break;
      case "table":
        put(lines, table(block.rows));
        break;
      case "rule":
        put(lines, [colors.border("─".repeat(Math.min(width, 24)))]);
        break;
      case "code":
        put(lines, flow([{ parts: [{ text: block.text, paint: colors.dim }] }], "  ", "  ", width));
        break;
      case "images":
        put(lines, flow(words(block.images), "", "", width));
        break;
      case "heading":
        put(lines, flow(words(block.spans, { paint: colors.brandBold }), "", "", width));
        break;
      case "item": {
        const indent = "  ".repeat(block.depth);
        const marker = `${block.marker} `;
        put(lines, flow(words(block.spans), indent + colors.dim(marker), indent + " ".repeat(cells(marker)), width));
        break;
      }
      default:
        put(lines, flow(words(block.spans), "", "", width));
    }
  }
  flushQuotes();
  while (lines.at(-1) === "") {
    lines.pop();
    lines.areas.pop();
  }

  const footnotes = used.map((n) => {
    const url = links.list[n - 1];
    const mark = `[${n}] `;
    const shown = shortUrl(url);
    const host = hostOf(url);
    const room = Math.max(4, width - cells(mark));
    const fitted = cells(shown) > room ? [...shown].reduce((acc, ch) => (cells(acc + ch) < room ? acc + ch : acc), "") + "…" : shown;
    const at = host ? fitted.indexOf(host) : -1;
    const painted = at >= 0
      ? colors.dim(fitted.slice(0, at)) + fitted.slice(at, at + host.length) + colors.dim(fitted.slice(at + host.length))
      : colors.dim(fitted);
    return colors.dim(mark) + painted;
  });
  return { lines: [...lines], footnotes, areas: lines.areas, used };
}

/** Links numbered across a thread; claims: n → the site a link's words name when it goes elsewhere. */
export const newLinks = () => ({ list: [], index: new Map(), claims: new Map() });
