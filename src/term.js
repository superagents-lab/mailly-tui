// Terminal drawing primitives: colors, cell widths (CJK and emoji take two cells), cutting and
// wrapping text to a width, and the frame that redraws the screen. Pure functions, no I/O.
// Adapted from board-tui (MIT, same author).

const ESC = "\x1b[";
const fgRgb = (hex) => `38;2;${parseInt(hex.slice(1, 3), 16)};${parseInt(hex.slice(3, 5), 16)};${parseInt(hex.slice(5, 7), 16)}`;
const sgr = (code) => (text) => (text ? `${ESC}${code}m${text}${ESC}0m` : "");

// OSC 8: only ever used for links mailly-tui makes itself, never for links found in mail.
const OSC8_CLOSE = "\x1b]8;;\x1b\\";
const hyperlink = (url, text) => `\x1b]8;;${String(url).replace(/[\x00-\x1f\x7f-\x9f]/g, "")}\x1b\\${text}${OSC8_CLOSE}`;

export function palette(dark = true) {
  const accentHex = dark ? "#6AB0FF" : "#1066C6";
  const upHex = dark ? "#5CE08B" : "#15803D";
  const warnHex = dark ? "#F0B04A" : "#B45309";
  const downHex = dark ? "#F26D7D" : "#DC2626";
  const borderHex = dark ? "#4A5568" : "#94A3B8";
  const mutedHex = dark ? "#8B98A9" : "#64748B";
  const wash = `48;2;${dark ? "27;42;61" : "227;238;251"}`;
  // The selected row of a list that doesn't have the keys: still marked, more quietly.
  const idleWash = `48;2;${dark ? "38;42;50" : "236;239;244"}`;
  const barBg = `48;2;${dark ? "33;38;46" : "232;236;241"}`;
  const cardBg = `48;2;${dark ? "24;29;37" : "243;245;248"}`;
  const washed = (bg) => (text) => `${ESC}${bg}m${text.replaceAll(`${ESC}0m`, `${ESC}0;${bg}m`)}${ESC}0m`;
  return {
    dark,
    bold: sgr("1"),
    italic: sgr("3"),
    strike: sgr("9"),
    dim: sgr(fgRgb(mutedHex)),
    border: sgr(fgRgb(borderHex)),
    brand: sgr(fgRgb(accentHex)),
    brandBold: sgr(`1;${fgRgb(accentHex)}`),
    up: sgr(fgRgb(upHex)),
    warn: sgr(fgRgb(warnHex)),
    warnBold: sgr(`1;${fgRgb(warnHex)}`),
    down: sgr(fgRgb(downHex)),
    downBold: sgr(`1;${fgRgb(downHex)}`),
    link: (text, url) => (text ? hyperlink(url, sgr(`4;${fgRgb(accentHex)}`)(text)) : ""),
    selected: washed(wash),
    selectedIdle: washed(idleWash),
    // The frame (top bar, key hints) and the card that heads each message in the reader.
    bar: washed(barBg),
    card: washed(cardBg),
  };
}

const id = (t) => t;
export const PLAIN = {
  dark: true, bold: id, italic: id, strike: id, dim: id, border: id, brand: id, brandBold: id, up: id, warn: id,
  warnBold: id, down: id, downBold: id, link: id, selected: id, selectedIdle: id, bar: id, card: id,
};

const ANSI_RE = /\x1b\[[0-9;?]*[A-Za-z]|\x1b\]8;;[^\x1b]*\x1b\\/g;

export const strip = (text) => String(text ?? "").replace(ANSI_RE, "");

function isWide(code) {
  return (
    (code >= 0x1100 && code <= 0x115f) ||
    (code >= 0x2e80 && code <= 0xa4cf && code !== 0x303f) ||
    (code >= 0xac00 && code <= 0xd7a3) ||
    (code >= 0xf900 && code <= 0xfaff) ||
    (code >= 0xfe30 && code <= 0xfe4f) ||
    (code >= 0xff00 && code <= 0xff60) ||
    (code >= 0xffe0 && code <= 0xffe6) ||
    (code >= 0x1f300 && code <= 0x1faff) ||
    (code >= 0x20000 && code <= 0x3fffd)
  );
}

export function cells(text) {
  let width = 0;
  for (const ch of strip(text)) {
    width += isWide(ch.codePointAt(0)) ? 2 : 1;
  }
  return width;
}

export function fit(text, width) {
  if (width <= 0) return "";
  const clean = String(text ?? "");
  if (cells(clean) <= width) return clean;
  if (width === 1) return "…";
  let out = "";
  let used = 0;
  for (const ch of clean) {
    const w = isWide(ch.codePointAt(0)) ? 2 : 1;
    if (used + w > width - 1) break;
    out += ch;
    used += w;
  }
  return out + "…";
}

export function clip(line, width) {
  if (width <= 0) return "";
  const raw = String(line ?? "");
  if (cells(raw) <= width) return raw;
  let out = "";
  let used = 0;
  let linked = false;
  const token = /\x1b\[[0-9;?]*[A-Za-z]|\x1b\]8;;[^\x1b]*\x1b\\|[\s\S]/gu;
  for (const [part] of raw.matchAll(token)) {
    if (part.startsWith("\x1b")) {
      out += part;
      if (part.startsWith("\x1b]8;;")) linked = part !== OSC8_CLOSE;
      continue;
    }
    const w = isWide(part.codePointAt(0)) ? 2 : 1;
    if (used + w > width) break;
    out += part;
    used += w;
  }
  // A link cut off mid-text still ends here, so it doesn't run on into the rest of the screen.
  return `${out}${ESC}0m${linked ? OSC8_CLOSE : ""}`;
}

export function padEnd(text, width) {
  const diff = width - cells(text);
  return diff > 0 ? text + " ".repeat(diff) : clip(text, width);
}

export function padStart(text, width) {
  const diff = width - cells(text);
  return diff > 0 ? " ".repeat(diff) + text : clip(text, width);
}

export function spread(left, right, width) {
  const rightW = cells(right);
  if (rightW >= width) return clip(right, width);
  return padEnd(clip(left, width - rightW - 1), width - rightW) + right;
}

/**
 * What to write to redraw a `width` × `height` screen with `lines`, from its top left corner. A
 * line short of the edge clears the rest of its row, and rows below the last line are cleared from
 * the start of the next row: right after a line that fills its row the cursor still sits on that
 * row's last cell, so clearing from there would erase the bottom right corner.
 */
export function screenFrame(lines, width, height) {
  const body = lines.map((line) => (cells(line) < width ? line + "\x1b[K" : line)).join("\r\n");
  return "\x1b[H" + body + (lines.length < height ? "\r\n\x1b[J" : "");
}

/** Wrap plain text into lines of at most `width` cells (handles CJK without spaces too). */
export function wrap(text, width) {
  if (width <= 0) return [];
  const raw = String(text ?? "");
  if (!raw.trim()) return [""];
  const out = [];
  for (const para of raw.split(/\r?\n/)) {
    if (!para.trim()) {
      out.push("");
      continue;
    }
    let line = "";
    let used = 0;
    // Break into tokens: whitespace, ASCII words, or individual wide chars
    const tokens = para.match(/\s+|[!-~]+|./gu) || [];
    for (const tok of tokens) {
      if (/^\s+$/.test(tok)) {
        if (line && used + 1 <= width) {
          line += " ";
          used += 1;
        }
        continue;
      }
      const tw = cells(tok);
      if (used + tw <= width) {
        line += tok;
        used += tw;
        continue;
      }
      if (line) {
        out.push(line.trimEnd());
        line = "";
        used = 0;
      }
      if (tw <= width) {
        line = tok;
        used = tw;
      } else {
        // Hard-break long token
        for (const ch of tok) {
          const cw = isWide(ch.codePointAt(0)) ? 2 : 1;
          if (used + cw > width && line) {
            out.push(line);
            line = "";
            used = 0;
          }
          line += ch;
          used += cw;
        }
      }
    }
    if (line) out.push(line.trimEnd());
  }
  return out;
}

