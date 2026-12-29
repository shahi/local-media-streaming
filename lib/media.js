// Small helpers made from the films themselves: seek-bar pictures, hover clips, and finding the intro of a series.
'use strict';
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');

module.exports = function Media({ CACHE_DIR, DATA_DIR, readJsonSync, saveJson, run, limiter, FFMPEG, getEncoder }) {
  const FRAMES = path.join(CACHE_DIR, 'frames');
  const CLIPS = path.join(CACHE_DIR, 'clips');
  for (const d of [FRAMES, CLIPS]) fs.mkdirSync(d, { recursive: true });
  const frameLimit = limiter(3), clipLimit = limiter(1), fpLimit = limiter(1);
  const exists = (f) => fsp.access(f).then(() => true, () => false);
  const running = new Map();
  const once = (key, fn) => { if (!running.has(key)) running.set(key, fn().finally(() => running.delete(key))); return running.get(key); };

  // one picture for every 10 seconds, made only when the pointer asks for it
  function frame(it, t, gone) {
    t = Math.max(0, Math.min(Math.floor((it.duration || 0) - 2), Math.round(t / 10) * 10));
    const dir = path.join(FRAMES, it.id), out = path.join(dir, t + '.jpg');
    return once(out, async () => {
      if (await exists(out)) return out;
      return frameLimit(async () => {
        if (gone()) return null;
        await fsp.mkdir(dir, { recursive: true });
        const tmp = out.replace(/\.jpg$/, '.tmp.jpg');
        await run(FFMPEG, ['-v', 'error', '-skip_frame', 'nokey', '-ss', String(t), '-i', it.file, '-map', '0:v:0', '-frames:v', '1', '-vf', 'scale=240:-2', '-q:v', '5', '-y', tmp]);
        await fsp.rename(tmp, out);
        return out;
      });
    });
  }

  // a 12 second silent clip, from the first fifth of the film so it gives nothing away
  function clip(it, gone) {
    const out = path.join(CLIPS, it.id + '.mp4');
    return once(out, async () => {
      if (await exists(out)) return out;
      return clipLimit(async () => {
        if (gone()) return null;
        const enc = await getEncoder();
        const tmp = out + '.tmp.mp4';
        const smaller = enc.name === 'h264_nvenc' ? ['-cq', '29'] : enc.name === 'libx264' ? ['-crf', '27'] : [];
        await run(FFMPEG, ['-v', 'error', '-ss', (it.duration * 0.18).toFixed(1), '-i', it.file, '-t', '12', '-map', '0:v:0', '-an', '-sn', '-vf', 'scale=480:-2', '-pix_fmt', 'yuv420p', ...enc.args, ...smaller, '-movflags', '+faststart', '-y', tmp]);
        await fsp.rename(tmp, out);
        return out;
      });
    });
  }

  // ---------- intro finder ----------
  // Two episodes of one season share the same title music. Compare audio fingerprints and take the longest common part.
  const INTROS = path.join(DATA_DIR, 'intros.json');
  const intros = readJsonSync(INTROS, {});
  const prints = new Map();
  const SPAN = 600;
  function print(it) {
    return fpLimit(async () => {
      if (prints.has(it.id)) return prints.get(it.id);
      const len = Math.min(SPAN, it.duration * 0.4);
      const buf = await run(FFMPEG, ['-v', 'error', '-t', len.toFixed(0), '-i', it.file, '-map', '0:a:0', '-ac', '1', '-ar', '16000', '-f', 'chromaprint', '-fp_format', 'raw', 'pipe:1']);
      const n = Math.floor(buf.length / 4), a = new Int32Array(n);
      for (let i = 0; i < n; i++) a[i] = buf.readInt32LE(i * 4);
      const r = { a, step: len / Math.max(1, n) };
      prints.set(it.id, r);
      if (prints.size > 12) prints.delete(prints.keys().next().value);
      return r;
    });
  }
  const bits = (x) => { x -= (x >>> 1) & 0x55555555; x = (x & 0x33333333) + ((x >>> 2) & 0x33333333); return (((x + (x >>> 4)) & 0x0f0f0f0f) * 0x01010101) >>> 24; };
  function common(A, B) {
    const { a, step } = A, b = B.a, gap = Math.round(2 / step);
    let best = { len: 0 };
    for (let s = -b.length + 100; s < a.length - 100; s++) {
      let start = -1, last = -1, hits = 0;
      const end = () => { if (start >= 0) { const len = last - start; if (len > best.len && hits > len * 0.6) best = { len, i: start, j: start - s }; } start = -1; hits = 0; };
      for (let i = Math.max(0, s), stop = Math.min(a.length, b.length + s); i < stop; i++) {
        if (bits(a[i] ^ b[i - s]) <= 6) { if (start < 0) start = i; last = i; hits++; }
        else if (start >= 0 && i - last > gap) end();
      }
      end();
    }
    const sec = best.len * step;
    if (sec < 12 || sec > 150) return null;
    // silence matches silence: ask for real variety in the sound
    const uniq = new Set(a.subarray(best.i, best.i + best.len)).size;
    if (uniq < best.len * 0.25) return null;
    return { a: { start: best.i * step, end: (best.i + best.len) * step }, b: { start: best.j * step, end: (best.j + best.len) * step } };
  }
  const tidy = (x) => ({ start: Math.round(x.start * 10) / 10, end: Math.round(x.end * 10) / 10 });
  function intro(it, neighbours) {
    if (it.id in intros) return Promise.resolve(intros[it.id]);
    return once('intro' + it.id, async () => {
      let failed = false;
      for (const n of neighbours) {
        try {
          const [A, B] = [await print(it), await print(n)];
          const r = common(A, B);
          if (r) { intros[it.id] = tidy(r.a); if (!intros[n.id]) intros[n.id] = tidy(r.b); break; }
        } catch { failed = true; }
      }
      if (!(it.id in intros)) { if (failed || !neighbours.length) return null; intros[it.id] = null; }
      saveJson(INTROS, intros);
      return intros[it.id];
    });
  }
  return { frame, clip, intro };
};
