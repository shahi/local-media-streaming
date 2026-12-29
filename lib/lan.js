// Optional access from a phone or TV on the same Wi-Fi. Off until it is switched on in Settings.
// It listens on its own port, and every request needs a session that was opened with the PIN.
'use strict';
const http = require('http');
const os = require('os');
const crypto = require('crypto');

// Everything a phone or TV may use. Settings, keys, drives and library edits stay on this PC.
const ALLOWED = {
  GET: ['ping', 'library', 'events', 'item', 'info', 'thumb', 'art', 'stream', 'convert', 'subs', 'frame', 'clip', 'intro', 'stats', 'review', 'profiles', 'collections', 'settings'],
  HEAD: ['stream', 'art', 'thumb'],
  POST: ['progress', 'user'],
  DELETE: ['progress'],
};
const hash = (pin, salt) => crypto.scryptSync(String(pin), salt, 32).toString('hex');
const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');

module.exports = function Lan({ port, host, settings, saveSettings, handler, readBody, json }) {
  let server = null, error = null;
  const sockets = new Set();
  const fails = new Map(); // ip -> { n, until }
  let allFails = [];
  const cfg = () => settings.lan || (settings.lan = { on: false, salt: '', pin: '', sessions: {} });

  function address() {
    const list = [];
    for (const [name, addrs] of Object.entries(os.networkInterfaces())) {
      if (/vethernet|virtualbox|vmware|wsl|loopback|tailscale|zerotier|vpn|tap|tun/i.test(name)) continue;
      for (const a of addrs || []) if (a.family === 'IPv4' && !a.internal && /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(a.address)) list.push(a.address);
    }
    return list.sort((a, b) => (b.startsWith('192.168.') ? 1 : 0) - (a.startsWith('192.168.') ? 1 : 0)).map((ip) => `http://${ip}:${port}`);
  }
  function authed(req) {
    const m = String(req.headers.cookie || '').match(/(?:^|;\s*)hc_key=([a-f0-9]{64})/);
    const s = m && cfg().sessions[sha(m[1])];
    return !!s && s > Date.now();
  }
  async function login(req, res) {
    const ip = req.socket.remoteAddress, now = Date.now();
    const f = fails.get(ip) || { n: 0, until: 0 };
    allFails = allFails.filter((t) => now - t < 3600e3);
    if (f.until > now || allFails.length >= 20) return json(res, 429, { error: 'Too many wrong tries. Wait ten minutes and try again.' });
    const { pin } = await readBody(req);
    const c = cfg();
    const ok = c.pin && crypto.timingSafeEqual(Buffer.from(hash(pin || '', c.salt), 'hex'), Buffer.from(c.pin, 'hex'));
    if (!ok) {
      f.n++; if (f.n >= 5) { f.n = 0; f.until = now + 10 * 60e3; }
      fails.set(ip, f); allFails.push(now);
      return json(res, 401, { error: 'That PIN is not right.' });
    }
    fails.delete(ip);
    const key = crypto.randomBytes(32).toString('hex');
    for (const [k, t] of Object.entries(c.sessions)) if (t < now) delete c.sessions[k];
    c.sessions[sha(key)] = now + 90 * 86400e3;
    saveSettings();
    res.setHeader('Set-Cookie', `hc_key=${key}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${90 * 86400}`);
    return json(res, 200, { ok: true });
  }
  async function onRequest(req, res) {
    const parts = new URL(req.url, 'http://x').pathname.split('/').filter(Boolean);
    try {
      if (parts[0] === 'api' && parts[1] === 'login' && req.method === 'POST') return await login(req, res);
      if (!authed(req)) {
        if (parts[0] === 'api') return json(res, 401, { error: 'PIN needed' });
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
        return res.end(LOGIN);
      }
      if (parts[0] === 'api' && !(ALLOWED[req.method] || []).includes(parts[1])) return json(res, 403, { error: 'Only on the PC' });
      req.isLan = true;
      return handler(req, res);
    } catch (e) { if (!res.headersSent) json(res, 500, { error: 'error' }); else res.end(); }
  }
  function stop() {
    return new Promise((r) => {
      if (!server) return r();
      const s = server; server = null;
      for (const x of sockets) x.destroy();
      s.close(() => r());
    });
  }
  async function apply() {
    await stop(); error = null;
    if (!cfg().on || !cfg().pin) return;
    await new Promise((r) => {
      server = http.createServer(onRequest);
      server.on('connection', (s) => { sockets.add(s); s.on('close', () => sockets.delete(s)); });
      server.on('error', (e) => { error = e.message; server = null; r(); });
      server.listen(port, host || '0.0.0.0', r);
    });
  }
  async function change({ on, pin }) {
    const c = cfg();
    if (pin) {
      if (!/^\d{4,8}$/.test(pin)) throw new Error('The PIN must be 4 to 8 digits.');
      c.salt = crypto.randomBytes(16).toString('hex'); c.pin = hash(pin, c.salt); c.sessions = {};
    }
    if (on && !c.pin) throw new Error('Choose a PIN first.');
    if (typeof on === 'boolean') { c.on = on; if (!on) c.sessions = {}; }
    saveSettings();
    await apply();
    if (error) throw new Error('Could not start: ' + error);
  }
  return { apply, change, status: () => ({ on: !!cfg().on, hasPin: !!cfg().pin, running: !!server, urls: address(), error }) };
};

const LOGIN = `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Local Media Streaming</title>
<style>*{box-sizing:border-box}body{margin:0;min-height:100vh;display:grid;place-items:center;background:#1E232A;color:#EFE6DB;font:16px "Segoe UI",system-ui,sans-serif}
form{width:min(340px,88vw);text-align:center}h1{font-size:26px;margin:18px 0 4px}p{margin:0 0 22px;opacity:.7}
input{width:100%;font-size:28px;letter-spacing:.4em;text-align:center;padding:14px;border-radius:12px;border:1px solid #EFE6DB33;background:#2B323C;color:inherit}
input:focus{outline:2px solid #72AAAB}button{width:100%;margin-top:12px;padding:14px;border:0;border-radius:12px;background:#FF5722;color:#fff;font:600 17px inherit;font-family:inherit}
#e{color:#FF8A65;min-height:24px;margin-top:14px}</style></head><body><form id="f">
<svg viewBox="0 0 32 32" width="56" height="56"><rect width="32" height="32" rx="8" fill="#72AAAB"/><path d="M12 9.5v13l11-6.5z" fill="#FF5722"/></svg>
<h1>Local Media Streaming</h1><p>Enter the PIN set on the PC</p><input id="p" type="password" inputmode="numeric" autocomplete="off" maxlength="8" aria-label="PIN" autofocus>
<button>Open</button><div id="e" role="alert"></div></form><script>
f.onsubmit=async function(ev){ev.preventDefault();var r=await fetch('/api/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({pin:p.value})});
if(r.ok)location.reload();else{e.textContent=(await r.json()).error;p.value='';p.focus()}}</script></body></html>`;
