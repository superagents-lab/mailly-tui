import assert from "node:assert/strict";
import { test } from "node:test";
import { htmlToMarkdown } from "../src/html.js";
import { bodyLines, parseBody } from "../src/markdown.js";
import { readableBody } from "../src/model.js";
import { cells, palette, PLAIN, strip } from "../src/term.js";

const show = (html, width = 80) => {
  const r = bodyLines(parseBody(htmlToMarkdown(html) ?? ""), width, PLAIN);
  return { text: r.lines.join("\n"), lines: r.lines, footnotes: r.footnotes };
};

test("text, emphasis and Markdown-looking characters come through as written", () => {
  assert.equal(show("a <b> hi </b> c").text, "a hi c");
  assert.equal(show("<p>1. not a list * star [x](y) #tag _u_ e-mail</p>").text, "1. not a list * star [x](y) #tag _u_ e-mail");
  assert.equal(show("<b>one<br>two</b> three").text, "one\ntwo three");
  assert.equal(show("<h2><b>Title</b></h2><p>body</p>").text, "Title\n\nbody");
  assert.equal(show("<ul><li>a</li><li>b<ul><li>c</li></ul></li></ul>").text, "• a\n• b\n  • c");
});

test("hidden text, pixels, inline images and scripts are left out", () => {
  const html = "<div style=\"display: none; max-height:0\">preheader‌‌</div><style>p{}</style><script>alert(1)</script>"
    + "<p>Hello<img src=\"https://t.example/o.gif\" width=\"1\" height=\"1\"><img src=\"data:image/png;base64,AAAA\"></p>"
    + "<p><img src=\"https://x.example/logo.png\" alt=\"Acme\"></p>";
  assert.equal(show(html).text, "Hello\n\n[image: Acme]");
});

test("escape sequences written as entities never reach the terminal", () => {
  const r = show("<p>a &#27;]0;pwned&#7; b &#27;[2J c &#x202E;txt.exe</p>");
  assert.doesNotMatch(r.text, /[\x1b\x07‮]/);
});

test("links become footnotes, and a link whose words name another site is flagged", () => {
  const r = show("<p><a href=\"https://evil.example/steal\">https://yourbank.example/login</a> and <a href=\"javascript:alert(1)\">this</a></p>");
  assert.equal(r.text, "https://yourbank.example/login[1] (goes to evil.example) and this");
  assert.deepEqual(r.footnotes, ["[1] evil.example/steal"]);
});

test("text that copies the table marker is just text", () => {
  assert.equal(show("<p>{\"rows\":[{\"cells\":[{\"text\":\"x\"}]}]}</p>").text, "{\"rows\":[{\"cells\":[{\"text\":\"x\"}]}]}");
});

const DATA = "<table><thead><tr><th>Item</th><th>Qty</th><th>Price</th></tr></thead><tbody>"
  + "<tr><td>Apple <a href=\"https://shop.example/a\">info</a></td><td>3</td><td>$1.20</td></tr>"
  + "<tr><td>日本の梨</td><td>12</td><td>$10.00</td></tr></tbody></table>";

test("a data table is laid out in columns, numbers to the right", () => {
  const r = show(DATA);
  assert.deepEqual(r.lines, [
    "Item           Qty  Price",
    "──────────────────────────",
    "Apple info[1]    3   $1.20",
    "日本の梨        12  $10.00",
  ]);
  assert.deepEqual(r.footnotes, ["[1] shop.example/a"]);
});

test("a table too wide for the pane becomes one line per cell", () => {
  const r = show(DATA, 16);
  assert.equal(r.text, "Item: Apple\n  info[1]\nQty: 3\nPrice: $1.20\n\nItem: 日本の梨\nQty: 12\nPrice: $10.00");
});

test("layout tables are read as blocks", () => {
  const layout = "<table role=\"presentation\"><tr><td><p>Hello there</p></td><td>Side</td></tr></table>";
  assert.equal(show(layout).text, "Hello there\n\nSide");
  const nested = "<table><tr><td><table><tr><td>a</td><td>b</td></tr></table></td></tr><tr><td>c</td></tr></table>";
  assert.equal(show(nested).text, "a\nb\nc");
  const rows = "<table><tr><td>Plan</td><td>Pro</td></tr><tr><td>Alerts</td><td>100</td></tr><tr><td>Seats</td><td>5</td></tr></table>";
  assert.equal(show(rows).text, "Plan    Pro\nAlerts  100\nSeats   5", "rows of short cells are data too");
});

test("every line fits, tables included, at any width", () => {
  const html = `${DATA}<table><tr><th>${"long header ".repeat(8)}</th><th>b</th></tr><tr><td>${"x".repeat(90)}</td><td>${"長い".repeat(30)}</td></tr></table>`
    + "<h1>" + "見出し".repeat(40) + "</h1><p><a href=\"https://e.example/" + "z".repeat(200) + "\">" + "y".repeat(100) + "</a></p>";
  for (const colors of [PLAIN, palette(true)]) {
    for (const width of [10, 23, 40, 79, 120]) {
      const r = bodyLines(parseBody(htmlToMarkdown(html)), width, colors);
      for (const line of [...r.lines, ...r.footnotes]) assert.ok(cells(strip(line)) <= width, `${width}: ${cells(strip(line))} "${strip(line)}"`);
    }
  }
});

test("a reply quotes a table as plain columns", () => {
  assert.equal(readableBody(htmlToMarkdown(DATA)), "Item           Qty  Price\n──────────────────────────\nApple info[1]    3   $1.20\n日本の梨        12  $10.00\n\n[1] shop.example/a");
});

test("empty or broken HTML gives nothing, so the text body is used", () => {
  assert.equal(htmlToMarkdown(""), null);
  assert.equal(htmlToMarkdown("<div style=\"display:none\">x</div>"), null);
  assert.equal(htmlToMarkdown("<p>unclosed <b>bold"), "unclosed **bold**");
});

test("struck-out text keeps its line through it", () => {
  const md = htmlToMarkdown("<p>Was <s>$99</s> now <del> $49 </del>, <strike>gone</strike><b><s>both</s></b></p>");
  assert.equal(md.replace(/ +/g, " "), "Was ~~$99~~ now ~~$49~~ , ~~gone~~**~~both~~**");
  const spans = parseBody(md)[0].spans;
  assert.deepEqual(spans.filter((x) => x.strike).map((x) => x.text), ["$99", "$49", "gone", "both"]);
  const colored = bodyLines(parseBody(md), 80, palette(true)).lines.join("");
  assert.match(colored, /\x1b\[9m\$99/);
  assert.equal(show("<p>a <s>b<br>c</s> d</p>").text, "a b\nc d");
  assert.equal(show("<p>about ~2 days, ~~not html~~</p>").text, "about ~2 days, ~~not html~~");
});
