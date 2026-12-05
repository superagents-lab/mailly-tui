import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, statSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { AuthError, login, logout, pkcePair, readCredentials, Session, writeCredentials } from "../src/auth.js";

const b64url = (buf) => Buffer.from(buf).toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

/** A fake OAuth server that checks what a real one would: PKCE, redirect URI, client, resource. */
async function fakeAuthServer({ grantScope } = {}) {
  const calls = [];
  const codes = new Map();
  const clients = new Map();
  let refreshCount = 0;
  const server = createServer(async (req, res) => {
    let raw = "";
    for await (const c of req) raw += c;
    const url = new URL(req.url, "http://x");
    calls.push({ path: url.pathname, method: req.method, raw, query: Object.fromEntries(url.searchParams) });
    const json = (status, body) => { res.writeHead(status, { "content-type": "application/json" }); res.end(JSON.stringify(body)); };
    const base = `http://127.0.0.1:${server.address().port}`;
    if (url.pathname === "/.well-known/oauth-authorization-server") {
      return json(200, {
        issuer: `${base}/api/auth`,
        authorization_endpoint: `${base}/authorize`,
        token_endpoint: `${base}/token`,
        registration_endpoint: `${base}/register`,
        revocation_endpoint: `${base}/revoke`,
      });
    }
    if (url.pathname === "/register") {
      const body = JSON.parse(raw);
      const id = `client-${clients.size + 1}`;
      clients.set(id, body);
      return json(201, { client_id: id, ...body });
    }
    if (url.pathname === "/authorize") {
      // The "browser": approve at once and hand back a code bound to the PKCE challenge.
      const q = url.searchParams;
      const code = `code-${codes.size + 1}`;
      codes.set(code, { challenge: q.get("code_challenge"), redirect: q.get("redirect_uri"), client: q.get("client_id"), scope: q.get("scope"), resource: q.get("resource") });
      const back = new URL(q.get("redirect_uri"));
      back.searchParams.set("code", code);
      back.searchParams.set("state", q.get("state"));
      back.searchParams.set("iss", `${base}/api/auth`);
      res.writeHead(302, { location: back.toString() });
      return res.end();
    }
    if (url.pathname === "/token") {
      const p = new URLSearchParams(raw);
      if (p.get("grant_type") === "authorization_code") {
        const c = codes.get(p.get("code"));
        const ok = c && c.redirect === p.get("redirect_uri") && c.client === p.get("client_id")
          && b64url(createHash("sha256").update(p.get("code_verifier")).digest()) === c.challenge
          && p.get("resource") === c.resource;
        codes.delete(p.get("code"));
        if (!ok) return json(400, { error: "invalid_grant" });
        return json(200, { access_token: "at-1", refresh_token: "rt-1", expires_in: 3600, scope: grantScope ?? c.scope });
      }
      if (p.get("grant_type") === "refresh_token") {
        if (p.get("refresh_token") !== `rt-${refreshCount + 1}`) return json(400, { error: "invalid_grant" });
        refreshCount++;
        return json(200, { access_token: `at-${refreshCount + 1}`, refresh_token: `rt-${refreshCount + 1}`, expires_in: 3600 });
      }
    }
    if (url.pathname === "/revoke") return json(200, {});
    json(404, {});
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  return { url: `http://127.0.0.1:${server.address().port}`, calls, clients, close: () => server.close() };
}

const home = () => ({ MAILLY_TUI_HOME: mkdtempSync(join(tmpdir(), "mly-test-")) });
// Follows the authorize redirect like a browser would, back to mly's loopback callback.
const browser = (url) => { fetch(url, { redirect: "follow" }).catch(() => {}); return true; };

test("PKCE challenge is the S256 of the verifier", () => {
  const { verifier, challenge } = pkcePair();
  assert.ok(verifier.length >= 43);
  assert.equal(challenge, b64url(createHash("sha256").update(verifier).digest()));
});

test("login registers a public loopback client, asks for mail scopes only, and saves tokens 0600", async () => {
  const auth = await fakeAuthServer();
  const env = home();
  const lines = [];
  try {
    const creds = await login({ apiUrl: auth.url, env, log: (l) => lines.push(l), open: browser });
    assert.equal(creds.access_token, "at-1");
    const [client] = auth.clients.values();
    assert.equal(client.token_endpoint_auth_method, "none");
    assert.match(client.redirect_uris[0], /^http:\/\/127\.0\.0\.1:\d+\/callback$/);
    const authorize = auth.calls.find((c) => c.path === "/authorize").query;
    assert.equal(authorize.scope, "mail:read mail:draft mail:send offline_access");
    assert.equal(authorize.code_challenge_method, "S256");
    assert.equal(authorize.resource, "https://mcp.mailly.site/mcp");
    assert.ok(!authorize.scope.includes("workspace:manage"));
    assert.ok(lines.some((l) => l.includes("/authorize?")), "the URL is printed in case no browser opens");
    const mode = statSync(join(env.MAILLY_TUI_HOME, "credentials.json")).mode & 0o777;
    assert.equal(mode, 0o600);
    assert.equal(readCredentials(env).refresh_token, "rt-1");
  } finally {
    auth.close();
  }
});

test("login refuses a callback whose state doesn't match", async () => {
  const auth = await fakeAuthServer();
  try {
    const forged = (url) => {
      const u = new URL(url);
      const redirect = new URL(u.searchParams.get("redirect_uri"));
      redirect.searchParams.set("code", "x");
      redirect.searchParams.set("state", "forged");
      fetch(redirect).catch(() => {});
      return true;
    };
    await assert.rejects(login({ apiUrl: auth.url, env: home(), log: () => {}, open: forged }), /did not match/);
  } finally {
    auth.close();
  }
});

test("a denied consent is reported", async () => {
  const auth = await fakeAuthServer();
  try {
    const deny = (url) => {
      const redirect = new URL(new URL(url).searchParams.get("redirect_uri"));
      redirect.searchParams.set("error", "access_denied");
      fetch(redirect).catch(() => {});
      return true;
    };
    await assert.rejects(login({ apiUrl: auth.url, env: home(), log: () => {}, open: deny }), /access_denied/);
  } finally {
    auth.close();
  }
});

test("session refreshes an expiring token and saves the new one", async () => {
  const auth = await fakeAuthServer();
  const env = home();
  try {
    await login({ apiUrl: auth.url, env, log: () => {}, open: browser });
    writeCredentials({ ...readCredentials(env), expires_at: Date.now() - 1 }, env);
    const session = new Session({ env });
    assert.equal(await session.authorization(), "Bearer at-2");
    assert.equal(readCredentials(env).refresh_token, "rt-2");
    // A second session that still holds the old token picks up the new one from disk instead of
    // spending the old (rotated) refresh token.
    const stale = new Session({ env });
    stale.creds = { ...stale.creds, access_token: "at-1", refresh_token: "rt-1", expires_at: 0 };
    assert.equal(await stale.authorization(), "Bearer at-2");
  } finally {
    auth.close();
  }
});

test("a refused refresh asks to sign in again", async () => {
  const auth = await fakeAuthServer();
  const env = home();
  try {
    await login({ apiUrl: auth.url, env, log: () => {}, open: browser });
    writeCredentials({ ...readCredentials(env), expires_at: 0, refresh_token: "bogus" }, env);
    const err = await new Session({ env }).authorization().catch((e) => e);
    assert.ok(err instanceof AuthError && err.needsLogin);
  } finally {
    auth.close();
  }
});

test("MAILLY_API_KEY wins and carries every scope", async () => {
  const session = new Session({ env: { ...home(), MAILLY_API_KEY: "k" } });
  assert.equal(await session.authorization(), "Bearer k");
  assert.ok(session.can("mail:send"));
});

test("logout revokes the refresh token and deletes the file", async () => {
  const auth = await fakeAuthServer();
  const env = home();
  try {
    await login({ apiUrl: auth.url, env, log: () => {}, open: browser });
    const res = await logout({ env });
    assert.deepEqual(res, { existed: true, revoked: true });
    assert.equal(readCredentials(env), null);
    assert.match(auth.calls.find((c) => c.path === "/revoke").raw, /token=rt-1/);
  } finally {
    auth.close();
  }
});
