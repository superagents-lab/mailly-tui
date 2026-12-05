# mailly-tui

- A Node CLI (npm package `mailly-tui`, bins `mailly-tui` and `mly`) for the Mailly inbox in any terminal, plus `lua/mailly.lua`, which Rex's `init.lua` loads. No runtime dependencies; Node 20+.
- It only calls Mailly's public REST API (`https://api.mailly.site`). This repository is public: no code, docs or links from Mailly's private repositories.
- Every terminal comes first. Rex calls (`rex block ls`, `rex send`, `rex config check`) happen only when `REX_BLOCK` is set or for `mly rex install`, and each has a fallback that works without Rex.

## Safety rules (don't weaken these)

- Every string that comes from an email goes through `src/sanitize.js` (`cleanText` / `cleanLine`) in `src/model.js` before it can reach the screen. Views never print raw API fields. `tests/sanitize.test.mjs` and the hostile fixtures in `tests/fixtures/mock-api.mjs` cover this; add a case when you add a field.
- mly never renders HTML. Bodies come from `GET /inbox/messages/{id}/content?format=markdown`; `readableBody` shows each link's real target.
- Sending happens only in `src/tui.js`, only after the confirmation screen and an `Enter`. No subcommand, control file or Rex action can send. Replies carry an `Idempotency-Key`; drafts are approved with their revision and exact raw text.
- The hand-off (`h`) passes only the thread ID to an agent, never mail content, and never presses Enter in the agent's pane.
- OAuth asks only for `mail:read mail:draft mail:send offline_access`, never `workspace:manage`. Credentials are written 0600 via a temp file. Never print a draft's `review_url` (anyone with it can send).

## Code

- `src/term.js` and `src/views.js` are pure: state in, lines out. Every line must fit its width; `tests/views.test.mjs` draws every view at many sizes. Measure with `cells`, cut with `fit`/`clip`.
- `src/auth.js` OAuth (DCR + PKCE + loopback), `src/api.js` REST, `src/model.js` API JSON → display rows, `src/editor.js` `$EDITOR`, `src/control.js` `mly open`, `src/rex.js` hand-off, `src/install.js` Rex config.
- Test with `npm test`. To try the TUI without a Mailly account: `node tests/fixtures/mock-api.mjs` and run the command it prints.
- Before a release, also run it for real: `mly login`, read a thread, send a reply to yourself, send a draft saved through the Mailly MCP server, and in Rex `mly rex install` then the Mailly actions.
