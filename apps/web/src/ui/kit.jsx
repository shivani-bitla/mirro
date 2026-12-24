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
export function Menu({ trigger, children, className = '', align = 'right', up = false }) {
  const [open, setOpen] = useState(false);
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

/** When a share link stops working. Links made before links expired have no date. */
export function expiryLabel(iso) {
  if (!iso) return 'Never expires';
  if (isPast(iso)) return 'Expired';
  const hours = (new Date(iso) - Date.now()) / 3600_000;
  return hours <= 24 ? `Expires in ${Math.ceil(hours)} h` : `Expires ${shortDate(new Date(iso))}`;
}

export function Time({ at }) {
  return <time className="muted small" dateTime={new Date(at).toISOString()} title={new Date(at).toLocaleString()}>{timeAgo(at)}</time>;
}

export const plural = (n, word) => `${n.toLocaleString()} ${word}${n === 1 ? '' : 's'}`;
