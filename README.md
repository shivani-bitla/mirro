# Mirro

An infinite, multiplayer whiteboard for retros, brainstorms and system design sessions. Many people edit at once without conflicts, offline edits merge cleanly, and an AI facilitator clusters sticky notes into themes, turns text into diagrams, summarises the board and critiques system designs.

- **Realtime and offline**: Yjs CRDT over WebSockets, live cursors and selections, IndexedDB offline cache, reconnect and merge.
- **Canvas**: infinite pan and zoom; sticky notes, rectangles, ellipses, text, connectors and frames; select, multi-select, move, resize, copy/paste, z-order, colours; a floating bar for text size, bold, italic, underline, alignment and colour; per-user undo and redo.
- **Sign-in**: email and password, Google, GitHub, Facebook and Microsoft via Better Auth, with several accounts linkable to one user.
- **Workspaces and roles**: owner, editor, commenter and viewer, enforced on the server (HTTP and WebSocket); a role set on a single board counts there instead of the workspace role; invites, and share links that always expire and can be revoked, ending the access of people who joined through them. Owners can't lower their own role; they hand ownership to someone else. There can be up to 3; they choose whether editors can create boards, and one of them, the admin owner, can delete the workspace.
- **Persistence and history**: snapshot plus incremental-update storage with compaction, autosaved and named versions, restore (itself undoable).
- **Comments**: click anything on the board and a comment box opens right there; a pin stays, and opens the conversation. Threads on objects, lines or empty space, @mentions, reply and mention notifications that arrive at once, resolve and reopen. Everyone on the board sees them at once.
- **AI facilitator**: cluster, text to diagram, summary with action items, design critique. Runs asynchronously with progress; results land as one CRDT edit that everyone sees and anyone with edit rights can undo.
- **Extras**: PNG, SVG and PDF export; retro, user journey and system design templates; voice to sticky notes, and voice typing in every shape, comment and AI prompt (Chrome and Safari); two sync instances scaled out with Redis pub/sub.

See [ARCHITECTURE.md](ARCHITECTURE.md) for how it works (conflict resolution, storage, undoable AI edits) and [DEPLOY.md](DEPLOY.md) to run it on Railway.

## Screens

| | |
|---|---|
| ![Board with live cursors and comments](docs/screens/board.png) | ![AI facilitator with a generated diagram](docs/screens/ai-facilitator.png) |
| ![Boards page](docs/screens/boards.png) | ![Sign-in page](docs/screens/sign-in.png) |

[DESIGN.md](DESIGN.md) explains the colours, type, spacing and buttons, with the reason for each.

## Run locally

Requirements: Node 20+, Postgres 14+, Redis (optional with one sync instance).

```bash
npm install
cp .env.example .env            # then edit if needed; export the variables or use your shell's dotenv
npm run build                   # builds the web client into apps/web/dist
EVAL_HOOKS=1 npm start          # sync on :4001, api + web on :4000, AI worker
open http://localhost:4000
```

The schema is created automatically on boot (`db/schema.sql`). For hot reload of the client run `npm run dev:web` and open http://localhost:5173.

Or the whole stack, including two sync instances behind Redis:

```bash
docker compose up --build       # http://localhost:4000
```

The facilitator runs on Kimi or Claude. Set `KIMI_API_KEY` for the worker to use Kimi (`kimi-k3.1-pro`), with a key from platform.kimi.ai or OpenRouter, or `ANTHROPIC_API_KEY` to use Claude (`claude-opus-5-5`). `AI_MODEL` changes the model, and picks the provider when both keys are set. Without a key, or if a model call fails, the facilitator still works using built-in heuristics, and job results say `engine: heuristic`.

## Test hooks (for automated grading)

Enabled with `EVAL_HOOKS=1` on the api service.

| Method | Path | Notes |
|---|---|---|
| POST | `/api/eval/session` | Creates a board with four users. Returns `{board_id, owner_token, editor_token, commenter_token, viewer_token}`. |
| GET | `/api/boards/{board_id}/objects` | `{"objects": [{id, type, x, y, w, h, text, ...}]}` (viewer and up) |
| POST | `/api/boards/{board_id}/objects` | `{type: sticky\|rect\|ellipse\|text\|connector\|frame, x, y, w, h, text}` returns `{id}` (editor and up) |
| PATCH | `/api/boards/{board_id}/objects/{id}` | Updates any fields (editor and up) |
| DELETE | `/api/boards/{board_id}/objects/{id}` | Also removes attached connectors (editor and up) |

Send `Authorization: Bearer <token>`. All writes go into the same live CRDT document browsers are connected to, so open boards update instantly.

To open a board in a browser as one of those users: `https://<host>/#/b/<board_id>?token=<token>` (the path form `https://<host>/b/<board_id>?token=<token>` also works). Each token counts only in its own tab, so several roles can be open side by side and nobody's own sign-in is replaced. Connectors accept `from` and `to` object ids. Text styles are optional fields: `fontSize`, `bold`, `italic`, `underline` (true or false), `align` (`left`, `center`, `right`) and `color`. They are absent until someone sets them, and `text` is always a plain string.

## Other API endpoints

Auth: Better Auth is mounted at `/api/ba/*` (sign-up/sign-in/email, sign-in/social, link-social, list-accounts, unlink-account, sign-out). `GET /api/auth/token` exchanges its session cookie for a Mirro bearer token; `GET /api/auth/providers` lists enabled providers; `POST /api/auth/register` and `POST /api/auth/login` are JSON shortcuts that return a token directly; `GET /api/auth/me`.
Workspaces: `GET/POST /api/workspaces`, `PATCH /api/workspaces/:id` (`{editors_can_create}`: whether editors can create boards), `DELETE /api/workspaces/:id` (with its boards; admin owner only), `GET/POST /api/workspaces/:id/members`, `DELETE /api/workspaces/:id/members/:userId`, `POST /api/workspaces/:id/handover` (`{user_id}` becomes owner, you become editor), `GET /api/workspaces/:id/boards`.
Boards: `POST /api/boards`, `GET/PATCH/DELETE /api/boards/:id`, `GET/POST /api/boards/:id/members`, `DELETE /api/boards/:id/members/:userId`, `POST /api/boards/:id/handover`, `GET /api/boards/:id/devices` (which devices have the board, and which still need updates; owner only), `GET/POST /api/boards/:id/share-links` (`{role, expires_in_days}`, 1 to 365, 7 if left out, or `{role, expires_at}` for an exact time), `PATCH/DELETE /api/boards/:id/share-links/:token`, `GET /api/share/:token` (what the link offers and whether it still works; no sign-in needed), `POST /api/share/:token/join`.
Comments: `GET/POST /api/boards/:id/comments`, `PATCH/DELETE /api/boards/:id/comments/:cid`; `GET /api/notifications`, `POST /api/notifications/read`.
History: `GET/POST /api/boards/:id/versions`, `GET /api/boards/:id/versions/:vid/objects`, `POST /api/boards/:id/versions/:vid/restore`.
AI: `POST /api/boards/:id/ai/{cluster|diagram|summary|critique}` returns `{job_id}`; `GET /api/ai/jobs/:job_id`; `GET /api/boards/:id/ai/jobs`; `GET /api/boards/:id/actions`; `POST /api/boards/:id/actions/:actionId/revert`.

## Tests

```bash
npm test                        # unit + integration (integration needs DATABASE_URL and REDIS_URL)
EVAL_HOOKS=1 npm start &        # then, against the running stack:
npx playwright test             # 6 browsers at once, offline merge, AI undo, 2,000 objects (set CHROME_PATH to use a local Chrome)
node tests/load/eval-load.js 1000 50   # 1,000 concurrent REST writes from several users (MIRRO_URL to target a deployment)
```

| Suite | What it proves |
|---|---|
| `tests/e2e/signin.spec.mjs` | A `?token=` link signs in only its own tab and leaves your own sign-in alone, several roles side by side in one browser, and a refresh while the api is down doesn't sign you out. |
| `tests/e2e/update.spec.mjs` | A tab left open across a deploy, whose old code can no longer connect, loads the new version by itself and sends the edits made while it was stuck. |
| `tests/e2e/signup-queue.spec.mjs`, `tests/unit/signUpQueue.test.js` | A crowd signing up from one network: 30 go straight in, the rest see their place in line and are let in one after another, in order. |
| `tests/unit/crdt.test.js` | Field-level merges, same-field convergence, character-level text merge, offline creates, delete vs. edit, AI apply/revert (including keeping later human edits), restore as an undoable forward diff. |
| `tests/unit/roles.test.js` | Which role counts on a board, for every mix of workspace role, board role and share link. |
| `tests/unit/devices.test.js` | What a device is missing: nothing, only the latest changes, or a deletion. |
| `tests/integration/stack.test.js` | Real Postgres and Redis with **two sync instances**: role matrix, 120 concurrent REST writes visible on both instances, read-only sockets can't write, snapshot compaction and reload, version restore and undo, mentions and reply notifications, async AI jobs, share links and their expiry, ownership handover, removing someone from a workspace, device tracking (offline, stalled, returning and removed devices). |
| `tests/integration/outage.test.js` | Postgres going away: services wait for it at start, stay up when it drops, and save the edits made meanwhile. |
| `tests/e2e/open-board.spec.mjs` | A board link connects while the sign-in is still being checked, uses that one connection, stops trying when the board can't be opened, and recovers when the server comes back. |
| `tests/e2e/editing.spec.mjs` | A drag that pauses halfway is still one undo, and a PDF of a whole board stays small. |
| `tests/e2e/loops.spec.mjs` | An open tab stays quiet: the AI panel asks for its jobs every few seconds, and a tab whose access ended stops trying to connect. |
| `tests/e2e/workspace-settings.spec.mjs` | An owner stopping editors from creating boards, then deleting the workspace after typing its name. |
| `tests/e2e/board-role.spec.mjs` | An owner making a workspace editor a viewer on one board in the Share dialog, and back, with that person's open board following. |
| `tests/e2e/ownership.spec.mjs` | Handing over a board and a workspace, and removing someone, with the other person's open board following at once. The limit of 3 owners, and what the others can't do to the admin owner. |
| `tests/e2e/share-link.spec.mjs` | A share link from both sides: the invitation a guest reads before signing in, the terms on the board, what they see when it runs out or is revoked, and the owner picking the moment it ends and keeping someone who joined. |
| `tests/e2e/realtime.spec.mjs` | Six real browsers plus 40 REST writers editing one board with no lost edits, concurrent moves and patches, offline edits merging on reconnect, a viewer forging raw CRDT updates, Ctrl+Z on an AI result propagating to other browsers, notifications jumping to their comment, and a 2,000-object board loading in under 2 s with smooth frames. |
| `tests/e2e/text-styles.spec.mjs` | Text styles reaching another browser and the API, undo one style at a time and while typing, nothing for viewers and commenters, version restore, copies and SVG export, and the bar staying on screen at every edge, zoom level and on a phone. |
| `tests/e2e/voice.spec.mjs` | Voice typing with a simulated speech service: new notes and shapes, text inside objects, comments, the AI prompt and dialogs, one microphone at a time, undo by sentence, and what happens when it is refused, silent or missing. |
| `tests/e2e/comments.spec.mjs`, `tests/unit/pins.test.js` | Commenting on the board: the box opening at the click, pins at the same spot in every browser and following an object that moves or grows, replies, resolving, mentions by keyboard, unsent text that isn't lost, read-only viewers, and the box staying on screen at every edge and on a phone. |

CI runs all of them on every push (`.github/workflows/ci.yml`).

## Keyboard shortcuts

V select · H pan (or hold Space, or right/middle drag) · S sticky · R rectangle · O ellipse · T text · C connector · F frame · M comment · double-click to add or edit · Enter edit · Delete remove · Ctrl+Z undo · Ctrl+Shift+Z / Ctrl+Y redo · Ctrl+B / Ctrl+I / Ctrl+U bold, italic, underline · Ctrl+C / Ctrl+V / Ctrl+D copy, paste, duplicate · arrows nudge · Ctrl+wheel or pinch zoom · Shift+1 fit.

## Repository layout

```
apps/api       REST API, auth, permissions, comments, versions, AI queue, static web, /sync proxy
apps/sync      realtime CRDT server, persistence, Redis fan-out
apps/worker    AI facilitator worker
apps/web       React + Canvas client
packages/shared  document model, undoable actions, roles, layout (used everywhere)
db/schema.sql  database schema
tests/         unit, integration, e2e, load
```

## Feature status

Checked on the live site on 24 December 2026 unless noted.

| Area | Status |
|---|---|
| Sign-up, sign-in, workspaces, boards | Works. Email and password on the live site; Google, GitHub, Facebook and Microsoft are built but not switched on there. |
| Roles and share links | Works. Viewers and commenters can't edit, a lowered role applies to open boards at once, and share links expire or can be revoked. |
| Canvas | Works: infinite pan and zoom, shapes, sticky notes, text, connectors, frames, select, move, resize, and undo and redo per person. |
| Realtime sync and cursors | Works. 11 people and 40 API writers added 150 notes with none lost. |
| Offline and reconnect | Works. Offline edits merge on reconnect, and the connection comes back by itself. |
| Snapshots and version history | Works. Restore is an undoable edit. |
| Performance at 2,000 objects | Loads in 0.5 to 1.2 s, and panning takes about 1 ms per frame. A first visit on slow Wi-Fi takes about 6 s. |
| Comments, mentions, notifications | Works, and they arrive in about a second. |
| AI: group, diagram, summary, review | Works, synced to everyone and undoable by any editor. Groups no longer cover shapes beside the notes (fixed 26 December). |
| AI when the model can't be reached | Falls back to built-in rules. Covered by tests, not tried live. |
| Two sync servers (bonus) | Works across two sync servers in the integration tests. |
| Voice to sticky notes (bonus) | Works in Chrome and Safari, in notes, shapes, comments and AI prompts. |
| Export and templates | PNG, SVG and PDF export; retro, user journey and system design templates. |

## Test logins

There is no shared test password. Either sign up at https://mirro-beta.vercel.app with any email, or make a test board with one user per role:

```sh
curl -X POST https://mirro-beta.vercel.app/api/eval/session
```

It returns `board_id` and `owner_token`, `editor_token`, `commenter_token` and `viewer_token`. Open the board as any of them at `https://mirro-beta.vercel.app/#/b/<board_id>?token=<token>`. Each token counts only in its own tab, so all four roles can be open side by side.

## AI usage log

I built Mirro with Claude as my coding partner. Claude wrote most of the code: 47 of the 48 commits up to 24 December were made with it.

**How I used it**

- **Planning:** talking through the brief and settling the stack (Yjs, Postgres, Redis, Better Auth).
- **Building:** writing the first version of each requirement, then the fixes and features on top.
- **Understanding:** walking through the code's logic until I could explain each part.

**What I decided**

- Better Auth for sign-in, and leaving social sign-in off on the live site.
- A waiting line for sign-ups when a crowd joins at once, instead of refusing them.
- That a role set on one board counts over the workspace role.

**How I checked it**

- Used every feature on the live site, including signing up and voice notes with a real microphone.
- Found that AI summaries didn't load in one case.
- Every push runs unit, integration and real-browser tests on GitHub.

**Log**

| Day | Work |
|---|---|
| 21 Dec | First full build: board, CRDT sync, AI facilitator, Better Auth sign-in |
| 22 Dec | Redesign, Vercel hosting, AI fallback to built-in rules, sign-in limits, device tracking |
| 23 Dec | Share links that expire, ownership handover, instant notifications, sign-up queue, voice typing everywhere, one-query board load |
| 24 Dec | Board role over workspace role, workspace settings, owner limit, faster board opening, smaller PDFs |
| 26 Dec | AI groups kept off nearby shapes |

**Where I didn't use AI**

Deciding what belongs in the product and what doesn't.

Inside the product, the AI facilitator calls Claude, and falls back to built-in rules if the call fails.

## License

MIT, see [LICENSE](LICENSE).
