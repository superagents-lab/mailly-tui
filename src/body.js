// A mail body on screen: its safe Markdown (markdown.js) laid out by tui's Markdown component, then
// mly's marks read back out of it: link words in the link color, warnings in the warning color, and
// where each link sits, so a click on it can show where it goes.
import { createMarkdown, createStyles, widthOf } from "tui";
import { footnotes, LINK_CLOSE, LINK_OPEN, mailMarkdown, newLinks, parseBody, WARN_CLOSE, WARN_OPEN } from "./markdown.js";
import { cleanText } from "./sanitize.js";

// One Markdown layout per set of styles and theme: tui keeps each source laid out per width.
const layouts = new WeakMap();
function markdownFor(styles, theme) {
  let byTheme = layouts.get(styles);
  if (!byTheme) layouts.set(styles, (byTheme = new Map()));
  if (!byTheme.has(theme)) byTheme.set(theme, createMarkdown(styles, theme));
  return byTheme.get(theme);
}

/**
 * Takes the marks out of laid-out lines. Inside LINK_OPEN…LINK_CLOSE the text gets `linkStyle`, and
 * its place on each row is recorded with the link's number (the `[n]` it ends with); inside
 * WARN_OPEN…WARN_CLOSE it gets `warnStyle`. Returns { lines, areas: [{ row, x0, x1, n }] }.
 */
export function readMarks(lines, linkStyle, warnStyle) {
  const out = [];
  const areas = [];
  let link = null; // { segments: [{ row, x0, x1 }], text }
  let warn = false;
  lines.forEach((line, row) => {
    const spans = [];
    let x = 0;
    if (link) link.segments.push({ row, x0: 0, x1: 0 });
    for (const span of line) {
      let buf = "";
      let bufStyle = null;
      const flush = () => {
        if (!buf) return;
        spans.push({ text: buf, style: bufStyle });
        x += widthOf(buf);
        buf = "";
      };
      for (const ch of span.text) {
        if (ch === LINK_OPEN) {
          flush();
          link = { segments: [{ row, x0: x, x1: x }], text: "" };
          continue;
        }
        if (ch === LINK_CLOSE) {
          flush();
          if (link) {
            link.segments.at(-1).x1 = x;
            const n = Number(/\[(\d+)\]$/.exec(link.text)?.[1]);
            if (n) for (const s of link.segments) if (s.x1 > s.x0) areas.push({ ...s, n });
          }
          link = null;
          continue;
        }
        if (ch === WARN_OPEN || ch === WARN_CLOSE) {
          flush();
          warn = ch === WARN_OPEN;
          continue;
        }
        const style = warn ? warnStyle : link ? linkStyle : span.style;
        if (style !== bufStyle) {
          flush();
          bufStyle = style;
        }
        buf += ch;
        if (link) link.text += ch;
      }
      flush();
    }
    if (link) link.segments.at(-1).x1 = x;
    out.push(spans);
  });
  return { lines: out, areas };
}

// Parsed bodies, kept with the body object they came from.
const parsed = new WeakMap();
function blocksOf(body) {
  if (!parsed.has(body)) parsed.set(body, parseBody(body.markdown));
  return parsed.get(body);
}

/**
 * A body laid out `columns` wide: { lines, areas }. `body` is { markdown } (HTML mail) or { text }
 * (plain mail, never read as Markdown). `links` numbers links across a thread.
 */
export function layoutBody(body, columns, { styles, theme, linkStyle, warnStyle, showQuotes = false, links = newLinks() }) {
  const { source } = body.markdown != null ? mailMarkdown(blocksOf(body), { showQuotes, links }) : plainMarkdown(body.text, showQuotes);
  const laid = markdownFor(styles, theme).lines(source, Math.max(1, columns));
  return readMarks(laid, linkStyle, warnStyle);
}

/** Plain text as safe Markdown: every line kept, nothing read as Markdown, quotes folded. */
function plainMarkdown(text, showQuotes) {
  const blocks = [];
  for (const line of String(text ?? "").split("\n")) {
    if (!line.trim()) blocks.push({ type: "gap" });
    else if (/^\s*>/.test(line)) blocks.push({ type: "quote", spans: [{ text: line.replace(/^\s*>\s?/, "") }] });
    else blocks.push({ type: "text", spans: [{ text: line.replace(/\s+$/, "") }] });
  }
  return mailMarkdown(blocks, { showQuotes });
}

/**
 * A body laid out as plain text `width` wide: { lines, footnotes, areas, used }. What a reply quotes,
 * and what the tests read. `plain` reads it as plain text, not Markdown.
 */
export function bodyText(markdown, width = 72, { showQuotes = true, links = newLinks(), plain = false } = {}) {
  const { source, used } = plain ? plainMarkdown(cleanText(markdown), showQuotes) : mailMarkdown(parseBody(cleanText(markdown)), { showQuotes, links });
  const laid = readMarks(markdownFor(plainStyles, undefined).lines(source, width), 0, 0);
  const lines = laid.lines.map((spans) => spans.map((s) => s.text).join("").replace(/\s+$/, ""));
  return { lines, footnotes: footnotes(used, links), areas: laid.areas, used };
}
const plainStyles = createStyles();

/**
 * A body's Markdown as plain text, for quoting in a reply: laid out the way the reader shows it
 * (tables in columns, quotes kept), with the links listed by number under it.
 */
export function readableBody(markdown, width = 72) {
  const { lines, footnotes: notes } = bodyText(markdown, width);
  return [...lines, ...(notes.length ? ["", ...notes] : [])].join("\n").trim();
}
