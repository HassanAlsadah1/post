// GET /api/card?url=<رابط تغريدة X أو بوست إنستقرام>
// اختياري: &theme=dim|dark|light  &bg=white|none|blue|soft  &stats=1  &logo=1
//          &size=story (9:16)  &brand=اسم_حسابك  &tr=0 (بدون ترجمة)  &orig=0 (بدون النص الأصلي)
//          &debug=fonts | &debug=tr&url=... (فحص الخطوط والترجمة)
// إعدادات Vercel: GEMINI_API_KEY (للترجمة)، BRAND (اسم حسابك الافتراضي)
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
  'Twemoji': [
    'https://github.com/mozilla/twemoji-colr/releases/download/v0.7.0/Twemoji.Mozilla.ttf',
    'https://cdn.jsdelivr.net/gh/mozilla/twemoji-colr@master/Twemoji.Mozilla.ttf'
  ],
  'Emoji': [
    'https://raw.githubusercontent.com/googlefonts/noto-emoji/main/fonts/NotoColorEmoji.ttf',
    'https://github.com/googlefonts/noto-emoji/raw/main/fonts/NotoColorEmoji.ttf',
    'https://cdn.jsdelivr.net/gh/googlefonts/noto-emoji@main/fonts/NotoColorEmoji.ttf',
    'https://raw.githubusercontent.com/google/fonts/main/ofl/notocoloremoji/NotoColorEmoji-Regular.ttf'
  ]
};
const FAMILY = '"IBM Plex Sans Arabic", "Twemoji Mozilla", "Noto Color Emoji", "DejaVu Sans", sans-serif';

const fs = require('fs');
const path = require('path');
// الخطوط تنزل وقت البناء داخل مجلد fonts (سكربت scripts/fetch-fonts.js)، ولو ما لقاها يحمّلها من النت
const LOCAL_FONTS = { 'Plex Regular': 'Plex-Regular.ttf', 'Plex Bold': 'Plex-Bold.ttf', 'Twemoji': 'Twemoji.ttf', 'Emoji': 'NotoColorEmoji.ttf' };
const FONT_DIRS = [path.join(__dirname, '..', 'fonts'), path.join(process.cwd(), 'fonts')];

const fontStatus = {};
let fontsP = null;
function ensureFonts() {
  if (!fontsP) {
    const loadOne = async ([name, urls]) => {
      for (const dir of FONT_DIRS) {
        const f = path.join(dir, LOCAL_FONTS[name]);
        try {
          if (fs.existsSync(f) && fs.statSync(f).size > 10000) { GlobalFonts.registerFromPath(f); fontStatus[name] = 'ok local ' + f; return; }
        } catch (e) {}
      }
      for (const u of urls) {
        try {
          const r = await fetch(u, { redirect: 'follow' });
          if (!r.ok) { fontStatus[name] = 'HTTP ' + r.status + ' ' + u; continue; }
          const buf = Buffer.from(await r.arrayBuffer());
          if (buf.length < 10000) { fontStatus[name] = 'too small ' + u; continue; }
          GlobalFonts.register(buf);
          fontStatus[name] = 'ok net ' + Math.round(buf.length / 1024) + 'KB ' + u;
          return;
        } catch (e) { fontStatus[name] = 'error ' + (e && e.message) + ' ' + u; }
      }
    };
    // إيموجي Google احتياط فقط: ما ينحمّل إلا إذا فشل إيموجي تويتر (ملفه كبير ويبطّئ التشغيل)
    const main = Object.entries(FONT_URLS).filter(([n]) => n !== 'Emoji');
    fontsP = Promise.all(main.map(loadOne))
      .then(() => { if (!String(fontStatus.Twemoji || '').startsWith('ok')) return loadOne(['Emoji', FONT_URLS.Emoji]); fontStatus.Emoji = 'skipped (Twemoji ok)'; })
      .catch(() => {});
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
  // البيانات المخفية داخل الصفحة (JSON): الكابشن الكامل، كل صور البوست بمقاسها، التاريخ، صاحب الحساب
  const lvl1 = html.replace(/\\(["\\/])/g, '$1');
  const u = /"(display_url|edge_media_to_caption)"/.test(html) ? html : lvl1;
  const V = '((?:[^"\\\\]|\\\\.)*)';
  const js = v => { try { return JSON.parse('"' + v + '"'); } catch (e) { return v; } };
  const cj = u.match(new RegExp('"edge_media_to_caption":\\{"edges":\\[\\{"node":\\{"text":"' + V + '"'));
  if (cj && js(cj[1]).length > (out.caption || '').length) out.caption = js(cj[1]);
  const urls = [], vids = [];
  for (const m of u.matchAll(new RegExp('"display_url":"' + V + '"', 'g'))) {
    const x = js(m[1]); if (urls.includes(x)) continue;
    const a = u.lastIndexOf('{', m.index), b = u.indexOf('}', m.index);
    urls.push(x); vids.push(/"is_video":true/.test(u.slice(a, b)));
  }
  if (urls.length) { out.images = urls.slice(0, 4); out.videos = vids.slice(0, 4); }
  const ow = u.match(/"owner":\{([\s\S]{0,1500}?)\}/);
  if (ow) {
    const pp = ow[1].match(new RegExp('"profile_pic_url":"' + V + '"')); if (pp) out.avatar = js(pp[1]);
    const fn = ow[1].match(new RegExp('"full_name":"' + V + '"')); if (fn) out.name = js(fn[1]);
    const us = ow[1].match(new RegExp('"username":"' + V + '"')); if (us) out.handle = js(us[1]);
    if (/"is_verified":true/.test(ow[1])) out.verified = true;
  }
  const ts = u.match(/"taken_at_timestamp":(\d+)/); if (ts) out.ts = +ts[1] * 1000;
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
  const name = e.name || (title.split(/\s+on Instagram/)[0] || '').trim() || handle;
  const lk = (desc.match(/^([\d.,]+[KMkm]?)\s+likes?/) || [])[1];
  const toNum = v => { if (!v) return 0; const m = /[Kk]$/.test(v) ? 1e3 : /[Mm]$/.test(v) ? 1e6 : 1; return parseFloat(v.replace(/,/g, '')) * m; };
  const dm = desc.match(/on ([A-Z][a-z]+ \d{1,2}, \d{4})/);
  const srcs = e.images && e.images.length ? e.images : [e.image || d.image].filter(Boolean);
  const [avatar, ...photos] = await Promise.all([img(e.avatar), ...srcs.map(img)]);
  return {
    name, handle, avatar, verified: !!e.verified, text: clean(cap),
    date: e.ts ? fmtDate(e.ts) : dm ? fmtDay(Date.parse(dm[1])) : '',
    media: photos.map((p, i) => ({ img: p, video: e.videos ? !!e.videos[i] : (isReel && i === 0) })).filter(m => m.img),
    quote: null, stats: { likes: toNum(lk) }
  };
}

// ---------- الترجمة حسب السياق (Gemini) ----------
// Flash-Lite أول لأنه الأسرع، والترجمة ما تحتاج تفكير طويل
const GEMINI_MODELS = [process.env.GEMINI_MODEL, 'gemini-flash-lite-latest', 'gemini-flash-latest'].filter(Boolean);
const TR_BUDGET_MS = 14000; // أقصى وقت للترجمة، بعده نطلع الصورة بدون ترجمة
const TR_PROMPT = `أنت محرر أخبار رياضية عربي محترف. ترجم النصوص التالية إلى العربية الفصحى بأسلوب الأخبار الرياضية.
القواعد:
- ترجم المعنى والسياق، لا الكلمات حرفياً. التعابير الاصطلاحية تُترجم بمعناها (مثال: "It's raining cats and dogs" = "تمطر بغزارة").
- اكتب أسماء اللاعبين والأندية والمدربين بالإملاء العربي المتعارف عليه في الإعلام الرياضي.
- اترك كما هي: "Here we go" والإيموجي والأرقام والنتائج والوسوم (#) والإشارات (@).
- لا تضف أي معلومة غير موجودة، ولا تحذف شيئاً.
- حافظ على درجة اليقين: الإشاعة تبقى إشاعة ("reportedly" = "بحسب التقارير")، والرسمي يبقى رسمياً.
- حافظ على فواصل الأسطر.
أرجع JSON فقط بنفس المفاتيح وقيمها مترجمة.
النصوص:
`;

const trLog = [];
async function translate(S) {
  const key = process.env.GEMINI_API_KEY;
  if (!key) { S.trError = 'GEMINI_API_KEY غير موجود'; return; }
  const needs = t => t && !isRTL(t) && /[A-Za-z]{3}/.test(t);
  const jobs = {};
  if (needs(S.text)) jobs.text = S.text;
  if (S.quote && needs(S.quote.text)) jobs.quote = S.quote.text;
  if (!Object.keys(jobs).length) return;
  const wait = ms => new Promise(r => setTimeout(r, ms));
  const deadline = Date.now() + TR_BUDGET_MS;
  const left = () => deadline - Date.now();
  for (const model of GEMINI_MODELS) {
    for (let attempt = 0; attempt < 2; attempt++) {
      if (left() < 1500) { S.trError = (S.trError || '') + ' | انتهى وقت الترجمة'; return; }
      try {
        const ac = new AbortController(); const tm = setTimeout(() => ac.abort(), left());
        const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
          method: 'POST', signal: ac.signal,
          headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key },
          body: JSON.stringify({
            contents: [{ role: 'user', parts: [{ text: TR_PROMPT + JSON.stringify(jobs, null, 2) }] }],
            generationConfig: { temperature: 0.3, responseMimeType: 'application/json' }
          })
        });
        clearTimeout(tm);
        if (!r.ok) {
          const body = (await r.text()).slice(0, 300);
          S.trError = `${model} HTTP ${r.status}: ${body}`; trLog.push(S.trError);
          if (r.status === 429 || r.status >= 500) { await wait(Math.min(1200, Math.max(0, left() - 1500))); continue; }
          break; // خطأ ثابت (مثل موديل غير موجود): ننتقل للموديل اللي بعده
        }
        const j = await r.json();
        const txt = (((j.candidates || [])[0] || {}).content || {}).parts?.map(p => p.text || '').join('') || '';
        const out = JSON.parse(txt.replace(/^```(?:json)?\s*|\s*```$/g, ''));
        if (out.text && jobs.text) { S.original = S.text; S.text = String(out.text).trim(); S.translated = true; }
        if (out.quote && jobs.quote) { S.quote.text = String(out.quote).trim(); }
        S.trError = null;
        return;
      } catch (e) {
        S.trError = `${model}: ${e && e.name === 'AbortError' ? 'timeout' : (e && e.message)}`; trLog.push(S.trError);
      }
    }
  }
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

// الإيموجي ترفع خط الأساس لما تكون في السطر، فنرسم من خط الأساس الثابت بدل أعلى السطر
function steadyText(ctx) {
  if (ctx.__steady) return; ctx.__steady = true;
  const ft = ctx.fillText.bind(ctx);
  ctx.fillText = (t, x, y) => {
    if (ctx.textBaseline !== 'top') return ft(t, x, y);
    const px = +((/(\d+(?:\.\d+)?)px/.exec(ctx.font) || [0, 40])[1]);
    ctx.textBaseline = 'alphabetic'; ft(t, x, y + px * 0.93); ctx.textBaseline = 'top';
  };
}

function render(ctx, S, o, H) {
  steadyText(ctx);
  const c = THEMES[o.theme] || THEMES.dim, bg = o.bg, W = 1080, P = bg ? 64 : 0, cw = W - 2 * P, pad = 58, L = P + pad, R = P + cw - pad, inner = R - L;
  const rtl = S.text ? isRTL(S.text) : /[\u0600-\u06FF]/.test(S.name || '');
  ctx.textBaseline = 'top';
  if (bg) {
    if (!o.transparent) { const gr = ctx.createLinearGradient(0, 0, W, H); gr.addColorStop(0, bg[0]); gr.addColorStop(1, bg[1]); ctx.fillStyle = gr; ctx.fillRect(0, 0, W, H); }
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
  // النص الأصلي تحت الترجمة
  if (S.translated && o.orig && S.original) {
    ctx.fillStyle = c.line; ctx.fillRect(L, y, inner, 2); y += 22;
    setDir(ctx, true); ctx.font = F(700, 26); ctx.fillStyle = c.sub; ctx.fillText('النص الأصلي', R, y); y += 44;
    ctx.font = F(400, 32); let ol = wrap(ctx, S.original, inner); if (ol.length > 5) { ol = ol.slice(0, 5); ol[4].t += ' …'; }
    for (const ln of ol) { setDir(ctx, ln.rtl); ctx.fillText(ln.t, ln.rtl ? R : L, y); y += ln.t ? 48 : 24; }
    y += 24;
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
  if (S.date || o.brand) {
    if (S.date) { ctx.font = F(400, 30); ctx.fillStyle = c.sub; try { ctx.direction = 'rtl'; } catch (e) {} ctx.fillText(S.date, sx, y); setDir(ctx, rtl); }
    if (o.brand) {
      ctx.font = F(700, 30); ctx.fillStyle = c.ink; ctx.globalAlpha = .75;
      try { ctx.direction = isRTL(o.brand) ? 'rtl' : 'ltr'; } catch (e) {}
      ctx.textAlign = rtl ? 'left' : 'right'; ctx.fillText(o.brand, rtl ? L : R, y); ctx.globalAlpha = 1;
      setDir(ctx, rtl);
    }
    y += 48;
  }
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
  const c = THEMES[o.theme] || THEMES.dim;
  const oo = o.story ? { ...o, bg: o.bg || [c.card, c.card], transparent: true } : o;
  const probe = createCanvas(1080, 6000);
  const H = Math.ceil(render(probe.getContext('2d'), S, oo, 6000));
  const cv = createCanvas(1080, H);
  render(cv.getContext('2d'), S, oo, H);
  if (!o.story) return cv.encode('png');
  // مقاس ستوري 9:16: الكرت في النص على نفس الخلفية
  const SW = 1080, SH = 1920, bg = oo.bg, st = createCanvas(SW, SH), sx = st.getContext('2d');
  const gr = sx.createLinearGradient(0, 0, 0, SH); gr.addColorStop(0, bg[0]); gr.addColorStop(1, bg[1]); sx.fillStyle = gr; sx.fillRect(0, 0, SW, SH);
  const k = Math.min(1, (SH - 240) / H), dw = SW * k, dh = H * k;
  sx.drawImage(cv, (SW - dw) / 2, (SH - dh) / 2, dw, dh);
  return st.encode('png');
}

async function errorCard(msg, o) {
  await ensureFonts();
  const S = { name: 'تعذّر إنشاء الصورة', handle: '', avatar: null, verified: false,
    text: String(msg || 'خطأ غير معروف') + '\n\nتأكد إن الرابط لتغريدة أو بوست عام، وجرّب مرة ثانية.', media: [], quote: null, date: '' };
  return makeCard(S, { ...o, stats: false, logo: false });
}

async function cardFromLink(link, opts, meta = {}) {
  const x = link.match(/(?:x|twitter|fxtwitter|vxtwitter|fixupx)\.com\/[^/\s]+\/status(?:es)?\/(\d+)/);
  const ig = link.match(/instagram\.com\/(?:[^/\s]+\/)?(?:p|reel|reels|tv)\/([A-Za-z0-9_-]+)/);
  if (!x && !ig) throw new Error('الرابط مو تغريدة X ولا بوست إنستقرام');
  const [S] = await Promise.all([x ? fromX(x[1]) : fromIG(ig[1], /\/(reel|reels|tv)\//.test(link)), ensureFonts()]);
  if (opts.tr) await translate(S);
  meta.translated = !!S.translated; meta.trError = S.trError || null;
  return makeCard(S, opts);
}

module.exports = async (req, res) => {
  let opts = null;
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
    opts = {
      theme: THEMES[q.get('theme')] ? q.get('theme') : 'dim',
      bg: q.has('bg') && q.get('bg') in BGS ? BGS[q.get('bg')] : BGS.white,
      stats: q.get('stats') === '1',
      logo: q.get('logo') === '1',
      tr: q.get('tr') !== '0',
      orig: q.get('orig') !== '0',
      brand: q.has('brand') ? q.get('brand') : (process.env.BRAND || ''),
      story: q.get('size') === 'story'
    };
    const meta = {};
    const png = await cardFromLink(q.get('url') || '', opts, meta);
    if (q.get('debug') === 'tr') {
      res.statusCode = 200; res.setHeader('Content-Type', 'application/json; charset=utf-8'); res.setHeader('Cache-Control', 'no-store');
      res.end(JSON.stringify({ translated: !!meta.translated, error: meta.trError || null, log: trLog.slice(-10), models: GEMINI_MODELS }, null, 2)); return;
    }
    res.statusCode = 200;
    res.setHeader('Content-Type', 'image/png');
    // لو فشلت الترجمة ما نخزّن الصورة، عشان المحاولة الجاية تترجم
    res.setHeader('Cache-Control', meta.trError ? 'no-store' : 'public, max-age=300, s-maxage=600');
    if (meta.trError) res.setHeader('X-Translate-Error', encodeURIComponent(meta.trError).slice(0, 500));
    res.end(png);
  } catch (e) {
    // الخطأ يرجع كصورة عشان يبان في الاختصار
    try {
      const png = await errorCard(e && e.message || e, opts || { theme: 'dim', bg: BGS.white });
      res.statusCode = 200;
      res.setHeader('Content-Type', 'image/png');
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('X-Card-Error', encodeURIComponent(String(e && e.message || e)));
      res.end(png);
    } catch (e2) {
      res.statusCode = 400;
      res.setHeader('Content-Type', 'text/plain; charset=utf-8');
      res.end('خطأ: ' + (e && e.message || e));
    }
  }
};
module.exports.makeCard = makeCard;
module.exports.render = render;
module.exports.errorCard = errorCard;
