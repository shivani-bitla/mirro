// The open notification bells. A bell is one WebSocket per browser tab, and the only
// thing ever sent on it is "your notifications changed": the browser then fetches the
// list from the API, so the list and the unread count have a single source, Postgres.
import { send } from './rooms.js';

export class Bells {
  constructor() {
    this.sockets = new Map(); // user id -> Set of ws
  }

  add(userId, ws) {
    if (!this.sockets.has(userId)) this.sockets.set(userId, new Set());
    const mine = this.sockets.get(userId).add(ws);
    ws.on('close', () => {
      mine.delete(ws);
      if (!mine.size && this.sockets.get(userId) === mine) this.sockets.delete(userId);
    });
  }

  ring(userId) {
    for (const ws of this.sockets.get(userId) || []) send(ws, 'changed');
  }

  shutdown() {
    for (const mine of this.sockets.values()) for (const ws of mine) ws.close(1012, 'restarting');
  }
}
