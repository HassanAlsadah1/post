// يشتغل وقت البناء على Vercel: ينزّل الخطوط مرة وحدة داخل المشروع
// عشان السيرفر ما يحمّلها من النت مع كل تشغيل. لو فشل ما يوقف البناء.
const fs = require('fs');
const path = require('path');

const FONTS = {
  'Plex-Regular.ttf': [
    'https://cdn.jsdelivr.net/gh/google/fonts@main/ofl/ibmplexsansarabic/IBMPlexSansArabic-Regular.ttf',
    'https://raw.githubusercontent.com/google/fonts/main/ofl/ibmplexsansarabic/IBMPlexSansArabic-Regular.ttf'
  ],
  'Plex-Bold.ttf': [
    'https://cdn.jsdelivr.net/gh/google/fonts@main/ofl/ibmplexsansarabic/IBMPlexSansArabic-Bold.ttf',
    'https://raw.githubusercontent.com/google/fonts/main/ofl/ibmplexsansarabic/IBMPlexSansArabic-Bold.ttf'
  ],
  'Twemoji.ttf': [
    'https://github.com/mozilla/twemoji-colr/releases/download/v0.7.0/Twemoji.Mozilla.ttf',
    'https://cdn.jsdelivr.net/gh/mozilla/twemoji-colr@master/Twemoji.Mozilla.ttf'
  ],
  'NotoColorEmoji.ttf': [
    'https://raw.githubusercontent.com/googlefonts/noto-emoji/main/fonts/NotoColorEmoji.ttf',
    'https://github.com/googlefonts/noto-emoji/raw/main/fonts/NotoColorEmoji.ttf',
    'https://cdn.jsdelivr.net/gh/googlefonts/noto-emoji@main/fonts/NotoColorEmoji.ttf'
  ]
};

(async () => {
  const dir = path.join(__dirname, '..', 'fonts');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, '.keep'), '');
  for (const [file, urls] of Object.entries(FONTS)) {
    let done = false;
    for (const u of urls) {
      try {
        const r = await fetch(u, { redirect: 'follow' });
        if (!r.ok) { console.log(`✗ ${file}: HTTP ${r.status} ${u}`); continue; }
        const buf = Buffer.from(await r.arrayBuffer());
        if (buf.length < 10000) { console.log(`✗ ${file}: too small ${u}`); continue; }
        fs.writeFileSync(path.join(dir, file), buf);
        console.log(`✓ ${file} ${Math.round(buf.length / 1024)}KB`);
        done = true; break;
      } catch (e) { console.log(`✗ ${file}: ${e.message} ${u}`); }
    }
    if (!done) console.log(`! ${file} ما نزل، السيرفر بيحمّله وقت التشغيل`);
  }
})().catch(e => console.log('fonts skipped:', e.message));
