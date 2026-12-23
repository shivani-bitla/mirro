import React from 'react';
import { ChevronsUpDown, LogOut, UserRound } from 'lucide-react';
import { Avatar, Menu } from './kit.jsx';

/** Avatar button with the account page and sign out behind it. `wide` shows the name too. */
export default function AccountMenu({ user, onLogout, wide = false }) {
  return (
    <Menu align={wide ? 'left' : 'right'} up={wide} trigger={(p) => (
      <button type="button" className={wide ? 'account-row' : 'avatar-btn'} aria-label="Your account" onClick={p.onClick} aria-expanded={p['aria-expanded']} aria-haspopup="true">
        <Avatar id={user.id} name={user.name} size={30} />
        {wide && <><span className="who"><b>{user.name}</b><span className="muted small">@{user.handle}</span></span><ChevronsUpDown size={16} /></>}
      </button>
    )}>
      {(close) => (
        <>
          <div className="menu-id"><b>{user.name}</b><span className="muted small">{user.email || `@${user.handle}`}</span></div>
          <hr />
          <a className="item" href="#/account" onClick={close}><UserRound size={16} />Account and sign-in</a>
          <button type="button" className="item" onClick={onLogout}><LogOut size={16} />Sign out</button>
        </>
      )}
    </Menu>
  );
}
