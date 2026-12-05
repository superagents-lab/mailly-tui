// Signing in to Mailly with OAuth 2.1: the authorization code flow with PKCE, a one-time loopback
// callback on 127.0.0.1, and a public client registered through Dynamic Client Registration.
// The token carries only the scopes asked for here (never workspace:manage), refreshes itself, and
// `logout` revokes it. MAILLY_API_KEY is the fallback for machines without a browser.
import { spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { homedir } from "node:os";
import { join } from "node:path";

export const DEFAULT_API_URL = "https://api.mailly.site";
// Mailly issues access tokens for its MCP resource; the REST API accepts them with their scopes.
export const DEFAULT_RESOURCE = "https://mcp.mailly.site/mcp";
export const SCOPES = ["mail:read", "mail:draft", "mail:send", "offline_access"];
const CLIENT_NAME = "Mailly TUI";
const LOGIN_TIMEOUT_MS = 5 * 60_000;
// Refresh a little before expiry so a request never starts with a token about to lapse.
const EXPIRY_SKEW_MS = 60_000;

export function homeDir(env = process.env) {
  if (env.MAILLY_TUI_HOME) return env.MAILLY_TUI_HOME;
  return join(env.XDG_CONFIG_HOME || join(homedir(), ".config"), "mailly-tui");
}

export const credentialsPath = (env = process.env) => join(homeDir(env), "credentials.json");

export function readCredentials(env = process.env) {
  try {
    return JSON.parse(readFileSync(credentialsPath(env), "utf8"));
  } catch {
    return null;
  }
}

/** Written with mode 0600 through a temp file, so a crash never leaves half a token on disk. */
export function writeCredentials(data, env = process.env) {
  const dir = homeDir(env);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const file = credentialsPath(env);
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(data, null, 2), { mode: 0o600 });
  chmodSync(tmp, 0o600);
  renameSync(tmp, file);
}

export function deleteCredentials(env = process.env) {
  rmSync(credentialsPath(env), { force: true });
}

const base64url = (buf) => Buffer.from(buf).toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

export function pkcePair() {
  const verifier = base64url(randomBytes(32));
  const challenge = base64url(createHash("sha256").update(verifier).digest());
  return { verifier, challenge };
}

export class AuthError extends Error {
  constructor(message, { needsLogin = false } = {}) {
    super(message);
    this.name = "AuthError";
    this.needsLogin = needsLogin;
  }
}

async function postJson(fetchImpl, url, body) {
  const res = await fetchImpl(url, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json" },
    body: JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new AuthError(data.error_description || data.error || data.message || `HTTP ${res.status} from ${url}`);
  return data;
}

async function postForm(fetchImpl, url, fields) {
  const res = await fetchImpl(url, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
    body: new URLSearchParams(fields).toString(),
  });
  const data = await res.json().catch(() => ({}));
  return { ok: res.ok, status: res.status, data };
}

export async function discover(apiUrl, fetchImpl = fetch) {
  const url = `${apiUrl.replace(/\/+$/, "")}/.well-known/oauth-authorization-server`;
  const res = await fetchImpl(url, { headers: { accept: "application/json" } });
  if (!res.ok) throw new AuthError(`Could not read Mailly's sign-in settings (HTTP ${res.status} from ${url})`);
  const meta = await res.json();
  for (const key of ["authorization_endpoint", "token_endpoint", "registration_endpoint"]) {
    if (typeof meta[key] !== "string") throw new AuthError(`Mailly's sign-in settings have no ${key}`);
  }
  return meta;
}

export function authorizeUrl(meta, { clientId, redirectUri, state, challenge, resource }) {
  const url = new URL(meta.authorization_endpoint);
  url.search = new URLSearchParams({
    response_type: "code",
    client_id: clientId,
    redirect_uri: redirectUri,
    scope: SCOPES.join(" "),
    state,
    code_challenge: challenge,
    code_challenge_method: "S256",
    resource,
    prompt: "consent",
  }).toString();
  return url.toString();
}

function tokenRecord(tokens, previous = {}) {
  return {
    ...previous,
    access_token: tokens.access_token,
    refresh_token: tokens.refresh_token || previous.refresh_token,
    expires_at: Date.now() + (Number(tokens.expires_in) || 3600) * 1000,
    scope: tokens.scope || previous.scope || "",
  };
}

const CALLBACK_PAGE = (title, text) => `<!doctype html><meta charset="utf-8"><title>${title}</title>
<body style="font:16px system-ui;margin:4rem auto;max-width:32rem;text-align:center;color:#222">
<h1 style="font-size:1.4rem">${title}</h1><p>${text}</p></body>`;

/** Listens once on 127.0.0.1 for the browser to come back with the authorization code. */
function startCallback() {
  return new Promise((resolveStart, rejectStart) => {
    let finish;
    const result = new Promise((resolve, reject) => { finish = { resolve, reject }; });
    const server = createServer((req, res) => {
      const url = new URL(req.url, "http://127.0.0.1");
      if (url.pathname !== "/callback") {
        res.writeHead(404).end();
        return;
      }
      const params = Object.fromEntries(url.searchParams);
      const failed = params.error;
      res.writeHead(failed ? 400 : 200, { "content-type": "text/html; charset=utf-8" });
      res.end(failed
        ? CALLBACK_PAGE("Sign-in was not completed", "Go back to your terminal for details.")
        : CALLBACK_PAGE("Signed in to Mailly", "You can close this tab and go back to your terminal."));
      finish.resolve(params);
    });
    server.on("error", rejectStart);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      resolveStart({ redirectUri: `http://127.0.0.1:${port}/callback`, result, close: () => server.close() });
    });
  });
}

export function openBrowser(url) {
  const cmd = process.platform === "darwin" ? ["open", url]
    : process.platform === "win32" ? ["cmd", "/c", "start", "", url]
      : ["xdg-open", url];
  try {
    const child = spawn(cmd[0], cmd.slice(1), { stdio: "ignore", detached: true });
    child.on("error", () => {});
    child.unref();
    return true;
  } catch {
    return false;
  }
}

/**
 * Runs the whole sign-in. `log` receives the lines to show (the URL is always printed, in case the
 * browser doesn't open). Resolves with the saved credentials.
 */
export async function login({ apiUrl = DEFAULT_API_URL, resource = DEFAULT_RESOURCE, env = process.env, fetchImpl = fetch, log = console.log, open = openBrowser, timeoutMs = LOGIN_TIMEOUT_MS } = {}) {
  const meta = await discover(apiUrl, fetchImpl);
  const callback = await startCallback();
  try {
    // A fresh registration per sign-in: the loopback port changes every time, and the registration
    // is what the consent page shows as the app asking for access.
    const client = await postJson(fetchImpl, meta.registration_endpoint, {
      client_name: CLIENT_NAME,
      redirect_uris: [callback.redirectUri],
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      token_endpoint_auth_method: "none",
      scope: SCOPES.join(" "),
    });
    if (!client.client_id) throw new AuthError("Mailly did not register the sign-in client");

    const { verifier, challenge } = pkcePair();
    const state = base64url(randomBytes(16));
    const url = authorizeUrl(meta, { clientId: client.client_id, redirectUri: callback.redirectUri, state, challenge, resource });
    log("Opening your browser to sign in to Mailly. If it doesn't open, visit:");
    log(`  ${url}`);
    open(url);

    let timer;
    const timeout = new Promise((_, reject) => {
      timer = setTimeout(() => reject(new AuthError("Sign-in timed out; run `mly login` again")), timeoutMs);
      timer.unref?.();
    });
    const params = await Promise.race([callback.result, timeout]).finally(() => clearTimeout(timer));
    if (params.error) throw new AuthError(`Sign-in was not completed: ${params.error_description || params.error}`);
    if (params.state !== state) throw new AuthError("Sign-in response did not match this request; try again");
    if (params.iss && meta.issuer && params.iss !== meta.issuer) throw new AuthError("Sign-in response came from an unexpected issuer");
    if (!params.code) throw new AuthError("Sign-in response had no authorization code");

    const exchanged = await postForm(fetchImpl, meta.token_endpoint, {
      grant_type: "authorization_code",
      code: params.code,
      redirect_uri: callback.redirectUri,
      client_id: client.client_id,
      code_verifier: verifier,
      resource,
    });
    if (!exchanged.ok || !exchanged.data.access_token) {
      throw new AuthError(`Could not finish sign-in: ${exchanged.data.error_description || exchanged.data.error || `HTTP ${exchanged.status}`}`);
    }
    const creds = {
      type: "oauth",
      api_url: apiUrl,
      resource,
      client_id: client.client_id,
      token_endpoint: meta.token_endpoint,
      revocation_endpoint: meta.revocation_endpoint || null,
      ...tokenRecord(exchanged.data),
    };
    writeCredentials(creds, env);
    return creds;
  } finally {
    callback.close();
  }
}

/**
 * Supplies the Authorization header for API calls. Prefers MAILLY_API_KEY, then the saved OAuth
 * token, refreshing it when it is about to expire (or when the API has just refused it).
 */
export class Session {
  constructor({ env = process.env, fetchImpl = fetch, apiUrl } = {}) {
    this.env = env;
    this.fetchImpl = fetchImpl;
    this.apiKey = env.MAILLY_API_KEY || null;
    this.creds = this.apiKey ? null : readCredentials(env);
    this.apiUrl = (apiUrl || env.MAILLY_API_URL || this.creds?.api_url || DEFAULT_API_URL).replace(/\/+$/, "");
    this.refreshing = null;
  }

  get kind() {
    return this.apiKey ? "api_key" : this.creds?.type === "oauth" ? "oauth" : null;
  }

  get signedIn() {
    return Boolean(this.kind);
  }

  /** Scopes the credential carries; an API key carries all of them. */
  get scopes() {
    if (this.apiKey) return ["mail:read", "mail:draft", "mail:send", "workspace:manage"];
    return String(this.creds?.scope || "").split(/\s+/).filter(Boolean);
  }

  can(scope) {
    return this.scopes.includes(scope);
  }

  async authorization({ forceRefresh = false } = {}) {
    if (this.apiKey) return `Bearer ${this.apiKey}`;
    if (!this.creds?.access_token) throw new AuthError("Not signed in. Run `mly login`.", { needsLogin: true });
    if (forceRefresh || Date.now() > (this.creds.expires_at || 0) - EXPIRY_SKEW_MS) await this.refresh();
    return `Bearer ${this.creds.access_token}`;
  }

  /** One refresh at a time; concurrent callers wait for the same one. */
  refresh() {
    if (!this.refreshing) {
      this.refreshing = this.#refresh().finally(() => { this.refreshing = null; });
    }
    return this.refreshing;
  }

  async #refresh() {
    // Another mly (a second pane, a subcommand) may have refreshed already, and refresh tokens can
    // rotate: use its newer token from disk instead of spending a refresh token that is now stale.
    const onDisk = readCredentials(this.env);
    if (onDisk?.type === "oauth" && onDisk.access_token !== this.creds?.access_token
      && Date.now() < (onDisk.expires_at || 0) - EXPIRY_SKEW_MS) {
      this.creds = onDisk;
      return;
    }
    const creds = onDisk?.type === "oauth" ? onDisk : this.creds;
    if (!creds?.refresh_token) throw new AuthError("Your Mailly sign-in has expired. Run `mly login`.", { needsLogin: true });
    const res = await postForm(this.fetchImpl, creds.token_endpoint, {
      grant_type: "refresh_token",
      refresh_token: creds.refresh_token,
      client_id: creds.client_id,
      resource: creds.resource || DEFAULT_RESOURCE,
    });
    if (!res.ok || !res.data.access_token) {
      // 4xx: the grant is gone (revoked, expired). Anything else may be temporary.
      const gone = res.status >= 400 && res.status < 500;
      throw new AuthError(gone ? "Your Mailly sign-in has expired. Run `mly login`." : `Could not refresh your Mailly sign-in (HTTP ${res.status})`, { needsLogin: gone });
    }
    this.creds = tokenRecord(res.data, creds);
    writeCredentials(this.creds, this.env);
  }
}

/** Revokes the refresh token (best effort) and deletes the saved credentials. */
export async function logout({ env = process.env, fetchImpl = fetch } = {}) {
  const creds = readCredentials(env);
  let revoked = false;
  if (creds?.type === "oauth" && creds.revocation_endpoint && creds.refresh_token) {
    try {
      const res = await postForm(fetchImpl, creds.revocation_endpoint, {
        token: creds.refresh_token,
        token_type_hint: "refresh_token",
        client_id: creds.client_id,
      });
      revoked = res.ok;
    } catch {}
  }
  const existed = existsSync(credentialsPath(env));
  deleteCredentials(env);
  return { existed, revoked };
}
