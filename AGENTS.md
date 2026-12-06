# mailly-tui

- A Node CLI (npm package `mailly-tui`, bins `mailly-tui` and `mly`) for the Mailly inbox in any terminal, plus `lua/mailly.lua`, which Rex's `init.lua` loads. Runtime dependencies: `tui` (Apache-2.0, Vercel Labs, experimental: pinned to an exact version) and `html-to-text` (MIT); Node 24+.
- It only calls Mailly's public REST API (`https://api.mailly.site`). This repository is public: no code, docs or links from Mailly's private repositories.
- Every terminal comes first. Rex calls (`rex block ls`, `rex send`, `rex config check`) happen only when `REX_BLOCK` is set or for `mly rex install`, and each has a fallback that works without Rex.

## Safety rules (don't weaken these)

- Every string that comes from an email goes through `src/sanitize.js` (`cleanText` / `cleanLine`) in `src/model.js` before it can reach the screen. Views never print raw API fields. `tests/sanitize.test.mjs` and the hostile fixtures in `tests/fixtures/mock-api.mjs` cover this; add a case when you add a field.
- Bodies come from `GET /inbox/messages/{id}/content` (text and HTML). `src/html.js` turns the HTML into Markdown with html-to-text (hidden elements, tracking pixels, data: images and scripts dropped; data tables kept as one marker line). `src/markdown.js` parses it and writes it back as safe Markdown (`mailMarkdown`): every ASCII punctuation character escaped and every link replaced by its words and a number, so tui's Markdown component (which makes OSC 8 links of `[x](url)` and `<scheme:…>`, any scheme) is never given a link. `src/body.js` lays that out with `createMarkdown` and reads mly's zero-width marks (U+2061–U+2064, stripped from mail) back out for link colors, warnings and click areas. Never pass mail to `createMarkdown`, `text` or any tui component except through these. Links are numbered in the text (their addresses are shown only in the `o`/click confirmation and in reply quotes), a link whose words name another site is flagged in place, and `o` or a click on a link opens only http(s) and mailto links, after showing the full address. Links from mail are never written as terminal hyperlinks (OSC 8): those hide the address and open on a click.
- Sending happens only in `src/tui.js`, only after the confirmation screen and an `Enter`. No subcommand, control file or Rex action can send. Replies carry an `Idempotency-Key`; drafts are approved with their revision and exact raw text.
- The hand-off (`h`) passes only the thread ID to an agent, never mail content, and never presses Enter in the agent's pane.
- OAuth asks only for `mail:read mail:draft mail:send offline_access`, never `workspace:manage`. Credentials are written 0600 via a temp file. Never print a draft's `review_url` (anyone with it can send).

## Code

- `src/views.js` draws the state into a tui frame (`drawScreen`) with tui's components; what keys and clicks on them mean goes to the `ui` handlers `src/tui.js` passes in. `tests/views.test.mjs` draws every view at many sizes with `createTestApp` and checks that no cell carries a link. `src/parts.js` holds the two parts built on `definePrimitive` (Hotspot for clicks, KeyScope for a dialog's keys). Measure with tui's `widthOf`, cut with `truncate`.
- List labels start with a space so Listbox's typeahead never takes mly's letter keys. Sending, discarding and opening a link need an Enter that is `alone` (not inside a paste).
- `$EDITOR` gets the terminal by stopping the tui app and starting it again when the editor exits.
- `src/theme.js` colors, `src/auth.js` OAuth (DCR + PKCE + loopback), `src/api.js` REST, `src/model.js` API JSON → display rows, `src/editor.js` `$EDITOR`, `src/control.js` `mly open`, `src/rex.js` hand-off, `src/install.js` Rex config.
- Test with `npm test`. To try the TUI without a Mailly account: `node tests/fixtures/mock-api.mjs` and run the command it prints.
- Before a release, also run it for real: `mly login`, read a thread, send a reply to yourself, send a draft saved through the Mailly MCP server, and in Rex `mly rex install` then the Mailly actions.
