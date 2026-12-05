// Mailly REST client: only the routes mailly-tui uses. Every request carries the session's
// credential; a 401 refreshes the OAuth token once and retries.
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { AuthError } from "./auth.js";

const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
const USER_AGENT = `mailly-tui/${pkg.version}`;

export class ApiError extends Error {
  constructor(status, message, data = {}) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.data = data;
  }
}

export class MaillyClient {
  constructor(session, { fetchImpl = fetch } = {}) {
    this.session = session;
    this.fetchImpl = fetchImpl;
  }

  async request(method, path, { query, body, headers = {}, signal } = {}) {
    const url = new URL(this.session.apiUrl + path);
    for (const [key, value] of Object.entries(query || {})) {
      if (value !== undefined && value !== null && value !== "") url.searchParams.set(key, String(value));
    }
    const send = async (forceRefresh) => this.fetchImpl(url, {
      method,
      signal,
      headers: {
        accept: "application/json",
        "user-agent": USER_AGENT,
        authorization: await this.session.authorization({ forceRefresh }),
        ...(body !== undefined ? { "content-type": "application/json" } : {}),
        ...headers,
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    let res = await send(false);
    if (res.status === 401 && this.session.kind === "oauth") res = await send(true);
    const data = await res.json().catch(() => ({}));
    if (res.status === 401) throw new AuthError("Mailly refused your sign-in. Run `mly login`.", { needsLogin: true });
    if (!res.ok || data.success === false) {
      const message = data.error || data.message || `HTTP ${res.status}`;
      throw new ApiError(res.status, res.status === 403 && data.code === "insufficient_scope"
        ? `Your sign-in doesn't allow this (${message}). Run \`mly login\` and keep that permission checked.`
        : message, data);
    }
    return data;
  }

  me() {
    return this.request("GET", "/me");
  }

  addresses() {
    return this.request("GET", "/inbox/addresses");
  }

  /**
   * Conversations, newest first. `folder` is "inbox" or "quarantine" (held as spam); `unread` lists
   * only those with unread mail. The first page also carries unread_threads, the total unread.
   */
  threads({ cursor, q, limit = 50, folder = "inbox", addressId, unread = false } = {}) {
    return this.request("GET", "/inbox/threads", {
      query: {
        cursor, q, limit, ...(q ? { match: "fuzzy" } : {}), ...(folder !== "inbox" ? { folder } : {}),
        address_id: addressId, ...(unread ? { unread: "true" } : {}),
      },
    });
  }

  thread(threadId, { folder = "inbox" } = {}) {
    return this.request("GET", `/inbox/threads/${encodeURIComponent(threadId)}`, { query: folder !== "inbox" ? { folder } : {} });
  }

  /** The body as text and HTML (without format, Mailly returns both). */
  content(messageId, { stripQuotes = false } = {}) {
    return this.request("GET", `/inbox/messages/${encodeURIComponent(messageId)}/content`, {
      query: { strip_quotes: stripQuotes ? "true" : undefined },
    });
  }

  /** Long-polls up to `timeout` seconds for new inbound mail after `cursor`. */
  wait({ cursor, timeout = 25, signal } = {}) {
    return this.request("GET", "/inbox/messages/wait", { query: { cursor, timeout }, signal });
  }

  setThreadRead(threadId, isRead, { folder = "inbox" } = {}) {
    return this.request("PATCH", `/inbox/threads/${encodeURIComponent(threadId)}/read-state`, {
      body: { is_read: isRead, ...(folder !== "inbox" ? { folder } : {}) },
    });
  }

  drafts() {
    return this.request("GET", "/mail-drafts");
  }

  editDraft(id, { text, revision }) {
    return this.request("PATCH", `/mail-drafts/${encodeURIComponent(id)}`, { body: { text, revision } });
  }

  discardDraft(id, revision) {
    return this.request("POST", `/mail-drafts/${encodeURIComponent(id)}/discard`, { body: { revision } });
  }

  /** Sends exactly the reviewed text of this revision; Mailly refuses (409) if it changed. */
  approveDraft(id, { revision, text }) {
    return this.request("POST", `/mail-drafts/${encodeURIComponent(id)}/approve`, { body: { revision, text } });
  }

  /** Sends a reply. Retrying with the same key never sends twice. */
  reply(messageId, { text, cc, replyAll = false }, idempotencyKey = randomUUID()) {
    return this.request("POST", `/inbox/messages/${encodeURIComponent(messageId)}/reply`, {
      body: { text, ...(cc?.length ? { cc } : {}), ...(replyAll ? { reply_all: true } : {}) },
      headers: { "idempotency-key": idempotencyKey },
    });
  }

  sendEmail({ from, to, cc, subject, text }) {
    return this.request("POST", "/send-email", {
      body: { fromEmail: from, to, subject, text, emailType: "transactional", ...(cc?.length ? { cc: cc.join(",") } : {}) },
    });
  }
}
