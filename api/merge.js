// دمج الستوريات في فيديو واحد
// GET /m/<الحساب>/<قائمة مضغوطة base64>.mp4   (القائمة: [{u,t,i}] نفس ترتيب المنصة)
//   &d=3  مدة الصورة بالثواني
// - كل الملفات مقاطع بنفس الترميز بالضبط ← نسخ مباشر (stream copy) بدون أي فقد
// - غير كذا ← كل جزء ينضبط على 1080×1920 / 30fps / H.264 CRF 16 / AAC 256k ثم ندمج نسخ
// - لو فشل ملف نكمل بالباقي، واسم الملف يقول كم انضاف من كم (مثل @x_9of10.mp4)
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const zlib = require('zlib');
const M = require('./media.js');
const H = M._h;

let FF = 'ffmpeg';
try { const p = require('ffmpeg-static'); if (p && fs.existsSync(p)) FF = p; } catch (e) {}

const W = 1080, HGT = 1920, FPS = 30;
const MAX_ITEMS = 200;         // عدد الملفات (الرابط يبقى تحت ~12KB لين 200 عنصر)
const MAX_SECONDS = 180;       // للمسار القديم (دمج داخل سيرفر واحد) بس
// الحد الفعلي هو حجم الناتج: /tmp في Vercel 512MB والملف النهائي لازم يتسع فيه (الأجزاء نفسها بالذاكرة)
const MAX_OUT = 450 * 1048576;
const SEG_INFLIGHT = 24;       // كم جزء يتجهّز بنفس اللحظة (4 لكل دالة) عشان الطلبات ما تتكدّس وتطوف الوقت
const PHOTO_SECS = 3;

function run(args, { timeoutMs = 280000 } = {}) {
  return new Promise((resolve) => {
    const p = spawn(FF, ['-hide_banner', '-nostdin', ...args]);
    let err = '';
    p.stderr.on('data', d => { err += d; if (err.length > 200000) err = err.slice(-100000); });
    const t = setTimeout(() => { try { p.kill('SIGKILL'); } catch (e) {} }, timeoutMs);
    p.on('close', code => { clearTimeout(t); resolve({ code, err }); });
    p.on('error', e => { clearTimeout(t); resolve({ code: -1, err: String(e) }); });
  });
}

// معلومات الملف من رسائل ffmpeg (بدون ffprobe)
async function probe(file) {
  const { err } = await run(['-i', file]);
  const v = err.match(/Stream #\d+:\d+[^:]*: Video: (\w+)[^\n]*?(\d{2,5})x(\d{2,5})[^\n]*/);
  const a = err.match(/Stream #\d+:\d+[^:]*: Audio: (\w+)[^\n]*?(\d+) Hz, ([\w.]+)/);
  const fps = v && (v[0].match(/([\d.]+) fps/) || [])[1];
  const d = err.match(/Duration: (\d+):(\d+):([\d.]+)/);
  return {
    video: v ? { codec: v[1], w: +v[2], h: +v[3], fps: fps ? +fps : 0, pix: (v[0].match(/yuv\w+|rgb\w+|nv12/) || [''])[0], line: v[0] } : null,
    audio: a ? { codec: a[1], rate: +a[2], layout: a[3] } : null,
    dur: d ? (+d[1]) * 3600 + (+d[2]) * 60 + parseFloat(d[3]) : 0,
    rotated: /rotation of -?(90|270)/.test(err) || /rotate\s*:\s*(90|270)/.test(err)
  };
}

// يطلّع إعدادات الترميز (avcC/hvcC و esds) من ملف mp4 عشان نعرف هل النسخ المباشر آمن
function codecSig(buf) {
  const find = (start, end, want, depth) => {
    let i = start;
    while (i + 8 <= end) {
      let size = buf.readUInt32BE(i); const type = buf.toString('latin1', i + 4, i + 8); let hdr = 8;
      if (size === 1) { size = Number(buf.readBigUInt64BE(i + 8)); hdr = 16; } else if (size === 0) size = end - i;
      if (size < hdr || i + size > end) return null;
      if (type === want) return buf.subarray(i, i + size);
      if (['moov', 'trak', 'mdia', 'minf', 'stbl'].includes(type) && depth < 6) { const r = find(i + hdr, i + size, want, depth + 1); if (r) return r; }
      if (type === 'stsd') { const r = find(i + hdr + 8, i + size, want, depth + 1); if (r) return r; }
      if (['avc1', 'hvc1', 'hev1', 'mp4a'].includes(type)) { const off = type === 'mp4a' ? 36 : 86; const r = find(i + off, i + size, want, depth + 1); if (r) return r; }
      i += size;
    }
    return null;
  };
  try {
    const v = find(0, buf.length, 'avcC', 0) || find(0, buf.length, 'hvcC', 0);
    const a = find(0, buf.length, 'esds', 0);
    // من esds ناخذ AudioSpecificConfig بس (وسم 0x05)؛ حقول البت ريت تختلف وما تأثر على التشغيل
    let asc = null;
    if (a) { for (let i = 12; i < a.length - 2; i++) { if (a[i] !== 0x05) continue; let j = i + 1, len = 0, n = 0; while (n < 4 && j < a.length) { const c = a[j++]; len = (len << 7) | (c & 0x7F); n++; if (!(c & 0x80)) break; } if (len > 0 && len < 64 && j + len <= a.length) { asc = a.subarray(j, j + len); } } }
    return (v ? v.subarray(8).toString('base64') : 'nov') + '|' + (asc ? asc.toString('base64') : a ? 'esds?' : 'noa');
  } catch (e) { return 'x' + Math.random(); }
}

const VF = `scale=${W}:${HGT}:force_original_aspect_ratio=decrease:flags=lanczos,pad=${W}:${HGT}:(ow-iw)/2:(oh-ih)/2:color=black,setsar=1,format=yuv420p`;
const VENC = ['-c:v', 'libx264', '-preset', process.env.MERGE_PRESET || 'veryfast', '-crf', process.env.MERGE_CRF || '16',
  '-maxrate', '12M', '-bufsize', '24M', '-profile:v', 'high', '-level:v', '4.2', '-pix_fmt', 'yuv420p', '-r', String(FPS), '-g', String(FPS * 2), '-bf', '2'];
const AENC = ['-c:a', 'aac', '-b:a', '256k', '-ar', '48000', '-ac', '2'];

async function normalize(item, out) {
  if (item.t === 'photo') {
    const secs = item.secs || PHOTO_SECS;
    // نجهّز الصورة مرة وحدة على الإطار (بدل ما ينعاد التحجيم لكل فريم)
    const fit = item.file + '.fit.png';
    const pr = await run(['-y', '-i', item.file, '-vf', VF.replace(',format=yuv420p', ''), '-frames:v', '1', fit]);
    const src = pr.code === 0 && fs.existsSync(fit) ? fit : item.file;
    return run(['-y', '-loop', '1', '-framerate', String(FPS), '-t', String(secs), '-i', src,
      '-f', 'lavfi', '-t', String(secs), '-i', 'anullsrc=r=48000:cl=stereo',
      '-map', '0:v', '-map', '1:a', '-vf', VF, ...VENC, '-tune', 'stillimage', ...AENC, '-shortest', '-movflags', '+faststart', out]);
  }
  const hasA = !!(item.info && item.info.audio);
  const args = ['-y', '-i', item.file];
  if (!hasA) args.push('-f', 'lavfi', '-i', 'anullsrc=r=48000:cl=stereo');
  args.push('-map', '0:v:0', '-map', hasA ? '0:a:0' : '1:a', '-vf', VF + `,fps=${FPS}`, ...VENC);
  if (hasA) args.push('-af', 'aresample=async=1:first_pts=0,apad');
  args.push(...AENC, '-shortest', '-movflags', '+faststart', out);
  return run(args);
}

// ترميز واحد بس بكل سيرفر بنفس الوقت (x264 ياخذ كل الأنوية؛ أكثر من كذا يتزاحمون ويبطّي الكل)
let encQ = Promise.resolve();
const encLock = fn => { const p = encQ.then(fn, fn); encQ = p.catch(() => {}); return p; };
// دوال منفصلة للأجزاء (api/s0..s5) عشان كل وحدة تشتغل على سيرفر مستقل بدل ما تتكدّس كلها على سيرفر واحد
const SEG_FNS = 6;

// الأجزاء تبقى في الذاكرة ونقدّمها لـ ffmpeg من سيرفر محلي (مساحة /tmp بس 512MB: الأجزاء + الناتج ما يتسعون)
function serveBufs(bufs) {
  const http = require('http');
  return new Promise((ok, bad) => {
    const srv = http.createServer((rq, rs) => {
      const b = bufs[+((rq.url.match(/\/(\d+)\.mp4/) || [])[1])];
      if (!b) { rs.statusCode = 404; return rs.end(); }
      const m = /bytes=(\d+)-(\d*)/.exec(rq.headers.range || ''); let s = 0, e = b.length - 1;
      if (m) { s = +m[1]; if (m[2]) e = Math.min(+m[2], e); rs.statusCode = 206; rs.setHeader('Content-Range', `bytes ${s}-${e}/${b.length}`); } else rs.statusCode = 200;
      rs.setHeader('Accept-Ranges', 'bytes'); rs.setHeader('Content-Type', 'video/mp4'); rs.setHeader('Content-Length', String(Math.max(0, e - s + 1)));
      rs.end(b.subarray(s, e + 1));
    });
    srv.on('error', bad); srv.listen(0, '127.0.0.1', () => ok(srv));
  });
}

async function pool(n, jobs) {
  const res = new Array(jobs.length); let k = 0;
  await Promise.all(Array.from({ length: Math.max(1, n) }, async () => { while (k < jobs.length) { const i = k++; res[i] = await jobs[i](); } }));
  return res;
}

function decodeList(zpath) {
  const segs = decodeURIComponent(zpath).replace(/\.mp4$/, '').split('/').filter(Boolean);
  const acc = (segs.shift() || '').replace(/^@/, '');
  const raw = Buffer.from(segs.join(''), 'base64url');
  let list = [];
  try { list = JSON.parse(zlib.inflateRawSync(raw).toString('utf8')); } catch (e) { try { list = JSON.parse(raw.toString('utf8')); } catch (e2) {} }
  return { acc: acc === '_' ? '' : acc, list: Array.isArray(list) ? list : [] };
}

// القلب: ملفات محلية ← فيديو واحد. يرجع { file, used, total, mode, ms }
async function mergeFiles(items, dir, acc, log = () => {}) {
  const t0 = Date.now();
  const ok = items.filter(x => x && x.file);
  for (const x of ok) if (x.t === 'video') x.info = await probe(x.file);
  const vids = ok.filter(x => x.t === 'video' && x.info && x.info.video);
  const usable = ok.filter(x => x.t === 'photo' || (x.info && x.info.video));
  if (!usable.length) throw new Error('ما قدرت أجيب ولا ملف من الستوري');
  const dur = usable.reduce((s, x) => s + (x.t === 'photo' ? (x.secs || PHOTO_SECS) : (x.info.dur || 0)), 0);
  if (!items.segs && dur > MAX_SECONDS) throw new Error(`مجموع المدة ${Math.round(dur)} ثانية أكثر من الحد (${MAX_SECONDS}). اختر «مخصص» بعدد أقل`);
  // نسخ مباشر: كلهم مقاطع، نفس الترميز بالضبط، ولا فيه تدوير
  const sigs = vids.map(x => codecSig(x.buf || fs.readFileSync(x.file)));
  const copy = vids.length === usable.length && sigs.every(s => s === sigs[0]) && !sigs[0].startsWith('x') && !vids.some(x => x.info.rotated)
    && vids.every(x => x.info.video.w === vids[0].info.video.w && x.info.video.h === vids[0].info.video.h);
  let parts;
  if (copy) parts = usable.map(x => x.file);
  else if (items.segs) parts = items.segs; // الأجزاء جاهزة (كل جزء تجهّز في سيرفر لحاله)
  else {
    const n = os.cpus().length >= 4 ? 2 : 1;
    const outs = await pool(n, usable.map((x, i) => async () => {
      const o = path.join(dir, `seg_${String(i).padStart(3, '0')}.mp4`);
      const ts = Date.now(); const r = await normalize(x, o);
      log('seg', i, x.t, x.t === 'video' ? (x.info.video.w + 'x' + x.info.video.h + ' ' + Math.round(x.info.dur) + 's') : '', (Date.now() - ts) + 'ms');
      if (r.code !== 0 || !fs.existsSync(o) || fs.statSync(o).size < 1000) { log('seg fail', i, r.err.slice(-400)); return null; }
      return o;
    }));
    parts = outs.filter(Boolean);
  }
  if (!parts.length) throw new Error('كل الأجزاء فشلت في التجهيز');
  const listFile = path.join(dir, 'list.txt');
  fs.writeFileSync(listFile, parts.map(p => `file '${p.replace(/'/g, "'\\''")}'`).join('\n'));
  const out = path.join(dir, 'merged.mp4');
  const r = await run(['-y', '-f', 'concat', '-safe', '0', '-protocol_whitelist', 'file,http,tcp', '-i', listFile, '-map', '0', '-c', 'copy', '-movflags', '+faststart', out]);
  if (r.code !== 0 || !fs.existsSync(out)) throw new Error('الدمج فشل: ' + r.err.slice(-200));
  // الوسم @الحساب داخل الفيديو (نفس طريقة باقي التحميلات)
  if (acc) { try { const b = fs.readFileSync(out); fs.writeFileSync(out, H.tagVideoBuffer(b, '@' + acc)); } catch (e) {} }
  return { file: out, used: parts.length, total: items.length, mode: copy ? 'copy' : 'encode', ms: Date.now() - t0, dur };
}

async function download(list, dir, host, inMem) {
  let gate = Promise.resolve();
  const paced = u => /[?&]redirect=1/.test(u);
  return Promise.all(list.map(async (it, k) => {
    if (paced(it.u)) { const prev = gate; let rel; gate = new Promise(r => { rel = r; }); await prev; setTimeout(rel, 1100); }
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        let buf;
        if (it.t === 'photo') buf = await H.grabImage(it.u, it.m);
        else {
          const r = await fetch(it.u, { headers: { 'User-Agent': H.UA_IPHONE, 'Accept': '*/*' }, redirect: 'follow', signal: AbortSignal.timeout(60000) });
          if (!r.ok) throw new Error('HTTP ' + r.status);
          buf = Buffer.from(await r.arrayBuffer());
          if (buf.length < 2000) throw new Error('صغير');
        }
        if (inMem) return { ...it, buf };
        const ext = it.t === 'video' ? 'mp4' : buf[0] === 0xFF && buf[1] === 0xD8 ? 'jpg' : buf[0] === 0x89 ? 'png' : 'img';
        const f = path.join(dir, `in_${String(k).padStart(3, '0')}.${ext}`);
        fs.writeFileSync(f, buf);
        return { ...it, file: f };
      } catch (e) { if (attempt) return { ...it, file: null, err: e.message }; await H.sleep(1200); }
    }
  }));
}

// جزء واحد: ينزّل الملف ويجهّزه (1080×1920 / 30fps / H.264) ويرجّعه mp4
async function segOne(item, dir) {
  const [f] = await download([item], dir);
  if (!f || !f.file) throw new Error('تحميل فشل: ' + ((f && f.err) || ''));
  if (f.t === 'video') { f.info = await probe(f.file); if (!f.info.video) throw new Error('مو فيديو'); }
  const o = path.join(dir, 'seg.mp4');
  const r = await encLock(() => normalize(f, o));
  if (r.code !== 0 || !fs.existsSync(o) || fs.statSync(o).size < 1000) throw new Error('ترميز فشل: ' + r.err.slice(-200));
  return o;
}
const sendFile = (res, file, type, extra = {}) => new Promise((ok, bad) => {
  res.statusCode = 200; res.setHeader('Content-Type', type); res.setHeader('Content-Length', String(fs.statSync(file).size));
  for (const k in extra) res.setHeader(k, extra[k]);
  const s = fs.createReadStream(file); s.on('error', bad); res.on('finish', ok); res.on('close', ok); s.pipe(res);
});

module.exports = async (req, res) => {
  const q = new URL(req.url, 'http://localhost').searchParams;
  if (q.get('st')) return jobStatus(res, String(q.get('st')).replace(/[^a-f0-9]/g, '').slice(0, 40));
  // ?livemov=1&j={u,id,a}: مقطع الحركة كـ MOV فيه com.apple.quicktime.content.identifier (نسخ بدون ترميز)
  if (q.get('livemov') === '1') {
    const d = fs.mkdtempSync(path.join(os.tmpdir(), 'lv_'));
    try {
      const it = JSON.parse(Buffer.from(q.get('j') || '', 'base64url').toString('utf8'));
      const r = await fetch(it.u, { headers: { 'User-Agent': H.UA_IPHONE, 'Accept': '*/*' }, redirect: 'follow', signal: AbortSignal.timeout(30000) });
      if (!r.ok) throw new Error('HTTP ' + r.status);
      const inf = path.join(d, 'in.mp4'); fs.writeFileSync(inf, Buffer.from(await r.arrayBuffer()));
      const o = path.join(d, 'live.mov');
      const meta = ['-metadata', `com.apple.quicktime.content.identifier=${it.id}`];
      if (it.a) meta.push('-metadata', `com.apple.quicktime.description=${it.a}`, '-metadata', `com.apple.quicktime.keywords=${it.a}`);
      const rr = await run(['-y', '-i', inf, '-map', '0:v:0', '-map', '0:a?', '-c', 'copy', '-f', 'mov', '-movflags', 'use_metadata_tags+faststart', ...meta, o]);
      if (rr.code !== 0 || !fs.existsSync(o)) throw new Error('mov فشل: ' + rr.err.slice(-150));
      await sendFile(res, o, 'video/quicktime');
    } catch (e) { if (!res.headersSent) { res.statusCode = 422; res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify({ ok: false, error: e.message })); } else res.end(); }
    finally { try { fs.rmSync(d, { recursive: true, force: true }); } catch (e) {} }
    return;
  }
  // ?seg=1&j=<base64url JSON>: يجهّز جزء واحد (يستدعيه الدمج نفسه بالتوازي)
  if (q.get('seg') === '1') {
    const d = fs.mkdtempSync(path.join(os.tmpdir(), 'sg_'));
    try {
      const item = JSON.parse(Buffer.from(q.get('j') || '', 'base64url').toString('utf8'));
      const t = Date.now(); const o = await segOne(item, d);
      await sendFile(res, o, 'video/mp4', { 'X-Seg-Ms': String(Date.now() - t) });
    } catch (e) { if (!res.headersSent) { res.statusCode = 422; res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify({ ok: false, error: e.message })); } else res.end(); }
    finally { try { fs.rmSync(d, { recursive: true, force: true }); } catch (e) {} }
    return;
  }
  const sendErr = (msg) => { if (res.headersSent) { try { res.end(); } catch (e) {} return; } res.statusCode = 200; res.setHeader('Content-Type', 'application/json; charset=utf-8'); res.end(JSON.stringify({ ok: false, error: msg })); };
  if (q.get('probe') === '2') {
    // قياس سرعة الترميز على السيرفر: 5 ثواني 1080×1920 (حركة) + صورة ثابتة 3 ثواني
    const d = fs.mkdtempSync(path.join(os.tmpdir(), 'pb_')); const out = {};
    const pre = q.get('preset') || 'veryfast';
    const venc = VENC.map((v, i) => VENC[i - 1] === '-preset' ? pre : v);
    for (const [k, src, extra] of [['motion5s', 'testsrc2=s=1080x1920:r=30:d=5', []], ['still3s', 'color=c=gray:s=1080x1920:r=30:d=3', ['-tune', 'stillimage']]]) {
      const t = Date.now(); const r = await run(['-y', '-f', 'lavfi', '-i', src, ...venc, ...extra, path.join(d, k + '.mp4')]);
      out[k] = { ms: Date.now() - t, code: r.code, size: fs.existsSync(path.join(d, k + '.mp4')) ? fs.statSync(path.join(d, k + '.mp4')).size : 0 };
    }
    out.preset = pre; out.cpus = os.cpus().length; out.inst = global.__inst || (global.__inst = Math.random().toString(36).slice(2, 8));
    fs.rmSync(d, { recursive: true, force: true });
    res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify(out)); return;
  }
  if (q.get('probe') === '3') {
    // قياس سرعة إرسال ملف كبير للجوال: pipe مع Content-Length أو write بدون
    const mb = Math.min(60, +q.get('mb') || 20); const f = path.join(os.tmpdir(), 'blob_' + mb + '.bin');
    if (!fs.existsSync(f)) fs.writeFileSync(f, require('crypto').randomBytes(mb * 1048576));
    if (q.get('mode') === 'write') {
      res.statusCode = 200; res.setHeader('Content-Type', 'video/mp4');
      const s = fs.createReadStream(f, { highWaterMark: 1 << 20 });
      for await (const c of s) { if (!res.write(c)) await new Promise(r => res.once('drain', r)); }
      res.end(); return;
    }
    await sendFile(res, f, 'video/mp4'); return;
  }
  if (q.get('probe') === '1') {
    const v = await run(['-version']);
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({ ff: FF, ver: v.err.split('\n')[0] || '', code: v.code, cpus: os.cpus().length, mem: Math.round(os.totalmem() / 1048576), tmp: os.tmpdir() }));
    return;
  }
  const mp = q.get('mp') || ((req.url || '').split('?')[0].match(/^\/m\/(.+)$/) || [])[1];
  if (!mp) return sendErr('رابط الدمج ناقص');
  const { acc, list } = decodeList(mp);
  if (!list.length) return sendErr('قائمة الدمج فاضية');
  if (list.length > MAX_ITEMS) return sendErr(`الدمج يقبل لين ${MAX_ITEMS} ملف. اختر «مخصص» أو «من المحددة للنهاية مدموج»`);
  const secs = Math.min(10, Math.max(1, parseFloat(q.get('d')) || PHOTO_SECS));
  list.forEach(x => { if (x.t === 'photo') x.secs = secs; });
  const origin = process.env.MERGE_ORIGIN || ('https://' + ((req.headers && req.headers.host) || 'post-five-gamma.vercel.app'));
  // ?job=1: نبدأ الدمج بالخلفية ونرد فورًا، والجوال يسأل عن الحالة لين يجهز ثم ينزّل من Blob مباشرة
  if (q.get('job') === '1') return startJob(res, mp, list, acc, origin);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mg_'));
  try {
    const { r, tDl } = await buildMerge(list, acc, origin, dir);
    const size = fs.statSync(r.file).size;
    console.log('merge', JSON.stringify({ n: list.length, used: r.used, mode: r.mode, dl: tDl, enc: r.ms, dur: r.dur, size }));
    res.statusCode = 200;
    res.setHeader('Content-Type', 'video/mp4');
    res.setHeader('Content-Length', String(size));
    res.setHeader('X-Merge', `${r.used}/${r.total} ${r.mode} dl=${tDl}ms enc=${r.ms}ms`);
    res.setHeader('Content-Disposition', `inline; filename="${mergedName(acc, r)}"`);
    await new Promise((ok, bad) => { const s = fs.createReadStream(r.file); s.on('error', bad); res.on('finish', ok); res.on('close', ok); s.pipe(res); });
  } catch (e) {
    sendErr(e.message || 'الدمج فشل');
  } finally {
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch (e) {}
  }
};

const mergedName = (acc, r) => `${acc || 'story'}_merged_${r.used}of${r.total}.mp4`.replace(/[^\w.@-]/g, '');

// القلب: يجهّز الأجزاء ويدمجها ويرجع { r, tDl } (الملف في r.file داخل dir)
async function buildMerge(list, acc, origin, dir) {
  let srv = null;
  try {
    const t0 = Date.now();
    let files, r, tDl = 0;
    const allVideo = list.every(x => x.t === 'video');
    if (allVideo) {
      // كلها مقاطع: نجرّب النسخ المباشر أول (بدون أي ترميز)
      // الملفات الأصلية بالذاكرة (مو /tmp) عشان الناتج يتسع
      files = await download(list, dir, null, true); tDl = Date.now() - t0;
      const ok = files.filter(x => x.buf);
      const tot = ok.reduce((s2, x) => s2 + x.buf.length, 0);
      if (ok.length && tot <= MAX_OUT) {
        srv = await serveBufs(ok.map(x => x.buf));
        const base = `http://127.0.0.1:${srv.address().port}/`;
        ok.forEach((x, i) => { x.file = base + i + '.mp4'; });
        for (const x of ok) x.info = await probe(x.file);
        const v = ok.filter(x => x.info.video);
        const sigs = v.map(x => codecSig(x.buf));
        const same = v.length === ok.length && sigs.every(s2 => s2 === sigs[0]) && !v.some(x => x.info.rotated) && v.every(x => x.info.video.w === v[0].info.video.w && x.info.video.h === v[0].info.video.h);
        if (same) { const fk = ok.map(x => ({ t: 'video', file: x.file, buf: x.buf, info: x.info })); fk.segs = fk.map(x => x.file); r = await mergeFiles(fk, dir, acc, (...a) => console.log(...a)); r.total = list.length; }
        try { srv.close(); } catch (e) {} srv = null;
      }
      files = null;
    }
    if (!r) {
      // كل جزء يتجهّز في سيرفر لحاله بنفس الوقت، وبعدين ندمجهم نسخ
      let gate = 0;
      // نوزّع المقاطع أول ثم الصور بالتناوب على دوال الأجزاء عشان الحمل يتساوى
      const slot = new Array(list.length); let rr0 = 0;
      list.forEach((x, k) => { if (x.t === 'video') slot[k] = rr0++ % SEG_FNS; });
      list.forEach((x, k) => { if (x.t !== 'video') slot[k] = rr0++ % SEG_FNS; });
      let inflight = 0, outBytes = 0, tooBig = false; const waiters = [];
      const stopAll = new AbortController();
      const acquire = () => inflight < SEG_INFLIGHT ? (inflight++, Promise.resolve()) : new Promise(ok2 => waiters.push(ok2));
      const release = () => { const w = waiters.shift(); if (w) w(); else inflight--; };
      const segs = await Promise.all(list.map(async (it, k) => {
        if (/[?&]redirect=1/.test(it.u)) { const wait = gate; gate += 1100; if (wait) await H.sleep(wait); } // tikwm: طلب بالثانية
        const j = Buffer.from(JSON.stringify(it), 'utf8').toString('base64url');
        await acquire();
        try {
        for (let attempt = 0; attempt < 2; attempt++) {
          if (tooBig) return null;
          try {
            const left = 255000 - (Date.now() - t0); // نخلّي وقت للدمج والإرسال قبل حد الـ 300 ثانية
            const ac = new AbortController(); const tm = setTimeout(() => ac.abort(), Math.max(5000, left));
            const onStop = () => ac.abort(); stopAll.signal.addEventListener('abort', onStop);
            let rr, b;
            try {
              rr = await fetch(`${origin}/api/s${slot[k]}?seg=1&j=${j}`, { signal: ac.signal });
              if (rr.status !== 200 || !/video/.test(rr.headers.get('content-type') || '')) throw new Error('seg ' + rr.status + ' ' + (await rr.text()).slice(0, 150));
              b = Buffer.from(await rr.arrayBuffer());
            } finally { clearTimeout(tm); stopAll.signal.removeEventListener('abort', onStop); }
            outBytes += b.length;
            // الناتج بيطلع أكبر من اللي يتسع في السيرفر: نوقف الباقي فورًا (ما نهدر نقل)
            if (outBytes > MAX_OUT && !tooBig) { tooBig = true; stopAll.abort(); }
            console.log('seg ok', k, it.t, rr.headers.get('x-seg-ms') + 'ms');
            return b;
          } catch (e) { console.log('seg try', k, attempt, e.message); if (tooBig || attempt || Date.now() - t0 > 180000) return null; await H.sleep(1000); }
        }
        } finally { release(); }
      }));
      if (tooBig) throw new Error(`الملف المدموج بيطلع أكبر من ${Math.round(MAX_OUT / 1048576)}MB (حد مساحة السيرفر). اختر «مخصص» بعدد أقل`);
      tDl = Date.now() - t0;
      const bufs = segs.filter(Boolean);
      if (!bufs.length) throw new Error('ما قدرت أجهّز ولا جزء من الستوري');
      srv = await serveBufs(bufs);
      const base = `http://127.0.0.1:${srv.address().port}/`;
      const parts = bufs.map((b, i) => base + i + '.mp4');
      const fake = parts.map((f, i) => ({ t: 'video', file: f, buf: bufs[i] }));
      fake.segs = parts;
      // نتأكد من المدة قبل الدمج (الأجزاء كلها 30fps H.264 بنفس الإعدادات)
      r = await mergeFiles(fake, dir, acc, (...a) => console.log(...a));
      r.total = list.length;
      try { srv.close(); } catch (e) {} srv = null; bufs.length = 0; fake.length = 0;
    }
    return { r, tDl };
  } finally {
    if (srv) { try { srv.close(); } catch (e) {} }
  }
}

// ===== التسليم عبر Vercel Blob (بدون انتظار طويل في طلب واحد) =====
// الملف يتجهّز مرة وحدة، ينرفع لـ Blob عام، والجوال ينزّله مباشرة من رابط Blob (ما يمر على حد الـ 300 ثانية ولا Fast Origin Transfer)
const JOBS = new Map(); // id → { done, url, error, size, t }
const blobHost = () => { const t = process.env.BLOB_READ_WRITE_TOKEN || ''; const id = t.split('_')[3]; return id ? `https://${id.toLowerCase()}.public.blob.vercel-storage.com` : ''; };
const jobId = mp => require('crypto').createHash('sha1').update(String(mp)).digest('hex').slice(0, 20);
const jsonRes = (res, o) => { res.statusCode = 200; res.setHeader('Content-Type', 'application/json; charset=utf-8'); res.setHeader('Cache-Control', 'no-store'); res.end(JSON.stringify(o)); };

async function blobState(id) {
  const m = JOBS.get(id);
  if (m && m.done) return m;
  const host = blobHost(); if (!host) return m || null;
  const B = require('@vercel/blob');
  try { const h = await B.head(`${host}/m/${id}.mp4`); return { done: true, url: h.url, size: h.size }; } catch (e) {}
  try { await B.head(`${host}/m/${id}.err`); const t = await (await fetch(`${host}/m/${id}.err?x=${Date.now()}`)).text(); return { done: true, url: '', error: t.slice(0, 300) || 'الدمج فشل' }; } catch (e) {}
  return m || null;
}

async function startJob(res, mp, list, acc, origin) {
  if (!blobHost()) return jsonRes(res, { ok: false, done: '1', url: '', error: 'تخزين Blob مو مفعّل في Vercel للحين' });
  const id = jobId(mp);
  const poll = `${origin}/api/merge?st=${id}`;
  const cur = await blobState(id);
  if (cur && cur.done) return jsonRes(res, { ok: !cur.error, done: '1', url: cur.url || '', size: cur.size || 0, error: cur.error || '', poll });
  if (!(cur && Date.now() - cur.t < 290000)) {
    const job = { done: false, t: Date.now() }; JOBS.set(id, job);
    const work = (async () => {
      const B = require('@vercel/blob');
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jb_'));
      try {
        // تنظيف: نحذف الملفات المدموجة الأقدم من 30 دقيقة (حد التخزين المجاني 1GB)
        try { const ls = await B.list({ prefix: 'm/' }); const old = ls.blobs.filter(b => Date.now() - new Date(b.uploadedAt).getTime() > 30 * 60000).map(b => b.url); if (old.length) await B.del(old); } catch (e) { console.log('blob clean', e.message); }
        const { r, tDl } = await buildMerge(list, acc, origin, dir);
        const size = fs.statSync(r.file).size;
        const up = await B.put(`m/${id}.mp4`, fs.createReadStream(r.file), { access: 'public', contentType: 'video/mp4', addRandomSuffix: false, allowOverwrite: true, multipart: true, cacheControlMaxAge: 1800 });
        Object.assign(job, { done: true, url: up.url, size });
        console.log('merge job', JSON.stringify({ id, n: list.length, used: r.used, mode: r.mode, dl: tDl, enc: r.ms, dur: r.dur, size, ms: Date.now() - job.t }));
      } catch (e) {
        Object.assign(job, { done: true, url: '', error: e.message || 'الدمج فشل' });
        try { await B.put(`m/${id}.err`, String(job.error), { access: 'public', contentType: 'text/plain; charset=utf-8', addRandomSuffix: false, allowOverwrite: true }); } catch (e2) {}
        console.log('merge job fail', id, job.error);
      } finally { try { fs.rmSync(dir, { recursive: true, force: true }); } catch (e) {} }
    })();
    try { require('@vercel/functions').waitUntil(work); } catch (e) { console.log('waitUntil', e.message); }
  }
  return jsonRes(res, { ok: true, done: '0', url: '', error: '', poll });
}

// ?st=<id>: حالة الدمج. ينتظر لين 25 ثانية (عشان الاختصار يحتاج طلبات قليلة)
async function jobStatus(res, id) {
  const t0 = Date.now(); let st = null, k = 0;
  while (Date.now() - t0 < 25000) {
    const m = JOBS.get(id);
    st = (m && m.done) ? m : (k++ % 3 === 0 ? await blobState(id) : m);
    if (st && st.done) break;
    await H.sleep(3000);
  }
  if (st && st.done) return jsonRes(res, { ok: !st.error, done: '1', url: st.url || '', size: st.size || 0, error: st.error || '' });
  return jsonRes(res, { ok: true, done: '0', url: '', error: '' });
}

module.exports.mergeFiles = mergeFiles;
module.exports.decodeList = decodeList;
