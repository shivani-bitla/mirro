// Small shared pieces: avatars, dropdown menus, role select, relative times.
import React, { useEffect, useRef, useState } from 'react';
import { colorFor } from '../board/store.js';

export function Avatar({ id, name, color, size = 28, ...rest }) {
  const initials = (name || '?').trim().split(/\s+/).map((w) => w[0]).slice(0, 2).join('').toUpperCase();
  return (
    <span className="avatar" style={{ background: color || colorFor(id || name || ''), width: size, height: size, fontSize: Math.round(size * 0.4) }} title={name} {...rest}>
      {initials}
    </span>
  );
}

/** A button with a dropdown. Closes on outside click, Escape, or when an item calls close(). */
export function Menu({ trigger, children, className = '', align = 'right', up = false, startOpen = false }) {
  const [open, setOpen] = useState(startOpen);
  const ref = useRef(null);
  useEffect(() => {
    if (!open) return undefined;
    const down = (e) => { if (!ref.current?.contains(e.target)) setOpen(false); };
    const key = (e) => { if (e.key === 'Escape') { e.stopPropagation(); setOpen(false); } };
    window.addEventListener('pointerdown', down, true);
    window.addEventListener('keydown', key, true);
    return () => { window.removeEventListener('pointerdown', down, true); window.removeEventListener('keydown', key, true); };
  }, [open]);
  return (
    <div className="menu-wrap" ref={ref}>
      {trigger({ open, onClick: () => setOpen(!open), 'aria-expanded': open, 'aria-haspopup': true })}
      {open && <div className={`popover ${align} ${up ? 'up' : ''} ${className}`}>{children(() => setOpen(false))}</div>}
    </div>
  );
}

export const ROLES = ['owner', 'editor', 'commenter', 'viewer'];
const ROLE_LABEL = { owner: 'Owner', editor: 'Can edit', commenter: 'Can comment', viewer: 'Can view' };
export const roleLabel = (r) => ROLE_LABEL[r] || r;
// "You can ..." and "They can ..."
export const ROLE_CAN = {
  editor: 'add, change and delete anything on the board',
  commenter: 'read and write comments, but not change the board',
  viewer: 'look around and read comments, but not change anything',
};

/** For someone in the workspace, `inherited` is their role there. It is offered first, with the value ''. */
export function RoleSelect({ value, onChange, roles = ROLES, inherited, ...rest }) {
  return (
    <select value={value} onChange={(e) => onChange(e.target.value)} aria-label="Role" {...rest}>
      {inherited && <option value="">{roleLabel(inherited)} (workspace)</option>}
      {roles.map((r) => <option key={r} value={r}>{roleLabel(r)}</option>)}
    </select>
  );
}

export const shortDate = (d) => d.toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });

export function timeAgo(iso) {
  const d = new Date(iso);
  const s = (Date.now() - d.getTime()) / 1000;
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  if (s < 7 * 86400) return `${Math.floor(s / 86400)} d ago`;
  return shortDate(d);
}

export const isPast = (iso) => Boolean(iso) && new Date(iso) <= new Date();

/** A day and time, such as "Wed, 30 Dec, 11:40 am". The year is there only when it isn't this one. */
export function dayAndTime(iso) {
  const d = new Date(iso);
  const year = d.getFullYear() === new Date().getFullYear() ? undefined : 'numeric';
  return d.toLocaleString(undefined, { weekday: 'short', day: 'numeric', month: 'short', year, hour: 'numeric', minute: '2-digit' });
}

export function timeLeft(iso) {
  const min = Math.round((new Date(iso) - Date.now()) / 60_000);
  if (min < 1) return 'under a minute left';
  if (min < 60) return `${min} min left`;
  const hours = Math.round(min / 60);
  return hours < 48 ? `${plural(hours, 'hour')} left` : `${plural(Math.round(hours / 24), 'day')} left`;
}

/** "Maya, Dev and Lena", or "Maya, Dev and 4 others" for a longer list. */
export function nameList(names) {
  const shown = names.length > 3 ? [...names.slice(0, 2), `${names.length - 2} others`] : names;
  return new Intl.ListFormat('en-GB').format(shown);
}

export function Time({ at }) {
  return <time className="muted small" dateTime={new Date(at).toISOString()} title={new Date(at).toLocaleString()}>{timeAgo(at)}</time>;
}

export const plural = (n, word) => `${n.toLocaleString()} ${word}${n === 1 ? '' : 's'}`;
