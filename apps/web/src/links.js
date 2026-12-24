// Accept path-style links too: /b/<id>?token=... and /s/<token>. Imported before App,
// which reads the address, token included, as soon as it loads.
const m = location.pathname.match(/^\/(b|s)\/([A-Za-z0-9_-]+)\/?$/);
if (m) history.replaceState(null, '', `/#/${m[1]}/${m[2]}${location.search}`);
