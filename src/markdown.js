// Mail bodies as the terminal shows them. HTML mail is turned into Markdown first (html.js); this
// reads that Markdown into blocks of styled spans (parseBody), then writes it back as safe Markdown
// (mailMarkdown) for tui's Markdown component to lay out. Data tables arrive as one TABLE_MARK line
// and become a Markdown table. Links become numbered footnotes so long tracking URLs don't flood the
// text, and a link whose words name a different site than it goes to is flagged in place. Images
// collapse into short placeholders. Input must already be clean (cleanText): this module adds
// structure, never escapes from the mail.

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
// ---------------------------------------------------------------------------
// Safe Markdown for tui's createMarkdown
//
// The reader lays mail out with tui's Markdown component. That component turns `[words](url)` and
// `<scheme:…>` into terminal hyperlinks (OSC 8) for any scheme, which would hide where a link goes
// and open it on a click. So mail never reaches it as written: it is parsed here (parseBody), and
// written back with every ASCII punctuation character escaped and every link replaced by its words
// and a footnote number. What comes out has no link syntax left in it, only text, emphasis and
// block structure.

/**
 * Marks mly puts around a link's words and number, and around a warning, so the reader can color
 * them and knows where on screen each link is. They take no room on screen, so the layout is the
 * same with them, and they never come from mail: escapeMarkdown drops them.
 */
export const LINK_OPEN = "\u2061";
export const LINK_CLOSE = "\u2062";
export const WARN_OPEN = "\u2063";
export const WARN_CLOSE = "\u2064";
export const MARKS = /[\u2061-\u2064]/g;

/** Text, escaped so tui's Markdown reads every character of it as itself. */
export const escapeMarkdown = (text) => String(text ?? "").replace(MARKS, "").replace(/[!-/:-@[-`{-~]/g, "\\$&");

const imageLabel = (images) => {
  const named = images.filter((x) => !GENERIC_ALT.test(x.alt) && !/\.(png|jpe?g|gif|webp|svg)$/i.test(x.alt));
  if (images.length === 1) return named.length ? `[image: ${named[0].alt}]` : "[image]";
  return `[${images.length} images]`;
};

/** A run of escaped text with its emphasis, unless the text holds the marker's own character. */
function styled(span, text) {
  let out = escapeMarkdown(text);
  if (!out.trim()) return out;
  const lead = /^\s*/.exec(out)[0];
  const tail = /\s*$/.exec(out)[0];
  let core = out.trim();
  const wrapIn = (marker) => {
    if (!core.includes(marker[0])) core = `${marker}${core}${marker}`;
  };
  if (span.strike) wrapIn("~~");
  if (span.italic) wrapIn("_");
  if (span.bold) wrapIn("**");
  return lead + core + tail;
}

/**
 * Lays blocks out as safe Markdown. `links` numbers links across calls (pass the same object for
 * every message in a thread so numbers don't repeat): { list: [url], index: Map(url → n), claims }.
 * Returns { source, used }: the Markdown, and the link numbers it used, in order.
 */
export function mailMarkdown(blocks, { showQuotes = false, links = newLinks() } = {}) {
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

  const inline = (spans) => {
    let out = "";
    let i = 0;
    while (i < spans.length) {
      const span = spans[i];
      if (span.link && !/^mailto:/i.test(span.link)) {
        // A run of spans with the same link is one link: its words, then its number.
        let j = i;
        const run = [];
        while (j < spans.length && spans[j].link === span.link) run.push(spans[j++]);
        const label = run.map((x) => (x.image ? imageLabel([x]) : x.text)).join("").replace(/\s+/g, " ").trim();
        const n = number(span.link);
        const words = run.map((x) => (x.image ? escapeMarkdown(imageLabel([x])) : styled(x, x.text))).join("").replace(/\s+$/, "");
        out += LINK_OPEN + (label ? words : "link") + escapeMarkdown(`[${n}]`) + LINK_CLOSE;
        const claimed = claimedHost(label);
        const host = hostOf(span.link);
        if (claimed && host && !sameSite(host, claimed)) {
          out += " " + WARN_OPEN + escapeMarkdown(`(goes to ${host})`) + WARN_CLOSE;
          links.claims?.set(n, claimed);
        }
        i = j;
        continue;
      }
      if (span.link) {
        // mailto: show the address the words stand for when they differ.
        const text = span.image ? imageLabel([span]) : span.text;
        out += styled(span, text);
        const address = span.link.replace(/^mailto:/i, "").split("?")[0];
        if (text.trim() !== address) out += escapeMarkdown(` <${address}>`);
        i++;
        continue;
      }
      if (span.image) {
        let j = i;
        const run = [];
        while (j < spans.length && spans[j].image && !spans[j].link) run.push(spans[j++]);
        out += escapeMarkdown(imageLabel(run));
        i = j;
        continue;
      }
      out += span.code ? escapeMarkdown(span.text) : styled(span, span.text);
      i++;
    }
    return out.trim();
  };

  const table = (rows) => {
    const ncols = Math.max(...rows.map((r) => r.cells.reduce((n, c) => n + c.span, 0)));
    const line = (cells) => `| ${cells.join(" | ")} |`;
    const rowCells = (r) => {
      const out = [];
      for (const c of r.cells) {
        out.push(c.lines.map(inline).join(" ").replace(/\|/g, "\\|"));
        for (let k = 1; k < c.span && out.length < ncols; k++) out.push("");
      }
      while (out.length < ncols) out.push("");
      return out.slice(0, ncols);
    };
    const all = rows.map(rowCells);
    // Markdown tables need a header row: the mail's own, or the first row.
    const [head, ...body] = all;
    return [line(head), line(Array(ncols).fill("---")), ...body.map(line)];
  };

  const out = [];
  // Mail relies on its line breaks: lines of one paragraph end in a hard break.
  let paragraph = [];
  const endParagraph = () => {
    if (paragraph.length) out.push(paragraph.join("  \n"), "");
    paragraph = [];
  };
  let quoteRun = [];
  const flushQuotes = () => {
    if (!quoteRun.length) return;
    endParagraph();
    if (showQuotes) out.push(quoteRun.map((q) => `> ${q}`).join("  \n"), "");
    else out.push(`_${escapeMarkdown(`… ${quoteRun.length} quoted line${quoteRun.length === 1 ? "" : "s"} (z shows them)`)}_`, "");
    quoteRun = [];
  };
  for (const block of blocks) {
    if (block.type === "quote") {
      endParagraph();
      quoteRun.push(inline(block.spans));
      continue;
    }
    flushQuotes();
    switch (block.type) {
      case "gap":
        endParagraph();
        break;
      case "text":
        paragraph.push(inline(block.spans));
        break;
      case "heading":
        endParagraph();
        out.push(`${"#".repeat(Math.min(6, block.level))} ${inline(block.spans)}`, "");
        break;
      case "item": {
        endParagraph();
        const marker = block.marker === "•" ? "-" : block.marker;
        const text = inline(block.spans);
        // Items of one list stay together; the blank line after a list ends it.
        if (out.length && out.at(-1) === "" && /^\s*([-*+]|\d{1,3}[.)]) /.test(out.at(-2) ?? "")) out.pop();
        out.push(`${"  ".repeat(block.depth)}${marker} ${text}`, "");
        break;
      }
      case "rule":
        endParagraph();
        out.push("---", "");
        break;
      case "code":
        // Code lines go out as written, inside a fence: parseBody never lets a fence line be one.
        endParagraph();
        if (out.at(-2) === "```") out.splice(-2, 2);
        else out.push("```");
        out.push(block.text.replace(MARKS, ""), "```", "");
        break;
      case "images":
        paragraph.push(block.images.some((x) => x.link) ? inline(block.images) : escapeMarkdown(imageLabel(block.images)));
        break;
      case "table":
        endParagraph();
        out.push(...table(block.rows), "");
        break;
      default:
        break;
    }
  }
  flushQuotes();
  endParagraph();
  return { source: out.join("\n").replace(/\n+$/, ""), used };
}

/** The links a body used, as reply quotes list them: "[1] example.com/x". */
export function footnotes(used, links) {
  return used.map((n) => `[${n}] ${shortUrl(links.list[n - 1])}`);
}

/** Links numbered across a thread; claims: n → the site a link's words name when it goes elsewhere. */
export const newLinks = () => ({ list: [], index: new Map(), claims: new Map() });
