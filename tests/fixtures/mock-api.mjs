// A small stand-in for the Mailly REST API: enough routes and data for mailly-tui's tests, and for
// running the TUI by hand (`node tests/fixtures/mock-api.mjs` prints the URL to use as --api-url).
// It includes hostile mail (escape sequences, bidi tricks, a link whose words lie) on purpose.
import { createServer } from "node:http";

const now = Math.floor(Date.now() / 1000);

export function fixtureData() {
  const messages = [
    {
      id: "m1", thread_id: "t1", direction: "inbound", from_name: "Ada Lovelace", from_address: "ada@example.com",
      to_address: "me@example.com", subject: "Question about the Pro plan", snippet: "Hi! Does Pro include alerts?",
      text_body: "Hi!\n\nDoes Pro include price alerts?\n\nThanks,\nAda", is_read: 0, received_at: now - 600,
      attachments: [], to_recipients: [{ address: "me@example.com", name: null }], cc_recipients: [],
      markdown: "Hi!\n\nDoes **Pro** include price alerts? See [our pricing](https://example.com/pricing).\n\nThanks,\nAda",
      html: "<p>Hi!</p><p>Does <b>Pro</b> include price alerts? See <a href=\"https://example.com/pricing\">our pricing</a>.</p>"
        + "<table><tr><th>Plan</th><th>Alerts</th></tr><tr><td>Free</td><td>3</td></tr><tr><td>Pro</td><td>100</td></tr></table><p>Thanks,<br>Ada</p>",
    },
    {
      id: "m2", thread_id: "t2", direction: "inbound", from_name: "Mallory \x1b]0;pwned\x07Evil", from_address: "mallory@evil.example",
      to_address: "me@example.com", subject: "Urgent\x1b[2J invoice‮fdp.exe", snippet: "Pay now",
      text_body: "Pay now\x1b]52;c;cm0gLXJmIH4=\x07 or else\rOverwritten", is_read: 0, received_at: now - 7200,
      attachments: [{ filename: "invoice‮fdp.exe", size: 20480 }], to_recipients: [], cc_recipients: [],
      markdown: "Click [https://yourbank.example/login](https://evil.example/steal) now.\n\n> earlier quoted line\n> another quoted line",
      html: "<div style=\"display:none\">preheader \x1b]0;x\x07</div><p>Click <a href=\"https://evil.example/steal\">https://yourbank.example/login</a> now &#27;[2J.</p>"
        + "<blockquote>earlier quoted line<br>another quoted line</blockquote>",
    },
    {
      id: "m3", thread_id: "t3", direction: "inbound", from_name: "王小明", from_address: "xm@example.cn",
      to_address: "me@example.com", subject: "关于数据同步的问题", snippet: "你好，数据能同步吗？",
      text_body: "你好，\n\n数据能在手机和电脑之间同步吗？\n\n谢谢", is_read: 1, received_at: now - 86400 * 2,
      attachments: [], to_recipients: [], cc_recipients: [{ address: "team@example.cn", name: "Team" }],
      markdown: "你好，\n\n数据能在手机和电脑之间同步吗？\n\n谢谢",
    },
    {
      id: "m4", thread_id: "t3", direction: "outbound", from_name: null, from_address: "me@example.com",
      to_address: "xm@example.cn", subject: "Re: 关于数据同步的问题", snippet: "可以的",
      text_body: "可以的，登录同一个账号即可。", is_read: 1, received_at: now - 86400,
      attachments: [], to_recipients: [], cc_recipients: [], markdown: "可以的，登录同一个账号即可。",
    },
    {
      id: "m5", thread_id: "t5", direction: "inbound", folder: "quarantine", quarantine_reason: "Failed SPF and DMARC",
      from_name: "Prize Desk", from_address: "win@prize.example", to_address: "sales@example.com",
      subject: "You won a prize", snippet: "Claim it now", text_body: "Claim it now", is_read: 0, received_at: now - 3600,
      attachments: [], to_recipients: [], cc_recipients: [], markdown: "Claim it now",
    },
  ];
  const drafts = [
    { id: "d1", workspace_id: "x", anchor_email_id: "m1", thread_id: "t1", text: "Hi Ada,\n\nYes, Pro includes price alerts.\n\nBest,\nSam", revision: 1, status: "pending", cc: [], created_at: now - 300, updated_at: now - 300, review_url: "https://mailly.site/r/secret" },
    { id: "d2", workspace_id: "x", anchor_email_id: "m3", thread_id: "t3", text: "old", revision: 3, status: "sent", cc: [], created_at: now - 9000, updated_at: now - 9000 },
  ];
  return { messages, drafts, sent: [], replies: [], readState: [], waitQueue: [] };
}

function threadsOf(data, folder = "inbox", addressId) {
  const address = addressId === "a2" ? "sales@example.com" : addressId === "a1" ? "me@example.com" : null;
  const byThread = new Map();
  for (const m of data.messages) {
    if ((m.folder || "inbox") !== folder) continue;
    if (address && m.to_address !== address && m.from_address !== address) continue;
    if (!byThread.has(m.thread_id)) byThread.set(m.thread_id, []);
    byThread.get(m.thread_id).push(m);
  }
  return [...byThread.entries()].map(([id, list]) => {
    const latest = list.reduce((a, b) => (b.received_at > a.received_at ? b : a));
    return {
      thread_id: id,
      message_count: list.length,
      unread_count: list.filter((m) => !m.is_read && m.direction === "inbound").length,
      last_received_at: latest.received_at,
      latest_message: strip(latest),
    };
  }).sort((a, b) => b.last_received_at - a.last_received_at);
}

const strip = ({ markdown, html, ...m }) => m;

export function startMockApi({ data = fixtureData(), token = "test-key", port = 0, failNext = {} } = {}) {
  const log = [];
  const server = createServer(async (req, res) => {
    let raw = "";
    for await (const chunk of req) raw += chunk;
    const body = raw ? JSON.parse(raw) : undefined;
    const url = new URL(req.url, "http://localhost");
    const path = url.pathname;
    log.push({ method: req.method, path, body, headers: req.headers, query: Object.fromEntries(url.searchParams) });
    const send = (status, json) => {
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify(json));
    };
    if (req.headers.authorization !== `Bearer ${token}`) return send(401, { success: false, error: "Invalid API key" });
    const failKey = `${req.method} ${path}`;
    if (failNext[failKey]) {
      const status = failNext[failKey];
      delete failNext[failKey];
      return send(status, { success: false, error: `forced ${status}` });
    }
    let m;
    if (path === "/me") return send(200, { success: true, email: "me@example.com", credential_type: "api_key", scopes: ["mail:read", "mail:draft", "mail:send", "workspace:manage"] });
    if (path === "/inbox/addresses") return send(200, { success: true, addresses: [{ id: "a1", address: "me@example.com" }, { id: "a2", address: "sales@example.com" }], domains: [] });
    if (path === "/inbox/threads") {
      const q = (url.searchParams.get("q") || "").toLowerCase();
      const matching = threadsOf(data, url.searchParams.get("folder") || "inbox", url.searchParams.get("address_id")).filter((t) => !q || JSON.stringify(t.latest_message).toLowerCase().includes(q));
      const list = url.searchParams.get("unread") === "true" ? matching.filter((t) => t.unread_count > 0) : matching;
      return send(200, { success: true, threads: list, cursor: null, ...(url.searchParams.get("cursor") ? {} : { unread_threads: matching.filter((t) => t.unread_count > 0).length }) });
    }
    if ((m = /^\/inbox\/threads\/([^/]+)$/.exec(path))) {
      const folder = url.searchParams.get("folder") || "inbox";
      const list = data.messages.filter((x) => x.thread_id === m[1] && (x.folder || "inbox") === folder).sort((a, b) => a.received_at - b.received_at);
      return list.length ? send(200, { success: true, thread_id: m[1], messages: list.map(strip) }) : send(404, { success: false, error: "Thread not found" });
    }
    if ((m = /^\/inbox\/threads\/([^/]+)\/read-state$/.exec(path)) && req.method === "PATCH") {
      const folder = body.folder || "inbox";
      for (const x of data.messages) if (x.thread_id === m[1] && x.direction === "inbound" && (x.folder || "inbox") === folder) x.is_read = body.is_read ? 1 : 0;
      data.readState.push({ thread: m[1], is_read: body.is_read, folder });
      return send(200, { success: true });
    }
    if ((m = /^\/inbox\/messages\/([^/]+)\/content$/.exec(path))) {
      const msg = data.messages.find((x) => x.id === m[1]);
      if (!msg) return send(404, { success: false, error: "Email not found" });
      let md = msg.markdown;
      if (url.searchParams.get("strip_quotes") === "true") md = md.split("\n").filter((l) => !l.startsWith(">")).join("\n");
      if (url.searchParams.get("format") === "markdown") return send(200, { success: true, content: { markdown: md } });
      let html = msg.html ?? null;
      if (html && url.searchParams.get("strip_quotes") === "true") html = html.replace(/<blockquote>[^]*?<\/blockquote>/g, "");
      return send(200, { success: true, content: { text: msg.text_body, html } });
    }
    if (path === "/inbox/messages/wait") {
      const timeout = Number(url.searchParams.get("timeout") || 25);
      const next = data.waitQueue.shift();
      if (next) {
        data.messages.push(next);
        return send(200, { success: true, messages: [strip(next)], cursor: `c${Date.now()}`, timed_out: false });
      }
      await new Promise((r) => setTimeout(r, Math.min(timeout, 1) * 1000));
      return send(200, { success: true, messages: [], cursor: `c${Date.now()}`, timed_out: true });
    }
    if ((m = /^\/inbox\/messages\/([^/]+)\/reply$/.exec(path)) && req.method === "POST") {
      const key = req.headers["idempotency-key"];
      if (!data.replies.some((r) => r.key === key)) data.replies.push({ anchor: m[1], key, ...body });
      return send(200, { success: true, id: `r-${key}` });
    }
    if (path === "/send-email" && req.method === "POST") {
      data.sent.push(body);
      return send(200, { success: true, id: `s${data.sent.length}` });
    }
    if (path === "/mail-drafts" && req.method === "GET") return send(200, { success: true, drafts: data.drafts });
    if ((m = /^\/mail-drafts\/([^/]+)$/.exec(path)) && req.method === "PATCH") {
      const d = data.drafts.find((x) => x.id === m[1]);
      if (!d || d.revision !== body.revision || d.status !== "pending") return send(409, { success: false, error: "Draft was modified" });
      d.text = body.text;
      d.revision++;
      return send(200, { success: true, draft: d });
    }
    if ((m = /^\/mail-drafts\/([^/]+)\/discard$/.exec(path))) {
      const d = data.drafts.find((x) => x.id === m[1]);
      if (!d || d.revision !== body.revision) return send(409, { success: false, error: "changed" });
      d.status = "discarded";
      return send(200, { success: true });
    }
    if ((m = /^\/mail-drafts\/([^/]+)\/approve$/.exec(path))) {
      const d = data.drafts.find((x) => x.id === m[1]);
      if (!d || d.revision !== body.revision || d.text !== body.text) return send(409, { success: false, error: "Draft has changed" });
      d.status = "sent";
      return send(200, { success: true, draft: d });
    }
    return send(404, { success: false, error: `no route ${req.method} ${path}` });
  });
  return new Promise((resolve) => {
    server.listen(port, "127.0.0.1", () => {
      resolve({ url: `http://127.0.0.1:${server.address().port}`, data, log, failNext, close: () => new Promise((r) => server.close(r)) });
    });
  });
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const api = await startMockApi({ port: Number(process.env.PORT || 0) });
  console.log(`Mock Mailly API on ${api.url} (token: test-key)`);
  console.log(`Try: MAILLY_API_KEY=test-key MAILLY_TUI_HOME=$(mktemp -d) node bin/mailly-tui.js --api-url ${api.url}`);
  // New mail shows up every 20 seconds, to watch live updates.
  let n = 0;
  setInterval(() => {
    n++;
    api.data.waitQueue.push({
      id: `live${n}`, thread_id: `live${n}`, direction: "inbound", from_name: "Live Sender", from_address: "live@example.com",
      to_address: "me@example.com", subject: `Live message ${n}`, snippet: "Arrived while you watched", text_body: "Hello again",
      is_read: 0, received_at: Math.floor(Date.now() / 1000), attachments: [], markdown: "Hello again",
    });
  }, 20_000);
}
