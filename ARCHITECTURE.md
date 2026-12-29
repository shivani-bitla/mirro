# Mirro architecture

```
             browsers (React + Canvas 2D, Yjs doc, IndexedDB cache)
                 │  HTTPS /api/*            │  WebSocket /sync/:boardId
                 ▼                          ▼
          ┌──────────────┐  proxy /sync ┌──────────────┐   Redis pub/sub   ┌──────────────┐
          │     api      │─────────────▶│   sync-a     │◀────────────────▶│   sync-b     │
          │ auth, roles, │  internal    │ live Y.Docs, │  channel per board│ (same code)  │
          │ comments,    │─────HTTP────▶│ persistence  │                   │              │
          │ versions, AI │              └──────┬───────┘                   └──────┬───────┘
          │ job queue    │                     │ snapshot + update log            │
          └──────┬───────┘                     ▼                                  ▼
                 │                    ┌────────────────────────────────────────────────┐
                 └───────────────────▶│                   Postgres                      │
                                      │ users, workspaces, boards, members, share links │
                 ┌───────────────────▶│ board_snapshots, board_updates, board_versions  │
                 │  LISTEN/NOTIFY     │ comments, notifications, ai_jobs                │
          ┌──────┴───────┐            └────────────────────────────────────────────────┘
          │    worker    │──internal HTTP──▶ sync (applies AI results as one tracked edit)
          │ Kimi / Claude│
          └──────────────┘
```

| Service | Code | Responsibility |
|---|---|---|
| web | `apps/web` | React chrome + an imperative Canvas 2D renderer (`board/controller.js`, `board/render.js`). Holds a Yjs replica of the board, synced over `y-websocket`, cached in IndexedDB. |
| api | `apps/api` | Express. Sign-in (Better Auth, then a Mirro JWT), workspaces, boards, roles, share links, comments/mentions/notifications, version history, AI job queueing, the public object REST contract and the eval hooks. Serves the built web app and proxies `/sync` WebSockets so everything is one origin. |
| sync | `apps/sync` | Holds live `Y.Doc`s in memory, speaks the y-websocket protocol, tells browsers when their notifications change, enforces read-only roles on the socket, persists updates, compacts snapshots, fans out over Redis, and exposes an internal HTTP API so REST and AI edits go through the same CRDT. |
| worker | `apps/worker` | Claims `ai_jobs` with `FOR UPDATE SKIP LOCKED`, calls Kimi or Claude (structured JSON output) or a deterministic fallback, lays the result out and applies it through sync. |
| shared | `packages/shared` | The document model, tracked/undoable server actions, role logic and layout code, used by all of the above (and unit-tested on its own). |

## Document model

One `Y.Doc` per board:

- `objects: Y.Map<id, Y.Map>`: one nested map per object. Each field (`x`, `y`, `w`, `h`, `fill`, `from`, `to`, `z`, ...) is its own entry; `text` is a `Y.Text`. Text styles (`fontSize`, `bold`, `italic`, `underline`, `align`, `color`) are entries too, so making a note bold while someone else recolours it or types in it keeps all three edits. They cover all of an object's text. Styling single words would need formatted text runs, which the REST API's plain `text` string can't express.
- `actions: Y.Map<id, record>`: a log of server-side edits (AI results, version restores) together with their inverse.

Connectors reference shapes by id (`from` / `to`) and are drawn edge-to-edge, so moving a shape moves its arrows without touching the connector. Deleting a shape also deletes its connectors in the same transaction.

## How the CRDT resolves a conflict

Yjs gives every insert a unique id `(clientID, clock)` and orders concurrent operations deterministically, so all replicas converge without a server deciding who wins.

- **Different fields of one object** (I move a note while you recolour it): they are different keys of the object's `Y.Map`, so both edits survive. This is why an object is a nested map rather than one JSON value: a JSON blob would make the whole object last-writer-wins.
- **The same field at the same time** (we both drag the same note): a `Y.Map` key is a register. Concurrent writes are ordered by Yjs's deterministic rule (it compares the writers' client ids), so every replica picks the same value. One drag wins; nothing is half-applied.
- **Text**: `Y.Text` is a sequence CRDT. Two people typing in the same sticky merge character by character (`hello brave world!` from `hello brave world` + `hello world!`). The editor writes a minimal diff (`setYText`) instead of replacing the whole string, so concurrent typing elsewhere in the note is kept.
- **Delete vs. edit**: deleting an object removes its key from `objects`; a concurrent edit to the deleted object's inner map has nothing left to show, so delete wins everywhere.
- **Offline**: edits made offline are ordinary Yjs updates kept in IndexedDB. On reconnect y-websocket exchanges state vectors (sync step 1/2) and each side sends exactly what the other is missing. Nothing needs replaying or rebasing.
- **Tabs open across a deploy**: a tab keeps running the code it was opened with. While a board isn't live, the client checks every 15 seconds whether a newer version is deployed (`apps/web/src/version.js`) and, if the api answers and nobody is typing or dragging, reloads into it once. Unsent edits are in IndexedDB, so the new code sends them.

Covered by `tests/unit/crdt.test.js` and the browser tests in `tests/e2e/realtime.spec.mjs`.

## How snapshots and updates are stored

Two tables per board, in `db/schema.sql`:

- `board_updates(id bigserial, board_id, data bytea)`: append-only log of binary Yjs updates. The sync server batches what arrives within 40 ms into one merged row (`Persistence.append/flush`).
- `board_snapshots(board_id, data bytea)`: one compacted document state.

**Load** = the snapshot plus every log row, merged with `Y.mergeUpdates`. Updates are idempotent and commutative, so order and overlap don't matter. Both tables are read in one SQL statement, so a compaction that commits meanwhile can't hide edits from it.

**Compaction** (`Persistence.compact`) runs once a board has gained more than `COMPACT_EVERY` (default 300) log rows since the last one, and whenever an idle room is unloaded. Inside one transaction it:
1. takes `pg_try_advisory_xact_lock(hashtext(board_id))`, so two sync instances never compact the same board at once;
2. reads the snapshot and the log rows, loads them into a fresh `Y.Doc` and re-encodes it, which drops garbage-collected history (smaller than a plain merge);
3. upserts the snapshot and deletes **only the row ids it read**. A row committed concurrently, even with a lower sequence id, is never lost; it is simply folded in next time.
4. writes an automatic entry into `board_versions` if the last autosave is older than `AUTO_VERSION_MS` (5 minutes).

This keeps loads to one snapshot plus a short tail, which is why a 2,000-object board reaches a fresh browser in about 0.3 s (`tests/e2e`, "2,000 object board").

**When Postgres goes away** (a restart, a move), the services stay up. Dropped connections are replaced on the next query (`openPool`), API requests answer 500 meanwhile, and open boards keep syncing between people. Edits that could not be written wait in the sync server's memory and are retried every second, and a board is never unloaded while it has some. A service that starts while Postgres is away waits up to 5 minutes for it (`waitForDatabase`), because hosts restart a failing service only a limited number of times.

**Version history** stores full encoded states in `board_versions` (autosaves, named saves, and a "Before restore" copy taken before every restore). **Restore** does not rewind the CRDT, which would break every connected replica. Instead `diffToTarget` computes the forward change (create, update, delete) that turns the live board into the old one, and applies it as one tracked action. Everyone receives it as a normal edit, and it can be undone like an AI result.

## Which devices have a board, and what is left to push

`GET /api/boards/:id/devices` (owner only, `apps/sync/src/devices.js`) lists every browser that has opened the board and says, for each, whether it is online, whether it is up to date, and how many bytes it still needs.

1. **A version is a Yjs snapshot**: the state vector (how many edits we hold from each writer) plus the set of deletions. The state vector alone is not enough, because deleting an object does not move it.
2. **Devices confirm with a ping.** After sending an edit, sync sends a WebSocket ping, at most once a second per board. Browsers answer pings by themselves and a socket keeps its messages in order, so the pong proves that everything before it arrived. The confirmed version is saved in `board_devices`.
3. **The answer is a comparison.** If the device's version equals the live board, nothing needs pushing. If not, `Y.encodeStateAsUpdate(doc, deviceStateVector)` is exactly what Yjs would send, and its size is reported.

Both sync instances write to the same table, so the counts cover devices on either one and remember devices that are offline. A device is a random id kept in the browser's `localStorage`; a client that sends none is counted only while connected. People who lost access and devices unseen for 30 days are left out.

This is reporting only. What is really sent is still decided by the Yjs handshake on connect, so a stale row can never lose an edit. When unsure it says "needs push": someone who closes the tab within a second of an edit may be listed as behind until they return. It covers one direction, server to device: edits made on an offline device are unknown to the server until that device reconnects and sends them.

## How the AI edit stays undoable for everyone

1. `POST /api/boards/:id/ai/{cluster|diagram|summary|critique}` inserts an `ai_jobs` row and `NOTIFY`s the worker. The client polls the job for status and progress.
2. The worker reads the board, calls the model with a JSON schema (`apps/worker/src/ai.js`; Kimi and Claude share one Messages API client), turns the answer into a change set with the pure layout functions in `packages/shared/src/layout.js`, and sends it to sync.
3. Sync applies it with `applyTrackedChange` as **one Yjs transaction**, and records in the shared `actions` map: the ids it created, the full contents of anything it deleted, and the `before`/`after` of every field it changed. Because that record is part of the document, every replica has it, so the undo information is synced too.
4. Undo is `revertAction`: delete what was created, recreate what was deleted, and put back each field **only if it still holds the AI's value**. If a person moved a note after clustering, their move is kept. The revert is itself an ordinary CRDT edit, so it syncs to everyone.
   - In the AI panel, any editor can click "Undo for everyone" on any AI action.
   - For the person who asked, **Ctrl+Z** undoes it in order with their own edits: the client keeps a timeline of AI actions it requested; when that action is newer than the top of the local `Y.UndoManager` stack, Ctrl+Z runs the revert as a local transaction and moves that stack item onto the redo stack, so **Ctrl+Shift+Z re-applies the AI result**.

Per-user undo in general is `Y.UndoManager` with `trackedOrigins = {LOCAL}`: it only ever reverts edits made in this browser, never anybody else's.

A `correct` job, from the button next to every microphone, runs the same way but never touches the board. It returns the corrected texts to the person who asked, and their browser puts them in as an ordinary edit, unless the text has changed since. It has no built-in rules to fall back on: if the model fails, the job fails and the words stay as they were. Other people can't see these jobs, because they can hold a comment that hasn't been posted yet.

## How notifications and comments arrive at once

1. `addComment` in the api saves the comment and one `notifications` row for each person mentioned or replied to. It leaves out anyone who can't open the board any more.
2. It then calls `/internal/notify` with their user ids on **every** sync instance, because their browsers may be connected to any of them. The worker does the same when a critique finishes, and so does marking as read, which clears the badge on a person's other devices.
3. While someone is signed in, their page keeps a second WebSocket open, `/sync/me/notifications`. Sync holds these by user id (`apps/sync/src/bells.js`) and sends the word `changed` to the right ones.
4. The browser fetches `GET /api/notifications` and redraws the bell.

Comments use the same call. When one is added, edited, resolved or deleted, `/internal/notify` also carries the board id, and sync tells everyone who has that board open, mentioned or not. This goes over the board's own WebSocket as a message type of ours (`MSG_COMMENTS_CHANGED`) next to the Yjs ones, and the comments panel fetches the list again.

The message carries no content, so Postgres stays the only source of the list and the unread count, and a repeated or late message does no harm. A lost message does little: the browser also fetches on every reconnect, and once a minute (every 10 seconds while it has no connection, `bell.js` and `CommentsPanel.jsx` in `apps/web/src`).

This needed no faster store. Saving a notification through the api and reading it back takes about 20 ms in total. The wait of up to 10 seconds came from the browser only asking every 10 seconds. The bell now changes in about 30 ms on one machine, plus the network's travel time.

## Sign-in (Better Auth)

`apps/api/src/betterAuth.js` configures [Better Auth](https://www.better-auth.com) inside the api, mounted at `/api/ba/*`, with its tables (`auth_user`, `auth_account`, `auth_session`, `auth_verification`) in the same Postgres; they are created on boot by Better Auth's migrator.

- **Methods**: email + password (hashed by Better Auth), Google, GitHub, Facebook and Microsoft. A provider is configured only when its client id and secret env vars are present.
- **One user, many accounts**: `auth_account` holds one row per linked login (`credential`, `google`, `github`, ...) pointing at one `auth_user`. Signed-in users link more with `link-social`; first-time OAuth sign-in with a verified email that matches an existing email-verified user joins that user.
- **Bridge to the rest of Mirro**: when Better Auth creates an identity, a hook creates the matching row in our `users` table (same id) plus a personal workspace. The browser then calls `GET /api/auth/token`, which checks the Better Auth session cookie and returns Mirro's JWT. That JWT is what the API, the sync WebSocket and role checks already use, so none of them changed, and the eval hooks still mint tokens directly.

## Permissions

Roles: `owner > editor > commenter > viewer`. One function decides someone's role on a board (`roleOnBoard` in `packages/shared/src/roles.js`), and both the api and sync use it:

1. A workspace owner is an owner of every board in it. A board can't shut them out, so there is always someone who can manage it.
2. Otherwise a role set on the board counts, weaker or stronger than the workspace role. So an editor in the workspace can be a viewer on one board. Opening a share link doesn't change it.
3. Otherwise it is the stronger of the workspace role and the share links they joined through that still work.

- **HTTP**: every board route declares the minimum role (`requireBoardRole`). Non-members get 404 rather than 403, so board ids can't be probed.
- **WebSocket**: the sync server checks the JWT and role on upgrade. For viewers and commenters it drops every sync message except step 1 (a read request), so a modified client still can't write (tested by sending raw Yjs updates from a viewer browser). Changing someone's board or workspace role, or removing them, closes their sockets on every sync instance (`/internal/kick`); they reconnect with the new rights, or are refused.
- **Ownership** is handed over, never dropped: the api refuses an owner who lowers their own role, on a board or a workspace. `POST .../handover` makes another member owner and the caller an editor in one SQL statement, so it can't stop halfway with nobody in charge. Someone who owns the workspace keeps the owner role on its boards after handing one over.
- **Removing someone from a workspace** also deletes their roles on its single boards, so nothing is left behind, and closes their sockets. An owner can't remove themselves.
- **Workspace settings** are for owners. `editors_can_create` decides whether editors can create boards; it starts as yes, and `POST /api/boards` checks it.
- **Up to 3 owners** (`MAX_OWNERS`) in a workspace, and up to 3 set on one board; workspace owners own every board on top of that. One of the workspace's owners is its admin owner (`workspaces.admin_id`), at first the person who created it. The others can't remove them or lower their role; they pass it on by handing over the workspace. Changes to owners lock the workspace or board row, so two at once can't get past the limit.
- **Deleting a workspace** is only for the admin owner. It marks the workspace and its boards as deleted in one SQL statement, which ends all access to them, and closes the sockets of everyone who had a board open. The rows stay, so a mistake can still be undone in the database.
- **Share links** carry a role (editor, commenter, viewer) and always expire: 7 days unless the owner picks 1 to 365, or an exact time within a year. Links made before expiry existed have no date and work until the owner sets one or revokes them.
- **Joining through a link** is recorded against the link (`share_link_members`), not copied into `board_members`. The `board_access` view combines the two and leaves out links that expired or were revoked, so access ends at that moment with nothing to clean up, and the person falls back to their workspace role, if they have one. Revoking closes their sockets through the api; for expiry each sync instance checks its open boards every 2 seconds. Extending an expired link brings the people back. Changing the date closes the sockets of the people who joined, so their open boards load the new one. A role an owner sets for someone on the board replaces the link's and doesn't expire, and no link they open later changes it.
- **What a link tells people.** `GET /api/share/:token` needs no sign-in, so a guest can see what they were sent before making an account. Tokens are 144 random bits, and anyone who has one could join anyway. While the link works the answer holds the board's name, who made the link, the role and the end time. Once it has ended the board's name is left out. Someone who had joined still gets it: their refusal on the board (`404 link_ended`) says which board it was, and when and why their access stopped.

## Scaling realtime across instances (bonus)

Every sync instance subscribes to `mirro:board:<id>` while it holds that board. Updates from its own clients are persisted by that instance and published; updates from Redis are applied with origin `redis` and are not re-persisted or re-published. When an instance loads a board it subscribes first, then reads Postgres, then publishes its state vector so peers send anything not yet persisted. Awareness (cursors, names, selections) is fanned out the same way.

Browsers can land on any instance (the api's `/sync` proxy round-robins). Internal REST and AI calls for a board go to a consistent-hash "home" instance (`syncOrder`), so a REST `POST` followed by a `GET` always reads its own write. `tests/integration/stack.test.js` runs two sync instances and checks REST writes and WebSocket clients converge across both.

The web client can also be hosted apart from the api, on Vercel (`vercel.mjs`). Vercel forwards `/api` to the backend, so cookies stay first-party and there is no cross-origin sign-in, while the browser opens the `/sync` WebSocket on the backend directly. That is safe across origins because the socket is authorised by the JWT in its URL, not by a cookie. `MIRRO_BACKEND_URL`, read at build time, sets both.

## Performance at 2,000 objects

- One snapshot read per load; the client also opens from IndexedDB instantly on repeat visits.
- A board link asks for everything at once. The sign-in check, the board's name and role, and the live connection used to wait for one another, a full round trip each. Now `apps/web/src/board/open.js` starts the last two as soon as the address names a board, and the page picks them up when it is ready. The connection is checked by the sync server like any other, and dropped if the board can't be opened. Measured with 2,000 objects and an added 250 ms round trip: 1.7 s before, 0.9 s now.
- The client keeps a plain-object cache updated only for the object ids touched by each Yjs event (`observeDeep`), not by re-reading the whole doc.
- The renderer culls to the viewport, caches wrapped text per object, and below 22 % zoom draws text as grey bars. Measured: about 5 to 9 ms per frame with all 2,000 objects on screen in headless Chrome.
- Drags write at most once per animation frame. A drag is one undo step from pointer down to pointer up, however long it takes (`beginStep` and `endStep` in `store.js`); other edits merge into one step when they are less than 0.4 s apart.

## Security notes

- Passwords hashed with scrypt by Better Auth; JWT secret and internal service token come from env.
- The sync internal API requires `x-internal-token` and should only be reachable on the private network.
- Object fields are whitelisted and type-checked (`sanitizeFields`). Board text sent to the model is wrapped as data, and structured outputs constrain the response shape.
- Eval hooks are off unless `EVAL_HOOKS=1`.

## Trade-offs

| Choice | Instead of | What it gives | What it costs |
|---|---|---|---|
| Yjs CRDT | Locks, or a server that orders every edit | No waiting; edits work offline and merge later | Each open board lives in the sync server's memory; when two people set the same field at once, one value wins |
| One `Y.Map` per object | One JSON value per object | Two people changing different fields both keep their edits | A nested structure to read and write |
| Snapshot plus update log, compacted every 300 updates | Saving the whole board on every edit | Each edit is a small insert | Loading reads two tables, and compaction needs a lock so only one server does it |
| Postgres for data, board state, AI jobs and secrets | A separate queue service | One database to run and back up | A slower queue than a dedicated one, which is fine at this size |
| Redis pub/sub between sync servers | Sending every board to one fixed server | Any server can hold any board | Redis keeps no messages, so Postgres stays the source of truth |
| Canvas 2D drawing | One DOM or SVG element per object | About 1 ms a frame with 2,000 objects | Hit-testing and the text editor are written by hand |
| Restore as a forward edit | Rewinding the CRDT | Open browsers just see a normal edit, and it can be undone | History grows with each restore |
| AI result as one tracked edit | Saving the AI result as many separate edits | One undo removes it, and later human edits are kept | A field-by-field comparison when undoing |
| Built-in rules when the AI call fails | Failing the job | The facilitator always answers | Lower quality, labelled `engine: heuristic` |
