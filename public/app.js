'use strict';
/* Local Media Streaming front end. Plain JS, no build step. */

const $ = (s, r = document) => r.querySelector(s);
const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const ICON = {
  play: '<svg viewBox="0 0 24 24"><path class="fill" d="M7 4.5v15l12.5-7.5z"/></svg>',
  info: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="9"/><path d="M12 11v6M12 7.5v.5"/></svg>',
  check: '<svg viewBox="0 0 24 24"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>',
  left: '<svg viewBox="0 0 24 24"><path d="M15 5l-7 7 7 7"/></svg>',
  right: '<svg viewBox="0 0 24 24"><path d="M9 5l7 7-7 7"/></svg>',
  x: '<svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6L6 18"/></svg>',
  pause: '<svg viewBox="0 0 24 24"><path class="fill" d="M7 4h3.5v16H7zM13.5 4H17v16h-3.5z"/></svg>',
  image: '<svg viewBox="0 0 24 24"><rect x="3" y="5" width="18" height="14" rx="2"/><circle cx="9" cy="10" r="1.5"/><path d="M21 16l-5-5-8 8"/></svg>',
  plus: '<svg viewBox="0 0 24 24"><path d="M12 5v14M5 12h14"/></svg>',
  star: '<svg viewBox="0 0 24 24"><path class="fill" d="M12 3l2.7 5.8 6.3.8-4.6 4.4 1.2 6.3L12 17.2 6.4 20.3l1.2-6.3L3 9.6l6.3-.8z"/></svg>',
  dice: '<svg viewBox="0 0 24 24"><rect x="4" y="4" width="16" height="16" rx="4"/><path d="M8.5 8.5v.01M15.5 15.5v.01M12 12v.01M15.5 8.5v.01M8.5 15.5v.01" stroke-width="2.6"/></svg>',
  edit: '<svg viewBox="0 0 24 24"><path d="M4 20h4L19 9l-4-4L4 16z"/></svg>',
  undo: '<svg viewBox="0 0 24 24"><path d="M9 14L4 9l5-5"/><path d="M4 9h10a6 6 0 0 1 0 12h-3"/></svg>',
};

function fmt(t) {
  t = Math.max(0, Math.floor(t || 0));
  const h = Math.floor(t / 3600), m = Math.floor((t % 3600) / 60), s = t % 60;
  return h ? `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}` : `${m}:${String(s).padStart(2, '0')}`;
}
function human(t) {
  t = Math.round((t || 0) / 60);
  const h = Math.floor(t / 60), m = t % 60;
  return h ? `${h}h ${m}m` : `${m}m`;
}
function res(it) {
  const h = it.height || 0;
  if (h >= 2000) return '4K';
  if (h >= 790 || it.width >= 1800) return '1080p';
  if (h >= 520 || it.width >= 1200) return '720p';
  return h ? 'SD' : '';
}
const pct = (it) => (it.progress && !it.progress.finished && it.duration ? Math.min(100, (it.progress.position / it.duration) * 100) : 0);
const epLabel = (it) => (it.kind === 'episode' ? `S${it.season} E${it.episode}` : 'Bonus');

// ---------------- state ----------------
const S = { lib: null, items: new Map(), series: new Map() };

async function loadLibrary(rescan) {
  // Let any in-flight progress save land first, so the server never hands back an older position.
  if (S.pendingSave) await S.pendingSave;
  const prev = new Map([...S.items].map(([id, x]) => [id, x.progress]));
  const r = await fetch('/api/library' + (rescan ? '?rescan=1' : ''));
  S.lib = await r.json();
  S.items.clear(); S.series.clear();
  for (const m of S.lib.movies) S.items.set(m.id, m);
  for (const s of S.lib.series) {
    S.series.set(s.id, s);
    s.flat = [];
    for (const se of s.seasons) for (const e of se.episodes) { S.items.set(e.id, e); s.flat.push(e); }
    for (const e of s.extras) S.items.set(e.id, e);
  }
  // Keep a local position that is newer than what the server sent.
  for (const [id, p] of prev) {
    const x = S.items.get(id);
    if (x && p && (!x.progress || (p.updated || 0) > (x.progress.updated || 0))) x.progress = p;
  }
}

const isDoc = (x) => x.section === 'docs';
const films = () => S.lib.movies.filter((m) => !isDoc(m));
const shows = () => S.lib.series.filter((x) => !isDoc(x));
const docFilms = () => S.lib.movies.filter(isDoc);
const docShows = () => S.lib.series.filter(isDoc);

function continueList() {
  const out = [];
  for (const m of S.lib.movies) if (m.progress && !m.progress.finished && m.progress.position > 20) out.push({ it: m, t: m.progress.updated });
  for (const s of S.lib.series) {
    const touched = [...s.flat, ...s.extras].filter((e) => e.progress).sort((a, b) => b.progress.updated - a.progress.updated)[0];
    if (!touched) continue;
    if (!touched.progress.finished) { if (touched.progress.position > 20) out.push({ it: touched, t: touched.progress.updated }); continue; }
    const idx = s.flat.indexOf(touched);
    const nxt = idx >= 0 ? s.flat[idx + 1] : null;
    if (nxt) out.push({ it: nxt, t: touched.progress.updated, upNext: true });
  }
  return out.sort((a, b) => b.t - a.t);
}

// ---------------- rendering helpers ----------------
function imgTag(src, alt) {
  return `<img src="${esc(src)}" alt="${esc(alt)}" loading="lazy" onload="this.classList.add('ok')">`;
}
// posters when there is one, otherwise a frame from the film
const poster = (m) => (m.info && m.info.poster) || m.thumb;
const backdrop = (m) => (m.info && m.info.bg) || (m.thumb ? m.thumb.replace('?', '?size=wide&') : m.cover ? m.cover.replace('?', '?size=wide&') : '');
const lengthOf = (m) => human(m.duration);
const post = (url, body) => fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body || {}) });
function movieCard(m) {
  const p = pct(m), real = m.info && m.info.poster;
  return `<div class="card${real ? ' has-poster' : ''}" data-go="#/title/${m.id}" data-clip="${m.id}" tabindex="0" aria-label="${esc(m.title)}">
    <div class="pic">${imgTag(poster(m), '')}
      ${m.progress && m.progress.finished ? '<span class="badge done">Watched</span>' : ''}
      ${m.info && m.info.imdb ? `<span class="score">${ICON.star}${m.info.imdb.toFixed(1)}</span>` : ''}
      <button class="play" data-play="${m.id}" aria-label="Play ${esc(m.title)}">${ICON.play}</button>
      <div class="over"><strong>${esc(m.title)}</strong><span>${[m.year, lengthOf(m)].filter(Boolean).join(' · ')}</span></div>
      ${p ? `<div class="bar"><i style="width:${p}%"></i></div>` : ''}
    </div></div>`;
}
function landCard(it, opts = {}) {
  const p = pct(it);
  const title = it.kind === 'movie' ? it.title : it.seriesTitle;
  const sub = it.kind === 'movie'
    ? (it.progress ? `${human(it.duration - it.progress.position)} left` : human(it.duration))
    : `${epLabel(it)} · ${it.title}`;
  return `<div class="card land" data-play-card="${it.id}" data-clip="${it.id}" tabindex="0">
    <div class="pic">${imgTag(it.kind === 'movie' && it.info && it.info.bg ? it.info.bg : it.thumb, '')}
      ${opts.upNext ? '<span class="badge">Next episode</span>' : ''}
      <button class="play" data-play="${it.id}" aria-label="Play ${esc(title)}">${ICON.play}</button>
      <div class="over"><strong>${esc(title)}</strong><span>${esc(sub)}</span></div>
      ${p ? `<div class="bar"><i style="width:${p}%"></i></div>` : ''}
    </div></div>`;
}
function seriesCard(s) {
  const eps = s.flat.length;
  return `<a class="card land" href="#/series/${s.id}">
    <div class="pic">${s.cover || s.info ? imgTag((s.info && s.info.bg) || s.cover, '') : ''}
      ${s.info && s.info.imdb ? `<span class="score">${ICON.star}${s.info.imdb.toFixed(1)}</span>` : ''}
      <div class="over"><strong>${esc(s.title)}</strong><span>${s.seasons.length} season${s.seasons.length > 1 ? 's' : ''} · ${eps} episodes${s.extras.length ? ` · ${s.extras.length} extras` : ''}</span></div>
    </div></a>`;
}
function rail(title, cards, link) {
  if (!cards.length) return '';
  return `<section class="section">
    <div class="section-head"><h2>${esc(title)}</h2>${link ? `<a href="${link}">See all</a>` : ''}</div>
    <div class="rail-wrap"><button class="rail-arrow l" aria-label="Scroll left">${ICON.left}</button>
    <div class="rail">${cards.join('')}</div>
    <button class="rail-arrow r" aria-label="Scroll right">${ICON.right}</button></div></section>`;
}

// a handful of films for the big banner; the order changes every day
function featured() {
  const pool = S.lib.movies.filter((m) => !(m.progress && m.progress.finished));
  const day = Math.floor(Date.now() / 86400000);
  const mix = (id) => { let h = day; for (const c of id) h = (h * 31 + c.charCodeAt(0)) >>> 0; return h; };
  return [...(pool.length ? pool : S.lib.movies), ...S.lib.series].filter((x) => x.kind === 'series' ? x.info && x.info.bg : true)
    .sort((a, b) => (b.info && b.info.bg ? 1 : 0) - (a.info && a.info.bg ? 1 : 0) || mix(a.id) - mix(b.id)).slice(0, 6);
}
function titleArt(x, tag = 'h1') {
  return x.info && x.info.logo
    ? `<${tag} class="logo-title"><img src="${esc(x.info.logo)}" alt="${esc(x.title)}" onerror="this.parentNode.textContent=this.alt"></${tag}>`
    : `<${tag}>${esc(x.title)}</${tag}>`;
}
const metaRow = (list) => `<div class="meta">${list.filter(Boolean).map((x) => `<span>${x}</span>`).join('')}</div>`;
const scoreHtml = (x) => (x.info && x.info.imdb ? `<b class="imdb">${ICON.star}${x.info.imdb.toFixed(1)}</b>` : '');
function heroSlide(f, i) {
  const isS = f.kind === 'series';
  const target = isS ? seriesResumeTarget(f) : f;
  const resume = target && target.progress && !target.progress.finished && target.progress.position > 20;
  const link = isS ? `#/series/${f.id}` : `#/title/${f.id}`;
  return `<div class="slide${i ? '' : ' on'}" data-color="${esc((f.info && f.info.color) || '')}" ${i ? 'inert' : ''}>
    <img class="bg" src="${esc(backdrop(f))}" alt="" ${i ? 'loading="lazy"' : ''}>
    <div class="hero-body">
      <span class="eyebrow">${isS ? 'Series' : i ? 'From your library' : "Tonight's pick"}</span>
      ${titleArt(f)}
      ${metaRow([scoreHtml(f), f.year, isS ? f.flat.length + ' episodes' : human(f.duration), f.info ? esc(f.info.genres.slice(0, 3).join(', ')) : '', isS ? '' : res(f)])}
      ${f.info && f.info.desc ? `<p class="hero-desc">${esc(f.info.desc)}</p>` : ''}
      <div class="row-btns">
        ${target ? `<button class="btn hot" data-play="${target.id}">${ICON.play}${resume ? 'Resume ' + fmt(target.progress.position) : isS ? 'Play ' + epLabel(target) : 'Play'}</button>` : ''}
        <a class="btn ghost" href="${link}">${ICON.info}Details</a>
      </div>
    </div></div>`;
}
let heroTimer = null;
function startHero() {
  clearInterval(heroTimer);
  const h = $('#hero');
  if (!h) return;
  const slides = [...h.querySelectorAll('.slide')], dots = [...h.querySelectorAll('.dot')];
  let n = 0;
  const show = (k) => {
    n = (k + slides.length) % slides.length;
    slides.forEach((s, i) => { s.classList.toggle('on', i === n); s.toggleAttribute('inert', i !== n); });
    dots.forEach((d, i) => { d.classList.toggle('on', i === n); d.setAttribute('aria-current', i === n); });
    glow(slides[n].dataset.color);
  };
  const arm = () => { clearInterval(heroTimer); if (slides.length > 1 && !matchMedia('(prefers-reduced-motion: reduce)').matches) heroTimer = setInterval(() => { if (!document.hidden && $('#player').hidden && !h.matches(':hover') && !h.contains(document.activeElement)) show(n + 1); }, 9000); };
  dots.forEach((d, i) => { d.onclick = () => { show(i); arm(); }; });
  show(0); arm();
}
// tint the page with the colour of the film on screen
function glow(color) {
  document.documentElement.style.setProperty('--glow', /^#[0-9a-f]{6}$/i.test(color || '') ? color : 'transparent');
}

function viewHome() {
  if (!S.lib.movies.length && !S.lib.series.length) {
    const has = (S.lib.folders || []).length;
    return `<div class="empty"><strong>${has ? 'No videos found yet' : 'Welcome to Local Media Streaming'}</strong>${has ? 'Put films in one of your folders. They show up here by themselves.' : 'Add the folder where you keep your films. Nothing is uploaded or changed.'}
      ${remote() ? '' : `<div class="row-btns"><button class="btn hot" data-folders>${has ? 'Manage folders' : 'Add a folder'}</button></div>`}</div>`;
  }
  const f = featured();
  let html = f.length ? `<section class="hero big" id="hero" aria-label="Featured">${f.map(heroSlide).join('')}
    ${f.length > 1 ? `<div class="dots">${f.map((x, i) => `<button class="dot" aria-label="Show ${esc(x.title)}"></button>`).join('')}</div>` : ''}</section>` : '';
  html += rail('Continue watching', continueList().map((c) => landCard(c.it, { upNext: c.upNext })));
  html += rail('My list', listed().map(anyCard), '#/list');
  html += rail('Movies', films().map(movieCard), '#/movies');
  html += rail('Series', shows().map(seriesCard), '#/series');
  html += rail('Documentaries', [...docShows().map(seriesCard), ...docFilms().map((m) => landCard(m))], '#/docs');
  html += rail('Collections', S.lib.collections.filter((c) => c.items.length).map(collectionCard), '#/collections');
  const recent = [...S.lib.movies].sort((a, b) => b.added - a.added).slice(0, 12);
  if (S.lib.movies.length > 6) html += rail('Recently added', recent.map(movieCard));
  const cats = [...new Set(films().map((m) => m.category).filter(Boolean))].sort();
  for (const c of cats) html += rail(c, films().filter((m) => m.category === c).map(movieCard), '#/movies?cat=' + encodeURIComponent(c));
  return html;
}
const listed = () => [...S.lib.movies, ...S.lib.series].filter((x) => x.listed).sort((a, b) => b.listed - a.listed);
const anyCard = (x) => (x.kind === 'series' ? seriesCard(x) : movieCard(x));

// ---------------- movies page with filters ----------------
const F = Object.assign({ genre: '', decade: '', lang: '', country: '', len: '', seen: '' }, JSON.parse(sessionStorage.getItem('hc.filter') || '{}'));
const langsOf = (m) => (m.info && m.info.langs.length ? m.info.langs : m.audioLangs || []);
const LEN = { short: ['Under 1h 30m', (m) => m.duration < 5400], mid: ['1h 30m to 2h', (m) => m.duration >= 5400 && m.duration < 7200], long: ['2h to 2h 30m', (m) => m.duration >= 7200 && m.duration < 9000], epic: ['Over 2h 30m', (m) => m.duration >= 9000] };
const SEEN = { no: ['Not watched', (m) => !m.progress || (!m.progress.finished && m.progress.position <= 20)], started: ['Started', (m) => m.progress && !m.progress.finished && m.progress.position > 20], yes: ['Watched', (m) => m.progress && m.progress.finished] };
const SORTS = {
  title: ['A to Z', (a, b) => a.title.localeCompare(b.title)], year: ['Newest year', (a, b) => (b.year || 0) - (a.year || 0)],
  imdb: ['Highest IMDb rating', (a, b) => ((b.info && b.info.imdb) || 0) - ((a.info && a.info.imdb) || 0)], mine: ['My rating', (a, b) => b.myRating - a.myRating],
  length: ['Shortest', (a, b) => a.duration - b.duration], added: ['Recently added', (a, b) => b.added - a.added],
};
function viewMovies(cat) {
  const sort = SORTS[localStorage.getItem('hc.sort')] ? localStorage.getItem('hc.sort') : 'title';
  const cats = [...new Set(films().map((m) => m.category).filter(Boolean))].sort();
  const pool = cat ? films().filter((m) => m.category === cat) : films();
  const chips = cats.length ? `<div class="chips"><a class="chip-f${cat ? '' : ' on'}" href="#/movies">All</a>${cats.map((c) => `<a class="chip-f${c === cat ? ' on' : ''}" href="#/movies?cat=${encodeURIComponent(c)}">${esc(c)}</a>`).join('')}</div>` : '';
  const uniq = (fn) => [...new Set(films().flatMap(fn).filter(Boolean))].sort();
  const pick = (key, label, opts) => (opts.length ? `<select class="select${F[key] ? ' set' : ''}" data-filter="${key}" aria-label="${label}"><option value="">${label}</option>${opts.map(([v, t]) => `<option value="${esc(v)}"${String(F[key]) === String(v) ? ' selected' : ''}>${esc(t)}</option>`).join('')}</select>` : '');
  const same = (l) => l.map((x) => [x, x]);
  const bar = `<div class="filters">
    ${pick('genre', 'Genre', same(uniq((m) => (m.info ? m.info.genres : []))))}
    ${pick('decade', 'Decade', uniq((m) => (m.year ? [Math.floor(m.year / 10) * 10] : [])).reverse().map((d) => [d, d + 's']))}
    ${pick('lang', 'Language', same(uniq(langsOf)))}
    ${pick('country', 'Country', same(uniq((m) => (m.info ? m.info.countries.slice(0, 2) : []))))}
    ${pick('len', 'Length', Object.entries(LEN).map(([k, v]) => [k, v[0]]))}
    ${pick('seen', 'Watched?', Object.entries(SEEN).map(([k, v]) => [k, v[0]]))}
    ${Object.values(F).some(Boolean) ? '<button class="mini" data-act="clear-filters">Clear filters</button>' : ''}</div>`;
  const list = pool.filter((m) => (!F.genre || (m.info && m.info.genres.includes(F.genre))) && (!F.decade || (m.year && Math.floor(m.year / 10) * 10 === +F.decade))
    && (!F.lang || langsOf(m).includes(F.lang)) && (!F.country || (m.info && m.info.countries.includes(F.country))) && (!F.len || LEN[F.len][1](m)) && (!F.seen || SEEN[F.seen][1](m))).sort(SORTS[sort][1]);
  return `<div class="page-head"><h1>${cat ? esc(cat) : 'Movies'}</h1><span class="count">${list.length}</span><div class="spacer"></div>
    <button class="btn line" data-act="pick">${ICON.dice}What to watch?</button>
    <select class="select" id="sortSel" aria-label="Sort movies">${Object.entries(SORTS).map(([k, v]) => `<option value="${k}"${k === sort ? ' selected' : ''}>${v[0]}</option>`).join('')}</select></div>${chips}${bar}
    ${list.length ? `<div class="grid">${list.map(movieCard).join('')}</div>` : '<div class="empty"><strong>No film fits those filters</strong>Clear one of them to see more.</div>'}`;
}

function viewList() {
  const l = listed();
  return `<div class="page-head"><h1>My list</h1><span class="count">${l.length}</span></div>` + (l.length
    ? `<div class="grid">${l.filter((x) => x.kind === 'movie').map(movieCard).join('')}</div><div class="grid wide" style="margin-top:22px">${l.filter((x) => x.kind === 'series').map(seriesCard).join('')}</div>`
    : '<div class="empty"><strong>Your list is empty</strong>Open a film and choose “Add to my list”.</div>');
}

// ---------------- collections ----------------
function collectionCard(c) {
  const ms = c.items.map((id) => S.items.get(id)).filter(Boolean);
  return `<a class="card land coll" href="#/collection/${c.id}"><div class="pic"><div class="fan">${ms.slice(0, 4).map((m) => `<img src="${esc(poster(m))}" alt="" loading="lazy">`).join('')}</div>
    <div class="over"><strong>${esc(c.name)}</strong><span>${ms.length} film${ms.length === 1 ? '' : 's'}</span></div></div></a>`;
}
function viewCollections() {
  const cs = S.lib.collections;
  return `<div class="page-head"><h1>Collections</h1><span class="count">${cs.length}</span><div class="spacer"></div>${remote() ? '' : `<button class="btn line" data-act="new-coll">${ICON.plus}New collection</button>`}</div>
    ${cs.length ? `<div class="grid wide">${cs.map(collectionCard).join('')}</div>` : '<div class="empty"><strong>No collections yet</strong>Film series in your library are grouped here by themselves. You can also make your own.</div>'}`;
}
function viewCollection(id) {
  const c = S.lib.collections.find((x) => x.id === id);
  if (!c) return '<div class="empty"><strong>Collection not found</strong></div>';
  const ms = c.items.map((x) => S.items.get(x)).filter(Boolean);
  const next = ms.find((m) => !(m.progress && m.progress.finished));
  glow(ms[0] && ms[0].info && ms[0].info.color);
  return `<div class="page-head"><h1>${esc(c.name)}</h1><span class="count">${ms.filter((m) => m.progress && m.progress.finished).length} of ${ms.length} watched</span><div class="spacer"></div>
    ${next ? `<button class="btn hot" data-play="${next.id}">${ICON.play}Play ${esc(next.title)}</button>` : ''}
    ${c.auto || remote() ? '' : `<button class="btn line" data-act="edit-coll" data-id="${c.id}">${ICON.edit}Edit</button>`}</div>
    <p class="note-line">${c.auto ? 'In order of release.' : 'In the order you added them.'}</p>
    <div class="grid numbered">${ms.map(movieCard).join('')}</div>`;
}

function viewSeriesList() {
  return `<div class="page-head"><h1>Series</h1><span class="count">${shows().length}</span></div>
    <div class="grid wide">${shows().map(seriesCard).join('')}</div>`;
}
function viewDocs() {
  const sh = docShows(), fl = docFilms();
  if (!sh.length && !fl.length) {
    const d = (S.lib.folders || []).find((f) => f.type === 'docs' && !f.connected);
    return `<div class="page-head"><h1>Documentaries</h1></div><div class="empty"><strong>No documentaries right now</strong>${d ? `Plug in the disk with “${esc(d.name)}” and they will appear here.` : 'Add a documentary folder in Settings.'}</div>`;
  }
  let html = `<div class="page-head"><h1>Documentaries</h1><span class="count">${sh.length + fl.length}</span></div>`;
  if (sh.length) html += `<div class="section"><div class="section-head"><h2>Series</h2></div></div><div class="grid wide">${sh.map(seriesCard).join('')}</div>`;
  if (fl.length) html += `<div class="section"><div class="section-head"><h2>Films</h2></div></div><div class="grid">${fl.map(movieCard).join('')}</div>`;
  return html;
}

function seriesResumeTarget(s) {
  const c = continueList().find((x) => x.it.seriesId === s.id && x.it.kind === 'episode');
  return c ? c.it : s.flat[0];
}
function viewSeries(id, tab) {
  const s = S.series.get(id);
  if (!s) return '<div class="empty"><strong>Series not found</strong></div>';
  const target = seriesResumeTarget(s);
  const seasonNo = tab || localStorage.getItem('hc.season.' + id) || (target ? String(target.season) : String(s.seasons[0].number));
  const isExtras = seasonNo === 'extras';
  const eps = isExtras ? s.extras : ((s.seasons.find((x) => String(x.number) === seasonNo) || s.seasons[0]).episodes);
  const resume = target && target.progress && !target.progress.finished && target.progress.position > 20;
  glow(s.info && s.info.color);
  loadInfo(id, true);
  const seen = s.flat.filter((e) => e.progress && e.progress.finished).length;
  return `<section class="hero title-hero">
      <div class="slide on"><img class="bg" src="${esc(backdrop(s))}" alt="">
      <div class="hero-body"><span class="eyebrow">${isDoc(s) ? 'Documentary series' : 'Series'}</span>${titleArt(s)}
        ${metaRow([scoreHtml(s), s.info ? s.info.year : s.year, `${s.seasons.length} season${s.seasons.length > 1 ? 's' : ''}`, `${seen} of ${s.flat.length} episodes watched`, s.info ? esc(s.info.genres.slice(0, 3).join(', ')) : ''])}
        ${s.info && s.info.desc ? `<p class="hero-desc">${esc(s.info.desc)}</p>` : ''}
        <div class="row-btns">${target ? `<button class="btn hot" data-play="${target.id}">${ICON.play}${resume ? 'Resume' : 'Play'} ${epLabel(target)}</button>` : ''}${listBtn(s)}</div>
      </div></div></section>
    <div class="tabs" role="tablist">
      ${s.seasons.map((x) => `<button class="tab${!isExtras && String(x.number) === String(seasonNo) ? ' on' : ''}" data-tab="${x.number}" role="tab">Season ${x.number}</button>`).join('')}
      ${s.extras.length ? `<button class="tab${isExtras ? ' on' : ''}" data-tab="extras" role="tab">Extras (${s.extras.length})</button>` : ''}
    </div>
    <div class="eps">${eps.map((e, i) => epRow(e, i)).join('')}</div>
    <div id="infoBox">${infoBox(s)}</div>${mineBox(s)}`;
}
function epText(e) {
  const f = INFO.get(e.seriesId), x = f && f.episodes && f.episodes[`${e.season}x${e.episode}`];
  return x && x.text && e.kind === 'episode' ? `<p class="ep-text">${esc(x.text)}</p>` : '';
}
function epRow(e, i) {
  const p = pct(e);
  const done = e.progress && e.progress.finished;
  const sub = [human(e.duration), e.progress && !done ? `${human(e.duration - e.progress.position)} left` : ''].filter(Boolean).join(' · ');
  return `<div class="ep" data-play-card="${e.id}" tabindex="0">
    <div class="num">${e.episode || i + 1}</div>
    <div class="pic">${imgTag(e.thumb, '')}<div class="mini-play">${ICON.play}</div>${p ? `<div class="bar"><i style="width:${p}%"></i></div>` : ''}</div>
    <div><h3>${esc(e.title)}</h3><p>${esc(sub)}</p>${epText(e)}</div>
    <div class="tick" title="${done ? 'Watched' : ''}">${done ? ICON.check : ''}</div></div>`;
}

const infoWords = (x) => (x.info ? [x.info.title, ...x.info.directors, ...x.info.cast, ...x.info.genres].join(' ') : '');
function viewSearch(q) {
  const n = q.trim().toLowerCase();
  if (!n) return viewHome();
  const all = [...S.items.values()];
  const hits = all.filter((it) => [it.title, it.seriesTitle, it.year, it.kind === 'episode' ? epLabel(it) : '', it.kind === 'movie' ? infoWords(it) : ''].join(' ').toLowerCase().includes(n));
  const series = S.lib.series.filter((s) => (s.title + ' ' + infoWords(s)).toLowerCase().includes(n));
  const movies = hits.filter((x) => x.kind === 'movie');
  const eps = hits.filter((x) => x.kind !== 'movie');
  let html = `<div class="page-head"><h1>Results for “${esc(q)}”</h1><span class="count">${movies.length + eps.length + series.length}</span></div>`;
  if (!movies.length && !eps.length && !series.length) return html + '<div class="empty">Nothing matches that. Try another word.</div>';
  if (movies.length) html += `<div class="grid">${movies.map(movieCard).join('')}</div>`;
  if (series.length) html += rail('Series', series.map(seriesCard));
  if (eps.length) html += `<div class="section"><div class="section-head"><h2>Episodes and extras</h2></div><div class="eps">${eps.slice(0, 60).map(epRow).join('')}</div></div>`;
  return html;
}

// ---------------- router ----------------
let lastNonPlayerHash = '#/';
async function route() {
  const h = location.hash || '#/';
  const [path, qs] = h.slice(1).split('?');
  const parts = path.split('/').filter(Boolean);
  if (parts[0] === 'watch' && parts[1]) {
    if (!S.lib) { await loadLibrary(); renderView(lastNonPlayerHash); }
    return Player.open(parts[1], new URLSearchParams(qs || ''));
  }
  Player.close(true);
  lastNonPlayerHash = h;
  if (!S.lib || S._dirty) { await loadLibrary(); S._dirty = false; }
  renderView(h);
}
function renderView(h) {
  const [path, qs] = h.slice(1).split('?');
  const parts = path.split('/').filter(Boolean);
  const view = $('#view');
  let html;
  const nav = parts[0] || 'home';
  const q = new URLSearchParams(qs || '');
  clearInterval(heroTimer); stopClip();
  if (!['title', 'series', 'collection'].includes(nav)) glow('');
  if (nav === 'movies') html = viewMovies(new URLSearchParams(qs || '').get('cat'));
  else if (nav === 'docs') html = viewDocs();
  else if (nav === 'series' && parts[1]) html = viewSeries(parts[1], new URLSearchParams(qs || '').get('tab'));
  else if (nav === 'series') html = viewSeriesList();
  else if (nav === 'title' && parts[1]) html = viewTitle(parts[1]);
  else if (nav === 'collections') html = viewCollections();
  else if (nav === 'collection' && parts[1]) html = viewCollection(parts[1]);
  else if (nav === 'list') html = viewList();
  else if (nav === 'stats') html = viewStats();
  else if (nav === 'review') html = viewReview(+parts[1] || new Date().getFullYear());
  else if (nav === 'search') html = viewSearch(new URLSearchParams(qs || '').get('q') || '');
  else html = viewHome();
  view.innerHTML = html;
  document.querySelectorAll('[data-nav]').forEach((a) => a.classList.toggle('active', a.dataset.nav === ({ title: 'movies', collection: 'collections', review: 'stats' }[nav] || nav)));
  startHero();
  const on = document.querySelector('.nav .active');
  if (on) { const n = on.parentElement; if (n.scrollWidth > n.clientWidth) n.scrollLeft = on.offsetLeft - n.offsetLeft - 60; }
  // Back and reload return to the old spot; a page opened by a click starts at the top.
  const st = history.state && history.state.seen ? sessionStorage.getItem('hc.scroll.' + h) : null;
  if (!st) history.replaceState({ seen: true }, '');
  window.scrollTo(0, st ? +st : 0);
}
window.addEventListener('hashchange', route);
window.addEventListener('scroll', () => { if (!location.hash.startsWith('#/watch')) sessionStorage.setItem('hc.scroll.' + (location.hash || '#/'), String(window.scrollY)); }, { passive: true });

// ---------------- global clicks ----------------
document.addEventListener('click', (e) => {
  const t = e.target.closest('[data-play],[data-open],[data-go],a[href],[data-play-card],[data-tab],.rail-arrow,[data-close],[data-act]');
  if (!t || (t.matches('a[href]') && !t.dataset.act)) return;
  if (t.matches('.rail-arrow')) {
    const r = t.parentElement.querySelector('.rail');
    r.scrollBy({ left: (t.classList.contains('l') ? -1 : 1) * r.clientWidth * 0.8, behavior: 'smooth' });
    return;
  }
  if (t.dataset.close !== undefined) return closeModal();
  if (t.dataset.act) return modalAction(t.dataset.act, t.dataset.id, t);
  e.preventDefault();
  if (t.dataset.play) { closeModal(); return play(t.dataset.play); }
  if (t.dataset.playCard) return play(t.dataset.playCard);
  if (t.dataset.go) { closeModal(); location.hash = t.dataset.go; return; }
  if (t.dataset.open) { closeModal(); location.hash = '#/title/' + t.dataset.open; return; }
  if (t.dataset.tab) {
    const id = location.hash.split('/')[2].split('?')[0];
    localStorage.setItem('hc.season.' + id, t.dataset.tab);
    renderView(location.hash.split('?')[0]);
  }
});
document.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && e.target.matches('[data-open],[data-go],[data-play-card]')) { e.target.click(); }
  if (e.key === 'Escape' && !$('#modal').hidden) closeModal();
});
document.addEventListener('change', (e) => {
  if (e.target.dataset.filter) { F[e.target.dataset.filter] = e.target.value; sessionStorage.setItem('hc.filter', JSON.stringify(F)); renderView(location.hash); }
  if (e.target.id === 'sortSel') { localStorage.setItem('hc.sort', e.target.value); renderView(location.hash); }
});
function play(id, opts = '') { location.hash = `#/watch/${id}${opts}`; }

// search box
const searchEl = $('#search');
let searchTimer;
searchEl.addEventListener('input', () => {
  clearTimeout(searchTimer);
  searchTimer = setTimeout(() => {
    const q = searchEl.value.trim();
    if (q) history.replaceState(null, '', '#/search?q=' + encodeURIComponent(q));
    else history.replaceState(null, '', '#/');
    renderView(location.hash);
  }, 140);
});
document.addEventListener('keydown', (e) => {
  if (e.key === '/' && !e.target.matches('input,textarea,select') && $('#player').hidden) { e.preventDefault(); searchEl.focus(); }
});

// theme
$('#themeBtn').addEventListener('click', () => {
  const t = document.documentElement.getAttribute('data-theme') === 'dark' ? 'light' : 'dark';
  document.documentElement.setAttribute('data-theme', t);
  localStorage.setItem('hc.theme', t);
});

// ---------------- title page ----------------
const remote = () => !!(S.settings && S.settings.remote);
const INFO = new Map(); // id -> full info (cast photos, episode texts), fetched when a page is opened
async function loadInfo(id, isSeries) {
  if (INFO.has(id)) return;
  INFO.set(id, null);
  try {
    INFO.set(id, await (await fetch('/api/info/' + id)).json());
    if (location.hash.includes(id) && $('#player').hidden) {
      if (isSeries) { const y = window.scrollY; renderView(location.hash); window.scrollTo(0, y); }
      else if ($('#infoBox')) $('#infoBox').innerHTML = infoBox(S.items.get(id));
    }
  } catch { INFO.delete(id); }
}
const listBtn = (x) => `<button class="btn ghost" data-act="list" data-id="${x.id}">${x.listed ? ICON.check + 'In my list' : ICON.plus + 'Add to my list'}</button>`;
const itemOrSeries = (id) => S.items.get(id) || S.series.get(id);

function personCard(p) {
  const initials = p.name.split(/\s+/).map((w) => w[0]).slice(0, 2).join('');
  return `<a class="person" href="#/search?q=${encodeURIComponent(p.name)}"><span class="face">${p.img ? `<img src="${esc(p.img)}" alt="" loading="lazy">` : esc(initials)}</span><strong>${esc(p.name)}</strong>${p.role ? `<small>${esc(p.role)}</small>` : ''}</a>`;
}
// films in this library that share the most with x
function similar(x) {
  if (!x.info) return [];
  const pool = x.kind === 'series' ? S.lib.series : S.lib.movies;
  const g = new Set(x.info.genres), d = new Set(x.info.directors), c = new Set(x.info.cast);
  return pool.filter((y) => y.id !== x.id && y.info && y.info.tt !== x.info.tt).map((y) => ({
    y, n: y.info.genres.filter((v) => g.has(v)).length * 2 + y.info.directors.filter((v) => d.has(v)).length * 5 + y.info.cast.filter((v) => c.has(v)).length * 3
      + (y.info.langs[0] && y.info.langs[0] === x.info.langs[0] ? 1 : 0) + (x.year && y.year && Math.abs(x.year - y.year) <= 8 ? 1 : 0),
  })).filter((r) => r.n >= 3).sort((a, b) => b.n - a.n).slice(0, 12).map((r) => r.y);
}
function infoBox(x) {
  const f = INFO.get(x.id);
  let html = '';
  if (f && f.people && f.people.length) {
    html += `<section class="section"><div class="section-head"><h2>Cast${f.makers.length ? ' and director' : ''}</h2></div>
      <div class="rail people">${f.makers.map((p) => personCard({ ...p, role: 'Director' })).join('')}${f.people.map(personCard).join('')}</div></section>`;
  }
  const colls = S.lib.collections.filter((c) => c.items.includes(x.id));
  for (const c of colls) html += rail(c.name, c.items.map((id) => S.items.get(id)).filter((m) => m && m.id !== x.id).map(movieCard), '#/collection/' + c.id);
  html += rail('More like this', similar(x).map(anyCard));
  return html;
}
function mineBox(x) {
  return `<section class="section mine"><div class="section-head"><h2>My rating and notes</h2></div>
    <div class="mine-in"><div class="rate" role="group" aria-label="My rating">${Array.from({ length: 10 }, (_, i) => `<button data-act="rate" data-id="${x.id}" data-n="${i + 1}" class="${i < x.myRating ? 'on' : ''}" aria-label="${i + 1} out of 10" aria-pressed="${i + 1 === x.myRating}">${ICON.star}</button>`).join('')}<span>${x.myRating ? x.myRating + ' / 10' : 'Not rated'}</span></div>
    <textarea class="note" data-note="${x.id}" rows="3" placeholder="Write a note for yourself" aria-label="My notes">${esc(x.note)}</textarea></div></section>`;
}
function viewTitle(id) {
  const it = S.items.get(id);
  if (!it) return '<div class="empty"><strong>This title is not in the library right now</strong>If it is on an external disk, plug the disk in.</div>';
  const resume = it.progress && !it.progress.finished && it.progress.position > 20;
  const done = it.progress && it.progress.finished;
  const i = it.info, sub = subStatusText(it);
  glow(i && i.color);
  loadInfo(id);
  const full = INFO.get(id);
  return `<section class="hero title-hero"><div class="slide on"><img class="bg" src="${esc(backdrop(it))}" alt="" id="mImg">
      ${i && i.poster ? `<img class="side-poster" src="${esc(i.poster)}" alt="">` : ''}
      <div class="hero-body">${titleArt(it)}
        ${metaRow([scoreHtml(it), it.year, human(it.duration), res(it), i ? esc(i.genres.slice(0, 4).join(', ')) : ''])}
        ${i && i.desc ? `<p class="hero-desc full">${esc(i.desc)}</p>` : ''}
        ${i && i.directors.length ? `<p class="by">Directed by ${esc(i.directors.join(', '))}</p>` : ''}
        ${resume ? `<div class="m-prog"><i style="width:${pct(it)}%"></i></div>` : ''}
        <div class="row-btns">
          <button class="btn hot" data-play="${id}">${ICON.play}${resume ? 'Resume from ' + fmt(it.progress.position) : 'Play'}</button>
          ${resume ? `<button class="btn ghost" data-act="start" data-id="${id}">Start over</button>` : ''}
          ${listBtn(it)}
          <button class="btn ghost" data-act="watched" data-id="${id}">${done || resume ? ICON.undo + 'Mark unwatched' : ICON.check + 'Mark watched'}</button>
        </div>
      </div></div></section>
    ${!i && S.lib.infoLeft ? '<p class="note-line">Looking up the poster and story…</p>' : ''}
    ${sub ? `<div class="note-line sub-note"><span>${esc(sub)}</span>${S.subsConfigured && !remote() && ['none', 'error', 'missing'].includes(it.subState) ? `<button class="mini" data-act="findsub" data-id="${id}">Find English subtitles</button>` : ''}</div>` : ''}
    <div id="infoBox">${infoBox(it)}</div>
    ${mineBox(it)}
    <section class="section"><div class="section-head"><h2>Details</h2></div><dl class="m-facts wide">
      ${i && i.countries.length ? `<dt>Country</dt><dd>${esc(i.countries.slice(0, 5).join(', '))}</dd>` : ''}
      ${langsOf(it).length ? `<dt>Language</dt><dd>${esc(langsOf(it).join(', '))}</dd>` : ''}
      ${full && full.awards ? `<dt>Awards</dt><dd>${esc(full.awards)}</dd>` : ''}
      <dt>Sound</dt><dd>${esc(it.audios.length ? it.audios.map((a) => a.label).join(', ') : it.audio)}</dd>
      <dt>Subtitles</dt><dd>${esc(it.subs.map((s) => s.label).join(', ') || 'None')}</dd>
      <dt>File</dt><dd>${(it.size / 1073741824).toFixed(2)} GB, ${it.width} × ${it.height}, ${it.mode === 'direct' ? 'plays directly' : 'converted while playing'}</dd>
      <dt>Folder</dt><dd>${esc(it.folder)}</dd></dl>
      ${remote() ? '' : `<div class="row-btns pad"><button class="btn line" data-act="fix-info" data-id="${id}">${ICON.edit}${i ? 'Wrong film? Fix it' : 'Find poster and story'}</button>
      ${i && i.poster ? '' : `<button class="btn line" data-act="cover" data-id="${id}">${ICON.image}New cover</button>`}</div>`}</section>`;
}

function closeModal() { $('#modal').hidden = true; }
const redraw = () => { const y = window.scrollY; renderView(location.hash || '#/'); window.scrollTo(0, y); };
async function modalAction(act, id, btn) {
  const it = id && itemOrSeries(id);
  if (act === 'start') { closeModal(); return play(id, '?from=0'); }
  if (act === 'clear-filters') { for (const k in F) F[k] = ''; sessionStorage.removeItem('hc.filter'); return redraw(); }
  if (act === 'pick') return openPicker();
  if (act === 'new-coll' || act === 'edit-coll') return openCollectionEditor(id);
  if (act === 'fix-info') return openInfoFix(id);
  if (act === 'findsub') { await post('/api/find-subs/' + id); it.subState = 'queued'; return redraw(); }
  if (act === 'list') {
    const on = !it.listed;
    await post('/api/user/' + id, { listed: on });
    it.listed = on ? Date.now() : 0;
    toast(on ? 'Added to my list' : 'Removed from my list');
    return redraw();
  }
  if (act === 'rate') {
    const n = +btn.dataset.n === it.myRating ? 0 : +btn.dataset.n;
    await post('/api/user/' + id, { rating: n });
    it.myRating = n;
    return redraw();
  }
  if (act === 'watched') {
    const unwatch = it.progress && (it.progress.finished || it.progress.position > 20);
    if (unwatch) { await fetch('/api/progress/' + id, { method: 'DELETE' }); it.progress = null; }
    else await post('/api/progress', { id, position: it.duration, finished: true });
    await loadLibrary(); return redraw();
  }
  if (act === 'cover') {
    btn.disabled = true;
    const r = await (await post('/api/cover/' + id)).json();
    it.thumb = r.thumb;
    await loadLibrary(); redraw();
  }
}
let noteTimer;
document.addEventListener('input', (e) => {
  const id = e.target.dataset && e.target.dataset.note;
  if (!id) return;
  const x = itemOrSeries(id), text = e.target.value;
  if (x) x.note = text;
  clearTimeout(noteTimer);
  noteTimer = setTimeout(() => post('/api/user/' + id, { note: text }), 500);
});

// ---------------- player ----------------
const Player = (() => {
  const el = $('#player'), v = $('#video');
  const ui = {
    title: $('#pTitle'), sub: $('#pSub'), time: $('#pTime'), seek: $('#seek'), fill: $('#seekFill'), buf: $('#seekBuf'),
    knob: $('#seekKnob'), tip: $('#seekTip'), subs: $('#subs'), spinner: $('#spinner'), center: $('#pCenter'),
    vol: $('#pVol'), next: $('#pNext'), subsBtn: $('#pSubsBtn'), subsMenu: $('#pSubsMenu'),
    speedBtn: $('#pSpeedBtn'), speedMenu: $('#pSpeedMenu'), audioBtn: $('#pAudioBtn'), audioMenu: $('#pAudioMenu'), sleepBtn: $('#pSleepBtn'), sleepMenu: $('#pSleepMenu'), skip: $('#skipIntro'), shot: $('#seekShot'), tipTime: $('#seekTime'), resume: $('#resumeBox'), chip: $('#resumeChip'), upnext: $('#upNext'), err: $('#pError'),
  };
  let it = null, offset = 0, dur = 0, cues = [], cueIdx = 0, subId = null, saveTimer = null, idleTimer = null, chipTimer = null;
  let upTimer = null, nextItem = null, opening = 0, seeking = false, lastSaved = -1, delay = 0;
  let audioIdx = 0, intro = null, played = 0, lastTick = 0;
  // another sound track than the first one can only be played through the converter
  const isConvert = () => it && (it.mode === 'convert' || audioIdx > 0);
  const MENUS = [ui.subsMenu, ui.speedMenu, ui.audioMenu, ui.sleepMenu];
  const menuOpen = () => MENUS.some((m) => !m.hidden);
  const closeMenus = () => MENUS.forEach((m) => { m.hidden = true; });
  const now = () => (isConvert() ? offset + (v.currentTime || 0) : v.currentTime || 0);

  // --- volume / speed persisted ---
  v.volume = +(localStorage.getItem('hc.vol') || 1);
  v.muted = localStorage.getItem('hc.muted') === '1';
  ui.vol.value = v.volume;
  const SPEEDS = [0.5, 0.75, 1, 1.25, 1.5, 1.75, 2];

  function setSrc(at) {
    ui.err.hidden = true;
    showSpin(true);
    if (isConvert()) {
      offset = Math.max(0, Math.floor(at));
      v.src = `/api/convert/${it.id}?t=${offset}&a=${audioIdx}`;
      v.play().catch(() => {});
    } else {
      offset = 0;
      if (!v.src.includes(`/api/stream/${it.id}`)) v.src = `/api/stream/${it.id}`;
      const go = () => { v.currentTime = at; v.play().catch(() => {}); };
      if (v.readyState >= 1) go(); else v.addEventListener('loadedmetadata', go, { once: true });
    }
  }

  async function open(id, params) {
    const token = ++opening;
    const item = S.items.get(id);
    if (!item) { location.hash = lastNonPlayerHash; return; }
    if (it && it.id !== id) await saveNow();
    stop();
    it = item; dur = item.duration || 0;
    el.hidden = false;
    document.body.style.overflow = 'hidden';
    ui.title.textContent = it.kind === 'movie' ? it.title : it.seriesTitle;
    ui.sub.textContent = it.kind === 'movie' ? [it.year, human(it.duration)].filter(Boolean).join(' · ') : `${epLabel(it)} · ${it.title}`;
    nextItem = findNext(it);
    ui.next.hidden = !nextItem;
    ui.next.title = nextItem ? 'Next: ' + (nextItem.kind === 'episode' ? epLabel(nextItem) + ' · ' : '') + nextItem.title : '';
    buildSpeedMenu();
    delay = +(localStorage.getItem('hc.subdelay.' + it.id) || 0);
    const track = it.audios.find((a) => a.label === localStorage.getItem('hc.audio.' + (it.seriesId || it.id)));
    audioIdx = track ? track.index : 0;
    buildAudioMenu(); buildSleepMenu();
    intro = null; ui.skip.hidden = true;
    if (it.kind === 'episode') setTimeout(() => {
      if (token === opening && it && it.id === id) fetch('/api/intro/' + id).then((r) => r.json()).then((x) => { if (it && it.id === id) intro = x; }).catch(() => {});
    }, 1500);
    // subtitles load alongside the video; extracting them from a file on a USB disk can be slow
    setupSubs();
    if (token !== opening) return;
    fetch(`/api/find-subs/${it.id}?auto=1`, { method: 'POST' }).then((r) => r.json()).then((r) => {
      if (it && it.id === id && r.state) onSubStatus(id, r.state.state);
    }).catch(() => {});
    paint(0);
    const from = params && params.get('from');
    const pos = it.progress && !it.progress.finished ? it.progress.position : 0;
    if (from != null) setSrc(+from || 0);
    else if (pos > 20 && dur - pos > 30) {
      // Pick up where the viewer stopped; offer "Start over" for a few seconds.
      paint(pos);
      setSrc(pos);
      $('#rcText').textContent = `Resumed from ${fmt(pos)}`;
      $('#rcStart').onclick = () => { hideChip(); setSrc(0); };
      ui.chip.hidden = false;
      clearTimeout(chipTimer); chipTimer = setTimeout(hideChip, 9000);
    } else setSrc(0);
    wake();
  }

  function hideChip() { clearTimeout(chipTimer); ui.chip.hidden = true; }
  function stop() {
    hideChip();
    clearInterval(saveTimer); clearTimeout(upTimer); clearTimeout(idleTimer);
    ui.upnext.hidden = true; ui.resume.hidden = true; ui.err.hidden = true;
    v.pause(); v.removeAttribute('src'); v.load();
    ui.subs.innerHTML = ''; cues = []; offset = 0; lastSaved = -1; audioIdx = 0; intro = null; played = 0;
    ui.skip.hidden = true; ui.shot.removeAttribute('src'); closeMenus();
  }

  function close(fromRouter) {
    if (el.hidden) return;
    saveNow();
    stop();
    it = null;
    el.hidden = true;
    document.body.style.overflow = '';
    if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
    S._dirty = true;
    if (!fromRouter) location.replace(lastNonPlayerHash || '#/');
  }

  function findNext(x) {
    if (x.kind === 'movie') return null;
    const s = S.series.get(x.seriesId);
    const list = x.kind === 'episode' ? s.flat : s.extras;
    const i = list.findIndex((e) => e.id === x.id);
    return list[i + 1] || null;
  }

  // --- progress saving ---
  function payload(finished) {
    const sec = Math.round(played); played = 0;
    return JSON.stringify({ id: it.id, position: now(), duration: dur, finished: !!finished, played: sec });
  }
  // real seconds spent watching, for the Stats page
  setInterval(() => {
    const t = performance.now(), gap = (t - lastTick) / 1000;
    lastTick = t;
    if (it && !v.paused && !v.ended && !v.seeking && v.readyState >= 3 && gap < 70) played += gap;
  }, 1000);
  function saveNow(finished) {
    if (!it) return Promise.resolve();
    const t = now();
    if (!finished && (t < 5 || Math.abs(t - lastSaved) < 1)) return Promise.resolve();
    lastSaved = t;
    const body = payload(finished);
    const local = S.items.get(it.id);
    if (local) local.progress = { position: finished ? 0 : t, finished: !!finished || (dur && t >= dur * 0.93), updated: Date.now() };
    const p = fetch('/api/progress', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body, keepalive: true }).catch(() => {});
    S.pendingSave = p;
    p.then(() => { if (S.pendingSave === p) S.pendingSave = null; });
    return p;
  }
  window.addEventListener('pagehide', () => {
    if (it && now() > 5) navigator.sendBeacon('/api/progress', new Blob([payload(false)], { type: 'application/json' }));
  });
  document.addEventListener('visibilitychange', () => { if (document.hidden) saveNow(); });

  // --- subtitles ---
  async function setupSubs() {
    subId = null; cues = [];
    const pref = localStorage.getItem('hc.subs');
    const on = pref !== 'off';
    if (it.subs.length && on) {
      const last = localStorage.getItem('hc.subLabel');
      const chosen = it.subs.find((s) => s.label === last) || it.subs.find((s) => !/sdh/i.test(s.label)) || it.subs[0];
      await chooseSub(chosen.id, true);
    }
    buildSubsMenu();
  }
  async function chooseSub(id, silent) {
    subId = id; cues = []; cueIdx = 0; ui.subs.innerHTML = '';
    if (id) {
      const forId = it.id;
      let got = [], whole = false;
      // subtitles inside the film can take a while to pull out: show the next few minutes first
      if (id[0] === 'e') {
        const from = Math.max(0, Math.floor((it.progress && !it.progress.finished && it.progress.position) || 0), Math.floor(now())) - 5;
        fetch(`/api/subs/${forId}/${id}?from=${Math.max(0, from)}`).then((r) => r.json()).then((q) => { if (!whole && it && it.id === forId && subId === id && Array.isArray(q)) cues = q; }).catch(() => {});
      }
      try { got = await (await fetch(`/api/subs/${forId}/${id}`)).json(); } catch { got = []; }
      if (!it || it.id !== forId || subId !== id) return;
      whole = true;
      if (Array.isArray(got) && got.length) cues = got;
      if (!silent) { localStorage.setItem('hc.subs', 'on'); localStorage.setItem('hc.subLabel', (it.subs.find((s) => s.id === id) || {}).label || ''); }
    } else if (!silent) localStorage.setItem('hc.subs', 'off');
    buildSubsMenu();
  }
  function buildSubsMenu() {
    if (!it) return;
    ui.subsBtn.classList.toggle('on', !!subId);
    const st = subStatusText(it);
    const canFind = S.subsConfigured && !remote() && ['none', 'error', 'missing'].includes(it.subState);
    ui.subsMenu.innerHTML = '<div class="mh">Subtitles</div>' +
      `<button data-sub="" class="${subId ? '' : 'on'}">Off</button>` +
      it.subs.map((s) => `<button data-sub="${s.id}" class="${s.id === subId ? 'on' : ''}">${esc(s.label)}</button>`).join('') +
      (st ? `<div class="ms">${esc(st)}</div>` : '') +
      (canFind ? '<button data-find class="find">Find English subtitles</button>' : '') +
      (subId ? `<div class="mh">Timing</div><div class="timing"><button data-delay="-0.5" aria-label="Show subtitles earlier">−0.5s</button><span>${delay > 0 ? '+' : ''}${delay.toFixed(1)}s</span><button data-delay="0.5" aria-label="Show subtitles later">+0.5s</button></div>` : '') +
      Object.entries(STYLE).map(([k, o]) => `<div class="mh">${o.name}</div><div class="opts">${Object.keys(o.v).map((x) => `<button data-style="${k}" data-v="${x}" class="${look[k] === x ? 'on' : ''}" aria-pressed="${look[k] === x}">${x}</button>`).join('')}</div>`).join('');
  }
  // --- how subtitles look ---
  const STYLE = {
    size: { name: 'Size', v: { Small: '.78', Normal: '1', Large: '1.3', Huge: '1.65' } },
    color: { name: 'Colour', v: { White: '#fff', Yellow: '#ffe45c', Cream: '#efe6db', Teal: '#9fdcdd' } },
    back: { name: 'Background', v: { None: 'transparent', Soft: 'rgba(0,0,0,.55)', Solid: '#000' } },
    place: { name: 'Position', v: { Low: '4%', Normal: '9%', High: '20%', Top: 'top' } },
  };
  const look = Object.assign({ size: 'Normal', color: 'White', back: 'Soft', place: 'Normal' }, JSON.parse(localStorage.getItem('hc.substyle') || '{}'));
  function applyLook() {
    for (const k in STYLE) ui.subs.style.setProperty('--s-' + k, STYLE[k].v[look[k]]);
    ui.subs.classList.toggle('at-top', look.place === 'Top');
    ui.subs.classList.toggle('no-back', look.back === 'None');
  }
  applyLook();
  function setDelay(d) {
    delay = Math.round(d * 10) / 10;
    if (delay) localStorage.setItem('hc.subdelay.' + it.id, delay); else localStorage.removeItem('hc.subdelay.' + it.id);
    cueIdx = null; renderCue(); buildSubsMenu();
  }
  async function refreshSubs(id) {
    if (!it || it.id !== id) return;
    const fresh = await (await fetch('/api/item/' + id)).json();
    Object.assign(it, { subs: fresh.subs, subState: fresh.subState });
    if (!subId && localStorage.getItem('hc.subs') !== 'off' && it.subs.length) {
      const d = it.subs.find((s) => /download/i.test(s.label)) || it.subs[0];
      await chooseSub(d.id, true);
      toast('English subtitles are on');
    }
    buildSubsMenu();
  }
  function onSubStatus(id, st) { if (it && it.id === id) { it.subState = st; buildSubsMenu(); } }
  function renderCue() {
    if (!cues.length) { if (ui.subs.innerHTML) ui.subs.innerHTML = ''; return; }
    const t = now() - delay;
    // binary search for last cue starting before t
    let lo = 0, hi = cues.length - 1, found = -1;
    while (lo <= hi) { const m = (lo + hi) >> 1; if (cues[m].s <= t) { found = m; lo = m + 1; } else hi = m - 1; }
    const lines = [];
    for (let i = found; i >= 0 && i > found - 4; i--) if (cues[i].e > t) lines.unshift(cues[i].t);
    const html = lines.map((l) => `<span>${esc(l).replace(/&lt;(\/?)(i|b|u)&gt;/g, '<$1$2>')}</span>`).join('<br>');
    if (html !== cueIdx) { ui.subs.innerHTML = html; cueIdx = html; }
  }

  // --- sound: language and clearer dialogue ---
  let boost = localStorage.getItem('hc.boost') === '1', AC = null;
  function setupBoost() {
    // the audio graph is only made when it is first needed, because it cannot be undone
    if (boost && !AC) {
      try {
        const ctx = new AudioContext(), src = ctx.createMediaElementSource(v);
        const low = ctx.createBiquadFilter(); low.type = 'lowshelf'; low.frequency.value = 160; low.gain.value = -4;
        const mid = ctx.createBiquadFilter(); mid.type = 'peaking'; mid.frequency.value = 2400; mid.Q.value = 0.8; mid.gain.value = 5;
        const comp = ctx.createDynamicsCompressor(); comp.threshold.value = -38; comp.knee.value = 24; comp.ratio.value = 5; comp.attack.value = 0.005; comp.release.value = 0.25;
        const up = ctx.createGain(); up.gain.value = 1.5;
        const cap = ctx.createDynamicsCompressor(); cap.threshold.value = -3; cap.knee.value = 0; cap.ratio.value = 20; cap.attack.value = 0.002; cap.release.value = 0.1;
        low.connect(mid).connect(comp).connect(up).connect(cap).connect(ctx.destination);
        AC = { ctx, src, low };
      } catch { boost = false; return; }
    }
    if (!AC) return;
    AC.src.disconnect();
    AC.src.connect(boost ? AC.low : AC.ctx.destination);
    AC.ctx.resume().catch(() => {});
  }
  function buildAudioMenu() {
    if (!it) return;
    ui.audioBtn.classList.toggle('lit', boost || audioIdx > 0);
    ui.audioMenu.innerHTML = (it.audios.length > 1 ? '<div class="mh">Sound track</div>' + it.audios.map((a) => `<button data-track="${a.index}" class="${a.index === audioIdx ? 'on' : ''}">${esc(a.label)}</button>`).join('') : '')
      + `<div class="mh">Sound</div><button data-boost class="${boost ? 'on' : ''}" aria-pressed="${boost}">Louder, clearer dialogue</button><div class="ms">Raises quiet voices and holds back loud effects.</div>`;
  }
  ui.audioMenu.onclick = (e) => {
    const b = e.target.closest('[data-track],[data-boost]');
    if (!b) return;
    e.stopPropagation();
    if (b.dataset.boost !== undefined) { boost = !boost; localStorage.setItem('hc.boost', boost ? '1' : '0'); setupBoost(); buildAudioMenu(); return; }
    const t = now(), n = +b.dataset.track;
    if (n !== audioIdx) {
      audioIdx = n;
      localStorage.setItem('hc.audio.' + (it.seriesId || it.id), (it.audios.find((a) => a.index === n) || {}).label || '');
      setSrc(t);
    }
    buildAudioMenu(); closeMenus();
  };

  // --- sleep timer ---
  let sleep = null, fading = false; // {at} or {end:true}
  const SLEEPS = [15, 30, 45, 60, 90];
  function buildSleepMenu() {
    ui.sleepBtn.classList.toggle('lit', !!sleep);
    const left = sleep && sleep.at ? Math.max(1, Math.ceil((sleep.at - Date.now()) / 60000)) : 0;
    ui.sleepMenu.innerHTML = `<div class="mh">Sleep timer</div>${left ? `<div class="ms">Pauses in ${left} min</div>` : ''}<button data-sleep="0" class="${sleep ? '' : 'on'}">Off</button>`
      + SLEEPS.map((m) => `<button data-sleep="${m}" class="${sleep && sleep.min === m ? 'on' : ''}">${m} minutes</button>`).join('')
      + `<button data-sleep="end" class="${sleep && sleep.end ? 'on' : ''}">End of this ${it && it.kind === 'movie' ? 'film' : 'episode'}</button>`;
  }
  ui.sleepMenu.onclick = (e) => {
    const b = e.target.closest('[data-sleep]');
    if (!b) return;
    const x = b.dataset.sleep;
    sleep = x === '0' ? null : x === 'end' ? { end: true } : { min: +x, at: Date.now() + +x * 60000 };
    buildSleepMenu(); closeMenus();
    toast(sleep ? (sleep.end ? 'Stops when this one ends' : `Pauses in ${x} minutes`) : 'Sleep timer off');
  };
  setInterval(() => {
    if (!sleep || !sleep.at || Date.now() < sleep.at) return;
    sleep = null; buildSleepMenu();
    if (!it || v.paused) return;
    // fade the sound out over six seconds, then pause
    const vol = v.volume; let n = 24;
    fading = true;
    const f = setInterval(() => {
      n--;
      if (n > 0 && !v.paused) { v.volume = vol * (n / 24); return; }
      clearInterval(f); v.pause(); v.volume = vol; setTimeout(() => { fading = false; }, 100);
      if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
    }, 250);
  }, 1000);

  // --- speed ---
  function buildSpeedMenu() {
    ui.speedBtn.textContent = (v.playbackRate || 1) + 'x';
    ui.speedMenu.innerHTML = '<div class="mh">Speed</div>' + SPEEDS.map((s) => `<button data-speed="${s}" class="${s === v.playbackRate ? 'on' : ''}">${s === 1 ? 'Normal' : s + 'x'}</button>`).join('');
  }

  // --- seeking ---
  function seekTo(t) {
    if (!it) return;
    t = Math.max(0, Math.min(dur ? dur - 1 : t, t));
    if (!isConvert()) { v.currentTime = t; }
    else {
      const rel = t - offset;
      let inBuf = false;
      for (let i = 0; i < v.buffered.length; i++) if (rel >= v.buffered.start(i) && rel <= v.buffered.end(i) - 0.5) inBuf = true;
      if (inBuf) v.currentTime = rel; else setSrc(t);
    }
    paint(t); renderCue(); wake();
  }
  function seekFromEvent(e) {
    const r = ui.seek.getBoundingClientRect();
    const x = Math.max(0, Math.min(1, (e.clientX - r.left) / r.width));
    return x * dur;
  }
  ui.seek.addEventListener('pointerdown', (e) => {
    if (!dur) return;
    seeking = true; ui.seek.setPointerCapture(e.pointerId); paint(seekFromEvent(e));
  });
  ui.seek.addEventListener('pointermove', (e) => {
    if (!dur) return;
    const t = seekFromEvent(e);
    const r = ui.seek.getBoundingClientRect();
    ui.tip.hidden = false; ui.tipTime.textContent = fmt(t); showShot(t);
    ui.tip.style.left = Math.max(90, Math.min(r.width - 90, e.clientX - r.left)) + 'px';
    if (seeking) paint(t);
  });
  ui.seek.addEventListener('pointerleave', () => { ui.tip.hidden = true; clearTimeout(shotTimer); });
  // small picture of the film at the point under the mouse
  let shotTimer = null, shotAt = '';
  function showShot(t) {
    const key = it.id + Math.floor(t / 10);
    if (key === shotAt && ui.shot.getAttribute('src')) return;
    shotAt = key;
    clearTimeout(shotTimer);
    shotTimer = setTimeout(() => { if (it) ui.shot.src = `/api/frame/${it.id}?t=${Math.floor(t / 10) * 10}`; }, 90);
  }
  ui.shot.onload = () => ui.shot.classList.add('ok');
  ui.shot.onerror = () => ui.shot.classList.remove('ok');
  ui.skip.onclick = () => { if (intro) seekTo(intro.end); ui.skip.hidden = true; };
  ui.seek.addEventListener('pointerup', (e) => { if (seeking) { seeking = false; seekTo(seekFromEvent(e)); } });

  function paint(t) {
    if (t == null) t = now();
    const d = dur || v.duration || 0;
    const p = d ? (t / d) * 100 : 0;
    ui.fill.style.width = p + '%'; ui.knob.style.left = p + '%';
    ui.time.textContent = `${fmt(t)} / ${fmt(d)}`;
    if (d && v.buffered.length) {
      const end = offset + v.buffered.end(v.buffered.length - 1);
      ui.buf.style.left = (offset / d) * 100 + '%';
      ui.buf.style.width = Math.max(0, ((end - offset) / d) * 100) + '%';
    } else { ui.buf.style.width = '0'; }
  }

  // --- video events ---
  v.addEventListener('timeupdate', () => {
    if (!seeking) paint();
    renderCue();
    const t = now();
    ui.skip.hidden = !(intro && t >= intro.start && t < intro.end - 3);
  });
  v.addEventListener('loadedmetadata', () => { if (!dur && isFinite(v.duration)) dur = v.duration; });
  v.addEventListener('play', () => { el.classList.add('playing'); setupBoost(); clearInterval(saveTimer); saveTimer = setInterval(() => saveNow(), 5000); wake(); });
  v.addEventListener('pause', () => { el.classList.remove('playing'); clearInterval(saveTimer); saveNow(); wake(true); });
  v.addEventListener('waiting', () => showSpin(true));
  v.addEventListener('playing', () => showSpin(false));
  v.addEventListener('canplay', () => showSpin(false));
  v.addEventListener('seeked', () => showSpin(false));
  v.addEventListener('volumechange', () => {
    el.classList.toggle('muted', v.muted || v.volume === 0);
    if (fading) return;
    localStorage.setItem('hc.vol', v.volume); localStorage.setItem('hc.muted', v.muted ? '1' : '0');
    ui.vol.value = v.muted ? 0 : v.volume;
  });
  v.addEventListener('ratechange', buildSpeedMenu);
  v.addEventListener('ended', () => {
    saveNow(true);
    if (sleep && sleep.end) { sleep = null; buildSleepMenu(); setTimeout(() => close(), 1200); return; }
    if (nextItem) showUpNext(); else setTimeout(() => close(), 1200);
  });
  v.addEventListener('error', () => {
    if (!it || !v.getAttribute('src')) return;
    showSpin(false);
    ui.err.hidden = false;
    ui.err.textContent = 'This video could not be played. Check that the file is still in the movies folder, then try again.';
  });
  el.classList.toggle('muted', v.muted);

  function showSpin(on) { ui.spinner.hidden = !on; }

  function showUpNext() {
    let n = 10;
    ui.upnext.hidden = false;
    $('#unImg').src = nextItem.thumb;
    $('#unTitle').textContent = nextItem.kind === 'episode' ? `${epLabel(nextItem)} · ${nextItem.title}` : nextItem.title;
    $('#unCount').textContent = n;
    const tick = () => {
      n--; $('#unCount').textContent = n;
      if (n <= 0) goNext(); else upTimer = setTimeout(tick, 1000);
    };
    upTimer = setTimeout(tick, 1000);
  }
  function goNext() { clearTimeout(upTimer); if (nextItem) location.replace(`#/watch/${nextItem.id}?from=0`); }
  $('#unPlay').onclick = goNext;
  $('#unCancel').onclick = () => { clearTimeout(upTimer); ui.upnext.hidden = true; };

  // --- controls ---
  const toggle = () => { if (!ui.resume.hidden) return; if (v.paused) v.play().catch(() => {}); else v.pause(); flash(v.paused ? ICON.pause : ICON.play); };
  function flash(icon) { ui.center.innerHTML = icon; ui.center.classList.remove('flash'); void ui.center.offsetWidth; ui.center.classList.add('flash'); }
  $('#pPlay').onclick = toggle;
  $('#pBack10').onclick = () => seekTo(now() - 10);
  $('#pFwd10').onclick = () => seekTo(now() + 10);
  $('#pMute').onclick = () => { v.muted = !v.muted; if (!v.muted && v.volume === 0) v.volume = 0.5; };
  ui.vol.oninput = () => { v.volume = +ui.vol.value; v.muted = v.volume === 0; };
  $('#pFull').onclick = toggleFull;
  $('#pBack').onclick = () => close();
  ui.next.onclick = goNext;
  for (const [btn, menu, build] of [[ui.subsBtn, ui.subsMenu, buildSubsMenu], [ui.speedBtn, ui.speedMenu, buildSpeedMenu], [ui.audioBtn, ui.audioMenu, buildAudioMenu], [ui.sleepBtn, ui.sleepMenu, buildSleepMenu]]) {
    btn.onclick = (e) => { e.stopPropagation(); const show = menu.hidden; closeMenus(); if (show) { build(); menu.hidden = false; } };
  }
  ui.subsMenu.onclick = async (e) => {
    const b = e.target.closest('[data-sub],[data-find],[data-delay],[data-style]');
    if (!b) return;
    e.stopPropagation();
    if (b.dataset.style) { look[b.dataset.style] = b.dataset.v; localStorage.setItem('hc.substyle', JSON.stringify(look)); applyLook(); return buildSubsMenu(); }
    if (b.dataset.delay) return setDelay(delay + +b.dataset.delay);
    if (b.dataset.find !== undefined) {
      it.subState = 'queued'; buildSubsMenu();
      await fetch(`/api/find-subs/${it.id}`, { method: 'POST' });
      return;
    }
    chooseSub(b.dataset.sub || null); ui.subsMenu.hidden = true;
  };
  ui.speedMenu.onclick = (e) => { const b = e.target.closest('[data-speed]'); if (b) { v.playbackRate = +b.dataset.speed; ui.speedMenu.hidden = true; } };
  v.addEventListener('click', () => { if (menuOpen()) { closeMenus(); return; } toggle(); });
  v.addEventListener('dblclick', toggleFull);
  function toggleFull() {
    if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
    else el.requestFullscreen().catch(() => {});
  }

  function wake(stay) {
    el.classList.remove('idle');
    clearTimeout(idleTimer);
    if (!stay && !v.paused) idleTimer = setTimeout(() => { if (!v.paused && !menuOpen()) el.classList.add('idle'); }, 2800);
  }
  el.addEventListener('pointermove', () => wake());

  document.addEventListener('keydown', (e) => {
    if (el.hidden || e.ctrlKey || e.altKey || e.metaKey) return;
    if (e.target.matches('input[type=search]')) return;
    const k = e.key.toLowerCase();
    const map = {
      ' ': toggle, k: toggle,
      arrowleft: () => seekTo(now() - (e.shiftKey ? 30 : 10)), j: () => seekTo(now() - 10),
      arrowright: () => seekTo(now() + (e.shiftKey ? 30 : 10)), l: () => seekTo(now() + 10),
      arrowup: () => { v.muted = false; v.volume = Math.min(1, v.volume + 0.05); },
      arrowdown: () => { v.volume = Math.max(0, v.volume - 0.05); },
      m: () => { v.muted = !v.muted; }, f: toggleFull,
      c: () => { if (it.subs.length) chooseSub(subId ? null : it.subs[0].id); },
      n: () => { if (nextItem) goNext(); },
      s: () => { if (!ui.skip.hidden) ui.skip.click(); },
      escape: () => { if (!document.fullscreenElement) close(); },
    };
    if (k >= '0' && k <= '9' && dur) { e.preventDefault(); seekTo(dur * (+k / 10)); return; }
    if (map[k]) { e.preventDefault(); map[k](); wake(); }
  });

  return { open, close, refreshSubs, onSubStatus, current: () => it };
})();

// ---------------- subtitles status text ----------------
function subStatusText(it) {
  const st = it.subState;
  if (st === 'ok' || st === 'done') return '';
  const T = {
    queued: 'English subtitles are waiting to download.',
    searching: 'Searching online for English subtitles…',
    downloading: 'Downloading English subtitles…',
    syncing: 'Lining the subtitles up with the audio…',
    none: 'No English subtitles were found online for this file.',
    error: 'The subtitle download failed. Try again.',
    quota: 'Today\'s OpenSubtitles download limit is used up. It will continue automatically.',
    missing: S.subsConfigured ? 'No English subtitles yet.' : 'Add an OpenSubtitles API key in Settings to get English subtitles automatically.',
  };
  return T[st] || '';
}

// ---------------- toasts ----------------
function toast(text, hot) {
  const t = document.createElement('div');
  t.className = 'toast' + (hot ? ' hot' : '');
  t.textContent = text;
  $('#toasts').appendChild(t);
  setTimeout(() => { t.style.transition = 'opacity .4s'; t.style.opacity = '0'; setTimeout(() => t.remove(), 450); }, 4200);
}

// ---------------- settings ----------------
async function loadSettings() {
  try { const s = await (await fetch('/api/settings')).json(); S.settings = s; S.subsConfigured = s.hasKey; } catch {}
}
const STATE_PILL = {
  done: ['Ready', 'done'], queued: ['Waiting', ''], searching: ['Searching', 'work'], downloading: ['Downloading', 'work'],
  syncing: ['Syncing', 'work'], none: ['Not found', 'bad'], error: ['Failed', 'bad'], quota: ['Limit reached', 'bad'],
};
async function openSettings() {
  await loadSettings();
  const s = S.settings || {};
  const card = $('#modal .modal-card');
  card.innerHTML = `
    <button class="icon-btn m-close" data-close aria-label="Close">${ICON.x}</button>
    <div class="s-body">
      <h2 id="mTitle">Settings</h2>
      ${folderSettingsHtml()}
      <h3>English subtitles</h3>
      <p class="lead">For films without English subtitles, Local Media Streaming downloads them from OpenSubtitles and lines them up with the film's audio.</p>
      ${s.hasKey ? '' : `<ol class="steps">
        <li>Make a free account at <a href="https://www.opensubtitles.com/en/users/sign_up" target="_blank" rel="noopener">opensubtitles.com</a>.</li>
        <li>Open <a href="https://www.opensubtitles.com/en/consumers" target="_blank" rel="noopener">API consumers</a>, choose “New consumer”, give it any name and save.</li>
        <li>Copy its API key and paste it below.</li></ol>`}
      <form id="setForm" autocomplete="off">
        <label class="field"><span>OpenSubtitles API key</span>
          <input type="password" name="osApiKey" placeholder="${s.hasKey ? 'Saved (ends in ' + esc(s.keyHint) + '). Paste a new key to replace it.' : 'Paste your API key'}" spellcheck="false"></label>
        <div class="two">
          <label class="field"><span>Username (optional)</span><input type="text" name="osUser" value="${esc(s.osUser || '')}" spellcheck="false"></label>
          <label class="field"><span>Password (optional)</span><input type="password" name="osPass" placeholder="${s.hasPass ? 'Saved' : ''}"></label>
        </div>
        <small style="color:var(--muted);font-size:12.5px">Logging in gives you more downloads per day. Your key and login are kept only on this PC, in the app's data folder.</small>
        <label class="check"><input type="checkbox" name="autoSubs" ${s.autoSubs !== false ? 'checked' : ''}> Download English subtitles automatically for new films</label>
        <div id="setMsg"></div>
        <div class="row-btns"><button class="btn hot" type="submit">Save</button>
          ${s.hasKey ? '<button class="btn line" type="button" id="clearKey">Remove key</button>' : ''}</div>
      </form>
      <div id="subStatus"></div>
      ${extraSettingsHtml(s)}
    </div>`;
  card.classList.remove('wide');
  $('#modal').hidden = false;
  wireExtraSettings();
  wireFolderSettings();
  $('#setForm').onsubmit = async (e) => {
    e.preventDefault();
    const f = e.target, msg = $('#setMsg');
    const body = { osApiKey: f.osApiKey.value, osUser: f.osUser.value, osPass: f.osPass.value, autoSubs: f.autoSubs.checked };
    if (!s.hasKey && !body.osApiKey.trim()) { msg.innerHTML = '<p class="form-err">Paste your API key first.</p>'; f.osApiKey.focus(); return; }
    msg.innerHTML = '<p class="form-ok">Checking with OpenSubtitles…</p>';
    const r = await fetch('/api/settings', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    const j = await r.json();
    if (!r.ok) { msg.innerHTML = `<p class="form-err">${esc(j.error)}</p>`; return; }
    await openSettings();
    $('#setMsg').innerHTML = '<p class="form-ok">Saved. Subtitles will start downloading now.</p>';
  };
  const ck = $('#clearKey');
  if (ck) ck.onclick = async () => {
    await fetch('/api/settings', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ clearKey: true, clearLogin: true }) });
    openSettings();
  };
  renderSubStatus();
}
async function renderSubStatus() {
  const box = $('#subStatus');
  if (!box || $('#modal').hidden) return;
  const st = await (await fetch('/api/subtitles-status')).json();
  const needing = [...S.items.values()].filter((x) => x.kind !== 'extra' && x.subState === 'missing' && !st.items.some((i) => i.id === x.id));
  const rows = st.items.map((r) => {
    const [label, cls] = STATE_PILL[r.state] || [r.state, ''];
    const detail = r.state === 'done'
      ? [r.hashMatch ? 'Made for this exact file' : r.synced ? 'Synced to the audio' : 'Not synced', r.release].filter(Boolean).join(' · ')
      : (r.msg || '');
    const retry = ['none', 'error'].includes(r.state) ? `<button class="mini" data-find-sub="${r.id}">Try again</button>` : '<span></span>';
    return `<div class="subrow"><div>${esc(r.title)}<small>${esc(detail)}</small></div>${retry}<span class="pill ${cls}">${esc(label)}</span></div>`;
  });
  const more = needing.map((x) => `<div class="subrow"><div>${esc(x.kind === 'movie' ? x.title : `${x.seriesTitle} ${epLabel(x)}`)}<small>Downloads when you play it</small></div><button class="mini" data-find-sub="${x.id}">Get now</button><span class="pill">No English</span></div>`);
  const reset = st.resetAt ? new Date(st.resetAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) : '';
  box.innerHTML = `<h3>Subtitle downloads</h3>
    <div class="quota">${st.remaining != null ? `<span>Downloads left today: <b>${st.remaining}</b></span>` : ''}${reset && st.remaining === 0 ? `<span>Resets at ${reset}</span>` : ''}${st.queue ? `<span>${st.queue} waiting</span>` : ''}</div>
    ${st.lastError ? `<p class="form-err">${esc(st.lastError)}</p>` : ''}
    ${rows.length || more.length ? `<div class="sublist">${rows.join('')}${more.join('')}</div>` : '<p class="lead">Every film already has English subtitles.</p>'}`;
  box.onclick = async (e) => {
    const b = e.target.closest('[data-find-sub]');
    if (!b) return;
    if (!S.subsConfigured) { toast('Add your API key first', true); return; }
    b.disabled = true;
    await fetch('/api/find-subs/' + b.dataset.findSub, { method: 'POST' });
    renderSubStatus();
  };
}
$('#settingsBtn').addEventListener('click', openSettings);
document.addEventListener('click', (e) => { if (e.target.closest('[data-folders]')) openSettings(); });
$('#profileBtn').addEventListener('click', openProfiles);

// ---------------- live updates from the server ----------------
function connectEvents() {
  const es = new EventSource('/api/events');
  let libTimer;
  es.addEventListener('library', (e) => {
    const d = JSON.parse(e.data || '{}');
    (d.added || []).slice(0, 3).forEach((t) => toast('Added: ' + t));
    if ((d.added || []).length > 3) toast(`…and ${d.added.length - 3} more`);
    clearTimeout(libTimer);
    libTimer = setTimeout(async () => {
      await loadLibrary();
      const cur = Player.current();
      if (cur) { const f = S.items.get(cur.id); if (f) Object.assign(cur, { subs: f.subs, subState: f.subState }); }
      if ($('#player').hidden && $('#modal').hidden && !document.activeElement.matches('textarea')) { const y = window.scrollY; renderView(location.hash || '#/'); window.scrollTo(0, y); }
      else S._dirty = true;
      renderSubStatus();
    }, 400);
  });
  es.addEventListener('info', async (e) => {
    const d = JSON.parse(e.data || '{}');
    INFO.delete(d.id);
    if (!$('#player').hidden) { S._dirty = true; return; }
    await loadLibrary();
    // swap the new poster in where the film is on screen, without disturbing the rest of the page
    const x = itemOrSeries(d.id), busy = !$('#modal').hidden || document.activeElement.matches('textarea');
    if (x && x.kind === 'movie') document.querySelectorAll(`.card[data-go="#/title/${d.id}"]`).forEach((c) => { c.outerHTML = movieCard(x); });
    if (!busy && (location.hash.includes(d.id) || (!d.left && (location.hash || '#/') === '#/'))) redraw();
  });
  es.addEventListener('drive', (e) => {
    const d = JSON.parse(e.data || '{}');
    toast(d.connected ? `${d.name} connected` : `${d.name} removed`);
  });
  es.addEventListener('subs-status', (e) => {
    const d = JSON.parse(e.data || '{}');
    const x = S.items.get(d.id); if (x) x.subState = d.state;
    Player.onSubStatus(d.id, d.state);
    renderSubStatus();
  });
  es.addEventListener('subs-ready', (e) => {
    const d = JSON.parse(e.data || '{}');
    const cur = Player.current();
    if (cur && cur.id === d.id) Player.refreshSubs(d.id); else toast('English subtitles ready: ' + d.title);
  });
}

loadSettings().then(async () => {
  document.documentElement.classList.toggle('remote', remote());
  await route();
  paintProfile();
});
connectEvents();
