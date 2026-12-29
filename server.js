// Local Media Streaming: a local, offline streaming dashboard for your own movie folder.
// No dependencies. Needs Node 18+ and ffmpeg/ffprobe on PATH (or FFMPEG_DIR).
'use strict';
const http = require('http');
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const crypto = require('crypto');
const { spawn, execFileSync } = require('child_process');

const ROOT = __dirname;
const CONFIG = Object.assign(
  { port: 8795, host: '127.0.0.1' },
  readJsonSync(path.join(ROOT, 'config.json'), {})
);
const PORT = Number(process.env.PORT || CONFIG.port);
const HOST = process.env.HOST || CONFIG.host;
const DATA_DIR = process.env.HC_DATA ? path.resolve(process.env.HC_DATA) : path.join(ROOT, 'data');
const CACHE_DIR = path.join(ROOT, 'cache');
const THUMB_DIR = path.join(CACHE_DIR, 'thumbs');
const SUB_DIR = path.join(CACHE_DIR, 'subs');
const PUBLIC_DIR = path.join(ROOT, 'public');
const DL_SUB_DIR = path.join(DATA_DIR, 'subtitles');
for (const d of [DATA_DIR, CACHE_DIR, THUMB_DIR, SUB_DIR, DL_SUB_DIR]) fs.mkdirSync(d, { recursive: true });
function downloadedSubPath(id) { return path.join(DL_SUB_DIR, id + '.en.srt'); }

const VIDEO_EXT = new Set(['.mp4', '.m4v', '.mkv', '.avi', '.mov', '.webm', '.wmv', '.flv', '.ts', '.mpg', '.mpeg', '.divx']);
const FINISHED_RATIO = 0.93;

function findTool(name) {
  const exe = process.platform === 'win32' ? name + '.exe' : name;
  if (process.env.FFMPEG_DIR) return path.join(process.env.FFMPEG_DIR, exe);
  try {
    const cmd = process.platform === 'win32' ? 'where' : 'which';
    const out = execFileSync(cmd, [exe], { encoding: 'utf8' }).split(/\r?\n/).filter(Boolean);
    if (out.length) return out[0].trim();
  } catch {}
  return knownPlaces().map((dir) => path.join(dir, exe)).find((f) => fs.existsSync(f)) || exe;
}
function knownPlaces() {
  if (process.platform !== 'win32') return [];
  const local = process.env.LOCALAPPDATA || '', roaming = process.env.APPDATA || '';
  const dirs = [path.join(local, 'Microsoft', 'WinGet', 'Links')];
  for (const base of [path.join(local, 'Programs', 'Python'), path.join(roaming, 'Python')]) {
    try { for (const v of fs.readdirSync(base)) if (/^Python3/i.test(v)) dirs.push(path.join(base, v, 'Scripts')); } catch {}
  }
  return dirs;
}
const FFMPEG = findTool('ffmpeg');
const FFPROBE = findTool('ffprobe');

function readJsonSync(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '')); } catch { return fallback; }
}
let writeTimers = {};
const pendingWrites = new Map();
function writeJsonNow(file, obj) {
  const text = JSON.stringify(obj, null, 1);
  const tmp = file + '.tmp';
  try {
    fs.writeFileSync(tmp, text);
    fs.renameSync(tmp, file);
  } catch {
    // Rename can fail on Windows while another program holds the file; write in place instead.
    try { fs.writeFileSync(file, text); } catch (e) { console.error('save failed', file, e.message); }
  }
}
function saveJson(file, obj) {
  clearTimeout(writeTimers[file]);
  pendingWrites.set(file, obj);
  writeTimers[file] = setTimeout(() => { pendingWrites.delete(file); writeJsonNow(file, obj); }, 300);
}
function flushWrites() {
  for (const [file, obj] of pendingWrites) { clearTimeout(writeTimers[file]); writeJsonNow(file, obj); }
  pendingWrites.clear();
}
process.on('exit', flushWrites);
for (const sig of ['SIGINT', 'SIGTERM', 'SIGBREAK', 'SIGHUP']) process.on(sig, () => { flushWrites(); process.exit(0); });

const COVERS_FILE = path.join(DATA_DIR, 'covers.json');
const META_FILE = path.join(CACHE_DIR, 'meta.json');
const covers = readJsonSync(COVERS_FILE, {});
const metaCache = readJsonSync(META_FILE, {});
const People = require('./lib/people')({ DATA_DIR, readJsonSync, saveJson, flushWrites });

// ---------- small concurrency limiter ----------
function limiter(max) {
  let active = 0; const q = [];
  const next = () => {
    if (active >= max || !q.length) return;
    active++;
    const { fn, res, rej } = q.shift();
    fn().then(res, rej).finally(() => { active--; next(); });
  };
  return (fn) => new Promise((res, rej) => { q.push({ fn, res, rej }); next(); });
}
const probeLimit = limiter(6);
const thumbLimit = limiter(2);

function run(cmd, args, opts = {}) {
  return new Promise((resolve, reject) => {
    const p = spawn(cmd, args, { windowsHide: true });
    const out = []; let err = '';
    p.stdout.on('data', (d) => out.push(d));
    p.stderr.on('data', (d) => { if (err.length < 4000) err += d; });
    p.on('error', reject);
    p.on('close', (code) => code === 0 || opts.ignoreCode ? resolve(Buffer.concat(out)) : reject(new Error(err || 'exit ' + code)));
  });
}

// ---------- probing ----------
async function probe(file, st, cacheKey) {
  const key = cacheKey || file;
  const sig = st.size + ':' + Math.round(st.mtimeMs);
  if (metaCache[key] && metaCache[key].sig === sig && metaCache[key].audios) return metaCache[key];
  const buf = await probeLimit(() => run(FFPROBE, ['-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', file]));
  const j = JSON.parse(buf.toString('utf8'));
  const v = (j.streams || []).find((s) => s.codec_type === 'video' && !(s.disposition && s.disposition.attached_pic));
  const a = (j.streams || []).find((s) => s.codec_type === 'audio');
  const audios = (j.streams || []).filter((s) => s.codec_type === 'audio').map((s, i) => ({
    index: i, codec: s.codec_name, channels: s.channels || 0,
    lang: (s.tags && s.tags.language) || '', title: (s.tags && s.tags.title) || '',
  }));
  const subs = (j.streams || []).filter((s) => s.codec_type === 'subtitle').map((s, i) => ({
    index: i, codec: s.codec_name,
    lang: (s.tags && s.tags.language) || '', title: (s.tags && s.tags.title) || '',
  }));
  const meta = {
    sig,
    duration: Number(j.format && j.format.duration) || 0,
    vcodec: v ? v.codec_name : null, pixfmt: v ? v.pix_fmt : null,
    width: v ? v.width : 0, height: v ? v.height : 0,
    acodec: a ? a.codec_name : null, channels: a ? a.channels : 0,
    audios, subs,
  };
  metaCache[key] = meta;
  saveJson(META_FILE, metaCache);
  return meta;
}

function playMode(ext, meta) {
  const okV = ['h264'].includes(meta.vcodec) || (ext === '.webm' && ['vp8', 'vp9', 'av1'].includes(meta.vcodec));
  const okA = !meta.acodec || ['aac', 'mp3', 'opus', 'vorbis'].includes(meta.acodec);
  const okC = ['.mp4', '.m4v', '.webm', '.mov'].includes(ext);
  return okV && okA && okC ? 'direct' : 'convert';
}

// ---------- names ----------
function cleanName(raw) {
  let s = raw.replace(/\.[a-z0-9]{2,4}$/i, '').replace(/[._]+/g, ' ').replace(/\s+/g, ' ').trim();
  const m = s.match(/^(.*?)[\s([]*\b((?:19|20)\d{2})\b/);
  let title = s, year = null;
  if (m && m[1].trim()) { title = m[1]; year = Number(m[2]); }
  else title = s.replace(/[[(].*$/, '');
  title = title.replace(/[\s([\-]+$/, '').trim();
  return { title: title || raw, year };
}
function parseEpisode(fileName) {
  const base = fileName.replace(/\.[a-z0-9]{2,4}$/i, '');
  let season = null, episode = null, title = null;
  let m = base.match(/S(\d{1,2})\s*E(\d{1,3})(.*)$/i);
  if (m) { season = +m[1]; episode = +m[2]; title = m[3]; }
  else {
    m = base.match(/Season\s*(\d+)\s*Episode\s*(\d+)(.*)$/i);
    if (m) { season = +m[1]; episode = +m[2]; title = m[3]; }
    else { m = base.match(/(?:Episode|Ep)\s*(\d+)(.*)$/i); if (m) { episode = +m[1]; title = m[2]; } }
  }
  if (title != null) title = title.replace(/^[\s\-–:.]+/, '').replace(/[._]+/g, ' ').trim();
  return { season, episode, title: title || base };
}
const idOf = (rel) => crypto.createHash('sha1').update(rel.toLowerCase()).digest('hex').slice(0, 12);
// strip release-group noise from an episode title
function junkStrip(t) {
  return String(t || '').replace(/[._]+/g, ' ')
    .replace(/\s*[[(][^\])]*(?:\d{3,4}p|x26[45]|web|hdtv|bluray|rip)[^\])]*[\])]/gi, '')
    .replace(/\b(?:PDTV|HDTV|WEB[- ]?DL|WEBRip|WEB|480p|720p|1080p|2160p|x264|x265|HEVC|XviD|iNTERNAL|BluRay|BrRip|DVDRip|AMZN|NF|AAC\S*|AC3|MVGroup|eztv)\b.*$/i, '')
    .replace(/\s*-\s*YouTube\s*$/i, '').replace(/\s*(?:mp4|mkv)?\s*-\s*Google Drive\s*$/i, '').replace(/\s+/g, ' ')
    .replace(/^[\s\-–:.]+|[\s\-–:.]+$/g, '').trim();
}
// episode number and title for documentary files named in many different ways
function docEpisode(fileName) {
  let b = fileName.replace(/\.[a-z0-9]{2,4}$/i, '').replace(/[._]+/g, ' ');
  if (!/\s/.test(b)) b = b.replace(/-+/g, ' ');  // Cosmos-01-Shores-of-Cosmic-Ocean
  let m = b.match(/S(\d{1,2})\s*E(\d{1,3})(.*)$/i);
  if (m) return { season: +m[1], episode: +m[2], title: junkStrip(m[3]) };
  m = b.match(/\b(\d{1,2})\s*of\s*\d{1,2}\b(.*)$/i);
  if (m) return { episode: +m[1], title: junkStrip(m[2]) || `Part ${+m[1]}` };
  m = b.match(/\(?\bEp(?:isode)?\s*(\d{1,3})\)?/i);
  if (m) return { episode: +m[1], title: junkStrip(b.replace(m[0], ' ')) };
  m = b.match(/^(\d{1,3})\s*[.\-]\s*(.+)$/);
  if (m) return { episode: +m[1], title: junkStrip(m[2]) };
  m = b.match(/\s(\d{1,3})\s+-\s+(.+)$/);
  if (m) return { episode: +m[1], title: junkStrip(m[2]) };
  m = b.match(/^[A-Za-z]+\s+(\d{1,3})\s+(.+)$/);
  if (m) return { episode: +m[1], title: junkStrip(m[2]) };
  return { episode: null, title: junkStrip(b) };
}

// ---------- library scan ----------
async function walk(dir, depth = 0) {
  let entries = [];
  try { entries = await fsp.readdir(dir, { withFileTypes: true }); } catch { return []; }
  const out = [];
  for (const e of entries) {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) { if (depth < 6 && !hidden(e.name)) out.push(...await walk(full, depth + 1)); }
    else if (VIDEO_EXT.has(path.extname(e.name).toLowerCase())) out.push(full);
  }
  return out;
}

// system folders found when a whole drive is added
const hidden = (name) => /^[.$]|^system volume information$/i.test(name);

let library = { items: new Map(), movies: [], series: [] };

async function scan() {
  const items = new Map();
  const movies = [], series = [];
  let incomplete = false;

  async function makeItem(full, extra) {
    const st = await fsp.stat(full).catch(() => null);
    if (!st) return null;
    // a file still being copied in: skip it now, the watcher rescans once it settles
    if (Date.now() - st.mtimeMs < 8000) { incomplete = true; return null; }
    const base0 = extra.base;
    const rel = base0.prefix + '/' + path.relative(base0.root, full).replace(/\\/g, '/');
    const meta = await probe(full, st, rel).catch(() => null);
    if (!meta || !meta.duration) { incomplete = true; return null; }
    const ext = path.extname(full).toLowerCase();
    const id = idOf(rel);
    const dir = path.dirname(full);
    const base = path.basename(full, ext);
    // sidecar subtitles: same basename first, else the only .srt/.vtt in a single-video folder
    const siblings = await fsp.readdir(dir).catch(() => []);
    const subFiles = siblings.filter((n) => /\.(srt|vtt)$/i.test(n));
    let sidecars = subFiles.filter((n) => n.toLowerCase().startsWith(base.toLowerCase()));
    if (!sidecars.length && extra.singleInFolder) sidecars = subFiles;
    const subs = [
      ...sidecars.map((n, i) => ({ id: 'f' + i, label: subLabel(n, base), file: path.join(dir, n) })),
      ...(meta.subs || []).filter((s) => ['subrip', 'ass', 'ssa', 'mov_text', 'webvtt', 'text'].includes(s.codec))
        .map((s) => ({ id: 'e' + s.index, label: [langName(s.lang), s.title].filter(Boolean).join(' · ') || 'Embedded ' + (s.index + 1), stream: s.index, lang: s.lang })),
    ];
    const dl = downloadedSubPath(id);
    if (fs.existsSync(dl)) subs.push({ id: 'd0', label: 'English (downloaded)', file: dl, downloaded: true });
    const item = Object.assign({
      id, rel, file: full, ext, size: st.size,
      duration: meta.duration || 0, width: meta.width || 0, height: meta.height || 0,
      mode: playMode(ext, meta), vcodec: meta.vcodec, acodec: meta.acodec, channels: meta.channels, audios: meta.audios || [],
      subs, added: st.mtimeMs,
    }, extra);
    delete item.singleInFolder; delete item.base;
    Object.assign(item, { section: base0.section, source: base0.source });
    items.set(id, item);
    return item;
  }

  async function scanMovies(base) {
    const tops = await fsp.readdir(base.root, { withFileTypes: true }).catch(() => []);
  for (const t of tops) {
    const full = path.join(base.root, t.name);
    if (t.isDirectory()) {
      if (hidden(t.name)) continue;
      const subdirs = (await fsp.readdir(full, { withFileTypes: true }).catch(() => [])).filter((d) => d.isDirectory());
      const seasonDirs = subdirs.filter((d) => /season\s*\d+|^s\d{1,2}$/i.test(d.name));
      if (seasonDirs.length) {
        const name = cleanName(t.name);
        const sid = idOf('series:' + base.prefix + '/' + t.name);
        const s = { id: sid, kind: 'series', title: name.title, year: name.year, seasons: [], extras: [], section: base.section, source: base.source };
        for (const sd of seasonDirs) {
          const sn = +(sd.name.match(/(\d+)/) || [0, 0])[1];
          const files = await walk(path.join(full, sd.name));
          const eps = [];
          for (const f of files) {
            const ep = parseEpisode(path.basename(f));
            const it = await makeItem(f, { kind: 'episode', seriesId: sid, seriesTitle: s.title, season: ep.season || sn, episode: ep.episode, title: ep.title, base });
            if (it) eps.push(it);
          }
          if (!eps.length) continue;
          eps.sort((a, b) => (a.episode || 0) - (b.episode || 0) || a.title.localeCompare(b.title));
          s.seasons.push({ number: sn, episodes: eps.map((e) => e.id) });
        }
        s.seasons.sort((a, b) => a.number - b.number);
        // loose files + non-season folders become extras
        const extraFiles = [];
        for (const sd of subdirs.filter((d) => !seasonDirs.includes(d))) extraFiles.push(...await walk(path.join(full, sd.name)));
        for (const e of await fsp.readdir(full, { withFileTypes: true })) if (e.isFile() && VIDEO_EXT.has(path.extname(e.name).toLowerCase())) extraFiles.push(path.join(full, e.name));
        for (const f of extraFiles.sort()) {
          const it = await makeItem(f, { kind: 'extra', seriesId: sid, seriesTitle: s.title, title: extraTitle(f, s.title), base });
          if (it) s.extras.push(it.id);
        }
        // cover from first episode
        s.coverId = (s.seasons[0] && s.seasons[0].episodes[0]) || s.extras[0];
        if (s.seasons.length || s.extras.length) series.push(s);
      } else {
        const files = (await walk(full)).filter((f) => !/\bsample\b/i.test(path.basename(f)));
        const sizes = new Map(files.map((f) => [f, (() => { try { return fs.statSync(f).size; } catch { return 0; } })()]));
        files.sort((a, b) => sizes.get(b) - sizes.get(a));
        for (const f of files) {
          const name = cleanName(files.length === 1 ? t.name : path.basename(f));
          const it = await makeItem(f, { kind: 'movie', title: name.title, year: name.year, singleInFolder: files.length === 1, base });
          if (it) movies.push(it.id);
        }
      }
    } else if (VIDEO_EXT.has(path.extname(t.name).toLowerCase())) {
      const name = cleanName(t.name);
      const it = await makeItem(full, { kind: 'movie', title: name.title, year: name.year, singleInFolder: false, base });
      if (it) movies.push(it.id);
    }
  }
  }

  // the folders chosen in Settings; one on a removable disk only while it is plugged in
  for (const m of Folders.mounted()) {
    const base = { root: m.root, prefix: m.id, section: m.folder.type === 'docs' ? 'docs' : 'movies', source: m.name };
    if (m.folder.type === 'docs') await scanDocs(base);
    else await scanMovies(base);
  }

  async function scanDocs(base) {
    const tops2 = await fsp.readdir(base.root, { withFileTypes: true }).catch(() => []);
    for (const t of tops2) {
      const full = path.join(base.root, t.name);
      if (!t.isDirectory()) {
        if (VIDEO_EXT.has(path.extname(t.name).toLowerCase())) {
          const name = cleanName(t.name);
          const it = await makeItem(full, { kind: 'movie', title: name.title, year: name.year, singleInFolder: false, base });
          if (it) movies.push(it.id);
        }
        continue;
      }
      const files = (await walk(full)).filter((f) => !/\bsample\b/i.test(path.basename(f)));
      if (!files.length) continue;
      if (/^(others?|misc|extras?)$/i.test(t.name) || files.length === 1) {
        for (const f of files) {
          const name = cleanName(files.length === 1 && !/^(others?|misc|extras?)$/i.test(t.name) ? t.name : path.basename(f));
          const it = await makeItem(f, { kind: 'movie', title: name.title, year: name.year, singleInFolder: files.length === 1, base });
          if (it) movies.push(it.id);
        }
        continue;
      }
      // a folder of several videos is a documentary series
      const name = cleanName(t.name);
      const sid = idOf('series:' + base.prefix + '/' + t.name);
      const s = { id: sid, kind: 'series', title: name.title, year: name.year, seasons: [], extras: [], section: base.section, source: base.source };
      const parsed = files.map((f) => {
        const ep = docEpisode(path.basename(f));
        const sd = path.relative(full, path.dirname(f)).match(/season\s*s?0*(\d+)/i);
        const key = (x) => x.toLowerCase().replace(/[^a-z0-9]/g, '');
        const sk = key(name.title);
        const parts = String(ep.title || '').split(/\s+-\s+/).filter((x) => !(sk && key(x).startsWith(sk)));
        const title = parts.length ? parts.join(' - ') : ep.title;
        return { f, season: ep.season || (sd ? +sd[1] : 1), episode: ep.episode, title };
      }).sort((a, b) => a.season - b.season || (a.episode || 1e9) - (b.episode || 1e9) || a.f.localeCompare(b.f));
      const bySeason = new Map();
      for (const p of parsed) {
        if (!bySeason.has(p.season)) bySeason.set(p.season, []);
        bySeason.get(p.season).push(p);
      }
      for (const [sn, list] of [...bySeason].sort((a, b) => a[0] - b[0])) {
        let next = Math.max(0, ...list.map((p) => p.episode || 0));
        const eps = [];
        for (const p of list) {
          const episode = p.episode || ++next;
          const it = await makeItem(p.f, { kind: 'episode', seriesId: sid, seriesTitle: s.title, season: sn, episode, title: p.title || `Episode ${episode}`, base });
          if (it) eps.push(it);
        }
        if (!eps.length) continue;
        eps.sort((a, b) => a.episode - b.episode);
        s.seasons.push({ number: sn, episodes: eps.map((e) => e.id) });
      }
      s.coverId = s.seasons[0] && s.seasons[0].episodes[0];
      if (s.seasons.length) series.push(s);
    }
  }

  movies.sort((a, b) => items.get(a).title.localeCompare(items.get(b).title));
  series.sort((a, b) => a.title.localeCompare(b.title));
  const prev = library;
  library = { items, movies, series, scannedAt: Date.now() };
  if (incomplete) scheduleRescan(15000);
  // tell open pages what changed
  const added = [...items.values()].filter((it) => prev.items.size && !prev.items.has(it.id) && it.kind !== 'extra');
  const sig = (L) => [...L.items.values()].map((it) => it.id + ':' + it.subs.length).sort().join('|');
  if (prev.scannedAt && sig(prev) !== sig(library)) {
    broadcast('library', { added: added.map((it) => it.kind === 'movie' ? it.title : `${it.seriesTitle} S${it.season} E${it.episode}`) });
  }
  return library;
}

// "Show Name - Behind the scenes.mkv" inside "Show Name" is listed as "Behind the scenes"
function extraTitle(file, series) {
  const full = path.basename(file, path.extname(file));
  const flat = (x) => x.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  const parts = full.split(/\s+-\s+/);
  while (parts.length > 1 && flat(parts[0]).startsWith(flat(series))) parts.shift();
  return parts.join(' - ').trim() || full;
}

let scanning = null, scanAgain = false;
function ensureScan(force) {
  if (scanning) { if (force) scanAgain = true; return scanning; }
  if (library.scannedAt && !force) return Promise.resolve(library);
  scanning = scan().catch((e) => { console.error('[scan]', e); return library; }).finally(() => {
    scanning = null;
    if (scanAgain) { scanAgain = false; ensureScan(true); }
    else { Subs.queueAuto(); syncInfo(); }
  });
  return scanning;
}

// ---------- rescans ----------
let rescanTimer = null;
function scheduleRescan(delay = 4000) {
  clearTimeout(rescanTimer);
  rescanTimer = setTimeout(() => ensureScan(true), delay);
}

// ---------- library folders ----------
const Folders = require('./lib/folders')({
  DATA_DIR, readJsonSync, saveJson, videoExt: VIDEO_EXT,
  onChange: () => ensureScan(true), onFiles: scheduleRescan,
  broadcast: (type, data) => broadcast(type, data),
});

// ---------- live updates to open pages (server-sent events) ----------
const clients = new Set();
function broadcast(type, data) {
  const msg = `event: ${type}\ndata: ${JSON.stringify(data || {})}\n\n`;
  for (const res of clients) res.write(msg);
}
setInterval(() => { for (const res of clients) res.write(': ping\n\n'); }, 25000);

const LANGS = { eng: 'English', en: 'English', ara: 'Arabic', ar: 'Arabic', ben: 'Bangla', bn: 'Bangla', fre: 'French', fra: 'French', spa: 'Spanish', ger: 'German', deu: 'German', kor: 'Korean', jpn: 'Japanese', hin: 'Hindi' };
function langName(l) { return LANGS[(l || '').toLowerCase()] || (l ? l.toUpperCase() : ''); }
function subLabel(file, base) {
  const rest = file.slice(0, -4).slice(base.length).replace(/^[._\s-]+/, '');
  return rest ? (langName(rest) || rest) : 'Subtitles';
}

// ---------- public view of items ----------
function audioLabel(a) {
  const ch = a.channels > 2 ? (a.channels === 6 ? '5.1' : a.channels === 8 ? '7.1' : a.channels + 'ch') : 'stereo';
  const lang = langName(a.lang === 'und' ? '' : a.lang);
  return [lang || (a.title ? '' : 'Track ' + (a.index + 1)), a.title, ch].filter(Boolean).join(' · ');
}
function view(it, store) {
  const p = store.progress[it.id] || null;
  const info = it.kind === 'movie' ? Info.brief(it.id) : null;
  const rating = store.user.ratings[it.id];
  const o = {
    id: it.id, kind: it.kind, title: info && info.title && (info.manual || Info.sameTitle(it.title, info.title)) ? info.title : it.title, year: it.year || (info && info.year) || null,
    info, listed: store.user.watchlist[it.id] || 0, myRating: rating ? rating.n : 0, note: store.user.notes[it.id] || '',
    audios: it.audios.length > 1 ? it.audios.map((a) => ({ index: a.index, label: audioLabel(a) })) : [],
    audioLangs: [...new Set(it.audios.map((a) => langName(a.lang === 'und' ? '' : a.lang)).filter(Boolean))],
    duration: it.duration, width: it.width, height: it.height,
    mode: it.mode, size: it.size, added: it.added,
    subs: it.subs.map((s) => ({ id: s.id, label: s.label })),
    subState: Subs.state[it.id] ? Subs.state[it.id].state : (Subs.needs(it) ? 'missing' : 'ok'),
    audio: it.acodec ? `${it.acodec.toUpperCase()} ${it.channels > 2 ? (it.channels === 6 ? '5.1' : it.channels + 'ch') : 'stereo'}` : '',
    folder: path.dirname(it.rel),
    thumb: `/api/thumb/${it.id}?v=${covers[it.id] || 0}`,
    progress: p ? { position: p.position, finished: !!p.finished, updated: p.updated } : null,
    section: it.section || 'main', category: it.category || null, source: it.source || null,
  };
  if (it.kind !== 'movie') Object.assign(o, { seriesId: it.seriesId, seriesTitle: it.seriesTitle, season: it.season || null, episode: it.episode || null });
  return o;
}
function libraryView(store) {
  const L = library;
  return {
    movies: L.movies.map((id) => view(L.items.get(id), store)),
    series: L.series.map((s) => ({
      id: s.id, kind: 'series', title: s.title, year: s.year, section: s.section || 'main', source: s.source || null,
      info: Info.brief(s.id), listed: store.user.watchlist[s.id] || 0, myRating: (store.user.ratings[s.id] || {}).n || 0, note: store.user.notes[s.id] || '',
      cover: s.coverId ? `/api/thumb/${s.coverId}?v=${covers[s.coverId] || 0}` : null,
      seasons: s.seasons.map((x) => ({ number: x.number, episodes: x.episodes.map((id) => view(L.items.get(id), store)) })),
      extras: s.extras.map((id) => view(L.items.get(id), store)),
    })),
    folders: Folders.list(),
    collections: collections(),
    profile: store.id, profiles: People.list(),
    infoLeft: Info.status().left,
  };
}

// ---------- posters and stories, collections ----------
const Info = require('./lib/info')({ DATA_DIR, readJsonSync, saveJson, run, FFMPEG, broadcast, enabled: () => settings.onlineInfo !== false });
function syncInfo() {
  const t = [];
  for (const id of library.movies) { const it = library.items.get(id); t.push({ key: id, title: it.title, year: it.year, type: 'movie', doc: it.section === 'docs' }); }
  for (const s of library.series) t.push({ key: s.id, title: s.title, year: s.year, type: 'series' });
  Info.sync(t);
}
const COLLECTIONS_FILE = path.join(DATA_DIR, 'collections.json');
let ownCollections = readJsonSync(COLLECTIONS_FILE, []);
// Film series are found from the online info; the viewer can add their own on top.
function collections() {
  const sets = new Map();
  for (const id of library.movies) {
    const r = Info.db[id];
    if (!r || r.state !== 'ok') continue;
    for (const raw of r.sets || []) {
      const name = raw.replace(/\s*\((film|movie)[^)]*\)/i, '').replace(/\s+(in film|film series|films|film trilogy|franchise|series)$/i, (m) => (/trilogy/i.test(m) ? ' Trilogy' : '')).trim();
      if (!sets.has(name)) sets.set(name, new Map());
      if (!sets.get(name).has(r.tt)) sets.get(name).set(r.tt, { id, year: r.year || 0 });
    }
  }
  let auto = [...sets].filter(([, m]) => m.size > 1).map(([name, m]) => ({ id: 'auto-' + idOf('set:' + name), name, auto: true, items: [...m.values()].sort((a, b) => a.year - b.year).map((x) => x.id) }));
  // "Star Wars" already holds every film of "Star Wars original trilogy": keep the larger one
  auto = auto.filter((a) => !auto.some((b) => b !== a && a.items.every((x) => b.items.includes(x)) && (b.items.length > a.items.length || b.name.length < a.name.length || (b.name.length === a.name.length && b.name < a.name))));
  return [...ownCollections.map((c) => ({ ...c, items: c.items.filter((id) => library.items.has(id)) })), ...auto.sort((a, b) => b.items.length - a.items.length || a.name.localeCompare(b.name))];
}

// ---------- thumbnails ----------
async function thumb(it, size, variant) {
  const w = size === 'wide' ? 1600 : 640;
  const out = path.join(THUMB_DIR, `${it.id}-${size}-${variant}.jpg`);
  try { await fsp.access(out); return out; } catch {}
  return thumbLimit(async () => {
    try { await fsp.access(out); return out; } catch {}
    const fracs = [0.22, 0.35, 0.48, 0.6, 0.72, 0.14, 0.82, 0.41];
    const dur = it.duration || 600;
    const t = Math.max(1, dur * fracs[variant % fracs.length]);
    const args = ['-v', 'error', '-ss', t.toFixed(2), '-i', it.file, '-frames:v', '1',
      '-vf', `thumbnail=48,scale=${w}:-2`, '-q:v', '3', '-y', out];
    try { await run(FFMPEG, args); }
    catch { await run(FFMPEG, ['-v', 'error', '-ss', '5', '-i', it.file, '-frames:v', '1', '-vf', `scale=${w}:-2`, '-q:v', '3', '-y', out]); }
    return out;
  });
}

// ---------- subtitles ----------
function decodeText(buf) {
  if (buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf) buf = buf.subarray(3);
  if (buf[0] === 0xff && buf[1] === 0xfe) return new TextDecoder('utf-16le').decode(buf.subarray(2));
  try { return new TextDecoder('utf-8', { fatal: true }).decode(buf); }
  catch {
    for (const enc of ['windows-1256', 'windows-1252']) { try { return new TextDecoder(enc).decode(buf); } catch {} }
    return buf.toString('latin1');
  }
}
function parseCues(text) {
  const cues = [];
  const toSec = (t) => { const m = t.trim().match(/(?:(\d+):)?(\d{1,2}):(\d{2})[,.](\d{1,3})/); return m ? (+(m[1] || 0)) * 3600 + (+m[2]) * 60 + (+m[3]) + (+m[4].padEnd(3, '0')) / 1000 : null; };
  for (const block of text.replace(/\r/g, '').split(/\n{2,}/)) {
    const lines = block.split('\n');
    const ti = lines.findIndex((l) => l.includes('-->'));
    if (ti < 0) continue;
    const [a, b] = lines[ti].split('-->');
    const s = toSec(a), e = toSec(b);
    if (s == null || e == null) continue;
    const t = lines.slice(ti + 1).join('\n').replace(/<(?!\/?(i|b|u)>)[^>]*>/gi, '').replace(/\{\\[^}]*\}/g, '').trim();
    if (!t || /(downloaded from|yts\.|yify|opensubtitles|subscene)/i.test(t)) continue;
    cues.push({ s, e, t });
  }
  return cues.sort((x, y) => x.s - y.s);
}
async function subtitles(it, subId, from) {
  const s = it.subs.find((x) => x.id === subId);
  if (!s) return null;
  if (s.file) return parseCues(decodeText(await fsp.readFile(s.file)));
  const cacheFile = path.join(SUB_DIR, `${it.id}-${s.id}.srt`);
  let buf;
  try { buf = await fsp.readFile(cacheFile); }
  catch {
    // Reading every line means reading the whole film, which is slow on a USB disk.
    // A page can first ask for just the few minutes it is about to show.
    if (from != null) {
      const part = await run(FFMPEG, ['-v', 'error', '-ss', String(from), '-i', it.file, '-t', '240', '-map', `0:s:${s.stream}`, '-f', 'srt', 'pipe:1']);
      return parseCues(decodeText(part)).map((c) => ({ ...c, s: c.s + from, e: c.e + from }));
    }
    buf = await run(FFMPEG, ['-v', 'error', '-i', it.file, '-map', `0:s:${s.stream}`, '-f', 'srt', 'pipe:1']);
    await fsp.writeFile(cacheFile, buf);
  }
  return parseCues(decodeText(buf));
}

// ---------- automatic English subtitles (OpenSubtitles + ffsubsync) ----------
const SETTINGS_FILE = path.join(DATA_DIR, 'settings.json');
const SUBSTATE_FILE = path.join(DATA_DIR, 'subs-status.json');
const settings = Object.assign({ osApiKey: '', osUser: '', osPass: '', autoSubs: true, onlineInfo: true }, readJsonSync(SETTINGS_FILE, {}));
const FFS = findTool('ffs');

const Subs = (() => {
  const state = readJsonSync(SUBSTATE_FILE, {}); // id -> { state, msg, at, title, release, synced, hashMatch }
  const queue = [];
  let busy = false, quotaUntil = 0, token = null, tokenAt = 0, apiBase = 'https://api.opensubtitles.com/api/v1';
  const info = { remaining: null, allowed: null, resetAt: null, lastError: null };
  const configured = () => !!settings.osApiKey;
  const RETRY = { none: 7 * 86400e3, error: 3600e3, nosync: 0 };

  function label(it) { return it.kind === 'movie' ? it.title : `${it.seriesTitle} S${it.season} E${it.episode}`; }
  function set(id, st, extra = {}) {
    const it = library.items.get(id);
    state[id] = Object.assign({}, state[id], { state: st, at: Date.now(), title: it ? label(it) : (state[id] || {}).title }, extra);
    if (st !== 'error' && st !== 'none') delete state[id].msg;
    saveJson(SUBSTATE_FILE, state);
    broadcast('subs-status', { id, ...state[id] });
  }
  function hasEnglish(it) {
    return it.subs.some((s) => s.downloaded || /english/i.test(s.label) || (s.file && s.label === 'Subtitles') || (s.lang && /^en/i.test(s.lang)));
  }
  function needs(it) { return it && (it.kind === 'movie' || it.kind === 'episode') && !hasEnglish(it); }
  function eligible(it, force) {
    if (!needs(it)) return false;
    const s = state[it.id];
    if (force || !s) return true;
    if (['searching', 'downloading', 'syncing', 'queued', 'quota'].includes(s.state)) return true;
    const wait = RETRY[s.state];
    return wait != null && Date.now() - s.at > wait;
  }
  function enqueue(id, front) {
    const i = queue.indexOf(id);
    if (i >= 0) { if (!front) return; queue.splice(i, 1); }
    front ? queue.unshift(id) : queue.push(id);
    const s = state[id];
    if (!s || !['searching', 'downloading', 'syncing'].includes(s.state)) set(id, 'queued');
  }
  function queueAuto(retryErrors) {
    if (!configured()) return;
    if (retryErrors) for (const [id, s] of Object.entries(state)) if (s.state === 'error' && library.items.has(id)) enqueue(id);
    if (!settings.autoSubs) { kick(); return; }
    for (const id of library.movies) if (eligible(library.items.get(id))) enqueue(id);
    // episodes and anything interrupted earlier
    for (const [id, s] of Object.entries(state)) {
      const it = library.items.get(id);
      if (it && ['queued', 'searching', 'downloading', 'syncing', 'quota'].includes(s.state) && needs(it)) enqueue(id);
    }
    kick();
  }
  // called when a title is opened: it jumps the queue, plus the next two episodes
  function prioritize(id, force) {
    const it = library.items.get(id);
    if (!it || !configured()) return false;
    const ids = [id];
    if (it.kind === 'episode') {
      const s = library.series.find((x) => x.id === it.seriesId);
      const flat = s ? s.seasons.flatMap((x) => x.episodes) : [];
      const i = flat.indexOf(id);
      if (i >= 0) ids.push(...flat.slice(i + 1, i + 3));
    }
    let any = false;
    ids.reverse().forEach((x, n) => {
      const item = library.items.get(x);
      if (eligible(item, force && x === id)) { enqueue(x, true); any = true; }
    });
    kick();
    return any;
  }

  async function api(method, p, body, useToken) {
    const headers = { 'Api-Key': settings.osApiKey, 'User-Agent': 'LocalMediaStreaming v1.0', Accept: 'application/json' };
    if (body) headers['Content-Type'] = 'application/json';
    if (useToken && token) headers.Authorization = 'Bearer ' + token;
    const r = await fetch(apiBase + p, { method, headers, body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(30000) });
    const text = await r.text();
    let j; try { j = JSON.parse(text); } catch { j = { message: text.slice(0, 200) }; }
    if (!r.ok) {
      const e = new Error((j && (j.message || (j.errors && j.errors.join(', ')))) || 'HTTP ' + r.status);
      e.status = r.status; e.body = j; throw e;
    }
    return j;
  }
  async function login(force) {
    if (!settings.osUser || !settings.osPass) return null;
    if (token && !force && Date.now() - tokenAt < 20 * 3600e3) return token;
    apiBase = 'https://api.opensubtitles.com/api/v1';
    const j = await api('POST', '/login', { username: settings.osUser, password: settings.osPass });
    token = j.token; tokenAt = Date.now();
    if (j.base_url) apiBase = 'https://' + j.base_url.replace(/^https?:\/\//, '').replace(/\/+$/, '') + '/api/v1';
    if (j.user) { info.allowed = j.user.allowed_downloads; if (info.remaining == null) info.remaining = j.user.allowed_downloads; }
    return token;
  }

  async function osHash(file, size) {
    const CH = 65536;
    const fh = await fsp.open(file, 'r');
    try {
      const buf = Buffer.alloc(CH * 2);
      await fh.read(buf, 0, CH, 0);
      await fh.read(buf, CH, CH, Math.max(0, size - CH));
      let h = BigInt(size);
      for (let i = 0; i < buf.length; i += 8) h = (h + buf.readBigUInt64LE(i)) & 0xFFFFFFFFFFFFFFFFn;
      return h.toString(16).padStart(16, '0');
    } finally { await fh.close(); }
  }
  const tokens = (s) => new Set(String(s || '').toLowerCase().split(/[^a-z0-9]+/).filter((t) => t.length > 1));
  function similarity(a, b) {
    const A = tokens(a), B = tokens(b);
    if (!A.size || !B.size) return 0;
    let n = 0; for (const t of A) if (B.has(t)) n++;
    return n / Math.max(A.size, B.size);
  }
  function qs(obj) {
    return new URLSearchParams(Object.entries(obj).filter(([, v]) => v != null && v !== '')
      .map(([k, v]) => [k, String(v).toLowerCase()]).sort((a, b) => a[0].localeCompare(b[0]))).toString();
  }

  async function findImdb(it) {
    const title = it.kind === 'movie' ? it.title : it.seriesTitle;
    const words = title.split(/\s+/);
    const norm = (s) => String(s || '').toLowerCase().replace(/^the\s+/, '').replace(/[^a-z0-9]+/g, '');
    // try the full title, then shorter versions of it
    for (let n = words.length; n >= 1; n--) {
      const q = words.slice(0, n).join(' ');
      const j = await api('GET', '/features?' + qs({ query: q, type: it.kind === 'movie' ? 'movie' : 'tvshow' }));
      const hit = (j.data || []).map((d) => d.attributes).find((a) => norm(a.title) === norm(title) && (!it.year || it.kind !== 'movie' || !a.year || Math.abs(+a.year - it.year) <= 1));
      if (hit && hit.imdb_id) return hit.imdb_id;
      if (n <= Math.max(1, words.length - 2)) break;
    }
    return null;
  }

  async function search(it) {
    const hash = await osHash(it.file, it.size).catch(() => null);
    const base = it.kind === 'episode'
      ? { type: 'episode', query: it.seriesTitle, season_number: it.season, episode_number: it.episode }
      : { type: 'movie', query: it.title, year: it.year };
    const tries = [
      { ...base, moviehash: hash, languages: 'en' },
      it.kind === 'movie' && it.year ? { type: 'movie', query: it.title, languages: 'en' } : null,
      'imdb',
    ].filter(Boolean);
    for (let q of tries) {
      if (q === 'imdb') {
        // title search can miss (e.g. numbers in titles): look the film up, then search by its IMDb id
        const imdb = await findImdb(it);
        if (!imdb) continue;
        q = it.kind === 'episode'
          ? { parent_imdb_id: imdb, season_number: it.season, episode_number: it.episode, moviehash: hash, languages: 'en' }
          : { imdb_id: imdb, moviehash: hash, languages: 'en' };
      }
      const j = await api('GET', '/subtitles?' + qs(q));
      let list = (j.data || []).map((d) => d.attributes).filter((a) => a && a.language === 'en' && a.files && a.files.length && !a.foreign_parts_only);
      if (it.kind === 'episode') {
        list = list.filter((a) => !a.feature_details || a.feature_details.season_number == null ||
          (a.feature_details.season_number === it.season && a.feature_details.episode_number === it.episode));
      }
      if (list.length) {
        const fileName = path.basename(it.file);
        const score = (a) => (a.moviehash_match ? 1000 : 0) + (a.from_trusted ? 40 : 0) - (a.hearing_impaired ? 30 : 0)
          - (a.machine_translated || a.ai_translated ? 300 : 0) + Math.log10((a.download_count || 0) + 1) * 15
          + similarity(a.release, fileName) * 120 + (a.files.length === 1 ? 10 : -40);
        list.sort((x, y) => score(y) - score(x));
        return list[0];
      }
    }
    return null;
  }

  function runSync(video, input, output) {
    return new Promise((resolve) => {
      const p = spawn(FFS, [video, '-i', input, '-o', output], { windowsHide: true, env: Object.assign({}, process.env, { PYTHONIOENCODING: 'utf-8', NO_COLOR: '1', COLUMNS: '200' }) });
      let log = '';
      p.stdout.on('data', (d) => { log += d; }); p.stderr.on('data', (d) => { log += d; });
      const timer = setTimeout(() => p.kill('SIGKILL'), 15 * 60e3);
      p.on('error', () => { clearTimeout(timer); resolve({ ok: false, log: 'ffsubsync is not installed' }); });
      p.on('close', (code) => {
        clearTimeout(timer);
        const off = log.match(/offset seconds:\s*([-\d.]+)/i);
        resolve({ ok: code === 0 && fs.existsSync(output), offset: off ? Number(off[1]) : null, log: log.slice(-600) });
      });
    });
  }

  async function fetchFor(it) {
    set(it.id, 'searching');
    if (settings.osUser && settings.osPass) await login().catch((e) => { info.lastError = 'Login failed: ' + e.message; });
    const best = await search(it);
    if (!best) { set(it.id, 'none', { msg: 'No English subtitles found online' }); return; }

    set(it.id, 'downloading', { release: best.release });
    let dl;
    try { dl = await api('POST', '/download', { file_id: best.files[0].file_id }, true); }
    catch (e) {
      if (e.status === 401 && token) { await login(true); dl = await api('POST', '/download', { file_id: best.files[0].file_id }, true); }
      else if (e.status === 406 || (e.body && e.body.remaining === 0)) {
        const reset = e.body && (e.body.reset_time_utc ? Date.parse(e.body.reset_time_utc) : null);
        quotaUntil = reset && reset > Date.now() ? reset : Date.now() + 6 * 3600e3;
        info.remaining = 0; info.resetAt = quotaUntil;
        set(it.id, 'quota', { msg: 'Daily download limit reached' });
        queue.unshift(it.id);
        return 'quota';
      } else throw e;
    }
    if (dl.remaining != null) info.remaining = dl.remaining;
    if (dl.reset_time_utc) info.resetAt = Date.parse(dl.reset_time_utc);
    const r = await fetch(dl.link, { signal: AbortSignal.timeout(60000) });
    if (!r.ok) throw new Error('Download failed (HTTP ' + r.status + ')');
    const text = decodeText(Buffer.from(await r.arrayBuffer()));
    if (!/-->/.test(text)) throw new Error('Downloaded file was not a subtitle');
    const raw = path.join(DL_SUB_DIR, it.id + '.raw.srt');
    await fsp.writeFile(raw, text, 'utf8');

    let synced = false, offset = null, finalText = text;
    if (!best.moviehash_match) {
      // not made for this exact file: line it up with the film's audio
      set(it.id, 'syncing', { release: best.release });
      const out = path.join(DL_SUB_DIR, it.id + '.synced.srt');
      const res = await runSync(it.file, raw, out);
      if (res.ok) { finalText = decodeText(await fsp.readFile(out)); synced = true; offset = res.offset; fsp.unlink(out).catch(() => {}); }
      else console.error('[subs] sync failed for', it.title, res.log);
    }
    await fsp.writeFile(downloadedSubPath(it.id), finalText, 'utf8');
    set(it.id, 'done', { release: best.release, hashMatch: !!best.moviehash_match, synced, offset });
    await ensureScan(true);
    broadcast('subs-ready', { id: it.id, title: label(it) });
  }

  async function kick() {
    if (busy || !configured() || !queue.length) return;
    if (Date.now() < quotaUntil) { setTimeout(kick, Math.min(quotaUntil - Date.now() + 5000, 3600e3)); return; }
    busy = true;
    const id = queue.shift();
    const it = library.items.get(id);
    let result;
    try {
      if (it && needs(it)) result = await fetchFor(it);
      else if (it && state[id] && state[id].state === 'queued') delete state[id];
      info.lastError = null;
    } catch (e) {
      const msg = e.status === 401 || e.status === 403 ? 'The OpenSubtitles API key was not accepted' : e.message;
      info.lastError = msg;
      if (it) set(id, 'error', { msg });
      if (e.status === 401 || e.status === 403) { busy = false; return; }
      if (e.status === 429) await new Promise((r) => setTimeout(r, 5000));
    }
    busy = false;
    if (result !== 'quota') setTimeout(kick, 1200); else kick();
  }

  function status() {
    const items = Object.entries(state).filter(([id]) => library.items.has(id))
      .map(([id, s]) => ({ id, ...s })).sort((a, b) => b.at - a.at);
    return {
      configured: configured(), autoSubs: settings.autoSubs, syncTool: FFS, busy, queue: queue.length,
      remaining: info.remaining, allowed: info.allowed, resetAt: info.resetAt || (quotaUntil > Date.now() ? quotaUntil : null),
      lastError: info.lastError, items,
    };
  }
  async function verify() {
    await api('GET', '/subtitles?' + qs({ languages: 'en', query: 'casablanca' }));
    if (settings.osUser && settings.osPass) await login(true);
  }
  function reset() { token = null; tokenAt = 0; quotaUntil = 0; info.lastError = null; }
  return { queueAuto, prioritize, kick, status, verify, reset, needs, state };
})();

// ---------- video encoder detection ----------
let encoder = null;
async function detectEncoder() {
  const tries = [
    ['h264_nvenc', ['-c:v', 'h264_nvenc', '-preset', 'p4', '-tune', 'hq', '-rc', 'vbr', '-cq', '21', '-b:v', '0']],
    ['h264_qsv', ['-c:v', 'h264_qsv', '-preset', 'faster', '-global_quality', '22']],
    ['h264_amf', ['-c:v', 'h264_amf', '-quality', 'speed', '-rc', 'cqp', '-qp_i', '21', '-qp_p', '23']],
  ];
  for (const [name, args] of tries) {
    try {
      await run(FFMPEG, ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=s=320x240:d=0.3', '-pix_fmt', 'yuv420p', ...args, '-f', 'null', '-']);
      encoder = { name, args }; return encoder;
    } catch {}
  }
  encoder = { name: 'libx264', args: ['-c:v', 'libx264', '-preset', 'veryfast', '-crf', '21'] };
  return encoder;
}

const activeConverts = new Set();
function convertStream(it, start, audio, req, res) {
  const copyVideo = it.vcodec === 'h264';
  const args = ['-v', 'error', '-nostdin'];
  if (start > 0) args.push('-ss', start.toFixed(2));
  args.push('-i', it.file, '-map', '0:v:0', '-map', `0:a:${audio}?`, '-sn', '-dn');
  if (copyVideo) args.push('-c:v', 'copy');
  else {
    args.push(...encoder.args, '-pix_fmt', 'yuv420p', '-g', '60', '-bf', '0');
    if (it.height > 1088) args.push('-vf', 'scale=-2:1080');
  }
  args.push('-c:a', 'aac', '-ac', '2', '-b:a', '192k', '-af', 'aresample=async=1',
    '-movflags', 'frag_keyframe+empty_moov+default_base_moof', '-frag_duration', '2000000',
    '-f', 'mp4', 'pipe:1');
  const p = spawn(FFMPEG, args, { windowsHide: true });
  activeConverts.add(p);
  res.writeHead(200, { 'Content-Type': 'video/mp4', 'Cache-Control': 'no-store', 'Accept-Ranges': 'none' });
  p.stdout.pipe(res);
  let err = '';
  p.stderr.on('data', (d) => { if (err.length < 2000) err += d; });
  const kill = () => { if (p.exitCode === null) p.kill('SIGKILL'); };
  req.on('close', kill);
  res.on('close', kill);
  p.on('close', (code) => {
    activeConverts.delete(p);
    if (code && code !== 255 && err && !res.writableEnded) console.error('[convert]', it.title, err.trim().split('\n').slice(-3).join(' | '));
    res.end();
  });
}

// ---------- direct file streaming with range support ----------
const MIME = { '.mp4': 'video/mp4', '.m4v': 'video/mp4', '.webm': 'video/webm', '.mov': 'video/mp4' };
function streamFile(it, req, res) {
  const size = it.size;
  const type = MIME[it.ext] || 'application/octet-stream';
  const range = req.headers.range;
  if (range) {
    const m = range.match(/bytes=(\d*)-(\d*)/);
    let start = m && m[1] ? parseInt(m[1], 10) : 0;
    let end = m && m[2] ? parseInt(m[2], 10) : size - 1;
    if (m && !m[1] && m[2]) { start = size - parseInt(m[2], 10); end = size - 1; }
    if (start >= size || end >= size || start > end) { res.writeHead(416, { 'Content-Range': `bytes */${size}` }); return res.end(); }
    res.writeHead(206, { 'Content-Type': type, 'Content-Range': `bytes ${start}-${end}/${size}`, 'Accept-Ranges': 'bytes', 'Content-Length': end - start + 1 });
    fs.createReadStream(it.file, { start, end }).pipe(res);
  } else {
    res.writeHead(200, { 'Content-Type': type, 'Content-Length': size, 'Accept-Ranges': 'bytes' });
    fs.createReadStream(it.file).pipe(res);
  }
}

// ---------- static ----------
const STATIC_MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.json': 'application/json' };
async function serveStatic(urlPath, res) {
  let p = decodeURIComponent(urlPath.split('?')[0]);
  if (p === '/' || !path.extname(p)) p = '/index.html';
  const full = path.join(PUBLIC_DIR, path.normalize(p).replace(/^([/\\])+/, ''));
  if (!full.startsWith(PUBLIC_DIR)) { res.writeHead(403); return res.end(); }
  try {
    const data = await fsp.readFile(full);
    res.writeHead(200, { 'Content-Type': STATIC_MIME[path.extname(full)] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
    res.end(data);
  } catch { res.writeHead(404); res.end('Not found'); }
}

function json(res, code, obj) {
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(obj));
}
function readBody(req) {
  return new Promise((resolve) => {
    let b = ''; req.on('data', (d) => { b += d; if (b.length > 1e5) req.destroy(); });
    req.on('end', () => { try { resolve(JSON.parse(b || '{}')); } catch { resolve({}); } });
  });
}

const saveSettings = () => fs.writeFileSync(SETTINGS_FILE, JSON.stringify(settings, null, 1));
const Media = require('./lib/media')({ CACHE_DIR, DATA_DIR, readJsonSync, saveJson, run, limiter, FFMPEG, getEncoder: async () => encoder || detectEncoder() });
const Stats = require('./lib/stats')({ info: Info, dayKey: People.dayKey });
const Lan = require('./lib/lan')({ port: Number(process.env.LAN_PORT || CONFIG.lanPort || PORT + 1), host: process.env.LAN_HOST, settings, saveSettings, handler: (req, res) => handle(req, res), readBody, json });

function onFinished(store, item, manual) {
  if (!People.addFinished(store, item, manual)) return;
}
// Only pages served from this PC's own address may talk to the main port.
function trusted(req) {
  const host = String(req.headers.host || '').toLowerCase();
  if (HOST === '127.0.0.1' && ![`127.0.0.1:${PORT}`, `localhost:${PORT}`].includes(host)) return false;
  return !req.headers.origin || req.headers.origin === 'http://' + host;
}

// ---------- router ----------
async function handle(req, res) {
  const url = new URL(req.url, 'http://x');
  const parts = url.pathname.split('/').filter(Boolean);
  try {
    if (!req.isLan && !trusted(req)) return json(res, 403, { error: 'not allowed' });
    if (parts[0] !== 'api') return serveStatic(url.pathname, res);
    const store = People.fromRequest(req);
    const route = parts[1];
    if (route === 'ping') return json(res, 200, { ok: true, app: 'local-media-streaming' });
    if (route === 'library') { await ensureScan(url.searchParams.has('rescan')); const v = libraryView(store); if (req.isLan) v.folders = v.folders.map((f) => ({ name: f.name, type: f.type, connected: f.connected })); return json(res, 200, v); }
    if (route === 'folders') {
      if (req.method === 'POST') {
        const b = await readBody(req);
        try { if (b.remove) await Folders.remove(String(b.remove)); else await Folders.add(b.path, b.type); }
        catch (e) { return json(res, 400, { error: e.message }); }
      }
      return json(res, 200, Folders.list());
    }
    if (route === 'pick-folder' && req.method === 'POST') {
      try { return json(res, 200, { path: await Folders.pick() }); }
      catch (e) { return json(res, 500, { error: 'Could not open the folder window. Type the path instead.' }); }
    }
    if (route === 'events') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', Connection: 'keep-alive' });
      res.write('retry: 3000\n\n');
      clients.add(res);
      req.on('close', () => clients.delete(res));
      return;
    }
    if (route === 'settings' && req.method === 'GET') {
      if (req.isLan) return json(res, 200, { remote: true, hasKey: !!settings.osApiKey });
      return json(res, 200, {
        hasKey: !!settings.osApiKey, keyHint: settings.osApiKey ? settings.osApiKey.slice(-4) : '',
        osUser: settings.osUser, hasPass: !!settings.osPass, autoSubs: settings.autoSubs,
        onlineInfo: settings.onlineInfo !== false, lan: Lan.status(),
      });
    }
    if (route === 'settings' && req.method === 'POST') {
      const b = await readBody(req);
      const old = Object.assign({}, settings);
      if (typeof b.osApiKey === 'string' && b.osApiKey.trim()) settings.osApiKey = b.osApiKey.trim();
      if (b.clearKey) settings.osApiKey = '';
      if (typeof b.osUser === 'string') settings.osUser = b.osUser.trim();
      if (typeof b.osPass === 'string' && b.osPass) settings.osPass = b.osPass;
      if (b.clearLogin) { settings.osUser = ''; settings.osPass = ''; }
      if (typeof b.autoSubs === 'boolean') settings.autoSubs = b.autoSubs;
      Subs.reset();
      if (settings.osApiKey) {
        try { await Subs.verify(); }
        catch (e) {
          Object.assign(settings, old);
          const msg = e.status === 401 || e.status === 403
            ? (/consume|api.?key/i.test(e.message) ? 'OpenSubtitles did not accept that API key. Copy it again from the API consumers page.' : 'OpenSubtitles did not accept that username or password.')
            : 'Could not reach OpenSubtitles: ' + e.message;
          return json(res, 400, { error: msg });
        }
      }
      fs.writeFileSync(SETTINGS_FILE, JSON.stringify(settings, null, 1));
      Subs.queueAuto(true);
      return json(res, 200, { ok: true });
    }
    if (route === 'options' && req.method === 'POST') {
      const b = await readBody(req);
      for (const k of ['onlineInfo']) if (typeof b[k] === 'boolean') settings[k] = b[k];
      saveSettings(); syncInfo();
      return json(res, 200, { ok: true });
    }
    if (route === 'lan' && req.method === 'POST') {
      const b = await readBody(req);
      try { await Lan.change({ on: b.on, pin: b.pin ? String(b.pin) : '' }); } catch (e) { return json(res, 400, { error: e.message }); }
      return json(res, 200, Lan.status());
    }
    if (route === 'profiles') {
      if (req.method === 'POST') {
        const b = await readBody(req);
        const r = b.remove ? People.remove(b.remove) : b.id ? People.rename(b.id, b.name) : People.add(b.name);
        if (!r) return json(res, 400, { error: 'That did not work. Use a name of up to 24 letters, and no more than 6 profiles.' });
      }
      return json(res, 200, People.list());
    }
    if (route === 'art') {
      const f = Info.artFile(parts[2] || '');
      const buf = f && await fsp.readFile(f).catch(() => null);
      if (!buf) return json(res, 404, { error: 'not found' });
      const type = buf[0] === 0x89 ? 'image/png' : buf.subarray(8, 12).toString() === 'WEBP' ? 'image/webp' : buf[0] === 0x47 ? 'image/gif' : 'image/jpeg';
      res.writeHead(200, { 'Content-Type': type, 'Content-Length': buf.length, 'Cache-Control': 'private, max-age=604800', 'X-Content-Type-Options': 'nosniff' });
      return res.end(buf);
    }
    if (route === 'info-search') return json(res, 200, await Info.search(url.searchParams.get('q') || ''));
    if (route === 'subtitles-status') return json(res, 200, Subs.status());

    if (!library.items.size) await ensureScan();
    const it = parts[2] ? library.items.get(parts[2]) : null;
    const series = parts[2] ? library.series.find((s) => s.id === parts[2]) : null;

    if (route === 'stats') {
      const roots = [];
      for (const m of Folders.mounted()) {
        const name = 'Drive ' + m.letter + ':';
        if (!roots.some((r) => r.name === name)) roots.push({ name, root: m.root });
      }
      return json(res, 200, await Stats.overview(library, store, roots));
    }
    if (route === 'review') return json(res, 200, Stats.review(library, store, Number(parts[2]) || new Date().getFullYear()));
    if (route === 'collections') {
      if (req.method === 'POST') {
        const b = await readBody(req);
        const c = ownCollections.find((x) => x.id === b.id);
        const name = String(b.name || '').trim().slice(0, 60);
        if (b.remove && c) ownCollections = ownCollections.filter((x) => x !== c);
        else if (c) { if (name) c.name = name; if (Array.isArray(b.items)) c.items = [...new Set(b.items.filter((x) => typeof x === 'string'))]; }
        else if (name) ownCollections.push({ id: 'own-' + crypto.randomBytes(4).toString('hex'), name, items: (b.items || []).filter((x) => typeof x === 'string') });
        else return json(res, 400, { error: 'Give the collection a name.' });
        saveJson(COLLECTIONS_FILE, ownCollections);
      }
      return json(res, 200, collections());
    }
    if (route === 'user' && req.method === 'POST' && (it || series)) {
      const id = parts[2], b = await readBody(req), u = store.user;
      if (typeof b.listed === 'boolean') { if (b.listed) u.watchlist[id] = Date.now(); else delete u.watchlist[id]; }
      if (b.rating !== undefined) { const n = Math.round(Number(b.rating) || 0); if (n >= 1 && n <= 10) u.ratings[id] = { n, at: Date.now() }; else delete u.ratings[id]; }
      if (typeof b.note === 'string') { const t = b.note.slice(0, 4000); if (t.trim()) u.notes[id] = t; else delete u.notes[id]; }
      store.save('user');
      return json(res, 200, { ok: true });
    }
    if (route === 'info' && (it || series)) {
      if (req.method === 'POST') {
        const b = await readBody(req);
        if (b.clear) Info.clear(parts[2]);
        else if (/^tt\d+$/.test(b.tt || '')) await Info.setMatch(parts[2], b.tt, b.type === 'series' ? 'series' : 'movie');
      }
      const full = Info.full(parts[2]) || {};
      if (series && Info.db[series.id]) full.episodes = Info.db[series.id].episodes || {};
      return json(res, 200, full);
    }

    if (route === 'progress' && req.method === 'POST') {
      const body = await readBody(req);
      const item = library.items.get(body.id);
      if (!item) return json(res, 404, { error: 'unknown id' });
      const pos = Math.max(0, Number(body.position) || 0);
      const dur = item.duration || Number(body.duration) || 0;
      const finished = body.finished === true || (dur > 0 && pos >= dur * FINISHED_RATIO);
      const was = store.progress[item.id];
      if (body.played) People.addTime(store, item, body.played);
      store.progress[item.id] = { position: finished ? 0 : pos, finished, updated: Date.now(), title: item.title };
      store.save('progress');
      if (finished && !(was && was.finished)) onFinished(store, item, !body.played && body.finished === true);
      return json(res, 200, { ok: true, finished });
    }
    if (route === 'progress' && req.method === 'DELETE' && it) {
      if (store.progress[it.id] && store.progress[it.id].finished) People.removeFinished(store, it.id);
      delete store.progress[it.id]; store.save('progress');
      return json(res, 200, { ok: true });
    }
    if (route === 'cover' && req.method === 'POST' && it) {
      covers[it.id] = ((covers[it.id] || 0) + 1) % 8; saveJson(COVERS_FILE, covers);
      return json(res, 200, { thumb: `/api/thumb/${it.id}?v=${covers[it.id]}` });
    }
    if (!it) return json(res, 404, { error: 'not found' });

    if (route === 'item') return json(res, 200, view(it, store));
    if (route === 'find-subs' && req.method === 'POST') {
      const queued = Subs.prioritize(it.id, !url.searchParams.has('auto'));
      return json(res, 200, { queued, needs: Subs.needs(it), state: Subs.state[it.id] || null });
    }

    if (route === 'thumb') {
      const size = url.searchParams.get('size') === 'wide' ? 'wide' : 'card';
      const variant = Number(url.searchParams.get('v') || covers[it.id] || 0) % 8;
      const file = await thumb(it, size, variant);
      res.writeHead(200, { 'Content-Type': 'image/jpeg', 'Cache-Control': 'public, max-age=31536000, immutable' });
      return fs.createReadStream(file).pipe(res);
    }
    if (route === 'frame' || route === 'clip') {
      const gone = () => req.destroyed || res.destroyed;
      const file = route === 'frame' ? await Media.frame(it, Number(url.searchParams.get('t')) || 0, gone) : await Media.clip(it, gone);
      if (!file || gone()) return res.end();
      if (route === 'clip') return streamFile({ file, size: (await fsp.stat(file)).size, ext: '.mp4' }, req, res);
      res.writeHead(200, { 'Content-Type': 'image/jpeg', 'Cache-Control': 'private, max-age=31536000' });
      return fs.createReadStream(file).pipe(res);
    }
    if (route === 'intro') {
      if (it.kind !== 'episode') return json(res, 200, null);
      const s = library.series.find((x) => x.id === it.seriesId);
      const eps = (s.seasons.find((x) => x.episodes.includes(it.id)) || { episodes: [] }).episodes;
      const i = eps.indexOf(it.id);
      const near = [eps[i + 1], eps[i - 1], eps[i + 2]].filter(Boolean).map((id) => library.items.get(id));
      return json(res, 200, await Media.intro(it, near));
    }
    if (route === 'stream') return streamFile(it, req, res);
    if (route === 'convert') {
      if (!encoder) await detectEncoder();
      return convertStream(it, Math.max(0, Number(url.searchParams.get('t')) || 0), Math.max(0, Math.min(it.audios.length - 1, parseInt(url.searchParams.get('a'), 10) || 0)), req, res);
    }
    if (route === 'subs') {
      const cues = await subtitles(it, parts[3], url.searchParams.has('from') ? Math.max(0, Number(url.searchParams.get('from')) || 0) : null);
      return cues ? json(res, 200, cues) : json(res, 404, { error: 'no subtitle' });
    }
    return json(res, 404, { error: 'not found' });
  } catch (e) {
    console.error(e);
    if (!res.headersSent) json(res, 500, { error: String(e.message || e) });
    else res.end();
  }
}
const server = http.createServer(handle);

server.listen(PORT, HOST, async () => {
  console.log(`Local Media Streaming running at http://${HOST === '0.0.0.0' ? 'localhost' : HOST}:${PORT}`);
  await detectEncoder();
  console.log(`Converter: ${encoder.name}`);
  await Folders.start().catch((e) => console.error('[folders]', e));
  ensureScan().then(() => console.log(`Library: ${library.movies.length} movies, ${library.series.length} series`)).catch((e) => console.error(e));
  setInterval(() => scheduleRescan(0), 5 * 60 * 1000); // safety net
  await Lan.apply();
});
server.on('error', (e) => {
  if (e.code === 'EADDRINUSE') { console.log('Already running on port ' + PORT); process.exit(0); }
  throw e;
});
process.on('exit', () => { for (const p of activeConverts) try { p.kill('SIGKILL'); } catch {} });
