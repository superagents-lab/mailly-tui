// HTML mail → the Markdown that markdown.js reads. html-to-text parses the HTML, collapses its
// whitespace and decides what is a block; the formatters here write Markdown instead of plain text,
// so links, emphasis, headings, lists and quotes keep their meaning, and the terminal lays them out
// with the same rules as every other body (link footnotes, the site check, image placeholders).
//
// Tables: most tables in mail only position things (a 600px column, a button), so they are read as
// blocks. A table that holds data (header cells, or rows of short cells) is kept as a table: it is
// written as one marker line (TABLE_MARK + JSON of its cells) that markdown.js lays out in columns.
//
// What never gets through: hidden elements (preheaders), tracking pixels, inline data: images,
// scripts and styles. The output still has to go through cleanText before it is shown.
import { convert } from "html-to-text";
import { TABLE_MARK } from "./markdown.js";
import { cleanText } from "./sanitize.js";

// Private-use characters mark emphasis while html-to-text works; the mail's own are removed first.
const BOLD_ON = "\uE000";
const BOLD_OFF = "\uE001";
const EM_ON = "\uE002";
const EM_OFF = "\uE003";
const STRIKE_ON = "\uE004";
const STRIKE_OFF = "\uE005";
const PRIVATE = /[\uE000-\uE01F]/g;

// Characters that mean something in Markdown are escaped in the mail's own text, so a "*" or "[" a
// sender typed stays a character. markdown.js reads back every one of these escapes.
const MARKDOWN_CHARS = /[\\`*_[\]<>#|~+\-!]/g;
// Zero-width characters that marketing mail pads preheaders with.
const FILLER = /[​-‍⁠﻿͏­᠎]/g;
// A word like "1." would start a numbered list at the beginning of a line.
const encode = (text) => text.replace(PRIVATE, "").replace(FILLER, "").replace(MARKDOWN_CHARS, "\\$&").replace(/^(\d{1,9})([.)])/, "$1\\$2");

const attr = (elem, name) => elem.attribs?.[name];

function isHidden(elem) {
  const style = attr(elem, "style") || "";
  if (/(?:^|;)\s*(?:display\s*:\s*none|visibility\s*:\s*hidden|max-height\s*:\s*0(?:px)?\s*(?:!important)?\s*(?:;|$))/i.test(style)) return true;
  if (/(?:^|;)\s*(?:font-size|line-height)\s*:\s*0(?:px)?\s*(?:!important)?\s*;[^]*?(?:opacity\s*:\s*0|color\s*:\s*transparent)/i.test(style)) return true;
  return attr(elem, "hidden") != null || attr(elem, "aria-hidden") === "true" && !/\S/.test(textOf(elem));
}

function textOf(node) {
  if (node.type === "text") return node.data || "";
  return (node.children || []).map(textOf).join("");
}

const children = (elem) => (elem.children || []).filter((x) => x.type === "tag");

function find(elem, test, out = []) {
  for (const child of children(elem)) {
    if (test(child)) out.push(child);
    find(child, test, out);
  }
  return out;
}

/** Rows of a table (not of tables inside it), each with its cells. */
function tableRows(table) {
  const rows = [];
  const visit = (elem, head) => {
    for (const child of children(elem)) {
      if (child.name === "tr") rows.push({ elem: child, head, cells: children(child).filter((c) => c.name === "td" || c.name === "th") });
      else if (["thead", "tbody", "tfoot"].includes(child.name)) visit(child, head || child.name === "thead");
    }
  };
  visit(table, false);
  return rows;
}

/** Whether a table holds data rather than positioning the mail's layout. */
export function isDataTable(table) {
  if (attr(table, "role") === "presentation") return false;
  if (find(table, (x) => x.name === "table").length) return false;
  const rows = tableRows(table).filter((r) => r.cells.length && !isHidden(r.elem));
  if (rows.length < 2) return false;
  const width = (r) => r.cells.reduce((n, c) => n + (Number(attr(c, "colspan")) || 1), 0);
  const cols = Math.max(...rows.map(width));
  if (cols < 2) return false;
  const cells = rows.flatMap((r) => r.cells);
  // Long text, or paragraphs, buttons and pictures in cells, is page layout, not data.
  if (cells.some((c) => textOf(c).replace(/\s+/g, " ").trim().length > 120)) return false;
  if (cells.some((c) => find(c, (x) => ["p", "h1", "h2", "h3", "ul", "ol", "blockquote"].includes(x.name)).length)) return false;
  const headed = rows.some((r) => r.head) || cells.some((c) => c.name === "th");
  if (find(table, (x) => x.name === "img").length > (headed ? rows.length : 0)) return false;
  if (headed) return true;
  const full = rows.filter((r) => width(r) === cols && r.cells.filter((c) => textOf(c).trim()).length >= 2);
  return full.length >= 3 && full.length >= rows.length * 0.6;
}

// ---------------------------------------------------------------------------
// Formatters: (elem, walk, builder, options)

const block = (lines = 1) => (elem, walk, builder) => {
  if (isHidden(elem)) return;
  builder.openBlock({ leadingLineBreaks: lines });
  walk(elem.children, builder);
  builder.closeBlock({ trailingLineBreaks: lines });
};

const inline = (elem, walk, builder) => {
  if (isHidden(elem)) return;
  walk(elem.children, builder);
};

const wrapped = (on, off) => (elem, walk, builder) => {
  if (isHidden(elem)) return;
  builder.addLiteral(on);
  walk(elem.children, builder);
  builder.addLiteral(off);
};

function heading(elem, walk, builder) {
  if (isHidden(elem)) return;
  builder.openBlock({ leadingLineBreaks: 2 });
  builder.addLiteral(`${"#".repeat(Number(elem.name[1]) || 1)} `);
  walk(elem.children, builder);
  builder.closeBlock({ trailingLineBreaks: 2 });
}

/** Escapes what would end a Markdown link target early. */
const target = (url) => url.trim().replace(/\s/g, "%20").replace(/\(/g, "%28").replace(/\)/g, "%29").replace(PRIVATE, "");

function anchor(elem, walk, builder) {
  if (isHidden(elem)) return;
  const href = (attr(elem, "href") || "").trim();
  if (!/^(?:https?:|mailto:)/i.test(href)) return walk(elem.children, builder);
  builder.addLiteral("[");
  walk(elem.children, builder);
  builder.addLiteral(`](${target(href)})`);
}

function image(elem, walk, builder) {
  if (isHidden(elem)) return;
  const src = (attr(elem, "src") || "").trim();
  const w = Number.parseInt(attr(elem, "width"), 10);
  const h = Number.parseInt(attr(elem, "height"), 10);
  if (!src || /^data:/i.test(src) || (w <= 1 && h <= 1) || /(?:^|;)\s*(?:width|height)\s*:\s*[01]px/i.test(attr(elem, "style") || "")) return;
  const alt = encode((attr(elem, "alt") || "").replace(/\s+/g, " ").trim());
  builder.addLiteral(`![${alt}](${target(src)})`);
}

function rule(elem, walk, builder) {
  builder.openBlock({ leadingLineBreaks: 2 });
  builder.addLiteral("---");
  builder.closeBlock({ trailingLineBreaks: 2 });
}

function table(elem, walk, builder) {
  if (isHidden(elem)) return;
  if (!isDataTable(elem)) return block(1)(elem, walk, builder);
  const rows = tableRows(elem).filter((r) => r.cells.length && !isHidden(r.elem));
  builder.openTable();
  for (const row of rows) {
    builder.openTableRow();
    for (const cell of row.cells) {
      builder.openTableCell();
      if (!isHidden(cell)) walk(cell.children, builder);
      builder.closeTableCell({ colspan: Number(attr(cell, "colspan")) || 1 });
    }
    builder.closeTableRow();
  }
  builder.closeTable({
    leadingLineBreaks: 2,
    trailingLineBreaks: 2,
    tableToString: (built) => TABLE_MARK + JSON.stringify({
      rows: built.map((cells, i) => ({
        head: rows[i].head || rows[i].cells.every((c) => c.name === "th"),
        cells: cells.map((c) => ({ text: finish(c.text), span: Math.max(1, Math.min(50, c.colspan || 1)) })),
      })),
    }),
  });
}

// ---------------------------------------------------------------------------

const BLOCKS = "div,section,article,header,footer,main,nav,aside,form,center,address,figure,figcaption,dl,dt,dd,tr,td,th,thead,tbody,tfoot,caption,li";

const OPTIONS = {
  wordwrap: false,
  encodeCharacters: encode,
  decodeEntities: true,
  limits: { maxInputLength: 4 * 1024 * 1024, maxDepth: 200 },
  formatters: {
    mBlock: block(1),
    mPara: block(2),
    mInline: inline,
    mBold: wrapped(BOLD_ON, BOLD_OFF),
    mItalic: wrapped(EM_ON, EM_OFF),
    mStrike: wrapped(STRIKE_ON, STRIKE_OFF),
    mHeading: heading,
    mAnchor: anchor,
    mImage: image,
    mRule: rule,
    mTable: table,
  },
  selectors: [
    { selector: "*", format: "mInline" },
    ...BLOCKS.split(",").map((selector) => ({ selector, format: "mBlock" })),
    { selector: "p", format: "mPara" },
    { selector: "b", format: "mBold" },
    { selector: "strong", format: "mBold" },
    { selector: "i", format: "mItalic" },
    { selector: "em", format: "mItalic" },
    ...["s", "del", "strike"].map((selector) => ({ selector, format: "mStrike" })),
    ...["h1", "h2", "h3", "h4", "h5", "h6"].map((selector) => ({ selector, format: "mHeading" })),
    { selector: "a", format: "mAnchor" },
    { selector: "img", format: "mImage" },
    { selector: "hr", format: "mRule" },
    { selector: "table", format: "mTable" },
    { selector: "ul", format: "unorderedList", options: { itemPrefix: "* ", leadingLineBreaks: 1, trailingLineBreaks: 1 } },
    { selector: "ol", format: "orderedList", options: { leadingLineBreaks: 1, trailingLineBreaks: 1 } },
    { selector: "blockquote", format: "blockquote", options: { leadingLineBreaks: 2, trailingLineBreaks: 2, trimEmptyLines: true } },
    { selector: ".gmail_quote", format: "blockquote", options: { leadingLineBreaks: 2, trailingLineBreaks: 2, trimEmptyLines: true } },
    { selector: "pre", format: "pre", options: { leadingLineBreaks: 2, trailingLineBreaks: 2 } },
    { selector: "br", format: "lineBreak" },
    { selector: "wbr", format: "wbr" },
    ...["head", "title", "style", "script", "noscript", "template", "svg", "object", "iframe", "button", "input", "select", "textarea", "map"]
      .map((selector) => ({ selector, format: "skip" })),
  ],
};

// Emphasis markers: [on, off, Markdown].
const MARKS = [[BOLD_ON, BOLD_OFF, "**"], [EM_ON, EM_OFF, "*"], [STRIKE_ON, STRIKE_OFF, "~~"]];
const ON = new Map(MARKS.map(([on, off, md]) => [on, { off, md }]));
const OFF = new Map(MARKS.map(([on, off]) => [off, on]));
const ANY_MARK = /[\uE000-\uE005]/g;

/**
 * Emphasis markers → Markdown, with the spaces html-to-text leaves inside them moved outside. Emphasis
 * that runs across lines is closed at each line end and reopened on the next, since Markdown
 * emphasis can't span lines.
 */
function finish(text) {
  const open = new Map(MARKS.map(([on]) => [on, 0]));
  return text.split("\n").map((line) => {
    // Reopen after the line's own marker (heading, list item, quote) so that still reads as one.
    const lead = /^\s*(?:>\s?)*(?:#{1,6}\s|[*+-]\s|\d{1,3}[.)]\s)?/.exec(line)[0];
    const carried = MARKS.filter(([on]) => open.get(on)).map(([on]) => on).join("");
    for (const ch of line) {
      if (ON.has(ch)) open.set(ch, open.get(ch) + 1);
      else if (OFF.has(ch)) open.set(OFF.get(ch), Math.max(0, open.get(OFF.get(ch)) - 1));
    }
    const closing = MARKS.filter(([on]) => open.get(on)).map(([, off]) => off).reverse().join("");
    let s = lead + carried + line.slice(lead.length) + closing;
    // Drop nested repeats (<b><strong>x</strong></b>) so markers pair up one to one.
    const depth = new Map(MARKS.map(([on]) => [on, 0]));
    s = s.replace(ANY_MARK, (m) => {
      const on = ON.has(m) ? m : OFF.get(m);
      if (m === on) return depth.get(on) ? (depth.set(on, depth.get(on) + 1), "") : (depth.set(on, 1), m);
      if (!depth.get(on)) return "";
      depth.set(on, depth.get(on) - 1);
      return depth.get(on) ? "" : m;
    });
    let prev;
    do {
      prev = s;
      s = s
        .replace(/[\uE000\uE002\uE004](\s*)[\uE001\uE003\uE005]/g, "$1")
        .replace(/([\uE000\uE002\uE004])(\s+)/g, "$2$1")
        .replace(/(\s+)([\uE001\uE003\uE005])/g, "$2$1");
    } while (s !== prev);
    return s.replace(ANY_MARK, (m) => ON.get(m)?.md ?? ON.get(OFF.get(m)).md);
  }).join("\n");
}

/** finish() over the whole output, leaving table lines (whose cells were finished already) alone. */
function finishAll(out) {
  const parts = [];
  let run = [];
  for (const line of out.split("\n")) {
    if (line.startsWith(TABLE_MARK)) {
      if (run.length) parts.push(finish(run.join("\n")));
      run = [];
      parts.push(line);
    } else run.push(line);
  }
  if (run.length) parts.push(finish(run.join("\n")));
  return parts.join("\n");
}

/** HTML mail → Markdown for parseBody, or null when there is no text in it. */
export function htmlToMarkdown(html) {
  if (!html || !String(html).trim()) return null;
  let out;
  try {
    out = convert(String(html), OPTIONS);
  } catch {
    return null;
  }
  const markdown = cleanText(finishAll(out))
    .replace(/[ \t]+$/gm, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  return markdown || null;
}
