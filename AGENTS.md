# Notes for AI assistants

Read `README.md` (file map, deploy steps) and `docs/ARCHITECTURE.md` (data flow, SSE event format, storage keys) before you change anything.

- There is no build step and no framework. Plain `index.html` + `app.js` are served as-is; `api/*.js` are Vercel Node functions (CommonJS).
- The user writes in Japanese. Text in the UI is Japanese.
- Run `npm test` after editing `api/chat.js`. Run `node scripts/dev-server.js --mock` to try the UI at http://localhost:4000 without real API keys (turn off background mode in the app settings).
- Bump the `?v=` numbers at the end of `index.html` when you change `app.js`, `markdown.js`, `store.js`, `pixai.js` or `computer.js`.
- Append new CSS to the `<style id=v36>` block at the end of `index.html`; earlier blocks are overridden by later ones.
- Chats live in IndexedDB through `store.js`. Change them in memory and call `persist()`; never write `localStorage.conet`.
- Never send "thinking off" to a model whose catalog entry has `reasoning.mandatory` (LFM and others), and do not limit thinking on models the user did not ask about.
- PixAI (`pixai.js`, `api/pixai.js`): creating a task spends the user's credits, so never retry `action:'create'` automatically. Polling a known task ID may be retried freely.
- Never change the production domain `conet-panda.vercel.app`: users' chats and encrypted keys live in that origin's browser storage.
- Never put API keys or env var values in code. Server secrets: `BLOB_READ_WRITE_TOKEN`, `CRON_SECRET`, `CONET_OWNER_CODE` (set in Vercel).
- Record user-visible changes in `CHANGELOG.md`.
