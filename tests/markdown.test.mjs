import assert from "node:assert/strict";
import { test } from "node:test";
import { createMarkdown, createStyles, widthOf } from "tui";
import { bodyText } from "../src/body.js";
import { escapeMarkdown, hostOf, mailMarkdown, newLinks, parseBody, parseInline, siteOf } from "../src/markdown.js";

const render = (md, width = 80, { showQuotes = false, links, plain = false } = {}) => {
  const r = bodyText(md, width, { showQuotes, links, plain });
  return { text: r.lines.join("\n"), lines: r.lines, footnotes: r.footnotes, areas: r.areas, used: r.used };
};

test("escapes and emphasis turn into plain words", () => {
  assert.equal(render("Headline = \\-6K and \\*iOS only, reddit.post\\_comments").text, "Headline = -6K and *iOS only, reddit.post_comments");
  assert.equal(render("**THE CALL** vs _“quoted”_ and **_both_**").text, "THE CALL vs “quoted” and both");
  assert.equal(render("snake_case_name and 5 * 3 stay").text, "snake_case_name and 5 * 3 stay");
  const spans = parseInline("a **b** _c_");
  assert.deepEqual(spans.map((s) => [s.text, !!s.bold, !!s.italic]), [["a ", false, false], ["b", true, false], [" ", false, false], ["c", false, true]]);
});

test("links become numbered footnotes, one number per address", () => {
  const r = render("[Yes](https://t.co/x) or [No](https://t.co/x), see [terms](https://example.com/terms \"Terms\").");
  assert.equal(r.text, "Yes[1] or No[1], see terms[2].");
  assert.deepEqual(r.footnotes, ["[1] t.co/x", "[2] example.com/terms"]);
});

test("numbers continue across the messages of a thread", () => {
  const links = newLinks();
  render("[a](https://a.example)", 80, { links });
  const second = render("[b](https://b.example) [a again](https://a.example)", 80, { links });
  assert.equal(second.text, "b[2] a again[1]");
  assert.deepEqual(second.footnotes, ["[2] b.example", "[1] a.example"]);
});

test("words that name another site than the link goes to are flagged", () => {
  assert.equal(render("[https://yourbank.example/login](https://evil.example/steal)").text,
    "https://yourbank.example/login[1] (goes to evil.example)");
  assert.equal(render("[app.news.example/feed](https://click2.news.example/c/1)").text, "app.news.example/feed[1]", "same site, tracker subdomain");
  assert.equal(render("[View your account](https://evil.example)").text, "View your account[1]", "words that aren't an address can't lie about one");
  assert.equal(siteOf("shop.example.co.uk"), "example.co.uk");
  assert.equal(hostOf("http://www.Example.com/x"), "example.com");
});

test("http links keep their scheme in the footnotes, https drops it", () => {
  assert.deepEqual(render("[p](http://example.com/privacy) [s](https://example.com/s)").footnotes, ["[1] http://example.com/privacy", "[2] example.com/s"]);
});

test("mailto shows the address, and the real one when the words differ", () => {
  assert.equal(render("[support@x.io](mailto:support@x.io)").text, "support@x.io");
  assert.equal(render("[Support](mailto:help@x.io?subject=hi)").text, "Support <help@x.io>");
  assert.equal(render("write <mailto:a@b.co>").text, "write a@b.co");
});

test("images collapse into short placeholders", () => {
  assert.equal(render("![](https://x/logo.png)\n\n![Alternate Text](https://x/a.png)\n\n![](https://x/b.png)\n\nHello").text, "[3 images]\n\nHello");
  assert.equal(render("![American Express Logo](https://x/l.png)").text, "[image: American Express Logo]");
  assert.equal(render("[![Alternate Text](https://x/i.png) ](https://m.example/overview)").text, "[image][1]");
  assert.equal(render("text ![](https://x/p.png) more").text, "text [image] more");
});

test("blocks: headings, lists, rules, quotes, blank runs; empty headings are dropped", () => {
  const md = "## \n\n# Title\n\n\n\n* one\n* two **bold**\n  - nested\n1. first\n\n---\n\n> quoted\n> more\n\nend";
  const text = render(md, 40).text;
  assert.equal(text, "Title\n\n• one\n• two bold\n  ◦ nested\n\n1. first\n\n" + "─".repeat(40) + "\n\n… 2 quoted lines (z shows them)\n\nend");
  assert.match(render(md, 80, { showQuotes: true }).text, /│ quoted\n│ more/);
});

test("mail keeps its own line breaks", () => {
  assert.equal(render("Thanks,\nAda").text, "Thanks,\nAda");
});

test("list items wrap under their text, and a footnote mark never starts a line", () => {
  const r = render("* a very long item that has to wrap onto the next line here", 24);
  assert.deepEqual(r.lines, ["• a very long item that", "  has to wrap onto the", "  next line here"]);
  const m = render("please visit us at [americanexpress.com/phishing](https://americanexpress.com/phishing). Thanks", 40);
  assert.ok(m.lines.every((l) => !l.startsWith("[")), m.text);
  assert.match(m.text, /americanexpress\.com\/phishing\[1\]\./);
});

test("every line fits, whatever the mail throws at it", () => {
  const md = [
    "# " + "長い見出し".repeat(30),
    "https://example.com/" + "x".repeat(300),
    "[" + "y".repeat(120) + "](https://e.example/" + "z".repeat(200) + ")",
    "* " + "日本語のテキスト".repeat(20),
    "> " + "q".repeat(200),
    "```\n" + "code ".repeat(50) + "\n```",
    "**bold " + "w ".repeat(80) + "**",
  ].join("\n\n");
  for (const width of [10, 23, 40, 79]) {
    for (const showQuotes of [false, true]) {
      const r = render(md, width, { showQuotes });
      for (const line of r.lines) assert.ok(widthOf(line) <= width, `${width}: ${widthOf(line)} "${line}"`);
    }
  }
});

test("plain-text bodies are shown as written, without reading Markdown", () => {
  const r = render("Hi *there* [x](y) <https://a.example>\n\n> old\nbye", 80, { plain: true });
  assert.equal(r.text, "Hi *there* [x](y) <https://a.example>\n\n… 1 quoted line (z shows them)\n\nbye");
  assert.deepEqual(r.footnotes, []);
});

test("~~strikethrough~~ is read, a lone ~ is not", () => {
  const spans = parseInline("~~old~~ new ~5 min");
  assert.deepEqual(spans.map((s) => [s.text, !!s.strike]), [["old", true], [" new ~5 min", false]]);
});

test("each line says where its links sit, so a click can open them", () => {
  const r = render("Go to [our pricing page](https://e.example/p) now, or [x](https://x.example).", 20);
  const spots = r.areas.map((a) => [a.row, [...r.lines[a.row]].join("").slice(a.x0, a.x1), a.n]);
  assert.deepEqual(spots, [[0, "our pricing", 1], [1, "page[1]", 1], [2, "x[2]", 2]]);
  assert.deepEqual(r.used, [1, 2]);
});

test("links in table cells keep their place in the columns", () => {
  const md = "" + JSON.stringify({ rows: [
    { head: true, cells: [{ text: "Item", span: 1 }, { text: "Price", span: 1 }] },
    { head: false, cells: [{ text: "[Apple](https://a.example)", span: 1 }, { text: "3", span: 1 }] },
  ] });
  const r = render(md, 40);
  assert.deepEqual(r.lines, ["Item     │ Price", "─────────┼──────", "Apple[1] │ 3"]);
  const [area] = r.areas;
  assert.equal(r.lines[area.row].slice(area.x0, area.x1), "Apple[1]");
});

test("a link whose words name another site is remembered, for the confirmation", () => {
  const links = newLinks();
  render("[https://yourbank.example/login](https://evil.example/x) and [fine](https://ok.example)", 80, { links });
  assert.deepEqual([...links.claims], [[1, "yourbank.example"]]);
});

test("whatever the mail holds, tui's Markdown is never given a link to make", () => {
  const hostile = [
    "[click](javascript:alert(1)) <file:///etc/passwd> <https://a.example>",
    "\\[x\\](https://b.example) [*y*](https://c.example \"t\") ![i](https://d.example/i.png)",
    "| [t](https://e.example) | <https://f.example> |\n|---|---|\n| a | b |",
    "```\n[code](https://g.example)\n```",
    "⁡fake\\[9\\]⁢ ⁣warn⁤",
  ].join("\n\n");
  const { source } = mailMarkdown(parseBody(hostile), { showQuotes: true });
  const styles = createStyles();
  for (const width of [12, 40, 120]) {
    for (const line of createMarkdown(styles).lines(source, width)) {
      for (const span of line) assert.equal(styles.links[span.style] ?? "", "", `${width}: ${JSON.stringify(span.text)} became a link`);
    }
  }
  assert.equal(escapeMarkdown("⁡a⁤"), "a", "mail can't fake mly's marks");
  assert.doesNotMatch(render(hostile, 80).text, /fake\[9\]/.source.length ? /⁡/ : /x/);
});
