// Writes the three entry pages (a/, b/, auto/), which differ only in direction, title and icon.
import { writeFileSync } from 'node:fs'
const out = (path, text) => writeFileSync(new URL('../' + path, import.meta.url), text)
const PAGES = { a: 'לעבודה', b: 'הביתה', auto: 'הרכבת שלי' }
for (const [dir, title] of Object.entries(PAGES)) {
  out(`${dir}/manifest.webmanifest`, JSON.stringify({
    id: `train-${dir}`, name: title, short_name: title, lang: 'he', dir: 'rtl', start_url: './', scope: './',
    display: 'standalone', background_color: '#1557d6', theme_color: '#1557d6',
    icons: [192, 512].map(s => ({ src: `../icons/${dir}-${s}.png`, sizes: `${s}x${s}`, type: 'image/png', purpose: 'any maskable' })),
  }, null, 2) + '\n')
  out(`${dir}/index.html`, `<!doctype html>
<html lang="he" dir="rtl" data-mode="${dir}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<title>${title}</title>
<meta name="apple-mobile-web-app-capable" content="yes">
<meta name="mobile-web-app-capable" content="yes">
<meta name="apple-mobile-web-app-title" content="${title}">
<meta name="theme-color" content="#f3f5f9" media="(prefers-color-scheme:light)">
<meta name="theme-color" content="#0b0f17" media="(prefers-color-scheme:dark)">
<link rel="apple-touch-icon" href="../icons/${dir}-192.png">
<link rel="icon" href="../icons/${dir}-192.png">
<link rel="stylesheet" href="../style.css">
<link rel="modulepreload" href="../lib.js">
<script>
// iOS must save the current URL (it carries the stations), and a manifest's start_url would replace it.
if (!('standalone' in navigator)) document.head.insertAdjacentHTML('beforeend', '<link rel="manifest" href="manifest.webmanifest">')
</script>
</head>
<body>
<div class="bar">
  <button id="flip"><span id="route"></span><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M7 20V4M3 8l4-4 4 4M17 4v16M13 16l4 4 4-4"/></svg></button>
  <button id="gear" aria-label="הגדרות">⚙︎</button>
</div>
<main id="hero" class="hero" hidden></main>
<ul id="list" hidden></ul>
<p id="note" role="status"></p>
<footer><span id="source"></span><a href="https://www.rail.co.il/" target="_blank" rel="noopener">רציפים וביטולים באתר הרכבת ↗</a></footer>
<dialog id="settings"><form id="form">
  <h1>התחנות שלי</h1>
  <label>בית<select id="home" required></select></label>
  <label>עבודה<select id="work" required></select></label>
  <label class="check"><input type="checkbox" id="direct">רק רכבות ישירות</label>
  <label class="check"><input type="checkbox" id="near">בחירת כיוון גם לפי המיקום שלי</label>
  <button class="save">שמירה</button>
  <div id="links" class="links" hidden>לקיצור במסך הבית: פותחים קישור, ואז „הוספה למסך הבית”.<br>
    <a data-dir="a">לעבודה</a><a data-dir="b">הביתה</a><a data-dir="auto">אוטומטי</a></div>
</form></dialog>
<script type="module" src="../app.js"></script>
</body>
</html>
`)
}
out('index.html', `<!doctype html><meta charset="utf-8"><title>הרכבת שלי</title><script>location.replace('auto/' + location.search)</script>\n`)
