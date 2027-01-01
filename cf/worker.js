// مولّد تلقائيًا من api/media.js: Cloudflare Worker (الخفيف: القائمة والمعلومات والروابط والوسم)
import { Buffer } from 'node:buffer';
import * as nodeCrypto from 'node:crypto';
import * as nodeZlib from 'node:zlib';
import { env as CFENV } from 'cloudflare:workers';
const process = { env: CFENV };

globalThis.Buffer = globalThis.Buffer || Buffer;
const __mods = { crypto: nodeCrypto, zlib: nodeZlib, path: { join: (...a) => a.join('/') }, fs: { existsSync: () => false, readFileSync() { throw new Error('no fs'); } } };
const __req = n => { if (n in __mods) return __mods[n]; throw new Error('غير متوفر على Cloudflare: ' + n); };
const __media = (function (require, module, exports) {
// GET /api/media?url=<أي رابط>&mode=auto|avatar&only=video|photo
//   &kind=stories|highlights|hllist|highlight(&hid=)|posts|avatar   (لرابط حساب إنستقرام)  &max=عدد البوستات (افتراضي 50، أقصى 500)
//   &kind=posts (لرابط حساب تيك توك)   &redirect=1 يحوّل مباشرة للملف
//   &tag=1  الصور تنكتب فيها @الحساب ككابشن عشان تنبحث في تطبيق الصور
//   &info=1                     يرجّع العدد ورقم الستوري المحددة بس
//   كل عنصر فيه thumb (صورة مصغرة) و post (رقم البوست). info=1 يرجّع posts: غلاف لكل بوست، و &pick=… يحمّل المختار
//   &sel=one|all|toend|next|range  (&n=عدد بعد المحددة) (&from=&to= للمخصص)
// يرجّع JSON: { items: [{ url, type: "video"|"photo", name }], source, error? }
//
// auto:
//   - رابط بوست/فيديو (X، إنستقرام، تيك توك، يوتيوب، سناب سبوتلايت…) ← cobalt بأعلى جودة
//   - ستوري إنستقرام / هايلايت / حساب إنستقرام ← كل الستوريات (يحتاج IG_SESSIONID)
//   - حساب سناب ← الستوريات العامة (وإذا ما فيه، صورة البروفايل)
//   - حساب X / تيك توك ← صورة البروفايل
// avatar: صورة البروفايل بأعلى دقة لأي رابط حساب أو بوست
//
// إعدادات Vercel:
//   COBALT_URL      اختياري: رابط نسخة cobalt لباقي المنصات (يوتيوب، فيسبوك…)
//   COBALT_API_KEY  اختياري، إذا حميت cobalt بمفتاح
//   IG_SESSIONID    انحذف من Vercel (13 ديسمبر): كوكيز إنستقرام تبقى في الجوال بس (اختصار «ستوري»)

const IG_APP_ID = '936619743392459';
const UA_WEB = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const UA_IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1';

class UserError extends Error {}
const fail = msg => { throw new UserError(msg); };
// خطأ يقول للاختصار «جرّب مسار الجوال بالكوكيز» (fallback=phone)
const failPhone = msg => { const e = new UserError(msg); e.fallback = 'phone'; throw e; };

// إنستقرام يرد 302 لنفس الرابط عشان يحط كوكيز (csrftoken وغيره)؛ نجمعها ونعيد الطلب
async function fetchJar(url, opts = {}) {
  const headers = { ...(opts.headers || {}) };
  const jar = {};
  (headers.Cookie || '').split(/;\s*/).forEach(c => { const i = c.indexOf('='); if (i > 0) jar[c.slice(0, i)] = c.slice(i + 1); });
  let u = url, r;
  for (let k = 0; k < 5; k++) {
    headers.Cookie = Object.entries(jar).map(([a, b]) => a + '=' + b).join('; ');
    if (jar.csrftoken) headers['X-CSRFToken'] = jar.csrftoken;
    r = await fetch(u, { ...opts, headers, redirect: 'manual', signal: AbortSignal.timeout(15000) });
    const sc = typeof r.headers.getSetCookie === 'function' ? r.headers.getSetCookie() : [];
    sc.forEach(line => { const m = line.match(/^([^=;\s]+)=([^;]*)/); if (m && m[2] && m[2] !== '""') jar[m[1]] = m[2]; });
    if (r.status < 300 || r.status >= 400) return r;
    const loc = r.headers.get('location'); if (!loc) return r;
    if (/accounts\/login|challenge/.test(loc)) return r;
    u = new URL(loc, u).toString();
  }
  return r;
}
async function getJSON(url, opts = {}) {
  const r = opts.headers && opts.headers.Cookie ? await fetchJar(url, opts) : await fetch(url, { ...opts, signal: AbortSignal.timeout(20000) });
  const t = await r.text();
  let j = null; try { j = JSON.parse(t); } catch (e) {}
  return { ok: r.ok, status: r.status, json: j, text: t };
}
async function getHTML(url, ua = UA_WEB, extra = {}) {
  const r = await fetch(url, { headers: { 'User-Agent': ua, 'Accept-Language': 'en-US,en;q=0.9', ...extra }, signal: AbortSignal.timeout(20000) });
  const sc = typeof r.headers.getSetCookie === 'function' ? r.headers.getSetCookie() : [];
  return { ok: r.ok, status: r.status, text: await r.text(), setCookie: sc };
}
const tag = (arr, account) => { arr.account = account || arr.account || ''; return arr; };
const small = arr => (arr || []).slice().sort((a, b) => (a.width || 0) - (b.width || 0)).find(x => (x.width || 0) >= 240) || (arr || [])[0];
const best = arr => (arr || []).slice().sort((a, b) => (b.width || 0) * (b.height || 0) - (a.width || 0) * (a.height || 0))[0];

// ---------- cobalt: البوستات والفيديوهات من كل المنصات ----------
async function viaCobalt(link) {
  const base = process.env.COBALT_URL;
  if (!base) fail('COBALT_URL غير مضبوط في Vercel');
  const headers = { 'Accept': 'application/json', 'Content-Type': 'application/json' };
  if (process.env.COBALT_API_KEY) headers.Authorization = 'Api-Key ' + process.env.COBALT_API_KEY;
  const { json, status, text } = await getJSON(base, {
    method: 'POST', headers,
    body: JSON.stringify({ url: link, videoQuality: 'max', audioFormat: 'best', downloadMode: 'auto', filenameStyle: 'basic' })
  });
  if (!json) fail(`cobalt ما رد (HTTP ${status}). ممكن نايم، جرّب بعد دقيقة. ${text.slice(0, 120)}`);
  if (json.status === 'error') fail('cobalt: ' + ((json.error && json.error.code) || 'خطأ'));
  if (json.status === 'tunnel' || json.status === 'redirect') {
    const f = json.filename || '';
    return [{ url: json.url, type: /\.(jpe?g|png|webp|gif)$/i.test(f) ? 'photo' : 'video', name: f }];
  }
  if (json.status === 'picker') {
    return (json.picker || []).map(p => ({ url: p.url, type: p.type === 'photo' ? 'photo' : 'video' }));
  }
  fail('cobalt رجّع رد غير متوقع: ' + json.status);
}

// ---------- إنستقرام ----------
function igHeaders(withSession) {
  const h = { 'User-Agent': UA_WEB, 'x-ig-app-id': IG_APP_ID, 'Accept': '*/*', 'Accept-Language': 'en-US,en;q=0.9', 'Referer': 'https://www.instagram.com/' };
  const sid = process.env.IG_SESSIONID;
  if (withSession && sid) {
    // ننظف القيمة: مسافات أو أسطر أو علامات تنصيص منسوخة بالغلط تخرب الطلب
    let v = String(sid).replace(/^\s*sessionid\s*=\s*/i, '').replace(/[\s"';]/g, '');
    if (!/%3A/i.test(v)) v = v.replace(/:/g, '%3A');
    v = v.replace(/[^\x21-\x7E]/g, '');
    const uid = (v.match(/^(\d+)%3A/i) || [])[1];
    h.Cookie = 'sessionid=' + v + (uid ? '; ds_user_id=' + uid : '');
  }
  return h;
}
const UA_IGAPP = 'Instagram 309.1.0.41.113 Android (31/12; 420dpi; 1080x2209; samsung; SM-G991B; o1s; exynos2100; en_US; 541635890)';
async function igUser(username) {
  const seen = [];
  const sess = !!process.env.IG_SESSIONID;
  const U = encodeURIComponent(username);
  const app = ws => ({ ...igHeaders(ws), 'User-Agent': UA_IGAPP });
  const pickUser = j => j && ((j.data && j.data.user) || (j.graphql && j.graphql.user) || (j.user && j.user.username ? j.user : null));
  const tries = [];
  if (sess) {
    tries.push(['www+s', 'https://www.instagram.com/api/v1/users/web_profile_info/?username=' + U, igHeaders(true)]);
    tries.push(['i+app', 'https://i.instagram.com/api/v1/users/web_profile_info/?username=' + U, app(true)]);
    tries.push(['a1+s', 'https://www.instagram.com/' + U + '/?__a=1&__d=dis', igHeaders(true)]);
  }
  tries.push(['www', 'https://www.instagram.com/api/v1/users/web_profile_info/?username=' + U, igHeaders(false)]);
  tries.push(['i+app0', 'https://i.instagram.com/api/v1/users/web_profile_info/?username=' + U, app(false)]);
  for (const [name, url, headers] of tries) {
    try {
      const { json, status } = await getJSON(url, { headers });
      const u = pickUser(json);
      if (u) return u;
      seen.push(name + ':' + status + (json && json.message ? '/' + String(json.message).slice(0, 30) : ''));
    } catch (e) { seen.push(name + ':err'); }
  }
  // صفحة الحساب نفسها فيها رقمه (profilePage_ / profile_id)
  for (const [name, ws, ua] of [['html+s', true, UA_WEB], ['html', false, UA_IPHONE], ['html+app', true, UA_IPHONE]]) {
    if (ws && !sess) continue;
    try {
      const headers = { ...igHeaders(ws), 'User-Agent': ua, 'Accept': 'text/html,application/xhtml+xml' };
      delete headers['x-ig-app-id'];
      const r = ws ? await fetchJar('https://www.instagram.com/' + U + '/', { headers }) : await fetch('https://www.instagram.com/' + U + '/', { headers, signal: AbortSignal.timeout(15000) });
      const t = await r.text();
      const m = t.match(/profilePage_(\d+)/) || t.match(/"profile_id":"?(\d+)/) || t.match(/"target_id":"?(\d+)/) || t.match(/instagram:\/\/user\?username=[^"]*?&amp;id=(\d+)/);
      if (m) {
        const id = m[1];
        if (sess) { try { const r2 = await getJSON('https://i.instagram.com/api/v1/users/' + id + '/info/', { headers: app(true) }); const u = r2.json && r2.json.user; if (u) return { ...u, id, profile_pic_url_hd: (u.hd_profile_pic_url_info && u.hd_profile_pic_url_info.url) || u.profile_pic_url }; } catch (e) {} }
        const pic = (t.match(/<meta property="og:image" content="([^"]+)"/) || [])[1];
        return { id, username, profile_pic_url: pic ? pic.replace(/&amp;/g, '&') : '' };
      }
      seen.push(name + ':' + r.status + '/noid');
    } catch (e) { seen.push(name + ':err'); }
  }
  // مع الجلسة: البحث يعطينا رقم الحساب، وبعدين معلوماته
  if (sess) {
    for (const [name, url, headers] of [
      ['srch', 'https://www.instagram.com/web/search/topsearch/?context=user&query=' + U, igHeaders(true)],
      ['srch2', 'https://i.instagram.com/api/v1/users/search/?q=' + U, app(true)]
    ]) {
      try {
        const { json, status } = await getJSON(url, { headers });
        const list = json ? (json.users || []).map(x => x.user || x) : [];
        const hit = list.find(x => x && x.username && x.username.toLowerCase() === username.toLowerCase());
        if (!hit) { seen.push(name + ':' + status + '/' + list.length); continue; }
        const id = String(hit.pk || hit.pk_id || hit.id);
        try {
          const r2 = await getJSON('https://i.instagram.com/api/v1/users/' + id + '/info/', { headers: app(true) });
          const u = r2.json && r2.json.user;
          if (u) return { ...u, id, profile_pic_url_hd: (u.hd_profile_pic_url_info && u.hd_profile_pic_url_info.url) || u.profile_pic_url };
        } catch (e) {}
        return { id, username: hit.username, profile_pic_url: hit.profile_pic_url };
      } catch (e) { seen.push(name + ':err'); }
    }
  }
  fail('ما قدرت أجيب حساب إنستقرام ' + username + ' (' + seen.join(' ') + ')');
}
async function igAvatar(username) { return tag(await igAvatarRaw(username), username); }
async function igAvatarRaw(username) {
  const u = await igUser(username);
  let url = u.profile_pic_url_hd || u.profile_pic_url;
  if (process.env.IG_SESSIONID && u.id) {
    // بالجلسة نقدر نجيب النسخة الأعلى دقة
    const { json } = await getJSON(`https://i.instagram.com/api/v1/users/${u.id}/info/`, { headers: igHeaders(true) });
    const hd = json && json.user && (json.user.hd_profile_pic_url_info || best(json.user.hd_profile_pic_versions));
    if (hd && hd.url) url = hd.url;
  }
  if (!url) fail('ما لقيت صورة البروفايل');
  return [{ url, type: 'photo', name: username + '_profile.jpg' }];
}
async function igReels(reelId, onlyPk) {
  if (!process.env.IG_SESSIONID) fail('الستوريات تحتاج IG_SESSIONID من حساب إنستقرام الثانوي (في Vercel)');
  // نفس طريقة yt-dlp: الستوريات من i.instagram.com مع هيدرات الموقع
  const R = encodeURIComponent(reelId);
  const web = { ...igHeaders(true), 'X-ASBD-ID': '198387', 'X-IG-WWW-Claim': '0', 'X-Requested-With': 'XMLHttpRequest', 'Origin': 'https://www.instagram.com' };
  const tries = [
    ['i', 'https://i.instagram.com/api/v1/feed/reels_media/?reel_ids=' + R, web],
    ['i+app', 'https://i.instagram.com/api/v1/feed/reels_media/?reel_ids=' + R, { ...web, 'User-Agent': UA_IGAPP }],
    ['www', 'https://www.instagram.com/api/v1/feed/reels_media/?reel_ids=' + R, web]
  ];
  let json = null; const seen = [];
  for (const [name, url, headers] of tries) {
    try {
      const r = await getJSON(url, { headers });
      const j = r.json;
      const has = j && ((j.reels && Object.keys(j.reels).length) || (j.reels_media && j.reels_media.length));
      if (has) { json = j; break; }
      seen.push(name + ':' + r.status + (j ? '/' + String(j.message || j.status || 'empty').slice(0, 40) : ''));
    }
    catch (e) { seen.push(name + ':err'); }
  }
  if (!json) fail('إنستقرام رفض طلب الستوريات (' + seen.join(' ') + ')');
  if (json.message === 'login_required' || json.require_login) fail('جلسة إنستقرام انتهت: حدّث IG_SESSIONID');
  return parseReel(json, reelId, onlyPk);
}
// يحوّل رد إنستقرام (reels_media) لقائمة ملفات. يُستخدم كمان لما الجوال نفسه يجيب الرد ويرسله
// صفحة /stories/<user>/ فيها JSON جاهز: "xdt_api__v1__feed__reels_media":{"reels_media":[...]}
// روابط صور الستوري طويلة والاختصارات تقصّها فيطلع "Bad URL hash".
// التوقيع الجديد يكفيه stp + _nc_zt + _nc_ss + _nc_ct (تجربة فعلية)
function shortIgImg(url) {
  try {
    const u = new URL(url);
    if (!u.searchParams.get('_nc_ss') || !u.searchParams.get('_nc_ct')) return url;
    const keep = ['stp', '_nc_zt', '_nc_ss', '_nc_ct'];
    const n = new URL(u.origin + u.pathname);
    keep.forEach(k => { const v = u.searchParams.get(k); if (v != null) n.searchParams.set(k, v); });
    return n.toString();
  } catch (e) { return url; }
}
function igReelsFromHtml(html) {
  const key = '"xdt_api__v1__feed__reels_media":';
  let from = 0;
  while (true) {
    const k = html.indexOf(key, from);
    if (k < 0) return null;
    let i = k + key.length; while (html[i] === ' ') i++;
    if (html[i] !== '{') { from = i; continue; }
    let depth = 0, inStr = false, esc = false, j = i;
    for (; j < html.length; j++) {
      const c = html[j];
      if (inStr) { if (esc) esc = false; else if (c === '\\') esc = true; else if (c === '"') inStr = false; continue; }
      if (c === '"') inStr = true; else if (c === '{') depth++; else if (c === '}') { if (--depth === 0) break; }
    }
    try {
      const o = JSON.parse(html.slice(i, j + 1));
      if (o && o.reels_media && o.reels_media.length && (o.reels_media[0].items || []).length) return o.reels_media;
    } catch (e) {}
    from = j;
  }
}

// البوستات: صفحة /p/<code>/ وهي مسجّلة دخول فيها "xdt_api__v1__media__shortcode__web_info":{"items":[…]}
function igPostItemFromHtml(html) {
  const key = '"xdt_api__v1__media__shortcode__web_info":';
  let from = 0;
  while (true) {
    const k = html.indexOf(key, from); if (k < 0) return null;
    let i = k + key.length; while (html[i] === ' ') i++;
    if (html[i] !== '{') { from = i; continue; }
    let depth = 0, inStr = false, esc = false, j = i;
    for (; j < html.length; j++) {
      const c = html[j];
      if (inStr) { if (esc) esc = false; else if (c === '\\') esc = true; else if (c === '"') inStr = false; continue; }
      if (c === '"') inStr = true; else if (c === '{') depth++; else if (c === '}') { if (--depth === 0) break; }
    }
    try { const o = JSON.parse(html.slice(i, j + 1)); if (o && o.items && o.items[0]) return o.items[0]; } catch (e) {}
    from = j;
  }
}

// الهايلايت: الصفحة فيها "xdt_api__v1__feed__reels_media__connection":{"edges":[{"node":{…items}}]}
function igReelsFromHtmlAny(html) {
  const a = igReelsFromHtml(html); if (a) return a;
  const key = '"xdt_api__v1__feed__reels_media__connection":';
  let from = 0;
  while (true) {
    const k = html.indexOf(key, from); if (k < 0) return null;
    let i = k + key.length; while (html[i] === ' ') i++;
    let depth = 0, inStr = false, esc = false, j = i;
    for (; j < html.length; j++) {
      const c = html[j];
      if (inStr) { if (esc) esc = false; else if (c === '\\') esc = true; else if (c === '"') inStr = false; continue; }
      if (c === '"') inStr = true; else if (c === '{') depth++; else if (c === '}') { if (--depth === 0) break; }
    }
    try {
      const o = JSON.parse(html.slice(i, j + 1));
      const nodes = ((o && o.edges) || []).map(e => e && e.node).filter(n => n && (n.items || []).length);
      if (nodes.length) return nodes;
    } catch (e) {}
    from = j;
  }
}

function parseReel(json, reelId, onlyPk) {
  if (!json || json.message === 'login_required' || json.require_login) fail('جلسة إنستقرام في الاختصار انتهت: سجّل دخول من جديد وحدّث القيمة');
  let reel = (json.reels && (json.reels[reelId] || Object.values(json.reels)[0])) || (json.reels_media && json.reels_media[0]);
  // شكل GraphQL (نفس طريقة instaloader): data.reels_media[0].items
  const gq = json.data && (json.data.reels_media || (json.data.xdt_api__v1__feed__reels_media && json.data.xdt_api__v1__feed__reels_media.reels_media));
  if (!reel && gq && gq.length) {
    const r0 = gq[0];
    const bestRes = a => (a || []).slice().sort((x, y) => (y.config_width || y.width || 0) - (x.config_width || x.width || 0))[0];
    reel = { user: r0.owner || r0.user, items: (r0.items || []).map(n => {
      if (n.image_versions2 || n.video_versions) return n; // شكل REST داخل GraphQL
      const vid = n.is_video && bestRes(n.video_resources);
      const img = bestRes(n.display_resources);
      return { pk: n.id, media_type: vid ? 2 : 1,
        video_versions: vid ? [{ url: vid.src, width: vid.config_width || 0, height: vid.config_height || 0 }] : undefined,
        image_versions2: { candidates: [{ url: (img && img.src) || n.display_url, width: (img && img.config_width) || 1080, height: (img && img.config_height) || 1920 }] } };
    }) };
  }
  // أشكال ثانية: feed/user/ID/story (reel) أو media/ID/info (items)
  if (!reel && json.reel) reel = json.reel;
  if (!reel && Array.isArray(json.items) && json.items.length) reel = { items: json.items, user: json.items[0].user };
  let items = (reel && reel.items) || [];
  if (!items.length) fail('ما فيه ستوريات حالياً عند هذا الحساب');
  const out = items.map(it => {
    const isVid = it.media_type === 2 && it.video_versions && it.video_versions.length;
    const m = isVid ? best(it.video_versions) : best(it.image_versions2 && it.image_versions2.candidates);
    const th = small(it.image_versions2 && it.image_versions2.candidates);
    return { url: m && m.url, type: isVid ? 'video' : 'photo', name: `${it.pk}.${isVid ? 'mp4' : 'jpg'}`, id: 'ig' + it.pk, thumb: th && th.url,
      sel: !!onlyPk && (String(it.pk) === String(onlyPk) || String(it.id || '').startsWith(String(onlyPk))) };
  }).filter(x => x.url);
  if (onlyPk && !out.some(x => x.sel)) fail('الستوري المحددة انتهت أو انحذفت');
  const tagged = tag(out, reel && reel.user && reel.user.username); tagged.story = true; // ستوري/هايلايت: يقبل الدمج
  return tagged;
}
// قائمة الهايلايتس (العناوين) عشان تختار وحدة مثل ما تسوي داخل الحساب
async function igHighlightList(username) {
  if (!process.env.IG_SESSIONID) fail('الهايلايتس تحتاج IG_SESSIONID في Vercel');
  const u = await igUser(username);
  const { json } = await getJSON(`https://www.instagram.com/api/v1/highlights/${u.id}/highlights_tray/`, { headers: igHeaders(true) });
  const tray = (json && json.tray) || [];
  if (!tray.length) fail('ما عند الحساب هايلايتس');
  return tray.map(t => ({ id: String(t.id).replace(/^highlight:/, ''), title: t.title || 'بدون عنوان', count: t.media_count || 0 }));
}

// كل الهايلايتس (الستوريات المثبتة) للحساب
async function igHighlights(username) {
  if (!process.env.IG_SESSIONID) fail('الهايلايتس تحتاج IG_SESSIONID في Vercel');
  const u = await igUser(username);
  const { json } = await getJSON(`https://www.instagram.com/api/v1/highlights/${u.id}/highlights_tray/`, { headers: igHeaders(true) });
  const ids = ((json && json.tray) || []).map(t => String(t.id)).filter(Boolean);
  if (!ids.length) fail('ما عند الحساب هايلايتس');
  const out = [];
  for (let i = 0; i < ids.length; i += 10) {
    const qs = ids.slice(i, i + 10).map(id => 'reel_ids=' + encodeURIComponent(id.startsWith('highlight:') ? id : 'highlight:' + id)).join('&');
    const { json: r } = await getJSON('https://www.instagram.com/api/v1/feed/reels_media/?' + qs, { headers: igHeaders(true) });
    const reels = (r && r.reels) || {};
    for (const id of ids.slice(i, i + 10)) {
      const reel = reels[id.startsWith('highlight:') ? id : 'highlight:' + id];
      for (const it of (reel && reel.items) || []) {
        const vid = it.media_type === 2 && it.video_versions && it.video_versions.length;
        const m = vid ? best(it.video_versions) : best(it.image_versions2 && it.image_versions2.candidates);
        const th = small(it.image_versions2 && it.image_versions2.candidates);
        if (m && m.url) out.push({ url: m.url, type: vid ? 'video' : 'photo', name: `ig_${username}_hl_${out.length + 1}.${vid ? 'mp4' : 'jpg'}`, id: 'ig' + it.pk, thumb: th && th.url });
      }
    }
  }
  if (!out.length) fail('ما قدرت أجيب محتوى الهايلايتس');
  return tag(out, username);
}

// كل بوستات الحساب (من الأحدث)، بحد أقصى max بوست
async function igAllPosts(username, max) {
  if (!process.env.IG_SESSIONID) fail('تحميل كل البوستات يحتاج IG_SESSIONID في Vercel');
  const u = await igUser(username);
  const out = []; let maxId = ''; let posts = 0;
  for (let page = 0; page < 40 && posts < max; page++) {
    const { json } = await getJSON(`https://www.instagram.com/api/v1/feed/user/${u.id}/?count=33${maxId ? '&max_id=' + encodeURIComponent(maxId) : ''}`, { headers: igHeaders(true) });
    const items = (json && json.items) || [];
    if (!items.length) break;
    for (const it of items) {
      if (posts >= max) break;
      posts++;
      for (const m of igItemMedia(it, `ig_${username}_${posts}`)) out.push(m);
    }
    if (!json.more_available || !json.next_max_id) break;
    maxId = json.next_max_id;
  }
  if (!out.length) fail('ما قدرت أجيب بوستات الحساب (ممكن خاص)');
  return tag(out, username);
}

// ستوريات إنستقرام عن طريق Apify (رصيد مجاني 5$ بالشهر ≈ 1000 ستوري)
const APIFY_ACTOR = process.env.APIFY_ACTOR || 'gordian~instagram-story-scraper';
function pickMedia(o) {
  // أول شي الحقول المعروفة (videoUrl/imageUrl أو شكل إنستقرام الأصلي)
  const g = (...ks) => { for (const k of ks) { const v = k.split('.').reduce((a, b) => a == null ? a : a[b], o); if (typeof v === 'string' && /^https?:\/\//.test(v)) return v; } return ''; };
  const v = g('videoUrl', 'video_url', 'videoURL', 'video_versions.0.url', 'video.url');
  if (v) return { url: v, type: 'video' };
  const im = g('image_url_hd', 'imageUrl', 'image_url', 'imageURL', 'display_url', 'image_versions2.candidates.0.url', 'image.url');
  if (im) return { url: im, type: 'photo' };
  // نطلع رابط الفيديو أو الصورة من أي شكل رد
  const vids = [], pics = [];
  const walk = (v, k) => {
    if (!v) return;
    if (typeof v === 'string') {
      if (!/^https?:\/\//.test(v)) return;
      const key = (k || '').toLowerCase();
      if (/\.mp4|video/.test(v) && !/thumb|preview/.test(key) || /video/.test(key) && !/thumb|preview|cover/.test(key)) vids.push(v);
      else if (/\.(jpe?g|webp|heic|png)|cdninstagram|fbcdn/.test(v) && !/profile|avatar|thumb/.test(key)) pics.push(v);
      return;
    }
    if (Array.isArray(v)) return v.forEach(x => walk(x, k));
    if (typeof v === 'object') for (const [kk, vv] of Object.entries(v)) walk(vv, kk);
  };
  walk(o, '');
  return vids.length ? { url: vids[0], type: 'video' } : pics.length ? { url: pics[0], type: 'photo' } : null;
}
// لو نفس الحساب انسحب خلال آخر 15 دقيقة نستخدم نتيجته (الاختصار أحياناً يطلب مرتين) — مجاني
async function apifyRecent(username) {
  const tk = encodeURIComponent(process.env.APIFY_TOKEN);
  try {
    const r = await fetch(`https://api.apify.com/v2/acts/${APIFY_ACTOR}/runs?desc=1&limit=5&status=SUCCEEDED&token=${tk}`, { signal: AbortSignal.timeout(8000) });
    const runs = ((await r.json()).data || {}).items || [];
    for (const run of runs) {
      if (Date.now() - new Date(run.startedAt).getTime() > 15 * 60 * 1000) break;
      const inp = await (await fetch(`https://api.apify.com/v2/key-value-stores/${run.defaultKeyValueStoreId}/records/INPUT?token=${tk}`, { signal: AbortSignal.timeout(6000) })).json().catch(() => null);
      const names = inp ? [inp.username].concat(inp.usernames || []).filter(Boolean).map(x => String(x).toLowerCase()) : [];
      if (names.includes(username.toLowerCase())) {
        const d = await fetch(`https://api.apify.com/v2/datasets/${run.defaultDatasetId}/items?token=${tk}`, { signal: AbortSignal.timeout(10000) });
        const arr = await d.json().catch(() => null);
        if (Array.isArray(arr)) return arr;
      }
    }
  } catch (e) {}
  return null;
}
// كل أداة تقبل حقول مختلفة بالضبط (بعضها يرفض أي حقل زايد)
function apifyInput(u) {
  const a = APIFY_ACTOR;
  if (/igview/.test(a)) return { username: u, includeUserInfo: false, includeStickers: false };
  if (/lance_api/.test(a)) return { usernames: [u], includeFullStoryData: false };
  if (/afanasenko/.test(a)) return { operationMode: 'storiesByUsername', usernames: [u], maxAccounts: 1 };
  if (/gordian/.test(a)) return { usernames: [u], extractCaptionText: false };
  return { usernames: [u] };
}
async function apifyStories(username, storyPk) {
  let cached = await apifyRecent(username);
  if (cached) return apifyParse(cached, username, storyPk);
  const url = `https://api.apify.com/v2/acts/${APIFY_ACTOR}/run-sync-get-dataset-items?timeout=50&token=${encodeURIComponent(process.env.APIFY_TOKEN)}`;
  const r = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(apifyInput(username)), signal: AbortSignal.timeout(55000) });
  const t = await r.text();
  let arr = null; try { arr = JSON.parse(t); } catch (e) {}
  if (!Array.isArray(arr)) fail('خدمة Apify ردت بخطأ (HTTP ' + r.status + '): ' + t.slice(0, 120));
  return apifyParse(arr, username, storyPk);
}
function apifyParse(arr, username, storyPk) {
  const out = []; const nowS = Date.now() / 1000; let stale = 0;
  arr.forEach((it, i) => {
    // نتجاهل الستوريات المنتهية (نسخ قديمة محفوظة عند الخدمة)
    const exp = +(it.expiring_at || it.expiresAt || it.expires_at || 0);
    if (exp && exp < nowS) { stale++; return; }
    const m = pickMedia(it); if (!m) return;
    const pk = String(it.pk || it.id || it.story_id || it.storyId || i);
    out.push({ url: m.url, type: m.type, name: `${pk}.${m.type === 'video' ? 'mp4' : 'jpg'}`, id: 'ig' + pk, sel: !!storyPk && pk.includes(String(storyPk)) });
  });
  if (!out.length) fail(stale ? `خدمة Apify رجّعت ستوريات قديمة منتهية (${stale}) بدل الحالية` : 'ما فيه ستوريات حالياً عند ' + username);
  return tag(out, username);
}
async function igStories(username, storyPk) {
  if (process.env.APIFY_TOKEN) return apifyStories(username, storyPk);
  // لو الرابط رابط ستوري: نعرف صاحب الحساب من الستوري نفسها (أضمن)
  if (storyPk && process.env.IG_SESSIONID) {
    try {
      const { json } = await getJSON(`https://www.instagram.com/api/v1/media/${storyPk}/info/`, { headers: igHeaders(true) });
      const it = json && json.items && json.items[0];
      const uid = it && it.user && (it.user.pk || it.user.pk_id || it.user.id);
      if (uid) {
        try { return tag(await igReels(String(uid), storyPk), (it.user.username || username)); }
        catch (e) {
          // ما قدرنا نجيب كل الستوريات: على الأقل نرجع الستوري اللي أرسلتها
          const isVid = it.video_versions && it.video_versions.length;
          const m = isVid ? best(it.video_versions) : best(it.image_versions2 && it.image_versions2.candidates);
          if (m && m.url) return tag([{ url: m.url, type: isVid ? 'video' : 'photo', name: `${it.pk}.${isVid ? 'mp4' : 'jpg'}`, id: 'ig' + it.pk, sel: true }], it.user.username || username);
          throw e;
        }
      }
    } catch (e) { if (e instanceof UserError) throw e; }
  }
  const u = await igUser(username);
  return igReels(String(u.id), storyPk);
}

// ---------- سناب شات ----------
function nextData(html) {
  const m = html.match(/<script id="__NEXT_DATA__"[^>]*>([\s\S]*?)<\/script>/);
  try { return m ? JSON.parse(m[1]) : null; } catch (e) { return null; }
}
function snapUnescape(t) {
  return t.replace(/\\\\"/g, '"').replace(/\\"/g, '"').replace(/\\u0026/g, '&').replace(/\\\//g, '/');
}
// من الشكل الجديد: سبوتلايت (rawSnapId + posterUrl + videoUrl) والستوري (snapList/snapUrls إن وجدت)
function snapFromRsc(un, username, link) {
  const items = [], seen = new Set();
  const add = (url, type, kind, id, thumb) => {
    if (!url || seen.has(url)) return; seen.add(url);
    items.push({ url, type, name: `snap_${username}_${kind}_${items.length + 1}.${type === 'video' ? 'mp4' : 'jpg'}`, id: 'sn' + (id || url.split('?')[0].slice(-40)), thumb: thumb || (type === 'photo' ? url : ''), kind, sel: !!(id && link && link.includes(id)) });
  };
  // الشكل الجديد: "playback":{"kind":"story","sequence":{"items":[{"kind":"video","id":"…","src":"…"}…]}
  const blocks = [...un.matchAll(/"playback":\{"kind":"story","sequence":\{"items":\[/g)].map(m => m.index);
  const groups = { story: [], highlight: [] };
  const blockLists = []; let entryFound = false;
  blocks.forEach((start, bi) => {
    const end = Math.min(bi + 1 < blocks.length ? blocks[bi + 1] : un.length, start + 60000);
    const seg = un.slice(start, end);
    // الستوري الحالية داخل "entry":{…,"href":"/@user/<id>"} قبلها مباشرة؛ الهايلايت رابطه فيه /highlight/ بعدها
    const before = un.slice(Math.max(0, start - 600), start);
    const isEntry = /"entry":\{[^{}]*"href":"\/@[^"/]+\/[^"/]+"[^{}]*$/.test(before);
    // الستوري الحالية = البلوك اللي داخل "entry" بس؛ أي شي ثاني هايلايت
    const kind = isEntry ? 'story' : 'highlight';
    entryFound = entryFound || isEntry;
    const list = [];
    for (const m of seg.matchAll(/\{"kind":"(video|image)","id":"([^"]+)","src":"(https:[^"]+)"/g)) list.push([m[1], m[2], m[3]]);
    blockLists.push([kind, list]);
  });
  // احتياط: لو ما لقينا entry، أول بلوك هو الستوري الحالية
  if (!entryFound && blockLists.length) blockLists[0][0] = 'story';
  for (const [k, list] of blockLists) for (const it of list) groups[k].push(it);
  for (const k of ['story', 'highlight']) for (const [t, id, src] of groups[k]) add(src, t === 'video' ? 'video' : 'photo', k, id, t === 'image' ? src : '');
  // ستوري بالشكل القديم لو ظهرت داخل الصفحة
  for (const m of un.matchAll(/"snapId":\{"value":"([^"]+)"\}[^{}]*?"snapMediaType":(\d)[^{}]*?"snapUrls":\{"mediaUrl":"([^"]+)"(?:,"mediaPreviewUrl":\{"value":"([^"]+)"\})?/g)) add(m[3], m[2] === '1' ? 'video' : 'photo', 'story', m[1], m[4]);
  // سبوتلايت
  for (const m of un.matchAll(/"rawSnapId":"([^"]+)"[^{}]*?"posterUrl":"([^"]+)","videoUrl":"([^"]+)"/g)) add(m[3], 'video', 'spotlight', m[1], m[2]);
  return items;
}
async function snapPage(username) {
  const seen = [];
  const urls = [`https://www.snapchat.com/@${username}`, `https://www.snapchat.com/add/${username}`, `https://story.snapchat.com/@${username}`];
  for (const ua of [UA_IPHONE, UA_WEB]) {
    for (const u of urls) {
      try {
        const { status, text } = await getHTML(u, ua, { 'Accept': 'text/html,application/xhtml+xml' });
        const d = nextData(text);
        const pp = d && d.props && d.props.pageProps;
        if (pp && (pp.userProfile || pp.story || pp.curatedHighlights || pp.spotlightHighlights)) return pp;
        // الشكل الجديد لموقع سناب (Next App Router): البيانات داخل __next_f مهرّبة
        if (status === 200 && text.includes('__next_f') && /sc-cdn\.net/.test(text)) return { _rsc: snapUnescape(text) };
        seen.push(status + (d ? (pp ? '/np' : '/nd') : '/nx'));
      } catch (e) { seen.push('err'); }
    }
  }
  if (seen.every(x => /^404/.test(x))) fail('حساب سناب غير موجود: ' + username);
  fail('ما قدرت أفتح حساب سناب: ' + username + ' (' + seen.join(' ') + ')');
}
function snapAvatarFrom(pp) {
  if (pp._rsc) { const m = pp._rsc.match(/"profilePictureUrl":"(https:[^"]+)"/); return m ? [{ url: m[1], type: 'photo', name: 'snap_profile.jpg' }] : []; }
  const info = (pp.userProfile && (pp.userProfile.publicProfileInfo || pp.userProfile.userInfo)) || {};
  const url = info.profilePictureUrl || info.squareHeroImageUrl || (info.bitmoji3d && info.bitmoji3d.avatarImage && info.bitmoji3d.avatarImage.url);
  return url ? [{ url, type: 'photo', name: 'snap_profile.jpg' }] : [];
}
async function snapStories(username, avatarFallback = true, link = '', kind = '') {
  const pp = await snapPage(username);
  if (pp._rsc) {
    const all = snapFromRsc(pp._rsc, username, link);
    // رابط الحساب = الستوري الحالية بس. الهايلايت/السبوتلايت لو الرابط لها أو طلبتها
    const want = kind || (/\/highlight\//.test(link) ? 'highlight' : /\/spotlight/.test(link) ? 'spotlight' : 'story');
    let pick = all.filter(x => x.kind === want);
    // رابط مقطع سبوتلايت محدد (/spotlight/<id>): نرجّع المقطع هذا بس، مو كل سبوتلايت الحساب
    if (want === 'spotlight' && /\/spotlight\/[^/?#]+/.test(link)) {
      const one = pick.filter(x => x.sel);
      if (one.length) return tag(one.map(({ sel: _s, ...x }) => x), username);
      return tag(await snapSpotlight(link), username);
    }
    if (!pick.length && want === 'story') pick = all.filter(x => x.kind === 'highlight');
    if (!pick.length) pick = all;
    if (pick.length) return tag(pick, username);
    if (avatarFallback) { const a = snapAvatarFrom(pp); if (a.length) return tag(a, username); }
    fail('ما فيه ستوريات عامة حالياً عند حساب السناب هذا');
  }
  // الستوري الحالية + كل الهايلايتس (الستوريات المحفوظة) + السبوتلايت المثبت
  const lists = [];
  if (pp.story && pp.story.snapList) lists.push(['story', pp.story.snapList]);
  for (const h of pp.curatedHighlights || []) if (h && h.snapList) lists.push(['highlight', h.snapList]);
  for (const h of pp.spotlightHighlights || []) if (h && h.snapList) lists.push(['spotlight', h.snapList]);
  const seen = new Set(), items = [];
  for (const [kind, list] of lists) {
    for (const sn of list) {
      const url = sn.snapUrls && (sn.snapUrls.mediaUrl || (sn.snapUrls.mediaPreviewUrl && sn.snapUrls.mediaPreviewUrl.value));
      if (!url || seen.has(url)) continue;
      seen.add(url);
      const vid = sn.snapMediaType === 1 || /\.mp4/.test(url);
      const sid = (sn.snapId && (sn.snapId.value || sn.snapId)) || '';
      items.push({ url, type: vid ? 'video' : 'photo', name: `snap_${username}_${kind}_${items.length + 1}.${vid ? 'mp4' : 'jpg'}`,
        id: 'sn' + (typeof sid === 'string' && sid ? sid : url.split('?')[0].slice(-40)),
        thumb: (sn.snapUrls && sn.snapUrls.mediaPreviewUrl && sn.snapUrls.mediaPreviewUrl.value) || (sn.thumbnailUrl && sn.thumbnailUrl.value) || (vid ? '' : url),
        sel: !!(sid && typeof sid === 'string' && link && link.includes(sid)) });
    }
  }
  if (items.length) return tag(items, username);
  if (avatarFallback) { const a = snapAvatarFrom(pp); if (a.length) return tag(a, username); }
  fail('ما فيه ستوريات عامة حالياً عند حساب السناب هذا (أو الحساب مو عام)');
}
async function snapSpotlight(link) {
  const { text } = await getHTML(link, UA_IPHONE);
  // صفحة المقطع نفسها فيها rawSnapId + videoUrl؛ نختار اللي رقمه في الرابط
  {
    const un = snapUnescape(text); const id = (link.match(/\/spotlight\/([^/?#]+)/) || [])[1] || '';
    const user = (link.match(/\/@([^/?#]+)/) || [])[1] || 'snap';
    const all = snapFromRsc(un, user, link).filter(x => x.kind === 'spotlight');
    const one = (id && all.find(x => x.sel)) || (!id && all[0]);
    if (one) { const { sel: _s, ...x } = one; return [x]; }
    // المقطع نفسه مو موجود بالصفحة: لا ناخذ مقطع مقترح ثاني بالغلط
    if (id) fail('هذا السبوتلايت سناب ما يعرضه على الويب (محذوف أو مقيّد)، فما أقدر أحمّله');
    const cu = un.match(/"contentUrl":"(https:[^"]+)"/);
    if (cu) return [{ url: cu[1].replace(/\\u0026/g, '&'), type: 'video', name: 'snap_spotlight.mp4' }];
  }
  const vids = [...new Set([...text.matchAll(/"(?:mediaUrl|contentUrl)":"(https:[^"]+?\.mp4[^"]*)"/g)].map(m => m[1].replace(/\\u0026/g, '&')))];
  if (!vids.length) fail('ما قدرت أجيب مقطع السبوتلايت');
  return [{ url: vids[0], type: 'video', name: 'snap_spotlight.mp4' }];
}
async function snapAvatar(username) { return tag(await snapAvatarRaw(username), username); }
async function snapAvatarRaw(username) {
  const a = snapAvatarFrom(await snapPage(username));
  if (!a.length) fail('ما لقيت صورة بروفايل السناب');
  return a;
}

// ---------- X ----------
async function xAvatar(username) { return tag(await xAvatarRaw(username), username); }
async function xAvatarRaw(username) {
  // نجرب أكثر من مصدر لأن fxtwitter يغيّر شكل الرد أحياناً
  const tries = [
    'https://api.fxtwitter.com/' + encodeURIComponent(username),
    'https://api.fxtwitter.com/2/profile/' + encodeURIComponent(username),
    'https://api.vxtwitter.com/' + encodeURIComponent(username)
  ];
  const log = [];
  for (const t of tries) {
    try {
      const { json, status } = await getJSON(t, { headers: { 'User-Agent': UA_WEB, 'Accept': 'application/json' } });
      const u = json && (json.user || (json.data && json.data.user) || json.profile || json);
      const av = u && (u.avatar_url || u.profile_image_url || u.profile_image_url_https || (u.avatar && (u.avatar.url || u.avatar.image_url)));
      if (av) {
        const items = [{ url: String(av).replace(/_(normal|bigger|mini|200x200|400x400)\./, '.'), type: 'photo', name: username + '_profile.jpg', thumb: av }];
        const bn = u.banner_url || u.profile_banner_url || (u.banner && u.banner.url);
        if (bn) items.push({ url: String(bn).replace(/\/(\d+x\d+|ipad|ipad_retina|web|web_retina|mobile|mobile_retina)$/, '') + '/1500x500', type: 'photo', name: username + '_banner.jpg', thumb: bn });
        return items;
      }
      log.push(t.replace('https://', '') + ' ' + status);
    } catch (e) { log.push(t.replace('https://', '') + ' ' + e.message); }
  }
  // آخر حل: unavatar يرجّع الصورة نفسها
  return [{ url: 'https://unavatar.io/x/' + encodeURIComponent(username) + '?fallback=false', type: 'photo', name: username + '_profile.jpg', note: 'fallback: ' + log.join(' | ') }];
}

// ---------- تيك توك ----------
async function ttAvatar(username) { return tag(await ttAvatarRaw(username), username); }
async function ttAvatarRaw(username) {
  try {
    const { text } = await getHTML('https://www.tiktok.com/@' + username, UA_WEB);
    const m = text.match(/<script id="__UNIVERSAL_DATA_FOR_REHYDRATION__"[^>]*>([\s\S]*?)<\/script>/);
    const d = m && JSON.parse(m[1]);
    const user = d && d.__DEFAULT_SCOPE__ && d.__DEFAULT_SCOPE__['webapp.user-detail'] && d.__DEFAULT_SCOPE__['webapp.user-detail'].userInfo.user;
    if (user && user.avatarLarger) return [{ url: user.avatarLarger, type: 'photo', name: username + '_profile.jpg' }];
  } catch (e) {}
  const { json } = await getJSON('https://www.tikwm.com/api/user/info?unique_id=' + encodeURIComponent(username));
  const u = json && json.data && json.data.user;
  if (u && u.avatarLarger) return [{ url: u.avatarLarger, type: 'photo', name: username + '_profile.jpg' }];
  fail('ما لقيت صورة بروفايل تيك توك');
}

// ---------- تحميل مباشر بدون cobalt ----------
// X: الصور بالدقة الأصلية، والفيديو بأعلى معدل بت
async function xPost(id) {
  const { json } = await getJSON('https://api.fxtwitter.com/i/status/' + id, { headers: { 'User-Agent': 'post-card/1.0' } });
  const t = json && json.tweet;
  if (!t) fail('ما قدرت أجيب التغريدة (ممكن محذوفة أو الحساب خاص)');
  const md = t.media || {};
  const all = md.all && md.all.length ? md.all : [...(md.photos || []), ...(md.videos || [])];
  if (!all.length) fail('التغريدة ما فيها صور ولا فيديو');
  // الصور: نجرّب النسخة الأصلية ونسخة 4096 ونختار الأكبر فعلياً (بدون تكبير صناعي)
  const size = async u => {
    try { const r = await fetch(u, { method: 'HEAD', signal: AbortSignal.timeout(8000) }); return r.ok ? +(r.headers.get('content-length') || 0) : 0; }
    catch (e) { return 0; }
  };
  const bestPhoto = async raw => {
    const u = new URL(raw);
    const ext = (u.pathname.match(/\.(jpe?g|png|webp)$/i) || [])[1] || u.searchParams.get('format') || 'jpg';
    const base = u.origin + u.pathname.replace(/\.(jpe?g|png|webp)$/i, '');
    const cands = [`${base}?format=${ext}&name=orig`, `${base}?format=${ext}&name=4096x4096`, `${base}.${ext}?name=orig`];
    const sizes = await Promise.all(cands.map(size));
    let bi = 0; sizes.forEach((v, i) => { if (v > sizes[bi]) bi = i; });
    return sizes[bi] ? cands[bi] : `${base}?format=${ext}&name=orig`;
  };
  return Promise.all(all.map(async (m, i) => {
    if (m.type === 'photo') {
      return { url: await bestPhoto(m.url), type: 'photo', name: `x_${id}_${i + 1}.jpg`, id: `x${id}_${i}`, thumb: m.url.split('?')[0] + '?name=small' };
    }
    const mp4 = (m.variants || m.formats || []).filter(v => /mp4/.test(v.content_type || v.container || v.url || ''));
    const top = mp4.sort((a, b) => (b.bitrate || 0) - (a.bitrate || 0))[0];
    return { url: (top && top.url) || m.url, type: 'video', name: `x_${id}_${i + 1}.mp4`, id: `x${id}_${i}`, thumb: m.thumbnail_url };
  })).then(r => tag(r, t.author && t.author.screen_name));
}

// إنستقرام: بالجلسة نجيب الملفات الأصلية مباشرة، وبدونها من صفحة العرض
function igShortcodeToId(code) {
  const A = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
  let id = 0n;
  for (const ch of code.slice(0, 11)) id = id * 64n + BigInt(A.indexOf(ch));
  return id.toString();
}
function igItemMedia(it, base) {
  const out = [];
  const nodes = it.carousel_media && it.carousel_media.length ? it.carousel_media : [it];
  nodes.forEach((n, i) => {
    const vid = n.video_versions && n.video_versions.length;
    const m = vid ? best(n.video_versions) : best(n.image_versions2 && n.image_versions2.candidates);
    const th = small(n.image_versions2 && n.image_versions2.candidates);
    if (m && m.url) out.push({ url: m.url, type: vid ? 'video' : 'photo', name: `${base}_${i + 1}.${vid ? 'mp4' : 'jpg'}`, id: 'ig' + (n.pk || it.pk) + '_' + i, thumb: th && th.url, post: 'ig' + it.pk });
  });
  return out;
}
async function igPost(code, imgIndex) {
  const mark = arr => { if (imgIndex && arr[imgIndex - 1]) arr[imgIndex - 1].sel = true; return arr; };
  if (process.env.IG_SESSIONID) {
    try {
      const { json } = await getJSON(`https://www.instagram.com/api/v1/media/${igShortcodeToId(code)}/info/`, { headers: igHeaders(true) });
      const it = json && json.items && json.items[0];
      if (it) { const r = igItemMedia(it, 'ig_' + code); if (r.length) return tag(mark(r), it.user && it.user.username); }
    } catch (e) { /* لو الجلسة فيها مشكلة نكمل بدونها */ }
  }
  // بدون جلسة: البيانات المخفية في صفحة العرض
  const { text } = await getHTML(`https://www.instagram.com/p/${code}/embed/captioned/`, UA_IPHONE);
  const got = igEmbedItems(text, code, imgIndex);
  if (got) return got;
  // إنستقرام يرفض سيرفرات Vercel أحياناً: نخلي سيرفر يوتيوب (Render) يجيب الصفحة بداله
  try {
    const r = await fetch(`https://hassan-yt.onrender.com/igembed?code=${encodeURIComponent(code)}`, { signal: AbortSignal.timeout(25000) });
    if (r.ok) { const got2 = igEmbedItems(await r.text(), code, imgIndex); if (got2) return got2; }
  } catch (e) { /* نكمل */ }
  if (process.env.COBALT_URL) return viaCobalt('https://www.instagram.com/p/' + code + '/');
  failPhone('التضمين ما أعطى البوست (إنستقرام يخفي بيانات هالحساب في صفحة التضمين). جرّبه بـ«ستوري» عشان ينزل بكوكيز جوالك');
}
// يقرأ البوست من صفحة العرض (embed): السيرفر يجيبها، أو الجوال يجيبها ويرسلها (igembed=1)
function igEmbedItems(text, code, imgIndex) {
  const mark = arr => { if (imgIndex && arr[imgIndex - 1]) arr[imgIndex - 1].sel = true; return arr; };
  // الصفحة فيها JSON مهرّب أكثر من مرة أحياناً: نشيل كل الهروب قبل " و / عشان نلقى video_url
  const u = String(text || '').replace(/\\+(["\/])/g, '$1').replace(/\\+u0026/g, '&').replace(/\\+u0025/g, '%');
  const V = '((?:[^"\\\\]|\\\\.)*)';
  const js = v => { try { return JSON.parse('"' + v + '"'); } catch (e) { return v; } };
  // كل صورة/مقطع في البوست: نمر على display_url بالترتيب، وإذا الجزء حقه فيه video_url يكون مقطع
  const ms = [...u.matchAll(new RegExp('"display_url":"' + V + '"', 'g'))];
  const items = [], seen = new Set();
  ms.forEach((m, k) => {
    // is_video يجي قبل display_url، و video_url ممكن يجي بعده بمسافة طويلة (بعد بيانات الحساب)
    const seg = u.slice(m.index, k + 1 < ms.length ? ms[k + 1].index : u.length);
    const pre = u.slice(Math.max(0, m.index - 120), m.index);
    const pic = js(m[1]);
    const vm = seg.match(new RegExp('"video_url":"' + V + '"'));
    const isVid = /"is_video":true/.test(pre + seg.slice(0, 4000)) && vm;
    const url = isVid ? js(vm[1]) : pic;
    if (seen.has(pic)) {
      // الغلاف يتكرر مع أول عنصر؛ لو العنصر نفسه مقطع نحدّثه
      if (isVid) { const ex = items.find(x => x.thumb === pic); if (ex) { ex.url = url; ex.type = 'video'; ex.name = ex.name.replace(/\.jpg$/, '.mp4'); } }
      return;
    }
    seen.add(pic);
    items.push({ url, type: isVid ? 'video' : 'photo', name: `ig_${code}_${items.length + 1}.${isVid ? 'mp4' : 'jpg'}`, thumb: pic, post: 'ig' + code });
  });
  // لو ما لقينا display_url (صفحة مختلفة)، نجرب الفيديو لحاله
  if (!items.length) {
    const vids = [...new Set([...u.matchAll(new RegExp('"video_url":"' + V + '"', 'g'))].map(m => js(m[1])))];
    vids.forEach((x, i) => items.push({ url: x, type: 'video', name: `ig_${code}_v${i + 1}.mp4`, post: 'ig' + code }));
  }
  items.forEach((x, i) => { x.id = 'ig' + code + '_' + i; });
  const ow = u.match(/"owner":\{[^{}]*?"username":"([^"]+)"/);
  if (items.length) return tag(mark(items), ow && ow[1]);
  return null;
}

// تيك توك: نقرأ صفحة الحساب العامة ونطلّع الستوريات منها (بدون تسجيل دخول)
async function ttUniversal(username) {
  const { text } = await getHTML('https://www.tiktok.com/@' + username, UA_IPHONE, {
    'Accept': 'text/html,application/xhtml+xml', 'Accept-Language': 'en-US,en;q=0.9'
  });
  const m = text.match(/<script id="__UNIVERSAL_DATA_FOR_REHYDRATION__"[^>]*>([\s\S]*?)<\/script>/);
  if (!m) return { text, data: null };
  let data = null; try { data = JSON.parse(m[1]); } catch (e) {}
  return { text, data };
}
// نجمع كل عنصر ستوري من أي عمق في البيانات
function collectStories(root) {
  const out = []; const seen = new Set();
  const pushItem = it => {
    if (!it || typeof it !== 'object') return;
    const id = it.id || it.aweme_id || it.awemeId || it.video_id;
    const isStory = it.aweme_type === 150 || it.awemeType === 150 || it.storyType != null || it.story_type != null;
    const vid = it.video && (it.video.playAddr || it.video.downloadAddr || (it.video.bitrateInfo && it.video.bitrateInfo[0]));
    const imgs = (it.imagePost && it.imagePost.images) || (it.image_post_info && it.image_post_info.images);
    if (!id || (!vid && !imgs)) return;
    if (seen.has(String(id))) return; seen.add(String(id));
    out.push({ raw: it, id: String(id), isStory });
  };
  const walk = (v, depth) => {
    if (!v || depth > 8) return;
    if (Array.isArray(v)) { v.forEach(x => walk(x, depth + 1)); return; }
    if (typeof v === 'object') {
      if ((v.id || v.aweme_id || v.awemeId) && (v.video || v.imagePost || v.image_post_info)) pushItem(v);
      for (const k of Object.keys(v)) walk(v[k], depth + 1);
    }
  };
  walk(root, 0);
  return out;
}
function ttMediaFromItem(it, username, origin) {
  const id = it.id;
  const r = it.raw;
  const imgs = (r.imagePost && r.imagePost.images) || (r.image_post_info && r.image_post_info.images);
  if (imgs && imgs.length) {
    return imgs.map((im, i) => {
      const url = (im.imageURL && (im.imageURL.urlList || im.imageURL.url_list) || [])[0] || (im.display_image && (im.display_image.url_list || [])[0]) || im.url;
      return { url, type: 'photo', name: `tt_${id}_${i + 1}.jpg`, id: `tt${id}_${i}`, thumb: url, post: 'tt' + id };
    }).filter(x => x.url);
  }
  // فيديو: نحمّله وقت الطلب عن طريق tikwm (أعلى جودة بدون علامة)
  const page = `https://www.tiktok.com/@${username}/video/${id}`;
  const cover = (r.video && (r.video.cover || r.video.originCover)) || '';
  return [{ url: `${origin}/api/media?redirect=1&kind=post&url=${encodeURIComponent(page)}`, type: 'video', name: `tt_${id}.mp4`, id: 'tt' + id, thumb: cover, post: 'tt' + id }];
}
async function ttStories(username, storyId, origin, quiet) {
  const { data } = await ttUniversal(username);
  if (!data) { if (quiet) return null; fail('ما قدرت أقرأ صفحة حساب تيك توك'); }
  const scope = data.__DEFAULT_SCOPE__ || {};
  const u = (((scope['webapp.user-detail'] || {}).userInfo || {}).user) || {};
  let list = [];
  // الستوريات: /api/story/item_list/ يشتغل بدون توقيع ولا كوكيز إذا أرسلنا authorId (رقم الحساب)
  if (u.id) {
    const seen = new Set(); let cursor = '0';
    for (let page = 0; page < 10; page++) {
      const { json } = await getJSON(`https://www.tiktok.com/api/story/item_list/?aid=1988&app_name=tiktok_web&device_platform=web_pc&authorId=${u.id}&count=20&loadBackward=false&cursor=${cursor}`, { headers: { 'User-Agent': UA_WEB, 'Referer': 'https://www.tiktok.com/@' + username } });
      const arr = (json && json.itemList) || [];
      for (const it of arr) if (it && it.id && !seen.has(String(it.id))) { seen.add(String(it.id)); list.push({ raw: it, id: String(it.id), isStory: true }); }
      if (!json || !json.HasMoreAfter || !arr.length || !json.MaxCursor || json.MaxCursor === cursor) break;
      cursor = String(json.MaxCursor);
    }
  }
  if (!list.length) {
    // احتياط: أي ستوري ظاهرة داخل صفحة الحساب
    const found = collectStories(scope); const st = found.filter(x => x.isStory);
    list = st.length ? st : [];
  }
  if (!list.length) { if (quiet) return null; fail('ما فيه ستوريات حالياً عند هالحساب (أو الحساب خاص)'); }
  if (quiet && storyId && !list.some(x => x.id === String(storyId))) return null;
  let items = [];
  list.forEach(it => { items = items.concat(ttMediaFromItem(it, username, origin)); });
  items = items.filter(x => x.url);
  if (storyId) items.forEach(x => { if (String(x.post) === 'tt' + storyId || String(x.id).includes(storyId)) x.sel = true; });
  if (!items.length) { if (quiet) return null; fail('لقيت الستوريات بس ما طلعت روابط التحميل'); }
  const tagged = tag(items, username); tagged.story = true;
  return tagged;
}

// تيك توك: بلاي لست (mix) — /api/mix/item_list/ يشتغل بدون توقيع
async function ttPlaylist(username, mixId, origin) {
  const list = []; const seen = new Set(); let cursor = '0';
  for (let page = 0; page < 25; page++) {
    const { json } = await getJSON(`https://www.tiktok.com/api/mix/item_list/?aid=1988&app_name=tiktok_web&device_platform=web_pc&mixId=${mixId}&count=30&cursor=${cursor}`, { headers: { 'User-Agent': UA_WEB, 'Referer': 'https://www.tiktok.com/@' + username } });
    const arr = (json && json.itemList) || [];
    for (const it of arr) if (it && it.id && !seen.has(String(it.id))) { seen.add(String(it.id)); list.push({ raw: it, id: String(it.id) }); }
    if (!json || !json.hasMore || !arr.length || String(json.cursor) === cursor) break;
    cursor = String(json.cursor);
  }
  if (!list.length) fail('ما قدرت أجيب البلاي لست (يمكن انحذفت أو خاصة)');
  let items = [];
  list.forEach(it => { items = items.concat(ttMediaFromItem(it, (it.raw.author && it.raw.author.uniqueId) || username, origin)); });
  items = items.filter(x => x.url);
  return tag(items, username);
}

// تيك توك: بدون علامة مائية وبأعلى جودة عن طريق tikwm
async function ttPost(link) {
  // أي فشل من tikwm (رفض، مهلة، شبكة، رد مو JSON) يرجّع fallback=tt عشان الجوال يطلبه بنفسه
  let json = null; try { json = (await getJSON('https://www.tikwm.com/api/?hd=1&url=' + encodeURIComponent(link), { headers: { 'User-Agent': UA_WEB } })).json; } catch (e) {}
  const d = json && json.data;
  // tikwm رفض عنوان السيرفر: الجوال يطلبه بعنوانه ويرسل الرد (fallback=tt مثل igfetch)
  if (!d) { const e = new UserError('تيك توك: ' + ((json && json.msg) || 'ما قدرت أجيب الفيديو')); e.fallback = 'tt'; e.fetch = 'https://www.tikwm.com/api/?hd=1&url=' + encodeURIComponent(link); throw e; }
  const fix = u => u && (u.startsWith('http') ? u : 'https://www.tikwm.com' + u);
  const acc = d.author && (d.author.unique_id || d.author.uniqueId);
  // live_images: مقطع الحركة لكل صورة (null للصورة العادية) — نحفظه عشان نسوي Live Photo
  if (d.images && d.images.length) return tag(d.images.map((x, i) => { const lv = Array.isArray(d.live_images) && d.live_images[i]; return { url: fix(x), type: 'photo', name: `tt_${d.id}_${i + 1}.jpg`, id: `tt${d.id}_${i}`, thumb: fix(x), ...(lv ? { live: fix(lv) } : {}) }; }), acc);
  const v = fix(d.hdplay || d.play);
  if (!v) fail('تيك توك ما أعطى رابط الفيديو');
  return tag([{ url: v, type: 'video', name: `tt_${d.id}.mp4`, id: 'tt' + d.id, thumb: fix(d.cover || d.origin_cover) }], acc);
}

// تيك توك: كل فيديوهات الحساب. الفيديو بأعلى جودة ينجاب وقت التحميل عن طريق رابط تحويل من سيرفرك
async function ttAllPosts(username, max, origin) {
  const out = []; let cursor = 0; let posts = 0;
  for (let page = 0; page < 20 && posts < max; page++) {
    const { json } = await getJSON(`https://www.tikwm.com/api/user/posts?unique_id=${encodeURIComponent(username)}&count=35&cursor=${cursor}`, { headers: { 'User-Agent': UA_WEB } });
    const d = json && json.data;
    const vids = (d && d.videos) || [];
    if (!vids.length) break;
    for (const v of vids) {
      if (posts >= max) break;
      posts++;
      const id = v.video_id || v.id;
      const fix = u => u && (u.startsWith('http') ? u : 'https://www.tikwm.com' + u);
      if (v.images && v.images.length) {
        v.images.forEach((x, i) => out.push({ url: fix(x), type: 'photo', name: `tt_${id}_${i + 1}.jpg`, id: `tt${id}_${i}`, thumb: fix(x), post: 'tt' + id }));
      } else {
        const page = `https://www.tiktok.com/@${username}/video/${id}`;
        out.push({ url: `${origin}/api/media?redirect=1&kind=post&url=${encodeURIComponent(page)}`, type: 'video', name: `tt_${id}.mp4`, id: 'tt' + id, thumb: fix(v.cover || v.origin_cover), post: 'tt' + id });
      }
    }
    if (!d.hasMore) break;
    cursor = d.cursor;
    await new Promise(r => setTimeout(r, 1100)); // tikwm يسمح بطلب كل ثانية تقريباً
  }
  if (!out.length) fail('ما قدرت أجيب فيديوهات الحساب (ممكن خاص أو تيك توك حجب مؤقتاً)');
  return tag(out, username);
}

// ---------- وسم الصور عشان تنبحث في تطبيق الصور ----------
// نكتب اسم الحساب داخل بيانات الصورة (كابشن IPTC + XMP)، وتطبيق الصور يعتبره كابشن قابل للبحث
function seg(marker, payload) {
  const len = payload.length + 2;
  return Buffer.concat([Buffer.from([0xFF, marker, len >> 8, len & 0xFF]), payload]);
}
function xmlEsc(t) { return String(t).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;'); }
function tagJpeg(buf, caption, keywords, assetId) {
  if (buf[0] !== 0xFF || buf[1] !== 0xD8) return null;
  // XMP
  const kw = keywords.map(k => `<rdf:li>${xmlEsc(k)}</rdf:li>`).join('');
  const xmp = `<?xpacket begin="﻿" id="W5M0MpCehiHzreSzNTczkc9d"?><x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><rdf:Description rdf:about="" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:photoshop="http://ns.adobe.com/photoshop/1.0/"><dc:description><rdf:Alt><rdf:li xml:lang="x-default">${xmlEsc(caption)}</rdf:li></rdf:Alt></dc:description><dc:title><rdf:Alt><rdf:li xml:lang="x-default">${xmlEsc(caption)}</rdf:li></rdf:Alt></dc:title><dc:subject><rdf:Bag>${kw}</rdf:Bag></dc:subject><photoshop:Headline>${xmlEsc(caption)}</photoshop:Headline></rdf:Description></rdf:RDF></x:xmpmeta><?xpacket end="w"?>`;
  const app1 = seg(0xE1, Buffer.concat([Buffer.from('http://ns.adobe.com/xap/1.0/\0', 'latin1'), Buffer.from(xmp, 'utf8')]));
  // IPTC (UTF-8)
  const ds = (rec, id, val) => { const b = Buffer.from(val, 'utf8'); return Buffer.concat([Buffer.from([0x1C, rec, id, b.length >> 8, b.length & 0xFF]), b]); };
  let iptc = Buffer.concat([Buffer.from([0x1C, 0x01, 0x5A, 0x00, 0x03, 0x1B, 0x25, 0x47]), ds(2, 120, caption), ds(2, 5, caption), ...keywords.map(k => ds(2, 25, k))]);
  if (iptc.length % 2) iptc = Buffer.concat([iptc, Buffer.from([0])]);
  const res = Buffer.alloc(4); res.writeUInt32BE(iptc.length);
  const app13 = seg(0xED, Buffer.concat([Buffer.from('Photoshop 3.0\0', 'latin1'), Buffer.from('8BIM', 'latin1'), Buffer.from([0x04, 0x04, 0x00, 0x00]), res, iptc]));
  // EXIF ImageDescription: بعض طرق الحفظ تحتفظ بـ EXIF حتى لو مسحت XMP/IPTC
  // EXIF كامل بشكل صور الكاميرا: اسم الحساب كـ Make/Model/Lens، مع Exif IFD عشان تطبيق الصور يعتبره «معلومات كاميرا»
  const exifFor = (text, w, h) => {
    const now = new Date(); const pad = n => String(n).padStart(2, '0');
    const dt = `${now.getUTCFullYear()}:${pad(now.getUTCMonth() + 1)}:${pad(now.getUTCDate())} ${pad(now.getUTCHours())}:${pad(now.getUTCMinutes())}:${pad(now.getUTCSeconds())}`;
    const A = t => Buffer.concat([Buffer.from(String(t), 'utf8'), Buffer.from([0])]);
    // [tag, type, count, valueBuffer | number]; type 2=ASCII 3=SHORT 4=LONG 7=UNDEFINED
    const ifd0 = [[0x010E, 2, A(text)], [0x010F, 2, A(text)], [0x0110, 2, A(text)], [0x0131, 2, A('post-card')], [0x0132, 2, A(dt)], [0x8769, 4, 0]];
    const exif = [[0x9000, 7, Buffer.from('0232')], [0x9003, 2, A(dt)], [0x9004, 2, A(dt)], [0xA001, 3, 1], [0xA002, 4, w || 1], [0xA003, 4, h || 1], [0xA433, 2, A(text)], [0xA434, 2, A(text)]];
    if (assetId) exif.splice(3, 0, [0x927C, 7, appleMakerNote(assetId)]); // Live Photo: نفس المعرّف اللي داخل الـ MOV
    const build = (entries, base) => {
      const head = Buffer.alloc(2 + entries.length * 12 + 4); head.writeUInt16BE(entries.length, 0);
      let off = base + head.length; const extra = [];
      entries.forEach(([tag, type, v], k) => {
        const p = 2 + k * 12; head.writeUInt16BE(tag, p); head.writeUInt16BE(type, p + 2);
        if (typeof v === 'number') { head.writeUInt32BE(1, p + 4); if (type === 3) head.writeUInt16BE(v, p + 8); else head.writeUInt32BE(v, p + 8); return; }
        head.writeUInt32BE(v.length, p + 4);
        if (v.length <= 4) v.copy(head, p + 8); else { head.writeUInt32BE(off, p + 8); extra.push(v); off += v.length; if (v.length % 2) { extra.push(Buffer.from([0])); off++; } }
      });
      return { buf: Buffer.concat([head, ...extra]), end: off };
    };
    // نحسب IFD0 أول عشان نعرف وين يبدأ Exif IFD
    let first = build(ifd0, 8);
    ifd0[5][2] = first.end; first = build(ifd0, 8);
    const second = build(exif, first.end);
    const tiff = Buffer.concat([Buffer.from([0x4D, 0x4D, 0x00, 0x2A, 0, 0, 0, 8]), first.buf, second.buf]);
    return seg(0xE1, Buffer.concat([Buffer.from('Exif\0\0', 'latin1'), tiff]));
  };
  // أبعاد الصورة من SOF
  let W = 0, H = 0;
  for (let j = 2; j + 9 < buf.length;) {
    if (buf[j] !== 0xFF) break; const mk = buf[j + 1]; const L = buf.readUInt16BE(j + 2);
    if (mk >= 0xC0 && mk <= 0xCF && ![0xC4, 0xC8, 0xCC].includes(mk)) { H = buf.readUInt16BE(j + 5); W = buf.readUInt16BE(j + 7); break; }
    j += 2 + L;
  }
  // نحط الوسوم بعد APP0/Exif ونشيل أي XMP/IPTC قديم
  let i = 2; const keep = [];
  while (i + 4 <= buf.length && buf[i] === 0xFF) {
    const m = buf[i + 1];
    if (m < 0xE0 || m > 0xEF) break;
    const L = buf.readUInt16BE(i + 2);
    const body = buf.slice(i + 4, i + 2 + L);
    const isXmp = m === 0xE1 && body.slice(0, 28).toString('latin1') === 'http://ns.adobe.com/xap/1.0/';
    const isExif = m === 0xE1 && body.slice(0, 6).toString('latin1') === 'Exif\0\0';
    const isJfif = m === 0xE0 && body.slice(0, 5).toString('latin1') === 'JFIF\0';
    if (!(isXmp || isExif || isJfif || m === 0xED)) keep.push(buf.slice(i, i + 2 + L));
    i += 2 + L;
  }
  return Buffer.concat([buf.slice(0, 2), exifFor(caption, W, H), ...keep, app1, app13, buf.slice(i)]);
}
// MakerNote حق أبل فيه المفتاح 17 = معرّف الـ Live Photo (نفس قيمة com.apple.quicktime.content.identifier)
function appleMakerNote(id) {
  const val = Buffer.concat([Buffer.from(id, 'ascii'), Buffer.from([0])]);
  const head = Buffer.from('Apple iOS\0\0\x01MM', 'latin1'); // 14 بايت
  const n = 2; const ifd = Buffer.alloc(2 + n * 12 + 4); ifd.writeUInt16BE(n, 0);
  // 0x0001 نسخة (SLONG=9) ، 0x0011 المعرّف (ASCII) — الإزاحات من بداية الـ MakerNote
  ifd.writeUInt16BE(0x0001, 2); ifd.writeUInt16BE(9, 4); ifd.writeUInt32BE(1, 6); ifd.writeInt32BE(14, 10);
  ifd.writeUInt16BE(0x0011, 14); ifd.writeUInt16BE(2, 16); ifd.writeUInt32BE(val.length, 18); ifd.writeUInt32BE(head.length + ifd.length, 22);
  return Buffer.concat([head, ifd, val]);
}
// معرّف ثابت لكل صورة (UUID بأحرف كبيرة) عشان الصورة والمقطع يطلعون بنفس القيمة
function liveId(seed) {
  const h = require('crypto').createHash('sha1').update(String(seed)).digest('hex').toUpperCase();
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-A${h.slice(17, 20)}-${h.slice(20, 32)}`;
}
// شريط رفيع تحت الصورة فيه @الحساب: تطبيق الصور يقرأ النص اللي داخل الصور، فتنبحث بالاسم
let barFontReady = false;
function ensureBarFont() {
  if (barFontReady) return;
  const { GlobalFonts } = require('@napi-rs/canvas');
  const path = require('path'), fs = require('fs');
  for (const dir of [path.join(__dirname, '..', 'fonts'), path.join(process.cwd(), 'fonts')]) {
    const f = path.join(dir, 'Plex-Bold.ttf');
    try { if (fs.existsSync(f)) { GlobalFonts.registerFromPath(f, 'BarFont'); barFontReady = true; return; } } catch (e) {}
  }
}
async function barImage(buf, tag) {
  const { loadImage, createCanvas } = require('@napi-rs/canvas');
  ensureBarFont();
  const im = await loadImage(buf);
  const W = im.width, bar = Math.max(44, Math.round(W * 0.045));
  const cv = createCanvas(W, im.height + bar), ctx = cv.getContext('2d');
  ctx.drawImage(im, 0, 0);
  ctx.fillStyle = '#111'; ctx.fillRect(0, im.height, W, bar);
  ctx.fillStyle = '#e8e8e8'; ctx.textBaseline = 'middle'; ctx.textAlign = 'left';
  ctx.font = `700 ${Math.round(bar * 0.5)}px BarFont, "IBM Plex Sans Arabic", sans-serif`;
  ctx.fillText(tag, Math.round(bar * 0.4), im.height + bar / 2);
  return cv.encode('jpeg', 95);
}

// نجيب الصورة بأكثر من طريقة؛ إنستقرام أحياناً يرفض (403) فنجيب رابط جديد للبوست ونعيد
// ---------- وسم الفيديو: نكتب اسم الحساب كـ"الكاميرا" داخل ملف MP4 بدون إعادة ترميز ----------
function mp4Box(type, body) {
  const t = Buffer.isBuffer(type) ? type : Buffer.from(type, 'latin1');
  const h = Buffer.alloc(8); h.writeUInt32BE(8 + body.length, 0); t.copy(h, 4);
  return Buffer.concat([h, body]);
}
function videoMetaBoxes(tag) {
  const txt = Buffer.from(tag, 'utf8');
  // udta (الشكل القديم): ©mak ©mod
  const qtText = s => { const b = Buffer.from(s, 'utf8'); const h = Buffer.alloc(4); h.writeUInt16BE(b.length, 0); h.writeUInt16BE(0x55C4, 2); return Buffer.concat([h, b]); };
  const udta = mp4Box('udta', Buffer.concat([
    mp4Box(Buffer.from([0xA9, 0x6D, 0x61, 0x6B]), qtText(tag)),
    mp4Box(Buffer.from([0xA9, 0x6D, 0x6F, 0x64]), qtText(tag))
  ]));
  // meta (شكل الآيفون): hdlr mdta + keys + ilst
  const keys = ['com.apple.quicktime.make', 'com.apple.quicktime.model', 'com.apple.quicktime.description'];
  const hdlr = mp4Box('hdlr', Buffer.concat([Buffer.alloc(8), Buffer.from('mdta'), Buffer.alloc(12), Buffer.from([0])]));
  const kHead = Buffer.alloc(8); kHead.writeUInt32BE(keys.length, 4);
  const keysBox = mp4Box('keys', Buffer.concat([kHead, ...keys.map(k => { const b = Buffer.from(k); const h = Buffer.alloc(8); h.writeUInt32BE(8 + b.length, 0); h.write('mdta', 4, 'latin1'); return Buffer.concat([h, b]); })]));
  const ilst = mp4Box('ilst', Buffer.concat(keys.map((k, i) => {
    const dh = Buffer.alloc(8); dh.writeUInt32BE(1, 0); // نوع 1 = UTF-8، وlocale صفر
    const idx = Buffer.alloc(4); idx.writeUInt32BE(i + 1, 0);
    return mp4Box(idx, mp4Box('data', Buffer.concat([dh, txt])));
  })));
  const meta = mp4Box('meta', Buffer.concat([hdlr, keysBox, ilst]));
  return [udta, meta];
}
function mp4Children(buf, start, end) {
  const out = []; let i = start;
  while (i + 8 <= end) {
    let size = buf.readUInt32BE(i); const type = buf.toString('latin1', i + 4, i + 8); let hdr = 8;
    if (size === 1) { size = Number(buf.readBigUInt64BE(i + 8)); hdr = 16; } else if (size === 0) size = end - i;
    if (size < hdr || i + size > end) break;
    out.push({ type, start: i, size, hdr }); i += size;
  }
  return out;
}
// shift = كم بايت تزحزحت البيانات (mdat) بعد ما كبر moov
function shiftChunkOffsets(buf, start, end, shift) {
  for (const c of mp4Children(buf, start, end)) {
    if (['trak', 'mdia', 'minf', 'stbl'].includes(c.type)) shiftChunkOffsets(buf, c.start + c.hdr, c.start + c.size, shift);
    else if (c.type === 'stco') { const n = buf.readUInt32BE(c.start + 12); for (let k = 0; k < n; k++) { const p = c.start + 16 + k * 4; buf.writeUInt32BE((buf.readUInt32BE(p) + shift) >>> 0, p); } }
    else if (c.type === 'co64') { const n = buf.readUInt32BE(c.start + 12); for (let k = 0; k < n; k++) { const p = c.start + 16 + k * 8; buf.writeBigUInt64BE(buf.readBigUInt64BE(p) + BigInt(shift), p); } }
  }
}
function patchMoov(moov, tag, beforeMdat) {
  const hdr = moov.readUInt32BE(0) === 1 ? 16 : 8;
  const kids = mp4Children(moov, hdr, moov.length).filter(c => c.type !== 'udta' && c.type !== 'meta');
  const body = Buffer.concat([...kids.map(c => moov.subarray(c.start, c.start + c.size)), ...videoMetaBoxes(tag)]);
  const out = mp4Box('moov', body);
  if (beforeMdat) shiftChunkOffsets(out, 8, out.length, out.length - moov.length);
  return out;
}
// يمرر الفيديو قطعة قطعة، ويبدّل moov بنسخة فيها اسم الحساب
async function streamTaggedVideo(src, tag, res) {
  const r = await fetch(src, { headers: { 'User-Agent': UA_IPHONE, 'Accept': '*/*' }, redirect: 'follow', signal: AbortSignal.timeout(55000) });
  if (!r.ok || !r.body) return false;
  const reader = r.body.getReader();
  let buf = Buffer.alloc(0), done = false, started = false, seenMdat = false;
  const pull = async () => { const { value, done: d } = await reader.read(); if (d) done = true; else { const v = Buffer.from(value.buffer, value.byteOffset, value.byteLength); buf = buf.length ? Buffer.concat([buf, v]) : v; } };
  const need = async n => { while (buf.length < n && !done) await pull(); return buf.length >= n; };
  const write = b => new Promise(ok => { if (res.write(b)) ok(); else res.once('drain', ok); });
  const begin = () => { if (started) return; started = true; res.statusCode = 200; res.setHeader('Content-Type', 'video/mp4'); res.setHeader('Content-Disposition', 'inline; filename="' + tag.replace(/[^\w.@-]/g, '') + '.mp4"'); res.setHeader('Cache-Control', 'public, max-age=86400'); };
  const passRest = async () => { if (buf.length) { await write(buf); buf = Buffer.alloc(0); } while (!done) { await pull(); if (buf.length) { await write(buf); buf = Buffer.alloc(0); } } };
  while (true) {
    if (!(await need(8))) { if (buf.length) { begin(); await write(buf); } break; }
    let size = buf.readUInt32BE(0); const type = buf.toString('latin1', 4, 8); let hdr = 8;
    if (size === 1) { await need(16); size = Number(buf.readBigUInt64BE(8)); hdr = 16; }
    if (!/^[\x20-\x7e\xa9]{4}$/.test(type) || (size !== 0 && size < hdr) || type === 'moof') { begin(); await passRest(); break; }
    if (type === 'moov') {
      if (!(await need(size))) { begin(); await passRest(); break; }
      const moov = buf.subarray(0, size); buf = buf.subarray(size);
      let out; try { out = patchMoov(Buffer.from(moov), tag, !seenMdat); } catch (e) { out = moov; }
      begin(); await write(out); continue;
    }
    if (type === 'mdat' || size === 0) {
      seenMdat = true; begin();
      if (size === 0) { await passRest(); break; }
      let remaining = size;
      while (remaining > 0) {
        if (!buf.length) { if (done) break; await pull(); continue; }
        const take = Math.min(remaining, buf.length);
        await write(buf.subarray(0, take)); buf = buf.subarray(take); remaining -= take;
      }
      continue;
    }
    if (!(await need(size))) { begin(); await passRest(); break; }
    begin(); await write(buf.subarray(0, size)); buf = buf.subarray(size);
  }
  if (!started) begin();
  res.end();
  return true;
}

async function grabImage(src, meta) {
  const tries = [
    { 'User-Agent': UA_IPHONE, 'Accept': 'image/avif,image/webp,image/jpeg,*/*', 'Referer': 'https://www.instagram.com/' },
    { 'User-Agent': UA_WEB, 'Accept': 'image/*,*/*' },
    {}
  ];
  let last = 0;
  const go = async u => {
    for (const h of tries) {
      try { const r = await fetch(u, { headers: h, signal: AbortSignal.timeout(12000) }); last = r.status; if (r.ok) return Buffer.from(await r.arrayBuffer()); } catch (e) {}
    }
    return null;
  };
  let buf = await go(src);
  if (!buf && meta && meta.p) {
    try {
      const fresh = await igPost(meta.p);
      const it = fresh[(meta.n || 1) - 1];
      const u2 = it && (it.type === 'photo' ? it.url : it.thumb);
      if (u2) buf = await go(u2);
    } catch (e) {}
  }
  if (!buf) { const e = new Error('ما قدرت أجيب الصورة (HTTP ' + last + ')'); e.noimg = true; throw e; }
  return buf;
}

async function tagImage(src, tag, mode, meta) {
  return tagBuffer(await grabImage(src, meta), tag, mode);
}
async function tagBuffer(buf, tag, mode, assetId) {
  if (!(buf[0] === 0xFF && buf[1] === 0xD8)) {
    // مو JPEG (مثل WebP أو PNG): نحوّلها JPEG بأعلى جودة عشان نقدر نكتب الوسم
    const { loadImage, createCanvas } = require('@napi-rs/canvas');
    const im = await loadImage(buf);
    const cv = createCanvas(im.width, im.height); cv.getContext('2d').drawImage(im, 0, 0);
    buf = await cv.encode('jpeg', 97);
  }
  if (mode === 'bar') buf = await barImage(buf, tag);
  const words = [tag, tag.replace(/^@/, '')].filter((v, i, a) => v && a.indexOf(v) === i);
  return tagJpeg(buf, tag, words, assetId) || buf;
}

// ---------- ZIP: السيرفر يجيب دفعة ملفات بالتوازي ويرسلها للجوال كملف واحد ----------
const CRC_T = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
const crc32 = b => { let c = 0xFFFFFFFF; for (let i = 0; i < b.length; i++) c = CRC_T[(c ^ b[i]) & 0xFF] ^ (c >>> 8); return (c ^ 0xFFFFFFFF) >>> 0; };
const sleep = ms => new Promise(r => setTimeout(r, ms));
// يكتب @الحساب داخل فيديو كامل في الذاكرة (نفس طريقة /v/ بدون إعادة ترميز)
function tagVideoBuffer(buf, tag) {
  const parts = []; let seenMdat = false;
  for (const c of mp4Children(buf, 0, buf.length)) {
    const box = buf.subarray(c.start, c.start + c.size);
    if (c.type === 'mdat') seenMdat = true;
    if (c.type === 'moov') { try { parts.push(patchMoov(Buffer.from(box), tag, !seenMdat)); } catch (e) { parts.push(box); } }
    else parts.push(box);
  }
  const out = Buffer.concat(parts);
  return out.length >= buf.length ? out : buf; // لو التحليل نقص شي نرجّع الأصلي
}
// /z/<الحساب>/<base64 مقسّم لـ JSON: [{u,t,i,m}]>.zip
async function streamZip(zpath, req, res) {
  const segs = decodeURIComponent(zpath).replace(/\.zip$/, '').split('/').filter(Boolean);
  const acc = (segs.shift() || '').replace(/^@/, '');
  let list = []; try { list = JSON.parse(Buffer.from(segs.join(''), 'base64url').toString('utf8')); } catch (e) {}
  const tg = acc && acc !== '_' ? '@' + acc : '';
  const host = (req.headers && req.headers.host) || '';
  // تيك توك (redirect=1 يمر على tikwm): نباعد الطلبات ثانية عشان ما يرفضنا
  let gate = Promise.resolve();
  const paced = u => /[?&]redirect=1/.test(u);
  const getOne = async it => {
    if (paced(it.u)) { const prev = gate; let rel; gate = new Promise(r => { rel = r; }); await prev; setTimeout(rel, 1100); }
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        let buf;
        if (it.t === 'photo') {
          buf = await grabImage(it.u, it.m);
          if (it.lv) {
            // الصورة الحية: نكتب المعرّف في الصورة، ونطلب الـ MOV من دالة الدمج (فيها ffmpeg)
            buf = tg ? await tagBuffer(buf, tg, '', it.id) : (tagJpeg(buf, '', [], it.id) || buf);
            const j = Buffer.from(JSON.stringify({ u: it.lv, id: it.id, a: tg }), 'utf8').toString('base64url');
            const r = await fetch(`https://${host || 'post-five-gamma.vercel.app'}/api/merge?livemov=1&j=${j}`, { signal: AbortSignal.timeout(45000) });
            if (r.ok && /quicktime/.test(r.headers.get('content-type') || '')) return { jpg: buf, mov: Buffer.from(await r.arrayBuffer()) };
            return buf; // لو فشل المقطع نرجّع الصورة على الأقل
          }
          if (tg) buf = await tagBuffer(buf, tg, '');
        }
        else {
          const r = await fetch(it.u, { headers: { 'User-Agent': UA_IPHONE, 'Accept': '*/*' }, redirect: 'follow', signal: AbortSignal.timeout(45000) });
          if (!r.ok) throw new Error('HTTP ' + r.status);
          buf = Buffer.from(await r.arrayBuffer());
          if (buf.length < 2000) throw new Error('ملف صغير');
          if (tg) { try { buf = tagVideoBuffer(buf, tg); } catch (e) {} }
        }
        return buf;
      } catch (e) { if (attempt) { console.log('zip item fail', it.i, e.message); return null; } await sleep(1200); }
    }
    return null;
  };
  const jobs = list.map(it => getOne(it)); // كلهم مع بعض
  res.statusCode = 200;
  res.setHeader('Content-Type', 'application/zip');
  res.setHeader('Content-Disposition', 'attachment; filename="' + (acc || 'media').replace(/[^\w.@-]/g, '') + '.zip"');
  res.setHeader('Cache-Control', 'no-store');
  const write = b => new Promise(ok => { if (res.write(b)) ok(); else res.once('drain', ok); });
  const d = new Date(); const dosT = (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1); const dosD = ((d.getFullYear() - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate();
  const central = []; let off = 0;
  for (let k = 0; k < list.length; k++) {
    const got = await jobs[k]; // نكتب بالترتيب الأصلي حتى لو خلص اللي بعده قبله
    if (!got) continue;
    const it = list[k];
    // الصورة الحية: نرسل الـ MOV بس، والاختصار يحوّله Live Photo بأكشن «Make Live Photo from Video»
    for (const [buf, forceExt] of (got.jpg ? [[got.mov, 'MOV']] : [[got, '']])) {
    const ext = forceExt || (it.t === 'video' ? 'mp4' : buf[0] === 0xFF && buf[1] === 0xD8 ? 'jpg' : buf[0] === 0x89 ? 'png' : /WEBP/.test(buf.toString('latin1', 8, 12)) ? 'webp' : /ftyp(hei|mif|avif)/.test(buf.toString('latin1', 4, 12)) ? 'heic' : 'jpg');
    const name = Buffer.from(String(it.i || k + 1).padStart(3, '0') + '_' + (acc && acc !== '_' ? acc : 'media') + '.' + ext, 'utf8');
    const crc = crc32(buf);
    const lh = Buffer.alloc(30); lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(20, 4); lh.writeUInt16LE(0x0800, 6); lh.writeUInt16LE(0, 8);
    lh.writeUInt16LE(dosT, 10); lh.writeUInt16LE(dosD, 12); lh.writeUInt32LE(crc, 14); lh.writeUInt32LE(buf.length, 18); lh.writeUInt32LE(buf.length, 22); lh.writeUInt16LE(name.length, 26); lh.writeUInt16LE(0, 28);
    await write(Buffer.concat([lh, name])); await write(buf);
    const ch = Buffer.alloc(46); ch.writeUInt32LE(0x02014b50, 0); ch.writeUInt16LE(20, 4); ch.writeUInt16LE(20, 6); ch.writeUInt16LE(0x0800, 8); ch.writeUInt16LE(0, 10);
    ch.writeUInt16LE(dosT, 12); ch.writeUInt16LE(dosD, 14); ch.writeUInt32LE(crc, 16); ch.writeUInt32LE(buf.length, 20); ch.writeUInt32LE(buf.length, 24); ch.writeUInt16LE(name.length, 28); ch.writeUInt32LE(off, 42);
    central.push(Buffer.concat([ch, name])); off += 30 + name.length + buf.length;
    }
  }
  const cd = Buffer.concat(central);
  const eo = Buffer.alloc(22); eo.writeUInt32LE(0x06054b50, 0); eo.writeUInt16LE(central.length, 8); eo.writeUInt16LE(central.length, 10); eo.writeUInt32LE(cd.length, 12); eo.writeUInt32LE(off, 16);
  await write(cd); res.end(eo);
}
// يقسّم الملفات على دفعات: الصورة وزنها 1 والمقطع 4، والدفعة ما تتعدى 12 (عشان تخلص قبل حد الـ 60 ثانية)
// رابط الدمج: القائمة مضغوطة (deflate) عشان الرابط ما يطول
function makeMerge(raws, account, origin) {
  const a = (account || '').replace(/^@/, '').replace(/[^A-Za-z0-9._-]/g, '') || '_';
  const list = raws.map(x => {
    const p = /^ig/.test(x.post || '') && /^[A-Za-z0-9_-]+$/.test(x.post.slice(2)) ? x.post.slice(2) : '';
    const e = { u: x.src || x.url, t: x.type === 'video' ? 'video' : 'photo', i: x.index };
    if (p && e.t === 'photo') e.m = { p, n: +(((x.name || '').match(/_(\d+)\.jpg$/) || [])[1] || x.index) };
    return e;
  });
  const b = require('zlib').deflateRawSync(Buffer.from(JSON.stringify(list), 'utf8'), { level: 9 }).toString('base64url').match(/.{1,80}/g).join('/');
  return `${origin}/m/${a}/${b}.mp4`;
}
function makeZips(raws, account, origin) {
  const a = (account || '').replace(/^@/, '').replace(/[^A-Za-z0-9._-]/g, '') || '_';
  const out = []; let cur = [], w = 0, len = 0;
  const flush = () => { if (!cur.length) return; const b = Buffer.from(JSON.stringify(cur), 'utf8').toString('base64url').match(/.{1,80}/g).join('/'); out.push(`${origin}/z/${a}/${b}.zip`); cur = []; w = 0; len = 0; };
  for (const x of raws) {
    const p = /^ig/.test(x.post || '') && /^[A-Za-z0-9_-]+$/.test(x.post.slice(2)) ? x.post.slice(2) : '';
    const e = { u: x.src || x.url, t: x.type === 'video' ? 'video' : 'photo', i: x.index };
    if (p && e.t === 'photo') e.m = { p, n: +(((x.name || '').match(/_(\d+)\.jpg$/) || [])[1] || x.index) };
    if (x.live && e.t === 'photo') { e.lv = x.live; e.id = liveId(x.id || x.url); } // صورة حية: JPG + MOV بنفس المعرّف
    const ew = e.t === 'video' ? 4 : e.lv ? 2 : 1, el = JSON.stringify(e).length;
    if (cur.length && (w + ew > 12 || len + el > 4500)) flush();
    cur.push(e); w += ew; len += el;
  }
  flush();
  return out;
}
// ---------- التوجيه ----------
async function expand(link) {
  // الروابط المختصرة (snapchat.com/t/… و vm.tiktok.com) نفتحها عشان نعرف الرابط الحقيقي
  if (!/snapchat\.com\/t\/|vm\.tiktok\.com|vt\.tiktok\.com|tiktok\.com\/t\/|instagram\.com\/share\//.test(link)) return link;
  try { const r = await fetch(link, { redirect: 'follow', headers: { 'User-Agent': UA_IPHONE }, signal: AbortSignal.timeout(10000) }); return r.url || link; }
  catch (e) { return link; }
}

async function resolve(raw, mode, opt = {}) {
  const link = await expand((raw.match(/https?:\/\/\S+/) || [raw.trim()])[0]);
  let u; try { u = new URL(link.startsWith('http') ? link : 'https://' + link); } catch (e) { fail('الرابط غير صحيح'); }
  const host = u.hostname.replace(/^(www|m|mobile|vm|vt)\./, '');
  const parts = u.pathname.split('/').filter(Boolean);
  const avatar = mode === 'avatar';

  if (/instagram\.com$/.test(host)) {
    if (parts[0] === 'stories' && parts[1] === 'highlights' && parts[2]) {
      if (avatar) fail('أرسل رابط الحساب لصورة البروفايل');
      const smi = (u.searchParams.get('story_media_id') || '').split('_')[0];
      return igReels('highlight:' + parts[2], smi || undefined);
    }
    if (parts[0] === 'stories' && parts[1]) return avatar ? igAvatar(parts[1]) : igStories(parts[1], parts[2]);
    if (['p', 'reel', 'reels', 'tv'].includes(parts[0]) || ['p', 'reel', 'reels', 'tv'].includes(parts[1])) {
      if (avatar) fail('لصورة البروفايل أرسل رابط الحساب نفسه');
      return igPost(['p', 'reel', 'reels', 'tv'].includes(parts[0]) ? parts[1] : parts[2], parseInt(u.searchParams.get('img_index'), 10) || 0);
    }
    if (parts[0]) {
      if (avatar || opt.kind === 'avatar') return igAvatar(parts[0]);
      if (opt.kind === 'highlights') return igHighlights(parts[0]);
      if (opt.kind === 'highlight' && opt.hid) return igReels('highlight:' + String(opt.hid).replace(/^highlight:/, ''));
      if (opt.kind === 'posts') return igAllPosts(parts[0], opt.max);
      return igStories(parts[0]);
    }
  }
  if (/snapchat\.com$/.test(host)) {
    const user = parts[0] === 'add' ? parts[1] : (parts[0] || '').replace(/^@/, '');
    if (parts[0] === 'spotlight' || parts[0] === 't' || parts[0] === 'p') {
      if (process.env.COBALT_URL) return viaCobalt(link);
      return snapSpotlight(link);
    }
    if (user) return avatar ? snapAvatar(user) : snapStories(user, true, link, opt.kind === 'highlights' || opt.kind === 'highlight' ? 'highlight' : opt.kind === 'spotlight' ? 'spotlight' : '');
  }
  if (/(^|\.)(x|twitter|fxtwitter|vxtwitter|fixupx)\.com$/.test(host)) {
    if (parts[1] === 'status' && !avatar) return xPost(parts[2]);
    if (parts[0]) return xAvatar(parts[0]);
  }
  if (/tiktok\.com$/.test(host)) {
    const user = (parts[0] || '').startsWith('@') ? parts[0].slice(1) : null;
    if (avatar && user) return ttAvatar(user);
    if (user && parts.length === 1) {
      if (opt.kind === 'posts') return ttAllPosts(user, opt.max, opt.origin);
      if (opt.kind === 'stories') return ttStories(user, '', opt.origin);
      return ttStories(user, '', opt.origin);
    }
    if (parts[1] === 'story' && parts[2]) return ttStories(user, parts[2], opt.origin);
    if (user && parts[1] === 'playlist' && parts[2]) {
      const mid = (decodeURIComponent(parts[2]).match(/(\d{10,})$/) || [])[1];
      if (mid) return ttPlaylist(user, mid, opt.origin);
    }
    // رابط /photo/<id> أو /video/<id>: لو هو ستوري، نرجّع كل ستوريات الحساب والمحددة عليها علامة
    if (user && (parts[1] === 'photo' || parts[1] === 'video') && parts[2] && opt.kind !== 'post') {
      try { const st = await ttStories(user, parts[2], opt.origin, true); if (st) return st; } catch (e) { /* نكمل كبوست عادي */ }
    }
    return ttPost(link);
  }
  if (avatar) fail('صورة البروفايل متاحة لـ X وإنستقرام وسناب وتيك توك');
  if (process.env.COBALT_URL) return viaCobalt(link);
  fail('هالمنصة تحتاج cobalt (غير مفعّل حالياً). المدعوم الحين: X، إنستقرام، تيك توك، سناب');
}

module.exports = async (req, res) => {
  const q = new URL(req.url, 'http://localhost').searchParams;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Cache-Control', 'no-store');
  try {
    // رابط الصورة الموسومة صار مسار بدون ? و & و % :  /i/<الحساب>/<base64>.jpg
    // الشكل: /i/<الحساب>/p/<كود البوست>/<رقم>.jpg  (إنستقرام، قصير)
    //    أو: /i/<الحساب>/<base64 مقسّم على أجزاء قصيرة>.jpg  (الباقي)
    // الجوال ينزّل الصورة بنفسه ويرسلها هنا، والسيرفر يكتب فيها اسم الحساب ويرجعها
    if (req.method === 'POST' && q.get('tagbin') === '1') {
      const chunks = []; for await (const c of req) chunks.push(c);
      let buf = Buffer.concat(chunks);
      if (!buf.length && req.body) buf = Buffer.isBuffer(req.body) ? req.body : Buffer.from(req.body);
      const acc = (q.get('a') || '').replace(/^@/, '');
      let img, ct = 'image/jpeg';
      try { img = await tagBuffer(buf, acc ? '@' + acc : '', ''); }
      catch (e) {
        // ما قدرنا نفك الصورة: نرجعها مثل ما هي عشان تنحفظ على الأقل
        console.log('tagbin fail', e.message, 'len', buf.length, 'head', buf.slice(0, 16).toString('hex'), JSON.stringify(buf.slice(0, 40).toString('latin1')));
        img = buf; const h = buf.slice(0, 12).toString('latin1');
        ct = /ftypavif/.test(h) ? 'image/avif' : /ftyphei|ftypmif/.test(h) ? 'image/heic' : /^RIFF/.test(h) ? 'image/webp' : /^\x89PNG/.test(h) ? 'image/png' : 'application/octet-stream';
        res.setHeader('X-Tag-Error', encodeURIComponent(e.message));
      }
      res.statusCode = 200; res.setHeader('Content-Type', ct);
      res.setHeader('Content-Disposition', 'inline; filename="' + (acc || 'photo').replace(/[^\w.@-]/g, '') + '.jpg"');
      res.end(img); return;
    }
    // فيديو موسوم: /v/<الحساب>/<base64 مقسّم>.mp4
    let vpath = '';
    const vm = (req.url || '').split('?')[0].match(/^\/v\/(.+)$/);
    if (vm) vpath = vm[1]; else if (q.get('vp')) vpath = q.get('vp');
    if (vpath) {
      const segs = decodeURIComponent(vpath).replace(/\.mp4$/, '').split('/').filter(Boolean);
      const acc = (segs.shift() || '').replace(/^@/, '');
      const src = Buffer.from(segs.join(''), 'base64url').toString('utf8');
      if (!/^https?:\/\//.test(src)) fail('رابط الفيديو وصل ناقص');
      let ok = false;
      try { ok = await streamTaggedVideo(src, acc ? '@' + acc : '', res); } catch (e) { if (res.headersSent) { try { res.end(); } catch (_) {} return; } }
      if (!ok && !res.headersSent) { res.statusCode = 302; res.setHeader('Location', src); res.end(); }
      return;
    }
    // ZIP: /z/<الحساب>/<قائمة>.zip
    { let zpath = ''; const zm = (req.url || '').split('?')[0].match(/^\/z\/(.+)$/);
      if (zm) zpath = zm[1]; else if (q.get('zp')) zpath = q.get('zp');
      if (zpath) { await streamZip(zpath, req, res); return; } }
    let ipath = '';
    const um = (req.url || '').split('?')[0].match(/^\/i\/(.+)$/);
    if (um) ipath = um[1]; else if (q.get('ip')) ipath = q.get('ip');
    if (ipath || q.get('tagimg') === '1') {
      let acc = q.get('a') || q.get('tag') || '', s64 = (q.get('s') || '').replace(/\.jpg$/, ''), meta = null, src = '';
      if (ipath) {
        const segs = decodeURIComponent(ipath).replace(/\.jpg$/, '').split('/').filter(Boolean);
        acc = segs.shift() || '';
        if (segs[0] === 'p' && segs[1]) {
          meta = { p: segs[1], n: +segs[2] || 1 };
          const fresh = await igPost(meta.p);
          const it = fresh[meta.n - 1];
          src = it ? (it.type === 'photo' ? it.url : it.thumb) : '';
        } else s64 = segs.join('');
      }
      const tg = acc ? '@' + acc.replace(/^@/, '') : '';
      if (!src) src = s64 ? Buffer.from(s64, 'base64url').toString('utf8') : (q.get('src') || '');
      if (src.startsWith('{')) { try { meta = JSON.parse(src); src = meta.u || ''; } catch (e) {} }
      if (!/^https?:\/\//.test(src)) fail('رابط الصورة وصل ناقص للسيرفر (اتأكد ما فيه URL Encode قبل Get Contents)');
      let img;
      try { img = await tagImage(src, tg, q.get('mode') || '', meta); }
      catch (e) {
        // آخر حل: نحوّلك على الصورة الأصلية مباشرة (تنحفظ بدون اسم الحساب بس ما تخرب)
        res.statusCode = 302; res.setHeader('Location', src); res.end(); return;
      }
      res.statusCode = 200;
      res.setHeader('Content-Type', 'image/jpeg');
      res.setHeader('Content-Disposition', 'inline; filename="' + (tg || 'photo').replace(/[^\w.@-]/g, '') + '.jpg"');
      res.setHeader('Cache-Control', 'public, max-age=86400');
      res.end(img); return;
    }
    // igfetch=1&u=<رابط>: يقول للجوال وش يجيب من إنستقرام بكوكيزه (الكوكيز ما توصل هنا أبداً)
    // بوست/ريلز ← رابط API معلومات البوست (JSON)، غيره ← نفس الرابط
    if (q.get('igfetch') === '1') {
      const lk = q.get('u') || '';
      const pc = (lk.match(/instagram\.com\/(?:[^/?#]+\/)?(?:p|reel|reels|tv)\/([A-Za-z0-9_-]+)/) || [])[1];
      res.statusCode = 200;
      res.end(JSON.stringify({ ok: true, fetch: pc ? `https://www.instagram.com/api/v1/media/${igShortcodeToId(pc)}/info/` : lk }));
      return;
    }
    // فحص رد Apify من آخر تشغيل (ما يكلّف شي): /api/media?debug=apify
    // فحص مؤقت: رد tikwm الخام لمنشور تيك توك (بدون أي كوكيز)
    if (q.get('debug') === 'tt') {
      const { json } = await getJSON('https://www.tikwm.com/api/?hd=1&url=' + encodeURIComponent(q.get('u') || ''), { headers: { 'User-Agent': UA_WEB } });
      res.statusCode = 200; res.end(JSON.stringify(json)); return;
    }
    if (q.get('debug') === 'snap') {
      const user = (q.get('user') || 'snapchat').replace(/^@/, '');
      const { status, text } = await getHTML('https://www.snapchat.com/@' + user, UA_IPHONE, { 'Accept': 'text/html' });
      const near = (k, n = 160) => { const i = text.indexOf(k); return i < 0 ? '' : text.slice(Math.max(0, i - 40), i + n).replace(/\s+/g, ' '); };
      const out = {
        status, len: text.length,
        title: (text.match(/<title>([^<]*)/) || [])[1] || '',
        hasNextData: text.includes('__NEXT_DATA__'),
        hasNextF: text.includes('__next_f'),
        count_mediaUrl: (text.match(/mediaUrl/g) || []).length,
        count_snapList: (text.match(/snapList/g) || []).length,
        count_sccdn: (text.match(/sc-cdn\.net/g) || []).length,
        near_mediaUrl: near('mediaUrl'),
        near_snapList: near('snapList'),
        scripts: (text.match(/<script[^>]*id="[^"]+"/g) || []).slice(0, 10)
      };
      // أسماء الحقول اللي قبل روابط sc-cdn (الشكل الجديد مهرّب \")
      const keyCount = {};
      for (const m of text.matchAll(/\\?"(\w+)\\?":\\?"(https:[^"\\]*sc-cdn\.net[^"\\]*)/g)) keyCount[m[1]] = (keyCount[m[1]] || 0) + 1;
      out.urlKeys = keyCount;
      const snips = []; let from = 0;
      for (let k = 0; k < 4; k++) { const i = text.indexOf('sc-cdn.net', from); if (i < 0) break; snips.push(text.slice(Math.max(0, i - 260), i + 120).replace(/\s+/g, ' ')); from = i + 4000; }
      out.snips = snips;
      // نفك الهروب ونشوف كل رابط فيديو/صورة تحت أي قائمة
      const un = text.replace(/\\\\"/g, '"').replace(/\\"/g, '"');
      const listOf = (idx) => { const back = un.slice(Math.max(0, idx - 6000), idx); const all = [...back.matchAll(/"(\w+)":\[/g)]; return all.length ? all[all.length - 1][1] : '?'; };
      const lists = {};
      for (const key of ['videoUrl', 'contentUrl', 'mediaUrl', 'thumbnailUrl']) {
        for (const m of un.matchAll(new RegExp('"' + key + '":"(https:[^"]+)', 'g'))) { const l = key + '@' + listOf(m.index); lists[l] = (lists[l] || 0) + 1; }
      }
      out.lists = lists;
      const iv = un.indexOf('"videoUrl"'); out.aroundVideo = iv < 0 ? '' : un.slice(Math.max(0, iv - 500), iv + 300).replace(/\s+/g, ' ');
      const ic = un.indexOf('"contentUrl"'); out.aroundContent = ic < 0 ? '' : un.slice(Math.max(0, ic - 400), ic + 200).replace(/\s+/g, ' ');
      { const ctx = []; let f = 0; for (let k = 0; k < 4; k++) { const i = un.indexOf('"story"', f); if (i < 0) break; ctx.push(un.slice(Math.max(0, i - 220), i + 220).replace(/\s+/g, ' ')); f = i + 500; } out.storyCtx = ctx; }
      out.parsed = (() => { const a = snapFromRsc(snapUnescape(text), user, ''); return { total: a.length, story: a.filter(x => x.kind === 'story').length, highlight: a.filter(x => x.kind === 'highlight').length, spotlight: a.filter(x => x.kind === 'spotlight').length, first: a.slice(0, 2).map(x => x.kind + ' ' + x.type + ' ' + x.url.slice(0, 60)) }; })();
      for (const w of ['story', 'Story', 'highlight', 'Highlight', 'spotlight', 'Spotlight']) out['u_' + w] = (un.match(new RegExp('"' + w + '\\w*"', 'g')) || []).slice(0, 8);
      for (const w of ['snapMediaType', 'mediaType', 'snapUrls', 'mediaPreviewUrl', 'snapIndex', 'storyId', 'curatedHighlights', 'spotlightHighlights', 'publicProfileInfo', 'snaps']) out['c_' + w] = (text.match(new RegExp(w, 'g')) || []).length;
      res.end(JSON.stringify(out, null, 1)); return;
    }
    if (q.get('debug') === 'ig') {
      const sid = process.env.IG_SESSIONID || '';
      const out = { hasSession: !!sid, length: sid.length, hasSpace: /\s/.test(sid), startsWithName: /^\s*sessionid/i.test(sid) };
      try {
        const r = await fetchJar('https://www.instagram.com/api/v1/media/' + igShortcodeToId('DgiM6yXjabO') + '/info/', { headers: igHeaders(true) });
        const t = await r.text();
        out.status = r.status; out.location = r.headers.get('location') || '';
        let j = null; try { j = JSON.parse(t); } catch (e) {}
        out.json = !!j; out.message = j ? (j.message || j.status || '') : t.slice(0, 120).replace(/\s+/g, ' ');
        out.items = j && j.items ? j.items.length : 0;
        if (j && j.items && j.items[0]) out.types = (j.items[0].carousel_media || [j.items[0]]).map(x => x.media_type);
      } catch (e) { out.error = (e && e.message) + (e && e.cause ? ' (' + (e.cause.code || e.cause.message) + ')' : ''); }
      try { const u = await igUser(q.get('user') || 'cristiano'); out.user = { id: u.id, username: u.username }; } catch (e) { out.userError = e.message; }
      res.end(JSON.stringify(out)); return;
    }
    // الجوال يجيب الستوريات من إنستقرام بنفسه ويرسل الرد هنا (POST) عشان نرتبه
    let posted = null, selNote = '';
    if (req.method === 'POST' && q.get('igpage') === '1') {
      // نقرأ الجسم خام بدون req.body (لأن Vercel يحاول يحوله JSON ويطيح)
      let html = '';
      { const chunks = []; for await (const c of req) chunks.push(c); html = Buffer.concat(chunks).toString('utf8'); }
      if (!html) { try { const b = req.body; html = Buffer.isBuffer(b) ? b.toString('utf8') : (typeof b === 'string' ? b : JSON.stringify(b || '')); } catch (e) {} }
      const rm = igReelsFromHtmlAny(String(html || ''));
      // بوست أو ريلز (/p/ أو /reel/): الجوال جاب صفحة البوست بالكوكيز، نطلّع الملفات منها
      const pcode = ((q.get('u') || '').match(/instagram\.com\/(?:[^/?#]+\/)?(?:p|reel|reels|tv)\/([A-Za-z0-9_-]+)/) || [])[1];
      if (!rm && pcode) {
        let pj = null; try { pj = JSON.parse(String(html || '')); } catch (e) {}
        if (pj && (pj.message === 'login_required' || pj.require_login)) fail('كوكيز الجوال انتهت. افتح Opera GX في اللابتوب وتأكد إنك مسجّل دخول إنستقرام، اقفله، وشغّل مهمة IG Cookie Sync، وبعدها جرّب مرة ثانية');
        if (pj && pj.status === 'fail') fail('إنستقرام رفض الطلب: ' + String(pj.message || '').slice(0, 80) + '. جرّب بعد شوي، وإذا تكرر حدّث الكوكيز من اللابتوب');
        const it = (pj && pj.items && pj.items[0]) || igPostItemFromHtml(String(html || ''));
        let r = it ? igItemMedia(it, 'ig_' + pcode) : [];
        if (r.length) {
          const pi = parseInt(((q.get('u') || '').match(/img_index=(\d+)/) || [])[1], 10) || 0;
          if (pi && r[pi - 1]) r[pi - 1].sel = true;
          r = tag(r, it.user && it.user.username);
        } else r = igEmbedItems(String(html || ''), pcode, 0) || [];
        if (!r.length) fail(/accounts\/login/.test(html || '') && !pj
          ? 'كوكيز الجوال انتهت (إنستقرام رجّع صفحة تسجيل الدخول). افتح Opera GX في اللابتوب وسجّل دخول إنستقرام، اقفله، وشغّل IG Cookie Sync، وبعدها جرّب'
          : 'المسارين فشلوا: التضمين ما أعطى البوست، وحتى بكوكيز جوالك ما وصل. يمكن الحساب خاص وحسابك الثانوي مو متابعه، أو البوست انحذف. افتح الرابط في إنستقرام وتأكد إنه يفتح بحسابك الثانوي');
        posted = r;
      }
      if (!rm && !posted && q.get('dbg') === '1') { const h = String(html || ''); fail('تشخيص: len=' + h.length + ' title=' + ((h.match(/<title[^>]*>([^<]*)/) || [])[1] || '-') + ' reels=' + (h.indexOf('reels_media') >= 0) + ' login=' + /accounts\/login/.test(h) + ' start=' + h.slice(0, 120).replace(/\s+/g, ' ')); }
      if (!rm && !posted) fail(/login|"require_login"/.test(html || '') && !/reels_media/.test(html || '') ? 'جلسة إنستقرام في الاختصار انتهت: حدّث الكوكيز' : 'ما لقيت ستوريات بالصفحة (يمكن الحساب ما عنده ستوري الحين)');
      // u= الرابط اللي شاركته: لو فيه رقم ستوري (/stories/<user>/<id>) نعلّم عليها عشان قائمة الاختيار
      const spk = ((q.get('u') || '').match(/\/stories\/[^/?#]+\/(\d+)/) || [])[1] || ((q.get('u') || '').match(/story_media_id=(\d+)/) || [])[1] || q.get('pk') || '';
      if (rm) { try { posted = parseReel({ reels_media: rm }, '', spk); } catch (e) { posted = parseReel({ reels_media: rm }, '', ''); if (spk) selNote = `⚠️ رقم الستوري ${spk.slice(-6)} ما ينطابق`; } }
      if (rm && !spk && /\/s\/|highlights/.test(q.get('u') || '')) selNote = '⚠️ الرابط وصل بدون رقم ستوري: ' + (q.get('u') || '').slice(0, 60);
      { const o = 'https://' + (req.headers && req.headers.host || 'post-five-gamma.vercel.app'); const ac = encodeURIComponent((posted.account || '').replace(/^@/, ''));
        posted.forEach(x => { x.src = x.url; if (x.type === 'photo') { x.tagurl = `${o}/api/media?tagbin=1&a=${ac}`; x.info = 'https://www.instagram.com/api/v1/media/' + String(x.id || '').replace(/^ig/, '') + '/info/'; } }); }
    }
    // الجوال يجيب صفحة العرض حق البوست بنفسه (إنستقرام يرفض سيرفرات Vercel) ويرسلها هنا
    if (req.method === 'POST' && q.get('igembed') === '1') {
      let html = '';
      { const chunks = []; for await (const c of req) chunks.push(c); html = Buffer.concat(chunks).toString('utf8'); }
      const lk = q.get('u') || '';
      const pm = lk.match(/instagram\.com\/(?:[^/?#]+\/)?(?:p|reel|reels|tv)\/([A-Za-z0-9_-]+)/);
      if (!pm) fail('أرسل رابط البوست في u=');
      const idx = parseInt((lk.match(/img_index=(\d+)/) || [])[1], 10) || 0;
      posted = igEmbedItems(html, pm[1], idx);
      if (!posted) fail(html.length < 2000 ? 'الجوال ما قدر يجيب صفحة البوست من إنستقرام' : 'إنستقرام ما أعطى البوست (يمكن خاص أو محذوف)');
    }
    if (req.method === 'POST' && q.get('igjson') === '1') {
      let body = req.body;
      if (body == null) { const chunks = []; for await (const c of req) chunks.push(c); body = Buffer.concat(chunks).toString('utf8'); }
      if (Buffer.isBuffer(body)) body = body.toString('utf8');
      if (typeof body === 'string') { try { body = JSON.parse(body); } catch (e) { fail('الرد اللي وصل من إنستقرام مو JSON. ممكن الجلسة في الاختصار انتهت'); } }
      if (body && body.error) fail('سفاري: ' + body.error);
      posted = parseReel(body, '', q.get('pk') || (body && body._pk) || '');
      // للصور: الرابط الأصلي (الجوال ينزّله) + رابط الوسم
      { const o = 'https://' + (req.headers && req.headers.host || 'post-five-gamma.vercel.app'); const ac = encodeURIComponent((posted.account || '').replace(/^@/, ''));
        posted.forEach(x => { if (x.type === 'photo') { x.src = x.url; x.tagurl = `${o}/api/media?tagbin=1&a=${ac}`; } else { x.src = x.url; } }); }
    }
    const raw = q.get('url') || (posted ? 'https://www.instagram.com/' + (posted.account || 'stories') + '/' : '');
    if (!raw) fail('أرسل الرابط في url=');
    if (q.get('kind') === 'hllist') {
      const m = raw.match(/instagram\.com\/([^/?#]+)/);
      if (!m) fail('أرسل رابط حساب إنستقرام');
      const list = await igHighlightList(m[1]);
      res.statusCode = 200;
      res.end(JSON.stringify({ ok: true, count: list.length, highlights: list, titles: list.map(h => `${h.title} (${h.count})`) }));
      return;
    }
    const maxPosts = Math.min(500, Math.max(1, parseInt(q.get('max'), 10) || 50));
    let items = posted || await resolve(raw, q.get('mode') === 'avatar' ? 'avatar' : 'auto', { kind: q.get('kind') || '', max: maxPosts, hid: q.get('hid') || '', origin: 'https://' + (req.headers && req.headers.host || 'post-five-gamma.vercel.app') });
    if (q.get('redirect') === '1') {
      if (!items || !items.length) fail('ما لقيت الملف');
      res.statusCode = 302; res.setHeader('Location', items[0].url); res.end(''); return;
    }
    const account = (items && items.account) || '';
    const isStory = !!(items && items.story);
    const platform = /instagram/.test(raw) ? 'إنستقرام' : /snapchat/.test(raw) ? 'سناب' : /tiktok/.test(raw) ? 'تيك توك' : /(x|twitter)\.com/.test(raw) ? 'X' : 'أخرى';
    const album = account ? `${account} – ${platform}` : platform;
    if (!items || !items.length) fail('ما لقيت شي للتحميل');
    // c= الخيار اللي اختاره من قائمة menu=1 (نص عربي): نحوله لـ sel/only
    const cc = q.get('c') || '';
    const cSel = /^(من\s*)?المحددة\s*(إلى|ل)/.test(cc) ? 'toend' : /^المحددة/.test(cc) ? 'one' : /^مخصص/.test(cc) ? 'custom' : cc ? 'all' : '';
    // «مدموج»: بدل الملفات نرجّع رابط فيديو واحد مدموج
    const wantMerge = /مدموج/.test(cc) || q.get('merge') === '1';
    // t= القائمة الثانية (نوع): المقاطع بس / الصور بس / الكل — تنطبق بعد النطاق
    const tt = q.get('t') || '';
    const tOnly = /^المقاطع/.test(tt) ? 'video' : /^الصور/.test(tt) ? 'photo' : '';
    const cOnly = /^المقاطع/.test(cc) ? 'video' : /^الصور/.test(cc) ? 'photo' : '';
    // only=video يجيب المقاطع بس، only=photo الصور بس
    const only = q.get('only') || cOnly;
    if (only === 'video' || only === 'photo') {
      const f = items.filter(x => x.type === only);
      if (!f.length) fail(only === 'video' ? 'ما فيه مقاطع، كله صور' : 'ما فيه صور، كله مقاطع');
      items = f;
    }
    items = items.map((x, i) => ({ ...x, index: i + 1 }));
    const total = items.length;
    // للبوستات: قائمة بوست واحد لكل غلاف عشان تختار البوستات من الصور المصغرة
    const posts = [];
    for (const x of items) if (x.post && !posts.find(p => p.post === x.post)) posts.push({ post: x.post, thumb: x.thumb, n: items.filter(y => y.post === x.post).length, first: x.index });
    const selIdx = items.findIndex(x => x.sel); // -1 إذا الرابط لحساب مو لستوري محددة
    const selected = selIdx >= 0 ? selIdx + 1 : null;

    // menu=1: قائمة جاهزة للاختصار (تطلع الخيارات المفيدة بس)
    if (q.get('menu') === '1') {
      const v = items.filter(x => x.type === 'video').length, p = items.filter(x => x.type === 'photo').length;
      const choices = [];
      if (selected && total > 1) choices.push('المحددة بس');
      choices.push(`الكل (${total})`);
      if (v && p) { choices.push(`المقاطع بس (${v})`); choices.push(`الصور بس (${p})`); }
      // كل ملف برقمه ونوعه داخل نفس القائمة: تختار ملف واحد معيّن بدون تعديل الاختصار
      const picks = items.map(x => `${x.index} · ${x.type === 'video' ? '🎥 مقطع' : '📷 صورة'}${x.sel ? ' ⭐' : ''}`);
      if (total > 1) choices.push(...picks);
      // القائمتين الجديدة: scope (النطاق) و types (النوع، تطلع بس إذا فيه صور ومقاطع)
      const scope = [];
      if (selected && total > 1) { scope.push(`المحددة بس (رقم ${selected})`); if (selected < total) scope.push(`المحددة إلى النهاية (${selected}-${total})`); }
      scope.push(`الكل (${total})`);
      if (total > 1) scope.push(`مخصص (من 1 إلى ${total})`);
      if (isStory && total > 1) scope.push('الكل مدموج فيديو واحد');
      if (isStory && selected && selected < total) scope.push(`من المحددة للنهاية مدموج (${selected}-${total})`);
      if (selNote) scope.push(selNote);
      const types = (v && p) ? [`الكل`, `المقاطع بس (${v})`, `الصور بس (${p})`] : [];
      res.statusCode = 200;
      res.end(JSON.stringify({ ok: true, count: total, selected, account, choices, picks, scope, types }));
      return;
    }
    // info=1: يرجّع العدد ورقم الستوري المحددة بس، عشان الاختصار يسأل وش تبي
    if (q.get('info') === '1') {
      res.statusCode = 200;
      res.end(JSON.stringify({ ok: true, count: total, selected, account, platform, album, posts,
        videos: items.filter(x => x.type === 'video').length, photos: items.filter(x => x.type === 'photo').length }));
      return;
    }

    // sel: one | all | toend | next (&n=) | range (&from=&to=)
    const sel = q.get('sel') || cSel || (selected ? 'one' : 'all');
    const num = (k, d) => { const v = parseInt(q.get(k), 10); return Number.isFinite(v) ? v : d; };
    const need = () => { if (!selected) fail('الرابط ما فيه ستوري محددة. اختر «الكل» أو «مخصص»'); };
    let a = 1, b = total;
    if (sel === 'one') { need(); a = b = selected; }
    else if (sel === 'toend') { need(); a = selected; }
    else if (sel === 'next') { need(); a = selected; b = selected + Math.max(0, num('n', 10)); }
    else if (sel === 'range') { a = num('from', 1); b = num('to', total); }
    else if (sel === 'custom') {
      // nums= مثل "3-7" أو "2,5,9" أو "3-7 10" (الأرقام العربية ٠-٩ مقبولة)
      const raw = (q.get('nums') || '').replace(/[٠-٩]/g, d => '٠١٢٣٤٥٦٧٨٩'.indexOf(d)).replace(/[–—إلى]+/g, '-');
      const want = new Set();
      for (const m of raw.matchAll(/(\d+)\s*(?:-\s*(\d+))?/g)) {
        let x = +m[1], y = m[2] ? +m[2] : x; if (x > y) [x, y] = [y, x];
        for (let k = Math.max(1, x); k <= Math.min(y, total); k++) want.add(k);
      }
      if (!want.size) fail(`اكتب أرقام بين 1 و ${total}، مثل 3-7 أو 2,5`);
      items = items.filter(x => want.has(x.index));
    }
    if (sel !== 'custom') { a = Math.max(1, Math.min(a, total)); b = Math.max(a, Math.min(b, total)); items = items.slice(a - 1, b); }
    items = items.map(({ sel: _s, ...x }) => x);
    if (tOnly) {
      const f = items.filter(x => x.type === tOnly);
      if (!f.length) fail(tOnly === 'video' ? 'ما فيه مقاطع في اللي اخترته' : 'ما فيه صور في اللي اخترته');
      items = f;
    }
    // p= الأرقام اللي اختارها من «أختار بنفسي» (مثل "1 · 📷 صورة|4 · 🎥 مقطع")
    const pk = (q.get('p') || '').match(/\d+/g) || ((cc.match(/^\s*(\d+)\s*·/) || [])[1] ? [cc.match(/^\s*(\d+)/)[1]] : null);
    if (pk && pk.length) {
      const want = new Set(pk.map(Number));
      items = items.filter(x => want.has(x.index));
      if (!items.length) fail('ما اخترت شي من القائمة');
    }
    const rawByIndex = new Map(items.map(x => [x.index, x])); // قبل تغيير الروابط (للـ ZIP)
    // tag=1: الصور تمر على سيرفرك عشان ينكتب فيها @الحساب، فتنبحث في تطبيق الصور
    if ((q.get('tag') === '1' || q.get('tag') === 'bar') && account) {
      const origin = 'https://' + (req.headers && req.headers.host || 'post-five-gamma.vercel.app');
      const a = account.replace(/^@/, '').replace(/[^A-Za-z0-9._-]/g, '');
      const md = q.get('tag') === 'bar' ? '?mode=bar' : '';
      items = items.map(x => {
        if (x.type === 'video' && x.url && q.get('vtag') !== '0') {
          // الفيديو يمر على السيرفر بالتدفق ويتكتب فيه اسم الحساب (بدون إعادة ترميز)
          const vb = Buffer.from(x.url, 'utf8').toString('base64url').match(/.{1,80}/g).join('/');
          return { ...x, src: x.src || x.url, url: `${origin}/v/${a}/${vb}.mp4` };
        }
        if (x.type !== 'photo') return x;
        const p = /^ig/.test(x.post || '') && /^[A-Za-z0-9_-]+$/.test(x.post.slice(2)) ? x.post.slice(2) : '';
        const n = +(((x.name || '').match(/_(\d+)\.jpg$/) || [])[1] || x.index);
        // الرابط الأصلي + (لإنستقرام) كود البوست احتياط لو رفض؛ مقسّم أجزاء قصيرة عشان الاختصار ما يقصّه
        const payload = p ? JSON.stringify({ u: x.url, p, n }) : x.url;
        const b = Buffer.from(payload, 'utf8').toString('base64url').match(/.{1,80}/g).join('/');
        return { ...x, url: `${origin}/i/${a}/${b}.jpg${md}` };
      });
    }
    // pick=رقم بوست,رقم بوست… (من قائمة posts) يحمّل البوستات المختارة بس
    if (q.get('pick')) {
      const want = new Set(q.get('pick').split(/[,\s]+/).filter(Boolean));
      items = items.filter(x => want.has(x.post) || want.has(String(x.index)));
      if (!items.length) fail('ما لقيت البوستات المختارة');
    }
    // zips: نفس الملفات بالترتيب، كل دفعة ملف ZIP واحد (الوسم فيها إذا tag=1)
    const zorigin = 'https://' + (req.headers && req.headers.host || 'post-five-gamma.vercel.app');
    const zips = makeZips(items.map(x => rawByIndex.get(x.index) || x), (q.get('tag') === '1' || q.get('tag') === 'bar') ? account : '', zorigin);
    res.statusCode = 200;
    // merge: رابط فيديو واحد مدموج (إذا اختار «مدموج»)
    const merge = wantMerge && items.length > 1 ? makeMerge(items.map(x => rawByIndex.get(x.index) || x), account, zorigin) : '';
    res.end(JSON.stringify({ ok: true, account, platform, album, total, selected, from: a, to: b, count: items.length, items, zips, merge, ids: items.map(x => x.id || x.url).join('\n') }));
  } catch (e) {
    res.statusCode = 200; // نرجّع 200 عشان الاختصار يقرأ رسالة الخطأ ويعرضها
    res.end(JSON.stringify({ ok: false, count: 0, items: [], fallback: (e && e.fallback) || '', fetch: (e && e.fetch) || '', error: e instanceof UserError ? e.message : ('خطأ غير متوقع: ' + (e && e.message) + (e && e.cause ? ' (' + (e.cause.code || e.cause.message) + ')' : '')) }));
  }
};
module.exports.resolve = resolve;
module.exports._h = { grabImage, tagVideoBuffer, UA_IPHONE, sleep, tagBuffer, liveId };
module.exports._streamTaggedVideo = streamTaggedVideo;

module.exports._pm = typeof patchMoov === 'function' ? patchMoov : null;
return module.exports;
})(__req, { exports: {} }, {});

// ---- محوّل: طلب Cloudflare ← (req, res) بنفس شكل Node ----
const toU8 = c => c == null ? new Uint8Array(0) : typeof c === 'string' ? new TextEncoder().encode(c) : c instanceof Uint8Array ? c : new Uint8Array(c);
async function runNode(handler, request, ctx) {
  const u = new URL(request.url);
  const hdr = {}; request.headers.forEach((v, k) => { hdr[k] = v; }); hdr.host = u.host;
  const req = { url: u.pathname + u.search, method: request.method, headers: hdr, body: undefined,
    async *[Symbol.asyncIterator]() { if (!request.body) return; const r = request.body.getReader(); for (;;) { const { value, done } = await r.read(); if (done) break; yield Buffer.from(value.buffer, value.byteOffset, value.byteLength); } } };
  const headers = new Headers(); const L = {};
  const emit = (ev) => { const a = L[ev] || []; L[ev] = []; a.forEach(f => { try { f(); } catch (e) {} }); };
  let status = 200, started = false, finished = false, full = null, resolveStart;
  const startP = new Promise(r => { resolveStart = r; });
  const ts = new TransformStream(); const writer = ts.writable.getWriter();
  const res = {
    get statusCode() { return status; }, set statusCode(v) { status = v; },
    setHeader(k, v) { headers.set(k, String(v)); }, getHeader(k) { return headers.get(k); }, removeHeader(k) { headers.delete(k); },
    get headersSent() { return started; },
    writeHead(s, h) { status = s; if (h) for (const k in h) headers.set(k, String(h[k])); return res; },
    write(chunk) { if (!started) { started = true; resolveStart('stream'); } writer.write(toU8(chunk)).catch(() => {}); if (writer.desiredSize <= 0) { writer.ready.then(() => emit('drain')).catch(() => {}); return false; } return true; },
    end(chunk) { if (finished) return; finished = true;
      if (!started) { started = true; full = chunk == null ? null : toU8(chunk); resolveStart('full'); }
      else { if (chunk != null) writer.write(toU8(chunk)).catch(() => {}); writer.close().catch(() => {}); }
      emit('finish'); emit('close'); },
    on(ev, f) { (L[ev] = L[ev] || []).push(f); return res; }, once(ev, f) { return res.on(ev, f); }
  };
  const p = Promise.resolve().then(() => handler(req, res)).catch(e => { if (!started) { status = 500; res.end(JSON.stringify({ ok: false, error: String(e && e.message || e) })); } })
    .finally(() => { if (!finished) res.end(); });
  const kind = await Promise.race([startP, p.then(() => 'done')]);
  if (kind === 'stream') { ctx.waitUntil(p); return new Response(ts.readable, { status, headers }); }
  const noBody = status === 204 || status === 304 || (status >= 300 && status < 400 && !full);
  return new Response(noBody ? null : full, { status, headers });
}
// رد tikwm اللي جابه الجوال: نحفظه 10 دقايق في كاش Cloudflare، وأي طلب tikwm بنفس الرابط ياخذه من الكاش
const __TTP = 'https://www.tikwm.com/api/?hd=1&url=';
const __ttKey = u => new Request('https://tt-cache.invalid/' + encodeURIComponent(u));
const __fetch0 = globalThis.fetch.bind(globalThis);
globalThis.fetch = async (input, init) => {
  const url = typeof input === 'string' ? input : (input && input.url) || '';
  if (url.startsWith(__TTP)) { try { const c = await caches.default.match(__ttKey(url)); if (c) return c; } catch (e) {} }
  return __fetch0(input, init);
};
async function __ttPut(request, u) {
  const key = u.searchParams.get('key') || '';
  const J = o => new Response(JSON.stringify(o), { headers: { 'Content-Type': 'application/json; charset=utf-8' } });
  if (!key.startsWith(__TTP)) return J({ ok: false, error: 'رابط tikwm غلط' });
  const txt = await request.text(); let j = null; try { j = JSON.parse(txt); } catch (e) {}
  if (!j || !j.data) return J({ ok: false, error: 'رد tikwm من الجوال ما فيه بيانات: ' + txt.slice(0, 120) });
  await caches.default.put(__ttKey(key), new Response(txt, { headers: { 'Content-Type': 'application/json', 'Cache-Control': 'max-age=600' } }));
  return J({ ok: true });
}
// /v/ (فيديو موسوم) بأقل معالج: نقرأ بس الصناديق قبل mdat ونكتب الوسم في moov،
// وباقي الملف (الفيديو نفسه) يمر من Cloudflare مباشرة بدون ما يلمسه الكود (pipeTo)
const __cat = (a, b) => { const o = new Uint8Array(a.length + b.length); o.set(a, 0); o.set(b, a.length); return o; };
async function __vTag(u, ctx) {
  const segs = decodeURIComponent(u.pathname.slice(3)).replace(/\.mp4$/, '').split('/').filter(Boolean);
  const acc = (segs.shift() || '').replace(/^@/, '');
  const src = Buffer.from(segs.join(''), 'base64url').toString('utf8');
  if (!/^https?:\/\//.test(src) || !acc) return null;
  const H = __media._h;
  const r = await fetch(src, { headers: { 'User-Agent': H.UA_IPHONE, 'Accept': '*/*' }, redirect: 'follow' });
  if (!r.ok || !r.body) return Response.redirect(src, 302);
  const reader = r.body.getReader(); let buf = new Uint8Array(0), done = false, moov = false, mAt = 0, mLen = 0;
  const pull = async () => { const { value, done: d } = await reader.read(); if (d) { done = true; return; } buf = buf.length ? __cat(buf, value) : value; };
  const need = async n => { while (buf.length < n && !done) await pull(); return buf.length >= n; };
  let head = new Uint8Array(0);
  while (true) {
    if (!(await need(8)) || head.length > 64 * 1048576) break;
    const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
    let size = dv.getUint32(0); const type = String.fromCharCode(buf[4], buf[5], buf[6], buf[7]);
    if (size === 1) { if (!(await need(16))) break; size = Number(new DataView(buf.buffer, buf.byteOffset, buf.byteLength).getBigUint64(8)); }
    if (type === 'mdat' || size < 8 || !/^[\x20-\x7e\xa9]{4}$/.test(type)) break;
    if (!(await need(size))) break;
    if (type === 'moov') { moov = true; mAt = head.length; mLen = size; }
    head = __cat(head, buf.subarray(0, size)); buf = buf.subarray(size);
  }
  if (!moov) { try { await reader.cancel(); } catch (e) {} return null; } // moov بعد الفيديو: نرجع للطريقة الكاملة
  let tagged = head;
  // نفس اللي تسويه الطريقة الكاملة: patchMoov على moov بس (الصناديق قبل mdat، فالإزاحات تنصلح)
  try { const pm = __media._pm(Buffer.from(head.subarray(mAt, mAt + mLen)), '@' + acc, true); if (pm && pm.length) tagged = __cat(__cat(head.subarray(0, mAt), new Uint8Array(pm.buffer, pm.byteOffset, pm.byteLength)), head.subarray(mAt + mLen)); } catch (e) {}
  const hd = new Headers({ 'Content-Type': 'video/mp4', 'Content-Disposition': 'inline; filename="@' + acc.replace(/[^\w.@-]/g, '') + '.mp4"', 'Cache-Control': 'public, max-age=86400' });
  const len = +r.headers.get('content-length'); if (len && !r.headers.get('content-encoding')) hd.set('Content-Length', String(len + tagged.length - head.length));
  const ts = new TransformStream(); const w = ts.writable.getWriter();
  ctx.waitUntil((async () => { await w.write(tagged); if (buf.length) await w.write(buf); w.releaseLock(); reader.releaseLock(); await r.body.pipeTo(ts.writable); })().catch(() => {}));
  return new Response(ts.readable, { status: 200, headers: hd });
}
const __heavy = () => (process.env.HEAVY_ORIGIN || '').replace(/\/$/, '');
const __worker = {
  async fetch(request, env, ctx) {
    const u = new URL(request.url);
    // الشغل الثقيل (ZIP والدمج) على Render: نحوّل الجوال له مباشرة
    if (/^\/(z|m)\//.test(u.pathname) || u.pathname.startsWith('/api/merge') || u.searchParams.get('zp')) {
      if (!__heavy()) return new Response(JSON.stringify({ ok: false, error: 'سيرفر ZIP/الدمج ما انضبط' }), { status: 200, headers: { 'Content-Type': 'application/json; charset=utf-8' } });
      return Response.redirect(__heavy() + u.pathname + u.search, 302);
    }
    // تيك توك وسناب: tikwm يرفض عناوين Cloudflare المشتركة، وصفحة سناب ثقيلة على حد المعالج (10ms)
    // فنمرّر الطلب لـ Render (رد JSON صغير أو تحويل 302)، والروابط اللي فيه تبقى على هالـ Worker
    if (u.searchParams.get('ttput') === '1' && request.method === 'POST') return __ttPut(request, u);
    if (u.pathname.startsWith('/v/')) { try { const rv = await __vTag(u, ctx); if (rv) return rv; } catch (e) {} }
    const tu = u.searchParams.get('url') || '';
    // إيقاظ Render مبكرًا: أول طلب من الاختصار (قائمة/معلومات) يصحّيه وأنت تختار، عشان الـ ZIP والدمج ما ينتظرون دقيقة
    if (__heavy() && (u.searchParams.get('menu') === '1' || u.searchParams.get('info') === '1' || u.searchParams.get('igfetch') === '1')) ctx.waitUntil(fetch(__heavy() + '/api/media?ping=1').catch(() => {}));
    if (u.pathname === '/api/media' && __heavy() && /^https?:\/\/([^/]+\.)?(snapchat\.com)(\/|$)/i.test(tu)) {
      const h = new Headers(request.headers); h.set('x-orig-host', u.host);
      const r = await fetch(__heavy() + u.pathname + u.search, { method: request.method, headers: h, body: (request.method === 'GET' || request.method === 'HEAD') ? undefined : request.body, redirect: 'manual' });
      return new Response(r.body, { status: r.status, headers: r.headers });
    }
    return runNode(__media, request, ctx);
  }
};
export default __worker;
