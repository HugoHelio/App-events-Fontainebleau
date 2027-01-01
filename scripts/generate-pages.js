#!/usr/bin/env node
/**
 * Static, indexable pages built from data.json (item 68, §3.X).
 *
 * The site itself is one page that loads data.json with JavaScript: a crawler sees almost none
 * of the events. This script writes plain HTML that needs no script at all:
 *   /evenements/<slug>-<hash>/   one page per event, with schema.org Event markup
 *   /que-faire/<commune>/        "Que faire à … ?", one page per commune
 *   /que-faire/                  the index of communes
 *   /ce-week-end/                the coming weekend, rebuilt every day
 *   /aujourdhui/                 today (and tomorrow, for the hours before the morning run)
 *   /sorties/<theme>/            seasonal pages (marchés de Noël, brame du cerf…), never removed
 *   /nos-sources/                how the agenda is collected and checked (item 79)
 *   /balades/                    the project lead's walking, cycling and driving guides (item 104 bis),
 *                                content in scripts/balades.js, PDFs and images in public/balades/
 *   /foret/                      the forest animals mini-game for children (item 107), content in
 *                                scripts/foret.js
 *   /sitemap.xml                 every URL above, plus the home page and its English variant
 *
 * Rules that are not obvious from the code:
 *   - It NEVER writes data.json. The pipeline is the only writer; it stores `pageUrl` using
 *     pagePath() below, so the two can never disagree.
 *   - The URL ends with a token of the event id, which is stable for the life of a record (the id
 *     is kept even when an override changes the title). If the readable part changes, the old
 *     folder becomes a redirect to the new one instead of a 404.
 *   - Pages of events that are over, or gone from data.json, are deleted. 404.html (hand-written)
 *     catches a visitor who arrives from an old search result. Except (item 106, 19/11) an event
 *     folded into another one that is still live: its page redirects there (absorbedBy()).
 *   - schema.org Event markup is only emitted when the event link was verified: a rich result
 *     with a wrong date is worse than no rich result.
 *   - Output is deterministic and a file is only rewritten when its content changes, so a run
 *     with nothing new produces no commit.
 *
 * Zero dependencies. Usage: node scripts/generate-pages.js   (SITE_DIR=… to change the root)
 */

const fs = require('fs');
const path = require('path');
const { loadPlaces, placesOpen } = require('./affiliates');
const { GUIDES, PAY, SUGGESTED, OSM } = require('./balades');
const { ANIMALS, RULES, CARNET } = require('./foret');
const { DAYS, DECOR: AVENT_DECOR, LAYOUT: AVENT_LAYOUT } = require('./avent');
// Fontainebleau Live Collection (item 116e): /jeu/, a test build until the launch (noindex, out of the sitemap).
const { JEU_DIR, jeuPage, jeuManifest, jeuVersion } = require('./live-collection-page');

const SITE_URL = 'https://fontainebleaulive.fr';
const ROOT = process.env.SITE_DIR || path.join(__dirname, '..');
const EVENTS_DIR = 'evenements';
const CITIES_DIR = 'que-faire';
const OG_IMAGE = `${SITE_URL}/og-image.png`;
const ICON = '/public/assets/img/brand/Icon-FL-pwa-vS.png';
// Our accounts (20/11): plain links with inline icons, so no Meta script, button or image is
// ever loaded. Counted as social/facebook, social/instagram (data-track).
const FACEBOOK_URL = 'https://www.facebook.com/fontainebleaulive';
const INSTAGRAM_URL = 'https://www.instagram.com/fontainebleaulive/';
const FACEBOOK_SVG = '<svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><path fill="currentColor" d="M24 12a12 12 0 1 0-13.9 11.9v-8.4H7.1V12h3V9.4c0-3 1.8-4.7 4.5-4.7 1.3 0 2.7.2 2.7.2v2.9h-1.5c-1.5 0-2 .9-2 1.9V12h3.4l-.5 3.5h-2.9v8.4A12 12 0 0 0 24 12z"/></svg>';
const INSTAGRAM_SVG = '<svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><rect x="2.5" y="2.5" width="19" height="19" rx="5.5" fill="none" stroke="currentColor" stroke-width="2"/><circle cx="12" cy="12" r="4.3" fill="none" stroke="currentColor" stroke-width="2"/><circle cx="17.6" cy="6.4" r="1.3" fill="currentColor"/></svg>';
const SOCIAL_LINKS = `<span class="social"><a href="${FACEBOOK_URL}" target="_blank" rel="noopener" data-track="social" data-id="facebook">${FACEBOOK_SVG}Facebook</a><a href="${INSTAGRAM_URL}" target="_blank" rel="noopener" data-track="social" data-id="instagram">${INSTAGRAM_SVG}Instagram</a></span>`;

// ───────────────────────────── Helpers ─────────────────────────────

function slugify(s, max = 60) {
  return String(s || '')
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .toLowerCase().replace(/œ/g, 'oe').replace(/æ/g, 'ae').replace(/&/g, ' et ')
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '')
    .slice(0, max).replace(/-+$/, '');
}

/**
 * The id as a URL token — the only part of the address that never changes. EVT_<hash> gives
 * the hash; the v1 records still in data.json (ACT_014…) keep their id for life too, and give
 * "act014". No hyphen inside, so the token is always the last segment of the folder name.
 */
function idToken(e) {
  const id = String(e && e.id || '');
  let m = /^EVT_([0-9a-f]{10})$/.exec(id);
  if (m) return m[1];
  m = /^([A-Z]{3})_([0-9A-Za-z]{1,20})$/.exec(id);
  return m ? (m[1] + m[2]).toLowerCase() : null;
}

const tokenOfDir = (dir) => (/(?:^|-)([a-z0-9]+)$/.exec(dir) || [])[1] || null;

/** Site-relative URL of an event page, or null when the record has no usable id. */
function pagePath(e) {
  const token = idToken(e);
  if (!token || !e.title || !e.city) return null;
  const title = slugify(e.title);
  const city = slugify(e.city, 30);
  // "Marché de Noël d'Avon" does not need "-avon" twice.
  const words = (city && !`-${title}-`.includes(`-${city}-`)) ? [title, city].filter(Boolean).join('-') : title;
  return `/${EVENTS_DIR}/${words ? `${words}-` : ''}${token}/`;
}

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// JSON inside <script>: `<` escaped so a title containing "</script>" cannot close the block.
const jsonLd = (obj) => JSON.stringify(obj).replace(/</g, '\\u003c');

function safeUrl(u) {
  try {
    const url = new URL(String(u || ''));
    return (url.protocol === 'http:' || url.protocol === 'https:') ? url.href : null;
  } catch { return null; }
}

function truncate(s, n) {
  const t = String(s || '').replace(/\s+/g, ' ').trim();
  return t.length <= n ? t : t.slice(0, n - 1).replace(/\s+\S*$/, '') + '…';
}

const isIsoDate = (s) => /^\d{4}-\d{2}-\d{2}$/.test(String(s || ''));

function parisToday(now = new Date()) {
  return now.toLocaleDateString('en-CA', { timeZone: 'Europe/Paris' });
}

function frDate(iso) {
  const [y, m, d] = String(iso).split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d)).toLocaleDateString('fr-FR', {
    weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC',
  });
}

const dateLabel = (e) => (!e.endDate || e.endDate === e.startDate)
  ? `Le ${frDate(e.startDate)}`
  : `Du ${frDate(e.startDate)} au ${frDate(e.endDate)}`;

// Same wording as formatAge() in index.html, without the emoji.
function ageLabel(e) {
  const min = Number(e.ageMin ?? 0);
  const max = Number(e.ageMax ?? 99);
  const hasMin = Number.isFinite(min) && min > 0;
  const hasMax = Number.isFinite(max) && max < 99;
  const ans = (n) => `${n} ${n === 1 ? 'an' : 'ans'}`;
  if (!hasMin && !hasMax) return 'Tout public';
  if (hasMin && !hasMax) return `Dès ${ans(min)}`;
  if (!hasMin && hasMax) return `Jusqu’à ${ans(max)}`;
  if (min === max) return ans(min);
  return `${min}–${max} ans`;
}

/**
 * schema.org Offer, only when the price text is unambiguous. "Gratuit pour les adhérents" or
 * "10 € (plein), 8 € (réduit), gratuit -12 ans" would become a false price in a search result;
 * the page still shows the full text.
 *
 * 29/12 (Search Console, "Events" report): a range gives its lowest price, as Google asks
 * ("De 20 € à 50 €", "À partir de 39 €"). `availability` only when we know it: sold out, or free
 * with no booking. A paid or booked outing never claims seats we have not checked; `validFrom`
 * (opening of sales) is not in any of our sources, so it stays out, and so does `performer`.
 */
function offers(e, url) {
  const p = String(e.price || '').trim().replace(/\s*\.$/, '');
  if (/^complet$/i.test(p)) return { '@type': 'Offer', availability: 'https://schema.org/SoldOut', url };
  const free = /^(?:gratuit|entr[ée]e libre|acc[èe]s libre|gratuit \/ entr[ée]e libre)([. ]+sur (?:r[ée]servation|inscription))?$/i.exec(p);
  if (free) {
    return { '@type': 'Offer', price: 0, priceCurrency: 'EUR', availability: free[1] ? undefined : 'https://schema.org/InStock', url };
  }
  const m = /^(?:[àa] partir de |de (?=.* à ))?(\d+(?:[.,]\d{1,2})?)\s*€(?: à \d+(?:[.,]\d{1,2})?\s*€)?$/i.exec(p);
  return m ? { '@type': 'Offer', price: Number(m[1].replace(',', '.')), priceCurrency: 'EUR', url } : undefined;
}

// ───────────────────────────── Templates ─────────────────────────────

const STYLE = `
:root{--ink:#1d3b29;--text:#2b322d;--muted:#4a544e;--line:#e6e2da;--bg:#f4f3ef;--paper:#fff;--accent-ink:#8f6a25;--accent:#afe14f}
*{box-sizing:border-box}
body{margin:0;font:17px/1.6 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Helvetica,Arial,sans-serif;color:var(--text);background:var(--bg)}
header{background:linear-gradient(155deg,#2d543c 0%,var(--ink) 55%,#142a1d 100%);padding:12px 16px}
header a{display:inline-flex;align-items:center;gap:10px;color:#fff;text-decoration:none;font-weight:700}
header img{border-radius:8px}
main{max-width:720px;margin:0 auto;padding:24px 16px 48px}
nav.crumbs{font-size:14px;color:var(--muted);margin-bottom:12px}
nav.crumbs a{color:var(--muted)}
h1{font-size:1.8rem;line-height:1.2;margin:0 0 8px;color:var(--ink);overflow-wrap:anywhere}
h2{font-size:1.2rem;margin:32px 0 8px;color:var(--ink)}
.when{font-size:1.1rem;font-weight:600;margin:0 0 20px}
.sheet{background:var(--paper);border:1px solid var(--line);border-radius:10px;padding:16px}
dl{display:grid;grid-template-columns:max-content 1fr;gap:6px 16px;margin:0}
dt{color:var(--muted)}dd{margin:0;overflow-wrap:anywhere}
.note{font-size:14px;color:var(--muted)}
.note a{color:var(--ink)}
.actions{display:flex;flex-wrap:wrap;gap:10px;margin:24px 0}
.btn{display:inline-block;padding:10px 16px;border-radius:999px;background:var(--ink);color:#fff;text-decoration:none;font-weight:600}
.btn.alt{background:transparent;color:var(--ink);border:1.5px solid var(--ink)}
a:focus-visible,.btn:focus-visible{outline:3px solid var(--accent-ink);outline-offset:2px}
ul.list{list-style:none;padding:0;margin:0}
ul.list li{padding:12px 0;border-bottom:1px solid var(--line)}
ul.list a{color:var(--ink);font-weight:600}
ul.list a.btn{color:#fff}ul.list a.btn.alt{color:var(--ink)}
ul.list small{display:block;color:var(--muted)}
footer{max-width:720px;margin:0 auto;padding:0 16px 32px;font-size:14px;color:var(--muted)}
.aff-note{display:block;margin-top:8px;font-size:12px}
footer a{color:var(--muted)}
.social{display:flex;gap:16px;margin-top:10px}.social a{display:inline-flex;align-items:center;gap:6px;font-weight:600;text-decoration:none}.social a:hover{text-decoration:underline}.social svg{flex:none}
@media (max-width:480px){dl{grid-template-columns:1fr}dt{margin-top:6px}}
`.trim();

// ─── English (04/10) ───
// The weekend, theme and holiday pages carry their English in data-en attributes: our own
// strings only (headings, filters, buttons, footer), never the event list. French is what the
// page serves and what search engines index; LANG_SCRIPT applies the English when the visitor
// chose it (the home page saves the choice, the FR/EN switch here too) or the address says
// ?lang=en. The browser's language is NOT used, here as on the home page since 28/10 (item 96):
// Googlebot renders in English and would index these French pages in English. A data-en value is HTML built from our
// strings, with any data in it escaped; and data-en elements are never nested (the swap
// replaces innerHTML).
const en = (html) => ` data-en="${esc(html)}"`;
const enDate = (iso, opts) => new Date(`${iso}T12:00:00Z`).toLocaleDateString('en-GB', { timeZone: 'UTC', ...opts });
const enDay = (iso) => enDate(iso, { weekday: 'long', day: 'numeric', month: 'long' });   // "Saturday 10 October"
const enDM = (iso) => enDate(iso, { day: 'numeric', month: 'long' });                     // "10 October"
const enDMY = (iso) => enDate(iso, { day: 'numeric', month: 'long', year: 'numeric' });   // "10 October 2026"
const enPl = (k, word) => `${k} ${word}${k > 1 ? 's' : ''}`;

// Seasonal decoration (19/11), as on the home page: data-season on <html> from the visitor's date,
// a red bauble after the name, nothing else (Christmas, 15 November to 6 January since 20/11; 19/11: snow
// dots made a visible pattern, holly was green on green). Another season = one more range in SEASON_HEAD and one more .deco-<season> element.
const SEASON_HEAD = "<script>(function(){var d=new Date(),p=/[?&]apercu=([0-9]{4})-([0-9]{2})-([0-9]{2})/.exec(location.search),m=p?+p[2]:d.getMonth()+1,j=p?+p[3]:d.getDate();if((m===11&&j>=15)||m===12||(m===1&&j<=6))document.documentElement.setAttribute('data-season','noel')})()</script>";
const SEASON_DECO = '<span class="deco deco-noel" aria-hidden="true"><svg viewBox="0 0 40 40" width="40" height="40"><path d="M20 1v5" stroke="#e9b949" stroke-width="1.5"/><rect x="16.5" y="5" width="7" height="5" rx="1" fill="#e9b949"/><circle cx="20" cy="23" r="13" fill="#d42a38"/><path d="M8 21c8 3 16 3 24 0" stroke="#e9b949" stroke-width="2.5" fill="none"/><circle cx="15" cy="17" r="3" fill="#fff" opacity=".4"/></svg></span>';
const SEASON_STYLE = '.deco{display:none}[data-season="noel"] .deco-noel{display:inline-block;width:20px;height:20px;margin-left:2px}[data-season="noel"] .deco-noel svg{display:block;width:100%;height:100%}';

const LANG_HEAD = '<script>try{if((new URLSearchParams(location.search).get(\'lang\')||localStorage.getItem(\'lang\'))===\'en\')document.documentElement.className=\'en\'}catch(e){}</script>';
const LANG_SWITCH = '<span class="lang" role="group" aria-label="Langue / Language"><button type="button" class="lang-btn" data-lang="fr" aria-pressed="true">FR</button><button type="button" class="lang-btn" data-lang="en" aria-pressed="false">EN</button></span>';
const LANG_STYLE = 'header{display:flex;align-items:center;justify-content:space-between;gap:12px}.lang{display:inline-flex;border:1px solid rgba(255,255,255,.5);border-radius:999px;overflow:hidden}.lang-btn{font:inherit;font-size:13px;font-weight:700;padding:3px 10px;border:0;background:transparent;color:#fff;cursor:pointer}.lang-btn[aria-pressed="true"]{background:#fff;color:var(--ink)}';
const LANG_SCRIPT = `(function () {
  // Swaps our own strings between French and English (see "English" in generate-pages.js).
  var root = document.documentElement;
  var titles = { fr: document.title, en: root.getAttribute('data-title-en') || document.title };
  var each = function (sel, fn) { Array.prototype.forEach.call(document.querySelectorAll(sel), fn); };
  function apply(l) {
    each('[data-en]', function (el) {
      if (el.getAttribute('data-fr') === null) el.setAttribute('data-fr', el.innerHTML);
      el.innerHTML = el.getAttribute(l === 'en' ? 'data-en' : 'data-fr');
    });
    root.lang = l;
    root.className = l === 'en' ? 'en' : '';
    document.title = titles[l];
    each('.lang-btn', function (b) { b.setAttribute('aria-pressed', String(b.getAttribute('data-lang') === l)); });
  }
  each('.lang-btn', function (b) {
    b.addEventListener('click', function () {
      var l = b.getAttribute('data-lang');
      try { localStorage.setItem('lang', l); } catch (e) { /* not fatal */ }
      apply(l);
    });
  });
  if (root.className === 'en') apply('en');
})();`;

// ─── Back to top (05/10) ───
// On the long pages (weekend, today, themes, holidays: `toTop`, on by default with titleEn), a fixed button at
// the bottom right. A plain link to #top, so it works without JavaScript; the script only hides
// it while the page is still at the top, where it would have nothing to do.
const TOP_STYLE = '.to-top{position:fixed;right:16px;bottom:16px;z-index:50;display:flex;align-items:center;justify-content:center;width:46px;height:46px;border-radius:50%;background:var(--ink);color:#fff;font-size:1.3rem;font-weight:700;text-decoration:none;box-shadow:0 2px 8px rgba(0,0,0,.3)}.to-top.is-hidden{display:none}.to-top:focus-visible{outline:3px solid var(--accent-ink);outline-offset:2px}.sr-only{position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap}@media (prefers-reduced-motion:no-preference){html{scroll-behavior:smooth}}';
const TOP_LINK = `<a href="#top" class="to-top"><span aria-hidden="true">↑</span><span class="sr-only"${en('Back to top')}>Haut de page</span></a>`;
const TOP_SCRIPT = `(function () {
  var b = document.querySelector('.to-top');
  if (!b) return;
  var f = function () { b.classList.toggle('is-hidden', window.scrollY < 400); };
  window.addEventListener('scroll', f, { passive: true });
  f();
})();`;

// ─── Analytics (item 84a, 07/10) ───
// The same GoatCounter site as the home page, read from index.html's ANALYTICS.code so there is
// a single switch: empty there = nothing here, not even the script. Page views count by path;
// a click on a link carrying data-track counts as an event with the same names as the home page
// (event-click, booking-click with the event id; visit-click with the place id). Never on a
// noindex page (redirects, /publier/), and never in the widget, which runs on other people's sites.
function analyticsCode() {
  try {
    const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
    const m = /const ANALYTICS = \{\s*code: '([a-z0-9-]*)'/.exec(html);
    return m ? m[1] : '';
  } catch (e) {
    return '';
  }
}
const ANALYTICS_CODE = analyticsCode();
const TRACK_SCRIPT = `(function () {
  document.addEventListener('click', function (ev) {
    var a = ev.target && ev.target.closest ? ev.target.closest('a[data-track]') : null;
    if (!a) return;
    try {
      var name = a.getAttribute('data-track');
      var id = (a.getAttribute('data-id') || '').slice(0, 80);
      if (window.goatcounter && typeof window.goatcounter.count === 'function') {
        window.goatcounter.count({ path: id ? name + '/' + id : name, title: name, event: true });
      }
    } catch (e) { /* measurement is never worth an error */ }
  });
})();`;
const analyticsTags = () => (ANALYTICS_CODE
  ? `<script data-goatcounter="https://${ANALYTICS_CODE}.goatcounter.com/count" async src="https://gc.zgo.at/count.js"></script>\n<script>\n${TRACK_SCRIPT}\n</script>\n`
  : '');

// Safety notice on the pages that send people outdoors, and by hand in index.html (#siteAlert, same
// text). Gone by itself after `until`, at the next nightly rebuild. null = none.
const ALERT = {
  until: '2027-01-04',
  fr: 'Tempête Éric : accès interdit à toutes les forêts de Seine-et-Marne jusqu’au lundi 4 janvier, de jour comme de nuit (risque de chute d’arbres).',
  en: 'Storm Éric: all forests in Seine-et-Marne are closed to the public until Monday 4 January, day and night (risk of falling trees).',
  url: 'https://www.seine-et-marne.gouv.fr/actualites/alerte-meteo/tempete-eric-vigilance-orange-et-interdiction-dacces-aux-massifs-forestiers',
};
const ALERT_PAGES = /^https?:\/\/[^/]+\/(ce-week-end|aujourdhui|balades|foret)\//;
function alertHtml(canonical) {
  if (!ALERT || parisToday() > ALERT.until || !ALERT_PAGES.test(canonical || '')) return '';
  return `<p role="note" style="margin:0 0 20px;padding:12px 16px;border-left:6px solid #c0392b;border-radius:12px;background:#fbe9e5;color:#5c1a10;font-weight:600">⚠️ <span${en(ALERT.en)}>${esc(ALERT.fr)}</span> <a href="${ALERT.url}" target="_blank" rel="noopener noreferrer" style="color:#5c1a10"${en('Official notice (in French)')}>Annonce de la préfecture</a></p>\n`;
}

function layout({ title, description, canonical, body, ld, noindex, refresh, head = '', titleEn, toTop = Boolean(titleEn), count = !noindex }) {
  return `<!doctype html>
<html lang="fr"${titleEn ? ` data-title-en="${esc(titleEn)}"` : ''}>
<head>
${SEASON_HEAD}
${titleEn ? `${LANG_HEAD}\n` : ''}
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)}</title>
<meta name="description" content="${esc(description)}">
<link rel="canonical" href="${esc(canonical)}">
${head ? `${head}
` : ''}${noindex ? '<meta name="robots" content="noindex">\n' : ''}${refresh ? `<meta http-equiv="refresh" content="0; url=${esc(refresh)}">\n` : ''}<link rel="icon" href="/favicon.ico" sizes="16x16 32x32 48x48">
<link rel="icon" type="image/png" sizes="192x192" href="${ICON}">
<meta name="theme-color" content="#1d3b29">
<meta property="og:type" content="website">
<meta property="og:site_name" content="Fontainebleau Live">
<meta property="og:locale" content="fr_FR">
<meta property="og:title" content="${esc(title)}">
<meta property="og:description" content="${esc(description)}">
<meta property="og:url" content="${esc(canonical)}">
<meta property="og:image" content="${OG_IMAGE}">
<meta property="og:image:width" content="1200">
<meta property="og:image:height" content="630">
<meta name="twitter:card" content="summary_large_image">
${ld ? `<script type="application/ld+json">${jsonLd(ld)}</script>\n` : ''}<style>${STYLE}
${SEASON_STYLE}${titleEn ? `\n${LANG_STYLE}` : ''}${toTop ? `\n${TOP_STYLE}` : ''}</style>
</head>
<body>
<header${toTop ? ' id="top"' : ''}><a href="/"><img src="${ICON}" alt="" width="32" height="32">Fontainebleau Live${SEASON_DECO}</a>${titleEn ? LANG_SWITCH : ''}</header>
<main>
${alertHtml(canonical)}${body}
</main>
<footer><span${en('Agenda collected automatically. Check the details with the organiser before you go.')}>Agenda collecté automatiquement. Vérifiez les informations auprès de l’organisateur avant de vous déplacer.</span> · <a href="/${CITIES_DIR}/"${en('All towns (in French)')}>Toutes les communes</a> · <a href="/${SOURCES_DIR}/"${en('Our sources (in French)')}>Nos sources</a> · <a href="/${PRO_DIR}/"${en('For businesses (in French)')}>Professionnels</a> · <a href="https://helioso.com" rel="noopener"${en('A Helioso project')}>Un projet Helioso</a> · © 2026 Fontainebleau Live · <a href="/mentions-legales/"${en('Legal notice and privacy (in French)')}>Mentions légales</a>
${SOCIAL_LINKS}
<small class="aff-note"${en('Some links are partner links: we may earn a commission, at no extra cost to you.')}>Certains liens sont des liens partenaires : nous pouvons percevoir une commission, sans surcoût pour vous.</small></footer>
${toTop ? `${TOP_LINK}\n` : ''}${titleEn || toTop ? `<script>\n${titleEn ? `${LANG_SCRIPT}\n` : ''}${toTop ? `${TOP_SCRIPT}\n` : ''}</script>\n` : ''}${count ? analyticsTags() : ''}</body>
</html>
`;
}

const eventItem = (e) =>
  `<li><a href="${esc(e.pagePath)}">${esc(e.title)}</a><small>${esc(dateLabel(e))} · ${esc(e.locationName || e.city)}</small></li>`;

// The organisers' own websites, by name as our sources write it. Hand-written: an event's link often
// goes to the tourist office or a ticket shop, which is not the organiser's site. Unknown: no url.
const ORGANIZER_SITES = [
  [/^ch[âa]teau de fontainebleau$/i, 'https://www.chateaudefontainebleau.fr/'],
  [/^ch[âa]teau de vaux-le-vicomte$/i, 'https://vaux-le-vicomte.com/'],
  [/^ch[âa]teau de blandy/i, 'https://www.chateau-blandy.fr/'],
  [/^mus[ée]e de pr[ée]histoire d.[îi]le-de-france$/i, 'https://www.musee-prehistoire-idf.fr/'],
  [/^mus[ée]e d[ée]partemental des peintres de barbizon$/i, 'https://www.musee-peintres-barbizon.fr/'],
  [/^(ville de fontainebleau|th[ée][âa]tre municipal de fontainebleau|m[ée]diath[èe]que de la charit[ée] royale)$/i, 'https://www.fontainebleau.fr/'],
  [/^fontainebleau tourisme$/i, 'https://www.fontainebleau-tourisme.com/'],
  [/^(ccmsl|communaut[ée] de communes moret seine & loing)$/i, 'https://www.ccmsl.fr/'],
  [/^(mairie de|ville de)? ?barbizon$/i, 'https://www.barbizon.fr/'],
  [/^(mairie de|ville de)? ?bourron-marlotte$/i, 'https://bourronmarlotte.fr/'],
  [/^(mairie de|ville de)? ?samois-sur-seine$/i, 'https://samois-sur-seine.fr/'],
  [/^(ville|mairie) d.h[ée]ricy$/i, 'https://www.hericy.fr/'],
  [/^(le ch[âa]telet-en-brie|ccas de la ville)$/i, 'https://www.chatelet-en-brie.fr/', /chatelet-en-brie\.fr/],
  [/^m[ée]diath[èe]que de milly-la-for[êe]t$/i, 'https://www.milly-la-foret.fr/'],
  [/^maison des artisans d.art$/i, 'https://maisonartisansdartfontainebleau.com/'],
  [/^p[ôo]le missionnaire (catholique )?de fontainebleau$/i, 'https://polefontainebleau.fr/'],
  [/^(flc fontainebleau|maison des associations flc)$/i, 'https://www.flc-fontainebleau.fr/'],
  [/^les amis de la for[êe]t de fontainebleau$/i, 'https://www.aaff.fr/'],
  [/^grand parquet endurance$/i, 'https://grandparquetendurance.com/'],
  [/^avon athl[ée]tisme club$/i, 'https://www.avonathletismeclub.fr/'],
  [/^thalie th[ée][âa]tre$/i, 'https://www.thalietheatre.com/'],
  [/^econature$/i, 'https://www.eco-nature.org/'],
  [/^insead$/i, 'https://www.insead.edu/'],
];
function organizerSite(e) {
  const name = String(e.organizer || '').trim();
  const hit = ORGANIZER_SITES.find(([re, , link]) => re.test(name) && (!link || link.test(e.url || '')));
  return hit ? hit[1] : undefined;
}

function eventLd(e, canonical) {
  const link = safeUrl(e.url);
  const place = {
    '@type': 'Place',
    name: e.locationName || e.city,
    address: { '@type': 'PostalAddress', addressLocality: e.city, addressCountry: 'FR' },
  };
  // An approximate position (town centre, default point) is not sent as the venue's location.
  if (!e.geoApprox && Number.isFinite(Number(e.lat)) && Number.isFinite(Number(e.lng))) {
    place.geo = { '@type': 'GeoCoordinates', latitude: Number(e.lat), longitude: Number(e.lng) };
  }
  const min = Number.isFinite(Number(e.ageMin)) ? Number(e.ageMin) : 0;
  const max = Number.isFinite(Number(e.ageMax)) && Number(e.ageMax) > 0 ? Number(e.ageMax) : 99;
  return {
    '@context': 'https://schema.org',
    '@type': 'Event',
    name: e.title,
    startDate: e.startDate,
    endDate: e.endDate || e.startDate,
    description: truncate(e.description, 500) || eventDescription(e),
    eventStatus: 'https://schema.org/EventScheduled',
    eventAttendanceMode: 'https://schema.org/OfflineEventAttendanceMode',
    location: place,
    image: [safeUrl(e.image) || OG_IMAGE],
    url: canonical,
    organizer: e.organizer ? { '@type': 'Organization', name: e.organizer, url: organizerSite(e) } : undefined,
    offers: offers(e, link || undefined),
    typicalAgeRange: (min > 0 || max < 99) ? `${min}-${max < 99 ? max : ''}` : undefined,
  };
}

/**
 * The <title> Google shows. Year and date up front (29/09): the searches that click are
 * "brame du cerf fontainebleau 2026", "marché de noël fontainebleau 2026"; "Melun Fête son Brie ·
 * Melun" drew 240 impressions for one click while people typed "fête du brie melun 2026".
 */
// Item 80: past this length Google cuts the title on a phone, so what is added after the date
// must fit or be left out. The date never is.
const TITLE_WORDS_MAX = 70;
const TITLE_BRAND_MAX = 60;

const firstOf = (s) => s.replace(/(^|\D)1 (?=\p{L})/gu, '$11er ');
// "au Châtelet-en-Brie", "aux Écrennes", "à La Chapelle-la-Reine".
const atCity = (city) => String(city).replace(/^(?:Le (?=\S)|Les (?=\S)|)/, (m) => ({ 'Le ': 'au ', 'Les ': 'aux ' }[m] || 'à '));
const titleHasCity = (e) => `-${slugify(e.title)}-`.includes(`-${slugify(e.city, 30)}-`);

/**
 * What the title may promise (item 80): only what the page shows. "Horaires" needs a schedule,
 * "tarif" a price, "accès" a named venue at an exact position (the map otherwise shows the town
 * centre). "Programme" is never promised: no description carries one, and a title that promises
 * an absent programme sends the visitor back to Google.
 */
function titleWords(e) {
  return [
    e.schedule && 'horaires',
    e.price && 'tarif',
    e.locationName && !e.geoApprox && 'accès',
  ].filter(Boolean);
}

function eventTitle(e) {
  const name = /\b20\d{2}\b/.test(e.title) ? e.title : `${e.title} ${e.startDate.slice(0, 4)}`;
  const end = isIsoDate(e.endDate) ? e.endDate : e.startDate;
  const when = end === e.startDate ? shortDate(e.startDate)
    : spanDays(e) > FEED_MAX_DAYS ? `jusqu’au ${shortDate(end).replace(/^\S+ /, '')}`
      : shareWhen(e);
  // "Marché de Noël d'Avon à Avon" says the town twice.
  let title = `${name}${titleHasCity(e) ? '' : ` ${atCity(e.city)}`} (${firstOf(when)})`;
  // As many words as fit, in order: "horaires, tarif" beats nothing.
  const words = titleWords(e);
  while (words.length && title.length + 3 + words.join(', ').length > TITLE_WORDS_MAX) words.pop();
  if (words.length) title += ` : ${words.join(', ')}`;
  const brand = ' | Fontainebleau Live';
  return title.length + brand.length <= TITLE_BRAND_MAX ? title + brand : title;
}

const capitalize = (s) => s.charAt(0).toUpperCase() + s.slice(1);

// "Tous les jours sauf le mardi" inside a sentence; "LUN-VEN" stays as written.
const midSentence = (s) => (/^\p{Lu}\p{Ll}/u.test(s) ? s.charAt(0).toLowerCase() + s.slice(1) : s);

/** "Du 19 septembre au 2 novembre 2026", "Du 13 au 17 octobre 2026": nothing said twice. */
function frSpan(start, end) {
  const strip = (iso) => frDate(iso).replace(/^\S+ /, '');
  const from = start.slice(0, 7) === end.slice(0, 7) ? strip(start).replace(/ \S+ \d{4}$/, '')
    : start.slice(0, 4) === end.slice(0, 4) ? strip(start).replace(/ \d{4}$/, '') : strip(start);
  return firstOf(`Du ${from} au ${strip(end)}`);
}

/**
 * The meta description answers before it describes (item 80): date, hours, place, price, then
 * the text of the event. Every part comes from the record; nothing is promised that is not on
 * the page.
 */
function eventDescription(e) {
  const end = isIsoDate(e.endDate) ? e.endDate : e.startDate;
  const date = end === e.startDate ? firstOf(capitalize(frDate(e.startDate))) : frSpan(e.startDate, end);
  const venue = slugify(e.locationName);
  const place = !venue || venue === slugify(e.city) ? atCity(e.city)
    : `-${venue}-`.includes(`-${slugify(e.city, 30)}-`) ? e.locationName : `${e.locationName} ${atCity(e.city)}`;
  const facts = [date, e.schedule && midSentence(String(e.schedule).trim()), place].filter(Boolean).join(', ');
  const price = String(e.price || '').trim().replace(/[.\s]+$/, '');
  const priceText = price && capitalize(price) + (price.endsWith('…') ? '' : '.');
  return truncate([`${facts}.`, priceText, e.description].filter(Boolean).join(' '), 155);
}

// "Halloween 2026 … ? : toutes les dates" reads badly once a heading is a question.
const allDates = (h1) => (h1.endsWith('?') ? `${h1} Toutes les dates` : `${h1} : toutes les dates`);

// ─── "À faire aussi" (item 82) ───
// Three suggestions under each event page, by a written rule: the best one (1) on the same
// dates within ~10 km, the best one (2) of the same category within 14 days and ~15 km, then
// the rest of (1) and (2), (3) the same town, and long exhibitions only for want of anything
// else. No draw and no `today`: the choice only changes when the data does, since a page is
// written only when it changes (§3.X) and a shuffle would rewrite ~290 pages a day.
const SUGGEST_MAX = 3;
const SUGGEST_NEAR_KM = 10;
const SUGGEST_AREA_KM = 15;
const SUGGEST_DAYS = 14;
const SUGGEST_CAT = {
  'Sport & Outdoor': 'Autre sortie sportive',
  'Nature & Environnement': 'Autre sortie nature',
  'Scène & Spectacles': 'Autre spectacle',
  'Culture & Ateliers': 'Autre sortie culturelle',
};

function distKm(a, b) {
  const [la1, lo1, la2, lo2] = [a.lat, a.lng, b.lat, b.lng].map(Number);
  if (![la1, lo1, la2, lo2].every(Number.isFinite)) return Infinity;
  const r = Math.PI / 180;
  const h = Math.sin((la2 - la1) * r / 2) ** 2 + Math.cos(la1 * r) * Math.cos(la2 * r) * Math.sin((lo2 - lo1) * r / 2) ** 2;
  return 12742 * Math.asin(Math.sqrt(h));
}

function suggestionsFor(e, events) {
  const endOf = (x) => (isIsoDate(x.endDate) ? x.endDate : x.startDate);
  const key = (x) => slugify(x.title, 200);
  const cands = events.filter((o) => o.id !== e.id && key(o) !== key(e))
    .map((o) => ({ o, km: distKm(e, o), short: spanDays(o) <= FEED_MAX_DAYS }));
  const near = (a, b) => a.km - b.km || a.o.startDate.localeCompare(b.o.startDate) || a.o.id.localeCompare(b.o.id);
  const soon = (a, b) => a.o.startDate.localeCompare(b.o.startDate) || near(a, b);
  const overlaps = (o, from, to) => o.startDate <= to && endOf(o) >= from;
  // A town-centre position (geoApprox) is good enough to choose, not to print a distance.
  const away = ({ o, km }) => (e.geoApprox || o.geoApprox || !Number.isFinite(km) ? '' : km < 1 ? 'à moins d’1 km' : `à ${Math.round(km)} km`);
  const oneDay = e.startDate === endOf(e);

  const sameDates = cands.filter((c) => c.short && c.km <= SUGGEST_NEAR_KM && overlaps(c.o, e.startDate, endOf(e))).sort(near)
    .map((c) => ({ ...c, why: [oneDay ? 'Le même jour' : 'Aux mêmes dates', away(c)] }));
  const sameCat = cands.filter((c) => c.short && e.category && c.o.category === e.category && c.km <= SUGGEST_AREA_KM
    && overlaps(c.o, e.startDate, addDays(e.startDate, SUGGEST_DAYS))).sort(near)
    .map((c) => ({ ...c, why: [SUGGEST_CAT[e.category] || 'Dans le même genre', away(c)] }));
  const sameCity = cands.filter((c) => c.short && c.o.citySlug === e.citySlug).sort(soon).map((c) => ({ ...c, why: [] }));
  const long = cands.filter((c) => !c.short).sort(near).map((c) => ({ ...c, why: ['Exposition ou visite', away(c)] }));

  // One of each kind first, so three suggestions are not three of the same; never the same title twice.
  const picked = [];
  const take = (c) => {
    if (c && picked.length < SUGGEST_MAX && !picked.some((x) => key(x.o) === key(c.o))) picked.push(c);
  };
  take(sameDates[0]);
  take(sameCat[0]);
  for (const c of [...sameDates, ...sameCat, ...sameCity, ...long]) take(c);
  return picked.map(({ o, why }) => ({ o, why: why.filter(Boolean).join(', ') }));
}

const suggestionItem = ({ o, why }) =>
  `<li><a href="${esc(o.pagePath)}">${esc(o.title)}</a><small>${why ? `<b>${esc(why)}</b> · ` : ''}${esc(dateLabel(o))} · ${esc(place(o))}</small></li>`;

// ─── Provenance (item 79) ───
// Show what the pipeline checks instead of a blanket "vérifiez". The rule: "Confirmé" only when
// a legitimate source carries the record, never on Gemini alone; and when Gemini alone carries
// it with nothing more than a home page for a link (79b), the dates themselves are flagged, at
// the top, next to them. Same rule as datesAtRisk() in fetch-events.js, which reports them.
const SOURCE_LABEL = {
  site: 'le site d’un organisateur, de l’office de tourisme ou d’une mairie',
  datatourisme: 'DATAtourisme, la base des offices de tourisme',
  openagenda: 'OpenAgenda, l’agenda des organisateurs',
  francebillet: 'Fnac Spectacles, la billetterie qui vend la date',
};
const isHomeUrl = (u) => { try { return ['', '/'].includes(new URL(u).pathname.replace(/\/(fr|en)\/?$/, '/')); } catch { return false; } };
const datesUnconfirmed = (e) => !SOURCE_LABEL[e.source] && (!e.url || isHomeUrl(e.url));
const dayMonthYear = (iso) => first(frDate(iso).replace(/^\S+ /, ''));

function provenanceHtml(e, link) {
  const host = link ? new URL(link).hostname.replace(/^www\./, '') : '';
  const lines = [];
  if (SOURCE_LABEL[e.source]) {
    lines.push(`<span class="ok">✓ Confirmé par ${esc(SOURCE_LABEL[e.source])}</span>`);
    if (host && e.urlStatus === 'ok' && isIsoDate(e.urlCheckedAt)) lines.push(`Lien vers ${esc(host)} vérifié le ${esc(dayMonthYear(e.urlCheckedAt))}.`);
  } else {
    lines.push(`Source : recherche web${host ? ` (${esc(host)})` : ''}, à confirmer auprès de l’organisateur.`);
  }
  if (isIsoDate(e.lastSeen)) lines.push(`Dernier relevé le ${esc(dayMonthYear(e.lastSeen))}.`);
  lines.push(`<a href="/${SOURCES_DIR}/">Comment nous collectons et vérifions</a>`);
  return `<p class="prov">${lines.join('<br>')}</p>`;
}

const PROV_STYLE = '.prov{font-size:14px;color:var(--muted);border-left:3px solid var(--line);padding:2px 0 2px 12px}.prov .ok{color:#3d5d1d;font-weight:700}.prov a{color:var(--ink)}.unsure{background:#fff4e0;border:1px solid #e8c48a;border-radius:8px;padding:8px 12px;color:#6b4a12;font-size:15px}.aff{font-size:14px;color:var(--muted);margin-top:-14px}';

/** Partner offer (affiliates.json, derived by the pipeline), or null. Never replaces the organiser's link. */
function bookingOf(e) {
  const b = e.booking;
  const url = b && safeUrl(b.url);
  return url && b.label ? { url, label: String(b.label), provider: typeof b.provider === 'string' ? b.provider : '', samePrice: b.samePrice === true, samePage: b.samePage === true } : null;
}

function eventPage(e, events, today) {
  const canonical = SITE_URL + e.pagePath;
  const booking = bookingOf(e);
  // The event's own link is the ticketing page the button already leads to (Fnac): one link, not two.
  const link = booking && booking.samePage ? null : safeUrl(e.url);
  const rows = [
    ['Horaires', e.schedule],
    ['Lieu', [e.locationName, e.city].filter(Boolean).join(', ')],
    ['Tarif', e.price],
    ['Public', ageLabel(e)],
    ['Organisateur', e.organizer],
    ['Catégorie', e.category],
  ].filter(([, v]) => v);
  const others = suggestionsFor(e, events);

  const body = `<nav class="crumbs"><a href="/">Accueil</a> › <a href="/${CITIES_DIR}/${e.citySlug}/">${esc(e.city)}</a></nav>
<h1>${esc(e.title)}</h1>
<p class="when">${esc(dateLabel(e))}</p>
${datesUnconfirmed(e) ? `<p class="unsure">Dates à confirmer : seule une recherche web les annonce, et ${link ? 'le lien ne mène qu’à l’accueil du site' : 'sans lien vers l’événement'}. Vérifiez auprès de l’organisateur avant de vous déplacer.</p>\n` : ''}<div class="sheet"><dl>${rows.map(([k, v]) => `<dt>${k}</dt><dd>${esc(v)}</dd>`).join('')}</dl></div>
${e.description ? `<p>${esc(e.description)}</p>` : ''}
${themesOf(e).map((t) => `<p><a href="/${THEMES_DIR}/${t.slug}/">${esc(allDates(t.h1(e.startDate.slice(0, 4))))}</a></p>`).join('')}${holidaysOf(e, today).map(({ h, p }) => `<p><a href="/${THEMES_DIR}/${h.slug}/">${esc(h.name)} ${esc(p.from.slice(0, 4))} : toutes les sorties</a></p>`).join('')}
<div class="actions">
${link ? `<a class="btn" href="${esc(link)}" rel="nofollow noopener" target="_blank" data-track="event-click" data-id="${esc(e.id)}">Site de l’organisateur</a>\n` : ''}${booking ? `<a class="btn alt" href="${esc(booking.url)}" rel="sponsored noopener" target="_blank" data-track="booking-click" data-id="${esc(e.id)}">🎟️ ${esc(booking.label)}</a>\n` : ''}<a class="btn alt" href="/?event=${encodeURIComponent(e.id)}" rel="nofollow">Voir sur la carte</a>
</div>
${booking ? `<p class="aff">Lien partenaire${booking.provider ? ` ${esc(booking.provider)}` : ''}${booking.samePrice ? ', au même prix que sur place' : ''} : Fontainebleau Live perçoit une commission si vous réservez par ce lien. <a href="/${SOURCES_DIR}/#financement">En savoir plus</a></p>\n` : ''}${provenanceHtml(e, link)}
${others.length ? `<h2>À faire aussi</h2>\n<ul class="list">${others.map(suggestionItem).join('')}</ul>\n` : ''}<p><a href="/${CITIES_DIR}/${e.citySlug}/">Tout ce qui se passe à ${esc(e.city)}</a></p>
<p class="note">Vous organisez cet événement ? <a href="/${PRO_DIR}/#organisateurs" data-track="pro-promo" data-id="evenement">Ce que nous préparons pour les organisateurs</a>.</p>`;

  return layout({
    title: eventTitle(e),
    description: eventDescription(e),
    canonical,
    body,
    // No rich result for dates nothing confirms (79b): Google would show them in its own box.
    ld: e.urlStatus === 'ok' && !datesUnconfirmed(e) ? eventLd(e, canonical) : null,
    head: factsMeta(e),
  }).replace('</style>', `${PROV_STYLE}\n</style>`);
}

/**
 * Item 106 (19/11): an event folded into another — a duplicate the judge merged, a date inside
 * a span, a correction in overrides.json — used to lose its page: a 404 on an address Google
 * already held. Each event page now carries its own facts, and when its id disappears, build()
 * reads them back and redirects to the live event that took it over: same town, overlapping
 * dates, and the same organiser's page or shared title words. A redirect names its target, so
 * it survives the next runs for as long as that event lives. An event that is over still goes
 * (404.html), as before.
 */
const FACTS_META = 'fl-event';
const TARGET_META = 'fl-redirect';
const ABSORB_MIN_WORDS = 2;

function factsMeta(e) {
  const facts = { s: e.startDate, e: isIsoDate(e.endDate) ? e.endDate : e.startDate, c: e.citySlug, u: e.url || '', t: e.title };
  return `<meta name="${FACTS_META}" content="${esc(JSON.stringify(facts))}">`;
}

const unescapeAttr = (s) => String(s).replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
const metaContent = (html, name) => {
  const m = new RegExp(`<meta name="${name}" content="([^"]*)">`).exec(html);
  return m ? unescapeAttr(m[1]) : null;
};
const samePage = (a, b) => {
  const k = (u) => { try { const x = new URL(u); return (x.hostname.replace(/^www\./, '') + x.pathname.replace(/\/+$/, '')).toLowerCase(); } catch { return ''; } };
  return Boolean(k(a)) && k(a) === k(b) && !/^[^/]+$/.test(k(a));
};
const titleTokens = (s) => new Set(slugify(s, 200).split('-').filter((w) => w.length >= 4));

/** The live event an old page was folded into, or null. `html` is the old page itself. */
function absorbedBy(html, events, byToken, today) {
  const target = metaContent(html, TARGET_META);
  if (target) return byToken.get(target) || null;
  let f;
  try { f = JSON.parse(metaContent(html, FACTS_META) || 'null'); } catch { return null; }
  if (!f || !f.s || !f.e || f.e < today) return null;
  const mine = titleTokens(f.t);
  let best = null;
  for (const x of events) {
    const end = isIsoDate(x.endDate) ? x.endDate : x.startDate;
    if (x.citySlug !== f.c || x.startDate > f.e || end < f.s) continue;
    const page = samePage(f.u, x.url);
    const shared = [...titleTokens(x.title)].filter((w) => mine.has(w)).length;
    if (!page && shared < Math.min(ABSORB_MIN_WORDS, mine.size)) continue;
    const score = (page ? 100 : 0) + shared;
    if (!best || score > best.score) best = { x, score };
  }
  return best ? best.x : null;
}

/**
 * 28/12: a yearly event that is over (Christmas market, Halloween, the rut) kept its Google traffic
 * and sent it to a 404. Its address now leads to the permanent page of its season, which comes back
 * every year. Seasonal themes only: an ended concert has no such page, it still goes. The most
 * precise theme wins, « Noël » is the last resort. No noindex: the page defers to its target.
 */
const THEME_TARGET = 'theme:';
function seasonOf(html) {
  const target = metaContent(html, TARGET_META) || '';
  if (target.startsWith(THEME_TARGET)) return THEMES.find((t) => t.slug === target.slice(THEME_TARGET.length)) || null;
  let title = '';
  try { title = (JSON.parse(metaContent(html, FACTS_META) || 'null') || {}).t || ''; } catch { /* the h1 will do */ }
  // A redirect to an event that is now over: its <title> names that event (31/12, these were lost).
  if (!title && target) title = unescapeAttr((/<title>([^<]*)<\/title>/.exec(html) || [])[1] || '').replace(/ \| Fontainebleau Live$/, '');
  if (!title) title = unescapeAttr((/<h1[^>]*>([^<]*)<\/h1>/.exec(html) || [])[1] || '');
  const hits = title ? THEMES.filter((t) => !t.evergreen && inTheme(t, { title })) : [];
  return hits.find((t) => t.slug !== 'noel') || hits[0] || null;
}

/** A bare page that sends to `to` (a path): there can be hundreds, so no layout. */
function moveTo(to, name, target = '') {
  return `<!doctype html>
<html lang="fr">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(name)} | Fontainebleau Live</title>
<link rel="canonical" href="${esc(SITE_URL + to)}">
${target ? `<meta name="${TARGET_META}" content="${esc(target)}">\n` : ''}<meta http-equiv="refresh" content="0; url=${esc(to)}">
</head>
<body><p><a href="${esc(to)}">${esc(name)}</a></p></body>
</html>
`;
}

// 31/12: no more noindex here. Search Console filed these under "Excluded by noindex", so the old
// address was dropped instead of handing over to the new one.
function redirectPage(e) {
  return moveTo(e.pagePath, e.title, idToken(e));
}

/**
 * 25/11: an event we withdrew because nothing confirms it (Salon Impérial Chocolat: the organiser
 * still shows last year) kept its Google traffic, and the visitor got a 404. An entry of
 * overrides.json may carry a `page` (path of the old folder, title, the dates it was announced
 * for, the status in FR/EN): until those dates are over, the old address says what we know and
 * shows what does happen on those days. Never a date we do not hold; not in the sitemap.
 * 02/12: an optional `until` keeps the page up after those dates (the page was still the most
 * visited of the week when it went 404); past `to`, the strip shows the coming weekend instead.
 */
function withdrawnList(overrides) {
  return Object.entries(overrides || {}).map(([id, o]) => ({ id, ...(o && o.page) }))
    .filter((w) => /^[a-z0-9-]+$/.test(w.path || '') && w.title && isIsoDate(w.from) && isIsoDate(w.to) && w.text && (w.until === undefined || isIsoDate(w.until)));
}

function withdrawnPage(w, events, today) {
  // Once the announced dates are past (`until`), the strip shows the coming weekend.
  const after = w.to < today;
  const { sat, sun } = weekendOf(after ? today : w.from);
  const [from, to] = after ? [sat, sun] : [w.from, w.to];
  const end = (e) => (isIsoDate(e.endDate) ? e.endDate : e.startDate);
  const open = events.filter((e) => e.startDate <= to && end(e) >= from && end(e) >= today);
  const strip = carouselHtml(carouselPicks(open, events), after
    ? { id: 'a-la-place', h: 'Ce week-end, autour de Fontainebleau', hEn: 'This weekend, around Fontainebleau', track: `retire/${w.path}`, weekend: { sat, sun } }
    : { id: 'a-la-place', h: 'Ces jours-là, autour de Fontainebleau', hEn: 'On those days, around Fontainebleau', track: `retire/${w.path}`, weekend: { sat, sun } });
  const body = `<h1>${esc(w.title)}</h1>
${bi('p', w.text, w.textEn, ' class="withdrawn" style="background:#fbf3e2;border-radius:8px;padding:12px 16px;font-size:1.05rem"')}
${strip}
<div class="actions">${bi('a', 'Tout le programme du week-end', 'The whole weekend programme', ` class="btn" href="/${WEEKEND_DIR}/"`)}${bi('a', 'Les marchés de Noël', 'Christmas markets', ` class="btn alt" href="/${THEMES_DIR}/marches-de-noel/"`)}${w.city ? bi('a', `Que faire à ${esc(w.city)}`, `What to do in ${esc(w.city)}`, ` class="btn alt" href="/${CITIES_DIR}/${esc(slugify(w.city, 50))}/"`) : ''}</div>
${bi('p', 'Vous avez vu une annonce de l’organisateur ? Dites-le-nous depuis le bouton « Signaler une erreur » de n’importe quelle fiche : la page sera remise dès que l’édition est confirmée.', 'Seen an announcement by the organiser? Tell us with the « Report an error » button of any listing: the page comes back as soon as the edition is confirmed.', ' class="note"')}`;
  return layout({
    title: `${w.title} : pas annoncé à ces dates | Fontainebleau Live`,
    titleEn: `${w.title}: not announced for these dates | Fontainebleau Live`,
    description: String(w.text).slice(0, 155),
    canonical: `${SITE_URL}/${EVENTS_DIR}/${w.path}/`,
    body,
  }).replace('</style>', `${strip ? `${CAROUSEL_STYLE}\n` : ''}</style>`);
}

// ─── « Autour de … » (item 87) ───
// A commune page with one or two events is thin for Google, and a noindex under a threshold would
// flip with every scan. Instead, a small page shows the nearest communes and their next outings:
// real events, more internal links, no hand-written text.
const NEARBY_BELOW = 5;     // pages with fewer events get the block
const NEARBY_KM = 8;        // the farthest a commune counts as "voisine"
const NEARBY_TOWNS = 3;
const NEARBY_EACH = 2;

// A commune's position: the median of its events' positions, leaving out the model's own
// coordinates when anything better exists. Every event of a commune is in it, so the median is too.
function townCentre(c) {
  const placed = c.events.filter((e) => Number.isFinite(Number(e.lat)) && Number.isFinite(Number(e.lng)));
  const sure = placed.filter((e) => e.geoSource !== 'model');
  const list = sure.length ? sure : placed;
  if (!list.length) return null;
  const med = (xs) => xs.sort((a, b) => a - b)[xs.length >> 1];
  return { lat: med(list.map((e) => Number(e.lat))), lng: med(list.map((e) => Number(e.lng))) };
}

function nearbyTowns(c, cities, maxKm = NEARBY_KM) {
  if (c.events.length >= NEARBY_BELOW || !c.centre) return [];
  return cities.filter((o) => o !== c && o.centre)
    .map((o) => ({ c: o, km: distKm(c.centre, o.centre) }))
    .filter((x) => x.km <= maxKm)
    .sort((a, b) => a.km - b.km || a.c.name.localeCompare(b.c.name, 'fr'))
    .slice(0, NEARBY_TOWNS);
}

function nearbyHtml(c, near, maxKm = NEARBY_KM) {
  if (!near.length) return '';
  // Outings first: a two-month exhibition would take a slot every time.
  const next = (o) => {
    const short = o.events.filter((e) => spanDays(e) <= FEED_MAX_DAYS);
    return (short.length ? short : o.events).slice(0, NEARBY_EACH);
  };
  const town = ({ c: o, km }) => {
    const n = o.events.length;
    return `<h3><a href="/${CITIES_DIR}/${o.slug}/">${esc(o.name)}</a> · à ${km < 1 ? 'moins d’1' : Math.round(km)} km</h3>
<ul class="list">${next(o).map(eventItem).join('')}</ul>${n > NEARBY_EACH ? `
<p><a href="/${CITIES_DIR}/${o.slug}/">Les ${n} activités ${esc(atCity(o.name))} →</a></p>` : ''}`;
  };
  return `
<h2>Autour de ${esc(c.name)}</h2>
<p>Dans les communes voisines, à moins de ${maxKm} km :</p>
${near.map(town).join('\n')}`;
}

// ─── A few lines about the town (item 87) ───
// Hand-written, for the towns with steady volume: what is there all year, never what is on (that
// is the list's job). Every sentence must stay true without a scan; nothing here is data.
const CITY_ABOUT = {
  'barbizon': 'Barbizon est le village des peintres : Théodore Rousseau, Jean-François Millet et Camille Corot y ont travaillé au XIXe siècle, en lisière de la forêt. Ce groupe informel, l’École de Barbizon, à la croisée du romantisme et du réalisme, a donné naissance à ce que l’on appelle le pré-impressionnisme. L’Auberge Ganne et la maison-atelier de Théodore Rousseau forment aujourd’hui le musée départemental des Peintres de Barbizon, et la Grande Rue aligne galeries et maisons d’artistes. Les gorges d’Apremont, parmi les sites les plus connus de la forêt, commencent à la sortie du village.',
  'moret-loing-et-orvanne': 'Moret-Loing-et-Orvanne réunit Moret-sur-Loing, Écuelles, Épisy et Montarlot-lès-Champagne. À Moret, la cité médiévale garde ses portes de Samois et de Bourgogne, son donjon et ses berges du Loing, que le peintre Alfred Sisley a peintes jusqu’à sa mort, en 1899. Moret abrite aussi le musée du célèbre sucre d’orge des Religieuses, qui se visite selon les saisons.',
  'samois-sur-seine': 'Samois-sur-Seine s’étire au bord de la Seine, entre le fleuve et la forêt de Fontainebleau. Le guitariste Django Reinhardt y a vécu ses dernières années et repose au cimetière du village. Ses quais et ses îles en font un lieu de promenade et de sorties au fil de l’eau.',
  'thomery': 'Thomery est la patrie du chasselas : ses murs à treilles, où le raisin était cultivé contre la pierre, ont fait la renommée du village. Au hameau de By, le château où la peintre Rosa Bonheur a vécu et travaillé se visite. Le village borde la Seine et la forêt de Fontainebleau.',
  'nemours': 'Nemours, sur le Loing, garde un château du XIIe siècle devenu musée, au bord de la rivière. Le musée départemental de Préhistoire d’Île-de-France y présente les premiers habitants de la région, et les rochers Gréau offrent un massif de grès en pleine ville.',
  'avon': 'Avon touche Fontainebleau : la gare de Fontainebleau-Avon s’y trouve, et la commune borde le parc du château et la forêt. Son église Saint-Pierre compte parmi les plus anciennes du secteur.',
};

/**
 * Item 106 (19/11): a commune with a Christmas market links to the seasonal pages that list it.
 * The commune page ranks for "marché de noël <ville>"; the theme page is the one to win.
 */
function cityThemesHtml(c) {
  const links = THEMES.map((t) => {
    const e = c.events.find((x) => inTheme(t, x));
    return e ? `<li><a href="/${THEMES_DIR}/${t.slug}/">${esc(allDates(t.h1(e.startDate.slice(0, 4))))}</a></li>` : '';
  }).filter(Boolean);
  return links.length ? `
<h2>Sorties de saison</h2>
<ul>${links.join('')}</ul>` : '';
}

function cityPage(c, places = [], near = []) {
  const n = c.events.length;
  const about = CITY_ABOUT[c.slug];
  const body = `<nav class="crumbs"><a href="/">Accueil</a> › <a href="/${CITIES_DIR}/">Communes</a></nav>
<h1>Que faire à ${esc(c.name)} ?</h1>
<p>${n} activité${n > 1 ? 's' : ''} à venir à ${esc(c.name)} : sport, nature, culture et sorties en famille.</p>
<ul class="list">${c.events.map(eventItem).join('')}</ul>
<div class="actions"><a class="btn alt" href="/?ville=${encodeURIComponent(c.name)}" rel="nofollow">Voir sur la carte</a></div>${about ? `
<h2>${esc(c.name)} en quelques mots</h2>
<p>${esc(about)}</p>` : ''}${cityThemesHtml(c)}${guidesHtml(c)}${nearbyHtml(c, near)}${visitHtml(places, `À visiter à ${c.name}`)}
<h2>Recevoir le programme de ${esc(c.name)} dans votre agenda</h2>
<p class="note">Un abonnement : les activités s’ajoutent à votre agenda et se mettent à jour toutes seules. Les expositions de plus d’une semaine n’y figurent pas, elles restent ici.</p>
<div class="actions">${subscribeLinks(`/${AGENDA_DIR}/commune/${c.slug}.ics`)}</div>
<div class="partner-box"><p class="partner-title">Vous avez un site web ?</p>
<p>Mairie, office de tourisme, club, hôtel : affichez gratuitement les prochaines sorties de ${esc(c.name)} sur votre site.</p>
<a href="/widget/integrer/?ville=${encodeURIComponent(c.name)}" rel="nofollow">Intégrer l’agenda de ${esc(c.name)} →</a></div>
${proBox('commune', `Mairie, commerce, hébergement ou association à ${c.name} : l’affiche des sorties du mois, la vitrine de la semaine, un guide pour vos voyageurs. Dites-nous ce qui vous servirait.`)}`;
  return layout({
    title: `Que faire à ${c.name} ? Agenda des activités | Fontainebleau Live`,
    description: truncate(`${n} activité${n > 1 ? 's' : ''} à venir à ${c.name}, autour de Fontainebleau : sport, nature, culture, sorties en famille.`, 155),
    canonical: `${SITE_URL}/${CITIES_DIR}/${c.slug}/`,
    body,
  }).replace('</style>', `${PARTNER_STYLE}\n${PROMO_STYLE}\n${places.length ? `${VISIT_STYLE}\n` : ''}</style>`);
}

// ─── A commune with nothing announced (28/12) ───
// Its page used to be deleted, a 404 on an address Google held, until the next event brought it
// back. In the zone, the page now stays: it says so, and shows what is on in the nearest communes.
// Positions of the communes of the zone (BAN city centre, else the median of their past events):
// only used to sort the neighbours and round a distance.
const TOWN_AT = {
  'avon': [48.4130, 2.7289], 'thomery': [48.4023, 2.7815], 'samoreau': [48.4218, 2.7587],
  'vulaines-sur-seine': [48.4331, 2.7645], 'samois-sur-seine': [48.4561, 2.7535], 'bourron-marlotte': [48.3430, 2.7058],
  'hericy': [48.4470, 2.7794], 'bois-le-roi': [48.4729, 2.6924], 'champagne-sur-seine': [48.4023, 2.8003],
  'recloses': [48.3471, 2.6453], 'montigny-sur-loing': [48.3355, 2.7482], 'barbizon': [48.4457, 2.6077],
  'saint-mammes': [48.3861, 2.8178], 'fontaine-le-port': [48.4848, 2.7597], 'ury': [48.3442, 2.6029],
  'la-genevraye': [48.3207, 2.7484], 'chailly-en-biere': [48.4672, 2.6092], 'chartrettes': [48.4881, 2.7124],
  'moret-loing-et-orvanne': [48.3566, 2.8211], 'arbonne-la-foret': [48.4110, 2.5647], 'villiers-sous-grez': [48.3205, 2.6437],
  'vernou-la-celle-sur-seine': [48.3918, 2.8491], 'livry-sur-seine': [48.5124, 2.6917], 'acheres-la-foret': [48.3510, 2.5670],
  'la-rochette': [48.5213, 2.6580], 'villiers-en-biere': [48.4943, 2.5992], 'fleury-en-biere': [48.4440, 2.5496],
  'le-chatelet-en-brie': [48.5062, 2.8034], 'villecerf': [48.3274, 2.8552], 'vaux-le-penil': [48.5279, 2.6896],
  'nonville': [48.2906, 2.7821], 'la-chapelle-la-reine': [48.3183, 2.5694], 'dammarie-les-lys': [48.5151, 2.6204],
  'pamfou': [48.4556, 2.8281], 'la-grande-paroisse': [48.3856, 2.9244], 'perthes': [48.4839, 2.5339],
  'villemer': [48.3036, 2.8229], 'noisy-sur-ecole': [48.3838, 2.5029], 'sivry-courtry': [48.5276, 2.7523],
  'le-vaudoue': [48.3526, 2.5208], 'larchant': [48.2862, 2.6018], 'saint-pierre-les-nemours': [48.2653, 2.6754],
  'nemours': [48.2667, 2.7031], 'melun': [48.5413, 2.6557], 'le-mee-sur-seine': [48.5399, 2.6341],
  'milly-la-foret': [48.4017, 2.4583], 'courances': [48.4405, 2.4754], 'maincy': [48.5528, 2.6960],
  'vert-saint-denis': [48.5636, 2.6157], 'blandy-les-tours': [48.5644, 2.7801], 'saint-fargeau-ponthierry': [48.5315, 2.5446],
  'cesson': [48.5662, 2.6034],
};
const QUIET_KM = 12;
// Former communes and old spellings: their page leads to the commune of today.
const TOWN_MOVED = {
  'moret-sur-loing': 'moret-loing-et-orvanne', 'veneux-les-sablons': 'moret-loing-et-orvanne', 'episy': 'moret-loing-et-orvanne',
  'montarlot': 'moret-loing-et-orvanne', 'ecuelles': 'moret-loing-et-orvanne', 'vernou': 'vernou-la-celle-sur-seine',
};

function quietCityPage(c, places, near, hasFeed) {
  const about = CITY_ABOUT[c.slug];
  const body = `<nav class="crumbs"><a href="/">Accueil</a> › <a href="/${CITIES_DIR}/">Communes</a></nav>
<h1>Que faire à ${esc(c.name)} ?</h1>
<p>Aucune sortie annoncée à ${esc(c.name)} pour l’instant, dans les sources que nous lisons. La page est mise à jour chaque jour : les prochaines dates apparaîtront ici dès leur publication.</p>${near.length ? '' : `
<p><a href="/${WEEKEND_DIR}/">Que faire ce week-end autour de Fontainebleau ?</a></p>`}${nearbyHtml(c, near, QUIET_KM)}${about ? `
<h2>${esc(c.name)} en quelques mots</h2>
<p>${esc(about)}</p>` : ''}${guidesHtml(c)}${visitHtml(places, `À visiter à ${c.name}`)}
<div class="actions"><a class="btn alt" href="/">Tout l’agenda sur la carte</a> <a class="btn alt" href="/${WEEKEND_DIR}/">Ce week-end</a></div>${hasFeed ? `
<h2>Être prévenu des prochaines sorties à ${esc(c.name)}</h2>
<p class="note">Un abonnement : les activités s’ajouteront à votre agenda toutes seules dès qu’elles seront annoncées.</p>
<div class="actions">${subscribeLinks(`/${AGENDA_DIR}/commune/${c.slug}.ics`)}</div>` : ''}
${proBox('commune', `Mairie, commerce ou association à ${c.name} : vous organisez quelque chose ? Dites-le-nous, l’annonce est gratuite.`)}`;
  return layout({
    title: `Que faire à ${c.name} ? Agenda des activités | Fontainebleau Live`,
    description: truncate(`Les sorties à ${c.name} et dans les communes voisines, autour de Fontainebleau : sport, nature, culture, sorties en famille. Mis à jour chaque jour.`, 155),
    canonical: `${SITE_URL}/${CITIES_DIR}/${c.slug}/`,
    body,
  }).replace('</style>', `${PARTNER_STYLE}\n${PROMO_STYLE}\n${places.length ? `${VISIT_STYLE}\n` : ''}</style>`);
}

// Same box as the home page footer (04/10): the widget is an offer to other websites, so it is
// set apart from the visitor's content instead of a grey line under it.
const PARTNER_STYLE = '.partner-box{margin:32px 0 8px;padding:14px 16px;background:var(--paper);border:1px solid var(--line);border-radius:10px}.partner-box p{margin:0 0 6px}.partner-title{font-weight:700;color:var(--ink)}.partner-box a{color:var(--ink);font-weight:700}';

// ───────────────────────────── /professionnels/ (20/11, §3.AC) ─────────────────────────────
// A demand test before anything is built for professionals: one page saying what is free today
// (widget, calendar feeds, weekend page) and what is being prepared, per kind of buyer, with an
// « ça m'intéresse » e-mail link counted as pro-contact/<segment>. The boxes that lead here are
// counted as pro-promo/<where>. Every sentence must stay true: « en préparation » means not sold,
// no price is shown, and being listed in the agenda is free — the agenda's worth is that it does
// not depend on who pays (§9, item 103). An e-mail link, not a form: no new third party, nothing
// stored but the message itself (/mentions-legales/, « Contact des professionnels »).

const PRO_DIR = 'professionnels';
const PRO_EMAIL = 'contact@helioso.com';
const PRO_STYLE = '.pro{margin:28px 0;padding:18px 18px 8px;background:var(--paper);border:1px solid var(--line);border-radius:12px}.pro h2{margin:0 0 6px}.pro h3{font-size:1rem;margin:14px 0 4px;color:var(--ink)}.pro ul{margin:0 0 8px;padding-left:20px}.pro .soon{color:var(--accent-ink)}.pro-jump{display:flex;flex-wrap:wrap;gap:8px;margin:16px 0}.pro-jump a{padding:4px 12px;border:1px solid var(--line);border-radius:999px;background:var(--paper);color:var(--ink);font-weight:600;text-decoration:none}';

// A function, not a constant: the directory names it uses are declared further down the file.
const proSegments = () => [
  {
    id: 'mairies', track: 'mairie', name: 'Mairies et intercommunalités',
    lead: 'L’agenda de votre commune tenu à jour sans saisie : nous lisons déjà les sites des organisateurs, l’office de tourisme, OpenAgenda et DATAtourisme.',
    free: [
      ['L’agenda de votre commune sur votre site', '/widget/integrer/', 'un encart à copier-coller, mis à jour tout seul'],
      ['La page « Que faire à… » de chaque commune, avec son abonnement agenda', `/${CITIES_DIR}/`, 'les sorties s’ajoutent toutes seules aux agendas des élus et des services'],
    ],
    soon: [
      'L’affiche mensuelle des sorties, prête à imprimer pour le panneau d’affichage',
      'Le texte « sorties du mois » prêt pour le bulletin municipal ou l’application de la commune',
      'L’encart agenda aux couleurs de la commune, sans mention de Fontainebleau Live',
      'Vos événements saisis une fois, diffusés partout (site, encart, agendas, réseaux)',
    ],
  },
  {
    id: 'commercants', track: 'commerce', name: 'Commerçants et restaurateurs',
    lead: 'Savoir ce qui se passe près de chez vous, et le dire à vos clients.',
    free: [
      ['Le programme du week-end, à partager', `/${WEEKEND_DIR}/`, 'reconstruit chaque jour'],
      ['Aujourd’hui et demain', `/${TODAY_DIR}/`, null],
    ],
    soon: [
      'L’affiche de vitrine de la semaine : les sorties à deux pas de votre boutique, avec un QR code',
      'Des publications prêtes pour vos réseaux, qui associent votre offre aux événements proches',
      'Une alerte les semaines de forte affluence (concours du Grand Parquet, marchés de Noël, festivals)',
    ],
  },
  {
    id: 'hebergeurs', track: 'hebergement', name: 'Hôtels, gîtes et chambres d’hôtes',
    lead: 'Répondre à « Qu’est-ce qu’on fait ce week-end ? » avant même que vos voyageurs la posent.',
    free: [
      ['L’agenda des environs sur votre site', '/widget/integrer/', null],
      ['Les balades d’un Bellifontain, à pied, à vélo, en voiture', `/${BALADES_DIR}/`, null],
    ],
    soon: [
      'Un guide de séjour par QR code, propre à votre logement : agenda autour de chez vous, balades, monuments et vos informations pratiques',
      'Le même guide en anglais pour vos voyageurs étrangers',
    ],
  },
  {
    id: 'organisateurs', track: 'organisateur', name: 'Organisateurs d’événements',
    lead: 'Votre événement est repris de ce que vous publiez déjà : votre site, OpenAgenda, l’office de tourisme, votre billetterie. Y figurer est gratuit et le restera : l’agenda ne dépend pas de qui paie.',
    free: [
      ['Signaler une erreur ou une annulation', FEEDBACK_FORM, 'chaque signalement est relu'],
      ['Comment nous collectons et vérifions', `/${SOURCES_DIR}/`, null],
    ],
    soon: [
      'Le nombre de vues et de clics de votre fiche',
      'Une mise en avant signalée comme telle, jamais mêlée à la sélection de la rédaction',
    ],
  },
];

function proMailto(s) {
  const subject = `Fontainebleau Live — ${s.name}`;
  const body = 'Bonjour,\n\nStructure :\nCommune :\nCe qui m’intéresserait :\n\n';
  return `mailto:${PRO_EMAIL}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;
}

function proPage(events, cities) {
  const segments = proSegments();
  const item = ([label, href, note]) => `<li><a href="${esc(href)}"${/^https?:/.test(href) ? ' rel="noopener" target="_blank"' : ''}>${esc(label)}</a>${note ? ` — ${esc(note)}` : ''}</li>`;
  const section = (s) => `<section class="pro" id="${s.id}">
<h2>${esc(s.name)}</h2>
<p>${esc(s.lead)}</p>
<h3>Gratuit, dès aujourd’hui</h3>
<ul>${s.free.map(item).join('')}</ul>
<h3 class="soon">En préparation</h3>
<ul>${s.soon.map((t) => `<li>${esc(t)}</li>`).join('')}</ul>
<p>Rien de cela n’est encore vendu : dites-nous ce qui vous servirait, nous construisons d’abord ce qui est demandé.</p>
<div class="actions"><a class="btn" href="${esc(proMailto(s))}" data-track="pro-contact" data-id="${s.track}">Ça m’intéresse : nous écrire</a></div>
</section>`;
  const body = `<nav class="crumbs"><a href="/">Accueil</a> › Professionnels</nav>
<h1>Fontainebleau Live pour les professionnels</h1>
<p>${events.length} sorties dans ${cities.length} communes autour de Fontainebleau, collectées et vérifiées automatiquement tous les trois jours, sans que personne ait à les saisir. Ce qui existe est gratuit ; la suite se construit avec ceux qui s’en servent.</p>
<nav class="pro-jump" aria-label="Vous êtes">${segments.map((s) => `<a href="#${s.id}">${esc(s.name)}</a>`).join('')}</nav>
${segments.map(section).join('\n')}
<p class="note">Un message à ${esc(PRO_EMAIL)} sert seulement à vous répondre : ni lettre d’information, ni cession (<a href="/mentions-legales/#confidentialite">données personnelles</a>).</p>`;
  return layout({
    title: 'Professionnels : l’agenda de Fontainebleau pour votre commune, commerce ou hébergement | Fontainebleau Live',
    description: 'Mairies, commerçants, hébergeurs, organisateurs : l’agenda des sorties autour de Fontainebleau, gratuit sur votre site, et ce que nous préparons pour vous.',
    canonical: `${SITE_URL}/${PRO_DIR}/`,
    body,
  }).replace('</style>', `${PRO_STYLE}\n</style>`);
}

/** The small box that leads to /professionnels/ from a visitor page; `where` names it in GoatCounter. */
function proBox(where, text, anchor = '', textEn = '') {
  const e2 = (s) => (textEn ? en(s) : '');
  return `<div class="partner-box"><p class="partner-title"${e2('Are you a local business?')}>Vous êtes un professionnel ?</p>
<p${e2(esc(textEn))}>${esc(text)}</p>
<a href="/${PRO_DIR}/${anchor}" data-track="pro-promo" data-id="${esc(where)}"${e2('What Fontainebleau Live can do for you (in French) →')}>Ce que Fontainebleau Live peut faire pour vous →</a></div>`;
}

// ─── « Visiter » (item 83c) ───
// A monument's entrance ticket at a partner, independent of any event (affiliates.json, "places").
// Shown on the commune page, the weekend page and the holiday pages, for the days the page
// covers: a place closed on all of them is left out, an exceptional closure among them is said.
const VISIT_STYLE = '.visit li{padding:14px 0}.visit .btn{margin-top:8px;padding:8px 14px;font-size:15px}.visit .closed{color:#8a4b00}.visit-aff{font-size:14px;color:var(--muted)}';

function visitHtml(list, heading = 'À visiter', headingEn = 'Places to visit') {
  if (!list.length) return '';
  const many = list.length > 1;
  const providers = [...new Set(list.map((p) => p.provider).filter(Boolean))].join(', ');
  const item = (p) => {
    const price = p.samePrice && p.price ? ` · ${p.price}, même prix que sur place` : '';
    const priceEn = p.samePrice && p.price ? ` · ${p.price}, same price as at the door` : '';
    const at = p.provider ? ` chez ${p.provider}` : '';
    const atEn = p.provider ? ` on ${p.provider}` : '';
    return `<li><b>${esc(p.name)}</b> · ${esc(p.city)}${p.blurb ? `<small${p.blurbEn ? en(esc(p.blurbEn)) : ''}>${esc(p.blurb)}</small>` : ''}`
      + `${p.closedIn.length && p.closedNote ? `<small class="closed"${p.closedNoteEn ? en(esc(p.closedNoteEn)) : ''}>${esc(p.closedNote)}</small>` : ''}`
      + `<a class="btn alt" href="${esc(p.url)}" rel="sponsored noopener" target="_blank" data-track="visit-click" data-id="${esc(p.id)}"${en(`🎟️ ${esc(p.labelEn || p.label)}${esc(atEn)}${esc(priceEn)}`)}>🎟️ ${esc(p.label)}${esc(at)}${esc(price)}</a></li>`;
  };
  const disclosureEn = `Partner link${many ? 's' : ''}${providers ? ` (${esc(providers)})` : ''}: Fontainebleau Live earns a commission if you book through ${many ? 'them' : 'it'}, at no extra cost to you. <a href="/${SOURCES_DIR}/#financement">Learn more</a>`;
  return `
<h2 id="visiter"${en(esc(headingEn))}>${esc(heading)}</h2>
<ul class="list visit">${list.map(item).join('')}</ul>
<p class="visit-aff"${en(disclosureEn)}>Lien${many ? 's' : ''} partenaire${many ? 's' : ''}${providers ? ` ${esc(providers)}` : ''} : Fontainebleau Live perçoit une commission si vous réservez par ce${many ? 's' : ''} lien${many ? 's' : ''}, sans surcoût pour vous. <a href="/${SOURCES_DIR}/#financement">En savoir plus</a></p>`;
}

// ───────────────────────────── Posts to share (item 70) ─────────────────────────────
//
// Ready-to-paste texts for the towns' Facebook groups. Publishing stays by hand: Meta removed
// the Groups API in 2024, and a bot posting in a group it does not administer breaks Facebook's
// terms — the account is the channel. What is automated is the draft, rebuilt every day, so the
// month's post takes a minute. The page is noindex, absent from the sitemap and never linked.

const SHARE_DIR = 'publier';
const SHARE_DAYS = 30;
const SHARE_MAX = 6;
const SHARE_MIN = 3;   // below this, a post is not worth a group's attention

function shortDate(iso) {
  const [y, m, d] = iso.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d)).toLocaleDateString('fr-FR', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' });
}
const shareWhen = (e) => (!e.endDate || e.endDate === e.startDate)
  ? shortDate(e.startDate)
  : `du ${shortDate(e.startDate).replace(/^\S+ /, '')} au ${shortDate(e.endDate).replace(/^\S+ /, '')}`;

/**
 * The events worth a line: starting within SHARE_DAYS, soonest first, standing offers and long
 * exhibitions left out (they are on the site all season; a post is for what is coming up).
 */
function shareable(events, today) {
  const until = new Date(Date.parse(today) + SHARE_DAYS * 86400000).toISOString().slice(0, 10);
  return events
    .filter((e) => e.startDate >= today && e.startDate <= until)
    .filter((e) => Math.round((Date.parse(e.endDate || e.startDate) - Date.parse(e.startDate)) / 86400000) <= 7)
    .sort((a, b) => a.startDate.localeCompare(b.startDate) || a.title.localeCompare(b.title, 'fr'));
}

// No link: the text for our own Facebook page. Meta allows a page 2 posts or comments with a link per
// month (14/12); the groups, posted to from a personal profile, keep the link.
function postText(headline, picks, link) {
  const lines = picks.map((e) => `• ${shareWhen(e)} — ${e.title}${e.locationName && e.locationName !== e.city ? ` (${e.locationName})` : ''}`);
  const end = link ? `Tout le programme, horaires et liens, mis à jour chaque jour :\n${link}`
    : 'Tout le programme, mis à jour chaque jour : le lien du site est dans les infos de notre page.';
  return `${headline}\n\n${lines.join('\n')}\n\n${end}`;
}

function sharePage(cities, events, today) {
  const posts = [];
  const add = (name, count, headline, picks, link) => posts.push({
    name, count, text: postText(headline, picks, link), pageText: postText(headline, picks, null),
  });
  const all = shareable(events, today);
  // One per town at most, so the general post shows the area, not just Fontainebleau.
  const spread = [];
  for (const e of all) if (!spread.some((s) => s.citySlug === e.citySlug)) spread.push(e);
  for (const e of all) if (spread.length < SHARE_MAX + 2 && !spread.includes(e)) spread.push(e);
  if (spread.length >= SHARE_MIN) {
    add('Autour de Fontainebleau', all.length, '🌳 Que faire autour de Fontainebleau ces prochaines semaines ?', spread.slice(0, SHARE_MAX + 2).sort((a, b) => a.startDate.localeCompare(b.startDate)), `${SITE_URL}/`);
  }
  for (const c of cities) {
    const mine = shareable(c.events, today);
    if (mine.length < SHARE_MIN) continue;
    add(c.name, mine.length, `📅 Que faire à ${c.name} ces prochaines semaines ?`, mine.slice(0, SHARE_MAX), `${SITE_URL}/${CITIES_DIR}/${c.slug}/`);
  }

  const body = `<h1>Textes à partager</h1>
<p class="note">Page privée : non indexée, absente du plan du site, jamais liée. Régénérée chaque jour à partir du programme. Un post par groupe et par mois suffit ; lisez d'abord les règles du groupe — beaucoup interdisent l'auto-promotion, et demander à l'administrateur avant le premier post évite un bannissement.</p>
<p class="note"><b>Pour un groupe</b> : texte avec le lien. <b>Pour notre page Facebook</b> : texte sans lien, car Meta limite une page à 2 publications ou commentaires avec lien par mois.</p>
${posts.length ? posts.map((p, i) => `<h2>${esc(p.name)} <small class="note">· ${p.count} activité${p.count > 1 ? 's' : ''} dans les ${SHARE_DAYS} jours</small></h2>
<textarea id="t${i}" rows="${p.text.split('\n').length + 1}" readonly>${esc(p.text)}</textarea>
<button type="button" class="btn" data-copy="t${i}">Copier pour un groupe</button>
<button type="button" class="btn alt" data-copy="t${i}" data-text="${esc(p.pageText)}">Copier pour la page (sans lien)</button>`).join('\n') : '<p>Rien d\'assez fourni à partager pour l\'instant.</p>'}
<script>
document.querySelectorAll('[data-copy]').forEach(function (b) {
  b.addEventListener('click', function () {
    var t = document.getElementById(b.getAttribute('data-copy'));
    var text = b.getAttribute('data-text') || t.defaultValue;
    t.value = text;   // the box shows what was copied
    var done = function () { b.textContent = 'Copié ✓'; };
    if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(text).then(done, function () { t.select(); });
    else t.select();
  });
});
</script>`;
  return layout({
    title: 'Textes à partager | Fontainebleau Live',
    description: 'Textes prêts à publier dans les groupes locaux.',
    canonical: `${SITE_URL}/${SHARE_DIR}/`,
    noindex: true,
    body,
  }).replace('</style>', 'textarea{width:100%;font:15px/1.5 inherit;padding:12px;border:1px solid var(--line);border-radius:10px;background:#fff;resize:vertical}\nh2 small{font-weight:400}\nbutton.btn{border:0;cursor:pointer;margin:8px 8px 8px 0;font:inherit;font-weight:600}\nbutton.btn.alt{border:1.5px solid var(--ink)}\n</style>');
}

// ───────────────────────────── Seasonal pages (item 74) ─────────────────────────────
//
// One page per recurring kind of outing people search for by name ("marché de noël fontainebleau
// 2026", "brame du cerf fontainebleau"). Two things an event page cannot do:
//   - gather the five "brame du cerf" pages into one strong answer instead of five weak ones;
//   - KEEP ITS ADDRESS from one year to the next. An event page is deleted when the event is over,
//     and what Google learnt about it goes with it; /sorties/marches-de-noel/ is still there in
//     December 2027. So a theme page is never removed: out of season it says when to come back.
// Matching is on the title only, accent-stripped: a description that mentions Christmas does not
// make a concert a Christmas market. The intro texts are ours and hold no event data.

const THEMES_DIR = 'sorties';
// Family outings, on the TITLE only (see the school holidays below for why): also the evergreen
// « en famille » page's rule (21/12).
const FAMILY = /\b(enfants?|familles?|familial\w*|jeune public|contee?s?|jeu de piste|chasse au tresor|marionnettes?|magie|magicien\w*|illusionniste|halloween)\b/;
const THEMES = [
  {
    slug: 'marches-de-noel',
    match: /\b(marches? de noel|village (et |& )?marche de noel|village de noel|noel (au |du )?marche)\b/,
    name: 'Marchés de Noël',
    icon: '🎄',
    cardLink: 'Tous les marchés de Noël', cardLinkEn: 'All Christmas markets',
    // Item 106 (19/11): "marché de noël fontainebleau 2026" is the Christmas search that clicks
    // (position 2.6 on the event page, 8.6 here). The town's own markets come first, by data.
    title: (y) => `Marchés de Noël ${y} à Fontainebleau et alentour : dates et horaires`,
    h1: (y) => `Marchés de Noël ${y} à Fontainebleau et alentour`,
    here: 'fontainebleau',
    // 21/11: the town's market answered first (encart + FAQ + description), the rest by weekend.
    lead: /\bmarches? de noel\b/,
    leadOthers: 'marchés',
    weekends: true,
    intro: 'Les marchés de Noël de Fontainebleau, d’Avon et des villages alentour : dates, horaires et lieux, mis à jour chaque jour à partir des annonces des communes, de l’office de tourisme et des organisateurs.',
    off: 'Les marchés de Noël sont annoncés en général à partir d’octobre : les dates apparaîtront ici dès leur publication.',
    nameEn: 'Christmas markets',
    titleEn: (y) => `Christmas markets ${y} in and around Fontainebleau: dates and times`,
    h1En: (y) => `Christmas markets ${y} in and around Fontainebleau`,
    introEn: 'The Christmas markets of Fontainebleau, Avon and the surrounding villages: dates, times and places, updated every day from the announcements of the towns, the tourist office and the organisers.',
    offEn: 'Christmas markets are usually announced from October: the dates will appear here as soon as they are published.',
    related: 'vacances-noel',
    also: 'noel',
    gift: true,
    promo: ['Pour les vacances de Noël', 'For the Christmas holidays'],
    faq: [
      ['Quand ont lieu les marchés de Noël autour de Fontainebleau ?', 'Surtout les week-ends de la fin novembre et de décembre, souvent du vendredi soir au dimanche ; quelques-uns durent plusieurs semaines. Les dates de chaque marché sont dans la liste ci-dessus, week-end par week-end.'],
      ['Faut-il payer pour entrer ?', 'L’entrée des marchés de Noël des villes et des villages est en général libre. Les grands Noëls des châteaux sont souvent payants : le tarif est indiqué sur la page de chaque sortie quand l’organisateur le publie.'],
    ],
    faqEn: [
      ['When are the Christmas markets around Fontainebleau?', 'Mostly on the weekends of late November and December, often from Friday evening to Sunday; a few last several weeks. The dates of each market are in the list above, weekend by weekend.'],
      ['Do you have to pay to get in?', 'Entry to the town and village Christmas markets is usually free. The big Christmas events at the châteaux often charge: the price is on each outing’s page when the organiser publishes it.'],
    ],
  },
  {
    slug: 'noel',
    match: /\bnoel\b/,
    name: 'Noël',
    icon: '⭐', short: 'Que faire à Noël ?', shortEn: 'Christmas outings',
    // Worded as the search is typed, like Halloween (item 106, 19/11).
    title: (y) => `Que faire à Fontainebleau pour Noël ${y} ? Marchés, spectacles et animations`,
    h1: (y) => `Que faire pour Noël ${y} autour de Fontainebleau ?`,
    intro: 'Marchés, spectacles, concerts, animations des châteaux et sorties en famille pour les fêtes, à Fontainebleau et dans les communes voisines.',
    off: 'Le programme des fêtes est annoncé à l’automne : il apparaîtra ici dès sa publication.',
    nameEn: 'Christmas',
    titleEn: (y) => `What to do in Fontainebleau for Christmas ${y}? Markets, shows and events`,
    h1En: (y) => `What to do for Christmas ${y} around Fontainebleau?`,
    introEn: 'Markets, shows, concerts, events at the châteaux and family outings for the festive season, in Fontainebleau and the neighbouring towns.',
    offEn: 'The festive programme is announced in the autumn: it will appear here as soon as it is published.',
    related: 'vacances-noel',
    also: ['marches-de-noel', 'noel-dans-les-chateaux', 'messes-de-noel'],
    gift: true,
    promo: ['Pour les vacances de Noël', 'For the Christmas holidays'],
    faq: [
      ['Que faire avec des enfants à Noël autour de Fontainebleau ?', 'Les spectacles jeune public, les contes, les ateliers et les animations des châteaux sont les sorties les plus adaptées aux enfants. Vérifiez l’âge conseillé sur la page de chaque sortie.'],
      ['Quand ont lieu les animations de Noël ?', 'De la fin novembre au début janvier, surtout les week-ends de décembre et pendant les vacances scolaires de Noël : d’autres idées de sorties sont sur la page des vacances.'],
    ],
    faqEn: [
      ['What to do with children at Christmas around Fontainebleau?', 'Children’s shows, storytelling, workshops and the events at the châteaux suit children best. Check the recommended age on each outing’s page.'],
      ['When do the Christmas events take place?', 'From late November to early January, mostly on the weekends of December and during the Christmas school holidays: more ideas are on the holidays page.'],
    ],
  },
  {
    // 19/11 (project lead): Christmas without the Christmas Eve mass times is a pity. The parishes
    // publish them in December (source « pole-fontainebleau », sources.json); a plain list of
    // times and churches, as for any other outing.
    slug: 'messes-de-noel',
    match: /\b(messes? (de (la )?(nuit de )?noel|de minuit|de la nativite|du jour de noel)|veillees? (et messes? )?de noel)\b/,
    name: 'Messes de Noël',
    icon: '🕯️',
    title: (y) => `Messes de Noël ${y} à Fontainebleau et alentour : horaires des veillées`,
    h1: (y) => `Messes de Noël ${y} à Fontainebleau et alentour`,
    intro: 'Les horaires des veillées et des messes de Noël à Fontainebleau, Avon et dans les villages voisins, d’après les annonces des paroisses.',
    off: 'Les paroisses publient les horaires des messes de Noël au début de décembre : ils apparaîtront ici dès leur publication.',
    here: 'fontainebleau',
    nameEn: 'Christmas masses',
    titleEn: (y) => `Christmas masses ${y} in and around Fontainebleau: times`,
    h1En: (y) => `Christmas masses ${y} in and around Fontainebleau`,
    introEn: 'Times of the Christmas Eve vigils and Christmas masses in Fontainebleau, Avon and the neighbouring villages, from the parishes’ announcements.',
    offEn: 'The parishes publish their Christmas mass times in early December: they will appear here as soon as they are published.',
    also: 'noel',
    faq: [
      ['Où trouver les horaires des messes de Noël ?', 'Les paroisses les annoncent au début de décembre. Ceux qui sont publiés sont dans la liste ci-dessus ; un horaire peut changer au dernier moment : vérifiez-le auprès de la paroisse avant de vous déplacer.'],
    ],
    faqEn: [
      ['Where can I find the Christmas mass times?', 'The parishes announce them in early December. Those published are in the list above; a time can change at the last minute: check with the parish before you go.'],
    ],
  },
  {
    // 21/11 (project lead): one page for Christmas at the three châteaux of the area. Picked by
    // venue and title (`sections`, inTheme()); each château keeps its heading, even when its
    // programme is not out yet. The section texts are ours and hold no event data.
    slug: 'noel-dans-les-chateaux',
    match: /\b(noel|feeri\w*|fetes? de fin d.annee|reveillon)\b/,
    sections: [
      {
        key: 'fontainebleau', city: 'fontainebleau', at: /chateau de fontainebleau/,
        name: 'Château de Fontainebleau', nameEn: 'Château de Fontainebleau',
        text: 'La demeure des souverains de France pendant huit siècles. Le château est fermé le mardi, le 25 décembre et le 1er janvier.',
        textEn: 'Home to the sovereigns of France for eight centuries. The château is closed on Tuesdays, on 25 December and on 1 January.',
      },
      {
        key: 'vaux', at: /vaux.le.vicomte/,
        name: 'Château de Vaux-le-Vicomte', nameEn: 'Château de Vaux-le-Vicomte',
        text: 'Le château de Nicolas Fouquet, à Maincy, près de Melun, à une vingtaine de kilomètres de Fontainebleau.',
        textEn: 'Nicolas Fouquet’s château, in Maincy near Melun, about twenty kilometres from Fontainebleau.',
      },
      {
        key: 'blandy', at: /blandy/,
        name: 'Château de Blandy-les-Tours', nameEn: 'Château de Blandy-les-Tours',
        text: 'Un château fort médiéval, propriété du Département de Seine-et-Marne, à Blandy-les-Tours.',
        textEn: 'A medieval fortified castle owned by the Seine-et-Marne département, in Blandy-les-Tours.',
      },
    ],
    name: 'Noël dans les châteaux',
    icon: '🏰', short: 'Noël dans les châteaux', shortEn: 'Christmas at the châteaux',
    title: (y) => `Noël ${y} dans les châteaux : Fontainebleau, Vaux-le-Vicomte et Blandy`,
    h1: (y) => `Noël ${y} dans les châteaux autour de Fontainebleau`,
    desc: (y) => `Noël ${y} au château de Fontainebleau, à Vaux-le-Vicomte et à Blandy-les-Tours : spectacles, concerts et décors, avec dates, horaires et tarifs.`,
    intro: 'Spectacles, concerts, décors et illuminations de Noël au château de Fontainebleau, à Vaux-le-Vicomte et au château de Blandy-les-Tours : dates, horaires et tarifs, mis à jour chaque jour à partir des sites des châteaux et de l’office de tourisme.',
    off: 'Les châteaux annoncent leur programme de Noël à l’automne : il apparaîtra ici dès sa publication.',
    nameEn: 'Christmas at the châteaux',
    titleEn: (y) => `Christmas ${y} at the châteaux: Fontainebleau, Vaux-le-Vicomte and Blandy`,
    h1En: (y) => `Christmas ${y} at the châteaux around Fontainebleau`,
    introEn: 'Christmas shows, concerts, decorations and illuminations at the Château de Fontainebleau, Vaux-le-Vicomte and the Château de Blandy-les-Tours: dates, times and prices, updated every day from the châteaux’ websites and the tourist office.',
    offEn: 'The châteaux announce their Christmas programme in the autumn: it will appear here as soon as it is published.',
    related: 'vacances-noel',
    also: ['noel', 'marches-de-noel'],
    gift: true,
    promo: ['Pour les vacances de Noël', 'For the Christmas holidays'],
    faq: [
      ['Faut-il réserver ?', 'Pour les spectacles et les grands Noëls des châteaux, souvent oui, et les séances des vacances partent vite. Le lien de l’organisateur est sur la page de chaque sortie.'],
      ['Les Noëls des châteaux sont-ils adaptés aux enfants ?', 'La plupart sont pensés pour les familles. L’âge conseillé et la durée sont indiqués sur la page de chaque sortie quand le château les publie.'],
    ],
    faqEn: [
      ['Do I need to book?', 'For the shows and the big Christmas events at the châteaux, often yes, and holiday sessions sell out quickly. The organiser’s link is on each outing’s page.'],
      ['Are the châteaux’ Christmas events suitable for children?', 'Most are designed for families. The recommended age and the length are on each outing’s page when the château publishes them.'],
    ],
  },
  {
    slug: 'brame-du-cerf',
    match: /\bbrame\b/,
    name: 'Brame du cerf',
    icon: '🦌',
    title: (y) => `Brame du cerf ${y} en forêt de Fontainebleau : sorties guidées`,
    h1: (y) => `Brame du cerf ${y} en forêt de Fontainebleau`,
    intro: 'Le brame du cerf s’écoute en forêt de Fontainebleau de la mi-septembre à la mi-octobre, surtout au crépuscule. Les sorties guidées ci-dessous permettent de l’écouter sans déranger les animaux : restez sur les chemins, en silence, sans lampe puissante.',
    off: 'La saison du brame va de la mi-septembre à la mi-octobre : les sorties guidées de l’année prochaine apparaîtront ici dès leur annonce.',
    nameEn: 'Deer rut',
    titleEn: (y) => `Deer rut ${y} in the Forest of Fontainebleau: guided outings`,
    h1En: (y) => `The deer rut ${y} in the Forest of Fontainebleau`,
    introEn: 'The stags’ bellowing can be heard in the Forest of Fontainebleau from mid-September to mid-October, mostly at dusk. The guided outings below let you listen without disturbing the animals: stay on the paths, keep quiet, and leave powerful torches at home.',
    offEn: 'The rut runs from mid-September to mid-October: next year’s guided outings will appear here as soon as they are announced.',
  },
  {
    slug: 'champignons',
    match: /\b(champignons?|mycolog\w*)\b/,
    name: 'Champignons',
    icon: '🍄', short: 'Sorties champignons', shortEn: 'Mushroom outings',
    title: (y) => `Sorties champignons ${y} en forêt de Fontainebleau`,
    h1: (y) => `Sorties champignons et mycologie ${y} autour de Fontainebleau`,
    intro: 'Sorties d’initiation, stages et expositions mycologiques en forêt de Fontainebleau et alentour. Ne consommez jamais un champignon sans l’avoir fait identifier par un pharmacien ou une société mycologique.',
    off: 'La saison des champignons est surtout l’automne : les sorties apparaîtront ici dès leur annonce.',
    nameEn: 'Mushrooms',
    titleEn: (y) => `Mushroom outings ${y} in the Forest of Fontainebleau`,
    h1En: (y) => `Mushroom and mycology outings ${y} around Fontainebleau`,
    introEn: 'Introductory walks, workshops and mycology exhibitions in the Forest of Fontainebleau and nearby. Never eat a mushroom without having it identified by a pharmacist or a mycological society.',
    offEn: 'Mushroom season is mostly the autumn: outings will appear here as soon as they are announced.',
  },
  {
    // 28/12: searched every month (« fontainebleau outdoor festival 2027 », « canicross fontainebleau »)
    // with no page of ours. Its organiser (Grand Parquet Endurance) has announced a 2027 edition but
    // neither dates nor programme: the page says so. Chronoteam, which takes the entries, ties the
    // Rocher Saint-Étienne trail and the Cani Trophy to it. Update `intro`/`faq` when they publish.
    slug: 'fontainebleau-outdoor-festival',
    match: /\b(outdoor festival|cani ?trophy|trail du rocher saint.etienne|trail des carriers)\b/,
    name: 'Fontainebleau Outdoor Festival',
    icon: '🏃', short: 'Outdoor Festival', shortEn: 'Outdoor Festival',
    cardLink: 'Fontainebleau Outdoor Festival', cardLinkEn: 'Fontainebleau Outdoor Festival',
    title: (y) => `Fontainebleau Outdoor Festival ${y} : trail, canicross, dates`,
    h1: (y) => `Fontainebleau Outdoor Festival ${y}`,
    desc: (y) => `Fontainebleau Outdoor Festival ${y} : ce qui est annoncé. Trail du Rocher Saint-Étienne et Cani Trophy à Villiers-sous-Grez, dates et inscriptions.`,
    intro: 'Trail, canicross et sport nature : le Fontainebleau Outdoor Festival est organisé par l’association Grand Parquet Endurance. Après les incendies de l’été 2026 en forêt, l’édition 2027 change de site et de parcours. Voici les courses déjà ouvertes, et ce qui reste à annoncer.',
    off: 'Aucune course annoncée pour l’instant : les prochaines dates apparaîtront ici dès leur publication par les organisateurs.',
    links: [
      ['La page officielle de l’édition 2027 (Grand Parquet Endurance)', 'https://grandparquetendurance.com/index.php/fontainebleau-outdoor-festival-2027/', 'The official page of the 2027 edition (in French)'],
      ['Inscriptions au Trail du Rocher Saint-Étienne (Chronoteam)', 'https://www.chronoteam.org/trail-du-rocher-saint-etienne-2027/', 'Entries for the Rocher Saint-Étienne trail (in French)'],
      ['Inscriptions au Cani Trophy Villiers (Chronoteam)', 'https://www.chronoteam.org/cani-trophy-villiers-2027/', 'Entries for the Cani Trophy Villiers (in French)'],
    ],
    nameEn: 'Fontainebleau Outdoor Festival',
    titleEn: (y) => `Fontainebleau Outdoor Festival ${y}: trail running, canicross, dates`,
    h1En: (y) => `Fontainebleau Outdoor Festival ${y}`,
    introEn: 'Trail running, canicross and nature sports: the Fontainebleau Outdoor Festival is organised by the Grand Parquet Endurance association. After the forest fires of summer 2026, the 2027 edition moves to a new site with new courses. Here are the races already open, and what is still to be announced.',
    offEn: 'No race announced yet: the next dates will appear here as soon as the organisers publish them.',
    faq: [
      ['Quelles sont les dates du Fontainebleau Outdoor Festival 2027 ?', 'Au 28 décembre 2026, la page officielle ne donnait encore ni dates ni programme : elle annonçait un nouveau site, de nouveaux parcours et des démarches en cours. Deux épreuves ont en revanche une date et des inscriptions ouvertes chez Chronoteam : le Trail du Rocher Saint-Étienne, le samedi 30 janvier 2027, et le Cani Trophy Villiers, les 30 et 31 janvier 2027, à Villiers-sous-Grez.'],
      ['Où faire du canicross près de Fontainebleau en 2027 ?', 'Au Cani Trophy de Villiers-sous-Grez, les 30 et 31 janvier 2027 : canicross, cani-VTT, canipédicycle et canimarche, avec des courses pour les enfants le dimanche.'],
      ['Le Trail des Carriers a-t-il encore lieu ?', 'Il est remplacé en 2027 par le Trail du Rocher Saint-Étienne, au départ de Villiers-sous-Grez : 16 km ou 10 km, et des courses pour les jeunes. Les inscriptions ferment le 22 janvier.'],
    ],
    faqEn: [
      ['When is the Fontainebleau Outdoor Festival 2027?', 'As of 28 December 2026 the official page gave neither dates nor programme: it announced a new site, new courses and paperwork under way. Two events do have a date and open entries at Chronoteam: the Rocher Saint-Étienne trail on Saturday 30 January 2027, and the Cani Trophy Villiers on 30 and 31 January 2027, in Villiers-sous-Grez.'],
      ['Where to do canicross near Fontainebleau in 2027?', 'At the Cani Trophy in Villiers-sous-Grez, on 30 and 31 January 2027: canicross, bikejoring, dog scootering and dog walking, with children’s races on the Sunday.'],
      ['Is the Trail des Carriers still on?', 'In 2027 it is replaced by the Rocher Saint-Étienne trail, starting from Villiers-sous-Grez: 16 km or 10 km, plus races for young people. Entries close on 22 January.'],
    ],
  },
  {
    slug: 'halloween',
    match: /\bhalloween\b/,
    name: 'Halloween',
    icon: '🎃',
    // Worded as the search is typed (item 81): "que faire à fontainebleau pour halloween".
    title: (y) => `Que faire à Fontainebleau pour Halloween ${y} ? Sorties et animations`,
    h1: (y) => `Que faire pour Halloween ${y} autour de Fontainebleau ?`,
    intro: 'Jeux de piste, soirées en médiathèque, murder parties dans les châteaux et animations pour enfants : toutes les sorties d’Halloween à Fontainebleau et dans les communes voisines, mises à jour chaque jour.',
    off: 'Les animations d’Halloween sont annoncées en début d’automne : elles apparaîtront ici dès leur publication.',
    nameEn: 'Halloween',
    titleEn: (y) => `What to do in Fontainebleau for Halloween ${y}? Outings and events`,
    h1En: (y) => `What to do for Halloween ${y} around Fontainebleau?`,
    introEn: 'Treasure hunts, evenings at the libraries, murder mystery parties in the châteaux and activities for children: every Halloween outing in Fontainebleau and the neighbouring towns, updated every day.',
    offEn: 'Halloween events are announced in early autumn: they will appear here as soon as they are published.',
    faqEn: [
      ['Where to celebrate Halloween with children around Fontainebleau?', 'Treasure hunts, workshops and activities at the libraries and châteaux suit children best. Check the recommended age on each outing’s page: some evenings, such as murder mystery parties, are for adults.'],
      ['When do the Halloween events take place?', 'Mostly in the last week of October and on the evening of the 31st. Some evenings start as early as mid-October. Halloween falls during the Toussaint school holidays: more ideas are on the holidays page.'],
    ],
    related: 'vacances-toussaint',
    faq: [
      ['Où fêter Halloween avec des enfants autour de Fontainebleau ?', 'Les jeux de piste, ateliers et animations des médiathèques et des châteaux sont les sorties les plus adaptées aux enfants. Vérifiez l’âge conseillé sur la page de chaque sortie : certaines soirées, comme les murder parties, s’adressent aux adultes.'],
      ['Quand ont lieu les animations d’Halloween ?', 'Surtout la dernière semaine d’octobre et le soir du 31. Certaines soirées commencent dès la mi-octobre. Halloween tombe pendant les vacances de la Toussaint : d’autres idées de sorties sont sur la page des vacances.'],
    ],
  },
  {
    // 24/11 (project lead): « il y a beaucoup de concerts à Fontainebleau… les principaux, pour
    // qu'on ne les rate pas ». The rule of what is published lives in scripts/concerts.js (bars'
    // usual nights never are); this page gathers what passed, Fontainebleau first. Not seasonal
    // (`evergreen`): never a home tile, a « En ce moment » chip or a boost in the home picks.
    slug: 'concerts',
    match: /\b(concerts?|recitals?|jazz|chorales?|orchestres?|quatuors?|operas?|vepres|gospel|requiem|oratorio|symphoni\w*|philharmoni\w*|musique de chambre|big band|fanfares?|chants? de noel)\b/,
    not: /\b(ateliers?|stages?|conferences?|salons?|cours|chorale participative)\b/,
    evergreen: true,
    name: 'Concerts',
    icon: '🎵',
    cardLink: 'Tous les concerts', cardLinkEn: 'All concerts',
    title: () => 'Concerts à Fontainebleau et alentour : les prochaines dates',
    h1: () => 'Concerts à Fontainebleau et alentour',
    here: 'fontainebleau',
    intro: 'Les concerts du Théâtre municipal, du château, des églises, du conservatoire et des salles de Fontainebleau et des communes voisines, mis à jour chaque jour. Ceux des bars y sont quand une source que nous lisons les annonce ; les soirées habituelles (jam, karaoké, soirée DJ) n’y figurent pas.',
    off: 'Aucun concert annoncé pour l’instant : les prochaines dates apparaîtront ici dès leur publication.',
    nameEn: 'Concerts',
    titleEn: () => 'Concerts in and around Fontainebleau: upcoming dates',
    h1En: () => 'Concerts in and around Fontainebleau',
    introEn: 'Concerts at the municipal theatre, the château, the churches, the conservatoire and the halls of Fontainebleau and the neighbouring towns, updated every day. Bar gigs are listed when a source we read announces them; regular nights (jams, karaoke, DJ nights) are not.',
    offEn: 'No concert announced yet: the next dates will appear here as soon as they are published.',
    faq: [
      ['Où écouter un concert à Fontainebleau ?', 'Au Théâtre municipal, au château (salle de Bal, chapelle, cour Ovale), à l’église Saint-Louis, au conservatoire et à l’Âne Vert Théâtre ; autour, à la salle de spectacle d’Avon et dans les grandes salles de Melun et de Dammarie-les-Lys. Chaque date est dans la liste ci-dessus.'],
      ['Pourquoi tous les concerts des bars ne sont-ils pas là ?', 'Nous ne publions que ce qu’une source que nous lisons annonce, avec une date précise : la Ville, l’office de tourisme, les organisateurs, la billetterie. Les soirées qui reviennent chaque semaine dans un bar se suivent mieux sur ses propres pages.'],
    ],
    faqEn: [
      ['Where to hear a concert in Fontainebleau?', 'At the municipal theatre, the château (ballroom, chapel, Oval Court), the church of Saint-Louis, the conservatoire and the Âne Vert Théâtre; nearby, at the Avon concert hall and the large halls of Melun and Dammarie-les-Lys. Every date is in the list above.'],
      ['Why are not all bar gigs listed?', 'We only publish what a source we read announces, with a precise date: the town, the tourist office, the organisers, the box office. A bar’s weekly nights are best followed on its own pages.'],
    ],
  },
  {
    // 21/12 (project lead: « je veux que Google amène des joueurs vers le jeu », searches « que faire
    // avec des enfants à Fontainebleau », « jeu de piste Fontainebleau »). The family outings of the
    // coming weeks (the FAMILY rule of the holiday pages, not for 12 and over), and what children can
    // do at any time: the treasure-hunt game (/jeu/) first, the forest animals game, the guides.
    // Evergreen like the concerts: never a home tile nor a « En ce moment » chip.
    slug: 'en-famille',
    match: FAMILY,
    // Grown-up outings the FAMILY words catch (« apéro-contes » at a hotel bar, a photo course called « magie de la forêt »).
    not: /\b(apero\w*|aperitif\w*|stages? photo\w*)\b/,
    kids: true,
    evergreen: true,
    name: 'En famille',
    icon: '🧒',
    cardLink: 'Sorties en famille', cardLinkEn: 'Family outings',
    title: () => 'Que faire avec des enfants à Fontainebleau ? Sorties en famille',
    h1: () => 'Que faire avec des enfants à Fontainebleau ?',
    here: 'fontainebleau',
    desc: () => 'Sorties pour les enfants à Fontainebleau et alentour, mises à jour chaque jour : spectacles, ateliers, contes, et un jeu de piste gratuit.',
    intro: 'Les spectacles, ateliers, contes et animations pour les enfants des semaines à venir à Fontainebleau et dans les communes voisines, mis à jour chaque jour. Et à toute heure : un jeu de piste gratuit dans la ville, au château et en forêt, le jeu des animaux de la forêt et des balades en famille.',
    off: 'Aucune sortie pour les enfants annoncée pour l’instant : les prochaines dates apparaîtront ici dès leur publication. Le jeu de piste et les balades, eux, se font toute l’année.',
    nameEn: 'Family outings',
    titleEn: () => 'What to do with children in Fontainebleau? Family outings',
    h1En: () => 'What to do with children in Fontainebleau?',
    introEn: 'Shows, workshops, storytelling and activities for children in the coming weeks in Fontainebleau and the neighbouring towns, updated every day. And at any time: a free treasure hunt in the town, the château grounds and the forest, the forest animals game and family walks.',
    offEn: 'No outing for children announced yet: the next dates will appear here as soon as they are published. The treasure hunt and the walks are there all year round.',
    faq: [
      ['Y a-t-il un jeu de piste gratuit à Fontainebleau ?', 'Oui : Fontainebleau Live Collection, sur téléphone, sans inscription. Trois quêtes à pied (le centre-ville et Barbizon en 2 h 30, la forêt en 3 h) et 40 lieux à collectionner sur place, avec leur histoire. Il se joue aussi en groupe, un téléphone par équipe.'],
      ['Que faire avec des enfants quand il pleut ?', 'Le château de Fontainebleau (fermé le mardi), les musées et les expositions, les spectacles et les ateliers listés sur cette page.'],
      ['Où faire de l’escalade avec des enfants ?', 'Les circuits blancs et jaunes des sites de bloc sont faits pour les enfants : Bas Cuvier, Rocher Canon, la Canche aux Merciers, le Cul de Chien, l’Éléphant à Larchant. Ce sont aussi les cinq sites de la série « 5 Must Climb, en famille » du jeu.'],
      ['Le programme est-il à jour ?', 'La page est reconstruite chaque jour à partir des annonces des communes, de l’office de tourisme, d’OpenAgenda et des sites des organisateurs. Pour les horaires et les réservations, le lien de l’organisateur est sur la page de chaque sortie.'],
    ],
    faqEn: [
      ['Is there a free treasure hunt in Fontainebleau?', 'Yes: Fontainebleau Live Collection, on your phone, no sign-up. Three quests on foot (the town centre and Barbizon in 2 h 30, the forest in 3 h) and 40 places to collect on site, with their story. It can also be played as a group, one phone per team.'],
      ['What to do with children when it rains?', 'The Château de Fontainebleau (closed on Tuesdays), the museums and exhibitions, the shows and workshops listed on this page.'],
      ['Where to go bouldering with children?', 'The white and yellow circuits of the bouldering sites are made for children: Bas Cuvier, Rocher Canon, the Canche aux Merciers, the Cul de Chien, the Éléphant at Larchant. They are also the five sites of the game’s « 5 Must Climb, for families » series.'],
      ['Is the programme up to date?', 'The page is rebuilt every day from the announcements of the towns, the tourist office, OpenAgenda and the organisers’ websites. For times and bookings, the organiser’s link is on each outing’s page.'],
    ],
  },
];

// ─── School holidays (item 81) ───
// Hubs chosen by DATE, not by title: "que faire pendant les vacances de la Toussaint" asks for
// everything on during the holidays. Same rule as the themes: the address is kept from one year
// to the next and the page is never deleted. Add the next year's dates to `periods` when the
// Education ministry publishes them; once the last period is over, the page says so.
// Family ideas are picked on the TITLE only, like the themes: ageMin/ageMax cannot do it (every
// event in the window is "0-99" on 04/10), and a description mentioning children proves nothing.
const FAMILY_MAX = 8;

const HOLIDAYS = [
  {
    slug: 'vacances-toussaint',
    ideas: 'balades en forêt, spectacles, ateliers, Halloween',   // in the snippet Google shows
    name: 'Vacances de la Toussaint',
    // Same dates for every zone at Toussaint.
    periods: [{ from: '2026-10-17', to: '2026-11-02' }],
    title: (y) => `Que faire pendant les vacances de la Toussaint ${y} autour de Fontainebleau ?`,
    intro: 'Balades guidées en forêt, sorties champignons, spectacles, ateliers, visites des châteaux et animations d’Halloween : toutes les sorties des vacances à Fontainebleau et dans les communes voisines, jour par jour.',
    off: (y) => `Les vacances de la Toussaint ${y} sont terminées. Le programme des prochaines vacances de la Toussaint apparaîtra ici dès la fin de l’été.`,
    nameEn: 'Toussaint school holidays',
    titleEn: (y) => `What to do during the Toussaint school holidays ${y} around Fontainebleau?`,
    introEn: 'Guided forest walks, mushroom outings, shows, workshops, château visits and Halloween events: every outing of the holidays in Fontainebleau and the neighbouring towns, day by day.',
    offEn: (y) => `The Toussaint school holidays ${y} are over. The programme for next year’s Toussaint holidays will appear here from the end of the summer.`,
    faqEn: [
      ['What to do with children during the Toussaint holidays?', 'Storytelling walks, treasure hunts, shows and the Halloween events at the end of October. In the Forest of Fontainebleau, autumn is the season for guided mushroom outings, and the white and yellow bouldering circuits are made for children.'],
      ['What to do if it rains?', 'The Château de Fontainebleau (closed on Tuesdays), the museums and exhibitions listed below, shows and concerts.'],
      ['Is the programme up to date?', 'The page is rebuilt every day from the announcements of the towns, the tourist office, OpenAgenda and the organisers’ websites. For times and bookings, the organiser’s link is on each outing’s page.'],
    ],
    faq: [
      ['Que faire avec des enfants pendant les vacances de la Toussaint ?', 'Les promenades contées, jeux de piste, spectacles et animations d’Halloween de la fin octobre. En forêt de Fontainebleau, l’automne est la saison des sorties champignons guidées, et les circuits d’escalade de bloc blancs et jaunes sont faits pour les enfants.'],
      ['Que faire s’il pleut ?', 'Le château de Fontainebleau (fermé le mardi), les musées et les expositions listés plus bas, les spectacles et les concerts.'],
      ['Le programme est-il à jour ?', 'La page est reconstruite chaque jour à partir des annonces des communes, de l’office de tourisme, d’OpenAgenda et des sites des organisateurs. Pour les horaires et les réservations, le lien de l’organisateur est sur la page de chaque sortie.'],
    ],
  },
  {
    // Added 17/11 (item 81). Dates by DATE, not title: it does not repeat /sorties/noel/, which
    // gathers what says "Noël" whenever it happens; this one is everything on during the holidays.
    slug: 'vacances-noel',
    ideas: 'marchés de Noël, spectacles, châteaux, ateliers pour enfants',   // in the snippet Google shows
    name: 'Vacances de Noël',
    // Same dates for every zone at Christmas: from Saturday 19/12/2026, back to school 04/01/2027.
    periods: [{ from: '2026-12-19', to: '2027-01-04' }],
    title: (y) => `Que faire pendant les vacances de Noël ${y} autour de Fontainebleau ?`,
    intro: 'Marchés de Noël, spectacles et concerts des fêtes, visites des châteaux, balades en forêt et animations pour les enfants : toutes les sorties des vacances à Fontainebleau et dans les communes voisines, jour par jour.',
    off: (y) => `Les vacances de Noël ${y} sont terminées. Le programme des prochaines vacances de Noël apparaîtra ici dès l’automne.`,
    nameEn: 'Christmas school holidays',
    titleEn: (y) => `What to do during the Christmas school holidays ${y} around Fontainebleau?`,
    introEn: 'Christmas markets, festive shows and concerts, château visits, forest walks and activities for children: every outing of the holidays in Fontainebleau and the neighbouring towns, day by day.',
    offEn: (y) => `The Christmas school holidays ${y} are over. The programme for next year’s Christmas holidays will appear here from the autumn.`,
    faqEn: [
      ['What to do with children during the Christmas holidays?', 'Shows, workshops and storytelling sessions, the Christmas markets and the events at the châteaux. The family ideas below are picked from the programme of the holidays.'],
      ['What is open on 25 December and 1 January?', 'Little: the Château de Fontainebleau is closed on those two days, as it is every Tuesday. Check each outing’s dates on its page before you go.'],
      ['Is the programme up to date?', 'The page is rebuilt every day from the announcements of the towns, the tourist office, OpenAgenda and the organisers’ websites. For times and bookings, the organiser’s link is on each outing’s page.'],
    ],
    faq: [
      ['Que faire avec des enfants pendant les vacances de Noël ?', 'Les spectacles, ateliers et contes, les marchés de Noël et les animations des châteaux. Les idées de sorties en famille ci-dessous sont choisies dans le programme des vacances.'],
      ['Qu’est-ce qui est ouvert le 25 décembre et le 1er janvier ?', 'Peu de choses : le château de Fontainebleau est fermé ces deux jours-là, comme chaque mardi. Vérifiez les dates de chaque sortie sur sa page avant de vous déplacer.'],
      ['Le programme est-il à jour ?', 'La page est reconstruite chaque jour à partir des annonces des communes, de l’office de tourisme, d’OpenAgenda et des sites des organisateurs. Pour les horaires et les réservations, le lien de l’organisateur est sur la page de chaque sortie.'],
    ],
  },
  {
    // Added 21/12 (project lead's dates). Fontainebleau is in zone C (académie de Créteil): from
    // Saturday 06/02/2027, back to school Monday 22/02/2027.
    slug: 'vacances-hiver',
    ideas: 'spectacles, ateliers, expositions, balades en forêt',   // in the snippet Google shows
    name: 'Vacances d’hiver',
    periods: [{ from: '2027-02-06', to: '2027-02-22' }],
    title: (y) => `Que faire pendant les vacances d’hiver ${y} autour de Fontainebleau ?`,
    intro: 'Spectacles, ateliers pour les enfants, expositions, visites des châteaux et balades en forêt : toutes les sorties des vacances d’hiver (zone C) à Fontainebleau et dans les communes voisines, jour par jour.',
    off: (y) => `Les vacances d’hiver ${y} sont terminées. Le programme des prochaines vacances d’hiver apparaîtra ici dès le mois de janvier.`,
    nameEn: 'Winter school holidays',
    titleEn: (y) => `What to do during the winter school holidays ${y} around Fontainebleau?`,
    introEn: 'Shows, workshops for children, exhibitions, château visits and forest walks: every outing of the winter holidays (zone C) in Fontainebleau and the neighbouring towns, day by day.',
    offEn: (y) => `The winter school holidays ${y} are over. The programme for next year’s winter holidays will appear here from January.`,
    faqEn: [
      ['When are the winter holidays in Fontainebleau?', 'Fontainebleau is in zone C (académie de Créteil): in 2027, from Saturday 6 February to Sunday 21 February, back to school on Monday 22 February.'],
      ['What to do if it rains?', 'The Château de Fontainebleau (closed on Tuesdays), the museums and exhibitions listed below, shows and concerts.'],
      ['Is the programme up to date?', 'The page is rebuilt every day from the announcements of the towns, the tourist office, OpenAgenda and the organisers’ websites. For times and bookings, the organiser’s link is on each outing’s page.'],
    ],
    faq: [
      ['Quand sont les vacances d’hiver à Fontainebleau ?', 'Fontainebleau est en zone C (académie de Créteil) : en 2027, du samedi 6 au dimanche 21 février, reprise des cours le lundi 22 février.'],
      ['Que faire s’il pleut ?', 'Le château de Fontainebleau (fermé le mardi), les musées et les expositions listés plus bas, les spectacles et les concerts.'],
      ['Le programme est-il à jour ?', 'La page est reconstruite chaque jour à partir des annonces des communes, de l’office de tourisme, d’OpenAgenda et des sites des organisateurs. Pour les horaires et les réservations, le lien de l’organisateur est sur la page de chaque sortie.'],
    ],
  },
];

/** The period on show: the first one not over yet, else the last one (and `over` is true). */
function holidayPeriod(h, today) {
  const next = h.periods.find((p) => p.to >= today);
  return next ? { ...next, over: false } : { ...h.periods[h.periods.length - 1], over: true };
}

const themeKey = (s) => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
// A theme picks its events by title (`match`), or, when it has `sections`, by venue AND title:
// « Noël dans les châteaux » is a Christmas title at one of the three châteaux.
const sectionOf = (t, e) => (t.sections || []).find((s) => s.at.test(themeKey(`${e.locationName || ''} ${e.title}`)) && (!s.city || s.city === e.citySlug));
const inTheme = (t, e) => t.match.test(themeKey(e.title)) && !(t.not && t.not.test(themeKey(e.title))) && (!t.sections || Boolean(sectionOf(t, e)))
  && !(t.kids && Number(e.ageMin) >= 12);
const themesOf = (e) => THEMES.filter((t) => inTheme(t, e));

// Our own questions and answers, no event data in them: durable text, so a hub with two events
// in it is not a thin page.
const faqHtml = (faq, faqEn = []) => (faq && faq.length
  ? `<h2${en('Frequently asked questions')}>Questions fréquentes</h2>\n${faq.map(([q, a], i) => {
    const [qEn, aEn] = faqEn[i] || [];
    return `<h3${qEn ? en(esc(qEn)) : ''}>${esc(q)}</h3>\n<p${aEn ? en(esc(aEn)) : ''}>${esc(a)}</p>`;
  }).join('\n')}\n`
  : '');

/**
 * The list of a theme page. With `here` (a commune slug), that town's own dates come first under
 * their own heading: someone typing « marché de noël fontainebleau » wants Fontainebleau's
 * market, then the others. Computed from the events, so it is never out of date.
 */
function hereList(t, events, today) {
  const list = (xs) => `<ul class="list">${xs.map(eventItem).join('')}</ul>`;
  const town = t.here && events.find((e) => e.citySlug === t.here);
  if (!town) return list(events);
  const mine = events.filter((e) => e.citySlug === t.here);
  const rest = events.filter((e) => e.citySlug !== t.here);
  const groups = t.lead ? townGroups(t, events) : [];
  const grouped = new Set(groups.flatMap((g) => g.events));
  const loose = mine.filter((e) => !grouped.has(e));
  const head = groups.length
    ? `<div class="sheet lead">${groups.map(groupHtml).join('\n')}</div>\n${loose.length ? list(loose) : ''}`
    : list(mine);
  const around = !rest.length ? ''
    : t.weekends ? `\n<h2${en(`Around ${esc(town.city)}, weekend by weekend`)}>Autour de ${esc(town.city)}, week-end par week-end</h2>\n${weekendList(rest, today)}`
      : `\n<h2${en(`Around ${esc(town.city)}`)}>Autour de ${esc(town.city)}</h2>\n${list(rest)}`;
  return `<h2${en(`In ${esc(town.city)}`)}>À ${esc(town.city)}</h2>\n${head}${around}`;
}

/** One heading per section (château), always shown: an empty one says its programme is not out. */
function sectionList(t, events) {
  return t.sections.map((s) => {
    const mine = events.filter((e) => sectionOf(t, e) === s);
    return `<h2${en(esc(s.nameEn))}>${esc(s.name)}</h2>
<p class="note"${en(esc(s.textEn))}>${esc(s.text)}</p>
${mine.length ? `<div class="sheet lead">${mine.map((e) => groupHtml({ e, start: e.startDate, end: e.endDate || e.startDate, schedule: e.schedule || '', price: e.price || '' }).replace('<span' + en('Entry:') + '>Entrée :</span>', `<span${en('Price:')}>Tarif :</span>`)).join('\n')}</div>` : `<p${en('Its Christmas programme is not published yet: it will appear here as soon as it is announced.')}>Son programme de Noël n’est pas encore publié : il apparaîtra ici dès son annonce.</p>`}`;
  }).join('\n');
}

// ─── Item 106 (21/11): the answer to « marché de noël fontainebleau 2026 » goes first ───
// The search asks one thing: when and where is the town's market. Built from CONFIRMED fiches only
// (a source read — never Gemini alone), grouped by organiser link, so the office's one page for
// the 11, 12 and 13 reads as one market even before the scan folds the three fiches. No confirmed
// fiche: the page keeps its plain list, nothing is said that the data does not hold.
function townGroups(t, events) {
  const byKey = new Map();
  for (const e of events) {
    if (e.citySlug !== t.here || !e.source) continue;
    const key = safeUrl(e.url) || e.id;
    if (!byKey.has(key)) byKey.set(key, []);
    byKey.get(key).push(e);
  }
  return [...byKey.values()].map((xs) => {
    xs.sort((a, b) => a.startDate.localeCompare(b.startDate));
    return {
      e: xs[0],
      events: xs,
      start: xs[0].startDate,
      end: xs.map((x) => x.endDate || x.startDate).sort().pop(),
      schedule: (xs.find((x) => x.schedule) || {}).schedule || '',
      price: (xs.find((x) => x.price) || {}).price || '',
    };
  }).sort((a, b) => a.start.localeCompare(b.start));
}

// "du vendredi 11 au dimanche 13 décembre 2026"; `short` drops the weekdays (meta description).
function spanFr(s, e, short = false) {
  const parts = (iso) => { const [wd, d, m] = dayName(iso).split(' '); return { wd, d, m }; };
  const a = parts(s);
  const b = parts(e);
  const y = e.slice(0, 4);
  const day = (p) => (short ? p.d : `${p.wd} ${p.d}`);
  if (s === e) return `le ${day(a)} ${a.m} ${y}`;
  if (s.slice(0, 4) !== y) return `du ${day(a)} ${a.m} ${s.slice(0, 4)} au ${day(b)} ${b.m} ${y}`;
  return a.m === b.m ? `du ${day(a)} au ${day(b)} ${b.m} ${y}` : `du ${day(a)} ${a.m} au ${day(b)} ${b.m} ${y}`;
}
const spanEn = (s, e) => (s === e ? `on ${enDay(s)} ${e.slice(0, 4)}` : `from ${enDay(s)} to ${enDay(e)} ${e.slice(0, 4)}`);
const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);

function groupHtml(g) {
  const where = place(g.e);
  return `<p><b><a href="${esc(g.e.pagePath)}">${esc(g.e.title)}</a></b><br>
<span${en(esc(cap(spanEn(g.start, g.end))))}>${esc(cap(spanFr(g.start, g.end)))}</span> · ${esc(where)}${g.schedule ? `<br><span${en('Opening hours:')}>Horaires :</span> ${esc(g.schedule)}` : ''}${g.price ? `<br><span${en('Entry:')}>Entrée :</span> ${esc(g.price)}` : ''}</p>`;
}

/**
 * The weekends an event is on: the Saturday of each Friday-to-Sunday it touches. Most markets
 * are a weekend thing, and « marché de noël ce week-end » is how they are searched. An event on
 * weekdays only goes under « En semaine »; one of more than three weeks once, under « Tout le mois ».
 */
const LONG_DAYS = 21;
function weekendsOf(e) {
  const end = e.endDate || e.startDate;
  if ((Date.parse(end) - Date.parse(e.startDate)) / 86400000 > LONG_DAYS) return ['long'];
  const out = new Set();
  for (let d = e.startDate; d <= end; d = addDays(d, 1)) {
    const dow = new Date(`${d}T00:00:00Z`).getUTCDay();
    if (dow === 5) out.add(addDays(d, 1));
    else if (dow === 6) out.add(d);
    else if (dow === 0) out.add(addDays(d, -1));
  }
  return out.size ? [...out] : ['week'];
}

function weekendLabel(sat) {
  const sun = addDays(sat, 1);
  const day = (iso) => (Number(iso.slice(8)) === 1 ? '1er' : String(Number(iso.slice(8))));
  const month = (iso) => frDate(iso).split(' ')[2];   // "samedi 5 décembre 2026" → "décembre"
  const same = sat.slice(5, 7) === sun.slice(5, 7);
  const fr = same ? `${day(sat)}-${day(sun)} ${month(sun)}` : `${day(sat)} ${month(sat)} au ${day(sun)} ${month(sun)}`;
  const enTxt = same ? `${Number(sat.slice(8))}-${enDM(sun)}` : `${enDM(sat)} to ${enDM(sun)}`;
  return { fr: `Week-end du ${fr}`, en: `Weekend of ${enTxt}` };
}

/** Buckets in date order, weekends already over left out. */
function weekendBuckets(events, today) {
  const { sat: thisSat } = weekendOf(today);
  const buckets = new Map();
  for (const e of events) {
    for (const k of weekendsOf(e)) {
      if (k !== 'long' && k !== 'week' && k < thisSat) continue;
      if (!buckets.has(k)) buckets.set(k, []);
      buckets.get(k).push(e);
    }
  }
  const order = (k) => (k === 'long' ? '0' : k === 'week' ? '~' : k);
  return [...buckets.entries()].sort((a, b) => (order(a[0]) < order(b[0]) ? -1 : order(a[0]) > order(b[0]) ? 1 : 0))
    .map(([k, xs]) => [k, xs.sort((a, b) => a.startDate.localeCompare(b.startDate) || a.city.localeCompare(b.city, 'fr'))]);
}

function weekendList(events, today) {
  const { sat: thisSat } = weekendOf(today);
  return weekendBuckets(events, today).map(([k, xs]) => {
    let h;
    if (k === 'long') h = { fr: 'Pendant plusieurs semaines', en: 'For several weeks' };
    else if (k === 'week') h = { fr: 'En semaine', en: 'On weekdays' };
    else {
      h = weekendLabel(k);
      if (k === thisSat) h = { fr: `${h.fr} (ce week-end)`, en: `${h.en} (this weekend)` };
    }
    return `<h3${en(esc(h.en))}>${esc(h.fr)}</h3>\n<ul class="list">${xs.map(eventItem).join('')}</ul>`;
  }).join('\n');
}

/** Names joined the French way: « Avon, Thomery et Ury ». */
const andFr = (xs) => (xs.length < 2 ? xs.join('') : `${xs.slice(0, -1).join(', ')} et ${xs[xs.length - 1]}`);
const andEn = (xs) => (xs.length < 2 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}`);

/**
 * Two questions answered from the data, put before the theme's own (item 106, 21/11): the date of
 * the town's market (confirmed fiches only, as above) and the markets of the next weekend that has
 * some. Rebuilt every day like the rest of the page, so the answer is never last week's.
 */
function leadFaq(t, events, today) {
  const fr = [];
  const enQ = [];
  const town = events.find((e) => e.citySlug === t.here);
  const groups = townGroups(t, events);
  const main = groups.find((g) => t.lead.test(themeKey(g.e.title)));
  if (town && main) {
    const y = main.end.slice(0, 4);
    const more = groups.filter((g) => g !== main);
    const bits = [`${cap(spanFr(main.start, main.end))}, ${place(main.e)}.`];
    const bitsEn = [`${cap(spanEn(main.start, main.end))}, ${place(main.e)}.`];
    if (main.schedule) { bits.push(`Horaires : ${main.schedule}.`); bitsEn.push(`Opening hours (in French): ${main.schedule}.`); }
    if (main.price) { bits.push(`Entrée : ${main.price.replace(/\.$/, '').replace(/^\p{Lu}/u, (c) => c.toLowerCase())}.`); bitsEn.push(`Entry (in French): ${main.price.replace(/\.$/, '')}.`); }
    for (const g of more) {
      bits.push(`À voir aussi à ${town.city} : ${g.e.title}, ${spanFr(g.start, g.end)}.`);
      bitsEn.push(`Also in ${town.city}: ${g.e.title}, ${spanEn(g.start, g.end)}.`);
    }
    fr.push([`Quand a lieu le marché de Noël de ${town.city} en ${y} ?`, bits.join(' ')]);
    enQ.push([`When is the ${town.city} Christmas market in ${y}?`, bitsEn.join(' ')]);
  }
  const next = weekendBuckets(events, today).find(([k]) => k !== 'long' && k !== 'week');
  if (next) {
    const [sat, xs] = next;
    const cities = [...new Set(xs.map((e) => e.city))];
    const { sat: thisSat } = weekendOf(today);
    const label = weekendLabel(sat);
    const when = sat === thisSat ? `Ce week-end (${label.fr.replace(/^Week-end du /, '')})` : `Le prochain week-end de marchés, le ${label.fr.replace(/^Week-end du /, '')}`;
    const whenEn = sat === thisSat ? `This weekend (${label.en.replace(/^Weekend of /, '')})` : `The next weekend with markets, ${label.en.replace(/^Weekend of /, '')}`;
    fr.push([`Quels marchés de Noël ce week-end autour de ${town ? town.city : 'Fontainebleau'} ?`, `${when} : ${andFr(cities)}. Les autres week-ends sont dans la liste ci-dessus.`]);
    enQ.push([`Which Christmas markets are on this weekend around ${town ? town.city : 'Fontainebleau'}?`, `${whenEn}: ${andEn(cities)}. The other weekends are in the list above.`]);
  }
  return { fr, en: enQ };
}

// `allEvents`: the whole agenda, for the link to the gift page (giftShows), not the theme's list.
const THEME_CAROUSEL_DAYS = 42;

function themePage(t, events, today, allEvents = []) {
  // The year of the season on show: the first event's, or this year when there is none yet.
  const year = (events[0] ? events[0].startDate : today).slice(0, 4);
  const n = events.length;
  const related = t.related && HOLIDAYS.find((h) => h.slug === t.related);
  const relYear = related ? holidayPeriod(related, today).from.slice(0, 4) : '';
  const also = [].concat(t.also || []).map((s) => THEMES.find((x) => x.slug === s)).filter(Boolean);
  const strip = carouselHtml(carouselPicks(events.filter((e) => e.startDate <= addDays(today, THEME_CAROUSEL_DAYS)), null, { max: 6, perCat: Infinity }), { id: 'a-ne-pas-manquer', h: 'À ne pas manquer', hEn: 'Don’t miss', track: t.slug });
  const lead = t.lead && n ? leadFaq(t, events, today) : { fr: [], en: [] };
  // The snippet Google shows under the title: the town's market first, when a fiche confirms it.
  const main = t.lead && n ? townGroups(t, events).find((g) => t.lead.test(themeKey(g.e.title))) : null;
  const others = main ? new Set(events.filter((e) => e.citySlug !== t.here).map((e) => e.citySlug)).size : 0;
  const description = main
    ? `${main.e.title} ${spanFr(main.start, main.end, true)}. ${others ? `Et des ${t.leadOthers} dans ${others} autre${others > 1 ? 's' : ''} commune${others > 1 ? 's' : ''}, week-end par week-end.` : 'Dates, horaires et lieux.'}`
    : t.desc && n ? t.desc(year) : (n ? `${n} date${n > 1 ? 's' : ''} à venir. ${t.intro}` : t.intro);
  const body = `<nav class="crumbs"><a href="/"${en('Home')}>Accueil</a> › <a href="/${THEMES_DIR}/"${en('Seasonal outings')}>Sorties de saison</a></nav>
<h1${en(esc(t.h1En(year)))}>${esc(t.h1(year))}</h1>
<p${en(esc(t.introEn))}>${esc(t.intro)}</p>
${t.kids ? `${gamePromo()}\n${kidsPromo()}\n` : ''}${strip}${n ? `<p class="note"${en(`${enPl(n, 'upcoming date')}, soonest first.`)}>${n} date${n > 1 ? 's' : ''} à venir, de la plus proche à la plus lointaine.</p>
${t.sections ? sectionList(t, events) : hereList(t, events, today)}` : `<p${en(esc(t.offEn))}>${esc(t.off)}</p>`}
${t.links ? `<h2${en('Official pages')}>Pages officielles</h2>
<ul>${t.links.map(([label, url, labelEn]) => `<li><a href="${esc(url)}" rel="noopener" target="_blank"${en(esc(labelEn))}>${esc(label)}</a></li>`).join('')}</ul>
` : ''}${t.gift && giftSeason(today) && giftShows(allEvents, today).length ? `<p><a href="/${THEMES_DIR}/${GIFT_SLUG}/"${en(`🎁 Christmas gift ideas ${giftYear(today)}: shows to give`)}>🎁 Idées de cadeaux de Noël ${giftYear(today)} : des spectacles à offrir</a></p>\n` : ''}${also.map((a) => `<p><a href="/${THEMES_DIR}/${a.slug}/"${en(esc(a.h1En(year).endsWith('?') ? `${a.h1En(year)} All dates` : `${a.h1En(year)}: all dates`))}>${esc(allDates(a.h1(year)))}</a></p>\n`).join('')}${related ? `<p><a href="/${THEMES_DIR}/${related.slug}/"${en(`${esc(related.nameEn)} ${relYear}: all outings`)}>${esc(related.name)} ${relYear} : toutes les sorties</a></p>\n` : ''}${faqHtml([...lead.fr, ...(t.faq || [])], [...lead.en, ...(t.faqEn || [])])}
${t.kids ? guidesPromo(GUIDES, ['Les balades en famille', 'Family walks']).replace(kidsPromo(), '').replace(gamePromo(), '') : ''}${t.promo ? `<p class="av-link"><a href="/${AVENT_DIR}/"${en(`🎄 The forest Advent calendar ${year}: one door a day for the children`)}>🎄 Le calendrier de l’Avent ${year} de la forêt : une case par jour pour les enfants</a></p>
${guidesPromo(GUIDES, t.promo)}
` : ''}<div class="actions"><a class="btn alt" href="/"${en('Full agenda on the map')}>Tout l’agenda sur la carte</a> <a class="btn alt" href="/${WEEKEND_DIR}/"${en('This weekend')}>Ce week-end</a></div>${strip ? `\n<script>\n${CAROUSEL_SCRIPT}\n</script>` : ''}`;
  return layout({
    title: `${t.title(year)} | Fontainebleau Live`,
    description: truncate(description, 155),
    canonical: `${SITE_URL}/${THEMES_DIR}/${t.slug}/`,
    body,
    titleEn: `${t.titleEn(year)} | Fontainebleau Live`,
  }).replace('</style>', `${t.faq ? `${FAQ_STYLE}\n` : ''}${t.promo || t.kids ? `${PROMO_STYLE}\n` : ''}${strip ? `${CAROUSEL_STYLE}\n` : ''}</style>`);
}

// ───────────────────────────── This weekend (item 74.3) ─────────────────────────────
//
// "Que faire à Fontainebleau ce week-end" comes back every week, and it is the link a Facebook
// post wants. Rebuilt with the other pages every day: Monday to Saturday it shows the coming
// Saturday and Sunday, on Sunday what is left of the day. Long exhibitions (over FEED_MAX_DAYS)
// are open that weekend too, but listed apart: fifteen of them would bury the outings.

const WEEKEND_DIR = 'ce-week-end';

function addDays(iso, n) {
  const [y, m, d] = iso.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
}

/** { sat, sun } of the weekend on show for `today` (Paris date, YYYY-MM-DD). */
function weekendOf(today) {
  const dow = new Date(`${today}T00:00:00Z`).getUTCDay();
  if (dow === 0) return { sat: addDays(today, -1), sun: today };
  const sat = addDays(today, 6 - dow);
  return { sat, sun: addDays(sat, 1) };
}

const first = (s) => s.replace(/(^|\D)1 (?=\p{L})/gu, '$11er ');
const dayName = (iso) => first(frDate(iso).replace(/ \d{4}$/, ''));
// "La Solle, Fontainebleau" needs no second "Fontainebleau".
const place = (e) => (e.locationName && slugify(e.locationName, 200).includes(slugify(e.city, 50)) ? e.locationName : [e.locationName, e.city].filter(Boolean).join(', '));

// Category colours: the same four as the map markers and cards of the main page.
const CAT_CLASS = { 'Sport & Outdoor': 'c-sport', 'Nature & Environnement': 'c-nature', 'Scène & Spectacles': 'c-scene', 'Culture & Ateliers': 'c-culture' };

// "08h00–18h00", "Dimanche à 16h00", "10h15 à 11h30" → "8h–18h", "16h", "10h15–11h30".
// A colon only separates hours and minutes when it touches both ("19:00"), and a number next to a
// slash is a date: « 10/10 : 19h00 ; 11/10 : 17h00 » was shown as "10h19–10h17" (05/10).
const TIME_RE = /(?<![\d/])([01]?\d|2[0-3])(?:\s*h\s*([0-5]\d)?|:([0-5]\d))(?![\d/])/gi;
function allTimes(schedule) {
  return [...String(schedule || '').matchAll(TIME_RE)].map((m) => ({ h: Number(m[1]), m: Number(m[2] || m[3] || 0) }));
}
const hm = (t) => `${t.h}h${t.m ? String(t.m).padStart(2, '0') : ''}`;
const range = (s) => allTimes(s).slice(0, 2).map(hm).join('–');
function timeOf(schedule) {
  // Hours given day by day are separated by « ; » (« sam. 10 : 10h–18h ; dim. 11 : 13h–18h »,
  // the format the pipeline asks for). Each day keeps its own range, and different days are
  // alternatives — "19h / 17h", never the range "19h–17h". Same hours every day: said once.
  const days = [...new Set(String(schedule || '').split(';').map(range).filter(Boolean))];
  // A schedule cut at 120 characters can end on half a range ("10h" after "10h–12h" days).
  return days.filter((r) => !days.some((o) => o !== r && o.startsWith(`${r}–`))).slice(0, 2).join(' / ');
}
/** Minutes after midnight of the first time, for sorting; untimed outings last. */
function timeKey(e) {
  const t = allTimes(e.schedule)[0];
  return t ? t.h * 60 + t.m : 24 * 60;
}
// Only a price that says free and nothing else: "Gratuit pour les adhérents, 10 €" is not.
const isFree = (e) => /^(gratuit|entr[ée]e libre|acc[èe]s libre)/i.test(String(e.price || '').trim()) && !/\d\s*€/.test(String(e.price || ''));

const WEEKEND_STYLE = `
.now{font-size:15px;margin:0 0 12px}
.we{color:var(--ink);font-weight:700}
.we img{width:auto;height:2.2rem;margin-right:10px;vertical-align:-.6rem}
.chip{display:inline-block;margin:2px 4px 2px 0;padding:3px 10px;border:1px solid var(--line);border-radius:999px;background:var(--paper);color:var(--ink);text-decoration:none;font-weight:600;font-size:15px;line-height:1.5}
.chip b{color:var(--muted);font-weight:600}
.toc{display:flex;flex-wrap:wrap;gap:8px;margin:16px 0 8px}
.toc a{padding:3px 10px;border:1px solid var(--ink);border-radius:999px;background:var(--ink);color:#fff;text-decoration:none;font-weight:600;font-size:15px;line-height:1.5}
.legend{display:flex;flex-wrap:wrap;gap:6px;margin:10px 0 0}
.legend .f{font:inherit;font-size:14px;line-height:1.5;padding:2px 10px;border:1px solid var(--line);border-radius:999px;background:var(--paper);color:var(--text);cursor:pointer}
.legend .f[aria-pressed="true"]{border-color:var(--ink);background:#e6efe9;color:var(--ink);font-weight:600}
.legend .f:focus-visible{outline:3px solid var(--accent-ink);outline-offset:2px}
.legend .dot{margin-right:6px}
.legend .f-free{margin-left:6px}
.legend .f-free[aria-pressed="true"]{border-color:#3d5d1d;background:#ecf3e0;color:#3d5d1d}
.filtered-out{display:none!important}
h2.day{position:sticky;top:0;z-index:1;background:var(--bg);padding:10px 0 6px;margin-top:24px}
ul.agenda li{display:grid;grid-template-columns:6.2rem 1fr;gap:4px 12px;align-items:baseline}
ul.agenda .t{font-weight:700;color:var(--ink);font-variant-numeric:tabular-nums}
.dot{display:inline-block;width:10px;height:10px;border-radius:50%;margin-right:8px;background:#6b6257;vertical-align:1px}
.c-sport{background:#0f8f9e}.c-nature{background:#5f8f2f}.c-scene{background:#4a5bb8}.c-culture{background:#9247a0}
.free{display:inline-block;margin-left:6px;padding:0 8px;border-radius:999px;background:#ecf3e0;color:#3d5d1d;font-size:12px;font-weight:700;vertical-align:2px}
.full{display:inline-block;margin-left:6px;padding:0 8px;border-radius:999px;background:#f6e3df;color:#8a2a1c;font-size:12px;font-weight:700;vertical-align:2px}
.share{text-align:center;margin:8px 0 24px}
.share-btn{display:inline-flex;align-items:center;gap:8px;padding:9px 18px;border:1.5px solid var(--ink);border-radius:999px;background:var(--paper);color:var(--ink);font:inherit;font-weight:600;font-size:15px;cursor:pointer}
.share-btn:hover{background:#e6efe9}
.share-btn[hidden]{display:none}
.wk-cur[hidden]{display:none}
@media (max-width:480px){ul.agenda li{grid-template-columns:1fr;gap:2px}ul.agenda .t:empty{display:none}}
`.trim();

const FAQ_STYLE = 'h3{font-size:1.05rem;margin:20px 0 4px;color:var(--ink)}';

// ─── Shared by the weekend and holiday pages ───

const endOf = (e) => (isIsoDate(e.endDate) ? e.endDate : e.startDate);

// One line per outing: time on the left (bold), then a category dot, the title, a "Gratuit"
// badge when the price says so, and the place. Plain list underneath, so it reads without CSS.
// « Complet » first in the price (overrides.json, 23/12): the outing stays listed, with a badge, but
// never goes on a carousel card.
const isSoldOut = (e) => /^complet\b/i.test(String(e.price || '').trim());
const freeAttr = (e) => (isFree(e) ? ' data-free="1"' : '');
const agendaItem = (e, note = '') => `<li class="ev" data-cat="${CAT_CLASS[e.category] || ''}"${freeAttr(e)}><span class="t">${esc(timeOf(e.schedule))}</span><div><span class="dot ${CAT_CLASS[e.category] || ''}" title="${esc(e.category || '')}"></span><a href="${esc(e.pagePath)}">${esc(e.title)}</a>${isFree(e) ? ` <span class="free"${en('Free')}>Gratuit</span>` : ''}${isSoldOut(e) ? ` <span class="full"${en('Sold out')}>Complet</span>` : ''}<small>${esc(place(e))}${note ? ` · ${esc(note)}` : ''}</small></div></li>`;
const daySection = (s) => `<h2 class="day" id="${s.id}"${s.hEn ? en(esc(s.hEn)) : ''}>${esc(s.h)}</h2>\n<ul class="list${s.long ? '' : ' agenda'}">${s.list.map(s.long ? (e) => eventItem(e).replace('<li>', `<li data-cat="${CAT_CLASS[e.category] || ''}"${freeAttr(e)}>`) : (e) => agendaItem(e, s.note ? s.note(e) : '')).join('')}</ul>`;

// "Gratuit" (item 77) is a switch of its own: it combines with a category instead of replacing it.
const LEGEND = `<div class="legend" role="group" aria-label="Filtrer par type"><button type="button" class="f" data-cat="" aria-pressed="true"${en('All')}>Tous</button>${[['c-sport', 'Sport', 'Sport'], ['c-nature', 'Nature', 'Nature'], ['c-scene', 'Spectacles', 'Shows'], ['c-culture', 'Culture', 'Culture']].map(([c, l, lEn]) => `<button type="button" class="f" data-cat="${c}" aria-pressed="false"${en(`<span class="dot ${c}"></span>${lEn}`)}><span class="dot ${c}"></span>${l}</button>`).join('')}<button type="button" class="f f-free" aria-pressed="false"${en('Free')}>Gratuit</button></div>`;

const FILTER_SCRIPT = `(function () {
  // Category filter: the legend's buttons, plus the "Gratuit" switch that combines with them.
  // A section left empty disappears, and so does its link in the contents. Without JavaScript
  // the buttons stay a legend and everything is shown.
  var cat = '', free = false;
  var cats = document.querySelectorAll('.legend .f[data-cat]');
  var frees = document.querySelectorAll('.legend .f-free');
  function apply() {
    Array.prototype.forEach.call(document.querySelectorAll('li[data-cat]'), function (li) {
      li.classList.toggle('filtered-out', (!!cat && li.getAttribute('data-cat') !== cat) || (free && li.getAttribute('data-free') !== '1'));
    });
    Array.prototype.forEach.call(document.querySelectorAll('h2.day'), function (h) {
      var list = h.nextElementSibling;
      var empty = !list.querySelector('li[data-cat]:not(.filtered-out)');
      h.classList.toggle('filtered-out', empty);
      list.classList.toggle('filtered-out', empty);
      var link = document.querySelector('.toc a[href="#' + h.id + '"]');
      if (link) link.classList.toggle('filtered-out', empty);
    });
  }
  Array.prototype.forEach.call(cats, function (btn) {
    btn.addEventListener('click', function () {
      cat = btn.getAttribute('data-cat');
      Array.prototype.forEach.call(cats, function (x) { x.setAttribute('aria-pressed', String(x.getAttribute('data-cat') === cat)); });
      apply();
    });
  });
  Array.prototype.forEach.call(frees, function (btn) {
    btn.addEventListener('click', function () {
      free = !free;
      Array.prototype.forEach.call(frees, function (x) { x.setAttribute('aria-pressed', String(free)); });
      apply();
    });
  });
})();`;

/**
 * Seasonal pages with something in the next 30 days: holidays about to start or under way, then
 * themes. "Noël" is left out: until December it only repeats the Christmas markets.
 */
function seasonNow(events, today) {
  const soon = addDays(today, 30);
  const holidays = HOLIDAYS.map((h) => {
    const p = holidayPeriod(h, today);
    if (p.over || p.from > soon) return null;
    const k = holidayEvents(p, events, today).short.length;
    return k ? { href: `/${THEMES_DIR}/${h.slug}/`, name: h.name, nameEn: h.nameEn, k } : null;
  }).filter(Boolean);
  const themes = THEMES.filter((t) => t.slug !== 'noel' && !t.evergreen)
    .map((t) => ({ href: `/${THEMES_DIR}/${t.slug}/`, name: t.name, nameEn: t.nameEn, k: events.filter((e) => inTheme(t, e) && e.startDate <= soon && endOf(e) >= today).length }))
    .filter((x) => x.k);
  return [...holidays, ...themes];
}

/**
 * 24/11 (project lead: « comment tomber sur la page concerts depuis l'accueil ? En cliquant sur un
 * concert ? »). Which upcoming event belongs to which theme page, for the cards of the home page:
 * index.html adds a link to the page and never matches themes itself (same rule as
 * en-ce-moment.json). « Noël » is left out, it would catch every Christmas concert and market;
 * concerts come first, so a Christmas concert links to the concerts. One link per card.
 */
function themeIndex(events, today) {
  const order = (t) => (t.slug === 'concerts' ? 0 : 1);
  return THEMES.filter((t) => t.slug !== 'noel').sort((a, b) => order(a) - order(b)).map((t) => ({
    href: `/${THEMES_DIR}/${t.slug}/`,
    label: `${t.icon ? `${t.icon} ` : ''}${t.cardLink || `${t.name} : toutes les dates`}`,
    labelEn: `${t.icon ? `${t.icon} ` : ''}${t.cardLinkEn || `${t.nameEn}: all dates`}`,
    ids: events.filter((e) => e.id && inTheme(t, e) && endOf(e) >= today).map((e) => e.id),
  })).filter((x) => x.ids.length);
}

/**
 * Every seasonal hub, those with something still to come first (17/11: Halloween and the Toussaint
 * holidays were still listed first in November). The pages stay, they are never deleted; the short
 * link lists show only the live ones, /sorties/ shows all of them in this order.
 */
function seasonalHubs(events, today) {
  const hubs = [
    ...HOLIDAYS.map((h) => {
      const p = holidayPeriod(h, today);
      return { slug: h.slug, name: h.name, nameEn: h.nameEn, live: !p.over };
    }),
    ...THEMES.map((t) => ({ slug: t.slug, name: t.name, nameEn: t.nameEn, live: events.some((e) => inTheme(t, e) && endOf(e) >= today) })),
  ];
  return [...hubs.filter((x) => x.live), ...hubs.filter((x) => !x.live)];
}

// No visible label by default since 04/10, as on the home page: on a site called "Live" the chips
// speak for themselves. Screen readers still get one.
const nowHtml = (now, label = '', labelEn = '') => (now.length
  ? `<p class="now"${label ? '' : ' role="group" aria-label="En ce moment"'}>${label ? `<span${labelEn ? en(`${esc(labelEn)}:`) : ''}>${esc(label)} :</span> ` : ''}${now.map(({ href, name, nameEn, k }) => `<a class="chip" href="${href}"${nameEn ? en(`${esc(nameEn)} <b>${k}</b>`) : ''}>${esc(name)} <b>${k}</b></a>`).join(' ')}</p>`
  : '');

/** What is still to come during a holiday period: outings, and long exhibitions apart. */
function holidayEvents(p, events, today) {
  if (p.over) return { start: p.from, short: [], long: [] };
  const start = p.from > today ? p.from : today;
  const open = events.filter((e) => e.startDate <= p.to && endOf(e) >= start);
  return {
    start,
    short: open.filter((e) => spanDays(e) <= FEED_MAX_DAYS),
    long: open.filter((e) => spanDays(e) > FEED_MAX_DAYS),
  };
}

/** Holiday hubs an event page links to: the ones under way or coming whose dates it shares. */
const holidaysOf = (e, today) => HOLIDAYS.map((h) => ({ h, p: holidayPeriod(h, today) }))
  .filter(({ p }) => !p.over && e.startDate <= p.to && endOf(e) >= p.from);

function holidayPage(h, events, today, places = []) {
  const p = holidayPeriod(h, today);
  const year = p.from.slice(0, 4);
  const { start, short, long } = holidayEvents(p, events, today);
  const cap = (s) => s[0].toUpperCase() + s.slice(1);
  const byTime = (a, b) => timeKey(a) - timeKey(b) || a.title.localeCompare(b.title, 'fr');

  // Each outing once, on its first day still to come within the holidays.
  const dayOf = (e) => (e.startDate > start ? e.startDate : start);
  const days = new Map();
  for (const e of short) {
    const d = dayOf(e);
    if (!days.has(d)) days.set(d, []);
    days.get(d).push(e);
  }
  const until = (e) => (endOf(e) > dayOf(e) ? `jusqu’au ${first(shortDate(endOf(e)))}` : '');
  const sections = [...days.keys()].sort().map((d) => ({ id: `j-${d}`, h: cap(dayName(d)), hEn: enDay(d), list: days.get(d).sort(byTime), note: until }));
  if (long.length) sections.push({ id: 'expositions', h: 'Expositions et visites ouvertes pendant les vacances', hEn: 'Exhibitions and visits open during the holidays', list: long, long: true });

  // Contents: the first day of each holiday week, labelled by its dates ("31 oct.-2 nov.": the
  // last week is often a long weekend, so "3e semaine" would mislead), then the exhibitions.
  const week = (d) => Math.floor((Date.parse(d) - Date.parse(p.from)) / (7 * 864e5));
  const dm = (d) => first(shortDate(d).replace(/^\S+ /, ''));
  const weekLabel = (w) => {
    const a = addDays(p.from, 7 * w);
    const b = addDays(a, 6) < p.to ? addDays(a, 6) : p.to;
    return a.slice(5, 7) === b.slice(5, 7) ? `${first(`${Number(a.slice(8))} `).trim()}-${dm(b)}` : `${dm(a)}-${dm(b)}`;
  };
  const weekLabelEn = (w) => {
    const a = addDays(p.from, 7 * w);
    const b = addDays(a, 6) < p.to ? addDays(a, 6) : p.to;
    const dmEn = (d) => enDate(d, { day: 'numeric', month: 'short' });
    return a.slice(5, 7) === b.slice(5, 7) ? `${Number(a.slice(8))}–${dmEn(b)}` : `${dmEn(a)} – ${dmEn(b)}`;
  };
  const toc = [];
  for (const s of sections) {
    if (s.long) { toc.push({ id: s.id, nav: 'Expositions', navEn: 'Exhibitions' }); continue; }
    const w = week(s.id.slice(2));
    if (!toc.some((x) => x.w === w)) toc.push({ id: s.id, w, nav: weekLabel(w), navEn: weekLabelEn(w) });
  }
  // A title that says "enfants" or "Halloween" is not enough when the organiser set an age floor.
  const family = short.filter((e) => FAMILY.test(themeKey(e.title)) && !(Number(e.ageMin) >= 12)).slice(0, FAMILY_MAX);
  if (family.length) toc.unshift({ id: 'en-famille', nav: 'En famille', navEn: 'Family' });
  const strip = p.over ? '' : carouselHtml(carouselPicks(short, events, { max: 6 }), { id: 'a-ne-pas-manquer', h: 'À ne pas manquer pendant les vacances', hEn: 'Don’t miss during the holidays', track: h.slug });
  if (strip) toc.unshift({ id: 'a-ne-pas-manquer', nav: 'À ne pas manquer', navEn: 'Don’t miss' });

  const n = short.length;
  const themesHere = THEMES.filter((t) => t.slug !== 'noel')
    .map((t) => ({ href: `/${THEMES_DIR}/${t.slug}/`, name: t.name, nameEn: t.nameEn, k: [...short, ...long].filter((e) => inTheme(t, e)).length }))
    .filter((x) => x.k);
  const lead = p.over ? h.off(year)
    : n ? `${n} sortie${n > 1 ? 's' : ''}${long.length ? ` et ${long.length} exposition${long.length > 1 ? 's' : ''} ou visite${long.length > 1 ? 's' : ''}` : ''} ${p.from > today ? 'pendant les vacances' : 'd’ici la fin des vacances'}, à Fontainebleau et dans les communes voisines. Mis à jour chaque jour.`
      : 'Rien d’annoncé pour l’instant : le programme se remplit au fil des annonces et se met à jour chaque jour.';
  const leadEn = p.over ? h.offEn(year)
    : n ? `${enPl(n, 'outing')}${long.length ? ` and ${long.length} exhibition${long.length > 1 ? 's' : ''} or visit${long.length > 1 ? 's' : ''}` : ''} ${p.from > today ? 'during the holidays' : 'until the end of the holidays'}, in Fontainebleau and the neighbouring towns. Updated every day.`
      : 'Nothing announced yet: the programme fills up as events are announced and is updated every day.';

  const body = `<nav class="crumbs"><a href="/"${en('Home')}>Accueil</a> › <a href="/${THEMES_DIR}/"${en('Seasonal outings')}>Sorties de saison</a></nav>
<h1${en(esc(h.titleEn(year)))}>${esc(h.title(year))}</h1>
<p class="when"${en(esc(`From ${enDM(p.from)} to ${enDMY(p.to)}`))}>${esc(first(`Du ${frDate(p.from).replace(/ \d{4}$/, '')} au ${frDate(p.to)}`))}</p>
<p${en(esc(h.introEn))}>${esc(h.intro)}</p>
<p${en(esc(leadEn))}>${esc(lead)}</p>
${strip}${nowHtml(themesHere, 'Pendant les vacances', 'During the holidays')}
${toc.length > 1 ? `<nav class="toc" aria-label="Sommaire">${toc.map((s) => `<a href="#${s.id}"${en(esc(s.navEn))}>${esc(s.nav)}</a>`).join('')}</nav>` : ''}
${family.length ? `<h2 id="en-famille"${en('Family outing ideas')}>Idées de sorties en famille</h2>\n<ul class="list">${family.map(eventItem).join('')}</ul>` : ''}
${n ? LEGEND : ''}
${sections.map(daySection).join('\n')}${p.over ? '' : visitHtml(placesOpen(places, start, p.to), 'À visiter pendant les vacances', 'Places to visit during the holidays')}${p.over ? '' : guidesPromo()}
${faqHtml(h.faq, h.faqEn)}<div class="actions"><a class="btn alt" href="/"${en('Full agenda on the map')}>Tout l’agenda sur la carte</a> <a class="btn alt" href="/${WEEKEND_DIR}/"${en('This weekend')}>Ce week-end</a></div>
<script>
${FILTER_SCRIPT}${strip ? `\n${CAROUSEL_SCRIPT}` : ''}
</script>`;

  return layout({
    title: `${h.title(year)} | Fontainebleau Live`,
    description: truncate(p.over ? h.off(year) : `${first(`Du ${shortDate(p.from).replace(/^\S+ /, '')} au ${shortDate(p.to).replace(/^\S+ /, '')}`)} ${year}, ${n ? `${n} sorties` : 'les sorties'} à Fontainebleau et alentour : ${h.ideas}. Mis à jour chaque jour.`, 155),
    canonical: `${SITE_URL}/${THEMES_DIR}/${h.slug}/`,
    body,
    titleEn: `${h.titleEn(year)} | Fontainebleau Live`,
  }).replace('</style>', `${WEEKEND_STYLE}\n${FAQ_STYLE}\n${VISIT_STYLE}\n${PROMO_STYLE}${strip ? `\n${CAROUSEL_STYLE}` : ''}\n</style>`);
}

/** /sorties/ — every seasonal hub, holidays first. A plain page of links a crawler can follow. */
function seasonIndex(events, today) {
  // Live hubs first (see seasonalHubs): the holidays to come, then the themes with dates.
  const order = seasonalHubs(events, today);
  const rank = (slug) => order.findIndex((x) => x.slug === slug);
  const holidays = [...HOLIDAYS].sort((a, b) => rank(a.slug) - rank(b.slug)).map((h) => {
    const p = holidayPeriod(h, today);
    const k = holidayEvents(p, events, today).short.length;
    const when = first(`du ${shortDate(p.from).replace(/^\S+ /, '')} au ${shortDate(p.to).replace(/^\S+ /, '')} ${p.to.slice(0, 4)}`);
    const whenEn = `${enDM(p.from)} to ${enDMY(p.to)}`;
    const y = esc(p.from.slice(0, 4));
    return `<li><a href="/${THEMES_DIR}/${h.slug}/"${en(`${esc(h.nameEn)} ${y}`)}>${esc(h.name)} ${y}</a><small${en(p.over ? 'Over' : `${esc(whenEn)}${k ? ` · ${enPl(k, 'outing')}` : ''}`)}>${p.over ? 'Terminées' : `${esc(when)}${k ? ` · ${k} sortie${k > 1 ? 's' : ''}` : ''}`}</small></li>`;
  });
  const themes = [...THEMES].sort((a, b) => rank(a.slug) - rank(b.slug)).map((t) => {
    const list = events.filter((e) => inTheme(t, e));
    const year = (list[0] ? list[0].startDate : today).slice(0, 4);
    return `<li><a href="/${THEMES_DIR}/${t.slug}/"${en(esc(t.h1En(year)))}>${esc(t.h1(year))}</a><small${en(list.length ? `${enPl(list.length, 'upcoming date')}` : 'No date announced yet')}>${list.length ? `${list.length} date${list.length > 1 ? 's' : ''} à venir` : 'Pas encore de date annoncée'}</small></li>`;
  });
  const gy = giftYear(today);
  const gk = giftShows(events, today).length;
  const giftLi = `<li><a href="/${THEMES_DIR}/${GIFT_SLUG}/"${en(`Christmas gift ideas ${gy}: shows to give`)}>Idées de cadeaux de Noël ${gy} : des spectacles à offrir</a><small${en(gk ? enPl(gk, 'show') : 'No show announced yet')}>${gk ? `${gk} spectacle${gk > 1 ? 's' : ''}` : 'Pas encore de spectacle annoncé'}</small></li>`;
  const body = `<nav class="crumbs"><a href="/"${en('Home')}>Accueil</a> › <a href="/${CITIES_DIR}/"${en('Towns')}>Communes</a></nav>
<h1${en('Seasonal outings around Fontainebleau')}>Sorties de saison autour de Fontainebleau</h1>
<p${en('School holidays, festivals and the great moments of nature: the pages that come back every year, updated every day.')}>Vacances scolaires, fêtes et rendez-vous de la nature : les pages qui reviennent chaque année, mises à jour chaque jour.</p>
<h2${en('School holidays')}>Vacances scolaires</h2>
<ul class="list">${holidays.join('')}</ul>
<h2${en('Festivals and seasons')}>Fêtes et saisons</h2>
<ul class="list">${themes.join('')}${giftLi}</ul>
<div class="actions"><a class="btn alt" href="/"${en('Full agenda on the map')}>Tout l’agenda sur la carte</a> <a class="btn alt" href="/${WEEKEND_DIR}/"${en('This weekend')}>Ce week-end</a></div>`;
  return layout({
    // Named after the live hubs, so the title follows the season (no "Halloween" in November).
    title: `Sorties de saison autour de Fontainebleau : ${order.slice(0, 3).map((x) => x.name).join(', ')}… | Fontainebleau Live`,
    description: `${order.slice(0, 5).map((x) => x.name).join(', ')} : les sorties de saison autour de Fontainebleau, mises à jour chaque jour.`,
    canonical: `${SITE_URL}/${THEMES_DIR}/`,
    body,
    titleEn: `Seasonal outings around Fontainebleau: ${order.slice(0, 3).map((x) => x.nameEn).join(', ')}… | Fontainebleau Live`,
  });
}

// ─── Shows to give for Christmas (20/11, project lead) ───
// « idée cadeau fontainebleau » is searched in December. A show after Christmas is a present that
// takes a minute to buy, and the agenda already holds them. The rule is the agenda's, not the
// partner's: every confirmed show (never Gemini alone, §3.AB), paid, after the 25th, by date. The
// "Billets" button shows where a partner link exists (Fnac), so the partner chooses neither the
// list nor its order, as /nos-sources/ says. Like the themes, the address is kept all year: out
// of season the page says when to come back.
const GIFT_SLUG = 'offrir-un-spectacle';
const GIFT_FROM = '11-01';
const GIFT_UNTIL = '12-24';

/** The Christmas the page is about: this year's until the 25th, then next year's. */
const giftYear = (today) => Number(today.slice(0, 4)) + (today.slice(5) > '12-25' ? 1 : 0);
// A New Year's Eve dinner-dance is filed under « Scène » but is not a show to give.
const NOT_A_GIFT = /\breveillons?\b/;
/**
 * Shows that make a present: confirmed, a few days at most, after Christmas Day, and something to
 * buy — a price stated (and not "free") or a ticket link. No price at all is often a free reading.
 */
function giftShows(events, today) {
  const after = `${giftYear(today)}-12-26`;
  const from = today > after ? today : after;
  return events.filter((e) => e.source && e.category === 'Scène & Spectacles'
    && (bookingOf(e) || (String(e.price || '').trim() && !isFree(e)))
    && !NOT_A_GIFT.test(themeKey(e.title))
    && e.startDate >= from && spanDays(e) <= FEED_MAX_DAYS);
}
/** In the links of the home page and the Christmas pages: from November to Christmas Eve. */
const giftSeason = (today) => today.slice(5) >= GIFT_FROM && today.slice(5) <= GIFT_UNTIL;

const GIFT_STYLE = '.gift li .tk{display:inline-block;margin-top:6px;padding:4px 12px;font-size:14px}.aff{font-size:14px;color:var(--muted)}';

function giftPage(events, today) {
  const y = giftYear(today);
  const list = giftShows(events, today);
  const n = list.length;
  const months = new Map();
  for (const e of list) {
    const m = e.startDate.slice(0, 7);
    if (!months.has(m)) months.set(m, []);
    months.get(m).push(e);
  }
  const monthName = (m) => new Intl.DateTimeFormat('fr-FR', { timeZone: 'UTC', month: 'long', year: 'numeric' }).format(new Date(`${m}-15T12:00:00Z`));
  const monthEn = (m) => new Intl.DateTimeFormat('en-GB', { timeZone: 'UTC', month: 'long', year: 'numeric' }).format(new Date(`${m}-15T12:00:00Z`));
  const item = (e) => {
    const b = bookingOf(e);
    const meta = [dateLabel(e), place(e), e.price].filter(Boolean).join(' · ');
    return `<li><a href="${esc(e.pagePath)}">${esc(e.title)}</a><small>${esc(meta)}</small>${b ? `<a class="btn alt tk" href="${esc(b.url)}" rel="sponsored noopener" target="_blank" data-track="booking-click" data-id="${esc(e.id)}">🎟️ ${esc(b.label)}</a>` : ''}</li>`;
  };
  const family = list.filter((e) => FAMILY.test(themeKey(e.title)) && !(Number(e.ageMin) >= 12));
  const booked = list.some((e) => bookingOf(e));
  const providers = [...new Set(list.map((e) => (bookingOf(e) || {}).provider).filter(Boolean))];
  const h1 = `Idées de cadeaux de Noël ${y} : des spectacles à offrir autour de Fontainebleau`;
  const h1En = `Christmas gift ideas ${y}: shows to give around Fontainebleau`;
  const intro = 'Une place de théâtre, de concert ou d’humour, c’est un cadeau qui s’achète en une minute et se vit après les fêtes. Voici les spectacles annoncés après Noël à Fontainebleau et dans les salles des communes voisines, classés par date.';
  const introEn = 'A theatre, concert or comedy ticket is a present bought in a minute and enjoyed after the holidays. Here are the shows announced after Christmas in Fontainebleau and the venues of the neighbouring towns, by date.';
  const off = `Les idées de spectacles à offrir pour Noël ${y} apparaîtront ici en novembre, avec la programmation des salles.`;
  const offEn = `Ideas of shows to give for Christmas ${y} will appear here in November, with the venues’ programmes.`;
  const noel = THEMES.find((t) => t.slug === 'noel');
  const faq = [
    ['Comment offrir une place de spectacle ?', 'Achetez la place sur la billetterie de la salle ou par le lien « Billets » quand il y en a un, puis imprimez le billet ou glissez-le dans une carte. Choisissez une date où la personne est libre, ou offrez-en deux pour y aller ensemble.'],
    ['Un billet de spectacle est-il échangeable ?', 'Le plus souvent non : un billet pour une date précise n’est en général ni échangé ni remboursé. Lisez les conditions de vente de la billetterie avant d’acheter.'],
    ['Pourquoi seulement des spectacles après Noël ?', 'Pour que le cadeau puisse servir. L’agenda couvre les prochains mois ; les spectacles plus lointains apparaissent ici au fil des annonces des salles.'],
  ];
  const faqEn = [
    ['How do I give a show ticket?', 'Buy the ticket from the venue’s box office, or through the “Billets” link when there is one, then print it or slip it into a card. Pick a date when the person is free, or give two tickets and go together.'],
    ['Can a show ticket be exchanged?', 'Usually not: a ticket for a given date is generally neither exchanged nor refunded. Read the box office’s terms of sale before you buy.'],
    ['Why only shows after Christmas?', 'So that the present can be used. The agenda covers the coming months; later shows appear here as the venues announce them.'],
  ];
  const sections = [...months.entries()].map(([m, xs]) => `<h2${en(esc(monthEn(m)))}>${esc(monthName(m).replace(/^./, (c) => c.toUpperCase()))}</h2>\n<ul class="list gift">${xs.map(item).join('')}</ul>`).join('\n');
  const body = `<nav class="crumbs"><a href="/"${en('Home')}>Accueil</a> › <a href="/${THEMES_DIR}/"${en('Seasonal outings')}>Sorties de saison</a></nav>
<h1${en(esc(h1En))}>${esc(h1)}</h1>
<p${en(esc(introEn))}>${esc(intro)}</p>
${n ? `<p class="note"${en(`${enPl(n, 'show')} announced, soonest first. Only dates confirmed by the venue, the organiser or the box office. Updated every day.`)}>${n} spectacle${n > 1 ? 's' : ''} annoncé${n > 1 ? 's' : ''}, du plus proche au plus lointain. Seulement des dates confirmées par la salle, l’organisateur ou la billetterie. Mis à jour chaque jour.</p>
${family.length ? `<h2${en('For children')}>Pour les enfants</h2>\n<ul class="list gift">${family.map(item).join('')}</ul>\n` : ''}${sections}
${booked ? `<p class="aff"${en(`The “Billets” buttons are partner links${providers.length ? ` (${esc(providers.join(', '))})` : ''}: Fontainebleau Live earns a commission if you buy through them, at no extra cost to you. They play no part in the choice or the order of the shows.`)}>Les boutons « Billets » sont des liens partenaires${providers.length ? ` (${esc(providers.join(', '))})` : ''} : Fontainebleau Live perçoit une commission si vous achetez par ce lien, sans surcoût pour vous. Ils ne jouent aucun rôle dans le choix ni dans l’ordre des spectacles. <a href="/${SOURCES_DIR}/#financement"${en('Learn more')}>En savoir plus</a></p>` : ''}` : `<p${en(esc(offEn))}>${esc(off)}</p>`}
${noel ? `<p><a href="/${THEMES_DIR}/${noel.slug}/"${en(esc(noel.h1En(String(y))))}>${esc(noel.h1(String(y)))}</a></p>\n` : ''}${faqHtml(faq, faqEn)}<div class="actions"><a class="btn alt" href="/"${en('Full agenda on the map')}>Tout l’agenda sur la carte</a> <a class="btn alt" href="/${WEEKEND_DIR}/"${en('This weekend')}>Ce week-end</a></div>`;
  return layout({
    title: `Idées de cadeaux de Noël ${y} à Fontainebleau : des spectacles à offrir | Fontainebleau Live`,
    description: truncate(n ? `${n} spectacles après Noël à offrir, à Fontainebleau et alentour : théâtre, concerts, humour, spectacles pour enfants. Dates confirmées, mises à jour chaque jour.` : off, 155),
    canonical: `${SITE_URL}/${THEMES_DIR}/${GIFT_SLUG}/`,
    body,
    titleEn: `Christmas gift ideas ${y} in Fontainebleau: shows to give | Fontainebleau Live`,
  }).replace('</style>', `${FAQ_STYLE}\n${GIFT_STYLE}\n</style>`);
}

// Share button of the weekend and today pages. Our own strings only: no data reaches the script.
const shareHtml = (text, textEn = '') => `<div class="share"><button type="button" id="share" class="share-btn" hidden data-text="${esc(text)}"${textEn ? ` data-text-en="${esc(textEn)}"` : ''}><svg aria-hidden="true" viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="18" cy="5" r="2.5"/><circle cx="6" cy="12" r="2.5"/><circle cx="18" cy="19" r="2.5"/><path d="M8.2 10.8l7.6-4.4M8.2 13.2l7.6 4.4"/></svg><span${en('Share this programme')}>Partager ce programme</span></button></div>`;
const shareScript = (url, title) => `(function () {
  // Shown only where it works: the phone's share sheet, or failing that a copied link.
  var b = document.getElementById('share');
  var url = '${url}';
  if (!navigator.share && !(navigator.clipboard && navigator.clipboard.writeText)) return;
  b.hidden = false;
  b.addEventListener('click', function () {
    var label = b.querySelector('span');
    // In English (see LANG_SCRIPT), the English text and a link that opens in English.
    var isEn = document.documentElement.lang === 'en' && b.getAttribute('data-text-en');
    var link = isEn ? url + '?lang=en' : url;
    if (navigator.share) {
      var text = isEn ? b.getAttribute('data-text-en') + ', on Fontainebleau Live:' : b.getAttribute('data-text') + ', sur Fontainebleau Live :';
      navigator.share({ title: document.title, text: text, url: link }).catch(function () {});
    } else {
      navigator.clipboard.writeText(link).then(function () { label.textContent = isEn ? 'Link copied ✓' : 'Lien copié ✓'; });
    }
  });
})();`;

/**
 * "À ne pas manquer" (item 77): a written rule, not a taste. Eligible: a legitimate source
 * (organiser's site, DATAtourisme, OpenAgenda — never Gemini alone, whose dates were once copied
 * from the year before), a verified link, four days at most. Ranked: seasonal outing (/sorties/),
 * then a big date by its title, then the longest. Promoting a wrong date is worse than none.
 */
const PICKS_MAX = 4;
const BIG_DATE = /\b(fetes?|festivals?|salons?|foires?|marches?|concours|brocantes?|vide-greniers?)\b/;

function picksOf(list, max = PICKS_MAX) {
  const score = (e) => [themesOf(e).some((t) => !t.evergreen) ? 0 : 1, BIG_DATE.test(themeKey(e.title)) ? 0 : 1, -spanDays(e)];
  return list
    .filter((e) => e.source && e.urlStatus === 'ok' && spanDays(e) <= 4)
    .map((e) => ({ e, k: score(e) }))
    .sort((a, b) => a.k[0] - b.k[0] || a.k[1] - b.k[1] || a.k[2] - b.k[2] || a.e.title.localeCompare(b.e.title, 'fr'))
    .slice(0, max)
    .map(({ e }) => e);
}

// ─── Carousel: the Thursday post's picks, on the site (item 115 bis, 21/11) ───
//
// One rule for the Instagram/Facebook post (scripts/carousel.js) and for the strip that opens the
// weekend, holiday and seasonal pages, so a visitor who follows the post finds the same cards.
// Stricter than picksOf: a source we read (Fnac dates count, their link is the ticket page), four
// days at most, no standing offer, the nearest first, varied by category and by town.
const CAROUSEL_MAX = 5;
const CAROUSEL_MIN = 3;
const CAROUSEL_PER_CATEGORY = 2;
const CAROUSEL_PER_TOWN = 1;
const CAROUSEL_CENTRE_TOWN = 'Fontainebleau';
const CAROUSEL_PER_TOWN_CENTRE = 3;
const CAROUSEL_SOURCES = new Set(['site', 'datatourisme', 'openagenda', 'francebillet']);
const STANDING_WEEKENDS = 4;
// Titles never worth a card, whatever the data says this week (project lead, 20/11), and titles
// that say themselves they recur (« tous les 1er et 3e samedis du mois », « chaque dimanche »).
const NOT_NEWS = [
  /petit train/i,
  /\b(tous les|chaque)\s+(\d\S*\s+(et\s+\d\S*\s+)?)?(lundis?|mardis?|mercredis?|jeudis?|vendredis?|samedis?|dimanches?|week-ends?|semaines?|mois)\b/i,
];
// Distance from the town centre (place Napoléon-Bonaparte). An event without a position counts in
// the outer ring: it is never preferred over one we can place.
const TOWN_CENTRE = { lat: 48.4045, lng: 2.7016 };
const RINGS_KM = [3, 8, 15]; // Fontainebleau and Avon; the forest's edge villages; the first circle
function kmFromCentre(e) {
  if (!Number.isFinite(e.lat) || !Number.isFinite(e.lng)) return Infinity;
  const r = Math.PI / 180, x = (e.lng - TOWN_CENTRE.lng) * r * Math.cos(((e.lat + TOWN_CENTRE.lat) / 2) * r), y = (e.lat - TOWN_CENTRE.lat) * r;
  return Math.sqrt(x * x + y * y) * 6371;
}
const ringOf = (e) => { const k = kmFromCentre(e); const i = RINGS_KM.findIndex((m) => k <= m); return i < 0 ? RINGS_KM.length : i; };

// Same outing, same town: one series, whatever its dates.
const seriesKey = (e) => `${slugify(e.title)}|${e.city}`;
/** Series met on STANDING_WEEKENDS distinct weekends or more, across the whole data: a standing offer. */
function standingKeys(events) {
  const weekends = new Map();
  for (const e of events) {
    if (!e || !e.title || !isIsoDate(e.startDate)) continue;
    const set = weekends.get(seriesKey(e)) || new Set();
    // Saturdays of every weekend the record overlaps (capped: a season-long record is one series).
    for (let d = e.startDate, n = 0; d <= endOf(e) && n < 400; d = addDays(d, 1), n++) {
      const dow = new Date(`${d}T00:00:00Z`).getUTCDay();
      if (dow === 6 || dow === 0) set.add(weekendOf(d).sat);
    }
    weekends.set(seriesKey(e), set);
  }
  return new Set([...weekends].filter(([, set]) => set.size >= STANDING_WEEKENDS).map(([k]) => k));
}

/** What may go on a card, among `open` (already cut to the dates); `all` finds standing offers. */
function carouselPool(open, all) {
  const standing = all ? standingKeys(all) : new Set();
  return open.filter((e) => !standing.has(seriesKey(e)) && !isSoldOut(e) && !NOT_NEWS.some((re) => re.test(e.title))
    && CAROUSEL_SOURCES.has(e.source) && (e.urlStatus === 'ok' || e.source === 'francebillet') && spanDays(e) <= 4);
}

/**
 * The cards, in pick order. picksOf keeps verified links only; Fnac dates follow in the same order
 * after them. Then the nearest first (project lead, 20/11): the ring decides, the « À ne pas
 * manquer » order breaks ties inside a ring (a sort is stable). `perCat: Infinity` on a seasonal
 * page, where every market is « Culture ».
 */
function carouselPicks(open, all, { max = CAROUSEL_MAX, maxKm = Infinity, perCat = CAROUSEL_PER_CATEGORY } = {}) {
  const on = carouselPool(open, all);
  const ranked = [...picksOf(on, on.length), ...on.filter((e) => e.source === 'francebillet' && e.urlStatus !== 'ok')]
    // A card with no known position sits on the Fontainebleau centre: « 0 km » would be a lie
    // (Montarlot, 25/11), and the ring order would put it first.
    .filter((e) => e.geoSource !== 'default' && kmFromCentre(e) <= maxKm)
    .sort((a, b) => ringOf(a) - ringOf(b));
  const out = [], byCat = {}, byTown = {};
  for (const e of ranked) {
    if (out.length >= max) break;
    const townCap = e.city === CAROUSEL_CENTRE_TOWN ? CAROUSEL_PER_TOWN_CENTRE : CAROUSEL_PER_TOWN;
    if ((byCat[e.category] || 0) >= perCat || (byTown[e.city] || 0) >= townCap) continue;
    if (out.some((o) => slugify(o.title) === slugify(e.title))) continue;
    out.push(e);
    byCat[e.category] = (byCat[e.category] || 0) + 1;
    byTown[e.city] = (byTown[e.city] || 0) + 1;
  }
  return out;
}

const CAROUSEL_CAT = {
  'Sport & Outdoor': { label: 'Sport', labelEn: 'Sport', color: '#0f8f9e' },
  'Nature & Environnement': { label: 'Nature', labelEn: 'Nature', color: '#5f8f2f' },
  'Scène & Spectacles': { label: 'Spectacle', labelEn: 'Show', color: '#4a5bb8' },
  'Culture & Ateliers': { label: 'Culture', labelEn: 'Culture', color: '#9247a0' },
};
const carouselCat = (e) => CAROUSEL_CAT[e.category] || { label: 'Sortie', labelEn: 'Outing', color: '#1d3b29' };

// A price worth printing on a card: short, and not a way of saying « we don't know ».
const NO_PRICE = /^(inconnu|non (communiqu|pr[ée]cis|renseign|sp[ée]cifi)|n.?s?c.?$|nc$|voir |sur r[ée]servation$|-$)/i;
function carouselPrice(e) {
  if (isFree(e)) return 'Gratuit';
  // Trailing dot dropped (« Participation libre. » read « libre.. » in the alt text); an acronym
  // after « Tarifs » (« Tarifs TMF ») names a price list, it is not a price (carousel of 05/12).
  const p = String(e.price || '').trim().replace(/.+$/, '');
  return p && p.length <= 28 && !NO_PRICE.test(p) && !/^[Tt]arifs? [A-Z]{2,6}$/.test(p) ? p : '';
}

/** « Samedi · 20h » on a weekend; « sam. 19 déc. · 20h » or « 18–20 déc. » elsewhere (a card is narrow). */
function carouselWhen(e, weekend) {
  const t = timeOf(e.schedule);
  let d;
  if (weekend) {
    const s = e.startDate <= weekend.sat && endOf(e) >= weekend.sat, u = e.startDate <= weekend.sun && endOf(e) >= weekend.sun;
    d = s && u ? 'Samedi et dimanche' : s ? 'Samedi' : 'Dimanche';
  } else d = homePickDate(e.startDate, endOf(e));
  return t ? `${d} · ${t}` : d;
}
const isFamily = (e) => FAMILY.test(themeKey(e.title)) && !(Number(e.ageMin) >= 12);

/**
 * The strip: plain links in a list, so it reads without CSS or JavaScript; swiped on a phone
 * (scroll-snap), arrows on a computer. Event texts stay in French (no data-en on events).
 */
function carouselHtml(picks, { id, h, hEn, track, weekend }) {
  if (picks.length < CAROUSEL_MIN) return '';
  // In date order, then by time: picked by rank, read as a programme (the post does the same).
  const cards = picks.slice().sort((a, b) => a.startDate.localeCompare(b.startDate) || timeKey(a) - timeKey(b)).map((e) => {
    const c = carouselCat(e), price = carouselPrice(e);
    return `<li class="crsl-card"><a href="${esc(e.pagePath)}" data-track="carousel" data-id="${esc(track)}"><span class="crsl-band" style="background:${c.color}"></span>`
      + `<span class="crsl-chip" style="background:${c.color}"${en(esc(c.labelEn))}>${esc(c.label)}</span>`
      + `<b class="crsl-t">${esc(e.title)}</b><span class="crsl-w">${esc(carouselWhen(e, weekend))}</span><span class="crsl-p">${esc(place(e))}</span>`
      + `<span class="crsl-b">${price ? `<span class="crsl-badge${price === 'Gratuit' ? ' crsl-free' : ''}">${esc(price)}</span>` : ''}${isFamily(e) ? `<span class="crsl-badge"${en('Family')}>En famille</span>` : ''}</span></a></li>`;
  }).join('');
  return `<section class="crsl" id="${id}" aria-label="${esc(h)}"><div class="crsl-head"><h2${en(esc(hEn))}>${esc(h)}</h2><span class="crsl-nav" hidden><button type="button" data-d="-1" aria-label="Précédent">‹</button><button type="button" data-d="1" aria-label="Suivant">›</button></span></div>
<ol class="crsl-track">${cards}</ol></section>`;
}

const CAROUSEL_STYLE = `
.crsl{margin:18px 0 8px}
.crsl-head{display:flex;align-items:center;justify-content:space-between;gap:8px}
.crsl-head h2{margin:0}
.crsl-nav button{font:inherit;font-size:22px;line-height:1;width:38px;height:38px;border-radius:50%;border:1.5px solid var(--ink);background:var(--paper);color:var(--ink);cursor:pointer;margin-left:6px}
.crsl-nav button:disabled{opacity:.35;cursor:default}
.crsl-track{list-style:none;margin:10px 0 0;padding:2px 2px 10px;display:flex;gap:12px;overflow-x:auto;scroll-snap-type:x mandatory;scrollbar-width:thin;-webkit-overflow-scrolling:touch}
.crsl-card{flex:0 0 78%;max-width:290px;scroll-snap-align:start;margin:0}
.crsl-card a{position:relative;display:flex;flex-direction:column;gap:6px;height:100%;min-height:210px;padding:14px 14px 14px 20px;border:1px solid var(--line);border-radius:14px;background:var(--paper);color:var(--text);text-decoration:none;overflow:hidden}
.crsl-card a:hover{border-color:var(--ink)}
.crsl-card a:focus-visible{outline:3px solid var(--accent-ink);outline-offset:2px}
.crsl-band{position:absolute;left:0;top:0;bottom:0;width:6px}
.crsl-chip{align-self:flex-start;padding:2px 10px;border-radius:999px;color:#fff;font-size:12px;font-weight:700}
.crsl-t{font-size:1.08rem;line-height:1.25;color:var(--ink);display:-webkit-box;-webkit-line-clamp:3;-webkit-box-orient:vertical;overflow:hidden;margin-top:2px}
.crsl-w{font-weight:700;font-size:14px;color:var(--ink);margin-top:auto}
.crsl-p{font-size:14px;color:var(--muted)}
.crsl-b{display:flex;flex-wrap:wrap;gap:6px}
.crsl-badge{padding:1px 8px;border-radius:8px;border:1px solid var(--line);font-size:12px;font-weight:700;color:var(--ink)}
.crsl-badge.crsl-free{background:#ecf3e0;border-color:#ecf3e0;color:#3d5d1d}
@media (min-width:700px){.crsl-card{flex-basis:31%}}
`.trim();

// Arrows only where a mouse needs them, and only when the strip overflows.
const CAROUSEL_SCRIPT = `(function () {
  Array.prototype.forEach.call(document.querySelectorAll('.crsl'), function (s) {
    var t = s.querySelector('.crsl-track'), nav = s.querySelector('.crsl-nav');
    if (!t || !nav || !window.matchMedia || !window.matchMedia('(hover: hover)').matches) return;
    var b = nav.querySelectorAll('button');
    function upd() { b[0].disabled = t.scrollLeft < 4; b[1].disabled = t.scrollLeft + t.clientWidth > t.scrollWidth - 4; }
    if (t.scrollWidth <= t.clientWidth + 4) return;
    nav.hidden = false; upd();
    t.addEventListener('scroll', upd, { passive: true });
    Array.prototype.forEach.call(b, function (x) {
      x.addEventListener('click', function () {
        var c = t.querySelector('.crsl-card');
        t.scrollBy({ left: Number(x.getAttribute('data-d')) * (c ? c.getBoundingClientRect().width + 12 : 280), behavior: 'smooth' });
      });
    });
  });
})();`;

/**
 * Home page suggestions (item 86): the "À ne pas manquer" rule over the next two weeks, written
 * into index.html as plain HTML. Everything else on the home page is drawn by JavaScript, so
 * without this a crawler finds no event and no link to a fiche on the site's strongest page.
 * Shown by date under the map, the calendar and the subscribe button: suggestions, not a list.
 * index.html's own script hides what is over and formats the dates for English, with the same
 * Intl options as homePickDate() so the French text does not change when the script runs.
 */
const HOME_PICKS_MAX = 6;
const HOME_PICKS_DAYS = 14;
const HOME_PICKS_RE = /(<!-- home-picks:start[^>]*-->)[\s\S]*?(<!-- home-picks:end -->)/;
const HOME_CAT = { 'Sport & Outdoor': 'sport', 'Nature & Environnement': 'nature', 'Scène & Spectacles': 'scene', 'Culture & Ateliers': 'culture' };

const homeFmt = (iso, opts) => new Intl.DateTimeFormat('fr-FR', { timeZone: 'UTC', ...opts }).format(new Date(`${iso}T12:00:00Z`));
/** "sam. 10 oct." for one day, "10–11 oct." or "31 oct.–2 nov." for a few. */
function homePickDate(start, end) {
  if (!end || end <= start) return homeFmt(start, { weekday: 'short', day: 'numeric', month: 'short' });
  const sameMonth = start.slice(0, 7) === end.slice(0, 7);
  return `${homeFmt(start, sameMonth ? { day: 'numeric' } : { day: 'numeric', month: 'short' })}–${homeFmt(end, { day: 'numeric', month: 'short' })}`;
}

function homePicks(events, today) {
  const last = addDays(today, HOME_PICKS_DAYS - 1);
  const open = events.filter((e) => e.startDate <= last && endOf(e) >= today);
  return picksOf(open, HOME_PICKS_MAX)
    .sort((a, b) => a.startDate.localeCompare(b.startDate) || a.title.localeCompare(b.title, 'fr'));
}

/**
 * Item 106 (19/11): the seasonal pages with something in the next 30 days, as plain links in the
 * home page's HTML. The chips in the banner come from en-ce-moment.json, drawn by JavaScript, so a
 * crawler may not follow them; and they leave "Noël" out until December. Here it is kept: « que
 * faire à Noël » is searched from November. Named by their h1, the words people type.
 */
function homeSeasons(events, today) {
  const soon = addDays(today, 30);
  // 22/11, project lead: in the Christmas season the band is a Christmas band; a stray tile
  // (« Sorties champignons, 1 date ») has nothing to do there.
  const xmas = aventSeason(today);
  return THEMES.filter((t) => !t.evergreen && (!xmas || /noel/.test(t.slug))).map((t) => {
    const open = events.filter((x) => inTheme(t, x) && x.startDate <= soon && endOf(x) >= today);
    if (!open.length) return null;
    // Hidden by index.html once the last of them is over, if the page is not regenerated first.
    const y = open[0].startDate.slice(0, 4);
    const k = open.length;
    return {
      key: t.slug, href: `/${THEMES_DIR}/${t.slug}/`, fr: t.h1(y), en: t.h1En(y), end: open.map(endOf).sort().pop(),
      icon: t.icon || '', short: t.short || t.name, shortEn: t.shortEn || t.nameEn,
      sub: `${k} date${k > 1 ? 's' : ''}`, subEn: enPl(k, 'date'),
    };
  }).filter(Boolean).concat(aventSeason(today) ? [{
    key: 'avent',
    href: `/${AVENT_DIR}/`,
    fr: `Calendrier de l’Avent ${aventYear(today)} de la forêt`,
    en: `Forest Advent calendar ${aventYear(today)}`,
    end: `${aventYear(today) + 1}-01-06`,
    icon: '🌟', short: 'Calendrier de l’Avent', shortEn: 'Advent calendar', sub: 'Une case par jour', subEn: 'One door a day',
  }] : []).concat(giftSeason(today) && giftShows(events, today).length ? [{
    key: 'cadeaux',
    href: `/${THEMES_DIR}/${GIFT_SLUG}/`,
    fr: `Idées de cadeaux de Noël ${giftYear(today)} : des spectacles à offrir`,
    en: `Christmas gift ideas ${giftYear(today)}: shows to give`,
    end: `${giftYear(today)}-${GIFT_UNTIL}`,
    icon: '🎁', short: 'Idées de cadeaux', shortEn: 'Gift ideas',
    sub: `${giftShows(events, today).length} spectacles à offrir`, subEn: `${giftShows(events, today).length} shows to give`,
  }] : []).sort((a, b) => (HOME_SEASON_RANK[a.key] ?? 9) - (HOME_SEASON_RANK[b.key] ?? 9));
}
// The order of the tiles (20/11, project lead: markets, gifts, Advent first); the rest after.
const HOME_SEASON_RANK = { 'marches-de-noel': 0, cadeaux: 1, avent: 2, noel: 3 };

/**
 * The seasonal tiles at the top of the home page (20/11): under the banner, before the filters and
 * the map. Under the suggestions they came after the whole list of events on a phone, where nobody
 * saw them. Short names on the tile, the page's h1 as its title; index.html swaps the languages
 * (data-fr / data-en, text only) and hides a tile once its `data-end` is past.
 */
function homeSeasonsHtml(seasons) {
  const items = seasons.map((s) => `      <li data-start="${esc(s.end)}" data-end="${esc(s.end)}" data-key="${esc(s.key)}"><a href="${esc(s.href)}" title="${esc(s.fr)}">`
    + `${s.icon ? `<span class="hs-ico" aria-hidden="true">${esc(s.icon)}</span>` : ''}`
    + `<span class="hs-txt"><b data-fr="${esc(s.short)}" data-en="${esc(s.shortEn)}">${esc(s.short)}</b>`
    + `${s.sub ? `<small data-fr="${esc(s.sub)}" data-en="${esc(s.subEn)}">${esc(s.sub)}</small>` : ''}</span></a></li>`);
  return items.length ? ['', '      <ul class="hs-list">', ...items, '      </ul>', '      '].join('\n') : '\n      ';
}
const HOME_SEASONS_RE = /(<!-- home-seasons:start[^>]*-->)[\s\S]*?(<!-- home-seasons:end -->)/;

/** The block between the markers, indented like index.html around it. */
function homePicksHtml(picks) {
  const items = picks.map((e) => {
    const end = endOf(e);
    return `          <li data-start="${esc(e.startDate)}" data-end="${esc(end)}"><span class="pk-dot" data-cat="${HOME_CAT[e.category] || 'other'}" aria-hidden="true"></span>`
      + `<time datetime="${esc(e.startDate)}">${esc(homePickDate(e.startDate, end))}</time> `
      + `<a href="${esc(e.pagePath)}">${esc(e.title)}</a> <span class="pk-city">${esc(e.city)}</span></li>`;
  });
  return ['', '        <ul class="home-picks-list">', ...items, '        </ul>', '        '].join('\n');
}

/**
 * index.html with new blocks, or null when the home-picks markers are missing (a hand edit removed
 * them). The seasonal tiles have markers of their own; missing, they are simply not written.
 */
function withHomePicks(indexHtml, picks, seasons = []) {
  if (!HOME_PICKS_RE.test(indexHtml)) return null;
  const eol = indexHtml.includes('\r\n') ? '\r\n' : '\n';
  const block = homePicksHtml(picks).replace(/\n/g, eol);
  const tiles = homeSeasonsHtml(seasons).replace(/\n/g, eol);
  return indexHtml.replace(HOME_PICKS_RE, (m, open, close) => `${open}${block}${close}`)
    .replace(HOME_SEASONS_RE, (m, open, close) => `${open}${tiles}${close}`);
}

function weekendPage(events, today, places = []) {
  const { sat, sun } = weekendOf(today);
  const end = (e) => (isIsoDate(e.endDate) ? e.endDate : e.startDate);
  // Still to come (a Sunday page drops Saturday-only outings) and overlapping the weekend.
  const open = events.filter((e) => e.startDate <= sun && end(e) >= sat && end(e) >= today);
  const long = open.filter((e) => spanDays(e) > FEED_MAX_DAYS);
  const short = open.filter((e) => spanDays(e) <= FEED_MAX_DAYS);
  const on = (day) => (e) => e.startDate <= day && end(e) >= day;
  const byTime = (a, b) => timeKey(a) - timeKey(b) || a.title.localeCompare(b.title, 'fr');
  const both = (today < sun ? short.filter((e) => on(sat)(e) && on(sun)(e)) : []).sort(byTime);
  const satOnly = (today < sun ? short.filter((e) => on(sat)(e) && !on(sun)(e)) : []).sort(byTime);
  const sunOnly = short.filter((e) => on(sun)(e) && !both.includes(e)).sort(byTime);

  const cap = (s) => s[0].toUpperCase() + s.slice(1);
  const satLabel = dayName(sat), sunLabel = dayName(sun);
  const dayWord = (e) => (today === sun ? '' : on(sat)(e) && on(sun)(e) ? 'samedi et dimanche' : on(sat)(e) ? 'samedi' : 'dimanche');
  const picks = picksOf(today === sun ? sunOnly : short);
  // The Thursday post's cards (item 115 bis): when there are enough, they replace the list.
  const strip = carouselHtml(carouselPicks(short, events), { id: 'a-ne-pas-manquer', h: 'À ne pas manquer', hEn: 'Don’t miss', track: WEEKEND_DIR, weekend: { sat, sun } });

  // On Sunday the page shows the day itself: the next weekend follows, so the page still has
  // something to offer on Sunday evening.
  const next = today === sun ? weekendOf(addDays(today, 1)) : null;
  const firstDay = (e) => (e.startDate > next.sat ? e.startDate : next.sat);
  const nextList = next ? events.filter((e) => e.startDate <= next.sun && end(e) >= next.sat && spanDays(e) <= FEED_MAX_DAYS)
    .sort((a, b) => firstDay(a).localeCompare(firstDay(b)) || byTime(a, b)) : [];
  const nextWord = (e) => (on(next.sat)(e) && on(next.sun)(e) ? 'samedi et dimanche' : on(next.sat)(e) ? 'samedi' : 'dimanche');

  const sections = [
    { id: 'a-ne-pas-manquer', nav: 'À ne pas manquer', navEn: 'Don’t miss', h: 'À ne pas manquer', hEn: 'Don’t miss', list: picks, note: dayWord },
    { id: 'tout-le-week-end', nav: 'Tout le week-end', navEn: 'All weekend', h: 'Tout le week-end', hEn: 'All weekend', list: both },
    { id: 'samedi', nav: 'Samedi', navEn: 'Saturday', h: cap(satLabel), hEn: enDay(sat), list: satOnly },
    { id: 'dimanche', nav: today === sun ? 'Aujourd’hui' : 'Dimanche', navEn: today === sun ? 'Today' : 'Sunday', h: today === sun ? `Aujourd’hui, ${sunLabel}` : cap(sunLabel), hEn: today === sun ? `Today, ${enDay(sun)}` : enDay(sun), list: sunOnly },
  ].filter((s) => s.list.length);
  if (long.length) sections.push({ id: 'expositions', nav: 'Expositions', navEn: 'Exhibitions', h: 'Expositions et visites en cours', hEn: 'Exhibitions and visits on now', list: long, long: true });
  const curSections = sections.filter((s) => !(strip && s.id === 'a-ne-pas-manquer'));
  const tocSections = sections.slice();
  if (nextList.length) {
    const sameMonth = next.sat.slice(5, 7) === next.sun.slice(5, 7);
    sections.push({ id: 'week-end-prochain', nav: 'Week-end prochain', navEn: 'Next weekend', h: `Le week-end prochain : ${sameMonth ? dayName(next.sat).replace(/ \S+$/, '') : dayName(next.sat)} et ${dayName(next.sun)}`, hEn: `Next weekend: ${sameMonth ? enDate(next.sat, { weekday: 'long', day: 'numeric' }) : enDay(next.sat)} and ${enDay(next.sun)}`, list: nextList, note: nextWord });
  }

  const weRange = (a, b) => first(`${a.slice(8, 10).replace(/^0/, '')}${a.slice(5, 7) === b.slice(5, 7) ? '' : ` ${frDate(a).split(' ')[2]}`}-${frDate(b).split(' ').slice(1).join(' ')}`);
  const weRangeEn = (a, b) => (a.slice(5, 7) === b.slice(5, 7) ? `${Number(a.slice(8))}–${enDMY(b)}` : `${enDM(a)} – ${enDMY(b)}`);
  const range = weRange(sat, sun), rangeEn = weRangeEn(sat, sun);
  const n = short.length;

  const now = seasonNow(events, today);
  const shareText = `${n} sortie${n > 1 ? 's' : ''} ${today === sun ? 'aujourd’hui' : 'ce week-end'} autour de Fontainebleau`;
  const shareTextEn = `${enPl(n, 'outing')} ${today === sun ? 'today' : 'this weekend'} around Fontainebleau`;

  const body = `<nav class="crumbs"><a href="/"${en('Home')}>Accueil</a> › <a href="/${CITIES_DIR}/"${en('Towns')}>Communes</a></nav>
<h1${en('What’s on this weekend around Fontainebleau?')}>Que faire ce week-end autour de Fontainebleau ?</h1>
<div class="wk-cur"><p class="when"><span class="we"><img src="/public/assets/img/brand/calendrier-sam-dim.svg" alt="" width="46" height="36"><span${en('Weekend')}>Week-end</span></span> <span${en(`of ${esc(rangeEn)}${today === sun ? ' · today, Sunday' : ''}`)}>du ${esc(range)}${today === sun ? ` · aujourd’hui ${esc(sunLabel.replace(/ \d.*$/, ''))}` : ''}</span></p>
<p${en(n ? `${enPl(n, 'outing')} ${today === sun ? 'today' : 'this weekend'} in Fontainebleau and the neighbouring towns: sport, nature, shows, culture and family outings. Updated every day.` : 'Nothing announced for this weekend yet: come back in a few days, the programme is updated every day.')}>${n ? `${n} sortie${n > 1 ? 's' : ''} ${today === sun ? 'aujourd’hui' : 'ce week-end'} à Fontainebleau et dans les communes voisines : sport, nature, spectacles, culture et sorties en famille. Mis à jour chaque jour.` : 'Rien d’annoncé pour l’instant ce week-end : revenez dans quelques jours, le programme se met à jour chaque jour.'}</p></div>
${nextList.length ? `<div class="wk-next" hidden><p class="when"><span class="we"><img src="/public/assets/img/brand/calendrier-sam-dim.svg" alt="" width="46" height="36"><span${en('Weekend')}>Week-end</span></span> <span${en(`of ${esc(weRangeEn(next.sat, next.sun))}`)}>du ${esc(weRange(next.sat, next.sun))}</span></p>
<p${en(`${enPl(nextList.length, 'outing')} this weekend in Fontainebleau and the neighbouring towns: sport, nature, shows, culture and family outings. Updated every day.`)}>${nextList.length} sortie${nextList.length > 1 ? 's' : ''} ce week-end à Fontainebleau et dans les communes voisines : sport, nature, spectacles, culture et sorties en famille. Mis à jour chaque jour.</p></div>\n` : ''}${nowHtml(now)}
${strip ? `<div class="wk-cur">${strip}</div>\n` : ''}${sections.length > 1 ? `<nav class="toc wk-cur" aria-label="Sommaire">${sections.map((s) => `<a href="#${s.id}"${s.navEn ? en(esc(s.navEn)) : ''}>${esc(s.nav)}</a>`).join('')}</nav>` : ''}
${n || nextList.length ? LEGEND : ''}
<div class="wk-cur">${curSections.map(daySection).join('\n')}</div>
${sections.filter((s) => !tocSections.includes(s)).map(daySection).join('\n')}<div class="wk-cur">${visitHtml(placesOpen(places, today > sat ? today : sat, sun), 'À visiter ce week-end', 'Places to visit this weekend')}</div>${next ? `<div class="wk-next" hidden>${visitHtml(placesOpen(places, next.sat, next.sun), 'À visiter ce week-end', 'Places to visit this weekend').replace('id="visiter"', 'id="visiter-prochain"')}</div>` : ''}${guidesPromo()}
<div class="actions">${today === sun ? '' : `<a class="btn alt" href="/${TODAY_DIR}/"${en('Today')}>Aujourd’hui</a> `}<a class="btn alt" href="/"${en('Full agenda on the map')}>Tout l’agenda sur la carte</a></div>
${shareHtml(shareText, shareTextEn)}
${proBox('week-end', 'Commerçant, hébergeur : ce programme pourrait s’afficher dans votre vitrine ou dans le guide de vos voyageurs. Nous le préparons, dites-nous ce qui vous servirait.', '#commercants', 'Shops and B&Bs: this programme could hang in your window or go into your guests’ guide. We are preparing it: tell us what would help.')}
<p class="note"><a href="/${THEMES_DIR}/"${en('Seasonal outings')}>Sorties de saison</a>${seasonalHubs(events, today).filter((x) => x.live).map((x) => ` · <a href="/${THEMES_DIR}/${x.slug}/"${en(esc(x.nameEn))}>${esc(x.name)}</a>`).join('')}.</p>
<script>
${FILTER_SCRIPT}${strip ? `\n${CAROUSEL_SCRIPT}` : ''}${nextList.length ? `
(function () {
  // Built on Sunday, the page is read on Monday morning too, before the night rebuild lands
  // (GitHub starts scheduled runs hours late): past that Sunday, the next weekend takes over.
  var d;
  try { d = new Date().toLocaleDateString('en-CA', { timeZone: 'Europe/Paris' }); } catch (e) { return; }
  if (d <= '${sun}') return;
  Array.prototype.forEach.call(document.querySelectorAll('.wk-cur'), function (x) { x.hidden = true; });
  Array.prototype.forEach.call(document.querySelectorAll('.wk-next'), function (x) { x.hidden = false; });
})();` : ''}
${shareScript(`${SITE_URL}/${WEEKEND_DIR}/`, 'Que faire ce week-end autour de Fontainebleau ? — Fontainebleau Live')}
</script>`;

  return layout({
    title: `Que faire ce week-end autour de Fontainebleau ? (${range}) | Fontainebleau Live`,
    description: truncate(`${n} sortie${n > 1 ? 's' : ''} le week-end du ${range} à Fontainebleau et alentour : sport, nature, spectacles, culture, en famille.`, 155),
    canonical: `${SITE_URL}/${WEEKEND_DIR}/`,
    body,
    titleEn: `What’s on this weekend around Fontainebleau? (${rangeEn}) | Fontainebleau Live`,
  }).replace('</style>', `${WEEKEND_STYLE}\n${VISIT_STYLE}\n${PROMO_STYLE}\n${PARTNER_STYLE}${strip ? `\n${CAROUSEL_STYLE}` : ''}\n</style>`);
}

// ─── /aujourdhui/ (item 78) ───
// What is on today, rebuilt with the other pages every night (pages.yml, 23:17 UTC, often hours late). Between midnight
// and that run the page would show yesterday, so it carries tomorrow too, hidden: a small script
// shows the block of the phone's date. Without JavaScript, the day it was built.

const TODAY_DIR = 'aujourdhui';

function todayPage(events, today) {
  const tomorrow = addDays(today, 1);
  const byTime = (a, b) => timeKey(a) - timeKey(b) || a.title.localeCompare(b.title, 'fr');
  const on = (d) => events.filter((e) => e.startDate <= d && endOf(e) >= d);
  const day = (d) => {
    const open = on(d);
    return { d, short: open.filter((e) => spanDays(e) <= FEED_MAX_DAYS).sort(byTime), long: open.filter((e) => spanDays(e) > FEED_MAX_DAYS) };
  };
  const days = [day(today), day(tomorrow)];
  const n = days[0].short.length;

  const block = ({ d, short, long }, i) => {
    const k = short.length;
    const until = (e) => (endOf(e) > d ? `jusqu’au ${first(shortDate(endOf(e)))}` : '');
    const sections = [
      { id: `sorties-${d}`, h: 'Au programme', list: short, note: until },
      { id: `expositions-${d}`, h: 'Expositions et visites ouvertes', list: long, long: true },
    ].filter((s) => s.list.length);
    return `<section class="daybox" data-day="${d}"${i ? ' hidden' : ''}>
<p class="when">Aujourd’hui, ${esc(dayName(d))}</p>
<p>${k ? `${k} sortie${k > 1 ? 's' : ''} aujourd’hui à Fontainebleau et dans les communes voisines : sport, nature, spectacles, culture et sorties en famille.` : 'Rien d’annoncé aujourd’hui pour l’instant.'}${long.length ? ` Et ${long.length} exposition${long.length > 1 ? 's' : ''} ou visite${long.length > 1 ? 's' : ''} ouverte${long.length > 1 ? 's' : ''}.` : ''}</p>
${k ? LEGEND : ''}
${sections.map(daySection).join('\n')}
</section>`;
  };

  const shareText = `${n} sortie${n > 1 ? 's' : ''} aujourd’hui autour de Fontainebleau`;
  const body = `<nav class="crumbs"><a href="/">Accueil</a> › <a href="/${CITIES_DIR}/">Communes</a></nav>
<h1>Que faire aujourd’hui autour de Fontainebleau ?</h1>
<p class="note" id="stale" hidden>Ce programme date du ${esc(dayName(today))} et n’a pas encore été mis à jour : <a href="/">l’agenda complet</a> est à jour.</p>
${nowHtml(seasonNow(events, today))}
${days.map(block).join('\n')}${guidesPromo()}
<div class="actions"><a class="btn alt" href="/${WEEKEND_DIR}/">Ce week-end</a> <a class="btn alt" href="/">Tout l’agenda sur la carte</a></div>
${shareHtml(shareText)}
<p class="note">Agenda collecté automatiquement : vérifiez les informations auprès de l’organisateur avant de vous déplacer.</p>
<script>
${FILTER_SCRIPT}
(function () {
  // The block of the phone's date (Paris): tomorrow's between midnight and the nightly rebuild.
  // Past both, the page is stale (a failed run): it says so instead of showing a past day.
  var d;
  try { d = new Date().toLocaleDateString('en-CA', { timeZone: 'Europe/Paris' }); } catch (e) { return; }
  var boxes = document.querySelectorAll('.daybox');
  var match = null;
  Array.prototype.forEach.call(boxes, function (b) { if (b.getAttribute('data-day') === d) match = b; });
  if (match) Array.prototype.forEach.call(boxes, function (b) { b.hidden = b !== match; });
  else if (d > '${tomorrow}') document.getElementById('stale').hidden = false;
})();
${shareScript(`${SITE_URL}/${TODAY_DIR}/`, 'Que faire aujourd’hui autour de Fontainebleau ? — Fontainebleau Live')}
</script>`;

  return layout({
    title: `Que faire aujourd’hui autour de Fontainebleau ? (${first(shortDate(today))}) | Fontainebleau Live`,
    description: truncate(`${n ? `${n} sortie${n > 1 ? 's' : ''}` : 'Les sorties'} aujourd’hui, ${dayName(today)}, à Fontainebleau et alentour : sport, nature, spectacles, culture, en famille. Mis à jour chaque matin.`, 155),
    canonical: `${SITE_URL}/${TODAY_DIR}/`,
    body,
    toTop: true,   // no English on this page, but just as long
  }).replace('</style>', `${WEEKEND_STYLE}\n${PROMO_STYLE}\n</style>`);
}

// The hub is the "by town" page, not a second answer to "que faire à Fontainebleau" (11/10): it
// carried the home page's <h1> word for word, and Google ranked it in the home page's place.
// The towns in its title are a fixed list, shortened as people type them, kept only while they
// have a page, so the title does not change with every scan.
const HUB_TOWNS = [['barbizon', 'Barbizon'], ['samois-sur-seine', 'Samois'], ['moret-loing-et-orvanne', 'Moret'], ['thomery', 'Thomery'], ['nemours', 'Nemours']];

function citiesIndex(cities, events, today, quiet = []) {
  // Only the hubs with something to come; the past ones stay reachable from /sorties/.
  const seasonal = seasonalHubs(events, today).filter((x) => x.live).map((t) => `<a href="/${THEMES_DIR}/${t.slug}/">${esc(t.name)}</a>`).join(' · ') || `<a href="/${THEMES_DIR}/">Toutes les sorties de saison</a>`;
  const towns = HUB_TOWNS.filter(([slug]) => cities.some((c) => c.slug === slug)).slice(0, 3).map(([, name]) => name);
  const body = `<nav class="crumbs"><a href="/">Accueil</a></nav>
<h1>Les sorties commune par commune autour de Fontainebleau</h1>
<p>Les activités à venir dans les ${cities.length} communes où quelque chose est annoncé. Pour tout voir d’un coup sur une carte et un calendrier : <a href="/">l’agenda complet de Fontainebleau et ses environs</a>.</p>
<ul class="list">${cities.map((c) => `<li><a href="/${CITIES_DIR}/${c.slug}/">${esc(c.name)}</a><small>${c.events.length} activité${c.events.length > 1 ? 's' : ''} à venir</small></li>`).join('')}</ul>${quiet.length ? `
<p class="note">Rien d’annoncé pour l’instant, mais des sorties tout près : ${quiet.map((c) => `<a href="/${CITIES_DIR}/${c.slug}/">${esc(c.name)}</a>`).join(' · ')}</p>` : ''}
<h2>Aujourd’hui et ce week-end</h2>
<p><a href="/${TODAY_DIR}/">Que faire aujourd’hui autour de Fontainebleau ?</a></p>
<p><a href="/${WEEKEND_DIR}/">Que faire ce week-end autour de Fontainebleau ?</a></p>
<h2><a href="/${THEMES_DIR}/">Sorties de saison</a></h2>
<p>${seasonal}</p>`;
  return layout({
    title: `Sorties par commune autour de Fontainebleau${towns.length ? ` : ${towns.join(', ')}…` : ''}`,
    description: `${towns.length ? `${towns.join(', ')}… : ` : ''}les activités culturelles, sportives et nature à venir autour de Fontainebleau, commune par commune.`,
    canonical: `${SITE_URL}/${CITIES_DIR}/`,
    body,
  });
}

function sitemap(cities, events, homeLastmod) {
  // Only self-canonical addresses (07/10): /?lang=en declares / as its canonical, so listing it
  // (or pointing an hreflang at it) told Google to index a page that defers to another one.
  const home = `  <url>\n    <loc>${SITE_URL}/</loc>\n${homeLastmod ? `    <lastmod>${homeLastmod}</lastmod>\n` : ''}  </url>`;
  const plain = (p) => `  <url><loc>${SITE_URL}${p}</loc></url>`;
  return `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${home}
${[`/${CITIES_DIR}/`, '/widget/integrer/', `/${TODAY_DIR}/`, `/${WEEKEND_DIR}/`, `/${THEMES_DIR}/`, `/${SOURCES_DIR}/`, `/${PRO_DIR}/`, `/${BALADES_DIR}/`, ...GUIDES.map((g) => `/${BALADES_DIR}/${g.slug}/`), `/${FORET_DIR}/`, `/${JEU_DIR}/`, `/${AVENT_DIR}/`, ...HOLIDAYS.map((h) => `/${THEMES_DIR}/${h.slug}/`), `/${THEMES_DIR}/${GIFT_SLUG}/`, ...THEMES.map((t) => `/${THEMES_DIR}/${t.slug}/`), ...cities.map((c) => `/${CITIES_DIR}/${c.slug}/`), ...events.map((e) => e.pagePath)].map(plain).join('\n')}
</urlset>
`;
}

// ───────────────────────────── /balades/ (item 104 bis, 01/11) ─────────────────────────────
// The project lead's guides, from scripts/balades.js. The whole text of every step is on the page,
// for search engines (item 106) and for a visitor on a phone; the PDF is the printable sheet,
// with the same maps and games. Pay what you want, no lock (§7, 01/11): the free download is
// always there, the Stripe link only shows once filled in PAY. Bilingual like the weekend pages:
// French served and indexed, English swapped in by data-en (the guide's `en` block); the PDFs
// exist in both languages (the English ones drawn by scripts/guides-pdf.js).

const BALADES_DIR = 'balades';
const NOTE_LABEL = { wc: ['WC', 'WC'], option: ['Option longue', 'Long option'], astuce: ['Astuce', 'Tip'], attention: ['Attention', 'Careful'], coeur: ['Coup de cœur', 'Don’t miss'] };
const GUIDE_STYLE = `.kicker{font-size:13px;font-weight:700;letter-spacing:.06em;text-transform:uppercase;color:var(--accent-ink);margin:0 0 4px}
.lead{font-size:1.1rem;font-style:italic;margin:0 0 16px}
.facts{display:flex;flex-wrap:wrap;gap:8px;margin:0 0 8px;padding:0;list-style:none}
.facts li{background:#f2ede1;border-radius:8px;padding:6px 12px;font-size:15px}
.facts b{display:block;font-size:11px;letter-spacing:.06em;text-transform:uppercase;color:var(--accent-ink)}
.why{margin:0;padding:12px 16px;border-left:3px solid var(--accent-ink);background:var(--paper);font-style:italic}
.why-by{display:block;margin-top:6px;font-style:normal;font-weight:700;color:var(--accent-ink);font-size:15px}
.tbl{overflow-x:auto}
table.ov{border-collapse:collapse;width:100%;font-size:15px;background:var(--paper)}
table.ov th{text-align:left;font-size:12px;text-transform:uppercase;letter-spacing:.04em;color:var(--accent-ink);border-bottom:2px solid var(--accent-ink);padding:6px 8px}
table.ov td{border-bottom:1px solid var(--line);padding:8px;vertical-align:top}
table.ov tr.total td{font-weight:700;border-bottom:0}
.route{margin-top:40px}
.route h2{margin-top:0;padding-top:8px;border-top:3px solid var(--ink)}
figure{margin:16px 0}
figure img{display:block;width:100%;height:auto;border-radius:8px;border:1px solid var(--line)}
figcaption{font-size:12px;color:var(--muted);margin-top:4px}
ol.steps{list-style:none;margin:16px 0;padding:0}
ol.steps>li{display:flex;gap:12px;padding:12px 0;border-bottom:1px solid var(--line)}
ol.steps>li>div{flex:1;min-width:0}
ol.steps figure{max-width:340px}
ol.steps .k{flex:none;display:flex;align-items:center;justify-content:center;width:30px;height:30px;border-radius:50%;background:var(--ink);color:#fff;font-weight:700;font-size:15px}
ol.steps h3{margin:2px 0 0;font-size:1.05rem;color:var(--ink)}
ol.steps p{margin:0}
ol.steps ul{margin:6px 0 0;padding-left:18px}
.sub{font-size:14px;color:var(--muted)}
.tot{font-weight:700;margin:8px 0 0}
.box{border-radius:8px;padding:8px 12px;margin:10px 0 0;font-size:15px;background:#fbf3e2}
.box.wc{background:#e6eef7}.box.option,.box.coeur{background:#e8f0e3}.box.attention{background:#f9e3df}
.game{background:#f2ede1;border-radius:10px;padding:12px 16px;margin:20px 0 0}
.game h3{margin:0 0 6px;font-size:1.05rem;color:var(--ink)}
.checks{list-style:none;padding:0;margin:8px 0;display:grid;grid-template-columns:repeat(auto-fill,minmax(200px,1fr));gap:4px 16px}
.checks li::before{content:"";display:inline-block;width:13px;height:13px;margin-right:8px;border:1.5px solid var(--accent-ink);border-radius:3px;vertical-align:-1px}
.riddle{margin:8px 0 0}.riddle b{display:block;color:var(--ink)}
.game details{margin-top:8px;font-size:15px}.game summary{cursor:pointer;color:var(--accent-ink)}
.pwyw{background:var(--paper);border:1.5px solid var(--accent-ink);border-radius:12px;padding:14px 16px;margin:24px 0}
.pwyw-title{font-weight:700;color:var(--ink);margin:0 0 4px;font-size:1.1rem}
.pwyw .actions{align-items:center;margin:12px 0 8px}
.pwyw .free{color:var(--ink);font-size:15px}
.thanks li.is-yours{border:2px solid var(--accent-ink);border-radius:10px;padding:12px}
html.en .fr-only,html:not(.en) .en-only{display:none}`;

// The promotion card (01/11): on the busiest pages, the guides with a picture each. A plain
// list of links, so a crawler follows it too; clicks count as guide-promo with the guide's key.
// The children's card (02/11): the forest game and its booklet, on every page that shows the
// guides (home page too, written by hand in index.html with the same look). Dark, with the
// project lead's animal icons and a « Jouer » button: it must read as something to tap.
const KIDS_STYLE = `.kids{display:flex;flex-wrap:wrap;align-items:center;gap:10px 14px;margin:12px 0 0;padding:12px 14px;border-radius:12px;background:#1d3b29;color:#fff;text-decoration:none;box-shadow:0 2px 6px rgba(0,0,0,.15)}
.kids:hover{background:#244a33}
.kids-icons{display:flex;gap:4px;background:#fff;border-radius:10px;padding:4px 6px}
.kids-icons img{display:block;width:40px;height:40px}
.kids-txt{flex:1 1 180px;display:flex;flex-direction:column;min-width:0}
.kids-kicker{font-size:11px;font-weight:700;letter-spacing:.08em;text-transform:uppercase;color:#e3c178}
.kids-txt b{font-size:1.08rem;color:#fff;line-height:1.25}
.kids-txt small{font-size:13px;color:#dfe8e1}
.kids-go{flex:none;background:#e3c178;color:#1d3b29;font-weight:700;border-radius:999px;padding:10px 18px;font-size:15px}
@media (max-width:420px){.kids-go{flex:1 1 100%;text-align:center}}
.game-promo{display:flex;flex-wrap:wrap;align-items:center;gap:10px 14px;margin:12px 0 0;padding:12px 14px;border-radius:14px;background:linear-gradient(135deg,#1d3b29 0%,#2f6b44 70%,#4f8a35 100%);color:#fff;text-decoration:none;box-shadow:0 3px 10px rgba(0,0,0,.18)}
.game-promo img{flex:none;width:56px;height:56px;border-radius:13px;box-shadow:0 0 0 2px rgba(255,255,255,.25)}
.gm-txt{flex:1 1 180px;display:flex;flex-direction:column;min-width:0}
.gm-kicker{font-size:11px;font-weight:700;letter-spacing:.08em;text-transform:uppercase;color:#afe14f}
.gm-txt b{font-size:1.08rem;color:#fff;line-height:1.25}
.gm-txt small{font-size:13px;color:#dfe8e1}
.gm-go{flex:none;background:#afe14f;color:#1d3b29;font-weight:800;border-radius:999px;padding:10px 18px;font-size:15px}
@media (max-width:420px){.gm-go{flex:1 1 100%;text-align:center}}`;

const PROMO_STYLE = `.gp{margin:32px 0;padding:16px;border-radius:14px;background:linear-gradient(160deg,#f6f1e4 0%,#efe6cf 100%);border:1px solid #e3d6b4}
.gp-kicker{margin:0;font-size:12px;font-weight:700;letter-spacing:.08em;text-transform:uppercase;color:var(--accent-ink)}
.gp h2{margin:2px 0 4px;font-size:1.35rem}
.gp>p{margin:0 0 12px}
.gp-cards{list-style:none;margin:0;padding:0;display:grid;gap:10px}
.gp-cards li{display:flex}
.gp-cards a{flex:1;min-height:86px;display:flex;gap:12px;align-items:center;background:var(--paper);border-radius:10px;padding:8px;text-decoration:none;color:var(--text);box-shadow:0 1px 3px rgba(0,0,0,.08)}
.gp-cards a:hover{box-shadow:0 2px 8px rgba(0,0,0,.15)}
.gp-cards img{flex:none;width:112px;height:70px;object-fit:cover;border-radius:7px}
.gp-txt{display:flex;flex-direction:column;min-width:0}
.gp-mode{font-size:11px;font-weight:700;letter-spacing:.06em;text-transform:uppercase;color:var(--accent-ink)}
.gp-txt b{color:var(--ink);font-size:1.02rem;line-height:1.3}
.gp-txt small{color:var(--muted);font-size:13px}
.gp-all{display:inline-block;margin-top:12px;font-weight:700;color:var(--ink)}
@media (min-width:640px){.gp-cards{grid-template-columns:repeat(3,1fr)}.gp-cards a{flex-direction:column;align-items:stretch;padding:0;overflow:hidden}.gp-cards img{width:100%;height:auto;aspect-ratio:8/5;border-radius:0}.gp-txt{padding:8px 12px 12px}}
${KIDS_STYLE}`;

// A guide's own text may set words in **bold**; everything is escaped first.
const rich = (t) => esc(t).replace(/\*\*(.+?)\*\*/g, '<b>$1</b>');
// French decimals in a figure (« 0,2 km ») read as English ones.
const enNum = (t) => String(t ?? '').replace(/(\d),(\d)/g, '$1.$2');
// One element in both languages: French content, English in data-en when it differs.
const bi = (tag, fr, enText, attrs = '') => {
  const frHtml = rich(fr);
  const enHtml = enText == null ? null : rich(enText);
  return `<${tag}${attrs}${enHtml !== null && enHtml !== frHtml ? en(enHtml) : ''}>${frHtml}</${tag}>`;
};
const noteHtml = ([kind, text], enText) => {
  const [fr, enLabel] = NOTE_LABEL[kind] || [kind, kind];
  return `<p class="box ${esc(kind)}"${enText ? en(`<b>${esc(enLabel)}:</b> ${rich(enText)}`) : ''}><b>${esc(fr)} :</b> ${rich(text)}</p>`;
};

// The download links come in pairs: the French PDF, and the English one shown instead when the
// page is read in English (html.en, set by the FR/EN switch).
const pdfLinks = (key, pdf, pdfEn, cls, fr, enLabel) => (pdf
  ? `<a class="${cls} fr-only" href="${esc(pdf)}" download data-track="guide-download" data-id="${esc(key)}">${esc(fr)}</a>${pdfEn ? `<a class="${cls} en-only" href="${esc(pdfEn)}" download data-track="guide-download" data-id="${esc(key)}-en">${esc(enLabel)}</a>` : ''}`
  : '');

function payBox(key, pdf, amount, what, whatEn, pdfEn) {
  const pay = safeUrl(PAY[key]);
  const free = (cls, fr, enLabel) => pdfLinks(key, pdf, pdfEn, cls, fr, enLabel);
  if (!pay) return pdf ? `<div class="actions">${free('btn', 'Télécharger la fiche (PDF)', 'Download the sheet (PDF)')}</div>` : '';
  return `<div class="pwyw">
${bi('p', `Prix libre — ${amount} € conseillés`, `Pay what you like — €${amount} suggested`, ' class="pwyw-title"')}
${bi('p', what || 'Cette fiche est gratuite. Si elle vous plaît, payez-la ce que vous voulez : c’est ce qui finance l’agenda, sans publicité.', whatEn || 'This sheet is free. If you like it, pay what you want for it: that is what funds the agenda, with no advertising.')}
<div class="actions">${bi('a', 'Choisir mon prix', 'Choose my price', ` class="btn" href="${esc(pay)}" rel="noopener" data-track="guide-pay" data-id="${esc(key)}"`)}${free('free', 'Télécharger sans payer', 'Download without paying')}</div>
${bi('p', 'Paiement sécurisé chez Stripe, à partir de 2 €, puis téléchargement immédiat. Fontainebleau Live est édité par une entreprise : pas de reçu fiscal.', 'Secure payment with Stripe, from €2, then instant download. Fontainebleau Live is published by a company: no tax receipt.', ' class="note"')}
</div>`;
}

function stepHtml(st, se = {}) {
  const notes = (st.notes || []).map((n, i) => noteHtml(n, (se.notes || [])[i])).join('');
  const img = st.img ? `<figure><img src="${esc(st.img.src)}" width="${st.img.w}" height="${st.img.h}" alt="${esc(st.img.alt)}" loading="lazy"></figure>` : '';
  const body = st.title
    ? `${bi('h3', st.title, se.title)}${st.sub ? bi('p', st.sub, se.sub, ' class="sub"') : ''}<ul>${st.items.map((it, i) => bi('li', it, (se.items || [])[i])).join('')}</ul>`
    : `${bi('p', st.text, se.text)}${bi('p', [st.dist, st.time].filter(Boolean).join(' · '), enNum([se.dist || st.dist, st.time].filter(Boolean).join(' · ')), ' class="sub"')}`;
  return `<li><span class="k" aria-hidden="true">${esc(st.k)}</span><div>${body}${notes}${img}</div></li>`;
}

function gameHtml(g, ge = {}) {
  if (!g) return '';
  const list = (items, itemsEn = []) => `<ul class="checks">${items.map((it, i) => bi('li', it, itemsEn[i])).join('')}</ul>`;
  const ex = ge.extra || {};
  return `<div class="game">${bi('h3', g.title, ge.title)}${g.intro ? bi('p', g.intro, ge.intro) : ''}${list(g.items, ge.items)}${g.extra ? `<p class="riddle">${bi('b', g.extra.title, ex.title)}</p>${list(g.extra.items, ex.items)}` : ''}${(g.riddles || []).map(([q, hint], i) => { const [qe, he] = (ge.riddles || [])[i] || []; return `<p class="riddle">${bi('b', q, qe)}${bi('span', hint, he, ' class="sub"')}</p>`; }).join('')}${g.answer ? `<details>${bi('summary', 'Réponses pour les parents', 'Answers for the grown-ups')}${bi('p', g.answer, ge.answer)}</details>` : ''}</div>`;
}

function routeHtml(r, re = {}) {
  const notes = (r.notes || []).map((n, i) => noteHtml(n, (re.notes || [])[i])).join('');
  return `<section class="route">
${bi('h2', `${r.num ? `${r.num}. ` : ''}${r.title}`, re.title && `${r.num ? `${r.num}. ` : ''}${re.title}`)}${r.sub ? `
${bi('p', r.sub, re.sub, ' class="sub"')}` : ''}
<figure><img src="${esc(r.map.src)}" width="${r.map.w}" height="${r.map.h}" alt="${esc(r.map.alt)}" loading="lazy">${bi('figcaption', `Carte : ${OSM}`, 'Map: © OpenStreetMap contributors')}</figure>
<ol class="steps">${r.steps.map((st, i) => stepHtml(st, (re.steps || [])[i])).join('')}</ol>${r.total ? `
${bi('p', r.total.join(' · '), re.total && enNum([re.total, ...r.total.slice(1)].join(' · ')), ' class="tot"')}` : ''}${notes}${gameHtml(r.game, re.game)}
</section>`;
}

/** The children's card: the forest game, with four of its drawings (the same as on the home page). */
const KIDS_ICONS = ['cerf', 'sanglier', 'renard', 'hulotte'];
function kidsPromo() {
  const icons = KIDS_ICONS.map((k) => ANIMALS.find((x) => x.key === k)).filter((x) => x && x.icon);
  return `<a class="kids" href="/${FORET_DIR}/" data-track="forest-promo"><span class="kids-icons" aria-hidden="true">${icons.map((a) => `<img src="${esc(a.icon)}" width="40" height="40" alt="" loading="lazy">`).join('')}</span><span class="kids-txt">${bi('span', 'Pour les enfants · 6-11 ans', 'For the children · ages 6-11', ' class="kids-kicker"')}${bi('b', 'Le jeu des animaux de la forêt', 'The forest animals game')}${bi('small', '10 devinettes sur le téléphone, et un carnet à imprimer', '10 riddles on your phone, and a booklet to print')}</span>${bi('span', 'Jouer →', 'Play →', ' class="kids-go"')}</a>`;
}

/** The game's card (23/11, item 116e): Fontainebleau Live Collection, /jeu/. Same as the home page's. */
function gamePromo() {
  return `<a class="game-promo" href="/${JEU_DIR}/" data-track="game-promo"><img src="/public/assets/img/brand/Icon-FLC-192.png" width="56" height="56" alt="" loading="lazy"><span class="gm-txt">${bi('span', 'Jeu de piste gratuit · en famille', 'Free treasure hunt · for families', ' class="gm-kicker"')}${bi('b', 'Fontainebleau Live Collection', 'Fontainebleau Live Collection')}${bi('small', 'En ville, en forêt et à Barbizon : collectionnez 40 lieux et leurs histoires, et jouez trois quêtes en famille ou entre amis. Sur téléphone.', 'In town, in the forest and in Barbizon: collect 40 places and their stories, and play three quests with family or friends. On your phone.')}</span>${bi('span', 'Jouer →', 'Play →', ' class="gm-go"')}</a>`;
}

/** The promotion card: every guide, or the ones given (a commune's page). */
function guidesPromo(list = GUIDES, heading = ['Les balades d’un Bellifontain', 'A local’s favourite outings']) {
  if (!list.length) return '';
  return `
<aside class="gp" aria-label="Balades">
${bi('p', 'Fiches gratuites · prix libre', 'Free guides · pay what you like', ' class="gp-kicker"')}
${bi('h2', heading[0], heading[1])}
${bi('p', 'Étapes, cartes, jeux pour les enfants.', 'Steps, maps, games for the children.')}
<ul class="gp-cards">${list.map((g) => `<li><a href="/${BALADES_DIR}/${g.slug}/" data-track="guide-promo" data-id="${esc(g.key)}"><img src="${esc(g.thumb)}" width="480" height="300" alt="" loading="lazy"><span class="gp-txt">${bi('span', g.mode, g.en.mode, ' class="gp-mode"')}${bi('b', g.title, g.en.title)}${bi('small', g.teaser[0], g.teaser[1])}</span></a></li>`).join('')}</ul>
${kidsPromo()}
${gamePromo()}
${bi('a', 'Toutes les balades →', 'All the guides →', ` class="gp-all" href="/${BALADES_DIR}/"`)}
</aside>`;
}

function guidePage(g, towns = []) {
  const ge = g.en;
  const ov = g.overview, ove = ge.overview;
  const others = GUIDES.filter((o) => o !== g);
  const many = g.routes.length > 1;
  const body = `<nav class="crumbs">${bi('a', 'Accueil', 'Home', ' href="/"')} › ${bi('a', 'Balades', 'Guides', ` href="/${BALADES_DIR}/"`)}</nav>
${bi('p', `Fiche balade · ${g.mode} · n°${g.num}`, `Guide · ${ge.mode} · No. ${g.num}`, ' class="kicker"')}
${bi('h1', g.title, ge.title)}
${bi('p', g.subtitle, ge.subtitle, ' class="lead"')}
<ul class="facts">${g.facts.map(([k, v], i) => `<li>${bi('b', k, ge.facts[i][0])}${bi('span', v, ge.facts[i][1])}</li>`).join('')}</ul>
${payBox(g.key, g.pdf, SUGGESTED.guide, '', '', g.pdfEn)}
${bi('h2', `Pourquoi ${many ? 'ces balades' : 'ce parcours'} ?`, `Why ${many ? 'these routes' : 'this walk'}?`)}
<blockquote class="why">${bi('span', g.why, ge.why)}${bi('span', '— Hugues, Bellifontain', '— Hugues, a Fontainebleau local', ' class="why-by"')}</blockquote>
${bi('h2', 'Avant de partir', 'Before you go')}
<ul>${g.before.map((b, i) => bi('li', b, ge.before[i])).join('')}</ul>
${bi('h2', 'En un coup d’œil', 'At a glance')}
<div class="tbl"><table class="ov"><thead><tr>${ov.head.map((h, i) => bi('th', h, ove.head[i], ' scope="col"')).join('')}</tr></thead><tbody>${ov.rows.map((r, i) => `<tr>${r.map((c, j) => bi('td', c, ove.rows[i][j])).join('')}</tr>`).join('')}${ov.total ? `<tr class="total">${ov.total.map((c, j) => bi('td', c, (ove.total || [])[j])).join('')}</tr>` : ''}</tbody></table></div>
${g.routes.map((r, i) => routeHtml(r, ge.routes[i])).join('\n')}${g.more ? `
${bi('h2', g.more.title, ge.more.title)}
<ul class="list">${g.more.items.map(([name, text], i) => `<li>${bi('b', name, ge.more.items[i][0])}${bi('small', text, ge.more.items[i][1])}</li>`).join('')}</ul>${g.more.note ? `
${bi('p', g.more.note, ge.more.note, ' class="note"')}` : ''}` : ''}
${bi('h2', 'Sur le parcours en ce moment', 'Along the way right now')}
${bi('p', 'Les sorties à venir, mises à jour chaque jour :', 'Upcoming outings, updated every day (in French):')}
<div class="actions">${towns.map((c) => `<a class="btn alt" href="/${CITIES_DIR}/${c.slug}/">${esc(c.name)}</a>`).join('')}${bi('a', 'Ce week-end', 'This weekend', ` class="btn alt" href="/${WEEKEND_DIR}/"`)}</div>
${payBox(g.key, g.pdf, SUGGESTED.guide, '', '', g.pdfEn)}
<p class="note">${bi('span', `Le parcours personnel d’un Bellifontain, fait et refait ${g.mode.toLowerCase()}. Infos indicatives, vérifiées en ${g.checked} : horaires, travaux et fermetures changent, vérifiez avant de partir.`, `A Fontainebleau local’s own route, done again and again ${ge.mode.toLowerCase()}. For guidance only, checked in ${g.checked}: opening hours, roadworks and closures change, check before you set off.`)} <a href="${FEEDBACK_FORM}" rel="noopener" target="_blank"${en('Report a mistake on the route')}>Une erreur sur le parcours ? Signalez-la</a>.</p>
${kidsPromo()}
${bi('h2', 'Les autres fiches', 'The other guides')}
<ul class="list">${others.map((o) => `<li>${bi('a', o.title, o.en.title, ` href="/${BALADES_DIR}/${o.slug}/"`)}${bi('small', o.subtitle, o.en.subtitle)}</li>`).join('')}</ul>`;
  const canonical = `${SITE_URL}/${BALADES_DIR}/${g.slug}/`;
  const lc = (s) => `${s.charAt(0).toLowerCase()}${s.slice(1)}`;
  return layout({
    title: `${g.title} : ${lc(g.subtitle)} | Fontainebleau Live`,
    titleEn: `${ge.title}: ${lc(ge.subtitle)} | Fontainebleau Live`,
    description: truncate(g.description, 155),
    canonical,
    body,
    ld: {
      '@context': 'https://schema.org',
      '@type': 'TouristTrip',
      name: g.title,
      description: g.description,
      url: canonical,
      touristType: 'Familles',
      provider: { '@type': 'Organization', name: 'Fontainebleau Live', url: `${SITE_URL}/` },
      itinerary: { '@type': 'ItemList', itemListElement: ov.rows.map((r, i) => ({ '@type': 'ListItem', position: i + 1, name: r[0].replace(/^\d+\.\s*/, '') })) },
    },
  }).replace('</style>', `${GUIDE_STYLE}\n${KIDS_STYLE}\n</style>`);
}

function guidesIndex() {
  const body = `<nav class="crumbs">${bi('a', 'Accueil', 'Home', ' href="/"')}</nav>
${bi('h1', 'Balades à Fontainebleau : à pied, à vélo, en voiture', 'Fontainebleau outings: on foot, by bike, by car')}
${bi('p', 'Trois fiches écrites et parcourues par un Bellifontain, pour découvrir Fontainebleau et ses environs en famille : la ville impériale à pied, la forêt à vélo, les villages de peintres et la vallée du Loing en voiture. Chaque étape est sur la page ; la fiche PDF, avec ses cartes et ses jeux pour les enfants, s’imprime ou se garde sur le téléphone.', 'Three guides written and tried out by a Fontainebleau local, to discover Fontainebleau and around with the family: the imperial town on foot, the forest by bike, the painters’ villages and the Loing valley by car. Every step is on the page; the PDF sheet, with its maps and games for the children, can be printed or kept on your phone.')}
${guidesPromo(GUIDES, ['Les trois fiches', 'The three guides']).replace(/<a class="gp-all"[^]*?<\/a>\n/, '')}
${payBox('pack', '', SUGGESTED.pack, 'Les trois fiches sont gratuites, chacune sur sa page. Si elles vous plaisent, vous pouvez les payer ensemble, le montant de votre choix : c’est ce qui finance l’agenda, sans publicité.', 'The three guides are free, each on its own page. If you like them, you can pay for them together, whatever amount you choose: that is what funds the agenda, with no advertising.')}
${bi('p', 'Infos indicatives : horaires, travaux et fermetures changent, vérifiez avant de partir. Accès à la forêt : certains secteurs peuvent être fermés, voir onf.fr.', 'For guidance only: opening hours, roadworks and closures change, check before you set off. Forest access: some areas may be closed, see onf.fr.', ' class="note"')}
<div class="actions">${bi('a', 'Que faire ce week-end ?', 'What’s on this weekend?', ` class="btn alt" href="/${WEEKEND_DIR}/"`)}${bi('a', 'Que faire à Fontainebleau ?', 'What’s on in Fontainebleau?', ` class="btn alt" href="/${CITIES_DIR}/fontainebleau/"`)}</div>`;
  return layout({
    title: 'Balades à Fontainebleau en famille : à pied, à vélo, en voiture | Fontainebleau Live',
    titleEn: 'Family outings around Fontainebleau: on foot, by bike, by car | Fontainebleau Live',
    description: 'Trois fiches balades en famille autour de Fontainebleau, écrites et parcourues par un Bellifontain : la ville à pied, la forêt à vélo, Barbizon et la vallée du Loing en voiture. PDF à prix libre.',
    canonical: `${SITE_URL}/${BALADES_DIR}/`,
    body,
    toTop: false,
  }).replace('</style>', `${GUIDE_STYLE}\n${PROMO_STYLE}\n</style>`);
}

// Where Stripe sends a visitor after paying (?fiche=<key>). noindex, but counted: the page view
// is the one place a completed payment shows in GoatCounter. Without JavaScript it lists all
// three sheets; the script puts the one just paid first.
function thanksPage() {
  const body = `${bi('h1', 'Merci !', 'Thank you!')}
${bi('p', 'Votre paiement est bien reçu : il finance l’agenda, qui reste gratuit et sans publicité. Stripe vous envoie le reçu par e-mail.', 'Your payment has been received: it funds the agenda, which stays free and without advertising. Stripe will email you the receipt.')}
<ul class="list thanks">${GUIDES.map((g) => `<li data-fiche="${esc(g.key)}">${bi('b', g.title, g.en.title)}${bi('small', g.subtitle, g.en.subtitle)}<div class="actions">${pdfLinks(g.key, g.pdf, g.pdfEn, 'btn', 'Télécharger la fiche (PDF)', 'Download the sheet (PDF)')}${bi('a', 'Voir la page', 'See the page', ` class="btn alt" href="/${BALADES_DIR}/${g.slug}/"`)}</div></li>`).join('')}
<li data-fiche="carnet-foret">${bi('b', 'Carnet d’explorateur de la forêt', 'The forest explorer’s booklet')}${bi('small', 'Coloriages, traces, jeux et diplôme · 6-11 ans', 'Colouring, tracks, games and a diploma · ages 6-11')}<div class="actions">${pdfLinks('carnet-foret', CARNET.pdf, CARNET.pdfEn, 'btn', 'Télécharger le carnet (PDF)', 'Download the booklet (PDF)')}${bi('a', 'Voir la page', 'See the page', ` class="btn alt" href="/${FORET_DIR}/"`)}</div></li></ul>
<p class="note">${bi('span', 'Un souci de paiement ou de téléchargement ? Écrivez-nous depuis la page', 'A problem with the payment or the download? Write to us from the page')} <a href="/mentions-legales/"${en('Legal notice')}>Mentions légales</a>.</p>
<script>
(function () {
  var k = new URLSearchParams(location.search).get('fiche');
  var li = k && document.querySelector('.thanks li[data-fiche="' + k.replace(/[^a-z-]/g, '') + '"]');
  if (li) { li.classList.add('is-yours'); li.parentNode.insertBefore(li, li.parentNode.firstChild); }
})();
</script>`;
  return layout({
    title: 'Merci ! | Fontainebleau Live',
    titleEn: 'Thank you! | Fontainebleau Live',
    description: 'Merci pour votre soutien à Fontainebleau Live.',
    canonical: `${SITE_URL}/${BALADES_DIR}/merci/`,
    body,
    noindex: true,
    count: true,
    toTop: false,
  }).replace('</style>', `${GUIDE_STYLE}\n</style>`);
}

/** On a commune page: the promotion card, with the guides that pass through it. */
function guidesHtml(c) {
  return guidesPromo(GUIDES.filter((g) => g.towns.includes(c.slug)), [`Balades à ${c.name} et alentour`, `Outings in and around ${c.name}`]);
}

// ───────────────────────────── /foret/ (item 107, 02/11) ─────────────────────────────
// The forest animals game for children, from scripts/foret.js: one riddle per animal, three
// choices, a « Le savais-tu ? » card after each answer, a score to share. Free, phone first, no
// dependency and no network call. The script builds the game with textContent only; every card
// is also written into the page (in a <details>, since they are the answers), for search engines
// and for a browser without JavaScript. Bilingual like /balades/: the static text by data-en, the
// game by its own strings, redrawn when the FR/EN switch changes the root's class.

const FORET_DIR = 'foret';
const FORET_STYLE = `.kicker{font-size:13px;font-weight:700;letter-spacing:.06em;text-transform:uppercase;color:var(--accent-ink);margin:0 0 4px}
.lead{font-size:1.1rem;margin:0 0 8px}
.quiz{background:var(--paper);border:1px solid var(--line);border-radius:14px;padding:16px;margin:16px 0 24px;min-height:300px}
.q-top{display:flex;justify-content:space-between;font-size:14px;font-weight:700;color:var(--muted)}
.q-bar{height:6px;background:var(--line);border-radius:3px;overflow:hidden;margin:6px 0 12px}
.q-bar i{display:block;height:100%;background:var(--ink);transition:width .3s}
.q-big{font-size:56px;line-height:1.2;text-align:center;margin:0}
.q-who{text-align:center;font-size:13px;font-weight:700;letter-spacing:.06em;text-transform:uppercase;color:var(--accent-ink);margin:4px 0}
.q-riddle{font-size:1.15rem;text-align:center;color:var(--ink);margin:0 0 16px;min-height:5.6em}
.q-choices{display:grid;gap:10px}
.q-choices button{font:inherit;font-size:1.05rem;font-weight:600;display:flex;align-items:center;gap:10px;min-height:52px;padding:8px 14px;border:2px solid var(--line);border-radius:12px;background:#f7f5ef;color:var(--ink);cursor:pointer;text-align:left}
.q-choices button .e{font-size:1.6rem;line-height:1}
.q-choices button .e img{display:block;width:34px;height:34px}
.q-big img{display:block;width:72px;height:72px;margin:0 auto}
.q-trio{display:flex;justify-content:center;gap:12px}.q-trio img{margin:0}
.animals h3 img{width:28px;height:28px;vertical-align:-6px;margin-right:4px}
.q-choices button.is-right{border-color:#3d8b40;background:#e6f2e3}
.q-choices button.is-wrong{border-color:#c0492f;background:#f9e3df}
.q-choices button:disabled{cursor:default}
.q-choices button:focus-visible,.q-go:focus-visible{outline:3px solid var(--accent-ink);outline-offset:2px}
.q-fact{margin-top:14px;padding:12px 14px;border-radius:10px;background:#f2ede1;min-height:12.5em}
.q-fact.is-wait{background:transparent;border:2px dashed var(--line);color:var(--muted)}
.q-fact.is-wait b{color:var(--muted)}
.q-go:disabled{opacity:.35;cursor:default}
@media (min-width:560px){.q-fact{min-height:7.5em}.q-riddle{min-height:3.6em}}
.q-fact b{display:block;font-size:1.1rem;color:var(--ink);margin-bottom:4px}
.q-fact p{margin:0}
.q-go{display:block;font:inherit;font-size:1.05rem;font-weight:700;margin-top:12px;width:100%;min-height:48px;border:2px solid var(--ink);border-radius:12px;background:var(--ink);color:#fff;cursor:pointer}
.q-go.alt{background:transparent;color:var(--ink)}
.q-start,.q-end{text-align:center}
.q-score:focus,.q-who:focus{outline:none}
.q-score{font-size:3rem;font-weight:700;color:var(--ink);margin:0;line-height:1.1}
.q-msg{font-size:1.15rem;margin:4px 0 8px}
.q-note{font-size:14px;color:var(--muted);min-height:1.4em;margin:8px 0 0}
.animals{list-style:none;margin:12px 0 0;padding:0}
.animals li{padding:10px 0;border-bottom:1px solid var(--line)}
.animals h3{margin:0;font-size:1.05rem;color:var(--ink)}
.animals p{margin:4px 0 0}
details.answers summary{cursor:pointer;font-weight:700;color:var(--ink)}
.q-carnet{display:block;margin-top:12px;font-weight:700;color:var(--ink)}
.carnet{display:flex;gap:16px;align-items:flex-start;background:linear-gradient(160deg,#f6f1e4 0%,#efe6cf 100%);border:1px solid #e3d6b4;border-radius:14px;padding:16px;margin:24px 0}
.carnet img{flex:none;width:80px;height:auto;border-radius:4px;box-shadow:0 1px 4px rgba(0,0,0,.2)}
@media (min-width:480px){.carnet img{width:110px}}
.carnet h2{margin:0 0 4px;font-size:1.3rem}
.carnet ul{margin:6px 0 10px;padding-left:18px;font-size:15px}
.pwyw{background:var(--paper);border:1.5px solid var(--accent-ink);border-radius:12px;padding:14px 16px;margin:12px 0 0}
.pwyw-title{font-weight:700;color:var(--ink);margin:0 0 4px;font-size:1.1rem}
.pwyw .actions{align-items:center;margin:12px 0 8px}
.pwyw .free{color:var(--ink);font-size:15px}
@media (min-width:560px){.q-choices{grid-template-columns:repeat(3,1fr)}.q-choices button{flex-direction:column;justify-content:center;text-align:center}}
html.en .fr-only,html:not(.en) .en-only{display:none}`;

// The game's own strings (the static page uses data-en).
const FORET_STRINGS = {
  fr: {
    intro: '10 devinettes pour reconnaître les animaux de la forêt. Prêt, petit explorateur ?',
    start: 'Jouer', q: 'Question', score: 'Score', who: 'Qui suis-je ?', right: 'Bravo !', wrong: 'Raté ! C’était',
    know: 'Le savais-tu ?', next: 'Question suivante', last: 'Voir mon score', yours: 'Ton score',
    best: 'Expert de la forêt ! 🏆', good: 'Bel explorateur ! 🌳', try: 'Apprenti explorateur : rejoue pour tout trouver ! 🌱',
    share: 'Partager mon score', copied: 'Lien copié : colle-le dans un message !', again: 'Rejouer',
    shareText: 'J’ai reconnu {n} animaux sur 10 de la forêt de Fontainebleau. Et toi ?',
    carnet: '📥 Le carnet d’explorateur à imprimer : coloriages, traces, bingo →',
    answer: 'Réponse', wait: 'Choisis un animal ci-dessus : la réponse et une anecdote s’afficheront ici.',
  },
  en: {
    intro: '10 riddles to recognise the animals of the forest. Ready, little explorer?',
    start: 'Play', q: 'Question', score: 'Score', who: 'Who am I?', right: 'Well done!', wrong: 'Not quite! It was',
    know: 'Did you know?', next: 'Next question', last: 'See my score', yours: 'Your score',
    best: 'Forest expert! 🏆', good: 'Great explorer! 🌳', try: 'Apprentice explorer: play again to find them all! 🌱',
    share: 'Share my score', copied: 'Link copied: paste it into a message!', again: 'Play again',
    shareText: 'I recognised {n} out of 10 animals of the Forest of Fontainebleau. Can you beat me?',
    carnet: '📥 The printable explorer’s booklet: colouring, tracks, bingo →',
    answer: 'Answer', wait: 'Pick an animal above: the answer and a fun fact will show here.',
  },
};

const FORET_SCRIPT = `(function () {
  var box = document.getElementById('quiz');
  var data = JSON.parse(document.getElementById('quiz-data').textContent);
  var root = document.documentElement;
  var byKey = {};
  data.animals.forEach(function (a) { byKey[a.key] = a; });
  var lang = function () { return root.className === 'en' ? 'en' : 'fr'; };
  var s = function (k) { return data.t[lang()][k]; };
  var f = function (a, k) { return lang() === 'en' ? a.en[k] : a[k]; };
  var order = [], at = 0, score = 0, picked = null, choices = [], state = 'start', note = '';

  function shuffle(x) {
    x = x.slice();
    for (var j = x.length - 1; j > 0; j--) { var r = Math.floor(Math.random() * (j + 1)); var t = x[j]; x[j] = x[r]; x[r] = t; }
    return x;
  }
  function count(name) {
    try { if (window.goatcounter && typeof window.goatcounter.count === 'function') window.goatcounter.count({ path: name, title: name, event: true }); } catch (e) { /* never worth an error */ }
  }
  function el(tag, cls, text, parent) {
    var n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    if (parent) parent.appendChild(n);
    return n;
  }
  // The animal's picture when it has one (item 107c), its emoji otherwise.
  function picture(a, parent) {
    if (!a.icon) { parent.textContent = a.emoji; return; }
    var im = el('img', null, null, parent);
    im.src = a.icon; im.alt = ''; im.width = 72; im.height = 72;
  }
  function button(cls, text, parent, fn) {
    var b = el('button', cls, text, parent);
    b.type = 'button';
    b.addEventListener('click', fn);
    return b;
  }
  function begin() {
    order = shuffle(data.animals.map(function (a) { return a.key; }));
    at = 0; score = 0; note = '';
    ask();
  }
  function ask() {
    picked = null;
    choices = shuffle(byKey[order[at]].choices);
    state = 'question';
    render(true);
  }
  function share() {
    var text = s('shareText').replace('{n}', score);
    var url = location.origin + location.pathname;
    count('forest-share');
    if (navigator.share) {
      navigator.share({ title: document.title, text: text, url: url }).catch(function () { /* closed */ });
    } else if (navigator.clipboard) {
      navigator.clipboard.writeText(text + ' ' + url).then(function () { note = s('copied'); render(); }, function () { /* refused */ });
    }
  }
  function render(focus) {
    box.textContent = '';
    if (state === 'start') {
      var st = el('div', 'q-start', null, box);
      // Three of the drawings (item 107e), each falling back to its emoji.
      var trio = el('p', 'q-big q-trio', null, st);
      ['cerf', 'renard', 'hulotte'].forEach(function (k) { if (byKey[k]) picture(byKey[k], el('span', null, null, trio)); });
      el('p', 'q-msg', s('intro'), st);
      button('q-go', s('start'), st, function () { count('forest-play'); begin(); });
      return;
    }
    if (state === 'end') {
      var end = el('div', 'q-end', null, box);
      el('p', 'q-who', s('yours'), end);
      var total = el('p', 'q-score', score + ' / ' + order.length, end);
      el('p', 'q-msg', score >= 9 ? s('best') : score >= 6 ? s('good') : s('try'), end);
      if (navigator.share || navigator.clipboard) button('q-go', s('share'), end, share);
      button('q-go alt', s('again'), end, begin);
      el('p', 'q-note', note, end).setAttribute('role', 'status');
      el('a', 'q-carnet', s('carnet'), end).href = '#carnet';
      if (focus) { total.setAttribute('tabindex', '-1'); total.focus(); }
      return;
    }
    var a = byKey[order[at]];
    var top = el('div', 'q-top', null, box);
    el('span', null, s('q') + ' ' + (at + 1) + ' / ' + order.length, top);
    el('span', null, s('score') + ' : ' + score, top);
    var bar = el('div', 'q-bar', null, box);
    el('i', null, null, bar).style.width = ((at + (picked ? 1 : 0)) / order.length * 100) + '%';
    var big = el('p', 'q-big', null, box);
    if (picked) picture(a, big); else big.textContent = '❓';
    var who = el('p', 'q-who', s('who'), box);
    el('p', 'q-riddle', f(a, 'riddle'), box);
    var list = el('div', 'q-choices', null, box);
    choices.forEach(function (k) {
      var c = byKey[k];
      var b = el('button', null, null, list);
      b.type = 'button';
      var e = el('span', 'e', null, b);
      e.setAttribute('aria-hidden', 'true');
      picture(c, e);
      el('span', null, f(c, 'name'), b);
      if (picked) {
        b.disabled = true;
        if (k === a.key) b.className = 'is-right';
        else if (k === picked) b.className = 'is-wrong';
      } else {
        b.addEventListener('click', function () {
          picked = k;
          if (k === a.key) score++;
          render(true);
        });
      }
    });
    var last = at === order.length - 1;
    // Before the answer, the answer box and the button are already there, empty: the page below
    // the game never moves between a question and its answer (02/11, project lead).
    if (!picked) {
      var wait = el('div', 'q-fact is-wait', null, box);
      el('b', null, s('answer'), wait);
      el('p', null, s('wait'), wait);
      button('q-go', last ? s('last') : s('next'), box, function () {}).disabled = true;
      if (focus && at > 0) { who.setAttribute('tabindex', '-1'); who.focus(); }
      return;
    }
    var fact = el('div', 'q-fact', null, box);
    fact.setAttribute('role', 'status');
    el('b', null, picked === a.key ? s('right') + ' ' + f(a, 'name') + '.' : s('wrong') + ' ' + f(a, 'name').replace(/^(Le |La |L’|The )/, function (m) { return m.toLowerCase(); }) + '.', fact);
    el('p', null, s('know') + ' ' + f(a, 'fact'), fact);
    var go = button('q-go', last ? s('last') : s('next'), box, function () {
      if (last) { state = 'end'; count('forest-end/' + score); render(true); } else { at++; ask(); }
    });
    if (focus) go.focus({ preventScroll: true });
  }
  // The FR/EN switch sets the root's class: redraw the current screen in the new language.
  new MutationObserver(function () { render(); }).observe(root, { attributes: true, attributeFilter: ['class'] });
  render();
})();`;

// The printable booklet (item 107, step 2, scripts/carnet-pdf.js): free download, and once a
// Stripe link is set in PAY['carnet-foret'] (scripts/balades.js), the same pay-what-you-want box
// as the guides.
function carnetBox() {
  const key = 'carnet-foret';
  const download = `<div class="actions">${pdfLinks(key, CARNET.pdf, CARNET.pdfEn, 'btn', 'Télécharger le carnet (PDF, 13 pages)', 'Download the booklet (PDF, 13 pages)')}</div>`;
  return `<aside class="carnet" id="carnet" aria-label="Carnet">
<img src="/public/foret/img/carnet-vignette.jpg" width="300" height="424" alt="" loading="lazy">
<div>${bi('p', 'À imprimer · gratuit', 'To print · free', ' class="kicker"')}
${bi('h2', 'Le carnet d’explorateur de la forêt', 'The forest explorer’s booklet')}
<ul>${[
    ['Cinq gravures anciennes à colorier : cerf, sanglier, chevreuil, renard, blaireau', 'Five old engravings to colour: red deer, wild boar, roe deer, fox, badger'],
    ['Qui a laissé cette trace ? Le bingo de la balade, le frottage de feuilles', 'Whose tracks are these? The walk’s bingo, leaf rubbing'],
    ['Quelle est cette feuille ? Chêne, hêtre, châtaignier ou pin', 'Which leaf is this? Oak, beech, sweet chestnut or pine'],
    ['Mots mêlés, labyrinthe, devinettes et diplôme d’explorateur', 'Word search, maze, riddles and an explorer’s diploma'],
  ].map(([fr, enText]) => bi('li', fr, enText)).join('')}</ul>
${safeUrl(PAY[key]) ? payBox(key, CARNET.pdf, SUGGESTED.carnet, 'Ce carnet est gratuit. S’il vous a plu, payez-le ce que vous voulez : c’est ce qui finance l’agenda, sans publicité.', 'This booklet is free. If you like it, pay what you want for it: that is what funds the agenda, with no advertising.', CARNET.pdfEn) : download}</div>
</aside>`;
}

function foretPage(today) {
  const data = {
    animals: ANIMALS.map(({ key, emoji, icon, name, riddle, choices, fact, en: e }) => ({ key, emoji, icon, name, riddle, choices, fact, en: { name: e.name, riddle: e.riddle, fact: e.fact } })),
    t: FORET_STRINGS,
  };
  const body = `<nav class="crumbs">${bi('a', 'Accueil', 'Home', ' href="/"')} › ${bi('a', 'Balades', 'Guides', ` href="/${BALADES_DIR}/"`)}</nav>
${bi('p', 'Jeu gratuit · 6-11 ans', 'Free game · ages 6-11', ' class="kicker"')}
${bi('h1', 'Les animaux de la forêt de Fontainebleau : le jeu des petits explorateurs', 'The animals of the Forest of Fontainebleau: a game for little explorers')}
${bi('p', 'Cerf, sanglier, écureuil, chouette… Dix devinettes pour apprendre à reconnaître les animaux qui vivent dans la forêt, avant ou après une balade. Une anecdote après chaque réponse.', 'Red deer, wild boar, squirrel, owl… Ten riddles to learn the animals that live in the forest, before or after a walk. A fun fact after every answer.', ' class="lead"')}
<section class="quiz" id="quiz">
<noscript>${bi('p', 'Le jeu a besoin de JavaScript. Les dix animaux et leurs anecdotes sont plus bas.', 'The game needs JavaScript. The ten animals and their fun facts are below.')}</noscript>
</section>
<script type="application/json" id="quiz-data">${JSON.stringify(data).replace(/</g, '\\u003c')}</script>
${carnetBox()}
${aventSeason(today) ? `<p class="av-link"><a href="/${AVENT_DIR}/"${en(`🎄 The forest Advent calendar ${aventYear(today)}: one animal a day until Christmas`)}>🎄 Le calendrier de l’Avent ${aventYear(today)} de la forêt : un animal par jour jusqu’à Noël</a></p>
` : ''}${bi('h2', 'En forêt, les bons gestes', 'Good manners in the forest')}
<ul>${RULES.map(([fr, enText]) => bi('li', fr, enText)).join('')}</ul>
<details class="answers">
${bi('summary', 'Les 10 animaux du jeu (attention, ce sont les réponses !)', 'The 10 animals of the game (careful, these are the answers!)')}
<ul class="animals">${ANIMALS.map((a) => `<li>${a.icon ? `<h3${en(`<img src="${esc(a.icon)}" alt="" width="28" height="28">${esc(a.en.name)}`)}><img src="${esc(a.icon)}" alt="" width="28" height="28" loading="lazy">${esc(a.name)}</h3>` : bi('h3', `${a.emoji} ${a.name}`, `${a.emoji} ${a.en.name}`)}${bi('p', a.riddle, a.en.riddle)}${bi('p', `Le savais-tu ? ${a.fact}`, `Did you know? ${a.en.fact}`)}</li>`).join('')}</ul>
</details>
${bi('h2', 'Et maintenant, en vrai ?', 'Now, for real?')}
${bi('p', 'Les balades d’un Bellifontain, avec des mini-jeux pour les enfants à chaque étape, et les sorties nature du moment :', 'A local’s favourite outings, with mini-games for the children at every step, and what’s on in nature right now:')}
<div class="actions">${bi('a', 'La forêt à vélo', 'The forest by bike', ` class="btn" href="/${BALADES_DIR}/fontainebleau-a-velo/"`)}${bi('a', 'Toutes les balades', 'All the guides', ` class="btn alt" href="/${BALADES_DIR}/"`)}${bi('a', 'Ce week-end', 'This weekend', ` class="btn alt" href="/${WEEKEND_DIR}/"`)}</div>
<p class="note"><a href="${FEEDBACK_FORM}" rel="noopener" target="_blank"${en('Spotted a mistake? Tell us')}>Une erreur dans le jeu ? Signalez-la</a>.</p>
<p class="note"${en('Animal pictures: Fontainebleau Live, made with an AI. Booklet engravings: J. E. Ridinger, Rijksmuseum (CC0).')}>Images des animaux : Fontainebleau Live, créées avec une IA. Gravures du carnet : J. E. Ridinger, Rijksmuseum (CC0).</p>
<script>
${FORET_SCRIPT}
</script>`;
  return layout({
    title: 'Jeu : les animaux de la forêt de Fontainebleau pour les enfants | Fontainebleau Live',
    titleEn: 'Game: the animals of the Forest of Fontainebleau for children | Fontainebleau Live',
    description: 'Un jeu gratuit pour les enfants de 6 à 11 ans : dix devinettes pour reconnaître le cerf, le sanglier, l’écureuil, la chouette et les autres animaux de la forêt de Fontainebleau.',
    canonical: `${SITE_URL}/${FORET_DIR}/`,
    body,
    toTop: false,
  }).replace('</style>', `${FORET_STYLE}\n</style>`);
}

// ───────────────────────────── /calendrier-de-l-avent/ (19/11) ─────────────────────────────
// The forest Advent calendar, from scripts/avent.js: 24 doors, one a day from 1 December (the
// visitor's date, Europe/Paris), each with one of the twelve animals and, below, the Christmas
// outings of that day from the agenda. Without JavaScript every day is readable in the page; with
// it, a day shows only once its door is opened, and a door opens only on or after its date. What
// a visitor opened is kept in localStorage (a convenience: lost, the doors just close again).
// ?apercu=AAAA-MM-JJ plays the page as if it were that day, to check it before December.

const AVENT_DIR = 'calendrier-de-l-avent';
const AVENT_OUTINGS = 2;

/** The Advent on show: this year's, or last year's in January. */
/** Linked from the home page and /foret/ from 15 November to Epiphany only. */
const aventSeason = (today) => today.slice(5) >= '11-15' || today.slice(5) <= '01-06';
const aventYear = (today) => Number(today.slice(0, 4)) - (today.slice(5, 7) === '01' ? 1 : 0);

/** Christmas outings of one day, for its door: the « Noël » theme, short events only. */
function aventOutings(events, iso) {
  const noel = THEMES.find((t) => t.slug === 'noel');
  // One per town: the same evening is sometimes announced twice under two names.
  const seen = new Set();
  return picksOf(events.filter((e) => noel.match.test(themeKey(e.title)) && e.startDate <= iso && endOf(e) >= iso), 20)
    .filter((e) => !seen.has(e.citySlug) && seen.add(e.citySlug))
    .slice(0, AVENT_OUTINGS);
}

const AVENT_FAQ = [
  ['Le calendrier de l’Avent est-il gratuit ?', 'Oui, entièrement : pas d’inscription, pas de publicité dans les cases. Il suffit de revenir sur cette page chaque jour, du 1er au 24 décembre.'],
  ['Pour quel âge ?', 'Pour les enfants de 6 à 13 ans, à lire seuls ou avec un adulte. Les parents apprendront aussi des choses sur les animaux de la forêt en hiver.'],
  ['Peut-on ouvrir les cases en avance ?', 'Non : chaque case s’ouvre le jour venu. Une case oubliée reste ouverte les jours suivants, et tout le calendrier est ouvert après Noël.'],
];
const AVENT_FAQ_EN = [
  ['Is the Advent calendar free?', 'Yes, completely: no sign-up, no ads in the doors. Just come back to this page every day, from 1 to 24 December.'],
  ['What age is it for?', 'For children aged 6 to 13, to read alone or with an adult. Parents will learn about the forest animals in winter too.'],
  ['Can you open the doors early?', 'No: each door opens on its own day. A door you missed stays open on the days after, and the whole calendar is open after Christmas.'],
];

function aventDay(d, year, events) {
  const iso = `${year}-12-${String(d.day).padStart(2, '0')}`;
  const pic = `<img src="${esc(d.icon)}" alt="" width="56" height="56" loading="lazy">`;
  const img = d.kind === 'riddle' ? `<svg viewBox="0 0 40 40" width="56" height="56" aria-hidden="true">${AVENT_DECOR[d.decor]}</svg>` : pic;
  const head = d.kind === 'riddle'
    ? [`${d.day} décembre · Qui suis-je ?`, `${d.day} December · Who am I?`]
    : [`${d.day} décembre · ${d.name} en hiver`, `${d.day} December · ${d.en.name} in winter`];
  const body = d.kind === 'riddle'
    ? `${bi('p', d.riddle, d.en.riddle, ' class="av-riddle"')}
<details class="av-answer">${bi('summary', 'Voir la réponse', 'See the answer')}<div class="av-reveal">${pic}${bi('p', `**${d.name}** ! ${d.fact}`, `**${d.en.name}**! ${d.en.fact}`)}</div></details>`
    : bi('p', d.winter, d.en.winter);
  const out = aventOutings(events, iso);
  const outHtml = out.length
    ? `<p class="av-out"><span${en('Christmas outing that day:')}>Sortie de Noël ce jour-là :</span> ${out.map((e) => `<a href="${esc(e.pagePath)}">${esc(e.title)}</a> (${esc(e.city)})`).join(' · ')}</p>`
    : '';
  return `<section class="av-day" id="j${d.day}" data-day="${d.day}">
<div class="av-head">${img}<h3 tabindex="-1"${en(esc(head[1]))}>${esc(head[0])}</h3></div>
${body}
${outHtml}</section>`;
}

const AVENT_STYLE = `.kicker{font-size:13px;font-weight:700;letter-spacing:.06em;text-transform:uppercase;color:#a51a27;margin:0 0 4px}
.lead{font-size:1.1rem;margin:0 0 8px}
.av-board{margin:16px -4px 8px;padding:14px 10px;border-radius:16px;background:radial-gradient(circle at 20% 10%,#2d6a43 0%,#1d3b29 55%,#142a1d 100%);box-shadow:inset 0 0 0 3px #c99a2e}
.av-grid{display:grid;grid-template-columns:repeat(4,1fr);gap:8px}
@media (min-width:560px){.av-grid{grid-template-columns:repeat(6,1fr)}}
.av-door{position:relative;display:flex;align-items:center;justify-content:center;aspect-ratio:1;border-radius:10px;background:#f6f1e4;border:2px solid #e3d6b4;text-decoration:none;color:var(--ink);overflow:hidden;transition:transform .15s}
.av-door:nth-child(3n){background:#fbeaea;border-color:#efc9c9}
.av-door:nth-child(4n+1){background:#e8f1e3;border-color:#c8dcbf}
.av-door svg{width:58%;height:58%}
.av-n{position:absolute;top:3px;left:6px;font-weight:800;font-size:15px;color:#a51a27}
.av-door .av-pic{display:none;width:82%;height:82%;object-fit:contain}
.av-door.is-open{background:#fffdf7}
.av-door.is-open svg{display:none}
.av-door.is-open .av-pic{display:block}
.av-door[data-kind="riddle"].is-open:not(.is-revealed) svg{display:block;opacity:.45}
.av-door[data-kind="riddle"].is-open:not(.is-revealed) .av-pic{display:none}
.av-door[data-kind="riddle"].is-open:not(.is-revealed)::before{content:"?";position:absolute;font-size:2rem;font-weight:800;color:#a51a27}
.av-reveal{display:flex;gap:12px;align-items:flex-start;margin-top:8px}
.av-reveal img{flex:none;width:72px;height:72px}
.av-reveal p{margin:0}
.av-door.is-locked{opacity:.9}
.av-door.is-locked::after{content:"";position:absolute;inset:0;background:repeating-linear-gradient(135deg,transparent 0 10px,rgba(0,0,0,.03) 10px 20px)}
.av-door.is-today{box-shadow:0 0 0 3px #e9b949,0 0 14px #e9b949;animation:av-glow 1.6s ease-in-out infinite alternate}
@keyframes av-glow{from{box-shadow:0 0 0 3px #e9b949,0 0 6px #e9b949}to{box-shadow:0 0 0 3px #e9b949,0 0 18px #e9b949}}
.av-door.is-shake{animation:av-shake .4s}
@keyframes av-shake{25%{transform:translateX(-4px)}75%{transform:translateX(4px)}}
.av-door:focus-visible{outline:3px solid #e9b949;outline-offset:2px}
@media (prefers-reduced-motion:reduce){.av-door.is-today,.av-door.is-shake{animation:none}}
.av-status{min-height:1.6em;margin:10px 4px 0;color:#fff;font-weight:600;text-align:center}
.av-days{margin-top:8px}
.av-day{background:var(--paper);border:1px solid var(--line);border-radius:14px;padding:14px 16px;margin:12px 0}
.av-day.is-new{border-color:#e9b949;box-shadow:0 0 0 3px #f5e3b0}
.av-head{display:flex;align-items:center;gap:12px}
.av-head img,.av-head svg{flex:none;width:56px;height:56px}
.av-head h3{margin:0;font-size:1.1rem;color:var(--ink)}
.av-head h3:focus{outline:none}
.av-riddle{font-size:1.1rem;color:var(--ink)}
.av-day details summary{cursor:pointer;font-weight:700;color:#a51a27}
.av-out{font-size:15px;color:var(--muted);border-top:1px dashed var(--line);padding-top:8px;margin-bottom:0}
.av-empty{color:var(--muted)}
h3{font-size:1.05rem;margin:20px 0 4px;color:var(--ink)}`;

const AVENT_SCRIPT = `(function () {
  var root = document.getElementById('avent');
  if (!root) return;
  var Y = root.getAttribute('data-year');
  var pad = function (n) { return (n < 10 ? '0' : '') + n; };
  var today;
  try { today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Paris', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date()); } catch (e) { today = new Date().toISOString().slice(0, 10); }
  var preview = new URLSearchParams(location.search).get('apercu');
  if (preview && /^\\d{4}-\\d{2}-\\d{2}$/.test(preview)) today = preview;
  var key = 'avent-' + Y;
  var opened = {};
  try { opened = JSON.parse(localStorage.getItem(key) || '{}') || {}; } catch (e) { opened = {}; }
  var save = function () { try { localStorage.setItem(key, JSON.stringify(opened)); } catch (e) { /* not fatal */ } };
  var isEn = function () { return document.documentElement.className === 'en'; };
  var dayOf = function (d) { return Y + '-12-' + pad(d); };
  var status = document.getElementById('av-status');
  var empty = document.getElementById('av-empty');
  var doors = Array.prototype.slice.call(root.querySelectorAll('.av-door'));
  var sections = {};
  Array.prototype.forEach.call(document.querySelectorAll('.av-day'), function (s) { sections[s.getAttribute('data-day')] = s; });
  function say(fr, en) { if (status) status.textContent = isEn() ? en : fr; }
  function refresh() {
    var any = false;
    doors.forEach(function (door) {
      var d = Number(door.getAttribute('data-day'));
      var open = today >= dayOf(d);
      var done = open && opened[d];
      door.classList.toggle('is-locked', !open);
      door.classList.toggle('is-open', Boolean(done));
      door.classList.toggle('is-revealed', opened[d] === 2);
      door.classList.toggle('is-today', today === dayOf(d) && !done);
      if (sections[d]) sections[d].hidden = !done;
      if (done) any = true;
    });
    if (empty) empty.hidden = any;
  }
  function intro() {
    var first = dayOf(1);
    if (today < first) {
      var n = Math.round((Date.parse(first) - Date.parse(today)) / 86400000);
      say('Le calendrier s’ouvre le 1er décembre : encore ' + n + ' jour' + (n > 1 ? 's' : '') + ' de patience !', 'The calendar opens on 1 December: ' + n + ' more day' + (n > 1 ? 's' : '') + ' to wait!');
    } else if (today <= dayOf(24)) {
      var d = Number(today.slice(8, 10));
      say(opened[d] ? 'Case du jour ouverte. À demain !' : 'Aujourd’hui, ouvre la case n°' + d + ' !', opened[d] ? 'Today’s door is open. See you tomorrow!' : 'Today, open door number ' + d + '!');
    } else {
      say('Joyeux Noël ! Toutes les cases sont ouvertes.', 'Merry Christmas! Every door is open.');
    }
  }
  doors.forEach(function (door) {
    door.addEventListener('click', function (ev) {
      ev.preventDefault();
      var d = Number(door.getAttribute('data-day'));
      if (today < dayOf(d)) {
        door.classList.remove('is-shake');
        void door.offsetWidth;
        door.classList.add('is-shake');
        say('Patience ! Cette case s’ouvre le ' + d + (d === 1 ? 'er' : '') + ' décembre.', 'Patience! This door opens on ' + d + ' December.');
        return;
      }
      if (!opened[d]) opened[d] = 1;
      save();
      refresh();
      intro();
      var s = sections[d];
      if (!s) return;
      Array.prototype.forEach.call(document.querySelectorAll('.av-day.is-new'), function (x) { x.classList.remove('is-new'); });
      s.classList.add('is-new');
      s.scrollIntoView({ behavior: 'smooth', block: 'start' });
      var h = s.querySelector('h3');
      if (h) h.focus({ preventScroll: true });
    });
  });
  // The answer of a riddle day: once seen, its door shows the animal.
  Array.prototype.forEach.call(document.querySelectorAll('.av-answer'), function (det) {
    det.addEventListener('toggle', function () {
      if (!det.open) return;
      var d = Number(det.closest('.av-day').getAttribute('data-day'));
      opened[d] = 2;
      save();
      refresh();
    });
  });
  refresh();
  intro();
})();`;

function aventPage(events, today) {
  const year = aventYear(today);
  const days = DAYS.map((d) => aventDay(d, year, events));
  const marches = THEMES.find((t) => t.slug === 'marches-de-noel');
  const noel = THEMES.find((t) => t.slug === 'noel');
  const doors = AVENT_LAYOUT.map((n) => {
    const d = DAYS[n - 1];
    return `<a class="av-door" href="#j${n}" data-day="${n}" data-kind="${d.kind}" aria-label="${n} décembre"><span class="av-n" aria-hidden="true">${n}</span><svg viewBox="0 0 40 40" aria-hidden="true">${AVENT_DECOR[d.decor]}</svg><img class="av-pic" src="${esc(d.icon)}" alt="" width="96" height="96" loading="lazy"></a>`;
  }).join('');
  const body = `<nav class="crumbs">${bi('a', 'Accueil', 'Home', ' href="/"')} › ${bi('a', 'Sorties de saison', 'Seasonal outings', ` href="/${THEMES_DIR}/"`)}</nav>
${bi('p', 'Gratuit · 6-13 ans · du 1er au 24 décembre', 'Free · ages 6-13 · 1 to 24 December', ' class="kicker"')}
${bi('h1', `Calendrier de l’Avent ${year} de la forêt de Fontainebleau`, `The ${year} Forest of Fontainebleau Advent calendar`)}
${bi('p', 'Une case par jour jusqu’à Noël : douze animaux de la forêt, une devinette ou un secret d’hiver, et une sortie de Noël autour de Fontainebleau. Gratuit, sur le téléphone, sans inscription.', 'One door a day until Christmas: twelve forest animals, a riddle or a winter secret, and a Christmas outing around Fontainebleau. Free, on your phone, no sign-up.', ' class="lead"')}
<div class="av-board" id="avent" data-year="${year}">
<div class="av-grid">${doors}</div>
<p class="av-status" id="av-status" aria-live="polite"></p>
</div>
${bi('h2', 'Les cases ouvertes', 'The open doors')}
${bi('p', 'Ouvre une case du calendrier : elle s’affichera ici.', 'Open a door of the calendar: it will show here.', ' class="av-empty" id="av-empty" hidden')}
<div class="av-days">
${days.join('\n')}
</div>
${bi('h2', 'Pour Noël autour de Fontainebleau', 'Christmas around Fontainebleau')}
<ul>
<li><a href="/${THEMES_DIR}/${marches.slug}/"${en(esc(marches.h1En(year)))}>${esc(marches.h1(year))}</a></li>
<li><a href="/${THEMES_DIR}/${noel.slug}/"${en(esc(noel.h1En(year)))}>${esc(noel.h1(year))}</a></li>
<li><a href="/${THEMES_DIR}/vacances-noel/"${en('Christmas school holidays: all outings')}>Vacances de Noël : toutes les sorties</a></li>
</ul>
${kidsPromo()}
${faqHtml(AVENT_FAQ, AVENT_FAQ_EN)}<p class="note"><a href="${FEEDBACK_FORM}" rel="noopener" target="_blank"${en('Spotted a mistake? Tell us')}>Une erreur dans le calendrier ? Signalez-la</a>.</p>
<p class="note"${en('Animal pictures: Fontainebleau Live, made with an AI.')}>Images des animaux : Fontainebleau Live, créées avec une IA.</p>
<script>
${AVENT_SCRIPT}
</script>`;
  return layout({
    title: `Calendrier de l’Avent ${year} à Fontainebleau : 24 surprises de la forêt pour Noël | Fontainebleau Live`,
    titleEn: `Advent calendar ${year} in Fontainebleau: 24 forest surprises for Christmas | Fontainebleau Live`,
    description: `Un calendrier de l’Avent gratuit pour les enfants : chaque jour de décembre, un animal de la forêt de Fontainebleau, une devinette et une sortie de Noël près de chez vous.`,
    canonical: `${SITE_URL}/${AVENT_DIR}/`,
    body,
    toTop: false,
    ld: {
      '@context': 'https://schema.org',
      '@type': 'FAQPage',
      mainEntity: AVENT_FAQ.map(([q, a]) => ({ '@type': 'Question', name: q, acceptedAnswer: { '@type': 'Answer', text: a } })),
    },
  }).replace('</style>', `${AVENT_STYLE}\n${PROMO_STYLE}\n</style>`);
}

// ───────────────────────────── /nos-sources/ (item 79) ─────────────────────────────
// How the agenda is collected and checked, with today's counts. Every claim here is something
// the pipeline does (fetch-events.js); what it does not do is said as plainly. Gemini is named:
// hiding where a record comes from was rejected on 24/09 (§7).

const SOURCES_DIR = 'nos-sources';
const FEEDBACK_FORM = 'https://docs.google.com/forms/d/e/1FAIpQLScRjLM5_R4K_d-0UUJk7lT1hvP8UBKyBMtniKskJviaG8ZRgw/viewform';
// Item 99: how a visitor supports the site, under « Comment le site est financé ». Since 01/11
// (§7) it is the pay-what-you-want guides, not a bare support button: the paragraph shows once a
// Stripe link is filled in scripts/balades.js (PAY). The cost is a floor that stays true (28/10):
// Gemini (~250-350 €/year from 2027, item 39), the domain (~12 €) and the Claude subscription
// (240 €), without the time or the equipment shared with Helioso. The day a link goes live, the
// provider is named in /mentions-legales/ too.
const SUPPORT = { provider: 'Stripe', minCostPerYear: 400 };
const guidesPaid = () => Object.values(PAY).some((u) => safeUrl(u));

function sourcesPage(events, generatedAt, registry, places = [], today = '') {
  const n = events.length;
  const count = (k) => events.filter((e) => (k ? e.source === k : !SOURCE_LABEL[e.source])).length;
  const linksOk = events.filter((e) => e.urlStatus === 'ok').length;
  const unsure = events.filter(datesUnconfirmed).length;
  const sites = registry.filter((s) => s.enabled !== false && s.name).map((s) => s.name);
  const when = generatedAt ? dayMonthYear(parisToday(new Date(generatedAt))) : '';
  const pl = (k, one, many) => `${k} ${k > 1 ? many : one}`;
  // Each sentence must stay true (item 79): the paragraph only exists while an offer is live.
  const withBooking = events.filter((e) => bookingOf(e));
  const booked = withBooking.length;
  const visits = today ? placesOpen(places, today, addDays(today, 365)) : [];
  const partners = [...new Set([...withBooking.map((e) => bookingOf(e).provider), ...visits.map((p) => p.provider)].filter(Boolean))].sort();

  const body = `<nav class="crumbs"><a href="/">Accueil</a></nav>
<h1>Nos sources : d’où viennent les sorties de l’agenda</h1>
<p>Fontainebleau Live rassemble automatiquement les sorties annoncées autour de Fontainebleau : toutes les communes à moins de 15 km et, jusqu’à 20 km, les villes et les grands sites (Vaux-le-Vicomte, Blandy, Courances). Personne ne saisit les fiches à la main. Voici où nous les trouvons, ce que nous vérifions, et ce que nous ne pouvons pas vérifier.</p>
<p class="when">${when ? `Dernière collecte le ${esc(when)} · ` : ''}${pl(n, 'sortie à venir', 'sorties à venir')}</p>

<h2>Où nous cherchons</h2>
<ul class="list">
<li><b>Les sites des organisateurs, de l’office de tourisme et des mairies</b><small>${pl(count('site'), 'fiche confirmée', 'fiches confirmées')}. Lus directement, en respectant les consignes de chaque site aux robots${sites.length ? ` : ${esc(sites.join(', '))}` : ''}.</small></li>
<li><b>DATAtourisme</b><small>${pl(count('datatourisme'), 'fiche', 'fiches')}. La base nationale ouverte, alimentée par les offices de tourisme.</small></li>
<li><b>OpenAgenda</b><small>${pl(count('openagenda'), 'fiche', 'fiches')}. Les agendas que les organisateurs publient eux-mêmes, via le portail de la Région Île-de-France.</small></li>
<li><b>Fnac Spectacles</b><small>${pl(count('francebillet'), 'fiche', 'fiches')}. Le catalogue de la billetterie, pour les spectacles qu’elle vend dans la zone, surtout dans les salles de l’agglomération de Melun.</small></li>
<li><b>La recherche web</b><small>${pl(count(''), 'fiche', 'fiches')}. Une recherche Google automatisée, menée par Gemini, l’intelligence artificielle de Google. Elle trouve ce que les autres sources ignorent, mais elle est moins sûre : ces fiches portent la mention « recherche web, à confirmer », et ne sont jamais mises en avant.</small></li>
</ul>

<h2>Ce que nous vérifions, à chaque collecte</h2>
<p>La collecte a lieu tous les trois jours environ ; la recherche web, une fois par semaine.</p>
<ul class="list">
<li><b>Les liens</b><small>Chaque lien est ouvert. Une page introuvable retire la fiche ; un site qui refuse les robots garde la fiche, sans la mention « vérifié ». Aujourd’hui : ${linksOk} lien${linksOk > 1 ? 's' : ''} vérifié${linksOk > 1 ? 's' : ''} sur ${n}.</small></li>
<li><b>Les dates</b><small>Une date passée, hors de la fenêtre des trois prochains mois, ou qui contredit le jour annoncé (un « samedi » qui tombe un mardi) écarte la fiche.</small></li>
<li><b>Les dates recopiées</b><small>Une fiche que seule la recherche web annonce, avec un lien qui ne mène qu’à l’accueil d’un site, peut porter les dates de l’an dernier. Elle est marquée « Dates à confirmer »${unsure ? ` (${pl(unsure, 'fiche', 'fiches')} aujourd’hui)` : ''}.</small></li>
<li><b>Les doublons</b><small>La même sortie annoncée par plusieurs sources n’apparaît qu’une fois.</small></li>
<li><b>Le lieu</b><small>L’adresse est placée sur la carte grâce à la Base Adresse Nationale ; une sortie hors de cette zone est écartée.</small></li>
</ul>

${partners.length || guidesPaid() ? `<h2 id="financement">Comment le site est financé</h2>
${booked ? `<p>Certaines fiches proposent, à côté du lien vers l’organisateur, un bouton de réservation chez un partenaire (aujourd’hui : ${esc(partners.join(', '))}, sur ${pl(booked, 'fiche', 'fiches')}). Si vous réservez par ce lien, Fontainebleau Live perçoit une commission. Ce bouton est marqué « lien partenaire ». Il n’apparaît que sur une sortie confirmée par une source lue directement, jamais sur une fiche issue de la seule recherche web. Le partenaire ne choisit ni les sorties publiées ni leur ordre.${count('francebillet') ? ' Fnac Spectacles est aussi une source : les spectacles qu’elle vend dans la zone sont publiés comme ceux des autres sources, sans être mis en avant.' : ''}</p>` : ''}${visits.length ? `
<p>Les encarts « À visiter » proposent le billet d’entrée ${esc(visits.map((p) => `du ${p.name.replace(/^Château de /, 'château de ')}`).join(', ').replace(/, ([^,]*)$/, ' et $1'))} chez un partenaire, avec la même commission. Ils ne dépendent d’aucune sortie de l’agenda et n’apparaissent que les jours d’ouverture.</p>` : ''}${guidesPaid() ? `
<p>Le site coûte au moins ${SUPPORT.minCostPerYear} € par an en frais directs (recherche par IA, nom de domaine, outils de développement), sans compter le temps passé ni le matériel. Il n’affiche aucune publicité. Si l’agenda vous est utile, vous pouvez le soutenir avec nos fiches balades, à prix libre : les télécharger est gratuit, les payer le montant de votre choix finance l’agenda. Le paiement se fait chez ${esc(SUPPORT.provider)} ; Fontainebleau Live étant édité par une entreprise, ce paiement n’ouvre pas droit à un reçu fiscal.</p>
<div class="actions"><a class="btn" href="/${BALADES_DIR}/">Les fiches balades</a></div>` : ''}

` : ''}<h2>Ce que nous ne vérifions pas</h2>
<p>Nous n’appelons pas les organisateurs : une annulation de dernière minute peut nous échapper. Avant un long trajet, un coup d’œil au site de l’organisateur reste prudent.</p>
<p>Une erreur, une sortie annulée ? <a href="${FEEDBACK_FORM}" rel="noopener" target="_blank">Signalez-la</a> : chaque signalement est relu, et une fiche signalée comme annulée peut être masquée dès la collecte suivante.</p>
<div class="actions"><a class="btn alt" href="/">Tout l’agenda sur la carte</a> <a class="btn alt" href="/${WEEKEND_DIR}/">Ce week-end</a></div>`;

  return layout({
    title: 'Nos sources : comment l’agenda de Fontainebleau Live est collecté et vérifié',
    description: 'Sites des organisateurs, office de tourisme, DATAtourisme, OpenAgenda et recherche web : d’où viennent les sorties de Fontainebleau Live, et ce que nous vérifions.',
    canonical: `${SITE_URL}/${SOURCES_DIR}/`,
    body,
  });
}

// ───────────────────────────── Build ─────────────────────────────

/**
 * Pure: data.json payload + the folders already on disk → { files, remove }.
 * Nothing touches the disk here, so a failure half-way leaves the site as it was.
 */
// ───────────────────────────── Calendar feeds (item 69) ─────────────────────────────
//
// Subscribable iCalendar files (RFC 5545): one for everything, one per category, one per
// commune. A calendar app re-downloads them on its own, so the visitor's phone follows the
// site with no account, no e-mail and no server.
//
// Rules that are easy to get wrong, and silently: a calendar app that cannot parse a feed
// simply shows nothing.
//   - CRLF line endings, lines folded at 75 octets (not characters: é is two), and
//     `\` `;` `,` escaped in text values.
//   - All-day events: DTEND is EXCLUSIVE, so it is the day after the last day.
//   - UID = the event id, stable for the life of the record: an app updates the entry instead
//     of duplicating it, and drops it when it leaves the feed.
//   - Events longer than FEED_MAX_DAYS are left out: a four-month exhibition as an all-day
//     entry would sit at the top of the visitor's calendar every day until January.
//   - A feed is never deleted once published. A commune with nothing left gets an empty
//     calendar: a subscription that starts returning 404 makes some apps show an error.

const AGENDA_DIR = 'agenda';
const FEED_MAX_DAYS = 7;

const icsText = (s) => String(s ?? '')
  .replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,')
  .replace(/\r?\n/g, '\\n');

/** Folds one content line at 75 octets, never inside a UTF-8 character. */
function icsFold(line) {
  const out = [];
  let cur = '';
  let bytes = 0;
  for (const ch of line) {
    const n = Buffer.byteLength(ch);
    const limit = out.length ? 74 : 75;   // continuation lines start with a space
    if (bytes + n > limit) { out.push(cur); cur = ''; bytes = 0; }
    cur += ch;
    bytes += n;
  }
  out.push(cur);
  return out.join('\r\n ');
}

const icsDate = (iso) => iso.replace(/-/g, '');

function nextDay(iso) {
  const [y, m, d] = iso.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + 1)).toISOString().slice(0, 10);
}

function spanDays(e) {
  const end = isIsoDate(e.endDate) ? e.endDate : e.startDate;
  return Math.round((Date.parse(end) - Date.parse(e.startDate)) / 86400000) + 1;
}

const inFeed = (e) => spanDays(e) <= FEED_MAX_DAYS;

function icsEvent(e) {
  const end = isIsoDate(e.endDate) ? e.endDate : e.startDate;
  const link = safeUrl(e.url);
  const details = [
    e.schedule && `Horaires : ${e.schedule}`,
    e.price && `Tarif : ${e.price}`,
    ageLabel(e) !== 'Tout public' && `Public : ${ageLabel(e)}`,
    e.description,
    link && `Organisateur : ${link}`,
    `Fiche : ${SITE_URL}${e.pagePath}`,
    'Informations collectées automatiquement : vérifiez-les auprès de l’organisateur.',
  ].filter(Boolean).join('\n\n');
  const lines = [
    'BEGIN:VEVENT',
    `UID:${e.id}@fontainebleaulive.fr`,
    // Required. Tied to the data, not to the clock, so an unchanged event is an unchanged file.
    `DTSTAMP:${icsDate(isIsoDate(e.lastSeen) ? e.lastSeen : e.startDate)}T000000Z`,
    `DTSTART;VALUE=DATE:${icsDate(e.startDate)}`,
    `DTEND;VALUE=DATE:${icsDate(nextDay(end))}`,
    `SUMMARY:${icsText(e.title)}`,
    `LOCATION:${icsText([e.locationName, e.city].filter(Boolean).join(', '))}`,
    `DESCRIPTION:${icsText(details)}`,
    `URL:${SITE_URL}${e.pagePath}`,
    e.category && `CATEGORIES:${icsText(e.category)}`,
    (!e.geoApprox && Number.isFinite(Number(e.lat)) && Number.isFinite(Number(e.lng)))
      && `GEO:${Number(e.lat)};${Number(e.lng)}`,
    'TRANSP:TRANSPARENT',   // an event listing, not a commitment: never shown as "busy"
    'END:VEVENT',
  ].filter(Boolean);
  return lines;
}

function icsCalendar(name, description, events) {
  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Fontainebleau Live//Agenda//FR',
    'CALSCALE:GREGORIAN',
    'METHOD:PUBLISH',
    `X-WR-CALNAME:${icsText(name)}`,
    `X-WR-CALDESC:${icsText(description)}`,
    'X-WR-TIMEZONE:Europe/Paris',
    // A hint only: Google ignores it and refreshes on its own schedule (up to a day or more).
    'REFRESH-INTERVAL;VALUE=DURATION:PT12H',
    'X-PUBLISHED-TTL:PT12H',
    ...events.flatMap(icsEvent),
    'END:VCALENDAR',
  ];
  return lines.map(icsFold).join('\r\n') + '\r\n';
}

/** Feed files + the index the frontend reads to find them. */
function buildFeeds(events, existingFeeds) {
  const files = new Map();
  const feedEvents = events.filter(inFeed);
  const index = { all: `/${AGENDA_DIR}/fontainebleau-live.ics`, categories: {}, cities: {} };
  const desc = 'Sport, culture et nature autour de Fontainebleau. Mis à jour automatiquement : vérifiez auprès de l’organisateur avant de vous déplacer.';

  files.set(`${AGENDA_DIR}/fontainebleau-live.ics`, icsCalendar('Fontainebleau Live', desc, feedEvents));

  const groups = [
    ['categorie', 'categories', (e) => e.category, (v) => `${v} · Fontainebleau Live`],
    ['commune', 'cities', (e) => e.city, (v) => `${v} · Fontainebleau Live`],
  ];
  for (const [dir, key, pick, title] of groups) {
    const names = [...new Set(events.map(pick).filter(Boolean))].sort((a, b) => a.localeCompare(b, 'fr'));
    for (const name of names) {
      const slug = slugify(name, 50);
      if (!slug) continue;
      const rel = `${AGENDA_DIR}/${dir}/${slug}.ics`;
      files.set(rel, icsCalendar(title(name), desc, feedEvents.filter((e) => pick(e) === name)));
      index[key][name] = `/${rel}`;
    }
  }
  // Already published, nothing left: keep the subscription alive with an empty calendar.
  for (const rel of existingFeeds) {
    if (files.has(rel)) continue;
    const slug = path.basename(rel, '.ics');
    files.set(rel, icsCalendar(`${slug} · Fontainebleau Live`, desc, []));
  }
  files.set(`${AGENDA_DIR}/feeds.json`, JSON.stringify(index, null, 2) + '\n');
  return { files, stats: { feedEvents: feedEvents.length, longLeftOut: events.length - feedEvents.length } };
}

/** "S'abonner" links for one feed: Google (web), then webcal for Apple / Outlook. */
function subscribeLinks(feedPath) {
  const webcal = `webcal://fontainebleaulive.fr${feedPath}`;
  const google = `https://calendar.google.com/calendar/r?cid=${encodeURIComponent(webcal)}`;
  return `<a class="btn alt" href="${esc(google)}" rel="noopener" target="_blank">Google Agenda</a>
<a class="btn alt" href="${esc(webcal)}">Apple / Outlook</a>`;
}

function build(payload, { today, existingEventDirs = [], existingFeeds = [], registry = [], places = [], withdrawn = [], existingCityDirs = [], zoneTowns = [], readPage = readSitePage }) {
  const list = Array.isArray(payload) ? payload : (payload && Array.isArray(payload.events) ? payload.events : null);
  if (!list) throw new Error('data.json: no event list');
  const generatedAt = !Array.isArray(payload) && payload.generatedAt;

  const events = list
    .filter((e) => e && idToken(e) && e.title && e.city && isIsoDate(e.startDate))
    .filter((e) => (isIsoDate(e.endDate) ? e.endDate : e.startDate) >= today)
    .map((e) => ({ ...e, pagePath: pagePath(e), citySlug: slugify(e.city, 50) }))
    .filter((e) => e.citySlug)
    .sort((a, b) => a.startDate.localeCompare(b.startDate) || a.title.localeCompare(b.title, 'fr') || a.id.localeCompare(b.id));

  const byCity = new Map();
  for (const e of events) {
    if (!byCity.has(e.citySlug)) byCity.set(e.citySlug, { name: e.city, slug: e.citySlug, events: [] });
    byCity.get(e.citySlug).events.push(e);
  }
  const cities = [...byCity.values()].sort((a, b) => a.name.localeCompare(b.name, 'fr'));
  for (const c of cities) c.centre = townCentre(c);

  const files = new Map();
  const liveDirs = new Set();
  const byToken = new Map();
  for (const e of events) {
    const dir = e.pagePath.split('/')[2];
    liveDirs.add(dir);
    byToken.set(idToken(e), e);
    files.set(`${EVENTS_DIR}/${dir}/index.html`, eventPage(e, events, today));
  }
  // A commune page lists what is coming: a monument shows there if it opens in the next 30 days.
  for (const c of cities) files.set(`${CITIES_DIR}/${c.slug}/index.html`, cityPage(c, placesOpen(places, today, addDays(today, 30), c.name), nearbyTowns(c, cities)));
  // A commune of the zone that had a page keeps it when its list is empty.
  const quiet = zoneTowns.map((name) => ({ name, slug: slugify(name, 50), events: [] }))
    .filter((c) => existingCityDirs.includes(c.slug) && !byCity.has(c.slug))
    .map((c) => ({ ...c, centre: TOWN_AT[c.slug] ? { lat: TOWN_AT[c.slug][0], lng: TOWN_AT[c.slug][1] } : null }));
  for (const c of quiet) {
    files.set(`${CITIES_DIR}/${c.slug}/index.html`, quietCityPage(c, placesOpen(places, today, addDays(today, 30), c.name), nearbyTowns(c, cities, QUIET_KM), existingFeeds.includes(`${AGENDA_DIR}/commune/${c.slug}.ics`)));
  }
  for (const [old, slug] of Object.entries(TOWN_MOVED)) {
    const to = [...cities, ...quiet].find((c) => c.slug === slug);
    if (to && existingCityDirs.includes(old) && !byCity.has(old)) files.set(`${CITIES_DIR}/${old}/index.html`, moveTo(`/${CITIES_DIR}/${slug}/`, `Que faire à ${to.name} ?`));
  }
  files.set(`${CITIES_DIR}/index.html`, citiesIndex(cities, events, today, quiet));
  files.set(`${WEEKEND_DIR}/index.html`, weekendPage(events, today, places));
  files.set(`${TODAY_DIR}/index.html`, todayPage(events, today));
  // Always written, even empty: the address is the point (see THEMES).
  for (const t of THEMES) files.set(`${THEMES_DIR}/${t.slug}/index.html`, themePage(t, events.filter((e) => inTheme(t, e)), today, events));
  for (const h of HOLIDAYS) files.set(`${THEMES_DIR}/${h.slug}/index.html`, holidayPage(h, events, today, places));
  files.set(`${THEMES_DIR}/${GIFT_SLUG}/index.html`, giftPage(events, today));
  files.set(`${THEMES_DIR}/index.html`, seasonIndex(events, today));
  // The home page's "En ce moment" row reads this: the same picks and counts as the weekend page,
  // and index.html never re-implements the theme matching.
  files.set(`${THEMES_DIR}/en-ce-moment.json`, JSON.stringify(seasonNow(events, today).map(({ href, name, nameEn, k }) => ({ href, name, nameEn, count: k })), null, 2) + '\n');
  files.set(`${THEMES_DIR}/themes.json`, JSON.stringify(themeIndex(events, today), null, 1) + '\n');
  files.set(`${SHARE_DIR}/index.html`, sharePage(cities, events, today));
  files.set(`${SOURCES_DIR}/index.html`, sourcesPage(events, generatedAt, registry, places, today));
  files.set(`${PRO_DIR}/index.html`, proPage(events, cities));
  files.set(`${BALADES_DIR}/index.html`, guidesIndex());
  for (const g of GUIDES) files.set(`${BALADES_DIR}/${g.slug}/index.html`, guidePage(g, cities.filter((c) => g.towns.includes(c.slug))));
  files.set(`${BALADES_DIR}/merci/index.html`, thanksPage());
  files.set(`${FORET_DIR}/index.html`, foretPage(today));
  files.set(`${AVENT_DIR}/index.html`, aventPage(events, today));
  files.set(`${JEU_DIR}/manifest.json`, jeuManifest());
  // The game's version (26/11): kept while its sources are unchanged, see jeuVersion()
  let jeuPrev = null;
  try { jeuPrev = JSON.parse(fs.readFileSync(path.join(ROOT, JEU_DIR, 'version.json'), 'utf8')); } catch (e) { /* first run */ }
  const jeuVer = jeuVersion(jeuPrev);
  files.set(`${JEU_DIR}/version.json`, JSON.stringify(jeuVer, null, 2) + '\n');
  files.set(`${JEU_DIR}/index.html`, jeuPage({ events, today, helpers: { addDays, spanDays }, analytics: analyticsTags(), siteUrl: SITE_URL, feedback: FEEDBACK_FORM, version: jeuVer }));
  files.set('sitemap.xml', sitemap([...cities, ...quiet], events, generatedAt ? parisToday(new Date(generatedAt)) : null));
  const feeds = buildFeeds(events, existingFeeds);
  for (const [rel, content] of feeds.files) files.set(rel, content);

  // A withdrawn event with a `page` in overrides.json: its old address explains, until its dates
  // (or its `until`) are past.
  for (const w of withdrawn) {
    if ((w.until || w.to) < today || liveDirs.has(w.path)) continue;
    liveDirs.add(w.path);
    files.set(`${EVENTS_DIR}/${w.path}/index.html`, withdrawnPage(w, events, today));
  }

  // An old folder whose id token still belongs to a live event: its title changed. Redirect rather
  // than break a link Google already holds. Anything else is over or withdrawn: removed.
  const remove = [];
  let absorbed = 0;
  let seasonal = 0;
  for (const dir of existingEventDirs) {
    if (liveDirs.has(dir)) continue;
    let live = byToken.get(tokenOfDir(dir));
    if (!live) {
      live = absorbedBy(readPage(`${EVENTS_DIR}/${dir}/index.html`), events, byToken, today);
      if (live) absorbed++;
    }
    const season = live ? null : seasonOf(readPage(`${EVENTS_DIR}/${dir}/index.html`));
    if (live) files.set(`${EVENTS_DIR}/${dir}/index.html`, redirectPage(live));
    else if (season) {
      files.set(`${EVENTS_DIR}/${dir}/index.html`, moveTo(`/${THEMES_DIR}/${season.slug}/`, season.name, THEME_TARGET + season.slug));
      seasonal++;
    } else remove.push(`${EVENTS_DIR}/${dir}`);
  }

  return { files, remove, homePicks: homePicks(events, today), homeSeasons: homeSeasons(events, today), stats: { events: events.length, cities: cities.length, absorbed, seasonal, quiet: quiet.length, ...feeds.stats } };
}

function readSitePage(rel) {
  try { return fs.readFileSync(path.join(ROOT, rel), 'utf8'); } catch { return ''; }
}

function listDirs(rel) {
  const dir = path.join(ROOT, rel);
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name);
}

/** overrides.json, for the `page` of withdrawn events. Missing or unreadable: none. */
function readOverrides() {
  try { return JSON.parse(fs.readFileSync(path.join(ROOT, 'overrides.json'), 'utf8')); } catch { return {}; }
}

/** sources.json, for the names on /nos-sources/. Missing or unreadable: the page lists none. */
function readRegistry() {
  try {
    const s = JSON.parse(fs.readFileSync(path.join(ROOT, 'sources.json'), 'utf8'));
    return Array.isArray(s.sources) ? s.sources : [];
  } catch {
    return [];
  }
}

/** The communes of the zone. Required here: fetch-events.js itself loads this file. */
function zoneTownNames() {
  const { COMMUNE_TABLE, inZone } = require('./fetch-events');
  return COMMUNE_TABLE.map((c) => c[0]).filter(inZone);
}

function main() {
  const payload = JSON.parse(fs.readFileSync(path.join(ROOT, 'data.json'), 'utf8'));
  const existingFeeds = ['categorie', 'commune'].flatMap((d) => {
    const dir = path.join(ROOT, AGENDA_DIR, d);
    return fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => f.endsWith('.ics')).map((f) => `${AGENDA_DIR}/${d}/${f}`) : [];
  });
  const { files, remove, homePicks: picks, homeSeasons: seasons, stats } = build(payload, { today: parisToday(), existingEventDirs: listDirs(EVENTS_DIR), existingFeeds, registry: readRegistry(), places: loadPlaces(), withdrawn: withdrawnList(readOverrides()), existingCityDirs: listDirs(CITIES_DIR), zoneTowns: zoneTownNames() });

  // The one hand-written file the generator touches, and only between its markers (item 86).
  const indexFile = path.join(ROOT, 'index.html');
  const home = fs.existsSync(indexFile) ? withHomePicks(fs.readFileSync(indexFile, 'utf8'), picks, seasons) : null;
  if (home) files.set('index.html', home);
  else console.warn('generate-pages: marqueurs home-picks absents de index.html, suggestions de l’accueil non écrites');

  // Communes out of the zone with nothing left are dropped too.
  const liveCityDirs = new Set([...files.keys()].filter((f) => f.startsWith(`${CITIES_DIR}/`)).map((f) => f.split('/')[1]));
  for (const d of listDirs(CITIES_DIR)) if (!liveCityDirs.has(d)) remove.push(`${CITIES_DIR}/${d}`);

  // The repository stores these pages with LF; a Windows checkout (core.autocrlf) has them in
  // CRLF. Writing LF there left every page "modified" in git with no content change, so on
  // Windows the generator writes CRLF like the checkout. Never on CI (Linux), where CRLF would be
  // committed, and never for the .ics feeds, which are CRLF already and stored byte for byte.
  const crlf = process.platform === 'win32';
  let written = 0;
  for (const [rel, raw] of files) {
    const content = crlf && typeof raw === 'string' && !rel.endsWith('.ics') ? raw.replace(/\r?\n/g, '\r\n') : raw;
    const file = path.join(ROOT, rel);
    if (fs.existsSync(file) && fs.readFileSync(file, 'utf8') === content) continue;
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, content);
    written++;
  }
  for (const rel of remove) fs.rmSync(path.join(ROOT, rel), { recursive: true, force: true });

  const line = `generate-pages: ${stats.events} événement(s), ${stats.cities} commune(s), ${picks.length} suggestion(s) sur l’accueil · ${stats.quiet} commune(s) sans sortie, ${stats.seasonal} ancienne(s) fiche(s) vers une page de saison · agendas : ${stats.feedEvents} événement(s), ${stats.longLeftOut} de plus de ${FEED_MAX_DAYS} jours écarté(s) · ${written} fichier(s) écrit(s), ${remove.length} dossier(s) supprimé(s)${stats.absorbed ? `, ${stats.absorbed} redirigé(s) vers la fiche qui les a reprises` : ''}`;
  console.log(line);
  if (process.env.GITHUB_STEP_SUMMARY) {
    try { fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, `\n### 📄 Pages statiques\n\n${line}\n`); } catch { /* non-fatal */ }
  }
}

if (require.main === module) {
  try { main(); } catch (err) {
    console.error('❌ generate-pages:', err && err.message ? err.message : err);
    process.exit(1);
  }
}

module.exports = {
  carouselPool, carouselPicks, carouselCat, carouselPrice, carouselWhen, isFamily, kmFromCentre, standingKeys, seriesKey,
  CAROUSEL_MAX, CAROUSEL_MIN, NOT_NEWS,
  build, pagePath, slugify, idToken, tokenOfDir, offers, ageLabel, dateLabel, esc, safeUrl,
  icsText, icsFold, icsCalendar, inFeed, shareable, EVENTS_DIR, CITIES_DIR, AGENDA_DIR, SHARE_DIR, FEED_MAX_DAYS,
  THEMES, THEMES_DIR, themesOf, HOLIDAYS, holidayPeriod, FAMILY, eventTitle, eventDescription, WEEKEND_DIR, weekendOf, TODAY_DIR,
  homePicks, homePickDate, withHomePicks, BALADES_DIR,
  // Used by scripts/carousel.js (social posts, 20/11): same selection and wording as /ce-week-end/.
  picksOf, isFree, timeOf, timeKey, dayName, place, spanDays, frDate, parisToday, addDays, PRO_DIR,
};
