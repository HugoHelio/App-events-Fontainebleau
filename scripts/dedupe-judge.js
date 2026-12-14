/**
 * Duplicates that no word rule can settle, judged by Gemini WITHOUT grounding (item 51c, §3.W2).
 *
 * dedupeFuzzy() merges identical and nested titles and stops at "sibling" titles — each carries a
 * word the other lacks — because structure alone cannot tell them apart:
 *
 *   « Meeting d'Automne TDA Poneys » / « … TDA Équitation »   two competitions  -> keep both
 *   « Meeting d'Automne TDA CREIF » / « … TDA (Tournée des As) » one competition  -> merge
 *
 * Same shape, opposite answers. What separates them is meaning, so this step:
 *
 *   1. finds candidate pairs mechanically: same occasion (same day, or overlapping runs), compatible
 *      towns (since 12/10, also two towns with the same page or the same distinctive words), and
 *      shared DISTINCTIVE words — kind-of-event words (concert, visite, sortie…) and place words (Fontainebleau, forêt, château…) do not count;
 *   2. asks Gemini, with both full records, whether they are the same event. No search tool: the
 *      call only compares two records we already hold, outside the grounding terms (§3.G);
 *   3. remembers every verdict in dedupe-cache.json (keyed by the two ids), so a pair is judged
 *      once, and a duplicate re-reported by a later scan — which gets back the same id — is merged
 *      again for free.
 *
 * Escape hatch: `"keepSeparate": ["EVT_…"]` on an id in overrides.json forbids the merge of that
 * pair, whatever the verdict. Hidden records are never merged (a hidden winner would take its
 * duplicate down with it). Without GEMINI_API_KEY only cached verdicts apply.
 */

'use strict';

const fs = require('fs');
const path = require('path');

const envInt = (name, dflt) => {
  const n = parseInt(process.env[name] ?? '', 10);
  return Number.isFinite(n) ? n : dflt;
};

const CONFIG = {
  enabled: process.env.DEDUPE_JUDGE !== '0',
  cachePath: path.resolve(process.env.DEDUPE_CACHE_PATH || 'dedupe-cache.json'),
  model: process.env.DEDUPE_MODEL || process.env.GEMINI_LITE_MODEL || process.env.GEMINI_MODEL || 'gemini-3.6-flash',
  maxPairsPerRun: envInt('DEDUPE_MAX_PAIRS', 120),
  batchSize: envInt('DEDUPE_BATCH_SIZE', 15),
  timeoutMs: envInt('DEDUPE_TIMEOUT_MS', 120_000),
  // Verdicts outlive the 3-month window a little, then go: the pair cannot come back after that.
  cacheDays: envInt('DEDUPE_CACHE_DAYS', 150),
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ───────────────────────────── Candidates ─────────────────────────────

const norm = (s) => String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '')
  .replace(/œ/g, 'oe').replace(/æ/g, 'ae').replace(/[^a-z0-9]+/g, ' ').trim();

// Say what KIND of event it is, not which one.
const KIND = new Set(('exposition expo concert spectacle visite sortie guidee guide atelier fete festival salon '
  + 'marche journee rencontre conference balade promenade soiree edition annuel grand grande '
  + 'decouverte observation initiation exploration seance representation piece theatre opera '
  + 'evenement special stage course cours animation animations ciel').split(' '));
// Say WHERE, which two records of the same town share anyway.
const PLACE = new Set(['fontainebleau', 'foret', 'chateau', 'avon', 'parc', 'eglise', 'municipal',
  'mediatheque', 'ville', 'pays', 'seine', 'marne', 'salle', 'domaine']);
const CONNECTOR = new Set(['le', 'la', 'les', 'de', 'des', 'du', 'un', 'une', 'et', 'au', 'aux', 'en',
  'sur', 'pour', 'par', 'avec', 'dans', 'chez', 'ou', 'son', 'sa', 'ses', 'nos', 'vos', 'leur']);
const singular = (w) => (w.length >= 5 && /[sx]$/.test(w) ? w.slice(0, -1) : w);

// A number names the show when it is the title (« 4211 km », « 4 211 km »: 12/10, four records of
// one play); an ordinal, a year or a short count does not.
const isNameNumber = (w) => /^\d{3,}$/.test(w) && !/^(19|20)\d\d$/.test(w);

function distinctive(title, towns) {
  const townWords = new Set(towns.flatMap((t) => norm(t).split(' ')));
  return new Set(norm(title).replace(/(\d) (?=\d{3}(?!\d))/g, '$1').split(' ')
    .filter((w) => w.length > 2 && (isNameNumber(w) || !/^\d+(?:e|er|eme)?$/.test(w)))
    .map(singular)
    .filter((w) => !KIND.has(w) && !PLACE.has(w) && !CONNECTOR.has(w) && !townWords.has(w)));
}

const isSpan = (e) => Boolean(e.endDate) && e.endDate > e.startDate;
const overlaps = (a, b) => a.startDate <= (b.endDate || b.startDate) && b.startDate <= (a.endDate || a.startDate);
const within = (inner, outer) => isSpan(outer) && outer.startDate <= inner.startDate
  && (inner.endDate || inner.startDate) <= outer.endDate;
// Same rule as dedupeFuzzy(): two single days must be the SAME day — two evenings of a show are two events.
// Item 94 (28/10): a span and a day inside it are asked too. « Concert Tyreek McDole » 26-28/11
// and 28/11, « La Nocturne du Pays de Nemours » 22-23/01 and 23/01 were never put to the judge.
// The prompt still answers false for a festival and one of its concerts.
const sameOccasion = (a, b) => a.startDate === b.startDate || (isSpan(a) && isSpan(b) && overlaps(a, b))
  || within(a, b) || within(b, a);
// One side only found by the web search (no `source`), the other confirmed by a source we read,
// in the same town: a generic « Halloween » of one village must not swallow another town's evening.
const lopsided = (p) => Boolean(p.a.event.source) !== Boolean(p.b.event.source) && townsCompatible(p.a.event, p.b.event);

function townsCompatible(a, b) {
  const x = norm(a.city), y = norm(b.city);
  return !x || !y || x === y || x.includes(y) || y.includes(x);
}

/**
 * Both name a place, and one name holds the other: « Château de Blandy » / « Château de
 * Blandy-les-Tours ». A place that is only the town's name (« Fontainebleau ») is no venue: it
 * would hold every place of the town.
 */
function sameVenue(a, b) {
  const x = norm(a.locationName), y = norm(b.locationName);
  const towns = new Set([norm(a.city), norm(b.city)]);
  if (x.length < 4 || y.length < 4 || towns.has(x) || towns.has(y)) return false;
  return x === y || x.includes(y) || y.includes(x);
}

/** The same page of one event, not a site's home page: a path, its query kept (`?id=…`). */
function pageKey(url) {
  try {
    const u = new URL(url);
    const p = u.pathname.replace(/\/+$/, '');
    if (!p && !u.search) return '';
    return `${u.hostname.replace(/^www\./, '')}${p}${u.search}`;
  } catch { return ''; }
}

const nestedOrEqual = (x, y) => [...x].every((w) => y.has(w)) || [...y].every((w) => x.has(w));

/** Pairs worth a question, most similar first. */
function candidatePairs(recs, { skip = () => false } = {}) {
  const out = [];
  for (let i = 0; i < recs.length; i++) {
    for (let j = i + 1; j < recs.length; j++) {
      const a = recs[i].event, b = recs[j].event;
      if (!sameOccasion(a, b) || skip(a.id, b.id)) continue;
      const towns = [a.city, b.city];
      const wa = distinctive(a.title, towns), wb = distinctive(b.title, towns);
      if (!wa.size || !wb.size) continue;
      // Two towns for one event: a source files it under Fontainebleau, another under the village
      // (« La Balade du Goût », Fontainebleau / Chailly, same page of the tourist office, 12/10).
      // Asked when both link to the same page, or when one title's distinctive words hold the
      // other's; the judge still decides, and two markets in two villages stay two.
      const samePage = Boolean(pageKey(a.url)) && pageKey(a.url) === pageKey(b.url);
      if (!townsCompatible(a, b) && !samePage && !nestedOrEqual(wa, wb)) continue;
      const common = [...wa].filter((w) => wb.has(w));
      if (!common.length) continue;
      const coef = common.length / Math.min(wa.size, wb.size);
      if (coef < 0.5) continue;
      // One shared word only counts when it is a long one ("collectionnistes", "hengelbrock");
      // "noel" alone would pair every Christmas event of a town. Unless both name the same venue:
      // three Gemini records of one Lego exhibition at the château de Blandy (10-11/10) shared
      // only « lego », four letters, and were never put to the judge (05/10). The judge still
      // decides; this only widens what it is asked.
      if (common.length < 2 && common[0].length < 6 && !isNameNumber(common[0]) && !sameVenue(a, b) && !samePage) continue;
      out.push({ a: recs[i], b: recs[j], score: coef + common.length / 100 });
    }
  }
  return out.sort((p, q) => q.score - p.score);
}

// ───────────────────────────── Cache ─────────────────────────────

const pairKey = (x, y) => [x, y].sort().join('|');

function loadCache() {
  try {
    const j = JSON.parse(fs.readFileSync(CONFIG.cachePath, 'utf8'));
    return j && typeof j === 'object' && j.pairs && typeof j.pairs === 'object' ? j.pairs : {};
  } catch { return {}; }
}

function saveCache(pairs, today) {
  const cutoff = new Date(Date.parse(today) - CONFIG.cacheDays * 86400000).toISOString().slice(0, 10);
  const kept = {};
  for (const k of Object.keys(pairs).sort()) if ((pairs[k].at || today) >= cutoff) kept[k] = pairs[k];
  fs.writeFileSync(CONFIG.cachePath, JSON.stringify({ version: 1, pairs: kept }, null, 2) + '\n');
}

// ───────────────────────────── Judge ─────────────────────────────

const describe = (e) => ({
  titre: e.title,
  dates: e.endDate && e.endDate !== e.startDate ? `${e.startDate} → ${e.endDate}` : e.startDate,
  commune: e.city || '',
  lieu: e.locationName || '',
  organisateur: e.organizer || '',
  horaires: e.schedule || '',
  tarif: e.price || '',
  description: String(e.description || '').slice(0, 220),
  lien: e.url || '',
  provenance: e.source ? 'source vérifiée' : 'recherche web seule',
});

const PROMPT = (pairs) => `
Tu compares des fiches d'un agenda local d'événements autour de Fontainebleau. Plusieurs sources
ont pu publier le même événement sous des titres différents.

Pour chaque paire, réponds "same": true seulement si les deux fiches décrivent LE MÊME événement :
même activité, même lieu, même moment — publiée deux fois.

Réponds false quand :
- ce sont deux épreuves, catégories, séances, sorties ou visites distinctes d'un même programme
  (ex. « Meeting TDA Poneys » et « Meeting TDA Équitation » : deux compétitions) ;
- l'une est le programme ou le festival, l'autre un de ses rendez-vous ;
- elles partagent seulement un thème, un lieu ou un organisateur ;
- tu as un doute.

Deux communes différentes ne suffisent pas à répondre false : une source range souvent un
événement de village sous « Fontainebleau ». Si le lien, le lieu ou la description montrent le même
événement, c'est le même ; sinon, deux communes = deux événements.

Une différence de formulation, un titre plus long ou plus court, une année ou un numéro d'édition
en plus ne sont PAS des différences.

Exception au doute : quand UNE SEULE des deux fiches a la provenance « recherche web seule » et
que les deux sont dans la même commune, réponds true si elles décrivent vraisemblablement le même événement, même sans certitude. La
fiche de recherche web est la moins fiable ; la garder en double coûte plus que la fusionner.

"reason" : une courte phrase en français.

${pairs.map((p, i) => `PAIRE ${i}\nA : ${JSON.stringify(describe(p.a.event))}\nB : ${JSON.stringify(describe(p.b.event))}`).join('\n\n')}
`.trim();

// Item 39 (28/10): this call does not search, so it reasons at a low level. Thinking is billed
// as output, and output was 88 % of October's bill. GEMINI_THINKING_LEVEL=default leaves the
// model's own level.
const THINKING = process.env.GEMINI_THINKING_LEVEL || 'low';
const thinkingConfig = () => (THINKING === 'default' ? {} : { thinkingConfig: { thinkingLevel: THINKING } });

async function callGemini(prompt) {
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${CONFIG.model}:generateContent`;
  let lastErr;
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-goog-api-key': process.env.GEMINI_API_KEY },
        body: JSON.stringify({
          contents: [{ parts: [{ text: prompt }] }],
          generationConfig: {
            responseMimeType: 'application/json',
            responseSchema: {
              type: 'ARRAY',
              items: {
                type: 'OBJECT',
                properties: { i: { type: 'INTEGER' }, same: { type: 'BOOLEAN' }, reason: { type: 'STRING' } },
                required: ['i', 'same'],
              },
            },
            ...thinkingConfig(),
          },
        }),
        signal: AbortSignal.timeout(CONFIG.timeoutMs),
      });
      const body = await res.text();
      if (!res.ok) { const e = new Error(`HTTP ${res.status}: ${body.slice(0, 200)}`); e.status = res.status; throw e; }
      const json = JSON.parse(body);
      const cand = json.candidates && json.candidates[0];
      const text = ((cand && cand.content && cand.content.parts) || []).filter((p) => !p.thought && typeof p.text === 'string').map((p) => p.text).join('');
      const items = JSON.parse(text || '[]');
      return { items: Array.isArray(items) ? items : [], usage: json.usageMetadata || null };
    } catch (err) {
      lastErr = err;
      if (err.status && ![408, 429, 500, 502, 503, 504].includes(err.status)) break;
      await sleep(4000 * attempt);
    }
  }
  throw lastErr;
}

// ───────────────────────────── Merge ─────────────────────────────

const PRECISE_GEO = ['ban', 'manual', 'venue', 'feed'];

/** Which record survives (its id is kept, so overrides.json stays attached). Same order as dedupeFuzzy(). */
function preferred(a, b) {
  // Item 94 (28/10): a record a source confirmed beats one only the web search found — its title,
  // dates and page are the ones to keep, even when the search record is older.
  if (Boolean(a.event.source) !== Boolean(b.event.source)) return a.event.source ? a : b;
  if (a.isNew !== b.isNew) return a.isNew ? b : a;
  const aOk = a.event.urlStatus === 'ok', bOk = b.event.urlStatus === 'ok';
  if (aOk !== bOk) return aOk ? a : b;
  const aLegacy = /^ACT_/.test(a.event.id || ''), bLegacy = /^ACT_/.test(b.event.id || '');
  if (aLegacy !== bLegacy) return aLegacy ? a : b;
  return a;
}

/**
 * Folds the loser in. The winner keeps its title — the one already published — and gains what
 * the loser knew better: a more precise page on the same site (mergeInto), an exact position
 * where the winner only had an approximate one.
 */
function absorb(winner, loser, mergeInto, enrichFrom) {
  const title = winner.event.title;
  // A span and a day inside it (item 94): the merged record keeps the span. mergeInto() copies the
  // loser's endDate, which would shrink a festival to the one evening it was matched with. Not when
  // only the winner was confirmed by a source: then its own dates stand, the search never moves them.
  const trusted = Boolean(winner.event.source) && !loser.event.source;
  const keep = [winner.event.startDate, winner.event.endDate];
  const nested = within(loser.event, winner.event) || within(winner.event, loser.event);
  const start = nested && (winner.event.startDate < loser.event.startDate ? winner.event.startDate : loser.event.startDate);
  const ends = [winner.event.endDate || winner.event.startDate, loser.event.endDate || loser.event.startDate];
  const end = nested && (ends[0] > ends[1] ? ends[0] : ends[1]);
  // A record read on the organiser's own site brings its page and address, never its dates
  // (one dated performance must not shorten the record it matched): enrichFrom(), §3.Z2.
  if (enrichFrom && loser.event.source === 'site') enrichFrom(winner.event, loser.event);
  else mergeInto(winner.event, loser.event);
  winner.event.title = title;
  const w = winner.event, l = loser.event;
  if (!PRECISE_GEO.includes(w.geoSource) && PRECISE_GEO.includes(l.geoSource) && Number.isFinite(l.lat)) {
    w.lat = l.lat; w.lng = l.lng; w.geoSource = l.geoSource;
  }
  if (!winner.modelCoords && loser.modelCoords) winner.modelCoords = loser.modelCoords;
  if (!w.image && l.image) w.image = l.image;
  if (!w.source && l.source) w.source = l.source;   // confirmed by a legitimate source
  // Seen under its other title counts as seen: without this, « The Dark Side of the Moon » was
  // reported as gone from the Fnac feed on every run (14/12). Only from a source we read: a web
  // search record must not hide a real disappearance.
  if (l.source && (l.lastSeen || '') > (w.lastSeen || '')) w.lastSeen = l.lastSeen;
  if (nested && !trusted) { w.startDate = start; w.endDate = end; }
  else if (trusted) { w.startDate = keep[0]; w.endDate = keep[1]; }
  winner.refreshed = true;
}

/**
 * Runs over the merged record map (Map key -> { event, isNew, … }). Mutates it. Never throws:
 * a failure leaves the set exactly as dedupeFuzzy() left it.
 */
async function run(records, { overrides = {}, eventKey, mergeInto, enrichFrom, today, dryRun = false }) {
  const stats = { candidates: 0, cached: 0, asked: 0, merged: [], distinct: 0, pending: 0, tokensIn: 0, tokensOut: 0, error: null };
  if (!CONFIG.enabled) return { ...stats, skipped: 'DEDUPE_JUDGE=0' };

  const hidden = (id) => Boolean(overrides[id] && overrides[id].hidden === true);
  const apart = (x, y) => [[x, y], [y, x]].some(([p, q]) => Array.isArray(overrides[p] && overrides[p].keepSeparate)
    && overrides[p].keepSeparate.includes(q));
  const pairs = candidatePairs([...records.values()], { skip: (x, y) => hidden(x) || hidden(y) || apart(x, y) });
  stats.candidates = pairs.length;

  const cache = loadCache();
  // A "false" given before 28/10 to a search-vs-source pair was given under the old rule (doubt =
  // false): asked once more under the new one, then kept (v: 2).
  const unknown = pairs.filter((p) => {
    const c = cache[pairKey(p.a.event.id, p.b.event.id)];
    return !c || (lopsided(p) && c.same === false && c.v !== 2);
  });
  stats.cached = pairs.length - unknown.length;
  const toAsk = unknown.slice(0, CONFIG.maxPairsPerRun);
  stats.pending = unknown.length - toAsk.length;

  if (toAsk.length && process.env.GEMINI_API_KEY) {
    const batches = [];
    for (let s = 0; s < toAsk.length; s += CONFIG.batchSize) batches.push(toAsk.slice(s, s + CONFIG.batchSize));
    // Three calls in flight. A failed batch loses only its own pairs: they stay unjudged and
    // are asked again next run.
    let next = 0;
    const worker = async () => {
      while (next < batches.length) {
        const batch = batches[next++];
        try {
          const { items, usage } = await callGemini(PROMPT(batch));
          // Thinking is billed as output (§3.G): counted with it, for the run's cost estimate (item 39).
          if (usage) { stats.tokensIn += usage.promptTokenCount || 0; stats.tokensOut += (usage.candidatesTokenCount || 0) + (usage.thoughtsTokenCount || 0); }
          for (const it of items) {
            const p = batch[Number(it && it.i)];
            if (!p || typeof it.same !== 'boolean') continue;
            cache[pairKey(p.a.event.id, p.b.event.id)] = { same: it.same, reason: String(it.reason || '').slice(0, 160), at: today, ...(lopsided(p) ? { v: 2 } : {}) };
            stats.asked++;
          }
        } catch (err) {
          stats.error = String(err.message || err).slice(0, 200);
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(3, batches.length) }, worker));
  } else if (toAsk.length) {
    stats.pending += toAsk.length;
  }

  // Apply every "same" verdict. A record already absorbed is followed to its winner, so three
  // variants of one event collapse into one record whatever order the pairs come in.
  const absorbedInto = new Map();
  const resolve = (rec) => { while (absorbedInto.has(rec)) rec = absorbedInto.get(rec); return rec; };
  // A chain must not join two records judged different (14/12): a programme record naming both
  // Christmas shows of the Âne Vert was « same » as each of them, and one show was deleted through
  // it. One « not the same » (or a keepSeparate) between the two groups keeps them apart.
  const members = new Map();
  const group = (rec) => members.get(rec) || [rec.event.id];
  const contradicts = (x, y) => group(x).some((i) => group(y).some((k) => apart(i, k)
    || (cache[pairKey(i, k)] || {}).same === false));
  for (const p of pairs) {
    const v = cache[pairKey(p.a.event.id, p.b.event.id)];
    if (!v) continue;
    if (!v.same) { stats.distinct++; continue; }
    const a = resolve(p.a), b = resolve(p.b);
    if (a === b) continue;
    if (contradicts(a, b)) { stats.distinct++; continue; }
    const winner = preferred(a, b);
    const loser = winner === a ? b : a;
    const line = `« ${loser.event.title} » → « ${winner.event.title} » (${winner.event.startDate}, \`${loser.event.id}\` → \`${winner.event.id}\`)`;
    records.delete(eventKey(loser.event));
    absorb(winner, loser, mergeInto, enrichFrom);
    members.set(winner, [...group(winner), ...group(loser)]);
    absorbedInto.set(loser, winner);
    stats.merged.push(line);
  }

  if (!dryRun) {
    try { saveCache(cache, today); } catch (err) { stats.error = stats.error || `cache: ${err.message}`; }
  }
  return stats;
}

module.exports = {
  pageKey, CONFIG, run, candidatePairs, distinctive, preferred, absorb, pairKey, PROMPT };
