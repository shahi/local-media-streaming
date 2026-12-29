// The folders that make up the library. They are chosen in Settings and saved in data/folders.json.
// Each folder is remembered by the serial number of its disk, so a changed drive letter is fine
// and a folder on an external disk shows up only while that disk is plugged in.
'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { execFile } = require('child_process');

const PICKER = [
  'Add-Type -AssemblyName System.Windows.Forms',
  '$d = New-Object System.Windows.Forms.FolderBrowserDialog',
  "$d.Description = 'Choose a folder with your films'",
  '$d.ShowNewFolderButton = $false',
  '$o = New-Object System.Windows.Forms.Form -Property @{ TopMost = $true; ShowInTaskbar = $false }',
  "if ($d.ShowDialog($o) -eq 'OK') { [Console]::OutputEncoding = [Text.Encoding]::UTF8; [Console]::Write($d.SelectedPath) }",
].join('; ');

module.exports = function Folders({ DATA_DIR, readJsonSync, saveJson, videoExt, onChange, onFiles, broadcast }) {
  const FILE = path.join(DATA_DIR, 'folders.json');
  let defs = readJsonSync(FILE, []);      // [{ id, name, type, serial, rel, letter }]
  const letterSerial = new Map();         // 'E' -> 'A1B2-C3D4'
  let mountedNow = [];                    // [{ id, name, letter, folder, root }]
  let watchers = [];
  let checkedAt = 0;
  let picking = null;

  const volSerial = (letter) => new Promise((resolve) => {
    execFile('cmd', ['/c', 'vol', letter + ':'], { timeout: 4000, windowsHide: true }, (err, out) => {
      const m = String(out || '').match(/([0-9A-F]{4}-[0-9A-F]{4})/i);
      resolve(m ? m[1].toUpperCase() : null);
    });
  });
  const isDir = (p) => { try { return fs.statSync(p).isDirectory(); } catch { return false; } };

  // Where the folder is right now, or null while its disk is away.
  function locate(d) {
    let letter = d.letter;
    if (d.serial) {
      const hits = [...letterSerial].filter(([, s]) => s === d.serial).map(([l]) => l);
      letter = hits.includes(d.letter) ? d.letter : hits[0];
    }
    if (!letter) return null;
    const root = path.join(letter + ':\\', d.rel);
    return isDir(root) ? { letter, root } : null;
  }

  function watch(root) {
    try {
      const w = fs.watch(root, { recursive: true }, (ev, name) => {
        const ext = path.extname(String(name || '')).toLowerCase();
        if (!name || !ext || videoExt.has(ext) || ext === '.srt' || ext === '.vtt') onFiles();
      });
      w.on('error', () => { onFiles(500); poll(); });
      watchers.push(w);
    } catch {}
  }

  async function poll(announce = true) {
    // read serials again now and then, in case a different disk took the same letter
    if (Date.now() - checkedAt > 60000) { letterSerial.clear(); checkedAt = Date.now(); }
    if (defs.length) {
      const wanted = new Set(defs.map((d) => d.serial));
      const present = [...'ABCDEFGHIJKLMNOPQRSTUVWXYZ'].filter((l) => { try { return fs.existsSync(l + ':\\'); } catch { return false; } });
      for (const l of [...letterSerial.keys()]) if (!present.includes(l)) letterSerial.delete(l);
      for (const l of present) if (wanted.size && !letterSerial.has(l)) letterSerial.set(l, await volSerial(l));
    }
    const next = [];
    for (const d of defs) {
      const at = locate(d);
      if (at) next.push({ id: d.id, name: d.name, letter: at.letter, folder: d, root: at.root });
    }
    const key = (list) => list.map((m) => m.id + m.root + m.folder.type).join('|');
    if (key(next) === key(mountedNow)) return;
    const was = mountedNow, known = new Set(defs.map((d) => d.id));
    mountedNow = next;
    for (const w of watchers) try { w.close(); } catch {}
    watchers = [];
    for (const m of mountedNow) watch(m.root);
    if (announce) {
      for (const m of next) if (!was.some((x) => x.id === m.id)) broadcast('drive', { name: m.name, connected: true });
      for (const m of was) if (known.has(m.id) && !next.some((x) => x.id === m.id)) broadcast('drive', { name: m.name, connected: false });
    }
    onChange();
  }

  async function add(input, type) {
    const text = String(input || '').trim().replace(/^"|"$/g, '');
    if (!/^[a-z]:([\\/]|$)/i.test(text)) throw new Error('Use a folder on a drive letter, such as D:\\Movies. For a network share, map it to a drive letter first.');
    const full = path.resolve(text.length === 2 ? text + '\\' : text);
    if (!isDir(full)) throw new Error('That folder was not found.');
    const letter = full[0].toUpperCase();
    const rel = full.slice(3).replace(/[\\/]+$/, '');
    const system = (process.env.SystemDrive || 'C:')[0].toUpperCase();
    if (letter === system && (!rel || /^(windows|program files|program files \(x86\)|programdata)(\\|$)/i.test(rel) || /^users(\\[^\\]+)?$/i.test(rel))) {
      throw new Error('That folder is too large or belongs to Windows. Choose the folder that holds your films.');
    }
    const serial = await volSerial(letter);
    const inside = (a, b) => !b || a.toLowerCase() === b.toLowerCase() || a.toLowerCase().startsWith(b.toLowerCase() + '\\');
    for (const d of defs) {
      const same = d.serial ? d.serial === serial : d.letter === letter;
      if (same && (inside(rel, d.rel) || inside(d.rel, rel))) throw new Error('That folder overlaps one that is already in the library: ' + d.name);
    }
    // the same folder gets the same id if it is removed and added again, so watch progress returns
    const id = 'f' + crypto.createHash('sha1').update((serial || letter) + '|' + rel.toLowerCase()).digest('hex').slice(0, 10);
    defs.push({ id, name: path.basename(rel) || `Drive ${letter}:`, type: type === 'docs' ? 'docs' : 'movies', serial, rel, letter });
    saveJson(FILE, defs);
    if (serial) letterSerial.set(letter, serial);
    await poll(false);
  }

  async function remove(id) {
    defs = defs.filter((d) => d.id !== id);
    saveJson(FILE, defs);
    await poll(false);
  }

  // Opens the normal Windows "choose a folder" window on this PC.
  function pick() {
    if (!picking) {
      picking = new Promise((resolve, reject) => {
        execFile('powershell', ['-NoProfile', '-STA', '-Command', PICKER], { encoding: 'utf8', timeout: 10 * 60e3 },
          (err, out) => (err ? reject(err) : resolve(String(out || '').trim())));
      }).finally(() => { picking = null; });
    }
    return picking;
  }

  return {
    add, remove, pick, poll,
    start: () => { setInterval(() => poll().catch((e) => console.error('[folders]', e)), 4000); return poll(false); },
    mounted: () => mountedNow,
    list: () => defs.map((d) => {
      const m = mountedNow.find((x) => x.id === d.id);
      return { id: d.id, name: d.name, type: d.type, path: (m ? m.letter : d.letter) + ':\\' + d.rel, connected: !!m };
    }),
  };
};
