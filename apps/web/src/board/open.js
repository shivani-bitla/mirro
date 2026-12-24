// Opening a board takes four answers from the server: who you are, the board's name and your
// role, the live connection, and the objects over that connection. Asked for one after another,
// each waits a full round trip for the one before. So as soon as the address says which board
// is wanted, everything is asked for at once, and the page picks it up when it is ready.
import * as Y from 'yjs';
import { WebsocketProvider } from 'y-websocket';
import { auth, deviceId, prefetch, syncUrl } from '../api.js';

const UNUSED_MS = 15_000;
let early = null; // { boardId, token, doc, provider }

function connect(boardId, token) {
  const doc = new Y.Doc();
  const provider = new WebsocketProvider(syncUrl(), boardId, doc, {
    params: { token, device: deviceId() },
    maxBackoffTime: 4000,
    resyncInterval: 20000,
  });
  return { doc, provider };
}

function dropEarly() {
  early?.provider.destroy();
  early?.doc.destroy();
  early = null;
}

/** Start opening a board while the page that will show it is still getting ready. */
export function openEarly(boardId) {
  dropEarly();
  if (!auth.token) return;
  const mine = early = { boardId, token: auth.token, ...connect(boardId, auth.token) };
  const dropMine = () => { if (early === mine) dropEarly(); };
  // the provider never stops trying by itself, so stop it if the board can't be opened...
  prefetch(`/boards/${boardId}`).catch(dropMine);
  // ...or if nothing came to pick it up, such as when the person has to sign in first
  setTimeout(dropMine, UNUSED_MS);
}

/** The board's document and its live connection: the one opened early, or a new one. */
export function takeConnection(boardId, token) {
  if (early?.boardId !== boardId || early.token !== token) {
    dropEarly();
    return connect(boardId, token);
  }
  const { doc, provider } = early;
  early = null;
  return { doc, provider };
}
