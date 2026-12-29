// Numbers for the Stats page and Year in Review.
'use strict';
const fsp = require('fs').promises;

module.exports = function Stats({ info, dayKey }) {
  const sum = (o) => Object.values(o || {}).reduce((a, b) => a + b, 0);
  const norm = (s) => String(s || '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
  const quality = (it) => (it.height >= 2000 || it.width >= 3800 ? '4K' : it.height >= 790 || it.width >= 1800 ? '1080p' : it.height >= 520 || it.width >= 1200 ? '720p' : 'SD');
  const back = (d, n) => { const x = new Date(d); x.setDate(x.getDate() - n); return x; };

  function streaks(days) {
    const ok = (k) => sum(days[k]) >= 300; // a day counts from five minutes
    const keys = Object.keys(days).filter(ok).sort();
    let best = 0, run = 0, prev = null;
    for (const k of keys) {
      run = prev && dayKey(back(k + 'T12:00', 1)) === prev ? run + 1 : 1;
      best = Math.max(best, run); prev = k;
    }
    let now = 0, d = new Date();
    if (!ok(dayKey(d))) d = back(d, 1);
    while (ok(dayKey(d))) { now++; d = back(d, 1); }
    return { now, best };
  }
  // count each film once and each series once
  function groups(ids, titleOf) {
    const g = new Map();
    for (const id of ids) {
      const t = titleOf(id);
      if (!t) continue;
      const key = t.kind === 'movie' ? id : t.seriesId;
      if (key && !g.has(key)) g.set(key, { key, title: t.kind === 'movie' ? t.title : t.seriesTitle, year: t.year });
    }
    return [...g.values()];
  }
  function favourites(list) {
    const tally = { genres: {}, directors: {}, actors: {}, countries: {}, decades: {}, languages: {} };
    const add = (k, v) => { if (v) tally[k][v] = (tally[k][v] || 0) + 1; };
    for (const t of list) {
      const i = info.brief(t.key);
      const y = (i && i.year) || t.year;
      if (y) add('decades', Math.floor(y / 10) * 10 + 's');
      if (!i) continue;
      i.genres.forEach((x) => add('genres', x)); i.directors.forEach((x) => add('directors', x));
      i.cast.slice(0, 6).forEach((x) => add('actors', x)); i.countries.forEach((x) => add('countries', x)); (i.langs || []).forEach((x) => add('languages', x));
    }
    const top = (o) => Object.entries(o).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, 6).map(([name, n]) => ({ name, n }));
    return Object.fromEntries(Object.entries(tally).map(([k, o]) => [k, top(o)]));
  }

  async function overview(lib, s, roots) {
    const { days, finished, titles, since } = s.history;
    const titleOf = (id) => lib.items.get(id) || titles[id];
    const now = new Date(), today = dayKey(now), y = now.getFullYear();
    const monday = dayKey(back(now, (now.getDay() + 6) % 7));
    const total = (test) => Object.entries(days).reduce((a, [k, v]) => a + (test(k) ? sum(v) : 0), 0);
    const seen = new Set([...Object.entries(s.progress).filter(([, p]) => p.finished || p.position >= 600).map(([id]) => id), ...finished.map((f) => f.id)]);
    const items = [...lib.items.values()];
    const isDone = (id) => !!(s.progress[id] && s.progress[id].finished);
    const eps = items.filter((i) => i.kind === 'episode');

    const byQ = {}, bySrc = {};
    for (const i of items) {
      const q = quality(i), src = i.source || 'This PC';
      (byQ[q] = byQ[q] || { n: 0, size: 0 }).n++; byQ[q].size += i.size;
      (bySrc[src] = bySrc[src] || { n: 0, size: 0 }).n++; bySrc[src].size += i.size;
    }
    const disks = [];
    for (const r of roots) {
      try { const f = await fsp.statfs(r.root); disks.push({ name: r.name, total: f.blocks * f.bsize, free: f.bavail * f.bsize, used: (bySrc[r.name] || { size: 0 }).size }); } catch {}
    }
    const dup = new Map();
    for (const i of items) {
      if (i.kind === 'extra') continue;
      const b = info.brief(i.id);
      const key = i.kind === 'episode' ? `${norm(i.seriesTitle)}|${i.season}|${i.episode}` : b ? b.tt : norm(i.title) + (i.year || '');
      if (!dup.has(key)) dup.set(key, []);
      dup.get(key).push(i);
    }
    const duplicates = [...dup.values()].filter((l) => l.length > 1).map((l) => ({
      title: l[0].kind === 'episode' ? `${l[0].seriesTitle} S${l[0].season} E${l[0].episode}` : l[0].title,
      files: l.map((i) => ({ rel: i.rel.replace(/^drive:[^/]+\//, ''), size: i.size, quality: quality(i), source: i.source || 'This PC' })).sort((a, b) => b.size - a.size),
    }));

    return {
      since, today,
      time: { total: total(() => true), today: sum(days[today]), week: total((k) => k >= monday), month: total((k) => k.startsWith(today.slice(0, 7))), year: total((k) => k.startsWith(String(y))) },
      days: Object.fromEntries(Object.entries(days).map(([k, v]) => [k, Math.round(sum(v))])),
      months: Array.from({ length: 12 }, (_, m) => Math.round(total((k) => k.startsWith(`${y}-${String(m + 1).padStart(2, '0')}`)))),
      streak: streaks(days),
      favourites: favourites(groups(seen, titleOf)), watchedTitles: groups(seen, titleOf).length,
      library: {
        movies: { done: lib.movies.filter(isDone).length, total: lib.movies.length },
        episodes: { done: eps.filter((e) => isDone(e.id)).length, total: eps.length },
        series: lib.series.map((x) => { const f = x.seasons.flatMap((z) => z.episodes); return { id: x.id, title: x.title, done: f.filter(isDone).length, total: f.length }; }).sort((a, b) => b.done / b.total - a.done / a.total),
      },
      storage: { quality: ['4K', '1080p', '720p', 'SD'].filter((q) => byQ[q]).map((q) => ({ name: q, ...byQ[q] })), disks, duplicates, biggest: items.sort((a, b) => b.size - a.size).slice(0, 5).map((i) => ({ title: i.kind === 'movie' ? i.title : `${i.seriesTitle}: ${i.title}`, size: i.size })) },
      years: [...new Set([y, ...Object.keys(days).map((k) => +k.slice(0, 4))])].sort((a, b) => b - a),
    };
  }

  function review(lib, s, year) {
    const { finished, titles, since } = s.history;
    const titleOf = (id) => lib.items.get(id) || titles[id];
    const days = Object.fromEntries(Object.entries(s.history.days).filter(([k]) => k.startsWith(String(year))));
    const inYear = (t) => new Date(t).getFullYear() === year;
    const done = finished.filter((f) => inYear(f.at));
    // things finished before the log existed still have a date in the progress list
    for (const [id, p] of Object.entries(s.progress)) if (p.finished && inYear(p.updated) && !done.some((f) => f.id === id)) done.push({ id, at: p.updated });
    const time = {};
    for (const d of Object.values(days)) for (const [id, sec] of Object.entries(d)) time[id] = (time[id] || 0) + sec;
    const per = {};
    for (const [id, sec] of Object.entries(time)) {
      const t = titleOf(id); if (!t) continue;
      const key = t.kind === 'movie' ? id : t.seriesId;
      (per[key] = per[key] || { key, title: t.kind === 'movie' ? t.title : t.seriesTitle, sec: 0 }).sec += sec;
    }
    const long = Object.entries(days).map(([day, v]) => ({ day, sec: sum(v) })).sort((a, b) => b.sec - a.sec)[0] || null;
    const ids = new Set([...done.map((f) => f.id), ...Object.keys(time).filter((id) => time[id] >= 600)]);
    const rated = Object.entries(s.user.ratings).map(([id, r]) => { const x = lib.series.find((z) => z.id === id) || titleOf(id); return x && { id, title: x.title, r: r.n, at: r.at }; }).filter((x) => x && inYear(x.at)).sort((a, b) => b.r - a.r).slice(0, 5);
    const kinds = done.map((f) => titleOf(f.id)).filter(Boolean);
    return {
      year, since, total: sum(Object.fromEntries(Object.entries(days).map(([k, v]) => [k, sum(v)]))),
      movies: new Set(kinds.filter((t) => t.kind === 'movie').map((t) => t.title)).size, episodes: kinds.filter((t) => t.kind === 'episode').length,
      activeDays: Object.values(days).filter((v) => sum(v) >= 300).length, streak: streaks(days).best, longest: long,
      top: Object.values(per).sort((a, b) => b.sec - a.sec).slice(0, 5).map((x) => ({ ...x, poster: (info.brief(x.key) || {}).poster || null, bg: (info.brief(x.key) || {}).bg || null })),
      favourites: favourites(groups(ids, titleOf)), rated,
      months: Array.from({ length: 12 }, (_, m) => Math.round(Object.entries(days).filter(([k]) => +k.slice(5, 7) === m + 1).reduce((a, [, v]) => a + sum(v), 0))),
    };
  }
  return { overview, review };
};
