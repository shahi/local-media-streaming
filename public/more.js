'use strict';
/* Stats, Year in Review, profiles, picker, collections editor, hover clips and extra settings.
   Loaded before app.js; everything here runs later, when app.js helpers exist. */

// ---------------- hover clips ----------------
let clipTimer = null, clipEl = null;
function stopClip() {
  clearTimeout(clipTimer);
  if (clipEl) { clipEl.pause(); clipEl.removeAttribute('src'); clipEl.load(); clipEl.remove(); clipEl = null; }
}
document.addEventListener('pointerover', (e) => {
  if (e.pointerType !== 'mouse') return;
  const card = e.target.closest('[data-clip]');
  if (!card || card.contains(e.relatedTarget)) return;
  stopClip();
  if (localStorage.getItem('hc.clips') === 'off') return;
  clipTimer = setTimeout(() => {
    const v = document.createElement('video');
    v.muted = true; v.loop = true; v.playsInline = true; v.className = 'clip';
    v.src = '/api/clip/' + card.dataset.clip;
    v.addEventListener('playing', () => v.classList.add('ok'), { once: true });
    card.querySelector('.pic').insertBefore(v, card.querySelector('.pic').children[1] || null);
    clipEl = v; v.play().catch(() => {});
  }, 650);
});
document.addEventListener('pointerout', (e) => {
  const card = e.target.closest && e.target.closest('[data-clip]');
  if (card && !card.contains(e.relatedTarget)) stopClip();
});

// ---------------- small dialog helper ----------------
function openModal(html, wide) {
  const card = document.querySelector('#modal .modal-card');
  card.classList.toggle('wide', !!wide);
  card.innerHTML = `<button class="icon-btn m-close" data-close aria-label="Close">${ICON.x}</button><div class="s-body">${html}</div>`;
  $('#modal').hidden = false;
  return card;
}

// ---------------- what to watch? ----------------
const MOODS = {
  any: ['Anything', null], funny: ['Funny', ['Comedy']], tense: ['Tense', ['Thriller', 'Mystery', 'Crime']], moving: ['Moving', ['Drama', 'Romance']],
  action: ['Exciting', ['Action', 'Adventure', 'Sci-Fi', 'Fantasy', 'War', 'Western']], scary: ['Scary', ['Horror']], light: ['Light', ['Animation', 'Family', 'Comedy', 'Music', 'Musical']], real: ['True stories', ['Documentary', 'Biography', 'History']],
};
const TIMES = { any: ['No limit', 1e9], 90: ['Under 1h 30m', 5400], 120: ['Under 2h', 7200], 150: ['Under 2h 30m', 9000] };
const pickState = { mood: 'any', time: 'any', last: [] };
function openPicker(result) {
  const chips = (key, set) => Object.entries(set).map(([k, v]) => `<button class="chip-f${String(pickState[key]) === k ? ' on' : ''}" data-pick="${key}" data-v="${k}" aria-pressed="${String(pickState[key]) === k}">${v[0]}</button>`).join('');
  let out = '';
  if (result) {
    out = `<div class="picked"><img src="${esc(poster(result))}" alt=""><div><h3>${esc(result.title)}</h3>
      ${metaRow([scoreHtml(result), result.year, human(result.duration), result.info ? esc(result.info.genres.slice(0, 3).join(', ')) : ''])}
      ${result.info ? `<p>${esc(result.info.desc.slice(0, 220))}${result.info.desc.length > 220 ? '…' : ''}</p>` : ''}
      <div class="row-btns"><button class="btn hot" data-play="${result.id}">${ICON.play}Play</button><button class="btn line" data-open="${result.id}">Details</button></div></div></div>`;
  } else if (result === null) out = '<p class="form-err">No unwatched film fits that. Try another mood or more time.</p>';
  const card = openModal(`<h2 id="mTitle">What to watch?</h2><p class="lead">Picks from films you have not watched yet.</p>
    <h3>Mood</h3><div class="chips flat">${chips('mood', MOODS)}</div><h3>Time you have</h3><div class="chips flat">${chips('time', TIMES)}</div>
    <div class="row-btns" style="margin:22px 0"><button class="btn ${result ? 'line' : 'hot'}" id="pickGo">${ICON.dice}${result ? 'Another one' : 'Pick a film'}</button></div>${out}`);
  card.querySelectorAll('[data-pick]').forEach((b) => { b.onclick = () => { pickState[b.dataset.pick] = b.dataset.v; pickState.last = []; openPicker(); }; });
  $('#pickGo').onclick = () => {
    const g = MOODS[pickState.mood][1], max = TIMES[pickState.time][1];
    let l = S.lib.movies.filter((m) => !(m.progress && m.progress.finished) && m.duration <= max && (!g || (m.info && m.info.genres.some((x) => g.includes(x)))));
    if (l.length > 1) l = l.filter((m) => !pickState.last.includes(m.id)).length ? l.filter((m) => !pickState.last.includes(m.id)) : l.filter((m) => m.id !== pickState.last[pickState.last.length - 1]);
    if (!l.length) return openPicker(null);
    // better rated films come up more often
    const w = l.map((m) => Math.pow(((m.info && m.info.imdb) || 6.5) / 5, 3));
    let r = Math.random() * w.reduce((a, b) => a + b, 0), i = 0;
    while (i < l.length - 1 && (r -= w[i]) > 0) i++;
    pickState.last.push(l[i].id);
    openPicker(l[i]);
  };
}

// ---------------- own collections ----------------
function openCollectionEditor(id) {
  const c = S.lib.collections.find((x) => x.id === id) || { name: '', items: [] };
  let items = [...c.items];
  const card = openModal(`<h2 id="mTitle">${id ? 'Edit collection' : 'New collection'}</h2>
    <label class="field"><span>Name</span><input type="text" id="cName" maxlength="60" value="${esc(c.name)}"></label>
    <h3>Films in it</h3><div id="cIn" class="sublist"></div>
    <label class="field"><span>Add a film</span><input type="text" id="cFind" placeholder="Type a title"></label><div id="cOut"></div>
    <div id="cMsg"></div><div class="row-btns" style="margin-top:18px"><button class="btn hot" id="cSave">Save</button>${id ? '<button class="btn line" id="cDel">Delete collection</button>' : ''}</div>`);
  const draw = () => {
    $('#cIn').innerHTML = items.map((x, i) => { const m = S.items.get(x); return m ? `<div class="subrow"><div>${esc(m.title)} <small>${m.year || ''}</small></div><button class="mini" data-up="${i}" ${i ? '' : 'disabled'}>Move up</button><button class="mini" data-rm="${i}">Remove</button></div>` : ''; }).join('') || '<div class="subrow">No films yet</div>';
    const n = $('#cFind').value.trim().toLowerCase();
    $('#cOut').innerHTML = n ? S.lib.movies.filter((m) => m.title.toLowerCase().includes(n) && !items.includes(m.id)).slice(0, 6).map((m) => `<button class="mini add" data-add="${m.id}">+ ${esc(m.title)} ${m.year || ''}</button>`).join('') || '<small>No match</small>' : '';
  };
  draw();
  $('#cFind').oninput = draw;
  card.querySelector('.s-body').onclick = (e) => {
    const b = e.target.closest('[data-up],[data-rm],[data-add]');
    if (!b) return;
    if (b.dataset.add) items.push(b.dataset.add);
    if (b.dataset.rm) items.splice(+b.dataset.rm, 1);
    if (b.dataset.up) { const i = +b.dataset.up; [items[i - 1], items[i]] = [items[i], items[i - 1]]; }
    draw();
  };
  const done = async (body, go) => {
    const r = await post('/api/collections', body);
    if (!r.ok) { $('#cMsg').innerHTML = `<p class="form-err">${esc((await r.json()).error)}</p>`; return; }
    S.lib.collections = await r.json(); closeModal();
    if (location.hash === go) redraw(); else location.hash = go;
  };
  $('#cSave').onclick = () => done({ id, name: $('#cName').value, items }, id ? '#/collection/' + id : '#/collections');
  if (id) $('#cDel').onclick = (e) => { if (e.target.dataset.sure) done({ id, remove: true }, '#/collections'); else { e.target.dataset.sure = 1; e.target.textContent = 'Really delete? The films stay.'; } };
}

// ---------------- fix a wrong match ----------------
function openInfoFix(id) {
  const x = itemOrSeries(id);
  openModal(`<h2 id="mTitle">Find the right title</h2><p class="lead">Search by name, or paste an IMDb link.</p>
    <form id="fForm" class="inline"><input type="text" id="fQ" value="${esc(x.title)}" aria-label="Title or IMDb link"><button class="btn hot">Search</button></form>
    <div id="fOut" class="matches"></div>${x.info ? '<button class="btn line" id="fNone">Remove the poster and story</button>' : ''}`);
  const apply = async (body, msg) => {
    $('#fOut').innerHTML = `<p class="form-ok">${msg}</p>`;
    const r = await post('/api/info/' + id, body);
    if (!r.ok) { $('#fOut').innerHTML = '<p class="form-err">That did not work. Check the internet connection and try again.</p>'; return; }
    INFO.delete(id); await loadLibrary(); closeModal(); redraw();
  };
  $('#fForm').onsubmit = async (e) => {
    e.preventDefault();
    $('#fOut').innerHTML = '<p class="form-ok">Searching…</p>';
    let l = [];
    try { l = await (await fetch('/api/info-search?q=' + encodeURIComponent($('#fQ').value))).json(); } catch {}
    if (!Array.isArray(l) || !l.length) { $('#fOut').innerHTML = '<p class="form-err">Nothing found. Try the original title or an IMDb link.</p>'; return; }
    $('#fOut').innerHTML = l.map((m, i) => `<button class="match" data-i="${i}">${m.poster ? `<img src="${esc(m.poster)}" alt="" onerror="this.remove()">` : ''}<span><strong>${esc(m.title)}</strong><small>${[m.year, m.type === 'series' ? 'Series' : 'Film'].filter(Boolean).join(' · ')}</small></span></button>`).join('');
    $('#fOut').onclick = (ev) => { const b = ev.target.closest('[data-i]'); if (b) apply(l[+b.dataset.i], 'Getting the poster, story and cast…'); };
  };
  const n = $('#fNone'); if (n) n.onclick = () => apply({ clear: true }, 'Removing…');
}

// ---------------- profiles ----------------
const cookieProfile = (id) => { document.cookie = `hc_profile=${id}; path=/; max-age=31536000; samesite=strict`; };
function paintProfile() {
  const b = $('#profileBtn'), p = S.lib && S.lib.profiles.find((x) => x.id === S.lib.profile);
  if (!p) return;
  b.textContent = p.name.trim()[0].toUpperCase(); b.style.background = p.color;
  b.title = 'Profile: ' + p.name; b.setAttribute('aria-label', 'Profile: ' + p.name);
}
function openProfiles() {
  const ps = S.lib.profiles;
  const card = openModal(`<h2 id="mTitle">Who is watching?</h2><p class="lead">Each profile has its own progress, list, ratings, notes and stats.</p>
    <div class="profiles">${ps.map((p) => `<div class="prof${p.id === S.lib.profile ? ' on' : ''}"><button data-prof="${p.id}" style="background:${esc(p.color)}" aria-label="Use ${esc(p.name)}">${esc(p.name.trim()[0].toUpperCase())}</button><strong>${esc(p.name)}</strong>
      ${remote() ? '' : `<span><button class="mini" data-ren="${p.id}">Rename</button>${p.id === 'main' ? '' : `<button class="mini" data-del="${p.id}">Remove</button>`}</span>`}</div>`).join('')}</div>
    ${remote() ? '' : `<form id="pForm" class="inline"${ps.length >= 6 ? ' hidden' : ''}><input type="text" id="pName" maxlength="24" placeholder="Name of a new profile" aria-label="Name"><button class="btn hot" id="pAdd">Add</button></form>`}<div id="pMsg"></div>`);
  let renaming = null;
  const send = async (body) => {
    const r = await post('/api/profiles', body), j = await r.json();
    if (!r.ok) { $('#pMsg').innerHTML = `<p class="form-err">${esc(j.error)}</p>`; return; }
    if (body.remove === S.lib.profile) cookieProfile('main');
    S.settings && (await loadSettings()); S.items.clear(); await loadLibrary(); paintProfile(); redraw(); openProfiles();
  };
  card.querySelector('.profiles').onclick = async (e) => {
    const b = e.target.closest('button'); if (!b) return;
    if (b.dataset.prof) { cookieProfile(b.dataset.prof); S.items.clear(); await loadLibrary(); paintProfile(); closeModal(); if ((location.hash || '#/') === '#/') redraw(); else location.hash = '#/'; }
    if (b.dataset.ren) { renaming = b.dataset.ren; const n = $('#pName'); if (n) { $('#pForm').hidden = false; n.value = ps.find((p) => p.id === renaming).name; n.focus(); n.select(); $('#pAdd').textContent = 'Rename'; } }
    if (b.dataset.del) { if (b.dataset.sure) send({ remove: b.dataset.del }); else { b.dataset.sure = 1; b.textContent = 'Really remove?'; } }
  };
  const f = $('#pForm'); if (f) f.onsubmit = (e) => { e.preventDefault(); send(renaming ? { id: renaming, name: $('#pName').value } : { name: $('#pName').value }); };
}

// ---------------- stats ----------------
const hrs = (s) => (s < 60 ? '0m' : human(s));
const gb = (b) => (b >= 1099511627776 ? (b / 1099511627776).toFixed(2) + ' TB' : b < 1e8 ? Math.round(b / 1048576) + ' MB' : (b / 1073741824).toFixed(b > 1e11 ? 0 : 1) + ' GB');
const niceDay = (k, o) => new Date(k + 'T12:00').toLocaleDateString('en-GB', o || { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' });
const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const tile = (n, l, sub) => `<div class="tile"><b>${n}</b><span>${l}</span>${sub ? `<small>${sub}</small>` : ''}</div>`;
function bars(list, fmtN) {
  if (!list.length) return '<p class="quiet">Nothing here yet.</p>';
  const max = Math.max(...list.map((x) => x.n), 1);
  return `<div class="hbars">${list.map((x) => `<div class="hb" data-tip="${esc(x.name)}: ${esc(fmtN ? fmtN(x.n) : x.n)}"><span>${x.href ? `<a href="${x.href}">${esc(x.name)}</a>` : esc(x.name)}</span><i><u style="width:${Math.max(x.n ? 2 : 0, (x.n / max) * 100)}%"></u></i><b>${esc(fmtN ? fmtN(x.n) : x.n)}</b></div>`).join('')}</div>`;
}
function monthChart(m, year) {
  const max = Math.max(...m, 3600);
  return `<div class="cols" role="img" aria-label="Hours watched each month of ${year}">${m.map((v, i) => `<div data-tip="${MON[i]} ${year}: ${hrs(v)}"><i style="height:${v ? Math.max(2, (v / max) * 100) : 0}%"></i><span>${MON[i][0]}</span></div>`).join('')}</div>`;
}
function calendar(days, today) {
  const end = new Date(today + 'T12:00'), start = new Date(end);
  start.setDate(start.getDate() - 364); start.setDate(start.getDate() - ((start.getDay() + 6) % 7));
  const key = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  let cells = '', months = '', col = 0, lastM = -1;
  for (const d = new Date(start); d <= end; d.setDate(d.getDate() + 1)) {
    const k = key(d), s = days[k] || 0, lv = s < 60 ? 0 : s < 1800 ? 1 : s < 5400 ? 2 : s < 10800 ? 3 : 4, row = (d.getDay() + 6) % 7;
    if (!row) { col++; if (d.getMonth() !== lastM) { months += `<span style="grid-column:${col}">${MON[d.getMonth()]}</span>`; lastM = d.getMonth(); } }
    cells += `<i class="l${lv}" data-tip="${niceDay(k)}: ${s < 60 ? 'nothing watched' : hrs(s)}"></i>`;
  }
  return `<div class="cal-wrap"><div class="cal-m">${months}</div><div class="cal">${cells}</div>
    <div class="cal-key">Less <i class="l0"></i><i class="l1"></i><i class="l2"></i><i class="l3"></i><i class="l4"></i> More</div></div>`;
}
const favBlock = (title, list) => `<div class="panel"><h3>${title}</h3>${bars(list.map((x) => ({ ...x, href: '#/search?q=' + encodeURIComponent(x.name) })), (n) => n + (n === 1 ? ' title' : ' titles'))}</div>`;
const plainFav = (title, list) => `<div class="panel"><h3>${title}</h3>${bars(list, (n) => n + (n === 1 ? ' title' : ' titles'))}</div>`;
function viewStats() {
  (async () => {
    const s = await (await fetch('/api/stats')).json(), box = $('#statsBox');
    if (!box) return;
    const p = (d) => (d.total ? Math.round((d.done / d.total) * 100) : 0), L = s.library, y = +s.today.slice(0, 4);
    box.innerHTML = `
      <p class="note-line">Watching time is counted from ${niceDay(new Date(s.since).toLocaleDateString('sv'), { day: 'numeric', month: 'long', year: 'numeric' })}. Earlier viewing was not recorded.</p>
      <div class="tiles">${tile(hrs(s.time.total), 'Watched in all')}${tile(hrs(s.time.week), 'This week')}${tile(hrs(s.time.month), 'This month')}${tile(hrs(s.time.year), 'This year')}
        ${tile(s.streak.now + (s.streak.now === 1 ? ' day' : ' days'), 'Current streak', 'Longest: ' + s.streak.best)}
        ${tile(p(L.movies) + '%', 'Films watched', `${L.movies.done} of ${L.movies.total}`)}${tile(p(L.episodes) + '%', 'Episodes watched', `${L.episodes.done} of ${L.episodes.total}`)}</div>
      <div class="panels"><div class="panel full"><h3>Every day of the past year</h3>${calendar(s.days, s.today)}</div>
        <div class="panel"><h3>Hours by month, ${y}</h3>${monthChart(s.months, y)}</div>
        <div class="panel"><h3>How far along each series is</h3>${L.series.length ? `<div class="hbars">${L.series.map((x) => `<div class="hb"><span><a href="#/series/${x.id}">${esc(x.title)}</a></span><i class="track"><u style="width:${(x.done / Math.max(1, x.total)) * 100}%"></u></i><b>${x.done} / ${x.total}</b></div>`).join('')}</div>` : '<p class="quiet">No series yet.</p>'}</div></div>
      <div class="section-head sh"><h2>Your favourites</h2><span class="count">from ${s.watchedTitles} title${s.watchedTitles === 1 ? '' : 's'} you watched</span></div>
      <div class="panels three">${plainFav('Genres', s.favourites.genres)}${favBlock('Directors', s.favourites.directors)}${favBlock('Actors', s.favourites.actors)}${plainFav('Countries', s.favourites.countries)}${plainFav('Decades', s.favourites.decades)}${plainFav('Languages', s.favourites.languages || [])}</div>
      <div class="section-head sh"><h2>Your files</h2></div>
      <div class="panels"><div class="panel"><h3>Disk space</h3>${s.storage.disks.map((d) => `<div class="disk"><div><strong>${esc(d.name)}</strong><span>${gb(d.free)} free of ${gb(d.total)}</span></div><i><u style="width:${(d.used / d.total) * 100}%"></u><em style="width:${((d.total - d.free - d.used) / d.total) * 100}%"></em></i><small>Videos here take ${gb(d.used)}. Grey is everything else on the disk.</small></div>`).join('')}</div>
        <div class="panel"><h3>Video quality</h3>${bars(s.storage.quality.map((q) => ({ name: q.name, n: q.n })), (n) => n + (n === 1 ? ' video' : ' videos'))}</div>
        <div class="panel"><h3>Biggest files</h3>${bars(s.storage.biggest.map((b) => ({ name: b.title, n: b.size })), gb)}</div>
        <div class="panel"><h3>Duplicates</h3>${s.storage.duplicates.length ? s.storage.duplicates.map((d) => `<div class="dup"><strong>${esc(d.title)}</strong>${d.files.map((f) => `<small>${esc(f.rel)}<b>${f.quality}, ${gb(f.size)}, ${esc(f.source)}</b></small>`).join('')}</div>`).join('') : '<p class="quiet">No film is stored twice.</p>'}</div></div>
      <div class="review-cta">${s.years.map((x) => `<a class="btn hot" href="#/review/${x}">${x} in review</a>`).join('')}</div>`;
  })().catch(() => { const b = $('#statsBox'); if (b) b.innerHTML = '<div class="empty"><strong>Stats could not be loaded</strong>Refresh the page to try again.</div>'; });
  return '<div class="page-head"><h1>Stats</h1></div><div id="statsBox"><p class="note-line">Counting…</p></div>';
}
function viewReview(year) {
  (async () => {
    const r = await (await fetch('/api/review/' + year)).json(), box = $('#revBox');
    if (!box) return;
    const fav = r.favourites, bg = r.top.find((t) => t.bg);
    if (!r.total && !r.movies && !r.episodes) { box.innerHTML = `<div class="empty"><strong>Nothing recorded for ${year}</strong>Watch something and it will show up here.</div>`; return; }
    const one = (l, t) => (l[0] ? `<div class="rv-card"><span>${t}</span><b>${esc(l[0].name)}</b><small>${l[0].n} title${l[0].n === 1 ? '' : 's'}</small></div>` : '');
    box.innerHTML = `<section class="hero title-hero"><div class="slide on">${bg ? `<img class="bg" src="${esc(bg.bg)}" alt="">` : ''}<div class="hero-body"><span class="eyebrow">Your year in films</span><h1>${year}</h1>
      <p class="rv-line">${r.total >= 60 ? `You watched for <b>${hrs(r.total)}</b>` : 'You finished'}${r.total >= 60 ? ' and finished' : ''} <b>${r.movies} film${r.movies === 1 ? '' : 's'}</b> and <b>${r.episodes} episode${r.episodes === 1 ? '' : 's'}</b>.</p></div></div></section>
      <p class="note-line">${new Date(r.since).getFullYear() === year ? `Hours are counted from ${niceDay(new Date(r.since).toLocaleDateString('sv'), { day: 'numeric', month: 'long' })}, the day recording began.` : ''}</p>
      <div class="rv">${one(fav.genres, 'Top genre')}${one(fav.directors, 'Top director')}${one(fav.actors, 'Top actor')}${one(fav.countries, 'Top country')}${one(fav.decades, 'Top decade')}
        ${r.longest ? `<div class="rv-card"><span>Biggest day</span><b>${niceDay(r.longest.day, { day: 'numeric', month: 'long' })}</b><small>${hrs(r.longest.sec)}</small></div>` : ''}
        ${r.activeDays ? `<div class="rv-card"><span>Longest streak</span><b>${r.streak} day${r.streak === 1 ? '' : 's'}</b><small>${r.activeDays} days with a film on</small></div>` : ''}</div>
      <div class="panels"><div class="panel"><h3>Most watched</h3>${bars(r.top.map((t) => ({ name: t.title, n: t.sec })), hrs)}</div><div class="panel"><h3>Hours by month</h3>${monthChart(r.months, year)}</div>
      ${r.rated.length ? `<div class="panel"><h3>Your highest ratings</h3>${bars(r.rated.map((t) => ({ name: t.title, n: t.r })), (n) => n + ' / 10')}</div>` : ''}</div>`;
  })().catch(() => {});
  return `<div id="revBox"><p class="note-line">Counting…</p></div>`;
}
// one tooltip for every chart
document.addEventListener('pointermove', (e) => {
  const t = document.getElementById('tip'), el = e.target.closest && e.target.closest('[data-tip]');
  if (!el) { t.hidden = true; return; }
  t.textContent = el.dataset.tip; t.hidden = false;
  t.style.left = Math.min(innerWidth - t.offsetWidth - 8, Math.max(8, e.clientX - t.offsetWidth / 2)) + 'px';
  t.style.top = Math.max(8, e.clientY - 42) + 'px';
});

// ---------------- library folders ----------------
function folderSettingsHtml() {
  const list = S.lib.folders || [];
  const rows = list.map((f) => `<div class="subrow"><div>${esc(f.name)}<small title="${esc(f.path)}">${f.type === 'docs' ? 'Documentaries' : 'Movies and series'} · ${esc(f.path)}</small></div>
    <span class="pill ${f.connected ? 'done' : ''}">${f.connected ? 'Connected' : 'Not plugged in'}</span><button class="mini" type="button" data-remove="${f.id}">Remove</button></div>`).join('');
  return `<h3>Your folders</h3>
    <p class="lead">Films in these folders show up by themselves. A folder on an external disk appears while the disk is plugged in. Your files are only read, never changed.</p>
    ${rows ? `<div class="sublist">${rows}</div>` : ''}
    <div class="row-btns"><button class="btn hot" type="button" data-add="movies">Add movie or series folder</button><button class="btn line" type="button" data-add="docs">Add documentary folder</button></div>
    <details class="typed"><summary>Type a path instead</summary>
      <form id="pathForm" class="inline"><input type="text" id="pathIn" placeholder="D:\\Movies" spellcheck="false" aria-label="Folder path">
        <select id="pathType" aria-label="Folder type"><option value="movies">Movies and series</option><option value="docs">Documentaries</option></select>
        <button class="btn line">Add</button></form></details>
    <div id="folderMsg" role="status"></div>`;
}
function wireFolderSettings() {
  const say = (text, bad) => { $('#folderMsg').innerHTML = text ? `<p class="${bad ? 'form-err' : 'form-ok'}">${esc(text)}</p>` : ''; };
  const change = async (body, done) => {
    const r = await post('/api/folders', body), j = await r.json();
    if (!r.ok) return say(j.error, true);
    await loadLibrary();
    await openSettings();
    say(done);
    redraw();
  };
  const added = 'Folder added. Reading your films can take a few minutes the first time.';
  document.querySelectorAll('[data-add]').forEach((b) => { b.onclick = async () => {
    say('Choose the folder in the window that just opened. If you do not see it, check the taskbar.');
    b.disabled = true;
    const r = await post('/api/pick-folder', {}), j = await r.json();
    b.disabled = false;
    if (!r.ok) return say(j.error, true);
    if (!j.path) return say('');
    change({ path: j.path, type: b.dataset.add }, added);
  }; });
  document.querySelectorAll('[data-remove]').forEach((b) => { b.onclick = () => change({ remove: b.dataset.remove }, 'Folder removed from the library. The files are still on your disk.'); });
  $('#pathForm').onsubmit = (e) => { e.preventDefault(); change({ path: $('#pathIn').value, type: $('#pathType').value }, added); };
}

// ---------------- extra settings ----------------
function extraSettingsHtml(s) {
  const l = s.lan || {};
  return `<h3>Watch on a phone or TV</h3>
    <p class="lead">Devices on your Wi-Fi can open Local Media Streaming in a browser after typing a PIN. This PC must be on.</p>
    <form id="lanForm" class="inline"><input type="password" id="lanPin" inputmode="numeric" maxlength="8" autocomplete="new-password" placeholder="${l.hasPin ? 'New PIN (optional)' : 'Choose a PIN, 4 to 8 digits'}" aria-label="PIN">
      <button class="btn ${l.on ? 'line' : 'hot'}">${l.on ? 'Change PIN' : 'Turn on'}</button>${l.on ? '<button class="btn line" type="button" id="lanOff">Turn off</button>' : ''}</form>
    <div id="lanMsg">${l.running ? `<p class="form-ok">On. Open this on the phone or TV: ${l.urls.map((u) => `<b class="url">${esc(u)}</b>`).join(' or ') || 'no Wi-Fi address found'}</p><p class="lead">If it does not open, Windows Firewall is asking about Node.js: allow it on private networks.</p>` : l.error ? `<p class="form-err">${esc(l.error)}</p>` : ''}</div>
    <h3>Extras</h3>
    <label class="check"><input type="checkbox" data-opt="onlineInfo" ${s.onlineInfo ? 'checked' : ''}> Look up posters, stories and cast online (only the title and year are sent)</label>
    <label class="check"><input type="checkbox" id="clipOpt" ${localStorage.getItem('hc.clips') === 'off' ? '' : 'checked'}> Play a silent clip when the mouse rests on a film</label>`;
}
function wireExtraSettings() {
  document.querySelectorAll('[data-opt]').forEach((c) => { c.onchange = () => post('/api/options', { [c.dataset.opt]: c.checked }); });
  $('#clipOpt').onchange = (e) => localStorage.setItem('hc.clips', e.target.checked ? 'on' : 'off');
  const send = async (body) => {
    const r = await post('/api/lan', body), j = await r.json();
    if (!r.ok) { $('#lanMsg').innerHTML = `<p class="form-err">${esc(j.error)}</p>`; return; }
    openSettings();
  };
  $('#lanForm').onsubmit = (e) => { e.preventDefault(); send({ on: true, pin: $('#lanPin').value.trim() }); };
  const off = $('#lanOff'); if (off) off.onclick = () => send({ on: false });
}
