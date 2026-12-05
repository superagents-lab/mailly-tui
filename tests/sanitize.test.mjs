import assert from "node:assert/strict";
import { test } from "node:test";
import { cleanLine, cleanText } from "../src/sanitize.js";

const noControls = (text) => assert.ok(!/[\x00-\x08\x0b-\x1f\x7f-\x9f]/.test(text), JSON.stringify(text));

test("strips OSC 52 clipboard writes with either terminator", () => {
  assert.equal(cleanText("a\x1b]52;c;cm0gLXJmIH4=\x07b"), "ab");
  assert.equal(cleanText("a\x1b]52;c;cm0gLXJmIH4=\x1b\\b"), "ab");
});

test("strips OSC 8 hyperlinks but keeps their visible text", () => {
  assert.equal(cleanText("\x1b]8;;https://evil.example\x1b\\Your bank\x1b]8;;\x1b\\"), "Your bank");
});

test("strips window title, cursor movement, screen clears and colors", () => {
  assert.equal(cleanText("\x1b]0;pwned\x07x"), "x");
  assert.equal(cleanText("x\x1b[2J\x1b[H\x1b[31mred\x1b[0m"), "xred");
  assert.equal(cleanText("x\x1b[?1049h\x1b[10;20Hy"), "xy");
});

test("an unterminated OSC swallows the rest rather than leaking it", () => {
  assert.equal(cleanText("safe\x1b]52;c;AAAA"), "safe");
});

test("strips DCS, APC and 8-bit C1 forms", () => {
  assert.equal(cleanText("a\x1bPq#0;2;0;0;0\x1b\\b"), "ab");
  assert.equal(cleanText("a\x1b_payload\x1b\\b"), "ab");
  assert.equal(cleanText("a\x9b31mb"), "ab");
  assert.equal(cleanText("a\x9d52;c;AAAA\x07b"), "ab");
});

test("carriage returns cannot overwrite a line; tabs expand", () => {
  assert.equal(cleanText("Pay $10\rPay $9999"), "Pay $10\nPay $9999");
  assert.equal(cleanText("a\r\nb"), "a\nb");
  assert.equal(cleanText("a\tb"), "a    b");
});

test("removes bidi overrides and other controls", () => {
  assert.equal(cleanText("invoice‮fdp.exe"), "invoicefdp.exe");
  const out = cleanText("a\x00\x07\x08\x0b\x0c\x7fb");
  assert.equal(out, "ab");
  noControls(out);
});

test("keeps ordinary text, CJK and emoji", () => {
  assert.equal(cleanText("你好，世界 👋\nsecond line"), "你好，世界 👋\nsecond line");
});

test("cleanLine collapses to one line", () => {
  assert.equal(cleanLine("  Re:\n  your\t order \x1b[1mnow "), "Re: your order now");
});

test("never returns control characters for random input", () => {
  for (let i = 0; i < 2000; i++) {
    let s = "";
    for (let j = 0; j < 40; j++) s += String.fromCharCode(Math.floor(Math.random() * 0xa0));
    const out = cleanText(s);
    for (const ch of out) {
      const code = ch.charCodeAt(0);
      assert.ok(code === 10 || (code >= 0x20 && code !== 0x7f && !(code >= 0x80 && code <= 0x9f)), JSON.stringify(s));
    }
  }
});

test("null and numbers are safe", () => {
  assert.equal(cleanText(null), "");
  assert.equal(cleanLine(42), "42");
});
