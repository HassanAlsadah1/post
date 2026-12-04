// GET /api/card?url=<رابط تغريدة X أو بوست إنستقرام>
// اختياري: &theme=dim|dark|light  &bg=white|none|blue|soft  &stats=1  &logo=1
// يرجّع صورة PNG للكرت.

const { createCanvas, loadImage, GlobalFonts } = require('@napi-rs/canvas');

// كل خط له أكثر من رابط احتياطي، يجرّبها بالترتيب لين ينجح واحد
const FONT_URLS = {
  'Plex Regular': [
    'https://cdn.jsdelivr.net/gh/google/fonts@main/ofl/ibmplexsansarabic/IBMPlexSansArabic-Regular.ttf',
    'https://raw.githubusercontent.com/google/fonts/main/ofl/ibmplexsansarabic/IBMPlexSansArabic-Regular.ttf'
  ],
  'Plex Bold': [
    'https://cdn.jsdelivr.net/gh/google/fonts@main/ofl/ibmplexsansarabic/IBMPlexSansArabic-Bold.ttf',
    'https://raw.githubusercontent.com/google/fonts/main/ofl/ibmplexsansarabic/IBMPlexSansArabic-Bold.ttf'
  ],
  'Emoji': [
    'https://raw.githubusercontent.com/googlefonts/noto-emoji/main/fonts/NotoColorEmoji.ttf',
    'https://github.com/googlefonts/noto-emoji/raw/main/fonts/NotoColorEmoji.ttf',
    'https://cdn.jsdelivr.net/gh/googlefonts/noto-emoji@main/fonts/NotoColorEmoji.ttf',
    'https://raw.githubusercontent.com/google/fonts/main/ofl/notocoloremoji/NotoColorEmoji-Regular.ttf'
  ]
};
const FAMILY = '"IBM Plex Sans Arabic", "Noto Color Emoji", "DejaVu Sans", sans-serif';

const fontStatus = {};
let fontsP = null;
function ensureFonts() {
  if (!fontsP) {
    fontsP = Promise.all(Object.entries(FONT_URLS).map(async ([name, urls]) => {
      for (const u of urls) {
        try {
          const r = await fetch(u, { redirect: 'follow' });
          if (!r.ok) { fontStatus[name] = 'HTTP ' + r.status + ' ' + u; continue; }
          const buf = Buffer.from(await r.arrayBuffer());
          if (buf.length < 10000) { fontStatus[name] = 'too small ' + u; continue; }
          GlobalFonts.register(buf);
          fontStatus[name] = 'ok ' + Math.round(buf.length / 1024) + 'KB ' + u;
          return;
        } catch (e) { fontStatus[name] = 'error ' + (e && e.message) + ' ' + u; }
      }
    })).catch(() => {});
  }
  return fontsP;
}

const THEMES = {
  light: { card: '#ffffff', ink: '#0f1419', sub: '#536471', line: '#e6eaed' },
  dim: { card: '#15202b', ink: '#f7f9f9', sub: '#8b98a5', line: '#38444d' },
  dark: { card: '#000000', ink: '#e7e9ea', sub: '#71767b', line: '#2f3336' }
};
const BGS = {
  white: ['#ffffff', '#ffffff'], soft: ['#f5f7fa', '#c3cfe2'], blue: ['#1d9bf0', '#7856ff'],
  sunset: ['#ff7a59', '#ff2d87'], green: ['#11998e', '#38ef7d'], night: ['#232526', '#414345'], none: null
};

// ---------- أدوات ----------
const AR = /[؀-ۿݐ-ݿﭐ-﷿ﹰ-﻿]/g, LA = /[A-Za-z]/g;
const isRTL = s => { const a = ((s || '').match(AR) || []).length; return a > 0 && a >= ((s || '').match(LA) || []).length; };
const decode = s => (s || '')
  .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
  .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(parseInt(d, 10)))
  .replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
const clean = s => decode(s).replace(/\s*https:\/\/t\.co\/\w+\s*$/, '').replace(/\n{3,}/g, '\n\n').trim();
const num = n => new Intl.NumberFormat('en', { notation: 'compact', maximumFractionDigits: 1 }).format(n || 0);
const fmtDate = ts => new Date(ts).toLocaleString('ar-u-ca-gregory-nu-latn', { hour: 'numeric', minute: '2-digit', day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Asia/Riyadh' });
const fmtDay = ts => new Date(ts).toLocaleDateString('ar-u-ca-gregory-nu-latn', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Asia/Riyadh' });

async function img(u) {
  if (!u) return null;
  try {
    const r = await fetch(u, { headers: { 'User-Agent': 'Mozilla/5.0' } });
    if (!r.ok) return null;
    return await loadImage(Buffer.from(await r.arrayBuffer()));
  } catch (e) { return null; }
}

// ---------- جلب البيانات ----------
async function fromX(id) {
  const r = await fetch('https://api.fxtwitter.com/i/status/' + id, { headers: { 'User-Agent': 'post-card/1.0' } });
  const j = r.ok ? await r.json() : null;
  const t = j && j.tweet;
  if (!t) throw new Error('ما قدرت أجيب التغريدة (ممكن محذوفة أو الحساب خاص)');
  const md = t.media || {};
  let all = md.all && md.all.length ? md.all : [...(md.photos || []), ...(md.videos || [])];
  if (!all.length && md.external) all = [{ type: 'video', thumbnail_url: md.external.thumbnail_url }];
  all = all.slice(0, 4);
  const thumb = m => m.type === 'photo' ? m.url : (m.thumbnail_url || m.thumbnail || m.preview_url || (md.mosaic && md.mosaic.formats && md.mosaic.formats.jpeg));
  const [avatar, ...imgs] = await Promise.all([
    img((t.author.avatar_url || '').replace('_normal', '_400x400')),
    ...all.map(m => img(thumb(m)))
  ]);
  return {
    name: t.author.name, handle: t.author.screen_name, avatar, verified: !!(t.author.verification && t.author.verification.verified),
    text: clean(t.text), date: fmtDate(t.created_timestamp * 1000),
    media: all.map((m, i) => ({ img: imgs[i], video: m.type !== 'photo', gif: m.type === 'gif' })),
    quote: t.quote ? { name: t.quote.author.name, handle: t.quote.author.screen_name, text: clean(t.quote.text) } : null,
    stats: { replies: t.replies, retweets: t.retweets, likes: t.likes, views: t.views }
  };
}

function meta(html, name) {
  const a = html.match(new RegExp('<meta[^>]+(?:property|name)="' + name + '"[^>]+content="([^"]*)"', 'i'));
  const b = html.match(new RegExp('<meta[^>]+content="([^"]*)"[^>]+(?:property|name)="' + name + '"', 'i'));
  return decode((a || b || [])[1] || '');
}

const UA_BOT = 'facebookexternalhit/1.1 (+http://www.facebook.com/externalhit_uatext.php)';
const UA_WEB = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1';
const stripHtml = h => decode((h || '').replace(/<br\s*\/?>/gi, '\n').replace(/<[^>]+>/g, '')).replace(/[ \t]+\n/g, '\n').trim();

async function getText(u, ua) {
  try { const r = await fetch(u, { headers: { 'User-Agent': ua, 'Accept-Language': 'ar,en;q=0.8' } }); return r.ok ? await r.text() : ''; }
  catch (e) { return ''; }
}

// صفحة العرض الرسمية (embed) فيها الكابشن كامل وصورة الحساب
function parseEmbed(html) {
  if (!html) return {};
  const out = {};
  const cap = html.match(/class="Caption"[^>]*>([\s\S]*?)<div class="CaptionComments"/) || html.match(/class="Caption"[^>]*>([\s\S]*?)<\/div>/);
  if (cap) out.caption = stripHtml(cap[1].replace(/<a[^>]*class="CaptionUsername"[^>]*>[\s\S]*?<\/a>/, '')).replace(/^\s+/, '');
  const av = html.match(/class="Avatar[^"]*"[\s\S]{0,400}?<img[^>]+src="([^"]+)"/);
  if (av) out.avatar = decode(av[1]);
  const un = html.match(/class="UsernameText"[^>]*>([^<]+)</);
  if (un) out.handle = decode(un[1]).trim();
  const im = html.match(/<img[^>]+class="EmbeddedMediaImage"[^>]+src="([^"]+)"/) || html.match(/<img[^>]+src="([^"]+)"[^>]+class="EmbeddedMediaImage"/);
  if (im) out.image = decode(im[1]);
  return out;
}

async function igDebug(code) {
  const [embedHtml, pageHtml] = await Promise.all([
    getText('https://www.instagram.com/p/' + code + '/embed/captioned/', UA_WEB),
    getText('https://www.instagram.com/p/' + code + '/', UA_BOT)
  ]);
  return {
    embedLength: embedHtml.length, pageLength: pageHtml.length,
    embed: parseEmbed(embedHtml),
    og: { title: meta(pageHtml, 'og:title'), description: meta(pageHtml, 'og:description'), image: !!meta(pageHtml, 'og:image') },
    embedHasCaptionClass: /class="Caption"/.test(embedHtml),
    embedSample: embedHtml.replace(/\s+/g, ' ').slice(0, 300)
  };
}

async function fromIG(code, isReel) {
  const [embedHtml, pageHtml] = await Promise.all([
    getText('https://www.instagram.com/p/' + code + '/embed/captioned/', UA_WEB),
    getText('https://www.instagram.com/p/' + code + '/', UA_BOT)
  ]);
  const e = parseEmbed(embedHtml);
  let d = pageHtml ? { title: meta(pageHtml, 'og:title'), description: meta(pageHtml, 'og:description'), image: meta(pageHtml, 'og:image') } : null;
  if (d && !d.description && !d.image) d = null;
  if (!d && !e.caption && !e.image) {
    const r = await fetch('https://api.microlink.io/?url=' + encodeURIComponent('https://www.instagram.com/p/' + code + '/'));
    const j = r.ok ? await r.json() : null;
    if (!j || j.status !== 'success') throw new Error('ما قدرت أجيب بوست إنستقرام');
    d = { title: j.data.title, description: j.data.description, image: j.data.image && j.data.image.url };
  }
  d = d || {};
  const desc = d.description || '', title = d.title || '';
  // الكابشن من الوصف: كل اللي بعد :" مع شيل علامة التنصيص الأخيرة
  const pick = t => { const m = (t || '').match(/:\s*["“]([\s\S]*)$/); return m ? m[1].replace(/["”]\s*\.?\s*$/, '').trim() : ''; };
  let cap = e.caption || '';
  for (const c of [pick(desc), pick(title)]) if (c.length > cap.length) cap = c;
  const handle = e.handle || (desc.match(/-\s*([\w.]+)\s+on\s/) || [])[1] || '';
  const name = (title.split(/\s+on Instagram/)[0] || '').trim() || handle;
  const lk = (desc.match(/^([\d.,]+[KMkm]?)\s+likes?/) || [])[1];
  const toNum = v => { if (!v) return 0; const m = /[Kk]$/.test(v) ? 1e3 : /[Mm]$/.test(v) ? 1e6 : 1; return parseFloat(v.replace(/,/g, '')) * m; };
  const dm = desc.match(/on ([A-Z][a-z]+ \d{1,2}, \d{4})/);
  const [avatar, photo] = await Promise.all([img(e.avatar), img(d.image || e.image)]);
  return {
    name, handle, avatar, verified: false, text: clean(cap), date: dm ? fmtDay(Date.parse(dm[1])) : '',
    media: photo ? [{ img: photo, video: isReel }] : [], quote: null, stats: { likes: toNum(lk) }
  };
}

// ---------- الرسم ----------
function rr(ctx, x, y, w, h, r) {
  ctx.beginPath(); ctx.moveTo(x + r, y); ctx.arcTo(x + w, y, x + w, y + h, r); ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r); ctx.arcTo(x, y, x + w, y, r); ctx.closePath();
}
function wrap(ctx, text, maxW) {
  const out = [];
  for (const para of text.split('\n')) {
    const rtl = isRTL(para);
    if (!para.trim()) { out.push({ t: '', rtl }); continue; }
    let line = '';
    for (const w of para.split(/\s+/).filter(Boolean)) {
      const t = line ? line + ' ' + w : w;
      if (ctx.measureText(t).width <= maxW) { line = t; continue; }
      if (line) out.push({ t: line, rtl });
      if (ctx.measureText(w).width > maxW) {
        let p = ''; for (const ch of [...w]) { if (ctx.measureText(p + ch).width > maxW) { out.push({ t: p, rtl }); p = ch; } else p += ch; } line = p;
      } else line = w;
    }
    out.push({ t: line, rtl });
  }
  return out;
}
function cover(ctx, im, x, y, w, h, r, c) {
  ctx.save(); rr(ctx, x, y, w, h, r); ctx.clip();
  if (im) { const s = Math.max(w / im.width, h / im.height); ctx.drawImage(im, x + (w - im.width * s) / 2, y + (h - im.height * s) / 2, im.width * s, im.height * s); }
  else { ctx.fillStyle = c.line; ctx.fillRect(x, y, w, h); }
  ctx.restore();
}
function play(ctx, cx, cy) {
  ctx.fillStyle = 'rgba(0,0,0,.6)'; ctx.beginPath(); ctx.arc(cx, cy, 54, 0, 7); ctx.fill();
  ctx.fillStyle = '#fff'; ctx.beginPath(); ctx.moveTo(cx - 16, cy - 26); ctx.lineTo(cx + 28, cy); ctx.lineTo(cx - 16, cy + 26); ctx.fill();
}
function gifTag(ctx, x, y) {
  ctx.save(); ctx.fillStyle = 'rgba(0,0,0,.7)'; rr(ctx, x, y, 92, 50, 10); ctx.fill();
  ctx.fillStyle = '#fff'; ctx.font = F(700, 28); try { ctx.direction = 'ltr'; } catch (e) {} ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  ctx.fillText('GIF', x + 46, y + 26); ctx.restore();
}
function badge(ctx, x, y) {
  ctx.fillStyle = '#1d9bf0'; ctx.beginPath(); ctx.arc(x + 17, y + 17, 17, 0, 7); ctx.fill();
  ctx.strokeStyle = '#fff'; ctx.lineWidth = 4.5; ctx.lineCap = 'round'; ctx.lineJoin = 'round';
  ctx.beginPath(); ctx.moveTo(x + 9, y + 18); ctx.lineTo(x + 15, y + 24); ctx.lineTo(x + 26, y + 11); ctx.stroke();
}
function media(ctx, x, y, w, items, c) {
  const n = Math.min(items.length, 4), g = 8; let h, cells;
  if (n === 1) { const im = items[0].img; h = Math.min(w * (im ? im.height / im.width : .56), w * 1.25); cells = [[x, y, w, h]]; }
  else {
    h = w * .62; const hw = (w - g) / 2, hh = (h - g) / 2;
    cells = n === 2 ? [[x, y, hw, h], [x + hw + g, y, hw, h]]
      : n === 3 ? [[x, y, hw, h], [x + hw + g, y, hw, hh], [x + hw + g, y + hh + g, hw, hh]]
        : [[x, y, hw, hh], [x + hw + g, y, hw, hh], [x, y + hh + g, hw, hh], [x + hw + g, y + hh + g, hw, hh]];
  }
  cells.forEach(([cx, cy, cw, ch], i) => { cover(ctx, items[i].img, cx, cy, cw, ch, 22, c); if (items[i].gif) gifTag(ctx, cx + 20, cy + ch - 70); else if (items[i].video) play(ctx, cx + cw / 2, cy + ch / 2); });
  return h;
}
const F = (w, px) => `${w} ${px}px ${FAMILY}`;
function setDir(ctx, rtl) { try { ctx.direction = rtl ? 'rtl' : 'ltr'; } catch (e) {} ctx.textAlign = rtl ? 'right' : 'left'; }

function render(ctx, S, o, H) {
  const c = THEMES[o.theme] || THEMES.dim, bg = o.bg, W = 1080, P = bg ? 64 : 0, cw = W - 2 * P, pad = 58, L = P + pad, R = P + cw - pad, inner = R - L;
  const rtl = S.text ? isRTL(S.text) : /[\u0600-\u06FF]/.test(S.name || '');
  ctx.textBaseline = 'top';
  if (bg) {
    const gr = ctx.createLinearGradient(0, 0, W, H); gr.addColorStop(0, bg[0]); gr.addColorStop(1, bg[1]); ctx.fillStyle = gr; ctx.fillRect(0, 0, W, H);
    ctx.save(); ctx.shadowColor = 'rgba(0,0,0,.25)'; ctx.shadowBlur = 60; ctx.shadowOffsetY = 20; ctx.fillStyle = c.card; rr(ctx, P, P, cw, H - 2 * P, 40); ctx.fill(); ctx.restore();
  } else { ctx.fillStyle = c.card; ctx.fillRect(0, 0, W, H); }
  let y = P + pad;
  // الرأس
  const A = 104, ax = rtl ? R - A : L;
  ctx.save(); ctx.beginPath(); ctx.arc(ax + A / 2, y + A / 2, A / 2, 0, 7); ctx.clip();
  if (S.avatar) { const s = Math.max(A / S.avatar.width, A / S.avatar.height); ctx.drawImage(S.avatar, ax + (A - S.avatar.width * s) / 2, y + (A - S.avatar.height * s) / 2, S.avatar.width * s, S.avatar.height * s); }
  else { ctx.fillStyle = '#1d9bf0'; ctx.fillRect(ax, y, A, A); ctx.fillStyle = '#fff'; ctx.font = F(700, 46); try { ctx.direction = 'ltr'; } catch (e) {} ctx.textAlign = 'center'; ctx.fillText([...(S.name || '?')][0], ax + A / 2, y + 24); }
  ctx.restore();
  const tx = rtl ? ax - 24 : ax + A + 24, logoW = o.logo ? 70 : 0, maxN = inner - A - 24 - logoW - 50;
  setDir(ctx, rtl);
  ctx.font = F(700, 38); let nm = S.name || ''; while (nm.length > 1 && ctx.measureText(nm).width > maxN) nm = nm.slice(0, -2) + '…';
  ctx.fillStyle = c.ink; ctx.fillText(nm, tx, y + 6);
  if (S.verified) { const nw = ctx.measureText(nm).width; badge(ctx, rtl ? tx - nw - 46 : tx + nw + 12, y + 12); }
  ctx.font = F(400, 31); ctx.fillStyle = c.sub; try { ctx.direction = 'ltr'; } catch (e) {}
  ctx.fillText(S.handle ? '@' + S.handle.replace(/^@/, '') : '', tx, y + 58);
  if (logoW) { ctx.font = F(700, 52); ctx.fillStyle = c.ink; ctx.textAlign = rtl ? 'left' : 'right'; ctx.fillText('𝕏', rtl ? L : R, y + 18); }
  y += A + 44;
  // النص
  if (S.text) {
    ctx.font = F(400, 44); ctx.fillStyle = c.ink;
    for (const ln of wrap(ctx, S.text, inner)) { setDir(ctx, ln.rtl); ctx.fillText(ln.t, ln.rtl ? R : L, y); y += ln.t ? 68 : 34; }
    y += 18;
  }
  if (S.media.length) y += media(ctx, L, y, inner, S.media, c) + 30;
  // الاقتباس
  if (S.quote) {
    const q = S.quote, qp = 32, qr = isRTL(q.text || q.name);
    ctx.font = F(400, 34); let ql = wrap(ctx, q.text || '', inner - 2 * qp); if (ql.length > 6) { ql = ql.slice(0, 6); ql[5].t += '…'; }
    const qh = qp + 44 + ql.length * 52 + qp - 8;
    ctx.strokeStyle = c.line; ctx.lineWidth = 2; rr(ctx, L, y, inner, qh, 26); ctx.stroke();
    setDir(ctx, qr); ctx.font = F(700, 31); ctx.fillStyle = c.ink;
    ctx.fillText((q.name || '') + (q.handle ? '  @' + q.handle : ''), qr ? R - qp : L + qp, y + qp);
    ctx.font = F(400, 34); let yy = y + qp + 50;
    for (const ln of ql) { setDir(ctx, ln.rtl); ctx.fillText(ln.t, ln.rtl ? R - qp : L + qp, yy); yy += 52; }
    y += qh + 30;
  }
  // التذييل
  setDir(ctx, rtl); const sx = rtl ? R : L;
  if (S.date) { ctx.font = F(400, 30); ctx.fillStyle = c.sub; ctx.fillText(S.date, sx, y); y += 48; }
  if (o.stats && S.stats) {
    const st = S.stats; ctx.fillStyle = c.line; ctx.fillRect(L, y + 8, inner, 2); y += 34;
    const parts = [[st.replies, 'رد'], [st.retweets, 'إعادة نشر'], [st.likes, 'إعجاب'], [st.views, 'مشاهدة']].filter(p => p[0]);
    let x = sx;
    for (const [v, l] of parts) {
      ctx.font = F(700, 30); ctx.fillStyle = c.ink; const a = num(v); ctx.fillText(a, x, y); const aw = ctx.measureText(a).width + 10;
      ctx.font = F(400, 30); ctx.fillStyle = c.sub; const lw = ctx.measureText(l).width; ctx.fillText(l, rtl ? x - aw : x + aw, y);
      x += (rtl ? -1 : 1) * (aw + lw + 36);
    }
    y += 42;
  }
  return y - 12 + pad + P;
}

async function makeCard(S, o) {
  const probe = createCanvas(1080, 6000);
  const H = Math.ceil(render(probe.getContext('2d'), S, o, 6000));
  const cv = createCanvas(1080, H);
  render(cv.getContext('2d'), S, o, H);
  return cv.encode('png');
}

async function cardFromLink(link, opts) {
  const x = link.match(/(?:x|twitter|fxtwitter|vxtwitter|fixupx)\.com\/[^/\s]+\/status(?:es)?\/(\d+)/);
  const ig = link.match(/instagram\.com\/(?:[^/\s]+\/)?(?:p|reel|reels|tv)\/([A-Za-z0-9_-]+)/);
  if (!x && !ig) throw new Error('الرابط مو تغريدة X ولا بوست إنستقرام');
  const [S] = await Promise.all([x ? fromX(x[1]) : fromIG(ig[1], /\/(reel|reels|tv)\//.test(link)), ensureFonts()]);
  return makeCard(S, opts);
}

module.exports = async (req, res) => {
  try {
    const q = new URL(req.url, 'http://localhost').searchParams;
    if (q.get('debug') === 'fonts') {
      await ensureFonts();
      res.statusCode = 200; res.setHeader('Content-Type', 'application/json; charset=utf-8'); res.setHeader('Cache-Control', 'no-store');
      res.end(JSON.stringify({ fontStatus, families: GlobalFonts.families.map(f => f.family) }, null, 2)); return;
    }
    if (q.get('debug') === '1') {
      const ig = (q.get('url') || '').match(/instagram\.com\/(?:[^/\s]+\/)?(?:p|reel|reels|tv)\/([A-Za-z0-9_-]+)/);
      res.statusCode = 200; res.setHeader('Content-Type', 'application/json; charset=utf-8'); res.setHeader('Cache-Control', 'no-store');
      res.end(JSON.stringify(ig ? await igDebug(ig[1]) : { error: 'not instagram' }, null, 2)); return;
    }
    const opts = {
      theme: THEMES[q.get('theme')] ? q.get('theme') : 'dim',
      bg: q.has('bg') && q.get('bg') in BGS ? BGS[q.get('bg')] : BGS.white,
      stats: q.get('stats') === '1',
      logo: q.get('logo') === '1'
    };
    const png = await cardFromLink(q.get('url') || '', opts);
    res.statusCode = 200;
    res.setHeader('Content-Type', 'image/png');
    res.setHeader('Cache-Control', 'public, max-age=300, s-maxage=600');
    res.end(png);
  } catch (e) {
    res.statusCode = 400;
    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    res.end('خطأ: ' + (e && e.message || e));
  }
};
module.exports.makeCard = makeCard;
module.exports.render = render;
