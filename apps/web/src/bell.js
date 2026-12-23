import { auth, syncUrl } from './api.js';

/**
 * Calls onChange as soon as the server says this person's notifications changed, and
 * whenever we may have missed that: on every (re)connect and on a slow timer, which
 * speeds up while there is no connection. Returns a function that stops it.
 */
export function watchBell(onChange) {
  let ws, stopped = false, tries = 0, timer;
  const check = () => {
    clearTimeout(timer);
    timer = setTimeout(check, ws?.readyState === WebSocket.OPEN ? 60_000 : 10_000);
    onChange();
  };
  const connect = () => {
    if (stopped) return;
    ws = new WebSocket(`${syncUrl()}/me/notifications?token=${encodeURIComponent(auth.token)}`);
    ws.onopen = () => { tries = 0; check(); };
    ws.onmessage = check;
    ws.onclose = () => { // also fires when it could not connect at all
      if (stopped) return;
      if (tries === 0) check(); // was open: go back to the quick timer
      setTimeout(connect, Math.min(1000 * 2 ** tries++, 30_000) * (0.5 + Math.random() / 2));
    };
  };
  check();
  connect();
  return () => { stopped = true; clearTimeout(timer); ws.close(); };
}
