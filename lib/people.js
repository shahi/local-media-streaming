// Profiles, and everything that belongs to one viewer: progress, watch history, watchlist, ratings, notes.
'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const COLORS = ['#FF5722', '#72AAAB', '#C9A227', '#8E6BBF', '#4F8A5B', '#C2527A'];
const pad = (n) => String(n).padStart(2, '0');
const dayKey = (t = Date.now()) => { const d = new Date(t); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };

module.exports = function People({ DATA_DIR, readJsonSync, saveJson, flushWrites }) {
  const DIR = path.join(DATA_DIR, 'profiles');
  const LIST = path.join(DATA_DIR, 'profiles.json');
  fs.mkdirSync(DIR, { recursive: true });
  let profiles = readJsonSync(LIST, null);
  if (!Array.isArray(profiles) || !profiles.length) {
    profiles = [{ id: 'main', name: 'Me', color: COLORS[0] }];
    saveJson(LIST, profiles);
  }
  const stores = new Map();

  // The first profile keeps using the original data/progress.json, so nothing had to be moved.
  const fileFor = (id, what) => (id === 'main' && what === 'progress' ? path.join(DATA_DIR, 'progress.json') : path.join(DIR, `${id}-${what}.json`));

  function store(id) {
    if (!profiles.some((p) => p.id === id)) id = 'main';
    if (stores.has(id)) return stores.get(id);
    const s = {
      id,
      progress: readJsonSync(fileFor(id, 'progress'), {}),
      user: Object.assign({ watchlist: {}, ratings: {}, notes: {} }, readJsonSync(fileFor(id, 'user'), {})),
      history: Object.assign({ since: Date.now(), days: {}, finished: [], titles: {} }, readJsonSync(fileFor(id, 'history'), {})),
      lastBeat: 0,
      save(what) { saveJson(fileFor(id, what), s[what]); },
    };
    s.save('history');
    stores.set(id, s);
    return s;
  }

  // Adds real playing time. A page can never claim more seconds than have passed since its last report.
  function addTime(s, item, seconds, speed) {
    const now = Date.now();
    const cap = s.lastBeat ? (now - s.lastBeat) / 1000 + 3 : 15;
    s.lastBeat = now;
    const sec = Math.min(Math.max(0, Number(seconds) || 0), cap, 600);
    if (sec < 0.5) return;
    const k = dayKey(now);
    const day = s.history.days[k] || (s.history.days[k] = {});
    day[item.id] = Math.round(((day[item.id] || 0) + sec) * 10) / 10;
    remember(s, item);
    s.save('history');
  }
  function remember(s, item) {
    s.history.titles[item.id] = { title: item.title, kind: item.kind, seriesId: item.seriesId, seriesTitle: item.seriesTitle, season: item.season, episode: item.episode, year: item.year || null, duration: item.duration, section: item.section };
  }
  function addFinished(s, item, manual) {
    const last = [...s.history.finished].reverse().find((f) => f.id === item.id);
    if (last && Date.now() - last.at < 6 * 3600e3) return false;
    s.history.finished.push({ id: item.id, at: Date.now(), ...(manual ? { manual: true } : {}) });
    remember(s, item);
    s.save('history');
    return true;
  }
  function removeFinished(s, id) {
    const i = s.history.finished.map((f) => f.id).lastIndexOf(id);
    if (i >= 0) { s.history.finished.splice(i, 1); s.save('history'); }
  }

  function add(name) {
    name = String(name || '').trim().slice(0, 24);
    if (!name || profiles.length >= 6) return null;
    const p = { id: crypto.randomBytes(4).toString('hex'), name, color: COLORS.find((c) => !profiles.some((x) => x.color === c)) || COLORS[0] };
    profiles.push(p); saveJson(LIST, profiles);
    return p;
  }
  function rename(id, name) {
    const p = profiles.find((x) => x.id === id);
    name = String(name || '').trim().slice(0, 24);
    if (!p || !name) return false;
    p.name = name; saveJson(LIST, profiles);
    return true;
  }
  // Removing a profile keeps its files on disk under a "removed-" name.
  function remove(id) {
    if (id === 'main' || !profiles.some((p) => p.id === id)) return false;
    flushWrites();
    profiles = profiles.filter((p) => p.id !== id);
    stores.delete(id);
    saveJson(LIST, profiles);
    for (const what of ['progress', 'user', 'history']) {
      const f = fileFor(id, what);
      try { if (fs.existsSync(f)) fs.renameSync(f, path.join(DIR, `removed-${path.basename(f)}`)); } catch {}
    }
    return true;
  }
  function fromRequest(req) {
    const m = String(req.headers.cookie || '').match(/(?:^|;\s*)hc_profile=([a-z0-9]+)/);
    return store(m ? m[1] : 'main');
  }
  return { list: () => profiles, store, fromRequest, addTime, addFinished, removeFinished, add, rename, remove, dayKey };
};
