// Posters, stories, cast and ratings. Looked up online once per title, then kept on this PC.
// Sources (none needs a key): Cinemeta, Wikidata, TVmaze. Only the title, year and IMDb id are sent.
'use strict';
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const crypto = require('crypto');

const UA = { 'User-Agent': 'LocalMediaStreaming/2.0 (personal local media library)' };
const CINEMETA = 'https://v3-cinemeta.strem.io';
const norm = (s) => String(s || '').normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/&/g, 'and').replace(/^(the|a|an)\s+/, '').replace(/[^\p{L}\p{N}]+/gu, '');
const STOP = new Set(["a", "an", "the", "of", "in", "and", "on", "to"]);
const words = (s) => new Set(String(s || "").normalize("NFKD").replace(/[\u0300-\u036f'’]/g, "").toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((w) => w && !STOP.has(w)));
function overlap(a, b) { const A = words(a), B = words(b); if (!A.size || !B.size) return 0; let n = 0; for (const w of A) if (B.has(w)) n++; return n / Math.max(A.size, B.size); }

module.exports = function Info({ DATA_DIR, readJsonSync, saveJson, run, FFMPEG, broadcast, enabled }) {
  const FILE = path.join(DATA_DIR, 'info.json');
  const ART = path.join(DATA_DIR, 'art');
  fs.mkdirSync(ART, { recursive: true });
  const db = readJsonSync(FILE, {});
  const queue = [];
  let busy = false, offlineUntil = 0;

  let wikiNext = 0;
  async function getJson(url, headers = {}, tries = 0) {
    const wiki = /\/\/(www\.wikidata|en\.wikipedia)\.org/.test(url);
    if (wiki) { // Wikimedia asks automatic readers to go slowly
      const wait = wikiNext - Date.now();
      wikiNext = Math.max(Date.now(), wikiNext) + 1500;
      if (wait > 0) await new Promise((r) => setTimeout(r, wait));
    }
    const r = await fetch(url, { headers: { ...UA, ...headers }, signal: AbortSignal.timeout(20000) });
    if (wiki && r.status === 429 && tries < 3) {
      wikiNext = Date.now() + Math.min(120, Math.max(20, Number(r.headers.get('retry-after')) || 0)) * 1000;
      return getJson(url, headers, tries + 1);
    }
    if (!r.ok) { const e = new Error('HTTP ' + r.status); e.status = r.status; throw e; }
    return r.json();
  }
  async function saveImage(url, name) {
    const out = path.join(ART, name);
    if (fs.existsSync(out)) return name;
    try {
      const r = await fetch(url, { headers: UA, signal: AbortSignal.timeout(30000) });
      if (!r.ok || !/^image\//.test(r.headers.get('content-type') || '')) return null;
      const buf = Buffer.from(await r.arrayBuffer());
      if (buf.length < 500) return null;
      await fsp.writeFile(out, buf);
      return name;
    } catch { return null; }
  }

  // ---------- matching ----------
  const yearOf = (m) => +(String(m.releaseInfo || m.year || '').match(/\d{4}/) || [0])[0] || null;
  async function searchType(type, q) {
    const j = await getJson(`${CINEMETA}/catalog/${type}/top/search=${encodeURIComponent(q)}.json`);
    return (j.metas || []).filter((m) => /^tt\d+$/.test(m.id || m.imdb_id || '')).map((m) => ({ tt: m.id || m.imdb_id, type, title: m.name, year: yearOf(m), poster: m.poster }));
  }
  function choose(list, t) {
    const n = norm(t.title);
    const near = (c) => !t.year || !c.year || t.type === 'series' || Math.abs(c.year - t.year) <= 1;
    // 0 = same words, 1 = same up to "or (…)" as in Birdman, 2 = same apart from a leading "The"
    const low = (x) => String(x).toLowerCase().trim();
    const rank = (c) => (low(c.title) === low(t.title) ? 0 : norm(c.title.split(/ or \(| \(/)[0]) === n && / or \(| \(/.test(c.title) ? 1 : norm(c.title) === n ? 2 : 9);
    const off = (c) => (t.year ? Math.abs((c.year || 0) - t.year) : 0);
    const exact = list.filter((c) => rank(c) < 9 && near(c)).sort((x, y) => off(x) - off(y) || rank(x) - rank(y));
    if (exact.length) return exact[0];
    // a looser title is accepted only when the year agrees
    if (t.year) {
      const close = list.filter((c) => c.year && Math.abs(c.year - t.year) <= 1)
        .map((c) => ({ c, s: Math.max(overlap(c.title, t.title), n.length > 5 && (norm(c.title).startsWith(n) || n.startsWith(norm(c.title))) && norm(c.title).length > 5 ? 0.7 : 0) }))
        .sort((a, b) => b.s - a.s)[0];
      if (close && close.s >= 0.6) return close.c;
    }
    return null;
  }
  async function match(t) {
    const title = t.title.replace(/\b(directors? cut|extended( edition| cut)?|remastered|unrated|theatrical( cut)?|criterion)\b.*$/i, '').trim() || t.title;
    const variants = [title];
    const aka = title.split(/\s+aka\s+/i); if (aka.length > 1) variants.push(...aka);
    if (/\s-\s/.test(title)) variants.push(title.split(/\s-\s/).pop(), title.split(/\s-\s/)[0]);
    const types = t.type === 'series' ? ['series', 'movie'] : t.doc ? ['movie', 'series'] : ['movie'];
    for (const type of types) for (const v of variants) {
      const hit = choose(await searchType(type, v), { ...t, title: v, type });
      if (hit) return hit;
    }
    return t.type === 'series' ? null : findOnWikidata(variants, t.year).catch((e) => { if (e.status === 429) throw e; return null; });
  }
  const wdApi = (q) => getJson('https://www.wikidata.org/w/api.php?format=json&' + new URLSearchParams(q));
  // how alike two titles are, 0 to 1, by the letter pairs they share (copes with spelling differences)
  function alike(a, b) {
    a = norm(a); b = norm(b);
    if (a === b) return 1;
    const pairs = (x) => { const m = new Map(); for (let i = 0; i < x.length - 1; i++) { const k = x.slice(i, i + 2); m.set(k, (m.get(k) || 0) + 1); } return m; };
    const A = pairs(a), B = pairs(b); let n = 0;
    for (const [k, v] of A) n += Math.min(v, B.get(k) || 0);
    return (2 * n) / Math.max(1, a.length + b.length - 2);
  }
  // Films the first catalogue does not list (many Bangla, Hindi and Turkish ones) are looked up by name on Wikidata.
  async function findOnWikidata(titles, year) {
    if (!year) return null;
    for (const t of titles) {
      const words = t.replace(/[^\p{L}\p{N} ]/gu, ' ').trim().split(/\s+/);
      for (const q of [words.join(' '), words.map((w) => (w.length > 3 ? w + '~' : w)).join(' ')]) {
        const f = await wdApi({ action: 'query', list: 'search', srlimit: '15', srsearch: q + ' haswbstatement:P31=Q11424|P31=Q24862|P31=Q93204|P31=Q506240 haswbstatement:P345' });
        const ids = ((f.query && f.query.search) || []).map((x) => x.title);
        if (!ids.length) continue;
        const ent = (await wdApi({ action: 'wbgetentities', ids: ids.join('|'), props: 'labels|aliases|claims' })).entities;
        let best = null;
        for (const e of Object.values(ent)) {
          const val = (p) => ((e.claims && e.claims[p]) || []).map((c) => c.mainsnak.datavalue && c.mainsnak.datavalue.value).filter(Boolean);
          const tt = val('P345')[0], years = val('P577').map((d) => +String(d.time).slice(1, 5));
          if (!/^tt\d+$/.test(tt || '') || !years.some((y) => Math.abs(y - year) <= 1)) continue;
          const names = [...Object.values(e.labels || {}).map((l) => l.value), ...Object.values(e.aliases || {}).flat().map((l) => l.value)];
          const score = Math.max(0, ...names.map((x) => alike(x, t)));
          const en = e.labels && (e.labels.en || e.labels.mul);
          if (score >= 0.72 && (!best || score > best.score)) best = { tt, type: 'movie', title: en ? en.value : t, year: years.sort((a, b) => Math.abs(a - year) - Math.abs(b - year))[0], score };
        }
        if (best) return best;
      }
    }
    return null;
  }
  // story and poster from English Wikipedia, for films the first catalogue has nothing about
  async function wikipedia(page) {
    const j = await getJson('https://en.wikipedia.org/w/api.php?format=json&' + new URLSearchParams({ action: 'query', titles: page, prop: 'extracts|pageimages', exintro: '1', explaintext: '1', exsentences: '4', piprop: 'original', pilicense: 'any' }));
    const p = Object.values((j.query && j.query.pages) || {})[0] || {};
    return { text: (p.extract || '').trim(), img: p.original && p.original.source };
  }

  // ---------- details ----------
  async function wikidata(tt) {
    const api = (q) => getJson('https://www.wikidata.org/w/api.php?format=json&' + new URLSearchParams(q));
    const found = await api({ action: 'query', list: 'search', srlimit: '1', srsearch: 'haswbstatement:P345=' + tt });
    const film = found.query && found.query.search[0] && found.query.search[0].title;
    if (!film) return null;
    const claims = (e, p) => ((e && e.claims && e.claims[p]) || []).map((c) => c.mainsnak && c.mainsnak.datavalue && c.mainsnak.datavalue.value).filter(Boolean);
    const e = (await api({ action: 'wbgetentities', ids: film, props: 'claims|sitelinks', sitefilter: 'enwiki' })).entities[film];
    const ids = (p) => claims(e, p).map((v) => v.id);
    const cast = ids('P161').slice(0, 30), dir = ids('P57').slice(0, 3), lang = ids('P364'), set = ids('P179'), country = ids('P495'), genre = ids('P136');
    const all = [...new Set([...cast, ...dir, ...lang, ...set, ...country, ...genre])], ent = {};
    for (let i = 0; i < all.length; i += 50) Object.assign(ent, (await api({ action: 'wbgetentities', ids: all.slice(i, i + 50).join('|'), props: 'labels|claims', languages: 'en|mul' })).entities);
    const name = (id) => { const l = ent[id] && ent[id].labels; return l && (l.en || l.mul) ? (l.en || l.mul).value : null; };
    const person = (id) => { const p = claims(ent[id], 'P18')[0]; return { name: name(id), img: p ? 'https://commons.wikimedia.org/wiki/Special:FilePath/' + encodeURIComponent(p) : null }; };
    const names = (l) => [...new Set(l.map(name).filter(Boolean))];
    return { lang: names(lang), set: names(set), country: names(country), genre: names(genre), page: e.sitelinks && e.sitelinks.enwiki && e.sitelinks.enwiki.title, cast: cast.map(person).filter((p) => p.name), dir: dir.map(person).filter((p) => p.name) };
  }
  async function people(list) {
    const out = [];
    for (const p of list) {
      let img = null;
      if (p.img) {
        const url = /commons\.wikimedia/.test(p.img) ? p.img.replace(/^http:/, 'https:') + '?width=250' : p.img;
        img = await saveImage(url, 'p-' + crypto.createHash('sha1').update(p.name).digest('hex').slice(0, 14) + '.jpg');
      }
      out.push({ name: p.name, ...(p.role ? { role: p.role } : {}), ...(img ? { img } : {}) });
    }
    return out;
  }
  async function mainColor(file) {
    try {
      const b = await run(FFMPEG, ['-v', 'error', '-i', path.join(ART, file), '-vf', 'scale=32:32', '-frames:v', '1', '-f', 'rawvideo', '-pix_fmt', 'rgb24', 'pipe:1']);
      const bins = Array.from({ length: 12 }, () => ({ w: 0, r: 0, g: 0, b: 0 }));
      for (let i = 0; i + 2 < b.length; i += 3) {
        const [r, g, bl] = [b[i], b[i + 1], b[i + 2]];
        const mx = Math.max(r, g, bl), mn = Math.min(r, g, bl), d = mx - mn;
        if (mx < 40 || d < 18) continue;
        let h = mx === r ? ((g - bl) / d + 6) % 6 : mx === g ? (bl - r) / d + 2 : (r - g) / d + 4;
        const w = (d / mx) * (mx / 255);
        const x = bins[Math.floor(h * 2) % 12];
        x.w += w; x.r += r * w; x.g += g * w; x.b += bl * w;
      }
      const top = bins.sort((x, y) => y.w - x.w)[0];
      if (!top.w) return null;
      return '#' + [top.r, top.g, top.b].map((v) => Math.round(v / top.w).toString(16).padStart(2, '0')).join('');
    } catch { return null; }
  }

  async function details(hit) {
    const got = await getJson(`${CINEMETA}/meta/${hit.type}/${hit.tt}.json`).catch((e) => { if (e.status === 404) return {}; throw e; });
    const m = got.meta && got.meta.name ? got.meta : { name: hit.title };
    const arr = (x) => (Array.isArray(x) ? x : x ? String(x).split(/,\s*/) : []);
    const rec = {
      tt: hit.tt, type: hit.type, title: m.name || hit.title, year: yearOf(m) || hit.year,
      desc: m.description || '', genres: arr(m.genre || m.genres), imdb: Number(m.imdbRating) || null,
      awards: m.awards && m.awards !== 'N/A' ? m.awards : '', countries: arr(m.country).map((c) => (/^(USA|United States( of America)?)$/i.test(c) ? 'United States' : /^UK$/i.test(c) ? 'United Kingdom' : c)),
      writers: arr(m.writer).slice(0, 4), langs: [], sets: [],
    };
    let cast = arr(m.cast).map((name) => ({ name }));
    let dirs = arr(m.director).map((name) => ({ name }));
    // when Wikidata is busy the record is saved without photos and language, and finished later
    const wd = await wikidata(hit.tt).catch(() => { rec.partial = true; return null; });
    if (wd) {
      rec.langs = wd.lang;
      rec.sets = wd.set.filter((s) => !/greatest|\btop \d|\blist\b|registry|canon\b/i.test(s));
      if (!rec.countries.length) rec.countries = wd.country.map((c) => (c === 'United States of America' ? 'United States' : c));
      if (!rec.genres.length) rec.genres = [...new Set(wd.genre.map((g) => (g.match(/drama|comedy|thriller|romance|romantic|action|adventure|horror|crime|war|history|historical|documentary|fantasy|animat|biograph|music|family|mystery/i) || [''])[0].toLowerCase()).filter(Boolean).map((g) => ({ romantic: 'Romance', historical: 'History', animat: 'Animation', biograph: 'Biography' }[g] || g[0].toUpperCase() + g.slice(1))))];
      const pic = (p) => { const x = [...wd.cast, ...wd.dir].find((y) => norm(y.name) === norm(p.name)); return x ? { ...p, img: x.img } : p; };
      cast = cast.map(pic); dirs = (dirs.length ? dirs : wd.dir).map(pic);
      for (const p of wd.cast.sort((a, b) => (b.img ? 1 : 0) - (a.img ? 1 : 0))) if (cast.length < 12 && !cast.some((c) => norm(c.name) === norm(p.name))) cast.push(p);
    }
    if (hit.type === 'series') {
      rec.episodes = {};
      for (const v of m.videos || []) if (v.season && (v.episode || v.number)) rec.episodes[`${v.season}x${v.episode || v.number}`] = { name: v.name || v.title || '', text: v.overview || v.description || '', air: (v.released || v.firstAired || '').slice(0, 10) };
      try {
        const show = await getJson('https://api.tvmaze.com/lookup/shows?imdb=' + hit.tt);
        rec.tvmaze = show.id;
        if (!rec.langs.length && show.language) rec.langs = [show.language];
        const tv = await getJson(`https://api.tvmaze.com/shows/${show.id}/cast`);
        const list = [];
        for (const c of tv) if (!list.some((x) => x.name === c.person.name)) list.push({ name: c.person.name, role: c.character && c.character.name, img: c.person.image && c.person.image.medium });
        if (list.length) cast = list;
      } catch {}
    }
    rec.cast = await people(cast.slice(0, 12));
    rec.directors = await people(dirs.slice(0, 3));
    let wiki = null;
    if (wd && wd.page && (!rec.desc || !m.poster)) wiki = await wikipedia(wd.page).catch(() => null);
    if (!rec.desc && wiki) rec.desc = wiki.text;
    const img = (kind) => `https://images.metahub.space/${kind}/medium/${hit.tt}/img`;
    const [poster, bg, logo] = await Promise.all([
      saveImage(img('poster'), hit.tt + '-poster.jpg').then((x) => x || (m.poster ? saveImage(m.poster, hit.tt + '-poster.jpg') : null)).then((x) => x || (wiki && wiki.img ? saveImage(wiki.img, hit.tt + '-poster.jpg') : null)),
      saveImage(img('background'), hit.tt + '-bg.jpg'),
      saveImage(img('logo'), hit.tt + '-logo.png'),
    ]);
    Object.assign(rec, { poster, bg, logo });
    if (poster || bg) rec.color = await mainColor(poster || bg);
    return rec;
  }

  // ---------- queue ----------
  // target: { key, title, year, type: 'movie' | 'series', doc }
  function due(t) {
    const r = db[t.key];
    if (!r) return true;
    if (r.state === 'none') return Date.now() - r.at > 21 * 86400e3;
    if (r.partial) return Date.now() - r.at > 10 * 60e3 && (r.tries || 0) < 12;
    if (r.state === 'error') return Date.now() - r.at > 3600e3;
    return false;
  }
  function sync(targets) {
    if (!enabled()) return;
    for (const t of targets) if (due(t) && !queue.some((q) => q.key === t.key)) queue.push(t);
    kick();
  }
  async function kick() {
    if (busy || !queue.length || !enabled()) return;
    if (Date.now() < offlineUntil) { setTimeout(kick, offlineUntil - Date.now() + 500); return; }
    busy = true;
    const t = queue.shift();
    try {
      const old = db[t.key];
      const hit = old && old.partial ? { tt: old.tt, type: old.type, title: old.title, year: old.year } : await match(t);
      if (hit) {
        const rec = await details(hit);
        db[t.key] = { state: 'ok', at: Date.now(), ...rec, ...(old && old.manual ? { manual: true } : {}), ...(rec.partial ? { tries: ((old && old.tries) || 0) + 1 } : {}) };
        if (rec.partial) setTimeout(() => sync([t]), 11 * 60e3).unref();
      }
      else db[t.key] = { state: 'none', at: Date.now() };
    } catch (e) {
      if (!e.status) { // no internet: try the whole list again later
        queue.unshift(t); offlineUntil = Date.now() + 5 * 60e3; busy = false; setTimeout(kick, 5 * 60e3 + 500);
        return;
      }
      db[t.key] = { state: 'error', at: Date.now(), msg: e.message };
    }
    saveJson(FILE, db);
    broadcast('info', { id: t.key, left: queue.length });
    busy = false;
    setTimeout(kick, 400);
  }
  async function setMatch(key, tt, type) {
    const rec = { state: 'ok', manual: true, at: Date.now(), ...(await details({ tt, type })) };
    db[key] = rec; saveJson(FILE, db); broadcast('info', { id: key, left: queue.length });
    return rec;
  }
  function clear(key) { db[key] = { state: 'none', manual: true, at: Date.now() + 3650 * 86400e3 }; saveJson(FILE, db); broadcast('info', { id: key }); }
  async function search(q) {
    const tt = String(q).match(/tt\d{6,10}/);
    if (tt) {
      for (const type of ['movie', 'series']) {
        const j = await getJson(`${CINEMETA}/meta/${type}/${tt[0]}.json`).catch(() => null);
        if (j && j.meta && j.meta.name) return [{ tt: tt[0], type, title: j.meta.name, year: yearOf(j.meta), poster: j.meta.poster }];
      }
      return [];
    }
    const [a, b] = await Promise.all([searchType('movie', q).catch(() => []), searchType('series', q).catch(() => [])]);
    return [...a.slice(0, 10), ...b.slice(0, 5)];
  }

  const art = (f) => (f ? '/api/art/' + f : null);
  function brief(key) {
    const r = db[key];
    if (!r || r.state !== 'ok') return null;
    return {
      title: r.title, year: r.year, genres: r.genres, imdb: r.imdb, countries: r.countries, langs: r.langs, color: r.color || null, tt: r.tt,
      poster: art(r.poster), bg: art(r.bg), logo: art(r.logo), desc: r.desc, manual: !!r.manual,
      directors: (r.directors || []).map((p) => p.name), cast: (r.cast || []).map((p) => p.name),
    };
  }
  function full(key) {
    const r = db[key];
    if (!r || r.state !== 'ok') return null;
    const pp = (l) => (l || []).map((p) => ({ ...p, img: art(p.img) }));
    return { ...brief(key), awards: r.awards, writers: r.writers, people: pp(r.cast), makers: pp(r.directors), manual: !!r.manual };
  }
  function artFile(name) { return /^[a-z0-9-]+\.(jpg|png)$/i.test(name) ? path.join(ART, name) : null; }
  return { db, sync, setMatch, clear, search, brief, full, artFile, match, details, sameTitle: (a, b) => alike(a, b) >= 0.45 || overlap(a, b) >= 0.4, status: () => ({ left: queue.length + (busy ? 1 : 0) }) };
};
