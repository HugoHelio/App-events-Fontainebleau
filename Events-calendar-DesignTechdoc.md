# Technical & Architecture Design Document

**Project:** Autonomous Local Event Aggregator (Fontainebleau Region)
**Date:** October 7, 2026 (first written September 20)
**Version:** 2.5 (organisers' sites as a published source, static pages indexed by Google, libraries self-hosted, monetisation phase 1: partner offers)
**Status:** in production at fontainebleaulive.fr, **290 events** from five sources (Gemini, organisers' sites, DATAtourisme, OpenAgenda, and the city's RSS feed once its firewall lets GitHub through), fiches indexed by Google, first organic traffic without any promotion · 🟠 **the grounding terms issue (§3.G) is now a knowingly accepted risk, not a blocker — see the decision of September 20 in §7 and the conditions in §8**

---

## 1. Project Overview & Objectives

The goal of this project is to maintain an autonomous, low-cost event tracking application for the Fontainebleau area (20 km radius, `MAX_RADIUS_KM`, including Avon, Samois-sur-Seine, Barbizon, Moret-Loing-et-Orvanne, Nemours, Thomery, Bois-le-Roi, Bourron-Marlotte, Vaux-le-Vicomte and Blandy-les-Tours).

The system automatically scans official agendas, local association publications and ticketing platforms, formats the extracted data into a standardized JSON structure, and updates the live web application **without manual intervention**. Events are shown on a **map** and on a **calendar** for the **next 3 months** (reduced from 4 on September 20 to avoid saturating the map and the list), with a focus on **sports, cultural and family activities**.

### Success criteria & launch plan

1. **Beta:** friends & family launch to gather feedback.
2. **Launch / outreach:** contact sports clubs and associations, the City of Fontainebleau, INSEAD and others to get feedback, distribute the app and boost activity.

> Consequence: once the app is shown to institutions, **data trust is the product**. A wrong date or a dead link costs more credibility than a missing event. Validation and verification (Section 5) are therefore treated as first-class features, not polish.

---

## 2. System Architecture & Tech Stack

```
┌─────────────────────────┐
│   GitHub Actions Cron   │  Daily trigger (06:00 UTC, started ~12:00-13:30 UTC by GitHub) + manual dispatch
│                         │  + nightly pages-only rebuild (23:17 UTC, pages.yml, no Gemini)
│                         │  → real scan only if data > 60 h old (~every 3 days)
└───────────┬─────────────┘
            │
            ▼
┌──────────────────────────────────────────────────────────────┐
│  scripts/fetch-events.js  (Node.js 22, zero dependencies)    │
│                                                              │
│  1. 4 narrow scans ──► Gemini (gemini-3.6-flash)             │
│     sport / nature / culture / family   + Google Search      │
│  2. Validate & normalise every record (bad ones dropped)     │
│  3. Merge with data.json on stable key, prune past events    │
│  4. Geocode (BAN API + cache, bounding-box guard)            │
│  5. Verify URLs (dead links dropped)                         │
│  6. Write data.json {generatedAt, events} + cache + report   │
└───────────┬──────────────────────────────────────────────────┘
            │  git commit & push to 'main' (rebase + retry)
            ▼
┌───────────────────────┐
│  data.json (+ cache)  │  Flat JSON, source of truth
└───────────┬───────────┘
            ▼
┌───────────────────────┐
│     GitHub Pages      │  Static site: index.html (Leaflet + FullCalendar)
└───────────────────────┘
```

### Core technologies

| Layer | Technology |
|---|---|
| Runtime & scripting | Node.js 22, standard library only (`fs`, `path`, `crypto`, global `fetch`) |
| AI & search grounding | Google Gemini API (`gemini-3.6-flash`, override with `GEMINI_MODEL`) with `{ google_search: {} }` |
| Geocoding | BAN — Base Adresse Nationale (`api-adresse.data.gouv.fr`), free, no key |
| CI/CD & automation | GitHub Actions (`.github/workflows/daily-check.yml`) |
| Data storage | Flat JSON files (`data.json`, `geocode-cache.json`) |
| Frontend | Static `index.html`, Leaflet 1.9.4 (map), FullCalendar 6.1.11 (+ French locale) — both served from `vendor/` since 29/09, no CDN |
| Hosting | GitHub Pages |

### Repository layout

| File | Location in repo |
|---|---|
| Extraction pipeline (scans, validation, merge, geocoding, URL checks) | `scripts/fetch-events.js` |
| Sources: DATAtourisme · OpenAgenda · organisers' sites | `scripts/datatourisme.js` · `scripts/openagenda.js` · `scripts/sources.js` (registry: `sources.json`, hand-edited) |
| Duplicate judge · translation · feedback form | `scripts/dedupe-judge.js` · `scripts/translate.js` · `scripts/feedback.js` |
| Static pages, calendar feeds, sitemap | `scripts/generate-pages.js` → `evenements/`, `que-faire/`, `sorties/`, `ce-week-end/`, `aujourdhui/`, `agenda/`, `publier/`, `sitemap.xml` (all generated) |
| Shadow comparison of legitimate sources | `scripts/compare-sources.js` (report in `reports/`, git-ignored) |
| Workflows | `.github/workflows/daily-check.yml` (daily), `sources-compare.yml` (weekly), `translate.yml` (on demand) |
| Frontend | `index.html` (+ `vendor/`: Leaflet and FullCalendar, self-hosted since 29/09), `widget/`, `404.html`, `sw.js` |
| Event data (generated) | `data.json` |
| Hand-edited data | `overrides.json` (corrections), `venues.json` (venue gazetteer) |
| Caches (generated, committed) | `geocode-cache.json`, `translate-cache.json`, `sources-cache.json`, `dedupe-cache.json` |

---

## 3. Technical Challenges & Solutions

### A. Model budget & response extraction (v1, in production)

**Problem:** with Search Grounding, `gemini-3.6-flash` consumed most of its token budget in invisible reasoning (`thoughtsTokenCount` ≈ 6000), cutting off the JSON and causing zero-candidate errors. Strict MIME output (`application/json`) also collided with the search tool.

**Solution:** larger output budget, no `response_mime_type`, JSON extracted programmatically from all returned parts.
*v2 update:* budget raised to 16 384 tokens (`GEMINI_MAX_OUTPUT_TOKENS`) because thinking tokens count against it; string-aware array extraction; **truncated outputs are salvaged** (all complete objects are kept) instead of failing the run.
*October 4 update — two-step scan:* a structured scan prompt had stopped triggering any search (the model answered from memory; see §7, 04/10). Each scan now asks **short grounded questions in prose** (`buildQuestions`, one per pair of months, `ask` field of `SCANS`), then **one ungrounded call with `responseMimeType: application/json`** turns that prose into records (`buildPrompt`). The format step is told the text is its only source; a question answered without any search never reaches it. Positions are no longer asked from the model (`lat`/`lng` null): the venue gazetteer and the BAN resolve them.
*October 5 update — the villages scan:* a fifth scan, `villages`, asks **one question per sector of villages** (`VILLAGE_AREAS`: Loing valley, Moret and the confluence, Seine banks, Bière plain, Gâtinais/École valley), naming the communes, about the next two months only. The theme questions say "autour de Fontainebleau (20 km)" and the search answers with Fontainebleau, Melun and Nemours; since the two-step scan, the `COMMUNES` list only reaches the formatting step, which does not search. `COMMUNES` itself is now **derived from `COMMUNE_TABLE`** (every commune within the radius, computed from geo.api.gouv.fr, filtered by the two-ring zone of 05/10: 59 names), no longer derived from what was already published (§7, 05/10). **The villages scan never publishes on its own** (`confirmOnly`): its records, merged after every other source, only refresh `lastSeen` of an event already held — never its fields, never a new event. Its dates proved unreliable (Briardises given in two villages where the festival does not play); what it reveals is meant to be covered by a legitimate source (`sources.json`).

### B. Cloud infrastructure & cost control (v1)

**Problem:** the cloud provider originally required heavy monthly minimums for search-grounded LLM endpoints.
**Solution:** a small prepaid balance on Google Cloud bypassed the barrier.
*v2 update:* every run reports tokens and number of search queries per scan (job summary).
*v2.2 correction:* the original assumption that costs would stay at "fractions of a cent per month" is **not supported by Google's current price list** — see the estimate in §3.G. Real numbers from the run summaries must replace the estimate.

### C. Temporal filtering & GPS integrity (v1)

**Problem:** past events and missing coordinates broke the list and map.
**Solution (v1):** rolling window in the prompt (4 months in v1/v2; **3 months since v2.2**, `WINDOW_MONTHS`), a guard clause on new events, fallback coordinates at Fontainebleau centre.
*v2 update:* see E (past events were never pruned from the stored file; fallback coordinates hid problems).

### D. Client-side caching (v1)

**Problem:** visitors saw stale cached copies of `data.json`.
**Solution:** `fetch('./data.json', { cache: 'no-cache' })`.

### E. Hardening review & v2 changes (September 19, 2026)

A code review of `fetch-events.js`, `daily-check.yml` and `index.html` produced the following fixes (all implemented in v2):

| # | Finding | v2 fix |
|---|---|---|
| 1 | Past events never removed from stored data (filter only applied to new results) | Existing events are re-validated every run and pruned when `endDate < today`; frontend also hides finished events |
| 2 | One malformed record (e.g. missing title) crashed the whole run | Per-record validation; invalid records are dropped and counted by reason |
| 3 | Untrusted web/LLM text injected with `innerHTML`; `javascript:` links possible | All fields HTML-escaped; only `http(s)` URLs accepted; `rel="noopener noreferrer"`; FullCalendar no longer receives raw URLs |
| 4 | Dedup on title only (same title on another date overwrote the first) | Key = normalised title + `startDate` + normalised city |
| 5 | Fragile IDs (`ACT_${length+1}`) that collide once pruning exists | Stable hash ID `EVT_<sha1[0:10]>`; legacy `ACT_` IDs are preserved |
| 6 | Calendar hard-coded to `2026-10-01`; age filter `0` treated as "no filter" | `initialDate` removed (defaults to today); explicit empty-vs-0 handling |
| 7 | Model GPS trusted blindly, any number accepted | Bounding-box guard, BAN geocoding with cache, `geoSource` / `geoApprox` flags |
| 8 | No check that URLs exist | HTTP verification; 404/410/unknown domain dropped, bot-blocked sites kept as `unverified` |
| 9 | Greedy regex, single large prompt limited recall | 4 narrow scans (sport / nature / culture / family), merged and deduplicated |
| 10 | No timeout, retry or backoff | `AbortSignal.timeout`, 3 attempts with exponential backoff on 408/429/5xx |
| 11 | API key passed in the URL query string | Sent in the `x-goog-api-key` header |
| 12 | Workflow: excess permissions, no concurrency, no timeout, push race | `contents: write` only, `concurrency` group, `timeout-minutes: 20`, `pull --rebase` + retry, run report in job summary |
| — | Date computed in UTC; `setMonth` overflow (Oct 31 + 4 months) | Europe/Paris date; overflow-safe month arithmetic |
| — | FullCalendar v6 has no CSS file (link was dead); French locale not loaded | Dead link removed; `@fullcalendar/core` French locale script added; week starts Monday |

**Test status:** v2 was tested **offline with mocked Gemini, BAN and web responses** (unit tests + end-to-end: retries, truncation salvage, dead/blocked URLs, redirect resolution, geocoding fallbacks, idempotence, failure paths), the workflow's commit/rebase/push step against a local bare remote, and the frontend in a simulated DOM (XSS payloads, filters, calendar). v2 has since been deployed and confirmed working; monitoring of the first automated runs continues (Roadmap, Step 0).

### F. Beta-readiness changes & date display (v2.1, September 20, 2026)

| # | Need | v2.1 change |
|---|---|---|
| 14 | Users must know how fresh the data is | `data.json` is now `{ schemaVersion, generatedAt, events }`. The header shows *"Données mises à jour le …"* (Paris time) and turns into a **warning after 3 days without update**. The frontend still accepts the old bare array |
| 15 | Feedback loop for wrong data | **"Signaler une erreur"** link on every card (pre-filled with event ID, title, URL) + a general link in the footer. Channel is configured in one place (`FEEDBACK` block in `index.html`: pre-filled form URL or e-mail); links stay hidden until one is set |
| 16 | Attribution and prudence | Each card shows the organizer and the **source website**, with a "vérifiez auprès de l'organisateur" note; page footer carries the full disclaimer and the OpenStreetMap credit |
| 34 | Listings showed "Sunday" without a date | The date is now **always displayed from the structured `startDate`/`endDate`**, never from free text: *"Dimanche 11 octobre 2026"* (1 day), *"Du samedi 12 au dimanche 13 décembre 2026"* (2–3 days), *"Du 1 octobre au 15 novembre 2026"* (longer). Also shown in the map popup. `schedule` now only carries opening hours (prompt updated) |
| 35 | Weekday in free text can contradict the date | New validation `weekday_mismatch`: a record is dropped when its schedule names a weekday that does not occur within the event's dates (short events only, French or English). Disable with `WEEKDAY_CHECK=0` |

### G. Terms & cost review of Gemini Search grounding (item 13, September 20, 2026)

**Sources read:** Gemini API Additional Terms of Service (effective March 23, 2026), *Grounding with Google Search* documentation and *Gemini API pricing* page (both consulted September 20, 2026), DATAtourisme documentation. This is a technical reading of the published terms, **not legal advice**; Google's interpretation may differ.

#### 1. Terms — "Grounding with Google Search" use restrictions

- The tool may only be used in an application **owned and operated by you** that displays the grounded results, **together with Google's Search Suggestions**, **to the end user who submitted the prompt**.
- It is not allowed to **cache, frame, syndicate, resell, analyse or learn from** grounded results or suggestions. Using the tool to **extract or collect Links programmatically** (for example to find pages to crawl or scrape) is explicitly called a violation.
- Copying or storing grounded results is only allowed in narrow cases (evaluating display, an end user's own chat history, legal compliance).
- Grounded results may not be modified or mixed with other content.
- Other points: only *Paid Services* may be used for users in the EEA, Switzerland or the UK (**satisfied**: billing is enabled); the API must not be used in services directed at people under 18 (the app targets parents and adults — keep in mind for any child-oriented feature).

**Assessment:** our pipeline runs a scheduled job (no end-user prompt), extracts events **and their URLs** from grounded results, **stores them in `data.json`** and **publishes them to every visitor** without Search Suggestions. On a plain reading, this is outside the permitted use. Since the plan is to approach the City, clubs and INSEAD, this is a **launch blocker**, not a detail.

#### 2. Cost — Gemini 3.6 Flash, paid tier

- Tokens (output includes thinking): **$0.75 / $3.75 per million tokens (input / output) until December 31, 2026, then $1.50 / $7.50.**
- Search grounding (Gemini 3.x): **5,000 free search requests per month, then $14 per 1,000**; billed **per individual search query the model executes**, not per prompt. Not available on the free tier.
- `gemini-3.6-flash` is now labelled the *previous generation* Flash model (3.7 and 3.8 exist).
- **Estimate (assumptions to be replaced by real numbers):** 4 scans × ≈15 000 output tokens ≈ 60 000 tokens/day ≈ 1.8 M/month ≈ **$7/month** today and ≈ **$14/month from January**; searches ≈ 4 scans × ≈8 queries × 30 ≈ 1 000/month (inside the free 5 000). A 5 € prepaid balance would therefore last on the order of a month, not years. Widening the search (more scans) multiplies this. *05/10:* the two-step scan plus the villages scan make **13 grounded questions + 5 formatting calls** per run (was 8 + 4).

#### 3. Options

| Option | Fits the terms? | Notes |
|---|---|---|
| A. Keep grounding, comply | ❌ Not with a shared, stored, published dataset | Would require displaying results and suggestions only to the prompting user |
| **B. Direct-source extraction (recommended)** | ✅ (per-source terms still to check) | A registry of source pages/feeds; our own fetcher (robots.txt, rate limits); the LLM only **extracts structured fields from the fetched text** — no search tool, so JSON mode works, far less thinking, no per-search fee, and every event is traceable to a source URL |
| C. Open data first | ✅ | **DATAtourisme**: national open-data platform fed by tourism offices, free, open licence, updated daily, includes cultural and sports events; a daily CSV export (dates, city, coordinates, website, description) is published on data.gouv.fr. Also OpenAgenda and city/tourism-office iCal or RSS feeds (coverage of the Fontainebleau area to be verified) |
| D. Interim | ⚠️ Risk accepted knowingly | Keep the current pipeline only for a small private beta, with no institutional outreach on grounded data |

**Decision taken on September 20 (project lead):** option **D + C** — keep Google Search grounding as the main collector, with the risk accepted knowingly, and add DATAtourisme as a second, fully automatic source. Option B (a hand-built source registry) is **dropped for now**: it is more work than the current pipeline, it breaks whenever a site changes, and its starting coverage would be lower than Google's long tail. An app that misses the good local events has no users, and that risk was judged larger than the contractual one for a local project with no revenue.

The reading of the terms in this section still stands — it is the *response* that changed, not the analysis. The conditions attached to accepting the risk are listed in §8.

---

### H. DATAtourisme — measured, not estimated (item 44, September 20, 2026)

The real dataset was downloaded and analysed rather than read about. Three findings contradicted the documentation-based assumptions:

1. **A much lighter file exists.** `datatourisme-reg-idf.csv` (**9 MB**, Île-de-France, so Seine-et-Marne included) replaces the national events file `datatourisme-fma.csv` (64 MB) with the same local coverage.
2. **The data is fresh.** Every CSV was updated the same day (September 20), not 7 days old as first reported. The fallback to the authenticated official flux is unnecessary.
3. **The real schema has none of the expected columns.** A script written from the documentation would have failed on the first run.

| Expected | Actual |
|---|---|
| `startDate` / `endDate` | `Periodes_regroupees` → `2026-10-22<->2026-10-25`, several periods separated by `\|` |
| city | `Code_postal_et_commune` → `77300#Fontainebleau` |
| event URL | buried in `Contacts_du_POI` → `Label#http://…` |
| category | pipe-separated list of ontology URIs (`…core#TheaterEvent`) |
| price | **does not exist** |

**Measured coverage** (bounding box of the project, 3-month window, against the 125 events then in `data.json`):

| Measure | Value |
|---|---|
| Events in the box and the window | 56 |
| … short (≤ 14 days) | 29 |
| … recurring / year-round | 27 |
| Already present in `data.json` | 2–3 |
| **Absent, short** | **27** |

**Reading:** the two sources are almost disjoint. DATAtourisme does not validate Gemini, it **complements** it. The overlap is measured on normalised titles, so it is a lower bound.

**Merged into the pipeline the same day (§3.I)**, ahead of the "two or three weekly reports" gate originally planned for item 45 — the project lead reviewed these measured numbers directly and decided they were enough to act on, rather than wait on repeated runs of the same probe.

What is missing is worth having: Championnat de France de CCE, Jump Bost, the Fontainebleau theatre season, the Nemours prehistory museum programme, concerts, Journées du Patrimoine. Among them **6 `SportsEvent` + 3 `SportsCompetition`** — which attacks item 38 (sports coverage) without touching the grounded prompt.

**The trap:** 23 `Market` + 23 `SaleEvent`, essentially weekly markets published as `2026-01-01<->2026-12-31`. Imported as-is they would saturate the map. The probe classifies them separately (by ontology class or by duration > 14 days) and any future merge must keep them apart or exclude them.

---

### I. DATAtourisme merged into the pipeline (item 45, September 20, 2026)

`scripts/fetch-events.js` now imports `scripts/datatourisme.js` (the module the coverage probe
also uses, so both describe the exact same data) as a **second, independent source**, run
alongside the four Gemini scans on every real scan.

**What is imported:** only the short, dated events (§3.H) — weekly markets and other
`Market`/`SaleEvent` records, or anything spanning more than `DT_SHORT_EVENT_MAX_DAYS` (14) days,
are excluded before the data ever reaches validation. **One record per date**: an event with
several separate dates (e.g. a play performed on five evenings) becomes one `data.json` entry per
date, because the exact date is the useful information and a first-to-last span would misstate
which days it actually runs (decision of September 20).

**Deduplication:** Gemini records are merged first, on the existing exact key
(`title|startDate|city`). DATAtourisme records then go through the same key, and additionally
through `isSameOccurrence()` — a fuzzy check (normalised title match + overlapping date + city not
contradicting) against every already-known record, so a DATAtourisme entry phrased differently
from its Gemini counterpart ("Concert de musique classique" vs. a fuller Gemini title) is still
caught. This fuzzy check is intentionally **per-occurrence**: it must not treat the second showing
of a multi-date event as a duplicate of the first (an earlier version of this logic did exactly
that and silently dropped every extra date — caught before deploy by comparing the merged output
against the source events one by one).

**Validation is identical for both sources:** a DATAtourisme record with no URL (the CSV's
`Contacts_du_POI` field does not always carry one — about 3 of 29 in the September 20 sample) is
rejected by `validateEvent()` exactly like an incomplete Gemini record. `organizer` is left empty
for DATAtourisme events — the CSV only names the data publisher (a tourism agency), not the actual
event organizer — so the card shows the source domain alone rather than a misleading attribution.

**Provenance:** DATAtourisme events carry `source: "datatourisme"`; Gemini events have no `source`
field (kept `undefined` so every pre-existing `data.json` entry stays byte-identical). The
frontend does not currently read this field — it exists for debugging and for a future UI
distinction (item 46).

**Failure tolerance:** either source can fail without stopping the run — the guard now reads *"all
Gemini scans failed **and** DATAtourisme failed"* rather than *"all Gemini scans failed"*. Verified
by forcing every Gemini scan to fail (invalid key) and confirming DATAtourisme alone still produced
a valid, published update.

**Known pre-existing issue surfaced by this test, not caused by it:** two Gemini-only duplicates
already existed in `data.json` before today — the same event stored twice under two different
commune spellings (a "Salon du Champignon" listed for both Fontainebleau and Avon, a "Grand Noël de
Vaux-le-Vicomte" listed for both Maincy and Vaux-le-Vicomte). The exact key includes the city, so
two spellings of the same place create two records. Tracked as item 47.

### J. Fuzzy same-day duplicate cleanup (item 47, September 20 — rule replaced September 21, see §3.P)

**Trigger:** while reviewing the live site, the project lead spotted duplicate cards — the same
event listed twice under two different commune spellings ("25ème Salon du Champignon" under both
Fontainebleau and Avon; "Le Grand Noël de Vaux-le-Vicomte" under both Maincy and Vaux-le-Vicomte —
the château is administratively in Maincy). `eventKey()` (title + startDate + city) cannot catch
these: the city genuinely differs between the two records.

**A wider audit surfaced more of the same pattern**, not caught by an exact key either because
the title itself was reworded rather than the city: "Le Grand Noël de Vaux-le-Vicomte" also existed
as "…au Château de…" and "…du Château de…" (three spellings of one event, all in Maincy);
"Animations Toussaint : Blandy des Légendes" and "Blandy des Légendes : Animations de la Toussaint"
(same words, reordered); "Championnat de France CCE" and "…de CCE" (one added word). All are a
direct consequence of the four parallel Gemini scans (sport/nature/culture/famille, item 9) each
independently re-discovering the same real event and phrasing it slightly differently.

**The fix — `dedupeFuzzy(records, stats)`, called on every run, over the full merged set (stored
+ new, from every source):**

- Titles are reduced to a **canonical signature**: lower-cased, accents stripped, split into
  words, grammatical connectors removed (*le, la, de, du, au, château, …*), remaining words
  sorted. Two records **merge automatically** only when their signature is identical AND their
  date is identical — i.e. they carry the exact same set of meaningful words, regardless of word
  order, connectors, or the city label. Two unrelated real events sharing every content word in
  their name, on the same day, within the 15 km collection radius, would be an extraordinary
  coincidence, so this is treated as certain.
- **Deliberately not fuzzy beyond that.** A pair that merely *overlaps* — "Meeting d'Automne TDA"
  vs "Meeting d'Automne TDA Poneys" / "…Équitation" — is left alone: these read like two
  disciplines of the same meeting, not certainly the same record, and a wrong merge silently
  deletes a real event, which the project treats as worse than an extra card. Such pairs (same
  date, high but non-identical word overlap, Jaccard ≥ 0.6) are only **reported**
  (`stats.similarSameDay`, printed in the run summary) for a human to judge — never merged.
- **Which record survives a merge:** an already-stored record over a brand-new one (keeps a
  stable id and any already-verified URL); among ties, whichever already has `urlStatus: "ok"`;
  among further ties, a legacy `ACT_` id over a hash `EVT_` id; the loser's useful fields
  (organizer, description, city, locationName if the winner lacks them) are merged into the
  winner via the existing `mergeInto()` before it is dropped.
- **Tested against the real, live `data.json`** before this was applied: every one of the 9 pairs
  it merged was manually reviewed and confirmed to be a genuine rewording, not a distinct event
  (the sports "TDA Poneys/Équitation" and "Championnat de France CCE / …au Grand Parquet" pairs
  were confirmed to correctly stay **separate**, appearing only in the review list).

**Immediate cleanup, September 20:** applied once by hand (no network calls — the existing
`fromExisting()`/`dedupeFuzzy()`/`serializeEvent()` functions, exported for this purpose, reused
directly against the stored file) to the then-live `data.json`: **161 → 152 events**, 9 duplicates
merged. Going forward this runs automatically as step 3b of every real scan, so it is
self-healing, not a one-off — the next re-occurrence of this pattern (from Gemini, from
DATAtourisme, or between the two) is fixed the same way without intervention.

### K. Manual overrides — the feedback loop gets an output (item 24, September 21, 2026)

Item 15 shipped the *input* of the feedback loop (a "report an error" link on every card,
feeding a Google Form). It had no *output*: `data.json` is regenerated from scratch on every
scan, so a correction made there is erased by the next run. A visitor could report a wrong date
and nothing could be done about it that lasted.

`overrides.json` is now the only hand-edited data file in the repository, and it is applied on
every run:

```json
{
  "EVT_cd4a6118fa": {
    "note": "Date corrigée après signalement du 21/09",
    "fields": { "startDate": "2026-10-03", "price": "12 €" }
  },
  "EVT_0badc0ffee": { "hidden": true }
}
```

**Why it is keyed by event id.** The id is `sha1(title|startDate|city)` of the *original*
record. A fresh scan that re-reports the same event with the same wrong date derives the same
id, so it picks the same override up again. The correction is durable by construction — there
is no `locked: true` flag to set and no state to maintain.

**Why the record map is re-keyed afterwards.** `title`, `startDate` and `city` are exactly the
three parts of `eventKey()`. Correcting any of them moves the record to a different key, while
the next scan still reports the uncorrected one under the old key — both would be published, so
the fix would *create* the duplicate it was meant to remove. `applyOverrides()` therefore
re-keys the whole map and merges the collision. This is covered by a test that simulates a full
round trip: correct, serialise, reload, re-inject the uncorrected sighting — one record out,
carrying the corrected date.

**Order in the pipeline.** After the fuzzy dedup, before geocoding and URL verification, so a
hand-corrected address is actually geocoded and a hand-corrected link is actually checked.
Corrections to `lat`/`lng` set `geoSource: "manual"` and are never overwritten; corrections to
`city` or `locationName` drop the cached position and force a re-geocode.

**Nothing is accepted blindly.** Every value goes through the same coercion as pipeline data
(`isValidIsoDate`, `cleanUrl`, `cleanText`, `normalizeCategory`). A value that fails is skipped
and named in the run report, never written. Two traps found while testing: `cleanUrl()` and
`normalizeCategory()` answer `null` on a value they refuse, which would have *blanked* the field
instead of leaving it alone; and blanking `title` or `city` would produce a garbage `eventKey`.
Both are now rejections. An override matching no event is reported so the entry can be pruned.

**Still manual.** The form responses are not yet read by anything: a human reads the sheet and
writes the entry. Automating the ingestion is a separate step (see §9, item 48) and deliberately
not the same decision — the form is open to anyone with the link, so it is an unauthenticated
write path into published data.

### L. English interface (item 33, phase 1, September 21, 2026)

A FR/EN switch in the header, `?lang=` in the URL, the choice remembered per visitor, then
French. (Until 28/10 the browser's own language was the initial guess: dropped, item 96 —
Googlebot renders in en-US and Google showed the home page's English title.) 48 interface
strings in a `STRINGS` dictionary.

**Event data stays French, deliberately.** Titles, descriptions, schedules and prices are shown
exactly as the organisers publish them. A translated title cannot be matched back to the real
event: a visitor who reads "Mushroom Fair" finds nothing under that name on the organiser's
site, on a poster or at the ticket desk. In English the footer says so in one line. This also
keeps the recurring translation cost at zero — measured at ~8,700 tokens for a full pass over
the 152 events, which is cheap but not free, and would have to be re-paid for every new event.

**Category values are not translated either** — they are the data enum (`Sport & Outdoor`,
`Nature & Environnement`, `Culture & Ateliers`) and the `<option value>` the filter matches on.
Only the displayed label moves, through `categoryLabel()`. A test asserts that filtering still
returns results after switching to English, because translating the values would silently break
every filter.

### M. Period filter (item 49, September 21, 2026)

A fourth filter beside "date spécifique": today / next 2 weeks / next 3 months, defaulting to
**2 weeks** — 53 of the 194 events currently in the window. The default answers "what is on
soon" instead of dumping the full three months; "Dans les 3 mois" reproduces the old view for
anyone who wants it. An event matches as soon as it *starts* on or
before the last day of the period — one that started last week and runs until December is still
shown under "Today", which is what a visitor means by "what can I do today".

A specific date **overrides** the period rather than intersecting with it, so picking a date two
months out while the period says "today" cannot return an empty list.

### N. Feedback ingestion — the loop closes (item 48, September 21, 2026)

`scripts/feedback.js` reads the Google Form response sheet, published as CSV, on every run.
It is the input half of the loop; §3.K is the output half.

**The threat model drives the whole design.** The form is open to anyone with the link, so
every row is an unauthenticated write attempt against published data. Therefore:

| Signal | What happens |
|---|---|
| "n'existe pas", "annulé", "doublon" | **Auto-applied** as `hidden: true`, capped, always listed in the run report |
| "lien mort" | **Not** a hide: the URL's verification stamp is cleared so step 5 re-checks it and drops it on its own evidence |
| wrong date, price, title, place, "autre" | **Never auto-applied.** Queued in the run report for a human to transcribe into `overrides.json` |

Hiding is the only automatic action because it is reversible, idempotent, and the project's
own rule (§5) is that a missing event costs less than a wrong one. Writing a visitor-supplied
date or title into `data.json` is the exact opposite of that rule.

**Burst cap.** More than `FEEDBACK_MAX_AUTO_HIDE` (5) hide requests in one run applies
*nothing* and shouts in the report. Mass-hiding is the attack — emptying the site — so
refusing to act on a burst is the safe failure mode, not applying the first five.

**No state between runs.** Hiding is idempotent, so re-reading the whole sheet every time is
correct and needs no cursor file. The review queue is self-clearing instead: an event that
already has an entry in `overrides.json` drops out of it, so the list shrinks as it is worked
through rather than nagging forever.

**`overrides.json` always wins.** Auto-hides are the base layer, the hand-written file is laid
on top. If a visitor reports "cancelled" and the project lead has written a correction for that
event, the human decision survives.

**The sheet URL is never committed.** Responses can carry the optional contact field, and the
repository is public, which would make it harvestable. It comes from the `FEEDBACK_CSV_URL`
GitHub secret; unset, the feature is simply off. A feedback failure is logged and the scan
continues — the form must never cost a whole run.

**Robust to the form being reworded.** Columns are found by pattern, not by exact header (the
live sheet already has a stray trailing space in one of them), and problem types are matched on
keyword pairs rather than exact labels — "le lien est mort" and "lien cassé" both land on
`recheck`. Every distinct label seen is echoed in the run report with the action it mapped to,
so a miscategorised option is visible on the first run rather than silently mishandled. A CSV
with no id or problem-type column fails loudly instead of guessing.

### X. Static pages for search engines (item 68, September 24, 2026)

**Why.** The site is one page that loads `data.json` with JavaScript. A crawler sees a title, a
map and nothing else: none of the ~200 events is indexable, and nobody searching "que faire à
Samois" can land here. Search traffic is the precondition to any form of monetisation, so this
comes first.

**What.** `scripts/generate-pages.js` runs in the daily workflow right after the collector,
including on the days the cadence guard skips the scan, and writes plain HTML that needs no script:

| Path | Content |
|---|---|
| `/evenements/<titre>-<commune>-<jeton>/` | One page per upcoming event: dates, hours, place, price, age, description, organiser link, "Voir sur la carte", five other events in the same commune. schema.org `Event` markup |
| `/que-faire/<commune>/` | "Que faire à … ?" — every upcoming event in the commune. **Since 11/10 (item 87)**, a page with fewer than 5 events (`NEARBY_BELOW`) adds « Autour de … »: the 3 nearest communes within 8 km, each with its next 2 outings (exhibitions only if nothing else) and a link to its page. A commune's position is the median of its events' positions (model coordinates left out when anything better exists) — no extra file, no network. Replaces a `noindex` under a threshold, which would have flipped with every scan. **Also since 11/10**, six towns with steady volume (Barbizon, Moret, Samois, Thomery, Nemours, Avon) get « … en quelques mots » under the list: a few hand-written lines in `CITY_ABOUT`, about what is there all year (heritage, landscape, people), never what is on, so they stay true without a scan. Proofread by the project lead before publication |
| `/que-faire/` | Index of communes, linked from the footer of `index.html` (a plain link, so a crawler finds it without JavaScript). **Since 11/10 it is the "by town" hub, not a second answer to « que faire à Fontainebleau »**: `<h1>` « Les sorties commune par commune autour de Fontainebleau », title « Sorties par commune autour de Fontainebleau : Barbizon, Samois, Moret… » (fixed list `HUB_TOWNS`, kept only while the town has a page, so the title does not move with each scan), an intro linking to the home page as « l’agenda complet de Fontainebleau et ses environs ». The breadcrumbs of `/ce-week-end/`, `/aujourdhui/` and `/sorties/` call it « Communes » |
| `/sorties/<thème>/` | **Since 30/09.** Seasonal pages — marchés de Noël, Noël, brame du cerf, champignons, Halloween — matched on the title. **Never deleted**: the address outlives each year's events, and out of season a short text says when to come back. Every matching event page links to its theme. **Since 04/10 (item 81):** an optional FAQ (our own text, no event data) and a link to a related holiday hub; Halloween's title worded as the search is typed (« Que faire à Fontainebleau pour Halloween 2026 ? ») |
| `/sorties/vacances-<nom>/` | **Since 04/10 (item 81).** School-holiday hubs, chosen by **date**, not title: everything on during the holidays, one section per day (each outing once, on its first day still to come, « jusqu’au … » when it lasts), long exhibitions apart, contents by week labelled with dates, « Idées de sorties en famille » picked on the title (conté, jeu de piste, magie, Halloween…) unless the organiser set an age floor of 12+ — `ageMin`/`ageMax` cannot do it, every event in the window is 0-99. FAQ. Dates in `HOLIDAYS.periods` (hand-maintained); once the last period is over, the page says so and stays. Every event page inside the period links to it. First: Toussaint 2026 (17/10 → 02/11); Christmas 2026 (19/12 → 04/01/2027) added 17/11. Since 17/11, `seasonalHubs()` puts the hubs with something to come first and the short link lists show only those (§7) |
| `/sorties/` | **Since 04/10.** Index of every seasonal hub, linked from the home page footer and `/que-faire/` |
| `/sorties/en-ce-moment.json` | **Since 04/10.** The weekend page's « En ce moment » picks and counts (holiday hubs from 30 days before, then themes with dates in the next 30 days). Read by `index.html` for the row of outlined chips under the weekend pill: the home page never re-implements theme matching, as with `agenda/feeds.json`. Checked on read like any data: `/sorties/<slug>/` paths only, text only, 4 chips at most; hidden when empty or unreadable. Since 04/10 it carries `nameEn` too, shown when the home page is in English (the pages it opens are bilingual) |
| `/ce-week-end/` | **Since 30/09.** The coming weekend (on Sunday, the day itself), rebuilt every day: time column sorted by hour, category dots that double as a filter, "Gratuit" badge, clickable contents with sticky day headings, **since 04/10 (item 77)** an « À ne pas manquer » section first (rule below), a « Gratuit » switch that combines with the category filter (shared with `/aujourdhui/` and the holiday hubs), and on Sunday « Le week-end prochain » after the day's list (**since 12/10**, a Sunday-built page read after that Sunday — Paris date of the phone — hides the past weekend and shows the next one as the page: its date line, count, list and « À visiter », generated hidden; on other days nothing changes; the toc is hidden then), "En ce moment" links to the seasonal pages with dates in the next 30 days (holiday hubs first, from 30 days before they start), share button (since 04/10 the chips carry no visible label, and the date line always reads « Week-end du … », with « · aujourd’hui dimanche » on Sunday). Promoted by a pill in the banner of `index.html` (« Ce week-end : N sorties → », counted live; since 04/10 next to « Aujourd'hui : N sorties → »; on Sunday the weekend pill is the one kept; the pill carries no pictogram since 04/10, judged too busy — it stays on the weekend page) and by a « Ce week-end » option in the Period filter |
| | **« À ne pas manquer » rule (item 77)** — written, not a taste. Eligible: a legitimate source (`source` set: organiser's site, DATAtourisme, OpenAgenda — **never Gemini alone**), `urlStatus: ok`, 4 days at most. Ranked: seasonal outing (a `/sorties/` theme), then a big date by its title (fête, festival, salon, foire, marché, concours, brocante, vide-grenier), then the longest, then by title. 4 at most (`PICKS_MAX`). The picks stay in their day sections too. Promoting a wrong date is worse than promoting nothing |
| `/aujourdhui/` | **Since 04/10 (item 78).** « Que faire aujourd'hui autour de Fontainebleau ? », same template as `/ce-week-end/`: outings of the day sorted by hour, then exhibitions and visits open that day, category filter, share button, links to the weekend page. **The page carries today and tomorrow**: it is rebuilt by the daily workflow, which GitHub starts around 12:00-13:30 UTC (cron 06:00), and since 12/10 by the nightly `pages.yml` (23:17 UTC); without the hidden block it would show yesterday until then. Tomorrow's block is `hidden`; a few lines of script show the block of the phone's date (Paris), and if the phone is past both (a failed run) a note says the page is out of date and points to the home page. Without JavaScript, the day it was built. The page changes every day: one small commit a day |
| `/nos-sources/` | **Since 04/10 (item 79).** How the agenda is collected and checked, with the day's counts per source, links verified and dates to confirm. Every claim is something `fetch-events.js` does (dead link → record dropped, weekday contradiction → rejected, 20 km radius, BAN); what is not checked is said too (organisers are not called). Gemini is named. Linked from the footer of every generated page, each event page's provenance block, and the home banner |
| `/sitemap.xml` | All of the above + the home page (the hand-written sitemap of 22/09 is now generated). Only self-canonical addresses: `?lang=en` and its `hreflang` pair were removed on 07/10 (§7) |
| `/404.html` | **Hand-written, not generated.** What GitHub Pages serves for a missing path — mostly a visitor arriving from a search result for an event that is over |
| `index.html`, between `<!-- home-picks:start -->` and `<!-- home-picks:end -->` | **Since 08/10 (item 86).** The home page's only generated part: up to 6 « Suggestions pour les prochains jours » — the « À ne pas manquer » rule over the next 14 days (`homePicks()`), shown by date with a link to each fiche. Rewritten only when the picks change, with the file's own line endings; markers missing → a warning, nothing written. In the page, `renderHomePicks()` hides what is over and formats the dates for English. Followed by a hand-written paragraph about the area (`homeAbout1`/`homeAbout2` in `STRINGS`), whose claims must stay true for `fetch-events.js`. Both sit **below** the views and the subscribe button, in small type: the first screen is unchanged |
| `index.html`, between `<!-- home-seasons:start -->` and `<!-- home-seasons:end -->` | **Since 20/11 (items 106, 113).** The seasonal tiles, right **under the banner**, before the filters: one per page of `homeSeasons()` (themes with a date in the next 30 days — **from 15/11 to 06/01, only the Christmas themes**, 22/11 —, the Advent calendar, the gift page), icon + short name (`icon`, `short` in `THEMES`) + a count, the page's h1 as `title`. Order: markets, gifts, Advent, Christmas, then the rest (`HOME_SEASON_RANK`). `renderHomeSeasons()` hides a tile past its `data-end`, the strip when none is left, swaps `data-fr`/`data-en` as text, and counts clicks as `season-tile`. Markers missing → tiles not written, suggestions still are |

Pages are French only, like the data they are made of (only `description` is translated, and the
English text is machine output — not something to put in front of a search engine).

**Rules, each one a lesson from earlier in this document:**

- **The script never writes `data.json`.** The first draft did, and rewrote it as a bare v1
  array — dropping `schemaVersion` and `windowEnd` — after crashing on the v2 object it could
  not read. The pipeline stays the only writer: `serializeEvent()` stores `pageUrl` using the
  generator's own `pagePath()`, so the two can never disagree. The field is derived on every
  write, never carried over.
- **Addresses are stable.** A title-date slug changes whenever an override or a merge edits the
  title, and a URL Google already holds breaks. The address ends with a token of the `id` — the
  hash for `EVT_…`, `act014` for the v1 `ACT_014` records still live — and the id is kept for
  the life of a record. When the readable part changes, the old folder becomes a
  redirect to the new one (no `noindex` since 31/12: it kept Google from handing over).
- **The `<title>` leads with year and date** (since 30/09): « Melun Fête son Brie 2026 — sam. 3 oct. »
  — the searches that click carry the year. The `<h1>` and the address do not change.
  **Since 04/10 (item 80)**: « Melun Fête son Brie 2026 (sam. 3 oct.) : horaires, tarif, accès ».
  The town follows the name with its preposition (« au Châtelet-en-Brie »), unless the title
  already holds it. The words after the colon only promise what the page shows — `horaires` if
  `schedule`, `tarif` if `price`, `accès` if a named venue at an exact position — and are added
  only while the title stays ≤ 70 characters (as many as fit, in that order); the date is never
  dropped. « Programme » is never promised: no description carries one. The brand suffix only
  when the whole title stays ≤ 60 characters — in practice, never; Google shows the site name
  on its own. **The meta description answers before it describes**: « Samedi 3 octobre 2026,
  10h–18h, Place Saint-Jean à Melun. Gratuit. » then the event text, cut at 155 characters.
- **Past events are deleted**, not tombstoned: `404.html` does that job for every one of them,
  with no state to keep. A multi-day event keeps its page until its last day.
- **schema.org `Event` only for events whose link was verified** (`urlStatus: ok`, 173 of 214).
  A rich result with a wrong date is worse than none — the principle of §5 applied to Google.
  An approximate position is not sent as `geo`. An `Offer` is only emitted for an unambiguous
  price (`Gratuit`, `12 €`): "Gratuit pour les adhérents" or "10 € plein, 8 € réduit" would have
  become a false price in a search result. The page itself always shows the full text.
- **Everything is escaped**, JSON-LD included (`<` → `\u003c`, so a title cannot close the
  script block); links go through the same `http(s)`-only check as `safeUrl()` in the frontend.
- **Deterministic, written only on change.** A run with nothing new writes nothing and commits
  nothing. Everything is computed in memory before the first write, so a crash leaves the
  previous pages intact; the workflow step is `continue-on-error` — a page failure never blocks
  the data.
- **The commit names its paths.** `git add -A` at the root was proposed and refused: the bot
  publishes to `main` without review, and any stray file would go live. `-A` is used on the
  generated folders only — `evenements/ que-faire/ sorties/ ce-week-end/ aujourdhui/ agenda/ publier/` —
  so deletions are published too. **A new generated folder must be added to that list** in
  `daily-check.yml`, or it is rebuilt every day and never published (caught on 30/09 for
  `sorties/` and `ce-week-end/`).

**Frontend.** Each card links to its page ("Fiche" / "Page"). `?event=<id>` — the target of the
pages' "Voir sur la carte" — widens the period filter if needed, opens the marker and highlights
the card; it runs once per load.

**Town filter (same day).** A fourth filter, « Ville », next to the period. It passes the test
the age filter failed (§7, 23/09): Fontainebleau holds 142 of 214 events and every other town
1 to 11, so each option returns a genuinely different set. Options are built from the data —
only towns with something upcoming, so no option leads to an empty list by construction.
Choosing a town frames the map on its markers (capped at zoom 14). `?ville=<nom>` is the target
of "Voir sur la carte" on the commune pages; it is applied only if the name is in the list.

**Size.** 214 events → 214 + 25 HTML files, ~2 MB. The first commit is large; after that a
scan touches only the pages whose event changed, plus the commune pages listing them.

**Tested offline** (13 cases, scratch suite): both `data.json` shapes, HTML and `</script>`
injection, `javascript:`/`data:` links, JSON-LD gating, prices, age wording identical to the
cards, past and running events, redirect on title change, legacy ids, slugs, serializer/generator
agreement, sitemap, and an end-to-end run on disk (idempotent, deletions, `data.json`
untouched). Rendered in a headless browser: event page, commune page, 404, and the deep link.

### W2. Sibling duplicates, judged (item 51c, September 24, 2026)

§3.W stopped automatic merging at "sibling" titles — each carries a word the other lacks —
because « Meeting TDA Poneys » / « TDA Équitation » (two competitions) and « Meeting TDA CREIF »
/ « TDA (Tournée des As) » (one) have the same shape. Structure cannot separate them; meaning can.
The shadow comparison (§3.Z) then showed ~15 true duplicates on the live site (« La Flûte
enchantée » ×2, « sentier 17 » ×4, four « Murder Party » at Blandy…), and the project lead asked
for them to go without manual review.

`scripts/dedupe-judge.js`, run after `dedupeFuzzy()` and before the overrides:

1. **Candidates, mechanically**: same occasion (same rule as §3.W — two single days must be the
   same day), compatible towns, shared **distinctive** words: kind-of-event words (concert,
   visite, découverte, initiation…), place words (Fontainebleau, forêt, château…) and the towns
   themselves do not count. ≥ 50 % shared, and a single shared word only if it is long
   (« collectionnistes », not « noël »). 93 pairs on the data of 24/09.
2. **Judged by Gemini without grounding**, both full records side by side (dates, venue,
   organiser, schedule, description, link), structured answer. The prompt names
   the TDA trap and says "in doubt, false". This call compares two records we already hold: no
   search, outside the grounding terms (§3.G), like the translation.
3. **Verdicts cached** in `dedupe-cache.json` (generated, committed), keyed by the two ids. A pair
   is asked once. A duplicate re-reported by a later scan gets back its old id (the id is a hash of
   its key) and is merged again for free. Entries expire after 150 days.

Merging keeps the stored, verified record (id, hence overrides, and title stay) and takes from the
other what it knew better: a deeper page on the same site, an exact position over an approximate
one, an image. Three variants collapse into one whatever order the pairs come in.

Safety: a record hidden in `overrides.json` is never merged (a hidden winner would take its
duplicate down with it); `"keepSeparate": ["EVT_…"]` forbids a pair whatever the verdict — that
is how a merge listed in the run report is undone. Without a key, only cached verdicts apply; a
failing call changes nothing. Tested with a simulated Gemini: merges, siblings kept, cache reuse,
escape hatches, failure, and candidates that must never be asked (two evenings, two towns).

**Since 12/10: two towns for one event.** Candidates used to need compatible towns, so a source
filing a village event under « Fontainebleau » kept it on the site twice: « La Balade du Goût »
(Fontainebleau / Chailly-en-Bière, the same tourist-office page), « Jardin des Noues »
(Veneux-les-Sablons / Moret-Loing-et-Orvanne, same page), « Nordique Bellifontaine » (Montigny /
Fontainebleau), « Nord-est des Trois-Pignons » ×3. Rule 1 of `dedupeFuzzy()` does not catch them
either: since 05/10 a title of two significant words never merges across towns (the Christmas
markets of Flagy and Ville-Saint-Jacques). Two towns are now asked when **both link to the same
page** (`pageKey()`: host + path + query, never a bare home page — this also lifts the
short-word rule) **or one title's distinctive words hold the other's**. The judge still decides;
its prompt says two towns alone are not a « no », but two towns with nothing else in common are
two events. Measured on `data.json` of 11/10: 66 candidates, 15 of them across towns — the five
duplicates above plus the 25ᵉ Salon du Champignon (Avon / Fontainebleau), and a few the judge
should turn down (Octobre Rose in two villages, Halloween evenings). Same day, a title made of
a number: « 4211 km » ×4 at the Théâtre municipal had no distinctive word at all, numbers being
dropped as ordinals and years. A number of three digits or more that is not a year now counts,
« 4 211 » written « 4211 », and stands alone like a long word (`isNameNumber()`).

**Note on timing**: the step runs inside a real scan. The cadence guard (60 h) skips everything on
the days in between, so the first merges appear on the next scan.

### Z. Direct sources and the shadow comparison (item 72, September 24, 2026)

**Goal.** Take the published data out of the grounding terms (§3.G, §8) without losing key
events. Decision of 24/09: nothing changes in production until legitimate sources find
**≥ 90 % of the published events over several consecutive runs**; the residue stays on Gemini
as a known, accepted risk. Obscuring provenance was proposed and rejected (§7).

**Survey of the sites behind the Gemini events** (host of the `url` field, 167 events):

| Site | Events | What it exposes | Reader |
|---|---|---|---|
| fontainebleau.fr | 27 | TYPO3 agenda page, plain HTML; **RSS feed of the agenda** with a machine-written date line | `city-rss` since 29/09, **deterministic** (was `page`). Blocked from GitHub (HTTP 418) until the city's provider adjusted its firewall on 21/11; read directly at every scan since (72c, 101) |
| fontainebleau-tourisme.com | 23 | Apidae list (133 events, paginated) + one page per event in a stable format | `apidae-ot`, **deterministic** |
| anvl.fr | 22 | Calendar from a booking plugin (AJAX); RSS feed | `page` on the feed — partial. **Since 29/09 also read on jagispourlanature.org** (national volunteering platform, one page per outing, robots.txt allows it): `page` + `follow` |
| chateaudefontainebleau.fr | 19 | Agenda page + rich RSS feed | `page` |
| chateau-blandy.fr | 10 | "Programmation à venir" | `page` |
| grandparquet.com | 9 | **`.ics` feed** (The Events Calendar) | `ics`, deterministic |
| ccmsl.fr (Communauté de communes Moret Seine & Loing) | 0 (added 05/10) | Intercommunal agenda of a dozen villages south and east of the forest; machine-written cards "Commune / Titre / Date de début / Date de fin" (44 on 05/10) | `ccmsl`, **deterministic**; no page per event, so the URL is the agenda with an anchor per card. Office hours, job forums and, since the first full run, neighbourhood events too small for a visitor (lotos, library sessions, parents' evenings…) excluded by title (`exclude` in `sources.json`) |
| gah-briardises.com | 0 (added 05/10) | Programme of the Briardises amateur theatre festival: one performance a night in a different village, with date, town, venue, time | `page` |
| grezarts.com | 0 (added 05/10) | Static page of the Grez-sur-Loing artists' association (yearly open studios) | `page` |
| chatelet-en-brie.fr | 0 (added 12/10, item 90) | Town hall agenda: every event in full on one page (date, time, place, price). Crawl-delay 15 s, kept by reading that single page | `page` |
| saint-mammes.com | 0 (added 12/10, item 90) | WordPress agenda listing posts by date, one post per event (time, meeting point); also announces Communauté de communes events already read by `ccmsl` | `page` + `follow` |
| hericy.fr | 0 (added 12/10, item 90) | WordPress calendar (All-in-One Event Calendar) with an **iCalendar export** of the whole agenda; no page per event, no category | `ics`, **deterministic** dates; an anchor per event on /agenda/ (`link`), category from enrich() |
| bourronmarlotte.fr | 0 (added 12/10, item 90) | WordPress agenda: "À venir" list (date, time, place) above the archives, one page per event | `page` + `follow` |
| milly-la-foret.fr | 0 (added 12/10, item 90) | WordPress posts titled with their date, one per event; many youth-service and support-group meetings (excluded by title) | `page` + `follow` |
| aaff.fr, vaux-le-vicomte.com, ville-melun.fr | 8 + 3 + 3 | Agenda built by JavaScript: the raw page holds no event; a headless browser did not recover them either | not read (`enabled: false`) |
| david-nature.com | 3 | `robots.txt`: `Disallow: /` for every robot | **never read** |

Most Gemini events point to a site's **home page**: the model found the event somewhere but did
not keep the page. Direct reading gives each event its own page — a quality gain on its own.

**Code.** `sources.json` (hand-edited registry) → `scripts/sources.js` (readers) →
`scripts/compare-sources.js` (comparison, report). Workflow `sources-compare.yml`: Mondays and on
demand, **read-only** (`contents: read`), report in the job summary and as an artifact. Nothing
it reads is published.

- Manners: identified user agent, `robots.txt` honoured (own group first, then `*`, longest rule
  wins), one request per second per host, page caps. The tourist office costs ~110 requests per
  run, about two minutes.
- `apidae-ot` is deliberately **not** model-based: dates come from "Périodes d'ouverture" through
  a tested French date parser (`Du 05/06 au 02/11/2026`, `Du vendredi 2 au dimanche 4 octobre
  2026`, several periods in a row…). The town comes from the list's `data-apidae-commune`, not
  from the page: the first postcode on an event page is the tourist office's own address.
- `page` sends the page text to Gemini **without the search tool**, structured JSON output, with
  links kept as `text (url)` so each event can get its own page. (A first version wrote
  `<url>`, which the tag stripper then removed: caught by a test.)
- Matching: *certain* = same or contained title (≥ 12 characters), or all distinctive words
  shared; *probable* = ≥ 70 % of distinctive words shared. Always with overlapping dates and a
  compatible town. Kind-of-event words (exposition, concert, visite…) and place words (Fontainebleau,
  forêt, château…) do not count: on the first run DATAtourisme's all-year "Le marché de
  Fontainebleau" matched every "… en forêt de Fontainebleau".

**First run, 24/09, local, without the Gemini-read sites** (no key on the project lead's machine):
**43 %** of 210 published events found (79 certain, 12 probable). The tourist office alone finds
63. The `page` sources run in CI. The report lists every missed event by site of origin, the
probable matches to check by eye, and events read on the sites but **absent** from Fontainebleau
Live (61 from the tourist office alone: a coverage gain to sort, not a list to publish).

**Found on the way: published duplicates.** Matching the published set against itself finds
~20 groups, about 15 of them true duplicates under two titles (« La Flûte enchantée » ×2, « Les
Collectionnistes » ×2, « Y'a de la joie » ×2, « Blandy enchanté » ×2…). They inflate the
comparison's denominator and show twice on the site. Item 51c.

### Z2. The organisers' sites become a source (item 72, step 2, September 24, 2026)

The first CI comparison run (24/09) read the sites fine from GitHub — except fontainebleau.fr,
which answers **HTTP 418** to cloud addresses while answering normally elsewhere: not worked
around, the site decides who reads it. It found 68 events Fontainebleau Live did not have. The
project lead asked to publish them, to take the more precise information (links, positions), and
not to review anything by hand. Gemini grounding stays on, unchanged.

**A fourth source in `fetch-events.js`**, after OpenAgenda, same validation as every other source.
Each site record goes, in order:

1. **Confirm and enrich** an event already held — exact key, or `isSameOccurrence()`. This uses
   a new `enrichFrom()`, not `mergeInto()`: it **never touches the dates** (one dated performance
   on a site must not shorten a multi-day record it matched), takes the event's own page when ours
   is a home page (or a deeper page on the same site), takes a postal address when our position is
   approximate — the geocoding step then re-resolves it — fills blanks, and marks the record
   `source: "site"`.
2. Otherwise **add it**, unless it is a standing offer: a period longer than 14 days (the
   DATAtourisme "recurring" threshold, §3.H) confirms but is never announced — the château's little
   train, a museum's six-month opening.
3. Wording too different for `isSameOccurrence()` is caught by the judged dedupe (§3.W2), which
   keeps the stored record and, for a site record, merges through `enrichFrom()` too.

**`source: "site"`** is now a provenance value (validation, `fromExisting()`, the comparison).
It says "a legitimate source confirms this": the grounding exit criterion (§3.Z) is readable in
`data.json` itself.

**The tourist office's pages are completed by Gemini without grounding**: category, one-sentence
description (reformulated, not copied), hours, venue with postal address, organiser, age. Dates
are never asked — they come from the tested parser. Cached by page URL + text hash in
`sources-cache.json` (generated, committed) like the translations: an unchanged page costs nothing.

**Reader fixes from the first CI run**: pages are cut to their `<main>` / longest `<article>`
(Blandy's menus were three quarters of the text); a `follow` pattern reads the event pages a list
links to, where the dates are (Blandy, Samois, Moret); Henson is disabled — its "Évènement" tag
was a news archive for every Henson centre, its Fontainebleau outings are shop offers.

Daily workflow: timeout 20 → 30 minutes (polite reading, one request per second per host, ~5 min
when a real scan runs), `sources-cache.json` committed. Tested: unit tests for `enrichFrom()`,
period split, standing offers, the enrichment cache, `mainContent()`; and **an end-to-end run of
`main()` on the real data.json with a simulated internet** — Trail de Barbizon kept its id, gained
the event page and an address, dates untouched; a duplicate brocante enriched, not duplicated; two
new events added; a standing offer refused; a `robots.txt` Disallow never fetched.

**First real run (#44, 24/09, manual)**: 21 minutes (was ~5 before sites and judged dedupe). 210 →
225 events: **41 added** (36 from the tourist office), **34 existing events got a more precise link**,
18 confirmed by a site, **43 duplicate pairs merged** out of 120 judged — all checked by hand
afterwards, no wrong merge (TDA Poneys / Équitation kept apart; of the brame du cerf outings only
the two Henson ones merged). Provenance after the run: 120 Gemini-only, 58 site, 25 DATAtourisme,
22 OpenAgenda.

**One flaw, fixed the same day**: 5 of the 41 additions were dates of events already published as
one span — the tourist office lists « Sauvages ! » and the Marie-Antoinette concerts date by date.
`isSameOccurrence()` missed them (short title), and the judge — rightly cautious, "a programme and
one of its dates are two things" — kept them apart. Rule added: a **new** site record whose dates
sit inside an existing span, with a matching title (`matchLevel()` of the comparison) and town,
confirms that span instead of being added. Limited to new site records, so an event a site merely
confirmed is never folded into a larger one. The 5 already published are hidden in
`overrides.json` with the reason; later scans never add them again.

### Y. Calendar feeds and the free partner widget (items 69 & 71, September 24, 2026)

Two ways for the programme to travel without anyone coming back to the site. Both are built from
what §3.X already produces, and neither adds a server, an account or a dependency.

**Calendar feeds.** `generate-pages.js` also writes iCalendar files that a calendar app
subscribes to and re-downloads on its own:

| File | Content |
|---|---|
| `/agenda/fontainebleau-live.ics` | Everything |
| `/agenda/categorie/<type>.ics` | One per category (« Sport & Outdoor »…) |
| `/agenda/commune/<commune>.ics` | One per town — same slug as `/que-faire/<commune>/` |
| `/agenda/feeds.json` | Index name → path, read by the site and the widget page: nothing outside the generator ever rebuilds a slug |

On the site, « Ajouter à mon agenda », **below** the map + list (or the calendar), opens a panel whose feed follows
the filters (town first, then category, else everything): Google Agenda (`calendar.google.com/…?cid=webcal://…`),
Apple / Outlook (`webcal://`), copy the link. Each commune page offers its own feed.

Rules, all silent failures if broken — a calendar app that cannot read a feed just shows nothing:
- RFC 5545: CRLF, lines folded at **75 octets** (not characters), `\ ; ,` escaped, all-day
  `DTEND` **exclusive**. `.gitattributes` marks `*.ics -text`: with `core.autocrlf` on the
  project lead's Windows checkout, git would otherwise store them with LF.
- `UID` = event id: an app updates an entry instead of duplicating it, and drops it when it
  leaves the feed. `DTSTAMP` comes from `lastSeen`, not the clock: an unchanged event is an
  unchanged file, so no daily commit.
- **Events longer than 7 days are left out** (39 of 214 on 24/09). A four-month exhibition as
  an all-day entry would sit at the top of the visitor's calendar every day until January.
  They keep their page and stay on the map.
- All-day entries only: `schedule` is free text (« 9h30–12h30 et 14h–17h »), and a time guessed
  from it would be a wrong time in someone's phone. Hours go in the description.
- `TRANSP:TRANSPARENT`: a listing, never shown as "busy".
- **A published feed is never deleted.** A town with nothing left gets an empty calendar:
  some apps show an error, or drop the subscription, when a feed starts returning 404.
- Google refreshes subscribed calendars on its own schedule, sometimes more than a day: the UI
  says so. Google cannot add a subscription from its mobile app — the hint says to use a computer.

Validated with an independent parser (Python `icalendar`, scratch only): all 30 files parse,
175 events in the main feed, every line ≤ 75 octets.

**Free widget.** `/widget/?ville=…&cat=…&n=…` is a small hand-written page meant for an
`<iframe>` on a partner's site (town hall, tourist office, lodging, club). It reads `/data.json`
itself, so it is always as fresh as the site. Same hostile-input rules as `index.html`
(`textContent` only, links are same-site paths of the generated shape). `noindex`, and **no
analytics**: it runs on other people's pages, whose visitors agreed to nothing from us. A town
unknown to the data is not echoed in the heading.

`/widget/integrer/` is the partner page: pick town, type and count, see a live preview, copy
the code. The code is the iframe **plus a plain link under it** to the commune page — a link
inside an iframe counts for nothing in search, the one in the partner's own page does. The free
tier asks to keep that mention; a paid tier (own colours, no mention, own events first) is not
built — see §9.

### V. The real brand arrives (item 61, September 23, 2026)

The project lead delivered the Fontainebleau Live artwork: an oak leaf — the forest — with a
live-signal trace through it, plus a scene of trees, château and people out walking.

**Colours were measured, not guessed.** Every file is an interlaced PNG, so reading the palette
needed a small Adam7 decoder rather than an eyedropper on a screenshot:

| | | |
|---|---|---|
| forêt | `#1d3b29` | 12.28:1 on white |
| lime | `#afe14f` | 8.02:1 on the forest green, **1.53:1 on white** |
| crème | `#f4f3ef` | the page background |
| grès | `#c9a059` | the château in the artwork |

**The invented accent goes.** The terracotta `#e2653c` was chosen on 21 September to differentiate
from a neighbouring site, at a time when no brand existed. One does now, and it carries its own
warm colour — the sandstone of the château. Keeping both would have been two accents arguing.

The split the token system already had makes this work: lime is 1.53:1 on white and can never
carry text on paper, so it stays `--accent` (dark grounds only) while `--accent-ink` becomes the
sandstone darkened to `#8f6a25`, which reads at 4.93:1. Two names, one impossible mistake fewer.

**Which file goes where, and why it matters.** The lockup with type is transparent with *dark*
lettering: correct on the cream footer, invisible on the dark banner. The banner therefore uses
the app icon, which carries its own dark ground and reads anywhere. The wide scene is 1200×630
but transparent with the drawing in the left third — a transparent link preview is composited by
each platform on whatever background it likes, so dark artwork vanishes on a dark card. It is
flattened onto the brand cream, scaled to 72% of the card height and centred, which turned the
previous generated placeholder into the real thing.

| Rôle | Fichier |
|---|---|
| Favicon | `favicon.ico` à la racine (16/32/48, feuille sur le carré vert foncé) — seul favicon depuis le 24/09 (§7) ; Google affichait encore l'ancien au 29/09, indexation redemandée (61c) |
| Icône PWA | `Icon-FL-pwa-vS.png` (192), `Icon-FL-pwa-vH.png` (512) |
| Icône iOS | `Icon-FL-pwa-vH.png` |
| Marque du bandeau | `Icon-FL-pwa-vS.png` |
| Signature du pied de page | `Icon-FL-v1ST-512-512.png` — un clic ramène en haut de la page (29/09), en gardant filtres et sélection |
| Aperçu de lien | `og-image.png`, composé depuis `BackgroundDeco-FL-v1.png` |

**Favicon v2 — essai posé le 23/09, à trancher en regardant un onglet.** La v2 est une feuille
vert foncé, la v1 une feuille lime. Les deux sont 32×32, la v2 n'est plus entrelacée (le point « à
faire plus tard » de l'item 61b, réglé au passage sur ce fichier). Leur contraste est exactement
inverse, et aucune des deux ne gagne partout :

| | Onglet clair (#f1f3f4) | Onglet sombre (#202124) |
|---|---|---|
| v1, lime (#9dcd4a) | 1,67:1 — invisible | 8,64:1 |
| v2, vert foncé (#2f502e) | 8,18:1 | 1,77:1 — invisible |

La v2 est le meilleur choix unique parce que le thème clair reste le défaut des navigateurs. Le
vrai correctif serait de déclarer les deux avec `media="(prefers-color-scheme: …)"` sur les `<link
rel="icon">` — deux lignes, les deux fichiers existent déjà. Non fait : les navigateurs qui
ignorent `media` retiennent la dernière icône déclarée, donc l'ordre décide qui est mal servi, et
il faut vérifier sur de vrais onglets avant de choisir cet ordre.

**Espacement du bandeau, corrigé le 23/09.** La marque était trop collée au texte. L'écart passe
à `clamp(1.1rem, 2.4vw, 2rem)` — 16 → 29 px sur un écran large, 11 → 18 px sur téléphone. Le
budget est venu d'un défaut trouvé en mesurant : `.header-inner` réservait toujours `6rem` à
droite pour le sélecteur de langue, alors qu'en dessous de 560 px celui-ci passe **au-dessus** du
contenu (le bandeau prend 3 rem de marge haute). Sur un écran de 320 px, ces 96 px inutiles
laissaient 133 px au bloc de texte, pour un mot — « Fontainebleau » — qui en mesure environ 217 et
ne peut pas se couper. Le retrait de cette réserve sur mobile rend 89 px : l'écart augmente et le
texte cesse d'être rogné.

**Left for later:** the source PNGs are interlaced, which costs size for no benefit on an icon
(73 kB for the 512). Re-exporting them non-interlaced, and the footer lockup at the size it is
actually displayed, would trim the page. Not urgent: roughly 95 kB of brand imagery loads on a
page view, the rest is fetched only by a scraper or when installing the app.

### W. Where title matching runs out (item 51 follow-up, September 23, 2026)

Three more duplicate groups reported live. They failed for three different reasons, and only two
of them are fixable by rule.

| Groupe | Ce qui bloquait | Réponse |
|---|---|---|
| « Exposition Le panache des Lumières » ×2 | 19 sept. → 25 janv. contre 20 sept. → 25 janv. : la règle exigeait un jour de début identique | Règle assouplie |
| « Soirées » / « Soirée aux Chandelles » | pluriel : deux chaînes différentes, donc deux ensembles de mots différents | Règle assouplie |
| Chandelles ×3, #ForêtBelle ×3 | chaque titre porte un mot que l'autre n'a pas | **Aucune règle** — `overrides.json` |

**Assouplissement 1 — le pluriel.** Le `-s` ou `-x` final est retiré des mots d'au moins cinq
lettres. Le seuil n'est pas cosmétique : sans lui, « bus » deviendrait « bu » et « mas »
deviendrait « ma ».

**Assouplissement 2 — les périodes qui se chevauchent.** Deux fiches pluri-journalières dont les
périodes se recouvrent décrivent la même chose ; deux fiches d'un seul jour, non. Un concert le
14 et un concert le 15 sont deux concerts, et les fusionner en supprimerait un. Une période et un
jour isolé ne fusionnent pas non plus : une date unique à l'intérieur d'une saison est un
événement, pas une redite de la saison.

**Mesuré avant d'être écrit :** sur les 222 fiches publiées, les deux assouplissements réunis ne
produisent que **2 fusions supplémentaires**, toutes deux vérifiées à la main. Le rendement est
faible parce que la règle de §3.P avait déjà fait le gros du travail — c'est le résultat attendu,
pas une déception.

**Ce que la règle ne fera pas.** « Soirée aux Chandelles - Clôture de saison » et « Soirée aux
Chandelles : Clôture festive » ont exactement la forme de « Meeting d'Automne TDA Poneys » et
« … Équitation » : chacun porte un mot propre. Le premier couple est une même soirée décrite deux
fois, le second deux épreuves distinctes. **Rien dans les titres ne les sépare.** Un seuil de
similarité les fusionnerait tous les deux, et la garde des parapluies de §3.P — qui existe
précisément pour protéger le cas TDA — serait perdue. La règle s'arrête donc ici, volontairement :
la consigne du chef de projet était de réduire les doublons *sans évincer trop d'événements*.

**Ce qui prend le relais.** Le rapport de run listait déjà ces paires ; il donne désormais leur
identifiant, de sorte que trancher revient à coller une ligne dans `overrides.json` (§3.K) au lieu
de fouiller `data.json`. Les deux groupes signalés ont été traités ainsi — quatre fiches masquées,
chacune avec sa raison écrite —, après vérification sur les sites des organisateurs :

- **#ForêtBelle** : le SMICTOM annonce bien un week-end du 26 **et** 27 septembre, le ramassage
  sur la D607 ayant lieu le dimanche 27 de 9 h à 12 h. La fiche conservée portait déjà ces dates
  et ces horaires : **aucune date n'a été corrigée**, les deux autres fiches pointaient seulement
  vers des associations participantes plutôt que vers l'organisateur.
- **Soirées aux Chandelles** : vaux-le-vicomte.com confirme que le 26 septembre est la dernière
  de la saison, sur un thème guinguette. Cette précision n'existait que dans les deux fiches
  masquées, donc elle a été reportée dans la description de la fiche conservée plutôt que perdue.

**Un effet de bord corrigé au passage.** La fusion du « panache des Lumières » gardait la page
d'accueil du château et jetait la page de l'exposition, parce que c'était la page d'accueil qui se
trouvait déjà vérifiée. `mergeInto()` adopte maintenant un chemin plus profond sur le **même
hôte** : même domaine, donc aucune décision de confiance nouvelle, et un chemin plus long est
strictement plus précis. Le lien repart en vérification au run suivant.

**Couverture, trouvée par un test.** Le test qui compare les communes publiées à celles du prompt
signalait La Rochette (12,6 km) et Saint-Fargeau-Ponthierry (18,4 km) : à l'intérieur du rayon,
remontées par les flux, mais jamais demandées au modèle. La couverture de ces deux communes
dépendait donc de la source qui trouvait l'événement. Elles sont ajoutées à `COMMUNES` (21 → 23).

### U. Four categories, one classifier (items 21 & 26b, September 23, 2026)

Item 21 asked two things: check that the three sources stay coherent, and decide whether
heritage visits deserve their own category.

**The coherence turned out to be a non-problem.** Scanning the 197 published events for titles
that clearly contradict their category found four borderline cases, all defensible: a night walk
in the forest filed under Nature rather than Sport, an exhibition about the forest filed under
Culture rather than Nature. Nothing to repair.

**The real defect was size.** "Culture & Ateliers" held 120 of 197 events — 61%. That is the
same failure the age filter had: an option that returns three events out of five is not a filter.
And inside it sat two things a visitor never chooses between — a concert or a play on one side,
an exhibition or a brocante on the other.

**A fourth category, not a rename.** `Scène & Spectacles` is added; the three existing values are
untouched. Renaming would have invalidated every stored record until the next scan re-reported
it. Result: 37% / 28% / 24% / 11% instead of 61% / 28% / 11%.

**One classifier, applied to every source.** `refineCategory()` runs over the whole merged set
after validation. Each source still proposes a category — DATAtourisme maps almost everything to
Culture because its ontology has no stage class, OpenAgenda guesses from keywords, Gemini is told
the enum — but one place decides. That is what "normaliser" means here: three mappers that each
guess independently will drift apart.

It only ever **promotes Culture to Scène**, never touches Sport or Nature: a source that says
"Sport" knows something a regular expression does not.

Two rules, both earned from the data:

- The vocabulary names a **performance**, not an atmosphere. "Soirée" is deliberately absent —
  "Soirée aux Chandelles" is a candlelit visit to Vaux-le-Vicomte, not a show.
- A title that **announces itself** as an exhibition, a visit or a workshop is never promoted,
  whatever its description mentions. Without that guard, "Exposition d'art contemporain Wawapod"
  moved to the stage category because its description named a festival.

The live `data.json` was migrated offline with the same function: 48 events reclassified, and a
test asserts the result is stable — a second pass moves nothing.

**Item 26b, in the same pass.** The view switcher was two plain buttons: a screen reader
announced "Carte & Liste, button" with no way to tell which view was showing, and the panels were
not tied to the buttons. It is now a proper `tablist` whose `aria-selected` follows the view —
the `.active` class only paints, it does not announce. The filter row is a named group, the
result list is an `aria-live="polite"` region so a change is spoken, and `:focus-visible` gives
every control a visible keyboard ring instead of only the two that had one.

### T. The sport gap: no missing feed, a drifted prompt (item 38, September 22, 2026)

Sport was 21 of 197 events (11%) against 120 for culture. The roadmap said to close it "through
the source registry, not by tuning the grounded prompt". Four sources were checked first, and
the note matters more than the conclusion — it is what stops the search being repeated:

| Candidate | Result |
|---|---|
| data.gouv.fr sport datasets | Nothing for Île-de-France or Seine-et-Marne |
| Grand Parquet (WordPress events API) | Works — 5 events, **all 5 already published** |
| Pays de Fontainebleau (same API) | Works — 16 events, all France Rénov advice sessions |
| ProTiming, athletics club sites | No feed, no API; Gemini already cites them |

So there is no feed to add. The gap is that **the prompt was asking for the wrong region**:

> `- Communes voisines (< 15 km) : Avon, Barbizon, Samois-sur-Seine, Thomery, Bois-le-Roi,
> Bourron-Marlotte, Moret-Loing-et-Orvanne, Nemours, Vaux-le-Vicomte, Blandy-les-Tours.`

The pipeline accepts 20 km and already publishes events in **eleven communes the prompt never
mentioned** — Melun, Larchant, Milly-la-Forêt, Maincy, Le Châtelet-en-Brie, Ury, Cesson… The
model was being told to search a smaller area than the one we keep, and paid scans were coming
back with less than they could. The scope is now built from `CONFIG.maxRadiusKm` and a `COMMUNES`
list, so it cannot drift from the radius again without a test failing.

The sport focus was also generic ("tournois et événements sportifs de clubs"). It now names the
disciplines this region actually produces — trails, cross, marche nordique, course d'orientation,
VTT, show jumping at the Grand Parquet, duathlon, Christmas races — and the local organisers.
The federation calendars (FFA 77, FFRandonnée, FFCT) joined the priority sources.

This is prompt work, which §9/38 warned against. The warning was about relying on prompt tuning
*instead of* adding sources; two sources have since been added (§3.I, §3.S). What is fixed here
is not a tuning preference but a factual error: the prompt described a perimeter the pipeline
stopped using.

### S. OpenAgenda, a third source (item 27, September 22, 2026)

The coverage gap the project lead identified is **local associations**: the manga festival at
Bois-le-Roi, the jazz nights at Lorrez-le-Bocage, the guided walk and drawing workshop at
Larchant. Gemini rarely surfaces them and DATAtourisme does not carry them — the associations
publish them on OpenAgenda, which Région Île-de-France republishes as open data.

**No key, no bulk download.** The portal exposes an Opendatasoft query API, so the bounding box
and the date window are applied server-side: one small request per run, against the 9 MB
DATAtourisme downloads every time.

**The filter that decides whether this source is usable at all.** The raw feed is 158 records in
this area and **111 of them are France Travail job-search workshops** — "Découvrez les métiers de
la logistique", "Capsule 15': faire matcher CV / offre". Public events, but not outings, and
shipping them would bury the actual content under employment services. They are excluded by
**origin agenda**, not by keyword: an agenda is a stable, declared publisher, where a title is
whatever someone typed that week.

**Measured 22 September: 158 raw → 47 kept → 51 records, and every one of them absent from
`data.json`.** They bring in eight communes the site had nothing from: Melun, Bois-le-Roi,
Nandy, Lieusaint, Sivry-Courtry, Le Châtelet-en-Brie, Villiers-en-Bière, Savigny-le-Temple.

**Occurrences.** `timings` lists every date, and the feed keeps historical ones — one record
carries dates from 2023 alongside this autumn's. Anything outside the window is dropped *before*
counting, so a dead series cannot be mistaken for a long run. A short series then becomes one
record per date (the §3.I rule); a long programme becomes a single span, because a card per day
for a two-month exhibition would bury everything else.

**Images.** 50 of the 51 records carry one, and the field is now kept in `data.json` through
`cleanUrl()` like any other third-party link. It is **not displayed yet**: 51 cards with a
picture among 220 without would look broken rather than richer. The field exists so the decision
can be made on real data instead of on a guess (item 67).

### R. The venue gazetteer and marker grouping (items 62 & 18, September 22, 2026)

Two problems that looked unrelated and were the same one: **the map was mostly fiction.**

**62 — why the positions were wrong.** The pipeline asks the BAN, which is an *address* base,
for "Théâtre municipal de Fontainebleau". That is a name, not an address, so nothing is found
and the record falls back to the commune centre or to whatever coordinates the model invented.
Measured: 136 of 171 events (80%) approximate.

But the same places come back scan after scan. **11 venues held 106 of the 171 events.**
`venues.json` resolves them once, by hand, and is consulted before the BAN. Matching is on
normalised words plus an exact city, which absorbs the spellings a model invents: "Théâtre
municipal de Fontainebleau", "Théâtre Municipal de Fontainebleau" and "Theatre municipal &
Ateliers" all land on one entry. Four entries currently match **70 events across 12 spellings**.

**Result: exact positions go from 20% to 60%.** Anything not already exact is re-resolved on
every run, so a venue added today fixes every stored event at that address tomorrow.

**Two venues are deliberately absent.** The forêt de Fontainebleau (17 events) is 25,000 ha —
any single point would be wrong, and publishing it as *verified* would be worse than admitting
it is approximate. The Espace Naturel Sensible du Carreau Franc (4 events) was found by neither
the BAN nor OpenStreetMap, and inventing a coordinate is not an option. A test asserts that
both still return no match, so nobody "helpfully" fills them in later.

**18 — and why fixing 62 alone would have made things worse.** Sharpening positions pushes more
events onto the *same* point. Measured before any change: 171 geolocated events sat on 71
distinct points, so **100 markers were hidden under another and 58% of events could not be
clicked at all.**

No clustering plugin was needed, because the problem is identical coordinates, not proximity.
Markers are grouped by coordinate (4 decimals, ~11 m); a point holding several events wears the
count, and its popup lists them, each row selecting its own card. A point of one category keeps
its colour, a mixed point goes neutral rather than picking a winner and misrepresenting the rest.

Selection became a *set*: one marker stands for up to 26 events, so clicking it highlights all
of them and brings the first into view. Popup rows are matched by one delegated listener on the
map container — popups are created and destroyed constantly, and rebinding on each render would
leak handlers.

### Q. Design tokens and the second theme pass (item 64, September 21, 2026)

The project lead pointed at fontyblog.fr, a neighbouring Fontainebleau site, and specifically at
its “Rejoignez la communauté sur Instagram” panel. Reading its stylesheet is more useful than
looking at it: the panel is not doing anything clever with colour, it is doing something ordinary
with a *system*.

Their tokens:

```
--fyblog-primary  #226D68   --fyblog-accent  #F9A826   --fyblog-ink   #1E1E1E
--fyblog-bg       #F5F7F6   --fyblog-line    #E5E9E7   --fyblog-r-lg  16px
```

What makes the panel read as modern: a **dark ground with white type**, **one vivid accent**
carrying the small uppercase kicker and the pill button, **pill radii** (`999px`), translucent
white surfaces (`rgb(255 255 255 / .08)`), and soft, layered shadows. None of that is expensive.

**Our system copies the shape, not the colours.** Being in the same family but duller was the
worst place to be, and the previous forest `#2d4a3e` was close enough to their teal to look like
a washed-out version of it:

```
--ink #16211c (near-black, forest cast)   --accent     #e2653c (terracotta, dark grounds only)
--brand #1f4d3d                           --accent-ink #b8451f (readable on paper, 5.37:1)
--bg  #faf7f2                             --line       #e6e2da
--r-sm/md/lg/pill, --shadow-sm/md/lg
```

The accent is deliberately split in two. `#e2653c` is 3.41:1 on white — below AA — so it exists
only for dark grounds, and `--accent-ink` is its readable twin. Two names make the rule impossible
to break by accident.

The old `--primary-color` / `--bg-color` names survive as aliases onto the new tokens, so the rest
of the stylesheet needed no rewrite and a third theme pass will be just as cheap. A test asserts
that no colour from an earlier pass is still hard-coded anywhere outside `:root` — which is how
the stale `theme-color` meta tag (still painting phone chrome in the previous green) was caught.

### O. English descriptions (item 52, September 21, 2026)

`scripts/translate.js` fills a `descriptionEn` field on every published event.

**Why the description and nothing else.** §3.L kept event data French so a visitor can match
what the site says against a poster or a ticket desk. That argument is about *identifiers* —
titles, venues, times, prices. It does not apply to the description, which nobody searches by
and which only answers "is this for me?" — a question that is useless in a language you cannot
read. So the description is translated and everything else stays put. The English footer says
exactly that.

**Cost control is the design.** The cache is keyed by a hash of the French text, like
`geocode-cache.json`. An unchanged description is never re-translated, so only genuinely new
events cost anything — a few dozen per scan against 198 in the catalogue. A description
corrected through `overrides.json` changes its hash and is re-translated automatically, so the
two can never drift apart. The cache is pruned to what is published, and **committed by the
workflow**: without that it would start empty on every CI run and re-translate everything.

**No grounding.** The call carries no `google_search` tool. It is cheaper, it makes structured
JSON output available (which collides with the search tool, §3.A — so no regex salvaging
here), and it puts this call outside the terms problem of §3.G entirely. It is the only Gemini
call in the project that is unambiguously fine.

**Never fatal.** A failed batch, a malformed answer, a missing key or `TRANSLATE=0` all leave
`descriptionEn` unset and the card falls back to French — what the site did before. It runs
last, on the set actually being published, so nothing is paid for on a record about to be
dropped as a duplicate, a dead link or a past event.

### P. Nested-title duplicates (item 51, September 21, 2026)

Three cards for one race, reported live: *"Course à pied La Thomeryonne"*, *"La Thomeryonne"*,
*"La Thomeryonne 2026"* — same day, same commune. Same story for the Trail du Mont Sarrazin
(*""*, *"(14e édition)"*, *"2026"*). The §3.J rule missed all of it, for two reasons:

1. It required **identical** word sets. `{thomeryonne}` and `{course, pied, thomeryonne}` are
   not identical, so nothing happened.
2. `2026` and `14e édition` counted as content words, so even the otherwise-identical titles
   fell into different buckets.

**Fix 1 — instance noise.** A year (`2026`), an ordinal (`1er`, `5e`, `14e`) and the word
`édition` name an *instance* of a recurring event, not the event. They are stripped like
connectors. That alone collapses the whole Sarrazin trio and two of the three Thomeryonne
cards, because their word sets then match exactly.

**Fix 2 — nesting.** A title whose words are a strict subset of another's, on the same date
**and in the same city**, is the same event named short and long. The danger is obvious and is
the one §3.J refused to go near: *"Meeting d'Automne TDA"* is also a subset of *"… Poneys"*
and *"… Équitation"*, which are two real, distinct competitions.

The discriminator is **how many** longer titles a short title sits inside, counting only the
minimal ones (a chain A ⊂ B ⊂ C is one nesting, not two):

| Supersets | Meaning | Action |
|---|---|---|
| exactly one | one event, named short and long | **merge** |
| two or more | an umbrella over distinct sub-events | **never merge**, report |

So *"La Thomeryonne"* (one superset) merges, and *"Meeting d'Automne TDA"* (four supersets)
does not — it is listed in the run report for a human, who can now hide the extras through
`overrides.json` (§3.K). The trap §3.J avoided by refusing to look at nesting at all is now
caught by structure instead.

**Which title survives.** The winning *record* is still chosen by the old tie-break (stored
over new, verified URL, legacy id) so the id — and therefore any override keyed to it —
survives. The *title* is judged separately: the one with more content words wins ("Course à
pied La Thomeryonne" over "La Thomeryonne", which matters most to a visitor reading the
English interface); between two titles saying the same thing, the shorter wins, which drops
the "(14e édition)" clutter. Rewriting titles means rewriting `eventKey()`, so the record map
is re-keyed at the end, exactly as in §3.K.

**Measured on the live data: 198 → 171 events, 27 merges.** Every merge was reviewed one by
one in simulation before the rule was written into the pipeline, and four umbrellas were
confirmed to survive. A second pass over the result removes nothing further (idempotent).

---

### AA. Partner offers — monetisation phase 1 (item 83, October 5, 2026)

**Why affiliation, and why not on the existing links.** Measured on the 362 live events: 18
links lead to a ticketing site (14 HelloAsso, 4 Mapado), and neither runs an affiliate
programme. Putting a tracking code on the organisers' links would earn nothing. The revenue
has to come from a **second** link, offered next to the organiser's link when a partner sells
the very ticket the event needs. Benchmark of 05/10 (programmes, rates, fit): France Billet /
Fnac Spectacles (Awin, **product feed**; publisher account `3117734` validated 07/10, programme accepted 12/10 at **0.30–0.50 € per ticket**), Ticketmaster France (announced on Awin; **not found in Awin France on 07/10**,
0.32 € per ticket), Tiqets and GetYourGuide (8 %, 30-day cookie), Booking.com (CJ, 4 %,
session only). Rejected: ticket resale aggregators (against the trust promise), HelloAsso and
Mapado (no programme). Priorities and the full sequence: §9, A2 (work order of 05/10).

**How it works.** `affiliates.json` (hand-edited, like `venues.json`) lists offers. An offer
applies when it is `active`, the town matches, every `match` word is in `locationName`,
**every `price` word is in `price`**, and the event is confirmed by a source we read
(`site`, `datatourisme`, `openagenda`). `scripts/affiliates.js` computes the `booking` field,
**derived in `serializeEvent()` like `pageUrl`**, never carried over: switching an offer off
removes it on the next write. The organiser's `url` is never touched.

- First offer: Tiqets « Château de Fontainebleau : billet coupe-file », **17 €, the official
  price** (checked 05/10). Price words `inclus` + `billet`: it reaches the 4 exhibitions and
  musical walks « inclus dans le billet d'entrée », **not** the concerts (27 €) or guided
  tours sold separately, and not the Gemini-only duplicate of the Marie-Antoinette exhibition.
- Shipped **inactive** (`"active": false`) until the affiliate link exists (step 0, section C). **Activated on 07/10** (83b).
- Display: home card (outlined button, `rel="sponsored"`, « Lien partenaire Tiqets, même
  prix » — the « même prix » only with `samePrice: true`), event page (button after the
  organiser's, one-line disclosure linking to `/nos-sources/#financement`), and a « Comment le
  site est financé » paragraph on `/nos-sources/` that exists only while an offer is live.
  Clicks counted as `booking-click` in GoatCounter.
- **Footer line, always shown (07/10)**: « Certains liens sont des liens partenaires : nous pouvons
  percevoir une commission, sans surcoût pour vous. » on the home page (`footerAffiliate`, FR/EN)
  and every generated page (`.aff-note`). Unlike the `/nos-sources/` paragraph it does not wait
  for a live offer: the wording (« pouvons ») stays true while every offer is inactive.

**Places to visit (item 83c, October 7).** The second kind of entry in `affiliates.json`:
`places`, a monument's entrance ticket, independent of any event — so the « never on a
Gemini-only event » rule has nothing to apply to, and the Vaux-le-Vicomte events (all three
Gemini-only on 07/10) could not have carried a button anyway. What must stay true instead is
the **season** (`from`/`to`) and the **closures** (`closed`, with `closedNote` shown when one
falls in the page's days), copied from the official site. `placesOpen()` (`affiliates.js`)
keeps a place open on at least one day of the page's period. The block « À visiter » is
written by `generate-pages.js` only (never in `data.json`) on: the commune page (next 30 days),
`/ce-week-end/` (the remaining days of the weekend) and each holiday page (its remaining days).
Price shown only with `samePrice`; one disclosure line under the block; `/nos-sources/` names
the monuments. One Tiqets campaign per place (`fontainebleaulive-visiter-…`), distinct from the
event offer's, so 83f reads them apart.
- 07/10: château de Fontainebleau (all year, closed Tuesdays — said in the blurb — and on
  25/12, 01/01, 01/05; 17 €, same price) and Vaux-le-Vicomte (regular season 14/03 → 01/11,
  closed Saturday 10/10; Tiqets price not yet compared, so no price shown). Le Grand Noël of
  Vaux has its own ticketing and is outside the offer. Blandy and Courances: not on Tiqets.

**The `officialHosts` exception (October 7, Vaux-le-Vicomte).** Decided by the project lead: the
château publishes its own agenda, so a Gemini record pointing at it is the venue's word, not a
guess. Per offer, `officialHosts` lets a Gemini-only event qualify when its link is an **event
page** (never the home page) on that host and `urlStatus` is `ok`. The home page is excluded on
purpose: such a fiche says « Dates à confirmer » (79b), and a « Réserver » button beside it
would contradict it. Offer `tiqets-vaux-le-vicomte`: price word `18` (the regular visit), so
**not** Le Grand Noël (22-24 €, official booking only, not on Tiqets: the regular ticket would
not get the visitor in). The Toussaint fiche (`EVT_8068526141`) had the home page as its link:
`overrides.json` points it at the event page, so the button appears at the next scan. Same day:
`ACT_020` « Vaux-le-Vicomte en Fête 2026 » hidden as a duplicate of the Grand Noël (`ACT_003`).
The Vaux place now shows « 18 €, même prix » (Tiqets price checked).
- Activation without a paid scan: `node scripts/affiliates.js` (preview) then `--write`
  (same `serializeEvent()`, `generatedAt` untouched), then `generate-pages.js`.

**Fnac Spectacles feed (item 83e, October 12).** The third kind of entry in `affiliates.json`:
`feeds`. `scripts/francebillet.js` downloads the Awin product feed (the national catalogue,
~111 000 products, 524 MB uncompressed: streamed to a temporary file, never held in memory),
keeps the dates inside the zone and the window, and hands them to the pipeline as a **fifth
source**, `source: "francebillet"`. Each record carries two links: `url`, the show's page on
fnacspectacles.com, plain — where the information comes from — and `ticketUrl`, the same page
through Awin. `validateEvent()` accepts a `ticketUrl` only from this source and only if it is an
Awin click link for our publisher id (`3117734`) and Fnac Spectacles (`m=12494`): nothing a
model writes can become a button. `bookingFor()` turns it into the « 🎟️ Billets » button while
the feed entry is `active`; switching it off removes every button on the next write.
- **Merge.** A Fnac date confirms a show we hold (`enrichFrom()`: the ticket link follows, a
  home-page link is replaced by the show's page, `source` becomes `francebillet`), or becomes a
  new record. A duplicate fold (`mergeInto()`) carries the ticket and its source to the winner.
  Titles lose the tour and the venue (« Mulan - Espace Nino Ferrer, Dammarie-lès-Lys » →
  « Mulan »): the bare title is what matches another source's record. The organiser comes from
  « Présenté par X (licence) » only when a licence closes it; the preamble is cut from the text.
- **No longer on sale.** When the feed loaded and a date is gone from it, its `ticketUrl` is
  dropped (the button goes); the event stays, pruned by date like any other. A failed download
  drops nothing.
- **One link, not two.** When the event's `url` is on `fnacspectacles.com` (the feed's `host`),
  `booking.samePage` hides the « organiser » link on the card and the page: both would open the
  same Fnac page, one of them unpaid. Where a real organiser page exists, both links stay.
- **Not promoted.** The Fnac pages refuse robots, so the links stay `unverified`, and « À ne
  pas manquer » (item 77) requires a verified link: Fnac records never reach the home picks.
  `/nos-sources/` says it: the Fnac is a partner **and** a source, published like the others.
- No « même prix »: nothing compares the Fnac price with the venue's box office.
- First run (simulation of 12/10, Gemini off): 21 dates in the window, **18 new records**, 3
  Gemini-only records confirmed (Coup de Bluff au Cabaret, Clément Blouin, Mulan, whose link was
  the home page of ville-melun.fr).
- Test without the key: `FRANCEBILLET_FILE=reports/francebillet-feed.csv.gz` reads the probe's
  snapshot. `FRANCEBILLET=0` disables the source; without the `AWIN_FEED_URL` secret it is skipped.

### AB. Revenue beyond affiliation — study (item 84, October 7, 2026)

A study, nothing built. Every figure below is an **order of magnitude from stated assumptions**,
to be replaced by measured numbers; none is a quote from a buyer.

**Starting point.** Search Console, late September: ~35 clicks/day, i.e. **~1 000–1 500
visits/month** with direct traffic, 87 % mobile. Data of 05/10: 362 events, **113 Gemini-only
(31 %)**, 249 from a source we read. Running costs: Gemini $2–5/month (§8) + the domain —
**~5–10 €/month to break even.** Measurement gap: GoatCounter ran on the home page only; the
fiches, `/ce-week-end/` and the commune pages — where the traffic lands — counted nothing.
**Closed the same day (84a):** every indexable generated page now counts its views, and the
organiser (`event-click`), partner (`booking-click`) and « À visiter » (`visit-click`, place id)
buttons count their clicks. The code is read from `ANALYTICS.code` in `index.html` (one switch);
noindex pages (redirects, `/publier/`) and the widget load nothing.

**Affiliation, for comparison (§3.AA).** A visitor must land where a button is (~5–10 % of
visits today: 4 fiches + the « À visiter » blocks), click (~5 %), buy (~5–10 %); 8 % of a
~35 € basket ≈ 2.8 €. At today's traffic: **0–5 €/month**; at 15 000 visits: 20–60 €.
Ticketmaster's 0.32 €/ticket would change nothing (and it is not on Awin France); nor would Fnac Spectacles, accepted on 12/10 at 0.30–0.50 € per ticket — its feed is worth more as a legitimate source (item 72) than as revenue.

**Option 1 — paid highlight for organisers.** One « À la une » slot on `/ce-week-end/` (the
most-viewed page) and the home page, labelled « Sponsorisé » (LCEN art. 20), never mixed into
the ranking of « À ne pas manquer ». Value = the audience it reaches: at 5 000 visits/month,
~500 views/week of the slot, 2–4 % clicks → 10–20 clicks/week, worth what a local Facebook ad
costs for the same clicks (CPC ~0.3–0.6 €, to be checked): **~10–20 € per week sold.**
Buyers: theatres, festivals (Briardises: 19 events, Django), restaurants, shops' union. Public
venues (théâtre municipal, châteaux) buy through their own procedures — slow, not the first
customers.

**Option 2 — premium widget (item 71).** The free widget (§3.Y) without the mention, in the
partner's colours, their own events first, a monthly count of clicks. The value does **not**
depend on our traffic but on the time the buyer saves keeping an agenda by hand: a commune or
the tourist office (~300–600 €/year), lodging, campsites (~10–15 €/month). Constraints:
communes pay on invoice via **Chorus Pro** (mandatory for public buyers), not by card — so a
Stripe link only for private buyers; and the premium is sold first to those already using
the free one (none confirmed yet; the Fontainebleau town hall was contacted on 29/09).

**The grounding question (§3.G, §8), made concrete.** Selling data that came from grounded
results is « syndicate, resell » in the plainest sense. Both options can avoid it:
- **Premium widget: legitimate sources only** — events with a source we read (69 % today, the
  share item 72 is raising). The free widget can keep everything.
- **Highlight: the organiser supplies the content** (text, date, link) — the paid slot itself
  contains no Gemini data. The pages around it still do: the same knowingly accepted risk as
  the affiliate buttons, no more.

**Estimate, per month** (assumption: 1 to 3 customers for options 1–2 within a season of
canvassing):

| Visits / month | ~1 500 (now) | ~5 000 | ~15 000 |
|---|---|---|---|
| Affiliation | 0–5 € | 5–20 € | 20–60 € |
| Highlight (1 slot, 30–50 % of weeks sold) | 0–25 € | 25–80 € | 80–250 € |
| Premium widget | 0–50 € | 25–100 € | 50–150 € |

**Recommendation.**
1. **Sell nothing yet.** At today's audience, a slot is worth a few euros a week and the
   canvassing time costs more. The figure that unlocks the rest is the audience.
2. **First prerequisite, small (XS) — done on 07/10: GoatCounter on the generated pages** (same code, same
   rule — nothing when `ANALYTICS.code` is empty; never in the widget). Without it there is
   nothing to show a buyer, and nothing to measure 80, 82 and 83f with.
3. **Premium widget first**, as soon as one site uses the free one: recurring, independent of
   traffic, already in line with the outreach (72c), and clean on grounding once filtered.
4. **Highlight from ~5 000 visits/month**, first slot offered free to one organiser to get a
   real click count, then priced from it.
5. **Decision for the project lead before any sale**: adopt the rule « nothing paid contains
   Gemini-only data » (premium widget filtered, organiser-supplied highlight).

### AC. Demand test for professionals, social carousels (items 114 & 115, November 20, 2026)

**Why.** 0 payment in 18 days of pay-what-you-want (fiches, carnet): visitors do not pay for
information. The study of 20/11 (§7) ranks what could sell without canvassing: software for
communes (« agenda autopilote »), a shop-window kit for shops, a stay guide for lodgings, and
location games (item 116). Before building any of them, measure who asks.

**`/professionnels/` (item 114).** Generated by `proPage()` in `generate-pages.js`, indexable,
in the sitemap and in every generated page's footer. Four sections (mairies, commerçants,
hébergeurs, organisateurs), each with « Gratuit, dès aujourd'hui » (links to what exists: widget,
commune pages and their calendar feed, `/ce-week-end/`, balades, the report form) and « En
préparation » (what is not built). « Rien de cela n'est encore vendu »: no price, no promise of
a date. The organisers' section says that being listed is free and will stay so (item 103).
- Contact: a `mailto:` link with a prefilled subject and three fields (structure, commune, need),
  not a form — no new third party, nothing stored by the site. `/mentions-legales/` has a
  « Contact des professionnels » paragraph.
- Measure (GoatCounter): `pro-contact/<mairie|commerce|hebergement|organisateur>` for the buttons,
  `pro-promo/<commune|evenement|week-end>` for the boxes that lead there, and the page's views.
- Entry points: a box under the widget box of every commune page, a box on `/ce-week-end/` (FR/EN
  by `data-en`), one line at the bottom of every event page (« Vous organisez cet événement ? »).

**Automatic posting (item 115 d, December 6, 2026; moved to Wednesday evening on December 10).**
Workflow `carousel.yml` (« Carrousel du week-end »). Wednesday 04:23 UTC, with a catch-up slot at
10:23 UTC that does nothing if a preview of that weekend already exists, open or closed (a veto
stays a veto): `carousel.js --publier` prints the slides as JPEG with Chrome on the runner (Chromium
writes a real JPEG when the file name ends in `.jpg`; the Instagram API refuses PNG) into
`carrousel/<saturday>/` with `post.json` (ids, alt texts, both captions), commits them (the site
serves them: Instagram fetches images by URL), and opens a preview issue labelled `carrousel`
that mentions the repository owner (images, captions, other confirmed outings with their ids).
File names carry a build stamp, so a rebuild with `pick` is never served from a cache; a new
preview for the same weekend closes the old one. Wednesday 17:41 UTC (18:41 in Paris in winter),
with catch-up slots at 19:41 UTC and Thursday 06:41 UTC (GitHub crons run late or not at all: on
December 10 the Thursday slot never ran; the first slot that finds the open preview posts and
closes it, the later ones find nothing). Cron minutes tell the jobs apart (23 = build, 41 = post):
`publish-social.js` posts
the open preview of a weekend not yet past — Instagram (one container per image, a CAROUSEL
container, wait for `FINISHED`, `media_publish`), then the Facebook page (unpublished photos,
then one `feed` post with `attached_media`) — comments the links and closes the issue.
**Veto: closing the issue before.** No open preview, nothing posted. One network failing does not
stop the other; labels `publie-instagram` / `publie-facebook` record what went out, so a rerun
(« publier ») sends only what failed. `essai` uploads without publishing (item containers expire
after 24 h, unpublished photos stay hidden). Alt texts are sent; if Meta refuses the field, the
image goes without it. Meta side: app « Fontainebleau Live Publication » (use cases « Manage
everything on your Page » and Instagram « API setup with Facebook login », marked legacy by Meta
but working; switch to « unified login » if Meta retires it), published (live); page token that
never expires (from a 60-day user token) in the `META_PAGE_TOKEN` secret; page and Instagram ids
in the workflow (not secret). Folders older than four weeks are pruned.

**Carousel engine (item 115).** `scripts/carousel.js`, local like `guides-pdf.js`: reads
`data.json`, writes the coming weekend's slides as HTML and prints them as PNG with headless Edge
(`--screenshot`), 1080×1350 (feed) or 1080×1920 (`--story`), into `reports/carrousel/<saturday>/`
(never committed), with `legende-facebook.txt` and `legende-instagram.txt`: the caption to paste
and one alt text per slide. Two captions since 20/11: Instagram never makes a caption link
clickable, so its caption says « lien en bio » (the bio link is `/ce-week-end/`); Facebook keeps
the link.
- Cover, up to 5 event slides, closing slide with the link to `/ce-week-end/`.
- Selection: events of the weekend **confirmed by a source we read** (never Gemini alone) with a
  verified link, or a Fnac date; at most 4 days long; **nearest first** (project lead, 20/11:
  rings of 3, 8 and 15 km around the town centre; `RAYON=km` drops the rest), ranked like « À ne
  pas manquer » (`picksOf`) inside a ring, then at most 2 per category, **up to 3 in Fontainebleau
  and 1 per other commune** (project lead, 20/11), sorted by day and time. **Standing offers are
  left out** (20/11, the petit train): a series (same title, same town) met on 4 weekends or more
  in the data, a title that says it recurs (« tous les… samedis », « chaque dimanche »), or
  `NOT_NEWS` (hand list) — they stay on `/ce-week-end/`, not in the post. `PICK=id,id` replaces the choice (the confirmed-source
  rule still applies). Fewer than 3: no carousel.
- **Preview before posting**: `apercu.html` in the output folder, opened at the end (`--no-open`
  to skip): the post on a phone frame (swipe, caption as Instagram shows it), every slide side by
  side, and the weekend's other confirmed outings with their id and distance, to build a `PICK`.
- The count announced is the weekend page's own (every source, up to 7 days), so the visitor
  who follows the link finds the same number.
- No event picture (item 67, rights); typography and the four category colours. No price when
  the field says nothing (« Inconnu », « Non communiqué »…).

**The same cards on the site (item 115 bis, November 21, 2026).** The project lead expected the
carousel on the site's lasting pages too. The selection rule moved into `generate-pages.js`
(`carouselPool`, `carouselPicks`, `carouselHtml`); `carousel.js` imports it, so the post and the
pages can never disagree. A strip of cards (plain links in an `<ol>`, swiped on a phone with CSS
scroll-snap, arrows only for a mouse and only when it overflows, `data-track="carousel"` with the
page as id) opens:
- `/ce-week-end/`: the post's picks for the weekend on show; it **replaces** the « À ne pas
  manquer » list (same anchor, same TOC link), inside the `wk-cur` block hidden on Monday;
- each holiday page (`/sorties/vacances-…/`): up to 6 picks within the holidays, same rules;
- each seasonal page (`/sorties/<theme>/`): up to 6 picks in the next 42 days, **every category and
  standing offers allowed** (every Christmas market is « Culture », and a market held each weekend
  is the point of the page).

Fewer than 3 cards: no strip, the page stays as it was. Cards in date order; dates short
(« 18–20 déc. ») because a card is narrow. Event texts stay in French (no `data-en` on events).
Fixed the same day: the standing-offer test read `/^d{4}-…/` (escapes lost), so no series was ever
found standing; the petit train was only kept out by `NOT_NEWS`.
- Posting stays by hand from the project lead's accounts (as `/publier/`, item 70): no API, no bot.

## 4. Data Schema (`data.json`, v2.1)

Since v2.1 the file is an object (v1/v2 wrote a bare array; both are read by the script and the frontend). Fields added in v2 are marked ★.

```json
{
  "schemaVersion": 2,
  "generatedAt": "2026-09-20T06:03:12.000Z",
  "windowEnd": "2026-12-20",
  "villagesScanAt": "2026-10-28",
  "events": [
    {
      "id": "EVT_3fa9c01b7e",
      "title": "String",
      "category": "Sport & Outdoor | Nature & Environnement | Culture & Ateliers",
      "ageMin": 0,
      "ageMax": 99,
      "city": "String",
      "locationName": "String",
      "lat": 48.4021,
      "lng": 2.7012,
      "geoSource": "ban | model | city | default",
      "geoApprox": false,
      "dateType": "event",
      "startDate": "YYYY-MM-DD",
      "endDate": "YYYY-MM-DD",
      "schedule": "Opening hours only, e.g. 10h–18h",
      "price": "String",
      "organizer": "String",
      "description": "String",
      "descriptionEn": "String ★ — machine translation of description; absent when translation failed or is off",
      "url": "String (http/https URL)",
      "urlStatus": "ok | unverified",
      "urlCheckedAt": "YYYY-MM-DD",
      "booking": "{ url, label, labelEn, provider, samePrice, offer } ★ — partner offer, derived from affiliates.json on every write (§3.AA); absent most of the time",
      "source": "datatourisme (absent for Gemini events)",
      "pageUrl": "/evenements/<slug>-<token>/ — derived from id + title on every write (§3.X)"
    }
  ]
}
```

★ `geoSource`, `geoApprox`, `urlStatus`, `urlCheckedAt`. ★★ `source` (v2.3, DATAtourisme events only).

**Rules**

- **Identity:** key = `normalise(title) | startDate | normalise(city)`; `id` = hash of the key. Existing IDs (e.g. `ACT_002`) are kept.
- **Geocoding order:** BAN venue match (score ≥ 0.6, inside bounding box) → model coordinates (inside bounding box) → BAN city centroid → Fontainebleau centre. Only `ban` is considered verified (`geoApprox: false`).
- **Bounding box:** lat 48.20–48.65, lng 2.45–3.00.
- **URLs:** 2xx/3xx → `ok`; 404/410/non-existent domain → event dropped; anything else (403, 429, 5xx, timeout) → `unverified`, kept. Google grounding redirect links are resolved to the real page or the event is dropped. Checks are repeated every 7 days.
- **Categories:** exactly three values; common variants (e.g. "Nature & Patrimoine") are mapped, anything else is rejected.
- **Re-sighting of a known event:** `endDate`, `schedule`, `price` are refreshed; text fields are kept (avoids daily LLM rewrites); a verified URL is kept stable.
- **Dates and hours:** `startDate`/`endDate` are the source of truth for display; `schedule` holds hours only. A schedule naming a weekday that contradicts the dates causes the record to be rejected (`weekday_mismatch`).
- **`windowEnd`:** last day of the collection window (today + `WINDOW_MONTHS`, Paris date). Events **starting after** it are kept in the file but **hidden by the frontend**, so nothing already discovered is lost when the window is reduced and events appear as the window slides forward.
- **`villagesScanAt`** (28/10, item 39): Paris date of the last villages scan that searched. The pipeline skips that scan until it is `VILLAGES_EVERY_DAYS` (5) old. Absent = run it. Read only by `fetch-events.js`.
- **`generatedAt`:** ISO timestamp (UTC) of the last run that changed the data, refreshed once per Paris day even when nothing changed. Result: at most one bot commit per day when the data is stable.
- **Output:** events sorted by `startDate`, then title; file rewritten only if content or the daily stamp changed.

---

## 5. Pipeline Behaviour & Safety Nets

| Situation | Behaviour |
|---|---|
| One scan fails (after 3 attempts) | Other scans continue; run succeeds; failure shown in the report. Events are pruned **only by date**, never by absence, so a partial failure deletes nothing |
| DATAtourisme unreachable or its schema changed | Gemini results are still published; the failure is shown in the report (`stats.dt.error`); `data.json` is not blocked on it |
| All scans fail, or no valid event returned | Run **fails** (exit 1); `data.json` untouched; GitHub notifies |
| Every source fails (all 4 Gemini scans **and** DATAtourisme) | Run **fails** (exit 1); `data.json` untouched |
| Two records share the same date and, once reworded, the same meaningful words | Merged automatically (§3.J); reported in the summary as `crossCityDeduped` |
| Two records share a date and are merely *similar* (not word-identical) | Left as two records; listed in the summary (`similarSameDay`) for manual review, never auto-merged |
| `data.json` corrupted / not an array | Run fails; file never overwritten |
| Output truncated at token limit | Complete objects are salvaged; flagged in the report |
| Record invalid (date, category, URL, location, weekday…) | Dropped, counted by reason (`invalid_start_date`, `invalid_url`, `dead_url`, `weekday_mismatch`, …) |
| Data updated less than `MIN_RUN_INTERVAL_HOURS` (60 h) ago | Run **skipped**: exit 0, no Gemini call, no cost, `data.json` untouched; the job summary says when the next scan is due. A manual dispatch (`FORCE_RUN=1`) and a local `DRY_RUN` always execute |
| Nothing changed | No write, no commit (except the once-a-day `generatedAt` refresh) |
| `main` moved during the run | `git pull --rebase` + up to 3 push attempts |

**Migration note (first v2 run):** stored events go through the same validation. Legacy events with an invalid category or URL, and past events, are removed (git history is the backup); legacy coordinates are re-geocoded once and then cached.

---

## 6. Operations Runbook

- **Secrets:** `GEMINI_API_KEY` (GitHub → Settings → Secrets and variables → Actions).
- **Manual run:** Actions → *Check Quotidien & Mise à jour Data Gemini* → *Run workflow*.
- **Run report:** open the run → *Summary* (scans, tokens, search queries, added/refreshed/pruned, dead URLs, geocoding sources, rejection reasons).
- **Local dry run** (writes nothing): `GEMINI_API_KEY=… DRY_RUN=1 node scripts/fetch-events.js`
- **Force a scan despite the cadence:** `GEMINI_API_KEY=… FORCE_RUN=1 node scripts/fetch-events.js` (a manual *Run workflow* does this automatically)
- **DATAtourisme coverage probe:** Actions → *Couverture DATAtourisme (observation)* → *Run workflow*, or locally `node scripts/datatourisme-coverage.js`. It downloads ~9 MB, writes only `reports/`, and never touches `data.json`. Use `DT_CSV_PATH=…` to run against a local copy.
- **Environment variables (pipeline):** `GEMINI_MODEL`, `GEMINI_MAX_OUTPUT_TOKENS` (16384), `MAX_EVENTS_PER_SCAN` (20), `WINDOW_MONTHS` (3), `MIN_RUN_INTERVAL_HOURS` (60), `FORCE_RUN`, `DATA_PATH`, `GEOCODE_CACHE_PATH`, `WEEKDAY_CHECK` (set `0` to disable), `DRY_RUN`, `DATATOURISME` (set `0` to collect from Gemini only), `DT_SHORT_EVENT_MAX_DAYS` (14), `DT_MAX_PERIODS` (12, caps dates per event), `DT_CSV_PATH` (local CSV, skips the download), `VILLAGES_EVERY_DAYS` (5; `0` = every scan), `GEMINI_EVERY_DAYS` (7: the Gemini scans run once a week, the other sources every run; `0` = every run), `GEMINI_FORCE` (`1` = run the Gemini scans now; workflow input « gemini »), `GEMINI_LITE_MODEL` (model of every call without search; per step `FORMAT_MODEL`, `SOURCES_MODEL`, `ENRICH_MODEL` — `gemini-3.1-flash-lite` in the workflow since 03/11 —, `DEDUPE_MODEL`, `TRANSLATE_MODEL`), `SOURCES_PAGE_CACHE_DAYS` (7: an unchanged organiser page is not sent to the model again within this delay), `GEMINI_THINKING_LEVEL` (`low` on every call without the search tool; `default` = the model's own level).
- **Environment variables (coverage probe):** `WINDOW_MONTHS` (3), `DT_SHORT_EVENT_MAX_DAYS` (14), `DT_MAX_EXAMPLES` (20), `DT_REPORT_DIR` (`reports`), `DT_CSV_PATH`, `DATA_PATH`.
- **Cadence:** the workflow triggers daily but the script only scans when `data.json` is older than `MIN_RUN_INTERVAL_HOURS`. A skipped day exits 0, calls nothing and writes nothing; the job summary says so. A failed or skipped day is retried the next morning rather than three days later.
- **Feedback links (frontend):** in `index.html`, fill the `FEEDBACK` block. `formUrl` = a pre-filled form link where `{id}`, `{title}`, `{url}` mark the values to inject (for Google Forms: *⋮ → Get pre-filled link*, type `{id}`, `{title}`, `{url}` in the three pre-filled fields, *Get link*, paste it as `formUrl`; Google writes the braces as `%7B…%7D` and both forms are handled). Suggested form fields: event ID, title and link (short-answer fields, pre-filled by the link), type of problem (date / place / price / dead link / cancelled / other), details, optional contact. `email` = simplest option, but the address is visible in the page source. Leave both empty to hide the links.
- **Rollback:** `git revert` the bot commit (every data change is a commit).
- **Pages:** assumed to deploy from the `main` branch ("Deploy from a branch" in Settings → Pages); after the first v2 run, confirm the site shows the new data.

---

## 7. Decisions Log

| Date | Decision | Rationale / trade-off |
|---|---|---|
| 2026-09-19 | **Pipeline stays fully automatic and publishes straight to `main`** (no manual review queue), including during the beta | Keeps the system autonomous and low-effort. Risk of publishing a wrong event is mitigated by validation, URL verification, geocoding checks and the "report an error" loop (planned) rather than by a human gate |
| 2026-09-19 | Several narrow scans instead of one large prompt | Better recall, smaller outputs, partial-failure tolerance |
| 2026-09-19 | Prune by date only, never by absence from scans | LLM recall varies day to day; absence does not mean cancellation |
| 2026-09-19 | Keep `data.json` as a bare array for now | Avoids breaking the frontend; `{generatedAt, events}` planned with the "last updated" feature |
| 2026-09-20 | `data.json` becomes `{ schemaVersion, generatedAt, events }`; both readers accept the old array | Needed for the "last updated" banner; backward compatible so deploy order does not matter |
| 2026-09-20 | `generatedAt` refreshed once per Paris day, not on every run | Honest freshness signal without a commit on each run |
| 2026-09-20 | Display dates from structured fields only; `schedule` = hours only | Free-text weekdays ("Sunday") were ambiguous and can contradict the real date |
| 2026-09-20 | Reject records whose schedule weekday contradicts the dates | Trust over recall: an inconsistent record is likely to have a wrong date |
| 2026-09-20 | Feedback channel configured in one `FEEDBACK` block, links hidden until set | No contact address hard-coded |
| 2026-09-20 | **Feedback channel = Google Form** | Structured reports collected in a sheet; no e-mail address exposed in the page |
| 2026-09-20 | Collection window reduced from 4 to 3 months; `windowEnd` added, events beyond it hidden not deleted | Avoids saturating map and list; keeps already-found events for when they enter the window |
| 2026-09-20 | Age shown as "Tout public" / "Dès X ans" / "Jusqu'à Y ans" / "X–Y ans"; `ageMax ≥ 90` = no upper limit | "0-99 ans" was noise |
| 2026-09-20 | Terms review: Google Search grounding does not fit a stored, published dataset (§3.G) → **plan to move to direct-source extraction**. Decision pending on the interim period | Compliance, cost and traceability |
| 2026-09-20 | **Governance: the grounding risk is accepted knowingly.** Google/Gemini stays the main collector; the full pivot to a source registry (item 37) is dropped | A local project with no revenue and no users is the bigger risk. The exposure is contractual (key or project suspension), not a lawsuit; `data.json` is versioned in git, so the site survives a cut-off. Conditions in §8 |
| 2026-09-20 | Dedicated Google Cloud project, billing account and API key — verified, no separate Google account created | Isolates a possible suspension from SpacePlan, Helioso and GardenBrawls without the cost of a second identity |
| 2026-09-20 | **Cadence: one real scan every ~3 days**, implemented as a 60 h guard inside the script rather than a `*/3` cron | A `*/3` cron is irregular at month boundaries and cannot catch up. The daily trigger + threshold retries a failed or skipped day the next morning. Cost divided by ~3 |
| 2026-09-20 | Stale-data warning moved from 3 to 5 days | Must leave room for one missed run at the new cadence |
| 2026-09-20 | **DATAtourisme added as a second source**, starting in observation mode | Measured: ~27 short events absent from `data.json`, including sports competitions. Sources are almost disjoint, so it complements rather than replaces (§3.H) |
| 2026-09-20 | The coverage probe uses the **regional** file `datatourisme-reg-idf.csv` (9 MB), not the national events file (64 MB) | Same local coverage, seven times lighter |
| 2026-09-20 | Weekly markets (`Market` / `SaleEvent`, or duration > 14 days) are classified apart | Imported as-is they would saturate the map and the list |
| 2026-09-20 | **DATAtourisme merged into the pipeline as a second source**, ahead of the "two or three weekly reports" gate | The project lead reviewed the measured coverage (§3.H) directly and judged it sufficient, rather than wait on repeated identical probe runs |
| 2026-09-20 | A multi-date DATAtourisme event becomes one `data.json` record per date, not one record spanning first-to-last | An exact date is the useful information; a span would misstate which days the event actually runs |
| 2026-09-20 | Fuzzy dedup against Gemini uses a stricter per-occurrence rule (`isSameOccurrence`) than the coverage report's per-event rule (`isSameEvent`) | The report's rule (same city OR overlapping dates) would treat two dates of the same play as duplicates of each other once each date is its own record, and silently delete one |
| 2026-09-20 | DATAtourisme events ship with `organizer` left empty | The CSV names the data publisher, not the real organizer; a wrong attribution is worse than none |
| 2026-09-20 | **Fuzzy same-day duplicates merged automatically on every run** (§3.J), scoped to word-set-identical titles only | Live duplicates spotted by the project lead; the exact-word-set rule is safe enough to automate, a looser fuzzy match is not (risk of hiding a real event) |
| 2026-09-20 | The live `data.json` was cleaned once by hand, offline, with the same function the pipeline now runs automatically | 161 → 152 events; no reason to wait for the next scheduled (paid) scan to fix duplicates already known |
| 2026-09-21 | **`overrides.json`, keyed by event id, is the only hand-edited data file** and is re-applied on every run (§3.K) | The "report an error" link had no output: `data.json` is regenerated each scan, so any correction made there was erased. Keying by id makes the fix survive a re-scan with no flag to maintain |
| 2026-09-21 | `applyOverrides()` re-keys the record map and merges collisions | `title`/`startDate`/`city` are `eventKey()`; correcting one of them would otherwise publish both the corrected record and the next scan's uncorrected sighting |
| 2026-09-21 | An override with an invalid value is **skipped and reported**, never written; `title` and `city` cannot be blanked | `cleanUrl()`/`normalizeCategory()` return `null` on refusal, which would have wiped the field; an empty title produces a garbage key |
| 2026-09-21 | **Form responses are ingested automatically, but only "hide" is auto-applied** (§3.N) | Hiding is reversible and idempotent, and §5 says a missing event costs less than a wrong one. Writing a visitor-supplied date or title into `data.json` is the opposite of that rule |
| 2026-09-21 | A reported dead link clears the URL verification stamp instead of hiding the event | Lets the pipeline decide on its own evidence; a visitor mistaking a slow site for a dead one cannot delete an event |
| 2026-09-21 | A burst above 5 hide requests in one run applies **nothing** | Mass-hiding is the attack; applying the first five would still empty the site one run at a time |
| 2026-09-21 | No cursor file: the whole sheet is re-read every run | Hiding is idempotent. The review queue self-clears via `overrides.json` instead of needing state |
| 2026-09-21 | The sheet URL lives in a GitHub secret, not in the repository | Responses can carry the optional contact field and the repo is public |
| 2026-09-21 | Period filter defaults to **"dans les 2 semaines"**, not 3 months | 194 → 53 events on the live data: the default should answer "what is on soon", not dump the whole window |
| 2026-09-21 | Language switch uses inline SVG flags, not flag emoji | Windows has no flag glyphs: `🇫🇷 FR` renders as "FR FR" there, which is what made the first version look cluttered |
| 2026-09-21 | **Nested titles merge when a short title sits inside exactly ONE longer one** (§3.P) | Three cards for one race, reported live. Counting supersets is what separates "same event, named short and long" from an umbrella over real sub-events — the trap §3.J avoided by not looking at nesting at all |
| 2026-09-21 | Years and edition numbers are stripped as *instance noise*, like connectors | "Trail du Mont Sarrazin", "… 2026" and "… (14e édition)" are one race; treating those as content words is what split them |
| 2026-09-21 | Nested merges require the same city; identical word sets do not | Nesting is the looser rule, so it gets the stricter guard. Identical sets must keep crossing communes (Vaux-le-Vicomte / Maincy). *Revised 05/10: only from 3 significant words up — see §7, 05/10* |
| 2026-09-21 | A merge keeps the winner's **id** but may adopt the loser's **title** | The id anchors `overrides.json`; the title should be the most informative one, which matters most to a visitor reading the English interface |
| 2026-09-21 | **The description is translated into English; nothing else is** (§3.O) | §3.L's argument is about identifiers a visitor must match against the real world. A description is not an identifier — it only answers "is this for me?" |
| 2026-09-21 | Translation cache keyed by a hash of the French text, and committed by the workflow | Only new events cost tokens; a corrected description re-translates itself; an uncommitted cache would re-translate everything on every CI run |
| 2026-09-21 | The translation call is **not grounded** | Cheaper, gives structured JSON output, and sits outside the §3.G terms problem — the only Gemini call in the project that clearly does |
| 2026-09-21 | A rule change is applied to the live `data.json` **offline**, not by forcing a paid scan | `data.json` is generated: shipping the code changes nothing until a scan runs, and the cadence guard can hold that back for days. The offline pass runs the very same function, free |
| 2026-09-21 | An offline cleanup leaves `generatedAt` alone | No new data was collected, so the freshness banner must not claim otherwise — and bumping it would push the next scheduled scan 60 h further out |
| 2026-09-21 | **Analytics = GoatCounter, not Google Analytics** (item 17) | GA4 needs a consent banner in France, which suppresses much of the measurement it exists to collect, for ~50 kB of third-party JS. Cookieless, ~3 kB, no banner |
| 2026-09-21 | What is measured: outbound click per event, FR/EN, filters, map vs calendar — not page views | Page views answer nothing here. “Does the site actually send anyone anywhere” is the product question |
| 2026-09-21 | The chosen date is never sent, only whether a date filter was used | A date is the one filter value that could narrow down an individual |
| 2026-09-21 | **Palette « Forêt & Grès »** replaces the framework default; the old values are kept in a comment | The subject is the forest and the sandstone, not a generic dashboard. Every pair was checked against WCAG AA before shipping (the first ochre failed at 3.57:1 and was replaced) |
| 2026-09-21 | Categories are colour-coded on the card border, the badge **and the map marker** | Colour carries the category without a word being read; the marker becomes a `divIcon`, which also removes Leaflet’s pin image download |
| 2026-09-21 | **No third-party tile provider and no font CDN** (58c, 58d declined) | Keeps the CDN surface at what `CLAUDE.md` already allows |
| 2026-09-21 | **PWA, never a native app** (items 59, 60) | Installable, offline, no store, no yearly fee — and the prerequisite for iOS web push, the only thing native would do better |
| 2026-09-21 | The service worker is **network-first**, not cache-first | A cache-first shell would pin an old `index.html` or `data.json` on a visitor’s phone. This project already lost a session to exactly that class of confusion |
| 2026-09-21 | **Name and domain: Fontainebleau Live** (`fontainebleaulive.fr`) | Reads the same in French and English, says what it is, and claims no official status |
| 2026-09-21 | **Approximate positions are no longer marked on the map** | Measured: 136 of 171 events (80%) only have a city-centre or model coordinate. Fading four markers in five did not inform anyone, it washed the map out. The caveat stays on the card and in the popup, where there is room to explain it |
| 2026-09-21 | Category colours redone brighter, hues ~100° apart (186° / 90° / 291°) | The first triad was muted and two of its tones sat close together; separation matters most at 18 px on a map, and for colour blindness |
| 2026-09-21 | A selection can be cleared three ways: a **button on the map**, Escape, or clicking the map | Selecting an event left the map zoomed with no visible exit — the project lead resorted to resetting a filter, which is not what a filter is for. A shortcut alone is not an affordance |
| 2026-09-21 | Header rebuilt: gradient, left-aligned two-tone wordmark, treeline edge; the old one kept in a comment | The solid centred block was the “too classic” one. Every colour still comes from `:root`, so the theme remains revertible in one paste |
| 2026-09-21 | `og-image.png` is generated by a hand-written PNG encoder (Node’s `zlib`, no dependency) | A placeholder had to exist for link previews to work at all; drawing type without a font library would have looked worse than no type, and the preview card supplies the title as real text anyway |
| 2026-09-21 | **A token system replaces ad-hoc colours**: ink scale, brand family, one accent, line, radii, shadows | Read off the nearby fontyblog.fr, whose panels the project lead pointed at. What makes those look modern is the *system* — named tokens, pill shapes, soft shadows, one vivid accent on a dark ground — more than the hues themselves |
| 2026-09-21 | **Deliberately not fontyblog's colours.** They are mid-teal `#226D68` + saffron `#F9A826`; we are near-black forest ink `#16211c` + terracotta `#e2653c` | Sitting in the same family but duller was the worst available position. The old forest green `#2d4a3e` was close enough to theirs to read as a washed-out copy |
| 2026-09-21 | The vivid accent is for dark grounds only; `--accent-ink` is its readable twin on paper | `#e2653c` is 3.41:1 on white, below AA. Splitting the token makes the rule impossible to break by accident |
| 2026-09-21 | The treeline silhouette is replaced by a single shallow curve | It read as spikes, not as a forest. A plain shape cannot fail to look like the thing it is not trying to be |
| 2026-09-21 | `15 km` dropped from the tagline | Vaux-le-Vicomte is further out, so the figure was simply wrong |
| 2026-09-21 | A failed `data.json` load shows a message and a retry, and the coverage figure goes **blank** rather than reading zero | A blank page is the worst failure because nobody can tell it happened; "0 événements répertoriés" would read as a claim about the region rather than about the network |
| 2026-09-21 | SRI digests are verified by re-downloading each file in a test | A wrong digest does not degrade the page, it blocks the asset entirely — the map or the calendar simply disappears |
| 2026-09-23 | **The response sheet keeps its contact column** (item 48c closed) | Project lead's call, risk accepted knowingly: the URL lives in a GitHub secret, is not in the public repo and is not guessable, the column was verified empty, and an e-mail address alone is not much of an exposure today. Reopen if the form starts collecting more than an e-mail, or if the URL circulates |
| 2026-09-23 | **The brand palette replaces the invented one** (§3.V) | The terracotta was picked when no brand existed. The logo carries its own warm colour — the château sandstone — and two accents would have argued with each other. Values measured from the PNG files, not eyeballed |
| 2026-09-23 | Lime stays `--accent` (dark grounds), sandstone becomes `--accent-ink` (paper) | Lime is 1.53:1 on white: it can never carry text there. The token split makes the rule impossible to break by accident |
| 2026-09-23 | The banner uses the **app icon**, the footer the **lockup with type** | The lockup is transparent with dark lettering — right on the cream footer, invisible on the dark banner |
| 2026-09-23 | The link preview is **flattened onto cream**, never left transparent | Each platform composites a transparent PNG on a background of its choosing; dark artwork disappears on a dark card |
| 2026-09-23 | **A fourth category, `Scène & Spectacles`** (§3.U) | "Culture & Ateliers" held 61% of events — the same failure the age filter had. Splitting brings the biggest block to 37%, and a concert and an exhibition are not things a visitor chooses between |
| 2026-09-23 | Added, **not renamed** | Renaming a value would have invalidated every stored record until a source re-reported it |
| 2026-09-23 | **One classifier decides for all three sources** | DATAtourisme has no stage class in its ontology, OpenAgenda guesses from keywords, Gemini is told the enum. Three mappers guessing independently drift apart; `refineCategory()` runs last over the whole set |
| 2026-09-23 | It only promotes Culture → Scène, never touches Sport or Nature | A source that says "Sport" knows something a regular expression does not. The audit found only four borderline cases in 197, all defensible |
| 2026-09-23 | A title that announces itself as an exhibition or a visit is never promoted | Without the guard, "Exposition d'art contemporain Wawapod" moved to the stage category because its description named a festival |
| 2026-09-23 | **`aria-selected` drives the tab state, not the CSS class** (item 26b) | `.active` paints; it says nothing to a screen reader. The result list also became an `aria-live` region, so a filter change is spoken |
| 2026-09-23 | **The « Public cible » filter is removed** | Measured on the published data: « Ados » kept 89% of events, « Adultes » 90%, « Enfants » 73%, and 147 of 197 records are 0–99. A control that returns almost everything whatever you pick is not a filter. The age label stays on the card, where it is information rather than a promise |
| 2026-09-23 | An age the feed does not give falls back to the default, not to zero | `Number(null)` is 0 and passes `isFinite`, so the guard in `openagenda.js` never fired: 18 published cards read « Jusqu’à 0 ans ». Fixed in the mapper and repaired offline in `data.json` |
| 2026-09-23 | **`lastSeen` reports, never deletes** (item 28) | The rule of 19 September stands: prune by date only, never by absence. What is new is that the report separates two cases — a deterministic feed that loaded fine and dropped an event is a real signal; the model not mentioning something is not |
| 2026-09-23 | Records stored before `lastSeen` existed are dated on first sight | Otherwise all 197 would be flagged stale on the first run after deployment |
| 2026-09-23 | **No usable sport-event source exists for this area** (item 38b, closed) | Five candidates checked and written down: the RNA and the Recherche d'entreprises API are directories of *associations*, with no event dates (verified by query); HelloAsso's API needs an account; its public pages and the federation calendars would need scraping, which the project lead excluded |
| 2026-09-23 | Naming real local clubs in the prompt was **also rejected** | The directory returns 336 active sports structures in the 21 communes, mostly school associations that organise nothing public. Quoting an arbitrary handful would bias the search more than help it |
| 2026-09-23 | **The DATAtourisme coverage probe is deleted** | It was the observation-mode probe from before the source joined the pipeline (§3.I). Verified in production since 21 September; it was downloading 9 MB a week for a report nobody reads. The shared library stays — `feedback.js` reuses its CSV parser |
| 2026-09-22 | **The sport gap is a prompt defect, not a missing source** (§3.T) | Four candidate feeds were checked; the two that work return only events already published, or administrative sessions. Meanwhile the prompt asked for "< 15 km" and ten communes while the pipeline kept 20 km and twenty-one |
| 2026-09-22 | The prompt's geographic scope is now **built from `CONFIG.maxRadiusKm`** | It had silently drifted from the acceptance rule. A test fails if the two disagree again |
| 2026-09-22 | **A 20 km radius replaces the bounding box as the acceptance rule** | The box is a rectangle: it reached 30 km into Sénart and Corbeil to the north-west while cutting closer elsewhere. 20 km keeps Blandy-les-Tours (19.3 km) and Vaux-le-Vicomte (18.4 km), and drops the 25 events the project lead flagged as too far. `MAX_RADIUS_KM` makes it one value to change |
| 2026-09-22 | The radius is applied **after** geocoding | An event is judged on where it turns out to be, not on the coordinates a source claimed before we resolved them |
| 2026-09-22 | Coordinates declared by a structured feed get their own `geoSource: "feed"` and count as exact | 45 DATAtourisme and OpenAgenda events were filed as `model` — the label for a coordinate the LLM invented. A declared place record is not a guess |
| 2026-09-22 | **Recurring events: dropped, not implemented** | The frontend carried a `dateType: 'recurring'` branch since v1 and nothing ever produced it (197 records, 197 `event`). Dead code removed rather than a feature built for it |
| 2026-09-22 | **Event images: not displayed** | Only 21 of 197 records carry one (11%), all from OpenAgenda. A picture on one card in nine reads as broken. The field stays stored so the question can be re-decided on real data |
| 2026-09-22 | An override that matches nothing is no longer reported as « à supprimer » | Once a `hidden` override has taken effect the event is gone from the published set, so it matches nothing — and deleting the entry would let the event return on the next scan. The report was advising the exact move that undoes the fix |
| 2026-09-22 | §9 rewritten to list **only what is open** | It had reached 86 entries, 66 ticked, each with its own history. The history belongs in §7 and §3; a roadmap that has to be searched is not a roadmap |
| 2026-09-22 | **OpenAgenda added as a third source**, via the Île-de-France open data portal (§3.S) | The missing events are local associations, which publish there. No API key, server-side filtering, 51 records all absent from `data.json`, eight new communes |
| 2026-09-22 | Employment agendas are excluded **by publisher, not by keyword** | 111 of the 158 records in this area are France Travail workshops. An agenda is declared and stable; a title is free text that changes weekly |
| 2026-09-22 | OpenAgenda records are merged **last**, with the fuzzy guard | An event already reported by Gemini or DATAtourisme keeps its verified URL; only the newcomer pays the comparison |
| 2026-09-22 | An `image` field is now stored but **not displayed** | 51 cards with a picture among 220 without would read as broken. Storing it costs nothing and lets the display decision be made on real data (item 67) |
| 2026-09-22 | **`venues.json`, a hand-written gazetteer consulted before the BAN** (§3.R) | The BAN is an address base; the pipeline was feeding it venue *names*. 11 venues held 106 of 171 events, so resolving them once fixes the map for good. Exact positions: 20% → 60% |
| 2026-09-22 | The forêt de Fontainebleau and the Carreau Franc are **deliberately left out** of the gazetteer | A single point for a 25,000 ha massif would be wrong, and publishing it as verified is worse than approximate. The Carreau Franc was in neither source, and inventing a coordinate is out of the question. A test keeps both absent |
| 2026-09-22 | A gazetteer entry outside the project bounding box is **dropped at load** | A typo here would be published as an exact position — the one thing this file must never do |
| 2026-09-22 | **Markers grouped by identical coordinate, with the count on the dot** (§3.R) | 100 of 171 markers were hidden under another: 58% of events were unreachable. Sharpening the positions (item 62) would have made that worse. Grouping by coordinate solves all of it — no clustering plugin, no new CDN |
| 2026-09-22 | A mixed-category stack is drawn neutral | Picking the dominant category would state something false about the rest |
| 2026-09-22 | **A one-click “Traduire les descriptions” workflow** | Translating needs a real Gemini call, so shipping code changes nothing. Three sessions were lost to that confusion. A button in the Actions tab removes the need for a terminal and an API key on the desk |
| 2026-09-22 | The freshness banner shows the **date only**, no time | The collection runs every ~3 days: the hour carried no information a visitor could use |
| 2026-09-22 | `robots.txt`, `sitemap.xml` and `hreflang` added | Nothing appears in Google because the domain is a day old and was never submitted, not because of the page. These are the three files a crawler looks for |
| 2026-09-22 | Item 53 settled by hand: 11 cards hidden across 4 umbrella groups | Each group verified individually (same date, same venue, same site). The two TDA sub-events are marked "à vérifier" in the file: they may be real divisions, but a visitor at the Grand Parquet that weekend finds both from one card |
| 2026-09-21 | A failed run opens **one** GitHub issue and comments on it thereafter | The pipeline is unattended; a default e-mail is easy to miss and impossible to track. Ten identical issues would be as useless as none |
| 2026-09-21 | **The footer states how many events are listed for the next three months** | Taken from fontyblog, which shows its own total — and that is exactly how the project lead spotted what was missing from it. The number is a coverage claim, so it deliberately ignores the active filters: a result count would say nothing about coverage |
| 2026-09-21 | **English version = interface only. Event data stays French** (§3.L) | A translated title cannot be matched back to the real event on a poster, a ticket desk or the organiser's own site. Also keeps the recurring translation cost at zero |
| 2026-09-21 | Category **values** stay French; only the displayed label is translated | The values are the data enum and the `<option value>` the filter matches on — translating them breaks every filter silently |
| 2026-09-21 | Language resolution: `?lang=` → stored choice → browser language → French | Makes a link shareable in a chosen language, and an INSEAD visitor lands in English without hunting for a switch |
| 2026-09-21 | Period filter defaults to "3 mois", and a specific date overrides it instead of intersecting | The default reproduces the previous behaviour exactly; intersecting would let an empty result look like a bug |
| 2026-09-21 | Helioso logo + link in the footer, AVIF with a PNG fallback | The PNG is 483 KB and is only fetched by a browser without AVIF support |
| 2026-09-23 | Le pluriel est neutralisé au-delà de cinq lettres ; en deçà, jamais | « Soirées » = « Soirée », mais « bus » ne doit pas devenir « bu » |
| 2026-09-23 | Deux périodes qui se chevauchent fusionnent ; deux jours isolés, jamais | Une exposition redécrite à un jour près est la même ; un concert le 14 et le 15 sont deux concerts, et fusionner en supprimerait un |
| 2026-09-23 | **La fusion automatique s'arrête aux titres « frères »** (chacun un mot propre) : ils sont signalés avec leur identifiant, pas fusionnés | « Clôture de saison » / « Clôture festive » et « TDA Poneys » / « TDA Équitation » ont la même forme et des sens opposés. Aucun seuil de similarité ne les sépare ; trancher à la main via `overrides.json` coûte moins cher qu'un événement supprimé à tort (§3.W) |
| 2026-09-23 | Une fusion adopte un chemin plus profond sur le même hôte, même si l'URL en place est déjà vérifiée | Le lien vers la page de l'exposition vaut mieux que le lien vers l'accueil du château ; même domaine = aucune décision de confiance nouvelle |
| 2026-09-23 | `COMMUNES` passe de 21 à 23 (La Rochette, Saint-Fargeau-Ponthierry) | Dans le rayon et déjà publiées par les flux, mais jamais demandées au modèle : leur couverture dépendait de la source |
| 2026-09-24 | **`/favicon.ico` (16/32/48) à la racine + icône 192 déclarée**, le service worker ne précharge plus `fav.png` (Helioso) | Google affichait encore le soleil Helioso dans ses résultats : il avait indexé l'ancien `fav.png`, et le nouveau favicon 32×32 n'est pas un multiple de 48 px comme il le demande. Le `.ico` est aussi ce que les robots demandent sans lire la page. Remplacement côté Google : au prochain passage du robot, accéléré par « Demander une indexation » dans la Search Console |
| 2026-09-24 | **Pages statiques indexables par événement et par commune** (item 68, §3.X) | Le site n'est qu'une page qui charge ses données en JavaScript : aucun événement n'est visible pour un moteur de recherche. Le trafic de recherche est le préalable à toute monétisation |
| 2026-09-24 | **Le risque grounding est élargi, en connaissance de cause** : les fiches sont publiées pour toutes les sources, Gemini compris (78 % des événements) | Décision du chef de projet (option 2 sur 3). La décision du 20/09 acceptait le risque pour un projet **sans revenu** et demandait de le réévaluer avant toute hausse de visibilité : les deux conditions changent ici. Écartées : fiches limitées à DATAtourisme/OpenAgenda (47 événements), ou attendre de réduire la dépendance à Gemini |
| 2026-09-24 | Le script de pages **n'écrit jamais `data.json`** ; `pageUrl` est calculé par le pipeline avec la même fonction | Le premier jet réécrivait `data.json` en tableau v1 (perte de `schemaVersion`, `windowEnd`) — et plantait avant, sur l'objet v2. Un seul écrivain |
| 2026-09-24 | Adresse = texte lisible + **jeton de l'id** ; ancien dossier → redirection `noindex` | Un slug titre-date change à chaque correction de titre et casse une URL déjà indexée. L'id, lui, est conservé toute la vie de la fiche |
| 2026-09-24 | Balisage schema.org `Event` seulement si le lien est vérifié ; `Offer` seulement pour un prix non ambigu | Un encart Google avec une date ou un prix faux coûte plus cher que pas d'encart (§5) |
| 2026-09-24 | Fiches d'événements passés **supprimées**, `404.html` écrit à la main | Aucun état à tenir ; le visiteur qui arrive d'un vieux résultat trouve un chemin vers ce qui est à venir |
| 2026-09-24 | **Filtre « Ville »** à côté de la période, options tirées des données | Contrairement au filtre d'âge retiré le 23/09, il discrimine vraiment : Fontainebleau 142 événements sur 214, chaque autre ville 1 à 11. Seules les villes ayant un événement à venir sont proposées |
| 2026-09-24 | **Abonnement agenda (`.ics`)** : un flux général, un par catégorie, un par commune (§3.Y) | Le programme va dans le téléphone sans compte, sans envoi, sans serveur |
| 2026-09-24 | Événements de plus de 7 jours **exclus des flux** | Une exposition de quatre mois en « journée entière » occuperait le haut de l'agenda chaque jour jusqu'en janvier. Ils restent sur le site |
| 2026-09-24 | Entrées « journée entière » uniquement | `schedule` est du texte libre : une heure devinée serait une heure fausse dans le téléphone de quelqu'un |
| 2026-09-24 | Bouton « Ajouter à mon agenda » **sous** la carte et la liste, icône dessinée aux couleurs de la marque | Le visiteur regarde, choisit, puis s'abonne : l'action vient après le contenu, et le haut de page reste dégagé. La liste défile dans son propre cadre, donc « dessous » reste à portée. Un emoji prend la palette du système, pas celle de la marque |
| 2026-09-24 | Un flux publié n'est jamais supprimé (calendrier vide à la place) | Un abonnement qui répond 404 provoque une erreur ou une désinscription selon l'application |
| 2026-09-24 | **Widget partenaire gratuit** : `<iframe>` + lien en clair dans le code fourni, page `noindex`, aucune mesure d'audience | Le lien dans l'iframe ne compte pas pour Google, celui de la page du partenaire oui. On ne mesure pas les visiteurs d'un site tiers qui n'ont rien accepté |
| 2026-09-24 | **Réduire la dépendance au grounding par des sources légitimes, jamais en masquant l'origine** (item 72) | Proposé puis écarté : diluer la provenance ou faire transiter les données par un site « perso » non monétisé. Un site non monétisé n'est pas conforme pour autant (les conditions interdisent le stockage et la republication, revenu ou pas), et masquer l'origine transformerait un risque accepté en tromperie délibérée — indéfendable devant Google comme devant une mairie cliente |
| 2026-09-24 | **Critère de bascule : ≥ 90 % des événements publiés retrouvés par des sources légitimes**, mesuré en parallèle sans rien changer en production | La valeur du site est l'exhaustivité sur les événements clés : aucune bascule qui en perde. Le résidu (≤ 10 %) reste issu de Gemini, risque accepté et connu ; si la clé est coupée, il est perdu et recherché à la main ou par partenariat |
| 2026-09-24 | Mesuré : **7 sites d'organisateurs portent 110 des 167 événements Gemini (66 %), 15 en portent 139 (83 %)** | Gemini relit surtout une quinzaine de sites connus. La piste « lecture directe » (ancien item 37, écarté le 20/09 pour son coût) devient rentable. Sondés : tous ont une page agenda trouvable ; le Grand Parquet publie un `.ics` ; david-nature.com interdit les robots (`Disallow: /`) et sera respecté |
| 2026-09-24 | **Lecture directe : un lecteur par site, déterministe dès que le site le permet** (§3.Z) | Les sites clés n'ont pas tous le même format : `.ics` (Grand Parquet), liste Apidae (office de tourisme), HTML simple. Une date lue par une expression régulière testée est plus sûre qu'une date lue par un modèle. Gemini sans grounding seulement pour les pages sans structure |
| 2026-09-24 | `robots.txt` respecté, sites JavaScript laissés de côté | david-nature.com interdit les robots : jamais lu. Aucun contournement d'un site qui se protège ; les sites purement JavaScript attendent un meilleur moyen |
| 2026-09-24 | **Doublons « frères » : jugés par Gemini sans grounding, verdicts mémorisés** (§3.W2) — la règle de §3.W « jamais fusionner des frères » est levée pour les paires qu'un juge dit identiques | Aucune règle sur les mots ne sépare « TDA Poneys / TDA Équitation » de « TDA CREIF / TDA Tournée des As » : c'est une question de sens. ~15 vrais doublons en ligne et le chef de projet ne veut pas trier à la main. Garde-fous : dans le doute « non », masqués jamais fusionnés, `keepSeparate` pour défaire |
| 2026-09-24 | Une fusion garde la fiche déjà publiée et vérifiée, et lui ajoute la page plus précise et la position exacte de l'autre | L'id stable garde `overrides.json` attaché ; l'information la plus précise ne doit pas être perdue avec le doublon |
| 2026-09-24 | **Les sites des organisateurs deviennent une source publiée** (§3.Z2), le grounding reste en place | Demande du chef de projet : publier les nouveaux événements, prendre les infos plus précises, sans relecture manuelle. Ce sont des sources légitimes : aucune raison d'attendre le seuil de 90 %, qui ne concerne que l'arrêt du grounding |
| 2026-09-24 | Une confirmation par un site ne change **jamais les dates** (`enrichFrom()`) | Une séance datée lue sur le site ne doit pas raccourcir une fiche de plusieurs jours. Seuls le lien, l'adresse et les champs vides sont pris |
| 2026-09-24 | Une offre de plus de 14 jours lue sur un site confirme mais n'est jamais ajoutée | Même seuil que les « récurrents » DATAtourisme : le petit train du château n'est pas une sortie à annoncer |
| 2026-09-24 | fontainebleau.fr (HTTP 418 depuis GitHub) n'est pas contourné | Le site bloque les adresses cloud. Ses 27 événements restent sur Gemini en attendant mieux (partenariat, phase commerciale) |
| 2026-09-24 | **Logo animé dans le bandeau** (`Icon-FL-pulse.svg`, dérivé de `fontainebleau-live-logo-pulse-clean.svg` du chef de projet) : trois battements à l'arrivée, puis le pouls reste tracé | Une boucle infinie au coin de l'œil fatigue sur une visite. Feuille ramenée à 256 px (77 Ko → 18 Ko pour un affichage à 64 px). Mouvement réduit demandé : pouls affiché fixe — l'original le masquait entièrement |
| 2026-09-24 | **Sites lus en parallèle (4), lots Gemini par 3** ; chaque site reste servi une requête à la fois, espacées d'une seconde | Le run #44 a pris 21 min pour une limite de 30. Le travail séquentiel inutile (sites différents, appels indépendants) était l'essentiel du temps. Le robots.txt d'un site est partagé entre ses sources (le test a trouvé 3 lectures au lieu d'une) |
| 2026-09-24 | **robots.txt : tous les groupes qui s'appliquent sont fusionnés** (RFC 9309) | Le fichier d'ANVL a deux groupes « * » ; le second interdit `/wp-json/` et l'ancien lecteur ne gardait que le premier. Rien d'interdit n'avait été lu, mais la règle devait être juste |
| 2026-09-24 | **ANVL : pas de lecture du calendrier de réservation** | La requête publique du calendrier répond 404 à un robot identifié ; se faire passer pour un navigateur serait un contournement. Les sorties n'ont pas de page propre. Piste phase commerciale : l'export `.ics` du plugin, deux clics pour eux |
| 2026-09-24 | **Posts Facebook : brouillons automatiques, publication manuelle** (`/publier/`) | Meta a retiré l'API des groupes en 2024 et un robot qui publie dans un groupe qu'il n'administre pas enfreint les conditions : le compte est le canal. Le brouillon quotidien ramène le post mensuel à une minute |
| 2026-09-24 | **Un seul favicon partout : `favicon.ico`** (feuille sur le carré vert foncé), déclaré 16/32/48 ; le 32 px transparent (`Icon-FL-fav-v2.png`) retiré | Le navigateur choisissait le 32 px transparent pour l'onglet de la page d'accueil : contraste faible. Les pages générées utilisaient déjà le `.ico`, jugé meilleur par le chef de projet |
| 2026-09-24 | Pas de démarchage (formulaire organisateurs, partenariats de données) avant la phase commerciale | Choix du chef de projet : rien ne doit demander d'effort aux mairies ou organisateurs à ce stade |
| 2026-09-24 | Pas de `git add -A` à la racine dans le workflow | Le bot publie sur `main` sans relecture : tout fichier parasite partirait en ligne |
| 2026-09-30 | **Titre des fiches : année et date en tête** (« Melun Fête son Brie 2026 — sam. 3 oct. »), commune omise si le titre la contient | Search Console, 22-27/09 : les recherches qui cliquent contiennent « 2026 » ; la fiche « Melun Fête son Brie · Melun » faisait 240 impressions pour 1 clic sur « fête du brie melun 2026 ». Le `<h1>` et l'identité de la fiche ne changent pas |
| 2026-09-30 | **Pages de saison `/sorties/<thème>/`** : marchés de Noël, Noël, brame du cerf, champignons, Halloween. Correspondance sur le titre seul ; chaque fiche concernée y renvoie ; dans le sitemap ; **jamais supprimées** (hors saison, un texte dit quand revenir) | Deux choses qu'une fiche ne sait pas faire : rassembler cinq fiches « brame du cerf » en une réponse forte, et **garder son adresse d'une année sur l'autre** — une fiche disparaît après l'événement avec ce que Google en savait. Les marchés de Noël sont cherchés dès septembre : la page doit être indexée avant le pic de novembre |
| 2026-09-30 | Les 3 fiches Gemini du marché de Noël de Fontainebleau sont masquées | Leurs dates (12-14/12) sont celles de l'édition 2025 ; aucune source n'annonce 2026. Coût accepté : la fiche « du Pays de Fontainebleau » amenait 9 clics Google. La page de saison garde ces recherches ; bloc à retirer d'`overrides.json` quand une source publie les dates |
| 2026-09-30 | **Page `/ce-week-end/`**, reconstruite chaque jour : du lundi au samedi le week-end qui vient, le dimanche la journée ; rubriques « tout le week-end », samedi, dimanche ; expositions de plus de 7 jours listées à part ; liée depuis le pied de page de l'accueil (FR/EN), l'index des communes et le sitemap | « Que faire à Fontainebleau ce week-end » revient chaque semaine et le site y était en position 64 ; c'est aussi le lien d'un post Facebook, qui reste juste toute la semaine. 29 sorties le week-end des 3-4 octobre |
| 2026-09-30 | **Mise en avant du week-end sur l'accueil** : pastille « Ce week-end : N sorties → » dans le bandeau (le dimanche « Aujourd'hui »), chiffre calculé en direct avec la même règle que la page ; option « Ce week-end » dans le filtre Période (seule période avec une date de début). **Page week-end enrichie** : horaire en colonne et tri par heure, pastille de catégorie aux couleurs du site, badge « Gratuit » (seulement si le tarif ne dit rien d'autre), sommaire cliquable avec titres de jour collants, ligne « En ce moment » vers les pages de saison (30 jours, sans « Noël » qui répète les marchés), bouton « Partager ce programme » (partage natif, sinon copie du lien) | Validé par le chef de projet. Le bandeau n'avait rien de cliquable : une seule pastille, à la couleur de la feuille, plutôt qu'une barre de thèmes qui aurait chargé l'accueil. La liste reste du HTML simple sous les ajouts : lisible sans CSS ni JavaScript, vérifiée à 375 px |
| 2026-09-30 | Allègement du bandeau : slogan sur une ligne (« Sport, culture et nature, pour adultes et enfants » — la ville est déjà dans le surtitre et le nom), « Mis à jour le … » en plus petit. Page week-end : sommaire à la taille des étiquettes, **légende des catégories devenue un filtre** (Tous / Sport / Nature / Spectacles / Culture ; une rubrique vidée disparaît avec son lien) | Retours du chef de projet après essai. La légende occupait déjà la place et invitait au clic ; sans JavaScript elle reste une légende |
| 2026-09-29 | **La Ville de Fontainebleau lue par son flux RSS** (lecteur `city-rss`, dates analysées sans modèle), à la place de la page agenda lue par Gemini ; exception demandée à la mairie le 29/09 | Le flux porte une ligne de date écrite par la machine (« Le 01-10-2026 time.from 18:30 à 20:00 », « Du 02 au 17-10-2026 »…) : 85 événements dans la fenêtre au 29/09, dont 11 de plus de 14 jours (confirmation seulement). Le blocage (418) vise les adresses des centres de données, pas notre robot : même identifiant, réponse normale hors GitHub. On ne le contourne pas ; le lecteur échoue proprement et fonctionnera seul le jour où l'exception sera posée. Les titres du flux sont en capitales : la complétion Gemini rend la casse normale, acceptée seulement si les lettres sont identiques (l'identité d'un événement vient de son titre) |
| 2026-09-29 | **ANVL lu sur J'agis pour la nature** (source `jagis-anvl`), le calendrier d'anvl.fr restant non lu | Aucune voie ouverte chez ANVL : calendrier en AJAX refusé aux robots (décision du 24/09, toujours valable), aucune page par sortie dans le plan du site, pas de programme PDF pour 2026, flux RSS sans sorties. La plateforme nationale publie leurs sorties avec date, horaire et commune, et son `robots.txt` l'autorise. 6 activités au 29/09 |
| 2026-09-29 | **`venues.json` accepte une entrée hors zone marquée `"outside": true`** ; première entrée : le Carreau Franc | La réserve ornithologique de l'ANVL est à Marolles-sur-Seine (24,6 km, annuaire des ENS du Département), mais Gemini publiait 3 sorties « à Fontainebleau » avec des coordonnées inventées au centre-ville. Le garde-fou « pas de coordonnée hors zone » reste la règle ; le drapeau explicite permet de donner la vraie position, et le filtre de rayon écarte l'événement |
| 2026-09-29 | **Une fiche de site sans catégorie est classée d'après son titre au lieu d'être rejetée** (classificateur d'OpenAgenda). Ce classificateur ne range plus « Marché de Noël » en Sport (« marche » exige désormais un qualificatif) et fait passer les compétitions (championnat, cross, VTT, trail, CCE…) avant la nature | Le scan du 27/09 a rejeté 22 fiches de l'office de tourisme (`invalid_category`) que l'appel de complétion avait sautées, alors que leurs dates venaient du parseur testé : ce sont une bonne partie des « lus mais absents » du comparatif. Sur les 290 titres publiés, les 12 classements qui changent se rapprochent tous de la catégorie publiée. Le scan suivant redemande la complétion |
| 2026-09-29 | Concerts Marie-Antoinette (ACT_008) ramenés aux 9 et 11 octobre, deux doublons masqués ; Brass & Bleau et une sortie ornithologique dédoublonnés à la main | Vérifié sur chateaudefontainebleau.fr : la lecture du site avait étendu la fin au 25/10. Une date fausse coûte plus cher qu'un doublon : c'est la lecture des sites par Gemini, pas le grounding, qui l'a produite — à garder en tête pour §3.Z2 |
| 2026-09-29 | **Leaflet et FullCalendar servis depuis le site (`vendor/`), plus depuis unpkg et jsDelivr.** Fichiers identiques octet pour octet aux copies CDN : mêmes empreintes SRI, toujours vérifiées ; `vendor/** -text` dans `.gitattributes`. `initMap()` et le calendrier se retirent si leur bibliothèque manque, au lieu de bloquer la liste | Page blanche intermittente sur Chrome Android, signalée par le chef de projet. La feuille Leaflet dans le `<head>` bloquait le premier affichage tant qu'unpkg ne répondait pas ; un script CDN en échec faisait lever `initMap()` avant `fetchData()`, laissant la page vide (reproduit : 0 événement et pas de calendrier avant, 198 et le calendrier après). Le site ne dépend plus d'aucun tiers pour s'afficher, et le mode hors ligne a enfin sa carte et son calendrier (le service worker ne met en cache que la même origine ; `CACHE_VERSION` v4). Coût : ~440 Ko dans le dépôt, mise à jour des bibliothèques à la main (recalculer les empreintes) |
| 2026-10-04 | **Mobile : un seul défilement (item 75).** Sur écran tactile (`pointer: coarse`), la carte ne se déplace plus à un doigt : un doigt fait défiler la page, le pincement zoome et déplace à deux doigts ; un glissement latéral à un doigt affiche « Utilisez deux doigts pour déplacer la carte ». Sous 769 px, la liste n'a plus d'ascenseur propre (elle s'allonge dans la page), carte à 45 % de l'écran (260-380 px), bouton « ↑ » de retour en haut ; toucher un marqueur surligne les fiches sans faire sauter la page vers elles | Constat sur Android : la carte (400 px) prenait tout glissement et la liste (600 px) avait son propre ascenseur — seule la fine marge entre les deux faisait défiler la page. Plus de marge ne soignait pas la cause. Le message n'apparaît que sur un glissement latéral : sur un défilement vertical, il clignoterait à chaque passage. Ordinateur et écran tactile de portable inchangés. Avec 127 fiches sur deux semaines, la page mobile faisait ~46 000 px : **les fiches s'affichent par 20**, puis « Afficher 20 de plus (N restantes) », sur toutes les largeurs (~8 900 px sur téléphone). Toucher un marqueur ou une ligne de bulle charge les tranches jusqu'à la fiche visée ; un changement de langue garde ce qui était déplié, un changement de filtre repart à 20 |
| 2026-10-04 | **Hubs de vacances scolaires (`/sorties/vacances-toussaint/`) et index `/sorties/` (item 81).** Choix par **dates**, pas par titre ; une rubrique « en famille » choisie sur le titre ; FAQ rédigée par nous sur les hubs Halloween et Toussaint ; titre Halloween calqué sur la requête | Les recherches génériques (« que faire à Fontainebleau ») étaient en position 46-87 : une page qui rassemble 94 événements sur une requête saisonnière à fort volume a plus de chances qu'une fiche isolée. En ligne le 04/10 pour laisser à Google deux semaines avant le 17/10. Tranche d'âge inutilisable (tout est 0-99) d'où le titre ; Halloween reste sur le seul mot « halloween » : les deux autres candidats mesurés (« … de la Toussaint » à Blandy) sont couverts par le hub des vacances. Pas de Noël en vacances pour l'instant : il ferait doublon avec `/sorties/noel/` |
| 2026-10-04 | **Le lien du widget sort de la ligne des liens grand public** : encart « Vous avez un site web ? » dans le pied de page de l'accueil (mairie, office de tourisme, club, hôtel ; « gratuitement » ; « Intégrer l’agenda → ») | Il s'adresse à une autre cible que les visiteurs et se perdait entre « Que faire ce week-end ? » et « Vacances et sorties de saison ». Les liens entrants depuis les sites des communes sont une piste de trafic (74 (5), 72c) : le lien doit se lire comme une offre |
| 2026-10-04 | **Filtre « Prix » sur l'accueil (Tous les prix / Gratuit)**, même règle que le badge « Gratuit » des pages générées : un prix qui dit gratuit et rien d'autre (76 événements sur 299 ; « 5 € (gratuit -18 ans) », « Participation libre » et les prix inconnus n'en sont pas). Même jour : **la rangée de saison du bandeau perd son libellé « En ce moment »** (gardé pour les lecteurs d'écran) | Pas de bouton « Gratuit » dans le bandeau, trop chargé (décision du chef de projet) ; le filtre suffit au visiteur, la page `/gratuit/` (78) servira Google. Un « gratuit » faux coûte un déplacement : en cas de doute, l'événement n'est pas gratuit |
| 2026-10-04 | **Titres et descriptions des fiches : la réponse avant le clic (item 80).** Titre « {nom} {année} {à commune} ({date}) : horaires, tarif, accès », mots ajoutés seulement s'ils sont **vrais pour la fiche** (`schedule`, `price`, lieu nommé à position exacte) et **tiennent dans 70 caractères** ; suffixe de marque seulement sous 60 (jamais en pratique). Meta description : date, horaires, lieu, tarif, puis le texte | Proposition du chef de projet : « … : Programme, Horaires & Accès ». Écarté tel quel : aucune description ne porte de programme (0 sur 299), et un titre qui promet une information absente renvoie le visiteur sur Google — §5 appliqué au titre. La date reste en tête, c'est le levier du 30/09 ; sur 299 titres, 48 portent des mots, les autres sont déjà longs. **Titre et description changent ensemble** : on mesure l'effet des deux, pas de chacun |
| 2026-10-04 | **Accueil : « Que faire autour de Fontainebleau ? » + compteur (item 76).** Kicker en question ; la ligne sous la marque devient « 277 sorties à venir : sport, culture et nature », calculée au chargement avec le même comptage que le pied de page (3 mois) — sans données, l'ancienne phrase reste. `<title>` : « Que faire à Fontainebleau ? Sorties, événements et activités \| Fontainebleau Live » ; meta et `og:` reprennent la question, avec le rayon de 20 km (vérifié : l'événement le plus loin est à 19,4 km) | La requête visée est « que faire à Fontainebleau » (positions 46-87). « Tout ce qu'il y a à faire » est attaquable par quiconque connaît un événement absent ; « mis à jour chaque jour » est faux, le scan a lieu tous les ~3 jours. Un nombre, lui, est vrai à chaque chargement. Au passage, `manifest.json` disait encore 15 km |
| 2026-10-04 | **Page week-end : « À ne pas manquer », filtre « Gratuit », « Le week-end prochain » le dimanche (item 77). Pas de météo** | Sélection par une règle écrite (§3.X) et **jamais sur Gemini seul** : `data.json` ne garde qu'une `source`, donc « confirmée par deux sources » (piste d'origine) n'est pas calculable — une source légitime et un lien vérifié en tiennent lieu. « Gratuit » se combine avec la catégorie au lieu de la remplacer. Le dimanche, la page ne montrait plus que la journée : le week-end suivant la prolonge, sans page de plus. Météo écartée par le chef de projet (Open-Meteo n'est gratuit que pour un usage non commercial, et c'était le seul appel réseau du générateur) |
| 2026-10-04 | **Page week-end : le mot « Week-end » toujours visible, chips de saison sans libellé** | Le dimanche, la ligne de date ne disait plus que « Aujourd'hui, dimanche… » : la page perdait la notion de week-end. Elle dit désormais toujours « **Week-end** du 3-4 octobre 2026 », suivi de « · aujourd'hui dimanche » le dimanche ; le mot est précédé du pictogramme « week-end » (calendrier SAM | DIM, `public/assets/img/brand/calendrier-sam-dim.svg`). Essayé aussi dans la pastille de l'accueil (avec une version anglaise SAT | SUN), puis retiré le même jour : trop chargé. **Accueil, le dimanche** : on gardait « Aujourd'hui » et masquait « Ce week-end » (les deux comptent alors les mêmes sorties) ; c'est désormais l'inverse, et « Ce week-end » passe en premier les autres jours — la page week-end est la page star et, le dimanche, montre aussi le week-end suivant. « En ce moment : » retiré devant les chips de `/ce-week-end/` et `/aujourdhui/`, comme sur l'accueil (le site s'appelle « Live ») ; les lecteurs d'écran gardent le libellé (`aria-label`). Les pages de vacances gardent « Pendant les vacances », qui dit autre chose |
| 2026-10-04 | **« À faire aussi » sous chaque fiche (item 82), à la place de « Aussi à {commune} »** | Une règle écrite, pas un tirage : le meilleur (1) aux mêmes dates à moins de 10 km, le meilleur (2) de la même catégorie dans les 14 jours à moins de 15 km, puis le reste de (1) et (2), (3) la même commune, les expositions longues seulement à défaut. Tri par distance, puis date, puis id ; `today` n'intervient pas — sinon les ~280 fiches seraient réécrites chaque jour (§3.X). La raison est affichée parce qu'une suggestion sans motif ressemble à de la publicité. Le lien « Tout ce qui se passe à {commune} » reste, même sans suggestion |
| 2026-10-04 | **Provenance visible sur les fiches (item 79) et dates à risque signalées (79b)** | La note « vérifiez auprès de l'organisateur » de chaque fiche devient un bloc de provenance : « ✓ Confirmé par … » **seulement** quand une source légitime porte la fiche (`source` : site, DATAtourisme, OpenAgenda), « Lien vers … vérifié le … » quand `urlStatus` est `ok`, « Dernier relevé le … » (`lastSeen`). Gemini seul : « Source : recherche web, à confirmer auprès de l'organisateur » — jamais le mot « vérifié ». Gemini seul **avec un lien qui n'est qu'une page d'accueil** (79b, même règle que `datesAtRisk()` du pipeline) : encadré « Dates à confirmer » sous la date, et **plus de données structurées Event** (46 fiches) — Google afficherait ces dates dans son propre encadré, sans notre avertissement. Une date fausse coûte plus cher qu'un résultat enrichi. Le libellé « site » reste générique (organisateur, office de tourisme ou mairie) : `data.json` ne garde pas quel site a confirmé |
| 2026-10-04 | **Page `/nos-sources/` et provenance sur l'accueil (fin de l'item 79)** | Page générée plutôt qu'écrite à la main : les compteurs (fiches par source, liens vérifiés, dates à confirmer) restent vrais à chaque run. Gemini y est nommé (« recherche Google automatisée, menée par Gemini ») : masquer la provenance a été écarté le 24/09. Accueil : « Nos sources » à côté de la date de mise à jour ; sur les cartes, « ✓ Confirmé par … » remplace « via l'open data DATAtourisme » (item 46) et s'étend aux trois sources légitimes, « ⚠️ Dates à confirmer » suit la date sur les fiches 79b. La règle 79b existe désormais en trois copies (pipeline, générateur, `index.html`), faute de module partagé entre script et navigateur : un commentaire renvoie de l'une à l'autre |
| 2026-10-04 | **Pages week-end, thèmes et vacances en anglais (habillage seulement)** | Même adresse, pas de pages `/en/` : chaque texte à nous (titres, intro, sommaire, filtres, en-têtes de jours, FAQ, boutons, pied de page) porte son anglais dans un attribut `data-en`, qu'un petit script applique ; la liste des événements reste en français, comme les titres partout ailleurs. Anglais si `?lang=en` ou si le visiteur l'a choisi (bouton FR/EN ajouté à ces pages, ou l'accueil, qui enregistre désormais la langue affichée même détectée). **La langue du navigateur n'est pas lue sur ces pages** : Googlebot rend en anglais et indexerait en anglais nos pages françaises, celles qui amènent le trafic. Le partage en anglais envoie le lien `?lang=en`. Même jour : la mention « Agenda collecté automatiquement… » apparaissait deux fois (corps et pied de page) sur ces pages ; seule celle du pied de page reste |
| 2026-10-04 | **Page `/aujourdhui/` et deux pastilles dans le bandeau (item 78).** La page porte le jour et le lendemain ; un script choisit le bloc selon la date du téléphone. Bandeau : « Aujourd'hui : N sorties » et « Ce week-end : N sorties », même comptage que les pages (sorties de 7 jours ou moins) ; le dimanche, seule « Aujourd'hui ». Sur mobile (≤ 560 px) la flèche disparaît et le texte passe à 0,76 rem pour que les deux tiennent sur une ligne à 360 px (vérifié en FR et EN). La page `/gratuit/` n'est pas faite | Le piège de minuit (page reconstruite à 06:00 UTC) se règle sans serveur : le lendemain est déjà connu au moment de générer. Le dimanche, « Ce week-end » et « Aujourd'hui » désigneraient le même jour : une seule pastille. Le bouton « Partager » des deux pages devient une fonction commune (`shareHtml`/`shareScript`) ; la page week-end sort identique |
| 2026-10-04 | **Mobile, premier écran resserré (≤ 560 px)** : la marque passe en petit (32 px) dans le coin haut gauche, au niveau du choix de langue, et le texte du bandeau prend toute la largeur ; pastilles de saison plus petites ; filtres sur deux colonnes ; « Gratuit » devient un interrupteur « Gratuit uniquement » (case à cocher `role="switch"`), sur sa propre ligne au téléphone, en bout de rangée sur ordinateur. Champs à 16 px sur iOS seulement | Demande du chef de projet : la marque de 48 px poussait tout le texte à droite, et les cinq filtres empilés remplissaient le premier écran. Mesuré à 412 px : la carte commence désormais à 562 px, dans le premier écran. iOS zoome sur tout champ sous 16 px et reste zoomé : la règle `@supports (-webkit-touch-callout: none)` ne vise que lui |
| 2026-10-04 | **Un scan Gemini sans aucune recherche web est écarté** : ni ajout ni rafraîchissement (`ALLOW_UNGROUNDED=1` pour lever le garde-fou). Workflow « Diagnostic de la recherche Google » (`scripts/check-grounding.js`, lecture seule) pour trouver la cause | Rapport du 03/10 : « no grounding metadata » sur les 4 scans (0 requête dès le 27/09). Les appels réussissent et sont facturés : ce n'est pas un solde épuisé, qui rendrait une erreur HTTP. Le modèle a donc répondu de mémoire — 10 événements ajoutés et 15 « reconfirmés » sans source, le risque des dates de l'an passé (79b). Une date fausse coûte plus cher qu'un événement manquant : tant que la cause n'est pas trouvée, les scans coûtent un peu et ne publient rien ; les trois autres sources continuent. Le diagnostic sépare compte/modèle/API (aucune recherche même sur une question courte) et prompt (recherche sur la question courte, pas sur le vrai scan) |
| 2026-10-04 | **Cause trouvée : le prompt, pas le compte.** Le prompt de scan commence par une étape « recherche Google obligatoire » avec 5 requêtes d'exemple datées (mois de la fenêtre, mots-clés par scan : `hints` dans `SCANS`), dit « aucune recherche → renvoie [] », et la requête porte une instruction système qui impose l'outil. Corps de requête partagé (`geminiRequestBody`) : le diagnostic teste désormais les 4 vrais scans, à l'identique | Diagnostic du 04/10 (après recharge du prépayé, qui était à 0,61 €) : la clé voit les modèles, la question courte cherche (2 requêtes, avec `google_search` comme `googleSearch`), le vrai scan « sport » ne cherche pas (0 requête, 9 687 tokens de réflexion). Le modèle décide seul s'il cherche ; face à un long prompt de consignes il jugeait en savoir assez. Le garde-fou reste : si le nouveau prompt ne suffit pas, rien n'est publié de mémoire |
| 2026-10-04 | **Scan Gemini en deux temps** (§3.A) : questions courtes avec recherche, réponse en texte ; puis un appel sans recherche met ce texte en JSON. Les « exemples de requêtes » et l'instruction système du matin sont retirés. Le diagnostic lance désormais le vrai `runScan()` sur les 4 scans, sans rien publier | Trois diagnostics du 04/10 : la question courte cherche toujours (3.6 : 8 requêtes, 18 pages sur une question sport) ; le scan structuré ne cherche jamais, ni avec 3.8, ni avec une réflexion basse, ni même en texte ; et la même question courte cesse de chercher dès qu'elle doit répondre en JSON. 3.8 cherche aussi mais rend surtout des pages d'accueil : on garde 3.6. Coût : 8 appels cherchés + 4 de mise en forme par scan complet, du même ordre qu'avant ; recherches toujours dans le quota gratuit. Le risque des conditions du grounding (§3.G) est inchangé |
| 2026-10-05 | **Une commune juste hors de la zone est placée où elle est**, pas au centre de Fontainebleau : le centroïde BAN d'une commune hors du cadre est gardé s'il est à moins de 2 × le rayon (40 km), et le filtre de rayon écarte l'événement | Premier scan en deux temps (04/10) : le modèle ne donnant plus de coordonnées, les 3 sorties du Carreau Franc portaient leur vraie commune, Marolles-sur-Seine (24,6 km, hors du cadre). Le géocodage la refusait et retombait sur le centre de Fontainebleau : publiées à 0 km. Au-delà de 40 km, un homonyme ailleurs en France est plus probable (Avon existe aussi dans les Deux-Sèvres) : le repli reste |
| 2026-10-05 | **Couverture des villages.** (1) `COMMUNES` = **les 98 communes du rayon**, calculées depuis geo.api.gouv.fr, et non plus les 23 tirées des données publiées. (2) **Cinquième scan Gemini `villages`** : une question cherchée par secteur (`VILLAGE_AREAS`, 5 secteurs, ~50 communes à moins de ~16 km hors villes déjà couvertes), tous thèmes, sur les deux mois qui viennent. (3) **Agenda de la Communauté de communes Moret Seine & Loing** (`ccmsl.fr`, lecteur `ccmsl`, dates lues sans modèle) : 39 fiches dans la fenêtre au 05/10, dans des villages qu'aucune source ne couvrait (Montigny-sur-Loing, Saint-Mammès, Champagne, Vernou, Villemer, Flagy…). Champ `exclude` dans `sources.json` (permanences, forums emploi). Une carte dont la fin précède le début est écartée. (4) **grezarts.com** lu comme `page` | Les portes ouvertes des ateliers d'artistes de **Grez-sur-Loing** (2-4/10, 10,5 km) ont été manquées par toutes les sources ; signalé par le chef de projet. Aucune mention de Grez dans tout l'historique de `data.json`. Causes : Grez absente de `COMMUNES` — la liste du 22/09 venait des données publiées, donc un village jamais publié n'était jamais demandé (cercle vicieux) ; et depuis le 04/10 cette liste n'atteint que l'étape de mise en forme, qui ne cherche pas. L'office de tourisme lu couvre la CA du Pays de Fontainebleau, Grez relève de la CC Moret Seine & Loing ; l'édition 2026 n'est ni sur OpenAgenda (seule 2023, via les Journées du patrimoine) ni dans DATAtourisme (relevé du 24/09). L'annonce existait pourtant : site de l'association et PanneauPocket de la mairie (17/09), soit trois scans avant. Coût du scan villages : 5 questions cherchées + 1 mise en forme par run (13 + 5 au total, contre 8 + 4) ; recherches toujours dans le quota gratuit. Il **élargit** l'usage du grounding (§3.G, §8) : l'agenda CCMSL, lui, est une source légitime |
| 2026-10-05 | **Diagnostic de la recherche : limite portée de 10 à 25 min, résumé écrit ligne par ligne, champ « scans »** (ex. `villages`) pour n'en tester qu'un | Premier diagnostic à cinq scans annulé par GitHub à 10 min (quatre scans : 7 min le 04/10), sans rien afficher : le résumé n'était écrit qu'à la fin. Le pipeline quotidien a 30 min et en prenait 15 le 04/10 : le scan villages y ajoute ~3 min |
| 2026-10-05 | **Scan villages : la question demande « l'adresse exacte de la page qui annonce cet événement (pas la page d'accueil du site) »**, au lieu de « lien de la page ». Les questions des scans thématiques ne changent pas. Le diagnostic affiche désormais les dates de fin et marque les pages d'accueil (8 exemples au lieu de 4) | Premier diagnostic du scan villages : la recherche est réelle (52 requêtes, 141 pages, 0 question sans recherche, 40 événements), mais **28 liens sur 40 sont des pages d'accueil de mairie**, donc des fiches « Dates à confirmer » (79b). À mesurer : si la part ne baisse pas nettement, repli envisagé = ne publier une fiche villages que confirmée par une source légitime. Coût mesuré : ~37 000 tokens de sortie + 31 000 de réflexion, ~0,25 $ par scan. Le Festival des Briardises sortait au 05/10 (jour du diagnostic) à Vulaines et Fontaine-le-Port alors que l'agenda CCMSL le donne du 3 au 10/10 : début ramené à aujourd'hui ou vraies dates, à vérifier avec les dates de fin |
| 2026-10-05 | **Le scan villages ne publie jamais seul** (`confirmOnly`, choix du chef de projet : « publier si confirmé ») : ses fiches, fusionnées après toutes les autres sources, ne font que reconfirmer (`lastSeen`) un événement déjà tenu — jamais ses champs, jamais un nouvel événement. Ligne « 🏘️ Scan villages » dans le rapport (reconfirmés / sans source légitime). **Programme des Briardises lu comme source** (`gah-briardises.com`, `page`) | Second diagnostic, après la consigne sur les liens : **0 page d'accueil sur 23** (contre 28/40), mais des dates fausses, vérifiées sur le programme officiel : Briardises à Fontaine-le-Port (05-06/10) et Vulaines (05-07/10), où le festival ne joue pas (5/10 Samoreau, 6/10 Chartrettes), Bois-le-Roi 07-08/10 au lieu du 7 seul. Les mairies relaient l'affiche du festival entier, le modèle en tire une date par village. Les événements en cours sortent aussi avec un début ramené au jour du scan (exposition Rosa Bonheur, poterie de La Genevraye). Une date fausse coûte plus cher qu'un événement manquant : la découverte passe par les sources légitimes (CCMSL, Briardises, Grez'arts), le scan sert à mesurer ce qui leur échappe. Coût inchangé (~0,25 $ par scan) : à retirer si le compte « sans source légitime » reste élevé sans qu'aucune source ne vienne le combler |
| 2026-10-05 | **Après le premier scan complet avec les villages** (24 min, 362 événements à venir contre 275, 78 le week-end du 10-11/10 contre 61) : (1) limite du workflow quotidien **30 → 45 min** ; (2) **17 rendez-vous « micro » de l'agenda CCMSL retirés** — lotos, « La petite bibliothèque », bébés lecteurs, cafés et soirées des parents, forum seniors, appel à bénévoles — par le champ `exclude` de `ccmsl` pour l'avenir et par `overrides.json` (`hidden`) pour ceux déjà publiés ; 35 fiches CCMSL restent (concerts, courses Octobre rose, portes ouvertes d'atelier, marché de Noël…) ; (3) **fusion « mots identiques, même jour » : en dessous de 3 mots significatifs, plus de fusion entre communes** (2 suffisaient) ; (4) le rapport **liste les fiches du scan villages non publiées** (date, commune, titre, site, « accueil »), 40 au plus | (2) Décision du chef de projet : trop « micro » pour un visiteur ; filtres et regroupements de la carte inchangés, le tri à la source suffit. Un événement exclu à la source resterait en ligne jusqu'à sa date : le pipeline ne supprime jamais par absence, d'où les masquages. (3) Le marché de Noël de Ville-Saint-Jacques (06/12) avait été fondu dans celui de Flagy : « Marché de Noël », « Vide-greniers », « Brocante » se tiennent dans plusieurs villages le même jour. Prix accepté : un doublon possible quand une source classe un lieu dans la commune voisine (Vaux-le-Vicomte / Maincy) avec un titre court — un doublon coûte moins qu'un événement supprimé (le choix du 21/09 est révisé sur ce seul point). (4) **Correction d'une erreur de vérification** : la décision « confirmation seule » s'appuyait en partie sur des Briardises « inventées » à Vulaines et Fontaine-le-Port ; le programme compte en fait 3 à 4 représentations par soir et ces dates sont **justes** (la vérification ne lisait que la première salle de chaque soirée). Restent réels : un début ramené au jour du scan pour une exposition en cours et deux soirées fusionnées en une période (Vulaines 05→07/10). La confirmation seule est gardée le temps de juger les fiches listées ; si elles sont bonnes, retour envisagé à la publication avec « Dates à confirmer ». La source `briardises` publie les 19 représentations exactes |
| 2026-10-05 | **La zone devient deux cercles** : jusqu'à 15 km toutes les communes ; de 15 à 20 km seulement les villes de 4 000 habitants ou plus (Melun, Le Mée, Dammarie, Nemours, Saint-Pierre-lès-Nemours, Milly-la-Forêt, Vert-Saint-Denis, Saint-Fargeau-Ponthierry, Cesson) et les grands sites nommés (Maincy pour Vaux-le-Vicomte, Blandy-les-Tours) ; **Montereau-Fault-Yonne exclue** nommément. `COMMUNE_TABLE` (nom, distance du centre, population : geo.api.gouv.fr) remplace la liste `COMMUNES`, qui en est dérivée (59 communes nommées au modèle) ; `inZone()` rejette à la validation (`outside_zone`), y compris les fiches déjà stockées ; une commune absente de la table (hameau, commune déléguée comme Veneux-les-Sablons, « Vaux-le-Vicomte ») passe, le rayon sur coordonnées s'applique toujours. **Orthographe officielle des communes** (`canonicalCommune()`, sans tenir compte des accents ni des tirets). **Filtre « Ville » de l'accueil groupé par secteur** (`<optgroup>`, `CITY_SECTORS` dans `index.html`, FR/EN) : Fontainebleau et Avon, Bords de Seine, Moret et la confluence, Vallée du Loing et Nemours, Plaine de Bière et Gâtinais, Melun et Vaux-le-Vicomte, Autres communes. `/nos-sources/` décrit la zone | Retour du chef de projet sur le site : 43 communes dans le filtre, « trop », et des villages à 19 km qui n'apportent que des lotos ou un stage de vannerie (Nanteau, Flagy, Guercheville, Villemaréchal, Ville-Saint-Jacques, Treuzy). Réduire le rayon à 18 km aurait perdu Vaux-le-Vicomte (18,4 km) et Blandy (19,3 km) ; « ne garder que les gros événements des petits villages » demandait de juger l'importance d'un événement, ce qu'aucune règle écrite ne fait sans erreur. La règle par commune est prévisible : 60 communes gardées, 40 écartées. **Courances (château et jardins, 16,6 km, 348 habitants) ajouté aux grands sites le même jour**, à la demande du chef de projet : la question cherchée du scan « culture » nomme désormais les quatre châteaux (Fontainebleau, Vaux-le-Vicomte, Blandy, Courances) ; pas de source directe (domainedecourances.com est un site Wix rendu en JavaScript, les actualités de courances.net répondent 403 : entrée `courances` désactivée dans `sources.json`, avec la raison). « Dammarie-lès-Lys » et « Dammarie-les-Lys » étaient deux entrées du filtre ; l'orthographe officielle (INSEE) est « les ». Les secteurs suivent ceux du scan villages ; une commune inconnue va dans « Autres communes », jamais masquée |
| 2026-10-05 | **Un secteur entier se choisit dans le filtre « Ville »** : première option de chaque groupe, « Bords de Seine (tout le secteur) » (valeur `sector:<clé>`, `matchesPlace()`), une ville seule reste possible. **Vue par secteur sur la carte au dézoom** : à partir du zoom 10 (vue par défaut : 11), une bulle par secteur avec son nombre d'événements et son nom, à la position moyenne de ses événements ; un clic sélectionne le secteur dans le filtre et recadre (retour aux lieux). Redessin seulement au franchissement du seuil (une bulle d'info ouverte survit à un zoom ordinaire) ; une fiche cliquée en vue secteurs zoome sur son lieu et ouvre sa bulle. Le recadrage (`clearSelection`) se fait désormais sur les événements filtrés, plus sur les marqueurs. Le flux `.ics` proposé reste celui de la catégorie ou de tout l'agenda quand un secteur est choisi (pas de flux par secteur) | Demande du chef de projet : les groupes du filtre sont faits pour être choisis, pas seulement pour ranger. Un `<optgroup>` ne se sélectionne pas, d'où l'option en tête de groupe. Les bulles sont dessinées à la main (`divIcon`) plutôt qu'avec un greffon de regroupement : zéro dépendance, `vendor/` inchangé, et un regroupement par secteur dit quelque chose que le regroupement par distance ne dit pas. Testé dans Chrome sans interface : 7 groupes, secteur « Bords de Seine » = 36 événements de ses 8 communes, ville seule inchangée, 7 bulles au zoom 10, clic sur une bulle → secteur choisi, zoom 12, lieux affichés |
| 2026-10-05 | **« Tout afficher » (et Échap) retire aussi le choix de ville ou de secteur**, puis recadre sur tout (`showAll()`) ; catégorie, période et « Gratuit » restent. Échap est ignoré dans un champ du formulaire | Retour du chef de projet : après le choix d'un secteur, le bouton recadrait ce seul secteur. Une ville ou un secteur est un lieu, ce que le bouton de la carte doit défaire ; les autres filtres n'en sont pas. Le recadrage sur toute la zone tombe au zoom 10 : la carte montre alors les bulles de secteurs. Dans une liste déroulante ouverte, Échap sert à la refermer |
| 2026-10-05 | (1) **Filtre « Ville » insensible à l'orthographe** : une seule entrée par commune même si les données l'écrivent de deux façons (orthographe de `CITY_SECTORS`), et le choix d'une ville retient les deux écritures. (2) **Juge des doublons (§3.W2) : même lieu → un mot distinctif commun suffit, même court** (`sameVenue()` dans `dedupe-judge.js` ; un lieu qui n'est que le nom de la commune ne compte pas ; la proportion de mots communs ≥ 0,5 reste exigée). (3) **Bouton « haut de page »** fixe en bas à droite sur les pages Week-end, Aujourd'hui et Sorties (option `toTop` de `layout()`, lien vers `#top`, masqué tant que la page est en haut). (4) **Colonne horaire des pages Week-end et Sorties** : une date n'est plus lue comme une heure, et un horaire jour par jour s'affiche « 19h / 17h » | (1) « Dammarie-lès-Lys » et « Dammarie-les-Lys » restaient deux entrées : l'orthographe officielle n'est appliquée qu'au prochain scan ; le filtre s'en protège désormais seul. (2) Trois fiches Gemini de l'exposition Lego du château de Blandy (10-11/10 : « LEGO Puissance Brick », « LEGO® au Château de Blandy », « LEGO® Médiéval & Fantaisie ») ne partageaient que « lego », 4 lettres, sous le seuil de 6 : jamais soumises au juge. Mesuré sur `data.json` : 47 paires candidates → 54 (les 2 Lego et 5 autour du festival « Jazz au Théâtre ») ; un premier essai sans les deux garde-fous en ajoutait 24, dont « Marie Puybaraud » contre toutes les fiches Marie-Antoinette. Le juge décide toujours. (3) Demande du chef de projet. (4) « 10/10 : 19h00 ; 11/10 : 17h00 » s'affichait « 10h19–10h17 » : « : » entouré d'espaces était pris pour un séparateur heure-minutes. Les horaires sont découpés sur « ; » (format demandé par le pipeline) et chaque jour garde sa plage ; 9 horaires sur 154 changent d'affichage, tous corrigés |
| 2026-10-05 | **Monétisation, phase 1 : affiliation par offres partenaires** (item 83, §3.AA). Un bouton « Réserver » **à côté** du lien de l'organisateur, jamais à sa place ; champ `booking` dérivé de `affiliates.json` à chaque écriture ; **jamais sur une fiche Gemini seule** ; l'offre doit correspondre au lieu **et** au tarif ; « lien partenaire » affiché, `rel="sponsored"`, paragraphe « Comment le site est financé » sur `/nos-sources/`. Première offre : billet du château chez Tiqets, livrée **inactive** jusqu'au lien d'affilié | Benchmark du 05/10 : 18 liens sur 362 mènent à une billetterie, aucune n'a de programme (HelloAsso, Mapado) ; marquer les liens existants ne rapporterait rien. Tiqets (8 %) vend le coupe-file du château au prix officiel (17 €) : aucun surcoût pour le visiteur, donc aucune promesse de confiance entamée. Gagner de l'argent sur une date que rien ne confirme irait contre « une date fausse coûte plus cher qu'un événement manquant ». Un concert vendu à part ne doit pas recevoir un billet d'entrée : d'où la condition sur le tarif. Écartés : comparateurs de revente, lien d'affilié à la place du lien de l'organisateur |
| 2026-10-05 | **Ordre de travail de la monétisation** (§9, A2) : inscriptions (83-0) → activer le château (83b) → bloc « Visiter » avant le 17/10 (83c) → sonde puis intégration du flux France Billet (83d, 83e) → étude des revenus hors affiliation (84) → bilan à deux mois (83f) → hébergement en dernier (83g) | D'abord ce qui débloque, puis ce qui rapporte vite pour peu de code, puis ce qui demande une mesure avant d'être construit. Une offre de monument ne dépend d'aucune date, donc d'aucune donnée Gemini : c'est le revenu le plus sûr, et la Toussaint amène des visiteurs. La couverture locale de France Billet est inconnue : sonder avant d'intégrer. Booking.com rapporte peu (4 %, suivi de session) et sort du cœur « sorties » |
| 2026-10-07 | **Search Console, « Page alternative avec balise canonique correcte » (76), 404 (3), « noindex » (1) : voulus, sauf un point.** (1) `/?lang=en` **retiré du sitemap**, et les `hreflang` retirés de l'accueil et du sitemap : la page déclare `/` comme canonique, le sitemap demandait donc d'indexer une page qui s'en remet à une autre (l'e-mail « pages in a sitemap »), et Google ignore un `hreflang` vers une page canonicalisée ailleurs. (2) **`rel="nofollow"` sur « Voir sur la carte »** (`/?event=`, `/?ville=`) et sur « Intégrer l'agenda » (`/widget/integrer/?ville=`) : ~400 liens internes vers des copies de l'accueil, source des 76 « alternatives ». Le lien du widget chez les partenaires reste suivi (c'est un lien entrant). Les 404 sont les fiches d'événements terminés, le « noindex » une ancienne adresse de fiche redirigée. | L'exclusion de ces adresses est le comportement voulu : les « valider » dans la Search Console échouerait. Pas de `Disallow` dans `robots.txt` : Google pourrait indexer une adresse bloquée sans en lire la canonique. Le `nofollow` libère du temps d'exploration pour les 58 fiches « détectées, non indexées ». Les titres et descriptions des fiches ne changent pas : la mesure de l'item 80 n'est pas faussée |
| 2026-10-07 | **Mention d'affiliation discrète en pied de page, sur tout le site** : « Certains liens sont des liens partenaires : nous pouvons percevoir une commission, sans surcoût pour vous. » (accueil et pages générées, FR/EN). Inscription Tiqets le 07/10 (83-0) | Demande du chef de projet. Affichée en permanence, avant même la première offre active : la transparence précède le premier lien, et « pouvons » reste vrai sans offre. La mention de chaque bouton et le paragraphe de `/nos-sources/` (seulement quand une offre est active) restent |
| 2026-10-07 | **Offre Tiqets du château activée** (83b) : lien d'affilié avec la campagne `fontainebleaulive-chateau`, coupe-file toujours à 17 € = prix officiel (« même prix » maintenu), 4 fiches (deux expositions Marie-Antoinette, Le panache des Lumières, promenades musicales). Appliqué sans scan (`affiliates.js --write`, `generatedAt` inchangé) | Premier lien rémunéré du site. Une campagne par offre permet de lire le bilan 83f (vers le 07/12) offre par offre dans le tableau de bord Tiqets, en plus des `booking-click` de GoatCounter |
| 2026-10-07 | **Bloc « À visiter » (83c)** : billet d'entrée chez Tiqets du château de Fontainebleau et de Vaux-le-Vicomte, sur la page de la commune, `/ce-week-end/` et les pages de vacances, seulement les jours d'ouverture ; fermetures exceptionnelles signalées (Vaux, samedi 10/10). Nouvelle entrée `places` dans `affiliates.json`, rendue par `generate-pages.js` seul | Les trois événements de Vaux sont Gemini seul : une offre liée aux fiches n'y aurait rien mis. Un monument ne dépend d'aucune date annoncée, c'est donc le revenu qui ne risque pas une date fausse ; ce qui doit rester vrai, ce sont la saison et les fermetures, relevées sur le site officiel. Prix de Vaux non affiché tant qu'il n'est pas comparé au tarif officiel. Une campagne Tiqets par lieu pour le bilan 83f |
| 2026-10-07 | **Exception à la règle « jamais sur une fiche Gemini seule » pour Vaux-le-Vicomte** (`officialHosts`, §3.AA) : une fiche Gemini compte comme confirmée si son lien est une page d'événement du site officiel du château, vérifiée en ligne. Bouton Tiqets 18 € sur les vacances de la Toussaint à Vaux (lien corrigé dans `overrides.json`, effectif au prochain scan), **pas** sur le Grand Noël. `ACT_020` masqué (doublon du Grand Noël) | Décision du chef de projet : le château publie son propre agenda, et vendre son billet dans le bloc « À visiter » mais pas sur ses événements n'avait pas de sens. Garde-fous : page d'événement seulement (une page d'accueil laisserait « Dates à confirmer » à côté du bouton), lien vivant, et le tarif doit être celui du billet vendu — le Grand Noël a sa billetterie à part et le billet Tiqets n'y donne pas accès. À ne pas étendre sans un site officiel qui publie son agenda |
| 2026-10-07 | **Étude des revenus hors affiliation (item 84, §3.AB) : ne rien vendre au trafic actuel.** Ordre proposé : mesure sur les pages générées (84a), widget premium dès qu'un site utilise le gratuit, mise en avant vers ~5 000 visites/mois. Règle proposée, **à trancher par le chef de projet** : rien de payant ne contient de donnée Gemini seule | À ~1 500 visites/mois, un emplacement vaut quelques euros par semaine et la prospection coûte plus ; le widget premium ne dépend pas du trafic et, limité aux sources lues (69 %), échappe à l'interdiction de revendre les résultats grounded (§3.G) |
| 2026-10-07 | **GoatCounter sur les pages générées (84a)** : vues de toutes les pages indexables, clics `event-click`, `booking-click` (id d'événement, comme l'accueil) et `visit-click` (id du lieu). Code relu dans `ANALYTICS.code` d'`index.html` ; rien sur les pages noindex (redirections, `/publier/`) ni dans le widget | Le trafic arrive sur les fiches et `/ce-week-end/`, que rien ne mesurait : ni 80, 82 et 83f, ni une vente de visibilité n'avaient de chiffre. Un seul interrupteur, pour qu'éteindre la mesure sur l'accueil l'éteigne partout. Sans cookie, donc sans bandeau (décision du 21/09) |
| 2026-10-07 | **Compte éditeur Awin validé, identifiant `3117734`** (83-0) | Débloque les candidatures Fnac Spectacles / France Billet et Ticketmaster, puis la sonde du flux (83d). L'identifiant est noté dans le doc : il est public dans chaque lien d'affilié, contrairement à la clé du flux |
| 2026-10-07 | **Awin France : candidature Fnac Spectacles (= France Billet) ; Ticketmaster, Ceetiz, Funbooker, Smartbox et Wonderbox absents** (83-0). Cdiscount Billetterie à tenter après vérification ; billetterie d'activités mise au backlog (item 85) | Le benchmark du 05/10 plaçait Ticketmaster sur Awin : faux pour la France à ce jour. Cdiscount Billetterie n'est utile que s'il ne revend pas le catalogue de France Billet et ne fait pas de revente entre particuliers |
| 2026-10-07 | **`EVT_e052764d87` masqué** (overrides.json) : exposition Lacroix « Marie-Antoinette… » en double sur l'accueil. Gardé : `EVT_cd4a6118fa`, confirmé par le site du château et porteur du bouton Tiqets | Signalé par le chef de projet. La déduplication ne pouvait pas le voir : dates de début différentes (05/06 chez Gemini, 19/09 sur le site du château), et un titre long n'est pas contenu dans l'autre mot pour mot. Effectif au prochain scan |
| 2026-10-08 | **Le `<h1>` de l'accueil devient la question « Que faire autour de Fontainebleau ? »**, la marque « Fontainebleau Live » passe en `<p>`. Aucun changement visuel : les classes `.kicker` et `.wordmark` portent le style | La requête visée (« que faire à Fontainebleau », position 46-87 fin septembre, item 76) était déjà dans le `<title>` et la meta description, mais le `<h1>` ne disait que la marque. Le titre principal doit répondre à ce que l'on cherche ; la marque reste au même endroit, à la même taille |
| 2026-10-08 | **Accueil : 6 suggestions en HTML brut et un court texte sur les environs, sous la carte et le bouton d'abonnement** (item 86, §3.X). Seul bloc généré d'`index.html`, entre deux marqueurs ; `index.html` rejoint la liste `git add` du workflow | Tout le reste de l'accueil est dessiné en JavaScript : un robot n'y trouvait aucun événement ni aucun lien vers une fiche, alors que c'est la page la plus forte du site. Sélection par la règle écrite d'« À ne pas manquer » (jamais Gemini seul), pas un tirage. Le texte répond à l'intention « visite » de la requête « que faire à Fontainebleau » (château, forêt, escalade), que l'agenda seul ne couvre pas. Placés en bas et en petit, à la demande du chef de projet : des suggestions, pas une seconde liste |
| 2026-10-11 | **Six communes ont quelques lignes de présentation** (« … en quelques mots », sous la liste, `CITY_ABOUT`) : Barbizon, Moret, Samois, Thomery, Nemours, Avon | Sur « que faire à Barbizon », la concurrence est bien plus faible que sur Fontainebleau, mais une page qui n'est qu'une liste ne dit rien de la commune. Texte rédigé par nous et relu par le chef de projet : patrimoine et paysage seulement, rien qui dépende d'un scan. Placé sous la liste, comme le texte de l'accueil (08/10) : le visiteur vient pour les sorties. Le musée du sucre d'orge est dit « selon les saisons » faute de certitude sur ses horaires |
| 2026-10-11 | **Pages commune de moins de 5 événements : bloc « Autour de … »** (3 communes voisines à moins de 8 km, 2 sorties chacune, lien vers leur page) | 22 pages sur 33 n'avaient qu'un à quatre événements : maigres pour Google. Le `noindex` sous un seuil basculerait à chaque scan. Le bloc ajoute de vrais événements et des liens internes sans texte écrit à la main. Seuil 8 km : à 5 km, Bourron-Marlotte ou Blandy n'avaient qu'un voisin |
| 2026-10-11 | **`/que-faire/` devient le hub « par commune »** : `<h1>` « Les sorties commune par commune autour de Fontainebleau », titre « Sorties par commune autour de Fontainebleau : Barbizon, Samois, Moret… », intro avec un lien vers l'accueil (« l'agenda complet de Fontainebleau et ses environs ») ; fil d'Ariane « Communes » au lieu de « Que faire autour de Fontainebleau » sur `/ce-week-end/`, `/aujourdhui/`, `/sorties/` | Cannibalisation créée le 08/10 : le `<h1>` de l'accueil était devenu mot pour mot celui de `/que-faire/`, et Google a classé `/que-faire/` (~65e) à la place de l'accueil sur la requête générique. Une intention par page. Rien de perdu à ce jour : l'accueil était déjà 46-87e, et ses clics viennent de la marque (« fontainebleau live », 22 sur 29, GSC 11/10). Écartés le même jour, sur avis extérieur : une liste de ~20 événements sur l'accueil (contraire à la décision du 08/10 ; mesurer d'abord l'item 86), et le `noindex` des communes sous 3 événements (21 sur 37 ; la page basculerait à chaque scan, voir item 87). **Pas touché** : `/que-faire/fontainebleau/` (« Que faire à Fontainebleau ? »), autre doublon de l'accueil, laissé tant que la Search Console ne dit pas laquelle des deux rapporte |
| 2026-10-12 | **Reconstruction de nuit des pages (`pages.yml`, 23:17 UTC) et bascule côté navigateur de `/ce-week-end/` (item 88)** : la page bâtie le dimanche porte le week-end suivant ; lue après ce dimanche (date de Paris du téléphone), elle masque le week-end passé et montre le suivant. Pas de bandeau « pas encore à jour » (choix du chef de projet) | Lundi midi, la page montrait encore le dimanche : le cron de 06:00 UTC est lancé par GitHub avec 6 à 7 h de retard (05-11/10 : 11:50-13:29 UTC), et la page ne change qu'à ce run. Le workflow de nuit ne fait que `generate-pages.js` (aucun coût Gemini), même groupe de concurrence que la collecte ; 23:17 UTC tombe après minuit à Paris été comme hiver, minute décalée car les crons à l'heure pile sont les plus retardés. La bascule navigateur couvre le retard restant et un run de nuit manqué |
| 2026-10-12 | **Juge des doublons (§3.W2) : deux communes peuvent être le même événement** — paire soumise si même page (`pageKey()`, jamais une page d'accueil) ou si les mots distinctifs de l'un contiennent ceux de l'autre ; le prompt dit que deux communes seules ne suffisent pas à répondre « non » | Doublons visibles sur `/ce-week-end/` du 17-18/10 (Balade du Goût, Nordique Bellifontaine) : une source range l'événement sous Fontainebleau, une autre sous le village. Pas de règle déterministe « même URL » : une page d'agenda partagée (aaff.fr/agenda/) aurait fusionné deux sorties du même jour ; le juge garde le « dans le doute, non ». 15 paires de plus, une fois (cache) |
| 2026-10-12 | **10 spectacles du Théâtre municipal masqués, contrôle manuel du flux de la Ville tous les 15 jours** (`scripts/check-city-feed.js`, item 89) | Les 14 fiches Gemini liées à l'accueil de fontainebleau.fr ne venaient pas du site de la Ville : Gemini avait mis l'accueil faute de mieux. Le flux, lisible depuis une connexion domestique, publie toute la saison du théâtre ; 10 spectacles n'y sont pas, dont deux soirs où la Ville annonce autre chose. On ne contourne pas le blocage de GitHub (§3.Z2) : le contrôle reste manuel, en lecture seule, et ne tourne jamais dans un workflow |
| 2026-10-12 | **Plus aucun paramètre d'échantillonnage envoyé à Gemini** : `temperature` retiré des quatre appels (scans, traduction, juge des doublons, lecture des sites). Aucun `thinkingBudget` ni `thinkingLevel` non plus : le modèle garde sa réflexion par défaut | Avis Google AI Studio du 12/10 : depuis Gemini 3.6 Flash, `temperature`/`top_p`/`top_k` sont forcés à leur valeur par défaut (nos réglages n'avaient déjà plus d'effet) et les prochains modèles répondront 400 s'ils sont présents ; `thinking_budget` aussi. Le `thinkingBudget` avait déjà quitté le code le 18/09 et le `thinkingLevel` le 04/10. Si on fixe un jour la réflexion, c'est `thinkingLevel` ("minimal" à "high"), jamais `thinkingBudget`. Migration vers l'Interactions API non faite : `generateContent` reste supporté |
| 2026-10-12 | **Fnac Spectacles FR accepté sur Awin : 0,30 à 0,50 € par billet selon la catégorie** (83-0). Le flux sert d'abord de **source légitime** (item 72) ; les boutons « Réserver » Fnac sont un bonus, pas l'objectif. Les conditions du programme sont lues avant toute diffusion. TVA intracommunautaire saisie chez Awin et Tiqets | À ce taux, la Fnac rapporte comme Ticketmaster (0,32 €), que §3.AB jugeait sans effet : une dizaine de billets par mois ne fait pas un euro de plus. Un flux de dates vendues par la billetterie de la salle, en revanche, confirme des spectacles sans grounding. 83d reste une sonde : on mesure la couverture locale avant de coder l'intégration |
| 2026-10-12 | **Vaux-le-Vicomte, Toussaint : le prix de la fiche nomme le billet principal à 18 €** (`overrides.json`, `EVT_8068526141`), ce qui lui donne le bouton Tiqets. Les animations à réserver (exploration à la lampe torche, billet à part ; Carnaval des animaux, 23,50 €, 4-6 ans) restent sans bouton, citées dans le prix | Relevé du chef de projet sur vaux-le-vicomte.com : les autres animations sont incluses dans l'entrée à 18 €. La fiche Gemini affichait « 17 € à 22 € » : sans le mot « 18 », l'offre ne s'appliquait pas, malgré le lien corrigé le 07/10. On ne vend que le billet qui fait vraiment entrer : celui de la visite, pas une animation au créneau limité. Bouton visible au prochain scan (`affiliates.js --write` ne rejoue pas les corrections) |
| 2026-10-12 | **Sonde du flux Fnac Spectacles (83d), premier relevé** (`scripts/probe-francebillet.js`, lecture seule) : flux national de 111 425 produits (524 Mo décompressé, lu en flux). Dans la zone, **67 dates, toutes dans l'agglomération de Melun** (L'Escale, Espace Pierre Bachelet - La Cartonnerie, Espace Nino Ferrer, Le Mas, La Ferme des Jeux, Le Chaudron), dont **21 dans la fenêtre** de 3 mois ; **18 absentes du site**, 3 qui confirment des fiches Gemini seules (Coup de Bluff au Cabaret, Clément Blouin, Mulan, qui pointent vers l'accueil de ville-melun.fr). Rien à Fontainebleau même, sauf le billet d'entrée du château (17 €) et celui de Vaux (18 €) | Le flux couvre les grandes salles de l'agglomération de Melun, que les autres sources voient mal (4 fiches publiées dans ces salles, toutes Gemini seules), et rien des petites salles de Fontainebleau (le Théâtre municipal vend chez Mapado). Les billets des châteaux restent chez Tiqets : même prix, 8 % contre 0,30-0,50 € par billet. Forme du flux : `event_location_city` toujours vide, la commune est dans `venue_address` ; colonnes préfixées `Tickets:` ; une ligne par date. La règle de correspondance de `compare-sources.js` manque les titres d'un seul mot court (« Mulan ») : 83e devra tenir compte de la salle |
| 2026-10-12 | **Fnac Spectacles devient la cinquième source publiée, avec un bouton « Billets »** (83e, §3.AA) : `scripts/francebillet.js`, `source: "francebillet"`, lien d'affilié `ticketUrl` rangé sur chaque date vendue, bouton dérivé de l'entrée `feeds` d'`affiliates.json`. Secret `AWIN_FEED_URL` dans `daily-check.yml`. Décidé par le chef de projet au vu de la sonde (« un trou dans notre listing ») | Les grandes salles de l'agglomération de Melun manquaient presque entièrement (4 fiches, toutes Gemini seul) ; la billetterie qui vend la date est une source plus sûre que la recherche web. Le lien de la fiche reste la page Fnac en clair (d'où vient l'information) ; seul le bouton porte l'affiliation, marqué « lien partenaire ». Quand les deux mèneraient à la même page, un seul est montré. Un `ticketUrl` n'est accepté que de ce flux et au format Awin exact : aucune sortie du modèle ne peut devenir un lien rémunéré. Les fiches Fnac ne sont jamais mises en avant (lien non vérifiable, pages fermées aux robots) |
| 2026-10-12 | **Rapport « Titres proches le même jour » : seulement les paires encore publiées** (fin de l'étape 6). Premier scan avec la Fnac relu : 3 doublons masqués (Balade du Goût ×2, Nordique Bellifontaine placée à tort à Montigny), Village de Noël rendu à Saint-Pierre-lès-Nemours | La liste était calculée avant le juge des doublons et les corrections : sur 20 paires, plusieurs venaient d'être fusionnées (Jardin des Noues, Trois-Pignons), et le rapport annonçait des doublons qui n'existaient plus en noyant les vrais. « 4211 km » le 14/11 (Théâtre de Fontainebleau) et le 19/11 (Vaux-le-Pénil, Fnac) sont deux dates de tournée, pas un doublon |
| 2026-10-12 | **Halloween (81) : la détection reste sur le seul mot « halloween » dans le titre, mesure faite** | Fiches jusqu'au 08/11 relues avec frisson, sorcière, citrouille, fantôme, monstre, épouvante, horreur, hantée, bonbons, déguisement… dans le titre **et** la description : rien de plus que les 8 fiches déjà sur la page, toutes titrées « Halloween ». Chercher aussi dans les descriptions n'ajouterait qu'une fiche, « Blandy des Légendes », dont la description dit « ateliers d'Halloween » alors que le château n'emploie le mot sur aucune de ses deux pages (il dit « vacances de la Toussaint », comme pour sa murder party) : un faux positif, issu de la rédaction de la description. Les animations de la Toussaint figurent déjà sur `/sorties/vacances-toussaint/`, liée depuis la page Halloween |
| 2026-10-12 | **Item 89 : le rapport compte les fiches « dates à vérifier » non revues depuis 14 jours** (`riskStaleDays`, `RISK_STALE_DAYS`), en observation seulement : rien n'est retiré | La règle proposée (retirer une fiche 79b qu'aucun scan n'a revue depuis 14 jours) se juge sur une liste, pas sur une intuition. Relevé du 12/10 : 19 sur 60, dont deux spectacles que le flux de la Ville confirme, preuve qu'une absence de mention par Gemini n'est pas une fausse date |
| 2026-10-12 | **Item 31 : cache des liens morts** (`dead-urls.json`, généré et commité par `daily-check.yml`). Un lien qui a répondu 404/410, ou dont le domaine n'existe pas, est noté avec sa date ; reproposé par un scan dans les 14 jours (`DEAD_URL_TTL_DAYS`), l'événement est écarté sans requête, exactement comme si le lien venait d'être vérifié. Les liens de redirection de Google ne sont jamais notés (temporaires). Le rapport compte les liens écartés depuis le cache | Moins de requêtes vers des sites qui nous ont déjà répondu « introuvable », et un scan un peu plus court. **Durée courte exprès** : une adresse morte peut être publiée plus tard (page d'un événement créée après l'annonce) ; au-delà de 14 jours, on revérifie |
| 2026-10-12 | **Item 39 : coût Gemini estimé dans le rapport de chaque scan** (`runCost()`, table `PRICING` de `fetch-events.js` = tarifs du §3.G relevés le 20/09). Toutes les étapes qui appellent Gemini : scans (recherche + mise en forme), lecture des sites, fiches complétées, juge des doublons, traduction. **La réflexion compte comme sortie** : c'est ainsi qu'elle est facturée, et `enrich()`, le juge et la traduction ne la comptaient pas. Recherches Google projetées sur ~10 scans par mois face aux 5 000 gratuites | Le modèle se choisit avant le doublement des prix du 1er janvier 2027, et il faut pour cela des chiffres mesurés, pas l'estimation de septembre. Les essais ratés (nouvelles tentatives) ne sont pas comptés : l'estimation est un plancher. Un autre `GEMINI_MODEL` est signalé comme estimation fausse plutôt que chiffré au mauvais tarif |
| 2026-10-12 | **Item 90, suite : Héricy, Bourron-Marlotte et Milly-la-Forêt lus directement** (`sources.json`). **Héricy par son export iCalendar** : dates exactes sans modèle. Le lecteur `ics` gagne deux choses, seulement pour un flux qui en a besoin : `link` (une ancre par événement sur la page d'agenda quand le flux n'a pas de lien, comme `ccmsl`) et, pour un flux sans catégorie, un texte pour enrich() (titre, heure, lieu, description débarrassée du HTML) ; la description brute d'un tel flux n'est jamais publiée (celle d'Héricy est une affiche en image). Grand Parquet, qui a sa catégorie, est lu comme avant. **Bourron-Marlotte et Milly** : lecteur `page` + `follow` | Les trois mairies suivantes de la liste du scan villages. Exclusions par titre, même règle que `ccmsl` : rendez-vous administratifs (conseil municipal, commémorations, don du sang, café du maire), sorties du service jeunesse hors de la commune (zoo, Nigloland), groupes de parole (cafés des aidants, café poussette) et avis municipaux (travaux, coupures). Relevé du 12/10, sans Gemini : Héricy 11 sorties (4 écartées), Bourron 9 à venir, Milly 14 articles à venir |
| 2026-10-12 | **Item 90 : les agendas des mairies du Châtelet-en-Brie et de Saint-Mammès lus directement** (`sources.json`, lecteur `page`, sans grounding) | Les deux mairies les plus productives du scan villages (4 et 3 trouvailles le 11/10), qui ne publie jamais seul : leurs événements arrivent désormais par une source légitime. `robots.txt` vérifiés (rien d'interdit). Le Châtelet demande 15 s entre deux requêtes, ce que le lecteur ne sait pas faire : on n'y lit qu'une page, qui porte tout. Saint-Mammès : la liste, puis chaque article (7 le 12/10) ; le motif `follow` écarte les rubriques du site, `exclude` les annonces municipales (balayeuse, collecte). Testé sans Gemini (pas de clé en local) : le premier scan dira ce que l'extraction en tire |
| 2026-10-12 | **Invitations Awin GoWithGuide et Brickzonehub refusées, sans réponse** (section E) ; **suivi GetYourGuide** ajouté pour 83c et 85 (section C) | Aucune des deux ne vend quelque chose dans la zone à un lieu et un prix vérifiables (§3.AA) : guides privés sans offre à Fontainebleau, vitrines pour LEGO. Messages automatiques envoyés en masse. GetYourGuide reste le seul programme qui couvrirait Blandy, Courances et les activités de 85 |
| 2026-10-28 | **Faux événement publié, puis domaines refusés (item 92)** : « Les Feux de Courances » (17/10), fiche Gemini seule publiée du 12 au 18/10, renvoyait vers `feuxdecourances.com` — billetterie d'un faux festival (domaine créé le 10/07/2026, SIRET factice, contact Gmail, paiement « communiqué par courriel »), démenti par le Domaine via le formulaire le 27/10. Liste `BLOCKED_HOSTS` dans `fetch-events.js` : refus `blocked_host` à la validation (fiches neuves **et** déjà stockées) et après résolution d'une redirection Google dans `verifyUrls()`. Id masqué aussi dans `overrides.json`. Même jour : 4 des 5 fiches Gemini des visites de Courances masquées, `EVT_7248f9339d` gardée (jours et tarifs conformes au site du Domaine) | Un masquage par id n'arrête qu'une fiche ; Gemini peut reproposer la même page sous un autre titre, donc un autre id. Liste dans le code, comme `EXCLUDED_COMMUNES` : une entrée par arnaque avérée, avec sa raison en commentaire. **Ce que la fiche a contourné** : la règle 79b ne signale que les liens vers une page d'accueil ; un faux site dédié à l'événement a l'air plus fiable qu'un vrai site municipal. Piste à décider (92) : âge du domaine (RDAP) pour une fiche Gemini seule |
| 2026-10-28 | **Robot local pour l'agenda de la Ville (item 101, mise en œuvre)** : script Node lancé par une tâche planifiée Windows, clone dédié, copie JSON commitée, repli du lecteur `city-rss` limité à 35 jours. Pas d'agent Claude | Le chef de projet ne veut aucun geste manuel. Lire un flux et pousser un fichier est mécanique : un script sans modèle est gratuit, déterministe et plus sûr qu'un agent. Clone dédié : jamais de conflit avec la copie de travail. 35 jours : deux cycles de 15 jours de marge, pas au-delà, pour ne pas publier des annulations. Tâche quotidienne + garde de 14 jours plutôt qu'un déclencheur tous les 15 jours : un PC éteint le jour J rattrape le lendemain |
| 2026-10-28 | **Agenda de la Ville lu depuis le poste du chef de projet (item 101)** — décision du chef de projet, qui revient sur « pas de contournement » du 24/09 (§3.Z2) | Mesure de l'item 95 : 16 des 22 événements absents par rapport à fontyblog sont dans le flux de la Ville. Le flux est public et publié pour être repris ; le blocage vise les adresses des hébergeurs, pas les lecteurs. Garde-fous : robot identifié sous son nom, une lecture par mois au plus, lien vers chaque fiche de fontainebleau.fr, demande d'exception maintenue (72c) |
| 2026-10-28 | **Doublons restants (item 94)** : (A) `fetch-events.js`, après le juge : une fiche — toute source, neuve ou stockée — dont les dates tombent dans une période liée à **la même page** (`pageKey()`), titre en correspondance **stricte**, est rangée dans la période (`enrichFrom`, dates de la période intactes), ligne « 📎 » du rapport. (B) `dedupe-judge.js` : une période et un jour qu'elle contient deviennent une paire candidate. (C) Paire Gemini seul / source vérifiée **dans la même commune** : le prompt dit « dans le doute, true », la fiche vérifiée l'emporte (`preferred()`) et garde ses dates ; les « false » déjà en cache pour ces paires sont redemandés une fois (`v: 2`). À la fusion d'une période et d'un jour de même confiance, la période est gardée (`mergeInto()` aurait recopié la date de fin du jour) | Relevé du 28/10 : ~20 doublons en 5 familles. La règle « Sauvages ! » ne rangeait que les fiches **neuves** des **sites** ; l'École militaire (période dont les horaires listent chaque samedi + 4 samedis) faisait 5 cartes. Correspondance stricte seulement : « Cycle de conférences Marie-Antoinette » partage la page d'une série de visites de 3 mois et y aurait perdu ses dates. Asymétrie voulue par le chef de projet : fusionner à tort ne perd qu'une fiche Gemini, la moins fiable. Même commune exigée : le « Halloween » générique d'un village aurait avalé les soirées d'autres communes. Une fiche vérifiée ne prend jamais les dates de Gemini (règle de §3.Z2 étendue au juge) |
| 2026-10-28 | **Fiches « dates à vérifier » non revues (règle de 89) : pas de retrait automatique** ; relecture à la main tous les 15 jours, avec le contrôle de la Ville | Sur les 24 fiches concernées le 28/10, plusieurs sont vraies (Fantasmagloria confirmée par la Ville, Pablo Mira, cross de Nemours) : la règle aurait retiré des événements justes. La copie du flux de la Ville (101) reconfirme désormais celles de Fontainebleau. Choix du chef de projet |
| 2026-10-28 | **Lien de soutien (item 99) préparé, inactif** : `SUPPORT` dans `generate-pages.js`, affiché sur `/nos-sources/` (« Comment le site est financé ») dès que `url` est rempli. Texte : « au moins 400 € par an en frais directs (recherche par IA, nom de domaine, outils de développement), sans compter le temps passé ni le matériel » | Le coût affiché doit rester vrai (§5 appliqué à nos propres chiffres) : un plancher de frais directs, pas un total qui compterait bureau, chauffage ou temps — réels (chef de projet, 28/10) mais impossibles à chiffrer publiquement. « Soutenir » et non « don » : l'éditeur est une entreprise, aucun reçu fiscal. Un simple lien, sans widget tiers (décision du 21/09) ; seulement sur `/nos-sources/` pour commencer |
| 2026-10-28 | **Mesure pour monétiser (item 98) : plus tard, avec un bandeau de cookies, après 5 000 visites/mois** | Choix du chef de projet. Rien à mesurer de plus tant que le trafic (3 589 visites/mois) ne justifie aucune offre payante ; la décision du 21/09 (aucun cookie) tiendra jusque-là. L'ajout d'une mesure avec cookies devra mettre à jour la page de confidentialité le même jour (item 93) |
| 2026-10-28 | **Coût Gemini (item 39) : scan villages un scan sur deux, réflexion basse hors recherche.** (1) Le scan `villages` ne tourne que si le précédent a 5 jours ou plus (`villagesScanAt` dans `data.json`, `VILLAGES_EVERY_DAYS`) ; ligne « ⏭️ » dans le tableau du rapport. (2) `thinkingConfig: { thinkingLevel: 'low' }` sur la mise en forme des scans, la lecture des sites et les fiches complétées, le juge des doublons et la traduction ; **pas sur l'étape de recherche** | Facture d'octobre : 13,19 €, ~1,1 € par scan, **la sortie fait 88 % du coût** et la réflexion est facturée comme sortie ; aucun appel ne la réglait (retirée le 04/10, puis le 12/10, à cause de la recherche). Le scan villages coûte 31 % d'un run pour ne rien publier (`confirmOnly`) : un tous les ~6 jours garde ses reconfirmations sous les 10 jours de `staleAfterDays`. La recherche garde sa réflexion par défaut : un niveau bas ne l'avait pas fait chercher (04/10). Au 1er janvier (prix doublés), ~25-30 €/mois sans ces mesures. Choix du chef de projet ; suppression du scan villages écartée (reconfirmations et trouvailles de l'item 90) |
| 2026-10-28 | **Trafic relevé (item 97) : 3 589 visites du 28/09 au 28/10, seuil de 5 000 pas atteint — rien de payant hors affiliation pour l'instant (§3.AB inchangé)** | 1 430 visites la dernière semaine, mais c'est Halloween et la Toussaint : on juge sur novembre, pas sur un pic. 518 clics vers les organisateurs contre 11 sur « Réserver » : le site sert d'abord à envoyer vers l'organisateur, et l'affiliation reste marginale (0-5 €/mois, comme estimé). Nouveau : chatgpt.com amène 9 % des visites ; Facebook, rien |
| 2026-10-28 | **Accueil : la langue du navigateur n'est plus lue (item 96)** : `initialLang()` = `?lang=` → choix enregistré → français. Revient sur la décision du 21/09 | Relevé Search Console du 28/10 : Google affichait le titre anglais de l'accueil (« What's on in Fontainebleau? »), Googlebot rendant la page en en-US — il indexait donc l'accueil en anglais, alors que la requête visée est « que faire à Fontainebleau ». Même règle que les pages générées depuis le 04/10. Le visiteur anglophone (INSEAD) clique une fois sur EN, et son choix est retenu ; le partage en anglais garde `?lang=en`. Décision du chef de projet, préférée à une pastille « Read in English » pour les navigateurs non francophones |
| 2026-10-28 | **Mentions légales et confidentialité (item 93)** : page `/mentions-legales/` écrite à la main (éditeur Hugues Ricour, EI Helioso ; hébergeur GitHub Pages), sans aucun script ; lien « © 2026 Fontainebleau Live · Mentions légales » dans tous les pieds de page. Confidentialité : aucun compte, aucune publicité, aucun cookie ; GoatCounter ; formulaire Google ; tiers nommés (GitHub Pages, tuiles OpenStreetMap, partenaires après le clic) ; langue et cache hors ligne restent sur l'appareil. **Pas de CGU** | Obligation LCEN (art. 6-III) pour un éditeur professionnel, renforcée par les revenus d'affiliation. Les tuiles OpenStreetMap transmettent l'IP du visiteur : à dire, même si la décision du 21/09 les garde. Pas de GoatCounter sur la page : rien à y mesurer, et une page de confidentialité sans tiers est plus simple à garder vraie. CGU non obligatoires ; leur seul contenu utile (fiabilité, affiliation) est sur la page |
| 2026-10-28 | **Âge du domaine des liens (item 92b)** : `scripts/domain-age.js`, après la vérification des liens (une redirection Google est alors résolue). Une fiche sans `source` (Gemini seul) dont le domaine enregistrable a moins de 120 jours reçoit `drop = 'young_domain'` : non publiée, listée dans le rapport, publiée d'elle-même quand une autre source la confirme. Dates de création lues par RDAP (fichier d'amorçage IANA → registre du TLD), cache `domain-age-cache.json` à vie, échec retenté après 7 jours, jamais bloquant. **`fontainebleaulive.fr` ajouté à `BLOCKED_HOSTS`** | Le trou de l'item 92 : 79b ne voit que les liens vers une page d'accueil. **Ne pas publier plutôt que signaler** (chef de projet) : une fausse billetterie signalée reste un lien cliquable vers une arnaque. Seuil de 4 mois (chef de projet) : le faux site avait 94 jours. Domaine enregistrable sans la Public Suffix List (zéro dépendance) : liste courte des suffixes de second niveau utiles (`gouv.fr`, `asso.fr`…). L'essai a trouvé une fiche Gemini dont le seul lien était notre accueil : une source qui se cite elle-même n'est pas une preuve, et la règle d'âge cessera de la voir en janvier — d'où le blocage permanent |
| 2026-11-01 | **Seuil de 5 000 visites/mois dépassé en octobre : la monétisation hors affiliation est ouverte** (chef de projet). Rouvre la mise en avant (§3.AB, option 1), la mesure avec bandeau de cookies (item 98) et le paiement des fiches (99/104) | Halloween et le week-end de la Toussaint ont porté le mois au-delà de 5 000 (chiffre exact à relever dans GoatCounter, item 97). La règle « deux mois de suite » du 28/10 est levée par le chef de projet : novembre reste à relever pour savoir si le niveau tient hors saison, mais on n'attend plus pour construire |
| 2026-11-01 | **Fiches balades : prix libre sans verrou** (items 99, 104, 105 ; chef de projet). Une page indexable par fiche (`/balades/…`) avec le texte complet des étapes en HTML ; « Télécharger la fiche » ouvre un encart « Prix libre — 3 € conseillés » (3 €, 5 €, autre montant ; pack des 3 fiches à 6 € conseillés) et un lien discret « Télécharger sans payer ». Paiement par **Stripe Payment Link** « le client choisit le montant », 2 € minimum, retour vers `/balades/merci/` qui donne le PDF. Le PDF est dans le dépôt, sans verrou. Remplace le bouton « Soutenir » sec de 99 | Benchmarks du 01/11 : en prix libre avec prix suggéré, une part réelle paie (ebook à 5 $ suggérés : 45 % de payeurs, 8,65 $ en moyenne) et convertit bien mieux qu'un prix fixe ; un prix fixe convient aux gros guides (Novo Monde, 15 €, 200 pages), pas à une fiche de 2 pages. Le dépôt est public : un verrou exigerait un hébergement hors du dépôt et ôterait référencement et partage (item 106). Paiement facultatif = soutien, sans CGV de vente ni renonciation au droit de rétractation. Frais Stripe ~1,5 % + 0,25 € : d'où le minimum de 2 € |
| 2026-11-01 | **Les fiches balades mises en avant, et en anglais** (chef de projet : « les liens en bas de page sont trop discrets, il faut les marketer »). Accueil : pastille dorée « Balades en famille » toujours présente dans le bandeau (après les pastilles de saison) ; les liens « Que faire » quittent le pied de page pour une section « Idées de sortie » en pastilles sous les vues ; bloc « Les balades d’un Bellifontain » (trois vignettes) **déplacé dans la liste après le 4ᵉ événement** (resté en bas si la liste est plus courte). Pages générées : le même encart (`guidesPromo()`) sur `/ce-week-end/`, `/aujourdhui/`, les pages de vacances et les communes traversées. Fiches bilingues FR/EN comme `/ce-week-end/` (bloc `en` dans `scripts/balades.js`, traduction de la fiche à pied du 30/10 reprise) ; PDF en français seulement, dit en anglais. Clics : `guide-promo`, `guide-chip` | Sous les vues, après une liste de plusieurs écrans, personne n’atteignait le bloc : le visiteur fait défiler la liste, c’est là qu’il faut être. Le bloc est déplacé, jamais copié, pour ne pas paraître deux fois. Il ne précède pas la carte : la décision du 08/10 (rien ne concurrence la carte) tient. Les fiches sont notre contenu, pas une donnée de l’agenda : la règle « seule la description est traduite » ne les concerne pas |
| 2026-11-01 | **Passer devant fontyblog.fr dans Google : nouvel item 106** | fontyblog est encore classé devant nous sur les requêtes génériques (« que faire à Fontainebleau », position 46-87 fin septembre). C'est le concurrent direct, et le référencement est la source de l'audience que la monétisation suppose |
| 2026-11-02 | **Paiement des fiches balades en ligne (items 99, 104 bis)** : quatre Stripe Payment Links réels (une fiche chacune, plus le pack) dans `PAY`, sur un **compte Stripe distinct « Fontainebleau Live »** de l'entreprise Helioso. Montant suggéré **4 €** (pack : **8 €**, au lieu de 3 € et 6 €), minimum 2 €, maximum 60 €. Stripe Tax et Managed Payments (3,5 %) désactivés ; rien de collecté hors e-mail ; bouton « Payer », jamais « Faire un don ». Stripe nommé le même jour dans `/mentions-legales/` (services tiers, et section « Fiches balades à prix libre ») | Un compte par marque : la page de paiement et le relevé bancaire disent « Fontainebleau Live », pas « Helioso », et les paiements ne se mêlent pas à ceux des autres applications d'Helioso ; même entreprise, mêmes recettes. 4 € plutôt que 3 € (chef de projet) : le montant suggéré est celui que retiennent la plupart des payeurs, la part des frais Stripe baisse (~8 % au lieu de ~10 %), le pack garde un tiers de remise, et le paiement reste facultatif. `SUGGESTED` doit rester égal au montant prérempli de chaque lien |
| 2026-11-03 | **Jeu et carnet de la forêt : « Quel arbre ? »** (chef de projet). Feuilles retenues : chêne, hêtre, châtaignier, et **pin sylvestre** en quatrième (proposé par Claude : avec le chêne, c'est l'arbre le plus présent du massif, et la page du frottage le nommait déjà). **Jeu** : une question de plus par partie (11), un arbre tiré au hasard, placée au hasard, la feuille montrée à la place du « ❓ », trois choix (la réponse et deux autres arbres) ; score et partage sur 11 (`{t}`). **Carnet** : page 9 « Quelle est cette feuille ? » (quatre feuilles à relier à leur nom, à colorier, cadre pour dessiner la sienne), réponse ajoutée à droite du labyrinthe sur la page des réponses ; 13 pages. Dessins : **nos propres SVG** (`public/foret/img/feuilles/`, verts dans le jeu, blancs à colorier dans le carnet), crédités sous le jeu et dans `/mentions-legales/`. Textes dans `LEAVES` de `scripts/foret.js`. **Le soir même, la question est retirée du jeu web** (chef de projet) : le titre disait encore « 10 devinettes » et les trois choix portaient le même 🌳 ; dix devinettes, toutes sur des animaux, c'est plus simple. Elle reste dans le carnet | Les PDF publiés sont ceux du chef de projet (Google Docs en français, Word en anglais) : les refaire par `carnet-pdf.js` aurait effacé ses retouches. La page est donc imprimée seule (`carnet-pdf.js --feuilles`, FR et EN, pied de page de sa version) et **insérée** dans ses PDF par un script de session (PyMuPDF, hors dépôt : zéro dépendance), comme le Word anglais. Pas d'image tierce à créditer ni à licencier. Le pin a des aiguilles, pas des feuilles : c'est l'indice donné aux enfants, et la question la plus facile des quatre |
| 2026-11-03 | **Coût Gemini (item 39) : cache de la lecture des sites, scans Gemini une fois par semaine, modèle moins cher à l'essai pour les appels sans recherche** (chef de projet : « il faut optimiser »). (1) Lecteurs `page` : une page inchangée (empreinte du texte et du prompt sans ses dates) n'est pas renvoyée au modèle pendant 7 jours (`SOURCES_PAGE_CACHE_DAYS`) ; extraction gardée dans `sources-cache.json` (`pages`). (2) Les cinq scans Gemini ne tournent que si les derniers ont 7 jours (`GEMINI_EVERY_DAYS`, `geminiScanAt` dans `data.json`) ; les autres sources gardent le rythme de 3 jours ; **un lancement manuel ne relance plus Gemini**, sauf la case « gemini » du workflow. Seuils de rapport « 🕰️ » et « 🧪 » portés à 15 jours (deux scans Gemini manqués, pas un). `/nos-sources/` : « la recherche web, une fois par semaine ». (3) `GEMINI_LITE_MODEL` pour la mise en forme des scans, les sites et les fiches complétées, **inchangé tant que le workflow « Comparatif des modèles » (`scripts/compare-models.js`, lecture seule) n'a pas montré des dates identiques** ; le juge des doublons et la traduction restent sur Flash. Estimation du rapport : tarif par modèle et par étape, projection mensuelle à deux cadences | Facture Google Cloud du 02/10 au 03/11 : 14,85 € de Gemini API (+382 %), estimation de Google 13,26 €. Détail par SKU (03/11) : sortie 1,50 € pour 453 k tokens, entrée 0,22 € pour 327 k, **recherches gratuites** (« search query gemini 3 free », 120). Le prix des tokens est exactement celui de `PRICING` ; le pic du 31/10 (~1,60 €) était **deux runs** (le scan et un lancement manuel), pas une erreur d'estimation. Scan du 03/11 : 0,54 $ estimés, dont scans Gemini 0,31 $ (57 %) et lecture des sites 0,14 $ (26 %). Estimé ~5,4 $/mois → ~3,6 $ avec (2), moins avec (1) ; avec `gemini-3.1-flash-lite` (0,25 $ / 1,50 $, sans hausse annoncée, contre 0,75 $ / 3,75 $ puis 1,50 $ / 7,50 $ au 1er janvier pour 3.6 Flash) ~1,8 $ (~2,6 $ en 2027). Un scan par semaine **pour tout** a été écarté : les sources gratuites (Ville, office, OpenAgenda, Fnac) font la fraîcheur de `/ce-week-end/`, la page la plus vue |
| 2026-11-03 | **Comparatif des modèles (item 39) : `gemini-3.1-flash-lite` refusé pour les dates ; adopté pour les seules fiches de l'office** (`ENRICH_MODEL` dans `daily-check.yml`, chef de projet) | Workflow du 03/11, mêmes entrées (mise en forme des scans culture et famille, 9 sites, 24 fiches) : 91 dates identiques, **14 différentes**, presque toutes fausses côté Flash-Lite — événements en cours qui commencent le 01/01/2027 (FabLab, exposition Marie-Antoinette, marchés de Moret : masqués jusqu'en janvier), deux visites (25/11, 16/12) fondues en une période, une exposition en double (Bellavène), vraies dates de début remplacées par le jour même. Flash s'est trompé une fois (« 2026-01-02 » sur le site du château, non publié : `ACT_002` est juste). Fiches de l'office, sans date : 1 catégorie différente sur 24, aucun horaire. Gain ~0,40 $/mois (~0,80 $ en 2027). Le juge des doublons et la traduction restent sur Flash. À tester le 11/11 : `gemini-3.5-flash-lite` (0,30 $ / 2,50 $, sans hausse annoncée), seulement s'il ne fait aucune de ces erreurs |
| 2026-11-03 | **Copie du flux de la Ville (101) : pas de tâche planifiée** (chef de projet : « je ne veux pas vraiment de robot »). Claude lance `node scripts/snapshot-city-feed.js` et `check-city-feed.js` dans une séance sur le poste du chef de projet, tous les 15 jours (prochaine le 11/11) | Revient sur le « sans geste manuel » du 28/10. La copie sert 35 jours : un oubli d'une séance ne coupe rien ; celle du 28/10 expire vers le 02/12 |
| 2026-11-02 | **Ordre du 02/11 : contenu et liens entrants avant toute vente** (chef de projet). Idée A retenue : « Carnet d'explorateur de la forêt » (PDF de 8 à 12 pages, prix libre) et mini-jeu en ligne `/foret/` (item 107). Campagne de contacts : petites mairies pour le widget, hébergeurs, public anglophone (108). Calendrier 2027 (109) et jeu de piste (110) gardés, non planifiés. Seuil de la démarche commerciale : **5 000 visites/mois stables sur 3 mois** | Octobre est à 3 589 visites/mois (97) : l'item 105 disait le seuil franchi, à tort (corrigé). Le benchmark du 02/11 ne trouve aucun livret enfant sur la forêt de Fontainebleau ; un jeu gratuit sur la page attire les liens (écoles, parents) et mène au carnet. Le widget se propage plus vite par les petites communes, dont l'agenda en ligne est souvent vide |

---
| 2026-11-17 | **Pages de saison passées : gardées, mais plus mises en avant ; page des vacances de Noël** (chef de projet : « il y a encore Halloween et des références à d'anciens événements »). `seasonalHubs()` dans `generate-pages.js` : une page de saison est « vivante » si ses vacances ne sont pas finies ou si un événement à venir correspond à son thème. Les listes courtes (`/ce-week-end/`, `/que-faire/`) ne montrent plus que les pages vivantes ; `/sorties/` les montre toutes, vivantes d'abord, et son titre nomme les trois premières (plus de « Halloween » en novembre). **Nouvelle page `/sorties/vacances-noel/`** (item 81) : du sam. 19/12/2026 au lun. 04/01/2027, mêmes dates pour toutes les zones ; 35 sorties le jour de sa création | Les pages restent (une adresse indexée ne se supprime pas, et elles reviennent chaque année) ; seule la mise en avant suit la saison. La page des vacances est choisie par dates, `/sorties/noel/` par titre : elles ne se répètent pas. Vacances de février et de printemps (zone C) : à ajouter à `HOLIDAYS` en janvier |
| 2026-11-19 | **Icônes des animaux du jeu : les images du chef de projet, un seul style** (item 107e). Dix PNG 512 px à fond transparent, créés par le chef de projet avec une IA, déposés dans `public/foret/img/icones/Final/` ; le site sert `<clé>.png`, rognés au dessin et réduits à 192 px (27 à 49 Ko). Remplacent les 3 Flaticon, le lucane redessiné et les 6 emojis, sur `/foret/` (boutons, grande image, liste des réponses, écran d'accueil du jeu : cerf, renard, hulotte), dans la carte « Pour les enfants » de l'accueil et des pages générées (cerf, sanglier, renard, hulotte). Les dessins au trait SVG faits par Claude le 17/11, jamais publiés, sont abandonnés. **Pic noir : l'image fournie d'abord était un pic vert** ; le pic noir (`animal-pic-noir.png`) est arrivé le jour même, le pic vert reste inutilisé. **Carnet, le même jour** : les gravures de Ridinger restent (pages à colorier) ; les images s'ajoutent devant chaque mot de la liste des mots mêlés, au départ du labyrinthe (à la place de 🐿️), sur le diplôme (le cerf, à la place de 🦌) et devant les réponses du « Qui suis-je ? » (page des parents, pour ne pas donner les réponses), plus une ligne de crédits. Fait par Claude dans Word (automatisation, images de 400 px) sur des copies : `Fiches\CarnetExplorateur-Jeux\Derniere-version-2026-11-19\` (Word + PDF, FR et EN, toujours 13 pages, rendu relu page à page), ceux du 03/11 intacts ; les PDF remplacent ceux de `public/foret/`. La « biche » sert pour le chevreuil (tête sans bois). Crédits : « Fontainebleau Live, créées avec une IA » sous le jeu et dans `/mentions-legales/` ; plus aucun crédit Flaticon | Un seul style pour les dix animaux, ce que demandait le chef de projet le 17/11 (« elles sont vraiment moches »). L'usage d'une IA est dit, comme l'auteur l'était pour Flaticon. Garder le pic noir du jeu plutôt que passer au pic vert : la devinette et l'anecdote ont été relues (ONF, INPN), une réécriture devrait l'être aussi |
| 2026-11-19 | **Item 106 : une fiche absorbée redirige vers celle qui l'a reprise ; marchés de Noël en une fiche par série de jours** (chef de projet : « commence par les points 1 et 2 »). Une fiche fondue dans une autre (doublon jugé, date comprise dans une période, item 94, correction d'`overrides.json`) perdait sa page : une 404 sur une adresse que Google connaissait, une quinzaine par scan. Chaque fiche porte désormais ses faits dans `<meta name="fl-event">` (dates, commune, lien, titre) ; quand son id disparaît, `generate-pages.js` (`absorbedBy()`) relit la page et la redirige (`noindex`, `canonical`) vers la fiche vivante de la même commune aux dates qui se recoupent, avec le même lien d'organisateur ou au moins deux mots du titre en commun. La redirection nomme sa cible (`<meta name="fl-redirect">`) et dure autant qu'elle ; un événement terminé part toujours (404.html). Vérifié sur une simulation : 2 fiches absorbées redirigées, les 3 masquées du matin supprimées, redirections stables au second passage. **Marchés** : le marché de Fontainebleau (office, une page pour le 11, le 12 et le 13/12) faisait trois fiches sous deux titres, quand « marché de noël fontainebleau 2026 » est notre meilleure requête de Noël (position 2,6) ; celui de l'Atelier Adèle Vahn à Bourron-Marlotte en faisait neuf. `overrides.json` : une fiche par série de jours consécutifs (11-13/12 ; 11-13 et 18-23/12), le scan suivant y fond les autres (item 94, titres identiques, correspondance stricte vérifiée). **Point 2 (titres des fiches) : rien à faire** — les fiches citées le 17/11 (Fête du Brie, Balade du goût, Bouchon de Nemours) sont passées, et leur titre suivait déjà le modèle de l'item 80 depuis le 04/10 ; le relevé de trois mois mêlait anciens et nouveaux titres | Une adresse qui a des impressions vaut plus qu'une fiche de plus : la fusion doit la transmettre, pas la casser. Les faits sont lus dans la page elle-même : rien à ajouter à `data.json`, et les six endroits du pipeline qui fusionnent restent inchangés. Le découpage par date (20/09) se justifie pour des dates isolées, pas pour des jours consécutifs : « du 11 au 13 décembre » est exact. Corrigé ici à la main ; la règle générale (fusionner les périodes contiguës dans `toPipelineEvents()` et DATAtourisme) change les ids de toutes les fiches multi-jours, à essayer d'abord en `DRY_RUN` |
| 2026-11-19 | **Item 106 : pages de Noël sur le modèle d'Halloween.** `/sorties/marches-de-noel/` : titre « Marchés de Noël 2026 à Fontainebleau et alentour : dates et horaires », **les dates de Fontainebleau d'abord**, sous « À Fontainebleau », puis « Autour de Fontainebleau » (option `here` du thème, `hereList()` : calculé à partir des fiches, jamais périmé). `/sorties/noel/` : titre en question, « Que faire à Fontainebleau pour Noël 2026 ? Marchés, spectacles et animations ». Les deux : FAQ générale (vraie chaque année, aucune date), lien vers `/sorties/vacances-noel/` (`related`) et de l'une à l'autre (`also`). Le lien des fiches vers leur page de saison existait déjà | « marché de noël fontainebleau 2026 » cherche le marché de la ville : la page doit le montrer en premier. Le titre en question a porté Halloween (position 3,7, 20 % de clics) ; pas de marché nommé dans le texte écrit à la main, la règle des pages de saison (aucune donnée d'événement dans l'intro) tient |
| 2026-11-19 | **Comparatif des modèles (item 39) : `gemini-3.5-flash-lite` refusé aussi ; tout reste sur 3.6 Flash, sauf les fiches de l'office** (chef de projet) | Même workflow, candidat 3.5 : 87 dates identiques, 13 différentes, 9 fiches seulement chez A, 10 seulement chez B. Sur la mise en forme des scans, 3.5 a les bons débuts là où 3.6 Flash les ramène au jour même (Marie-Antoinette 11/10, Panache des Lumières 19/09, Grand Noël de Vaux 14/11 : ce sont les dates publiées, venues des sites). Mais sur les **pages des organisateurs, la source publiée**, il échoue : site du château, 6 fiches sur 12, perdues dont « La reine de neige », la Table de Noël, les concerts de Noël et le petit train, et les débuts d'expositions ramenés au 19/11 ; Saint-Mammès, deux événements du 21-22/11 réduits au 21. Critère non tenu. Un partage (3.5 pour les scans seuls) ne vaut pas le risque : scans une fois par semaine, gain de quelques centimes. Les débuts au jour même de 3.6 Flash dans les scans ne sont pas publiés (les fiches des sites l'emportent). Item 39 clos côté modèles : la hausse de prix du 15/12 est acceptée (~25-30 €/mois) |
| 2026-11-19 | **Item 106 : liens vers les pages de saison depuis l'accueil et les communes ; encart des balades sur les pages de Noël** | L'accueil, la page la plus forte, n'avait aucun lien écrit vers `/sorties/marches-de-noel/` ni `/sorties/noel/` : seulement les pastilles « en ce moment », dessinées par JavaScript depuis `en-ce-moment.json`, et sans « Noël » avant décembre. `homeSeasons()` écrit dans le bloc `home-picks` (entre les marqueurs, item 86) un lien par page de saison qui a une date dans les 30 jours, nommé par son h1 (« Marchés de Noël 2026 à Fontainebleau et alentour », « Que faire pour Noël 2026 autour de Fontainebleau ? ») ; anglais par `data-en`, posé en texte par `renderHomePicks()`, masqué après la fin de sa dernière date. Les pastilles restent comme elles sont. Pages communes : « Sorties de saison », un lien vers chaque page de saison qui liste une de leurs dates (`cityThemesHtml()`) : 22 communes. Pages de Noël : l'encart des balades et du jeu (`promo` dans `THEMES`), titré « Pour les vacances de Noël ». Calculé depuis les données : les liens partent d'eux-mêmes en janvier |
| 2026-11-19 | **Calendrier de l'Avent de la forêt (item 112) et déco de Noël du site** (chef de projet) | Le calendrier fait revenir chaque jour de décembre, ce qu'aucune page n'obtient aujourd'hui (trafic bas depuis Halloween) ; titre « Calendrier de l'Avent 2026 à Fontainebleau : 24 surprises de la forêt pour Noël ». Les devinettes du jeu, déjà relues, sont reprises ; les textes nouveaux attendent la relecture du chef de projet avant mise en ligne (règle de l'item 107). Déco : un brin de houx après le nom et des points de neige fixes dans le bandeau, du 1er décembre au 6 janvier, selon la date du visiteur (`data-season` sur `<html>`, une ligne de script dans `<head>`, dans `index.html` et dans `layout()`). Pas de neige qui tombe : 87 % de visites sur téléphone, et la carte doit rester lisible. Halloween l'an prochain : une plage de dates et un élément `.deco-halloween` |
| 2026-11-19 | **Retours du chef de projet sur le calendrier et la déco ; messes de Noël** | Calendrier : 6-13 ans ; une case de devinette garde son dessin de Noël (avec un « ? ») et la fiche du jour ne montre l'animal qu'après « Voir la réponse » (l'image donnait la réponse). Textes relus et validés par le chef de projet. Déco : la boule rouge du calendrier remplace le houx (vert sur vert) ; points de neige retirés (motif visible). Messes de Noël : source `pole-fontainebleau` (pôle missionnaire catholique : horaires des messes et articles de Noël), avec un nouveau filtre `keep` dans `sources.json` qui ne garde que les titres de Noël (les messes du dimanche sont récurrentes, décision du 20/09) ; page `/sorties/messes-de-noel/` (« Messes de Noël 2026 à Fontainebleau et alentour : horaires des veillées »), liée depuis la page Noël (`also` accepte une liste). Les horaires paraissent début décembre : vérifier le rapport du premier scan qui les lit (titres gardés, aucune messe ordinaire) |
| 2026-11-20 | **Calendrier 2027 (item 109) abandonné pour 2027** (chef de projet) | **0 paiement** sur les trois fiches balades et le carnet de la forêt, à prix libre depuis le 02/11 (relevé Stripe du 20/11). Le public vient chercher une sortie précise (Halloween, `/ce-week-end/`), pas acheter : `/foret/` et ses encarts font moins de 7 visites ou clics en 30 jours (relevé du 17/11). Un calendrier à imprimer soi-même n'est pas un cadeau, ses dates (vacances, grands rendez-vous) sont gratuites partout, et ses dessins sont faits avec une IA. L'effort (M, avant le 10/12) passe à l'Avent (112) et aux pages de Noël (106). Gardé pour plus tard, après le seuil de 5 000 visites/mois : un calendrier **imprimé**, vendu chez des commerçants ou à l'office de tourisme |
| 2026-11-20 | **Page « Idées de cadeaux de Noël : des spectacles à offrir »** (item 113, `/sorties/offrir-un-spectacle/`, chef de projet). Pages livres à offrir et parrain du calendrier de l'Avent : **reportés à 2027**, à décider sur les chiffres de Noël 2026 | Monétiser ce que les visiteurs font déjà (réserver une sortie) plutôt que leur vendre un produit (0 paiement, ligne précédente), et répondre à « idée cadeau fontainebleau », cherché en décembre. Règle de l'agenda, pas du partenaire : tout spectacle **confirmé** (jamais Gemini seul, §3.AB), après le 25/12, sur 7 jours au plus, avec un tarif annoncé (ni vide ni « gratuit ») ou un bouton Billets ; les réveillons écartés (`NOT_A_GIFT`) ; par mois, par date, « Pour les enfants » en tête (`FAMILY`). Le bouton « Billets » (Fnac, `booking-click`) apparaît là où il existe, avec la mention de lien partenaire : il ne choisit ni la liste ni l'ordre, ce que `/nos-sources/` affirme. 25 spectacles au 20/11, dont 17 avec bouton. Adresse gardée toute l'année (comme les thèmes) ; liée de `/sorties/`, du sitemap, et du 01/11 au 24/12 depuis l'accueil (`homeSeasons`), `/sorties/noel/` et `/sorties/marches-de-noel/` (`gift: true`). Smartbox et Wonderbox, les vrais coffrets cadeaux, ne sont pas sur Awin (07/10) ; Fnac paie 0,30 à 0,50 € par billet : surtout une page de plus dans Google |
| 2026-11-20 | **Liens de saison de l'accueil : des tuiles sous le bandeau, plus sous les suggestions** (chef de projet : « on voit pas très bien le cadre qui est juste un cadre gris ») | Sur téléphone (87 % des visites), la liste des événements s'affiche en entier sous la carte : les pastilles grises des pages de saison arrivaient tout en bas, invisibles. Elles deviennent des tuiles blanches à liseré rouge ou doré (la boule du calendrier), avec icône, nom court et compteur (« Marchés de Noël · 29 dates », « Idées de cadeaux · 25 spectacles à offrir », « Calendrier de l'Avent · une case par jour », « Que faire à Noël ? · 57 dates »), deux par ligne sur téléphone, quatre sur ordinateur, **avant les filtres et la carte**. Bloc généré à part (`home-seasons`), retiré du bloc des suggestions. Le reste de l'année, les autres pages de saison y passent à leur tour (brame, champignons, Halloween, avec leur icône) ; quand aucune n'a de date dans les 30 jours, la bande disparaît. Mesure : clics `season-tile` dans GoatCounter, à relever avec l'item 113 début janvier |
| 2026-11-22 | **Bandeau de saison : seulement Noël pendant la saison de Noël** (chef de projet : la tuile « Sorties champignons · 1 date » « n'a rien à faire là ») | Du 15/11 au 06/01 (la période du calendrier de l'Avent, `aventSeason()`), `homeSeasons()` ne garde que les thèmes dont le slug contient `noel` ; une sortie champignons isolée ne s'affiche plus à côté des marchés et de l'Avent. Le reste de l'année, rien ne change. La page `/sorties/champignons/` existe toujours |
| 2026-11-20 | **Pas de pastille du bandeau pour une page qui a sa tuile ; boule de Noël dès le 15 novembre** (chef de projet) | « Marchés de Noël 29 » était deux fois en haut de l'accueil. `renderSeasonRow()` saute toute page dont la tuile est visible juste dessous (même adresse, `data-end` pas encore passé) ; « Vacances de Noël », sans tuile, reste. La boule rouge après le nom (`data-season="noel"`, `index.html` et `SEASON_HEAD` des pages générées) commence le 15/11 au lieu du 01/12, en même temps que les liens vers le calendrier de l'Avent ; fin inchangée, le 06/01 |
| 2026-11-20 | **Monétisation : vendre des outils et des expériences, pas de l'information** (étude avec le chef de projet ; items 114, 115, 116) | 0 paiement en 18 jours de prix libre : le visiteur ne paie pas une information qu'il trouve ailleurs. À 5 000 visites par mois, l'audience sert de vitrine et de preuve ; ce qui peut se vendre sans démarcher : un outil aux communes (« agenda autopilote » : encart, affiche du mois, texte du bulletin — benchmarks : illiwap dès 125 € HT par an, IntraMuros 8 000 communes ; leur problème est la saisie, que le pipeline supprime), un kit de vitrine aux commerçants, un guide de séjour aux hébergeurs (Touch Stay 8,25 $ par logement et par mois, sans agenda local), des jeux de piste (familles, séminaires à 30-50 € HT par personne sur Funbooker, institutions sur le modèle Tèrra Aventura). Décidé : (1) **tester la demande avant de construire** — `/professionnels/`, liens par courriel comptés (114, §3.AC) ; le chef de projet s'attend à devoir démarcher en 2027 ; (2) **moteur de carrousels** pour un post chaque jeudi, sur les seules fiches confirmées (115, §3.AC) — devenir un compte local suivi ; (3) **jeux de piste**, le domaine du chef de projet, backlog en phases (116). Écartés : appli d'escalade (Boolder, gratuit et excellent), revente de données (§3.G), audioguide sur une plateforme tierce |
| 2026-11-21 | **Le carrousel aussi sur le site, publication semi-automatique ensuite** (item 115 bis, chef de projet) | Le chef de projet attendait le carrousel sur les pages durables (« que faire ce week-end », vacances de Noël). Une seule règle de sélection, dans `generate-pages.js`, pour le post et les pages : le visiteur qui suit le post retrouve les mêmes cartes. Sur `/ce-week-end/`, le bandeau remplace la liste « À ne pas manquer » (deux sélections différentes se contrediraient). Réseaux : le chef de projet crée la page Facebook et le compte Instagram ; publication par l'API officielle avec un jeton dans les secrets GitHub (aucun mot de passe partagé), d'abord sur un clic après aperçu — un post de marque faux se voit plus qu'une date fausse |
| 2026-11-20 | **Du jeu de piste à Bleau Quest, jeu de collection géolocalisé** (item 116, chef de projet : « les escape games, c'est relou… moi je fais des jeux vidéo ») | Un jeu de piste se joue une fois et il y en a déjà cinq à Fontainebleau. Un jeu de **collection** permanent, solo, toute l'année, n'existe pas ici : lieux réels à débloquer (cartes sourcées, séries, rareté), XP et niveaux (leçon de Dragon Quest Walk : la marche fait progresser), quêtes en couches dont **les événements de l'agenda le jour J** (ce que personne d'autre n'a) et « 5 Must Climb » pour les grimpeurs. Validation généreuse (GPS, question ou honneur). Web d'abord, Android plus tard (TWA). Style graphique à essayer ; commerçants partenaires plus tard. GDD : `Live-Collection-GDD.md` ; maquette M0 : `scripts/live-collection-mock.js` (locale, textes provisoires) |
| 2026-11-21 | **Bleau Quest : les événements au centre, grimpe en famille, pas de compte pour jouer** (item 116, retours du chef de projet sur la maquette) | Les événements de l'agenda sont la force du site : ils deviennent la mécanique la plus visible (carrés « LIVE », onglet En direct, événement du jour à XP doublée) et la plus payante en XP. « 5 Must Climb » devient cinq **sites** à visiter en famille, pas cinq blocs durs : le jeu doit rester très accessible. Couches à cocher comme sur une application de cartes. Compte : aucun pour jouer (chaque inscription perd des joueurs et oblige à garder des données personnelles) ; un compte facultatif viendra avec les équipes ou les achats. Ce qui s'achète ne donne jamais d'XP, de lieu ni d'événement ; premier revenu réaliste : la session d'équipe (séminaires, INSEAD, hôtels). Style : celui du site. GDD v0.2 |
| 2026-11-22 | **Boutique du jeu : des services et des cosmétiques, pas de contenu** (item 116o, séance dédiée avec le chef de projet, GDD §12.2) | Benchmark : Pokémon GO vend des tenues mais gagne surtout sur les passes de raid (la pression sur le jeu, refusée) ; Pikmin Bloom vend du décor ; Geocaching vend des objets à collectionner ; AllTrails (35,99 $/an) et Wandrer (30-40 $/an) vendent du service ; Komoot a provoqué un tollé en 2025 en changeant ses règles ; Zombies, Run! vend des missions (du contenu, écarté). Retenu, par priorité : (1) **haute**, la **session de groupe** : code, classement en direct, comparatifs entre équipes, récapitulatif pour l'organisateur, trois quêtes prêtes (centre-ville sur la fiche à pied, forêt, hauteurs de la Solle, Barbizon ; leurs étapes ne sont pas montrées, c'est ce qui s'achète), **une sortie sur une quête : 29 € jusqu'à 10 joueurs, 59 € jusqu'à 30, au-delà « nous contacter »** (un prix affiché plutôt qu'un devis : il rassure et se paie sans échange de mails ; pas de quête sur mesure), serveur nécessaire ; (2) **haute**, le **soutien à prix libre** récompensé par un badge « Mécène » (montré une fois obtenu, jamais comme une cible verrouillée) ; (3) **moyenne**, un **pack collectionneur** unique (avatars dessinés en couleur et cadres ornés, 2,99 €) ; (4) **basse**, les cartes collectées imprimées (PDF ou imprimeur partenaire, à réfléchir). Écartés : vendre la sauvegarde, des indices ou jokers, du hasard payant, un pass d'événement. Les trois premiers dans la maquette, rien n'y est payé ; la boutique montre ses produits **repliés** (une ligne et son prix, une flèche pour ouvrir), le pack en premier : l'offre de groupe, dépliée, prenait tout l'écran d'un joueur seul |
| 2026-11-23 | **Live Collection : maquette close, 37 lieux figés, page `/jeu/`** (item 116b, chef de projet) | Tous les écrans revus du 20 au 22/11 : on passe au M1. Les 37 lieux de la maquette (13 en ville et au château, 19 en forêt et à Barbizon, 5 sites de grimpe) deviennent la liste du M1 au lieu des « 30 + 5 » prévus le 20/11 ; `/jeu/` plutôt que `/collection/`, plus court et compris de tous. Les illustrations des lieux attendent après le M1 (la collection est en badges). Fichiers renommés (`Live-Collection-GDD.md`, `scripts/live-collection-*.js`) ; GDD 0.4 remis au propre, questions tranchées retirées. Invaders : seules les mosaïques encore en place entrent au jeu, sous nos propres noms, sans le texte des sites de fans |
| 2026-11-23 | **/jeu/ : première version jouable, en test ; reconstruction de nuit réparée** (item 116e) | La page du jeu sort de la maquette : même code, sans la boutique (rien n'est montré qui n'existe pas), avec le vrai GPS, la date du téléphone, l'anglais et un code de sauvegarde. Elle reste en `noindex`, hors du plan du site et sans lien jusqu'au lancement (M3) : on peut l'essayer sur place sans exposer des textes et des questions pas encore vérifiés sur place. En l'ajoutant aux workflows, constaté que `pages.yml` (reconstruction de nuit) n'avait plus publié depuis le 20/11 : sa liste de dossiers avait dérivé de celle de `daily-check.yml` (balades, foret, calendrier de l'Avent, professionnels absents), une page modifiée non ajoutée bloque le `git pull --rebase`. Liste réalignée, `jeu` compris |
| 2026-11-23 | **Fontainebleau Live Collection en ligne, avant la vérification sur place** (item 116j, chef de projet : « le jeu est bien, mets-le en ligne sur le site, un bouton chouette et explicite ») | Essayé sur son téléphone le jour même. La règle « pas de lancement avant les trois vérifications par lieu » est levée par le chef de projet : les textes sont sourcés, ce qui reste à vérifier (les questions sur place) ne publie aucun fait faux, au pire une question à corriger ; le profil dit « bêta » et renvoie au formulaire de signalement. `/jeu/` devient indexée (titre, description, aperçu de partage avec l'icône du jeu), entre dans le plan du site ; sur l'accueil, une carte « Nouveau · le jeu sur votre téléphone » sous les tuiles de saison (la première version, sous les liens d'exploration, tombait sous l'agenda) et une pastille « 🎮 Jouer : FL Collection » ; la même carte sur les pages générées, avec celle du jeu des animaux (`gamePromo()`). Clics : `game-promo`, `game-chip`. Retours du chef de projet le même jour : la pastille passe en doré comme les balades et le jeu des animaux, avec l'icône du jeu (pas de manette : ce n'est pas un jeu à manette) ; dans le jeu, une barre « ← Fontainebleau Live : l'agenda des sorties » toujours visible en haut (web et application installée) et, en bas de l'onglet En direct, un lien vers `/ce-week-end/` : le jeu et le site doivent se répondre (clic `jeu/back-site`). Ensuite, essai sur le téléphone du chef de projet : (1) une ancienne version s'affichait, `sw.js` redemande désormais chaque page au serveur (`no-cache`, un 304 si rien n'a changé ; une navigation redirigée repart telle quelle) ; (2) après une désinstallation, la note « installé » cachait l'invitation pour toujours : effacée dès que le navigateur propose de nouveau l'installation, et le profil dit toujours comment faire (bouton, gestes iPhone ou menu ⋮) ; (3) le badge Sportif aussi dans la Collection (entre les peintres et 5 Must Climb). Pastille de l'accueil renommée « Jeu : collectionnez Fontainebleau » (« Game: collect Fontainebleau »), sans icône : « FL Collection » ne disait rien, et un survol n'existe pas sur téléphone ; benchmark : « chasse aux trésors » (Tèrra Aventura, Geocaching) et « jeu de piste » (offices de tourisme) promettent autre chose, les pastilles voisines disent ce qu'on fait (« Jeu enfants », « Balades en famille ») |
| 2026-11-23 | **Boutique du jeu ouverte (sans encaissement tant que les liens Stripe ne sont pas collés)** (item 116o, chef de projet : « prochaine étape, la boutique ; on peut utiliser mon compte Stripe ») | Choix du chef de projet : **badge Mécène** à prix libre (4 € conseillés, 2 € minimum, comme les balades : un soutien, sans conditions de vente) et **pack collectionneur à 2,99 €** (six avatars dessinés, quatre cadres ; une vente à prix fixe d'un contenu numérique, d'où `/conditions-de-vente/` et la renonciation au droit de rétractation cochée chez Stripe) ; **groupes affichés avec leurs prix** (29 € jusqu'à 10, 59 € jusqu'à 30) et réservés par e-mail tant que le serveur du classement n'existe pas. Sans serveur, le retour de Stripe (`?merci=…&session_id=cs_…`) débloque sur le téléphone et donne un **code d'achat** (`FLC-PACK-…`, `FLC-MEC-…`) pour un autre appareil ou le jeu installé sur iPhone, dont la mémoire est séparée de Safari : contournable, accepté pour un prix bas (GDD §12.2). Liens dans `SHOP` (`scripts/live-collection.js`), vides = « Bientôt ». Reste, chef de projet : créer les deux Payment Links (page « terms of service » de Stripe : `/conditions-de-vente/`) ; désigner un **médiateur de la consommation**, obligatoire pour une vente à un particulier, et l'ajouter aux conditions avant d'activer le pack |
| 2026-11-23 | **Pack collectionneur fondu dans le soutien à prix libre, et gratuit à débloquer** (item 116o, chef de projet : « le pack collectionneur est une forme de soutien… ce ne sont que de la UI 2D ») | Une seule ligne payante, « Soutenir le jeu » : prix libre, 4 € conseillés, 2 € minimum, 60 € maximum (réglages des balades), remercié par le **badge Mécène et le pack** (six avatars, quatre cadres). Le pack se débloque **aussi sans payer** (« Débloquer le pack sans payer », compté `jeu/shop/pack-free`), comme « Télécharger sans payer » sur les balades : le paiement reste un soutien facultatif, rien n'est vendu à prix fixe, d'où **ni renonciation au droit de rétractation ni médiateur de la consommation** (lecture non juriste : si le pack n'était débloqué qu'en payant, même à prix libre, ce serait une vente de contenu numérique). Seul le badge dit qui a payé. Boutique : soutien, puis groupes. `/conditions-de-vente/` réduite au soutien et aux groupes (titre « Conditions de la boutique »), mentions légales ajustées. Un seul Payment Link à créer (`SHOP.mecene`, retour `?merci=mecene&session_id={CHECKOUT_SESSION_ID}`), sans case « terms of service » ; un ancien code `FLC-PACK-…` (jamais vendu) donne encore le pack |
| 2026-11-23 | **Partie de groupe sans serveur, centre-ville d'abord** (item 116o, chef de projet : « OK, smart… on commence par le centre-ville ») | Le classement en direct demanderait un serveur (hébergeur tiers, coût, maintenance) : remplacé par un **classement à l'arrivée**. L'organisateur a un **code de partie** (`FLC-GRP-` + 8 derniers caractères de la session Stripe, ou envoyé à la main après une réservation par e-mail ; sans serveur, n'importe quel code de ce format marche : accepté), choisit une **durée limite** (sans, 1 h 30 à 3 h) et envoie un lien `?partie=` aux équipes, un téléphone par équipe. Une équipe suit les étapes **dans l'ordre** (seule l'étape en cours est sur la carte), chronomètre lancé au « Départ » : sur place par GPS +20, bonne réponse +100 (+50 au 2ᵉ essai, puis la réponse est donnée), étape sans question validée par GPS +100, Invaders en bonus +30 (GPS seulement) ; égalité départagée au temps. **Fin de partie** : dernière étape faite, durée limite atteinte (même téléphone en veille), ou « Terminer la partie » (confirmé). Le résultat part en **lien** (`?resultat=`, partage du téléphone : WhatsApp, SMS) : l'ouvrir sur le téléphone de l'organisateur l'ajoute au classement, avec le récapitulatif (étape la plus vite bouclée, question la plus ratée, le plus d'Invaders). L'envoi ne peut pas être automatique sans serveur. Une arrivée par GPS collecte aussi le lieu dans le jeu solo. Questions ajoutées, tirées des textes sourcés, à valider par le chef de projet : Grand Ferrare, Saint-Louis, hôtel de ville ; la fresque de Napoléon reste validée par le GPS seul. Données dans une clé à part (`fl-collection-groupe-v1`). Code : `scripts/live-collection-group.js`. Paiement en ligne 29 € / 59 € : un Payment Link par palier dans `SHOP.groupPrices[].url` (retour `?merci=groupe&session_id=…`), vides tant que la vente à un particulier n'a pas de **médiateur de la consommation** (obligatoire selon l'acheteur, pas selon le vendeur : L612-1). Adresse de contact du site et du jeu : `contact@helioso.com` (chef de projet). Même jour : en fin de partie, le message est **prêt** (texte et lien) dans WhatsApp (`wa.me`) ou l'appli SMS, adressé à l'organisateur s'il a donné son numéro (facultatif, transmis seulement dans le lien d'invitation, `&tel=`) ; reste un geste, « Envoyer ». Fresque de Napoléon : texte et question tirés de l'observation du chef de projet (à cheval, bicorne) |
| 2026-11-20 | **Liens Facebook et Instagram en pied de page, avec les logos** (chef de projet ; page `facebook.com/fontainebleaulive`, compte `instagram.com/fontainebleaulive`) | Les comptes du carrousel du jeudi (item 115) doivent se trouver depuis le site. Deux liens simples, icônes en SVG dans la page : aucun script, bouton ni image de Meta, donc rien de chargé chez Meta tant que le visiteur ne clique pas (décision du 21/09, pas de tiers) ; ligne ajoutée aux mentions légales (« Services tiers »). Sur l'accueil (`.social-links`), toutes les pages générées (`SOCIAL_LINKS`), les mentions légales, la 404 et `/widget/integrer/` ; pas dans l'encart `widget/`, qui vit chez les partenaires. Clics comptés `social/facebook`, `social/instagram` |
| 2026-11-21 | **Noël dans Google, étape 1 : `/sorties/marches-de-noel/` répond d'abord au marché de Fontainebleau, puis liste les autres week-end par week-end** (item 106, chef de projet : « c'est là où il faut qu'on soit très bon ») | « marché de noël fontainebleau 2026 » est notre meilleure requête de Noël (fiche en position 2,6, page en 8,6). En tête de la page, un encart construit à partir des fiches **confirmées** de la commune (`source` présent, jamais Gemini seul), groupées par lien d'organisateur (`townGroups()`) : dates, lieu, horaires, entrée ; deux questions de la FAQ calculées chaque jour (`leadFaq()` : la date du marché de la ville, les marchés du prochain week-end), avant les questions écrites ; la description de la page commence par le marché de la ville. Le reste par week-end (`weekendList()` : chaque vendredi-dimanche touché, « En semaine » et « Pendant plusieurs semaines » à part), parce que c'est ainsi qu'on cherche (« marché de noël ce week-end »). Activé par `lead` / `weekends` dans `THEMES`, sur cette page seulement. Pas de données structurées `FAQPage` : Google ne les affiche plus pour ce type de site depuis 2023, le texte visible suffit. **Même jour, vérifié sur les sites** : l'horaire de la fiche du marché était faux (corrigé, 10h-20h / 10h-21h / 10h-18h) ; le spectacle de Noël du château de Fontainebleau faisait trois fiches contradictoires (fin au 31/12 ou au 02/01, 14h ou 14h30, deux salles) et les Vêpres de Monteverdi deux (deux salles) : les fiches fausses masquées, la juste complétée (`overrides.json`). La page régénérée part avec le prochain scan, pour ne pas afficher l'ancien horaire en tête d'ici là | Une recherche de Noël attend une réponse, pas une liste : le premier écran doit dire quand et où. Une réponse fausse mise en avant coûte plus qu'une liste : d'où les fiches confirmées seulement et la vérification sur les sites avant publication |
| 2026-11-21 | **Page « Noël dans les châteaux » (`/sorties/noel-dans-les-chateaux/`) : Fontainebleau, Vaux-le-Vicomte, Blandy-les-Tours** (item 106 (f), chef de projet : « nos 3 châteaux ») | Les Noëls des châteaux se cherchent par leur nom (« noël vaux le vicomte », « noël château de fontainebleau ») et aucune page ne les réunissait. Une page de saison comme les autres, à une différence près : elle choisit par lieu **et** par titre (`sections` dans `THEMES`, `inTheme()` / `sectionOf()` partout où les pages de saison filtraient sur le titre seul) ; une section par château, toujours affichée, avec horaires et tarifs sous chaque sortie. Textes des sections à nous, sans donnée d'événement (fermetures du château de Fontainebleau, situation de Vaux et de Blandy). Avant publication, les trois châteaux vérifiés sur leurs sites : tarifs de Vaux faux (« à partir de 22 € » ; 25,90 € en semaine, 27,90 € le week-end) et jours de Blandy absents, corrigés dans `overrides.json`. Publiée avec le prochain scan, comme la page des marchés | Une page qui met en avant des prix doit avoir les bons : chaque fiche montrée a été relue contre le site du château le jour même |
| 2026-11-21 | **Échec du run du 21/11 au push : quatre dossiers générés absents de la liste `git add`** (`balades`, `foret`, `calendrier-de-l-avent`, `professionnels`) ; `git pull --rebase --autostash` et avertissement listant tout fichier suivi resté modifié | Le scan et la génération des pages ont réussi ; le calendrier de l'Avent (19/11) lit l'agenda, sa page a changé au premier scan qui a suivi sa création, et un fichier suivi modifié mais non ajouté fait refuser `git pull --rebase` : trois tentatives, exit 1, rien publié (le site a gardé les données du 18/11). C'est la leçon du 30/09 (§3.X) oubliée quatre fois. Le filet ne publie pas le fichier oublié, il ne bloque plus le run et le nomme dans les annotations ; la liste nommée reste la règle (pas de `git add -A` à la racine, 24/09). Le scan perdu est refait par le run suivant, Gemini compris (`geminiScanAt` vit dans `data.json`, non publié) : ~0,72 $ de plus |
| 2026-11-23 | **Agenda de la Ville lu directement depuis GitHub : fin de la copie faite tous les 15 jours sur le poste du chef de projet (items 72c, 101)** | La mairie a répondu le 23/11 : son prestataire a ajusté le pare-feu le 21/11 (les serveurs situés aux États-Unis recevaient une vérification anti-robot, d'où le 418). Le run du 21/11 à 23 h 26 rapporte `ville-fontainebleau 84` sans « copie du … », mention écrite seulement quand le repli sur la copie a servi. On garde le repli dans le code : sans effet tant que la lecture directe marche, utile si le pare-feu se referme (le rapport le montrerait par « copie du … »). |
| 2026-11-24 | **Ciné-débats de l'Ermitage : FLC devient une source, le cinéma entre dans `venues.json` (6 rue de France)** (chef de projet : une séance du 23/11 qu'il n'a pas vue sur les affiches, celle du 24/11 introuvable sur le site) | Enquête : **pas de fausse fiche**. Le 23/11 (« À la rencontre des gardiens de l'Amazonie », ANVL) était donné par deux sources indépendantes : ANVL via Gemini depuis le 22/09 et la fiche de l'office « Séances débats à l'Ermitage » (7557871, saisie par le cinéma), relue jusqu'au 21/11 ; la fiche n'affiche plus les dates passées. Le 24/11 (« Pour une poignée de dollars », FLC et Ciné-Bleau, 19h50) était publié, sur `/aujourdhui/` et dans le jeu, mais **sans lieu** : la page de la Ville dit « Cinéma Ermitage, 6 rue de France », la mise en forme l'a perdu, la fiche tombait au centre de la commune. Le cinéma n'avait pas d'entrée dans `venues.json` : les séances-débats de l'office (« L'Ermitage, Fontainebleau ») tombaient aussi au centre. Deux entrées (`cinema` + `ermitage`, et `l ermitage fontainebleau`), au 6 rue de France (point Apidae = BAN) ; pas de `ermitage` seul, le gymnase Lucien Martinel est route de l'Ermitage. Source `flc` (lecteur `page`, `follow` sur les pages d'événements et d'expositions) : FLC organise le cycle italien (24/11, 23/02, 20/04, la troisième séance est « Nous nous sommes tant aimés »). Le site du cinéma (cineparadis.fr) ne liste que les films, sans soirées : gardé pour un contrôle (roadmap) |
| 2026-11-24 | **Agenda de la Ville : le lieu vient du bloc « Localisation » du flux, plus de la mise en forme** (chef de projet) | Le flux RSS de la Ville écrit, pour environ une sortie sur dix, un titre « Localisation » (h3 ou h4) suivi du lieu dans une liste (« Cinéma Ermitage, 6 rue de France 77300 Fontainebleau »). Gemini (mise en forme sans recherche) l'avait laissé vide pour le ciné-débat du 24/11. `cityLocalisation()` le lit, sans modèle, et `enrich()` ne le remplace plus (`ownPlace`). Règle générale ajoutée dans `assignEnriched()` : le lieu d'un autre lecteur (LOCATION d'un `.ics`) est gardé quand le modèle n'en donne pas. Essai sur le flux du 24/11 : 7 sorties sur 85 ont le bloc (Ermitage, Maison des Associations), le cache de mise en forme reste valable. Les « Lieu : » écrits dans une liste (1 sortie) restent à la mise en forme |
| 2026-11-24 | **Concerts : trois niveaux, les soirées habituelles des bars écartées** (chef de projet, après benchmark : Time Out, JDS, Songkick/Bandsintown, office, Fête de la musique) | « Il y a beaucoup de concerts à Fontainebleau, on ne peut pas tout mettre, mais les principaux, pour qu'on ne les rate pas. » `scripts/concerts.js`, appliqué à l'étape 5c du pipeline, après le géocodage (il lit le lieu), fiches non publiées listées au rapport (« 🎸 »). (1) Salles et grands lieux (théâtre, château, églises, conservatoire, Ermitage, L'Escale, La Cartonnerie…) : toujours. (2) Bars et petits lieux : un concert ponctuel annoncé par une source lue ; Gemini seul ne suffit plus. (3) Jamais : même titre au même lieu 3 fois ou plus en 30 jours, étalées sur 14 jours ou plus, hors grands lieux (un festival de 3 soirs ou les concerts de l'Avent à Saint-Louis restent) ; karaoké, blind test, scène ouverte, soirée DJ sans nom ; concert de Gemini seul dont le lien est un réseau social. **Candlelight (Fever) seulement si l'office l'annonce** (lien de l'office, ou fiche vue par l'office dans le run ; rien n'est jugé si l'office n'a pas pu être lu). La question « culture » à Gemini le dit aussi. Essai sur l'agenda du 24/11 : 1 fiche sur 386 écartée, le karaoké du Téléthon à Vernou (règle appliquée telle quelle). Aucun bar n'était publié : aucune source ne les annonce |
| 2026-11-24 | **Page `/sorties/concerts/` : « Concerts à Fontainebleau et alentour »** (chef de projet) | Un thème de plus dans `THEMES` (`generate-pages.js`), choisi sur le titre comme les autres (concert, récital, jazz, chorale, orchestre, opéra, vêpres…, sauf atelier, stage, conférence, salon, cours, chorale participative) ; Fontainebleau d'abord, puis les communes autour. Ce qu'elle montre a déjà passé la règle des concerts (`scripts/concerts.js`) : c'est la page des niveaux 1 et 2. **Premier thème permanent** (`evergreen`) : jamais de tuile sur l'accueil, de pastille « En ce moment » ni de priorité dans les suggestions de l'accueil (`picksOf`), sinon il évincerait les saisons toute l'année ; il reste dans le plan du site, l'index `/sorties/`, les fiches et les pages des communes. Titre sans année (« les prochaines dates ») : la page dure. 28 dates au 24/11. Au passage, troisième fiche des Vêpres de Monteverdi masquée (`EVT_8dfa3d3d0e`, Gemini seul, lien d'accueil) |
| 2026-11-24 | **Jazz au Théâtre : une fiche au lieu de cinq ; l’accueil mène aux pages de thème** (chef de projet : « comment tomber sur la page concerts depuis l’accueil ? En cliquant sur un concert ? ») | Jazz au Théâtre (26-28/11) : gardée `EVT_03cad66ce8` (page du festival, pass, 3 jours), sa description et son horaire repris de festivaldjangoreinhardt.com/jazz-au-theatre/ (programme, ouverture des portes ; le site ne dit pas qui joue quel soir). Masquées : les trois fiches OpenAgenda de La Cave du Jazz, une par soir, et la fiche Gemini « Torracinta & Mathias Lévy Trio, 26/11, 20h30 », invérifiable. Accueil : un lien fixe « Concerts à Fontainebleau et alentour » dans « Idées de sortie » (sans JavaScript, suivi par Google), et sur chaque carte d’une sortie d’un thème un lien vers sa page (« 🎵 Tous les concerts », « 🎄 Tous les marchés de Noël »…). L’accueil ne reconnaît pas les thèmes lui-même : `generate-pages.js` écrit `sorties/themes.json` (adresse, libellé FR/EN, ids des sorties à venir), même règle que `en-ce-moment.json` ; « Noël » en est exclu (trop large), les concerts passent en premier, un lien par carte. Les cartes déjà affichées reçoivent le lien sur place, sans redessiner la carte. Essayé dans Edge sans fenêtre (`?ville=Samois-sur-Seine`) |
| 2026-11-24 | **Géocodage : une commune n’est pas une adresse** (relecture du scan manuel du 24/11) | Le ciné-débat du 24/11 avait enfin son lieu (« Cinéma Ermitage, 6 rue de France ») mais restait au centre de Fontainebleau, marqué exact. Cause : une fiche sans lieu interroge la BAN avec le nom de la commune seul ; la BAN répond par la commune (`type: municipality`, score 0,95), et cette réponse était gardée comme adresse (`venue:fontainebleau`, source `ban`). Une position « ban » compte comme exacte et n’est jamais reprise : le lieu ajouté ensuite ne la corrigeait pas. **93 fiches publiées** étaient ainsi « exactes » au centre de leur commune (53 à Fontainebleau, 12 à Barbizon…), sans la mention « position approximative ». Corrigé : `banSearch()` rend le type, une réponse `municipality` n’est plus acceptée pour un lieu (repli sur le centre de la commune, signalé approximatif) ; les 29 entrées de cache de ce genre sont oubliées au chargement (`isCityCentre()`) ; une fiche « ban » posée pile sur le centre de sa commune est re-géocodée. Essayé sur la BAN : « Fontainebleau » → `municipality` (refusé), « Cinéma Ermitage, 6 rue de France… » → `housenumber`. Au même scan : Jazz au Théâtre et les Vêpres à une fiche, le karaoké écarté, FLC lu ; un doublon de FLC masqué (« RDV de la Forme » du 28/11, la Ville l’a) |
| 2026-11-25 | **Relecture du rapport du scan du 24/11 : six fiches masquées** | Âne Vert Théâtre : quatre fiches DATAtourisme d’un jour (L’Avare le vendredi 27/11, Deux sur la balançoire le 11/12, Dans les coulisses du Père Noël le 18/12, J’ai mangé ma fourchette le 30/12) que le calendrier du théâtre (anevert.fr/calendrier/) n’annonce pas ; toutes quatre étaient dans « Disparu(s) d’un flux qui a bien répondu » : le signal était juste, la date avait été retirée du flux. Les autres dates de ces spectacles ont leurs fiches. « LE LEGS » de la Ville (04/12) masqué, doublon de la fiche de l’office (titre parapluie ☂️, non tranché par le juge). « La Princesse au petit pois » à Nemours (Gemini, lien vers une page d’accueil) masquée : c’est le spectacle du Châtelet-en-Brie, même jour, même heure, même tarif. Jazz au Théâtre et To Your Eternity, aussi listés comme disparus, sont bien maintenus (site du festival, Fnac Spectacles) |
| 2026-11-25 | **Communes déléguées de Moret-Loing-et-Orvanne ; carrousel sans « 0 km » ni « Non spécifié »** (carrousel du 28-29/11) | Le géocodage corrigé la veille a bien fait passer les fiches « ban » de 139 à 49. Le carrousel montrait « Montarlot, 0 km » : Montarlot, Veneux-les-Sablons, Écuelles, Épisy et Moret-sur-Loing sont des communes déléguées que ni la BAN (« Montarlot » → un hameau de Savoie) ni geo.api.gouv.fr ne connaissent comme communes ; la fiche retombait sur le centre de Fontainebleau (`default`). Table `DELEGATED_COMMUNES` (centre du village : rue de l’église ou grande rue, BAN), position marquée approximative comme un centre de commune. `carouselPicks()` écarte toute fiche `default` : sa distance n’a pas de sens. « Non spécifié » ajouté aux tarifs qui n’en sont pas (`NO_PRICE`). Overrides : horaire de Jazz au Théâtre écrit jour par jour (« ; », sinon la carte lisait « 18h30–13h »), marché de Noël d’Avon en « Culture & Ateliers » |
| 2026-11-25 | **Une fiche retirée garde son adresse : la page dit ce qu’on sait** (chef de projet : « le Salon Impérial Chocolat était notre deuxième meilleure page lundi, et la page n’existe plus ») | Masquée le 19/11 (revue 🧪) : dates 2026 recopiées de 2025. Revérifié le 25/11 : le site de l’organisateur montre toujours l’édition 2025, l’office a retiré sa fiche, le château ne l’inscrit pas ; seul Sortiraparis donne 28-29/11/2026, sans programme et aux tarifs de 2025. Pas de réaffichage : une date fausse coûte plus cher. Mais l’adresse, que Google envoyait encore, finissait en 404. Une entrée de `overrides.json` peut désormais porter un `page` (dossier de l’ancienne fiche, titre, dates annoncées `from`/`to`, constat FR/EN) : jusqu’à `to`, `generate-pages.js` (`withdrawnPage()`) écrit à cette adresse le constat, les sorties confirmées de ces jours-là (mêmes cartes que le carrousel), les liens vers le week-end, les marchés de Noël et la commune, et une invitation à signaler une annonce de l’organisateur. Indexable (la question « salon chocolat fontainebleau 2026 » a une vraie réponse), hors du plan du site ; ensuite, 404 comme toute fiche passée |
| 2026-11-25 | **Premier contact avec la direction de la communication de la Ville : présentation du site et du jeu, demande d'un appel** (chef de projet) | Un agent de la mairie a transmis au chef de projet le contact de la directrice de la communication. Courriel envoyé le 25/11 (rédigé avec Claude) : Fontainebleau Live (agenda gratuit FR/EN, 20 km, près de 370 sorties vérifiées dont l'agenda de la Ville, ni compte, ni publicité, ni cookie) et Fontainebleau Live Collection (`/jeu/`, 40 lieux, textes sourcés, événements du jour sur la carte, position gardée sur le téléphone ; habitants, familles, visiteurs, étudiants de l'INSEAD) ; demande d'un échange téléphonique d'une vingtaine de minutes et des priorités de la Ville. **La boutique du jeu n'est pas mentionnée** : un premier contact présente un projet gratuit et d'intérêt local. Distinct du contact technique du flux (72c) |
| 2026-11-25 | **Quêtes de groupe forêt et Barbizon : textes et questions écrits, pas encore jouables** (item 116o, chef de projet : « on a encore deux parcours à préparer pour les groupes ») | Les dix étapes ont un texte sourcé et une question à trois choix : croix du Calvaire (trois croix sous Louis XV, abattues en 1793, relevées en 1805, abattues en 1831, croix actuelle de 1838 ; vue sur la ville, le château et le viaduc d’Avon de 1849 ; l’année des premières croix diffère entre deux documents de l’office, 1735 ou 1755 : non donnée), rocher Cassepot (chaos et esplanade, plus de 200 points de vue dans le massif), caverne des Brigands (creusée par Denecourt, deux entrées, légende des brigands inventée par lui ; source unique, une seconde à trouver ; 1844, vu seulement sur Komoot, écarté), question du Bas-Bréau (ses chênes). Sources : office de tourisme (pages et PDF Cirkwi), fiche AAFF de la Cavalière des Brigands pour le parcours (parking du Bas-Bréau accessible aux bus). Quête en forêt remise dans l’ordre mont Ussy, croix d’Augas, rocher Cassepot, tour Denecourt, croix du Calvaire : 5,5 km à vol d’oiseau, fin au-dessus de la ville, au lieu de 4 km et 2,9 km de retour. Barbizon inchangée (musée, médaillon, Bas-Bréau, caverne, Apremont : 3,3 km, 560 m de retour au parking). Correctif : une étape de groupe en forêt prenait le rayon GPS de la ville (100 m) au lieu de 150 m (`radiusOf`). Pas de `play` tant que le chef de projet n’a pas fait les parcours (temps réel, balisage, départ) ; vendre une sortie dans l’une ou l’autre demande l’ONF (les deux passent en forêt domaniale) |
| 2026-11-25 | **Jeu : la carte sans réseau** (item 116e, chef de projet : « attaque la carte sans réseau ») | En forêt le réseau tombe, et la carte du jeu restait grise : `sw.js` laissait de côté tout autre domaine, donc les tuiles. Désormais (1) `sw.js` garde les tuiles OpenStreetMap **du jeu seulement** (requêtes CORS, `crossOrigin` de Leaflet ; la carte de l’accueil, sans CORS, ne change pas), **cache d’abord**, une exception assumée au « réseau d’abord » : une tuile est une image des rues et des chemins, pas nos données, et elle est redemandée après 14 jours ; cache `fl-tiles` gardé d’une version à l’autre, 2 500 tuiles au plus (les plus anciennes sortent), daté par nous (`x-saved`), l’en-tête `Date` d’une réponse CORS étant illisible. (2) Un bouton **« Garder la carte du coin hors ligne »** sur la fiche d’un lieu en forêt (1 km autour, ~190 tuiles) et avant le départ d’une quête de groupe passant en forêt (les étapes et 400 m autour) : **300 tuiles au plus, au toucher, jamais tout seul** ; les règles d’OpenStreetMap interdisent de télécharger de grandes zones, et une zone de quête pèse ce qu’affiche un joueur qui fait défiler la carte ; quand la zone est trop grande, les zooms les plus proches sont laissés de côté (quête en forêt : jusqu’au 16). Comptés `jeu/offline/spot`, `groupe/offline`. (3) Hors ligne, un bandeau le dit, et les zooms 17 et plus agrandissent les tuiles du zoom 16. (4) La distance dit aussi la **direction** (« à 650 m, vers le nord-est »), calculées sur le téléphone, donc aussi sans réseau. (5) Une page hors ligne avec un paramètre (une invitation `?partie=…`) retombe sur la même page sans lui, et non sur l’accueil. Essayé dans Edge piloté (protocole de débogage) : 9 tuiles gardées après une vue, 186 avec le bouton, page, fiche et carte rouvertes réseau coupé, cache HTTP désactivé ; la coupure simulée par Edge ne touche pas le service worker lui-même, l’essai réel reste à faire sur un téléphone en forêt. Mentions légales : les morceaux de carte gardés sur l’appareil ajoutés à « Sur votre appareil » |
| 2026-11-26 | **Jeu : des récompenses tous les dix niveaux, jusqu'au niveau 60 ; le pack de soutien allégé** (item 116e/116o, chef de projet : « notre XP ne donnait pas de reward… le pack de soutien n'a pas besoin d'être très généreux, en revanche il faut qu'on récompense les joueurs qui progressent ») | (1) **Courbe** : 60 et 180 XP pour les niveaux 2 et 3, puis 120 XP par niveau jusqu'à 60 (7 020 XP). L'ancienne (30·n·(n−1), niveau max 30) mettait le niveau 10 à 2 700 XP quand tout le contenu fixe en rapporte environ 1 800 : aucune récompense n'aurait été vue. Seuils jamais plus hauts qu'avant : personne ne perd de niveau. (2) **Récompenses**, sur l'écran du niveau et dans le profil (verrouillées avec leur niveau) : 10 Renard, 20 Django (avatar dessiné : guitare manouche et notes), 30 Châtelain (le château, cour des Adieux), 40 cadre « Sentiers bleus » (proposé par Claude pour le sixième palier ; les six dessins validés par le chef de projet le 26/11 sur une planche locale), 50 Couronne d'or, 60 Napoléon ; titres Châtelain (30) et Empereur (60). Dessins dans `scripts/live-collection-avatars.js`. (3) **Pack** : 4 avatars et 3 cadres ; renard, Napoléon et couronne en sortent. Qui avait débloqué le pack avant (sauvegarde sans `packV`) les garde (`pack1`), règle du GDD §12.2 ; `/conditions-de-vente/` mis à jour. (4) **Invaders verrouillés au niveau 10 : non retenu**, avis de Claude suivi par le chef de projet le 26/11 (« laisse les Invaders sans verrou » : calque allumé dès le départ, comme avant) : la partie de groupe du centre-ville les compte en bonus pour des joueurs de niveau 1, ils sont l'activité la plus « touriste d'un jour » du jeu, six mosaïques ne font pas une récompense, et verrouiller du contenu irait contre « soyons généreux ». Mesure : `reward/<id>` dans GoatCounter. |
| 2026-11-26 | **Jeu : garder la carte depuis la ville ; tous les calques au niveau 4 ; plus de « Bientôt » sur les groupes** (item 116e, retours du chef de projet) | (1) « En forêt, plus de réseau : c’est en ville qu’il faut télécharger la carte. » Un **bouton sur la carte** (icône de téléchargement, au-dessus du bouton de position) garde la **zone affichée**, d’où qu’on soit : du zoom affiché moins un jusqu’au 17, 300 tuiles au plus (les zooms les plus proches sautent d’abord), zoom 13 au moins (sinon « Zoomez sur la zone de votre sortie »). Une fois la zone gardée, il passe en coche, grisé ; il redevient bouton ailleurs (tuile du centre absente). Compté `jeu/offline/map`. Sur la fiche d’un lieu en forêt et avant une quête de groupe en forêt, le lien devient un **vrai bouton discret** (fond clair, icône) ; quand la zone est déjà gardée, une ligne grise « ✓ Carte du coin gardée sur le téléphone » le remplace. (2) **À partir du niveau 4**, les calques Quêtes, Grimpe et Saison sont allumés par défaut à chaque visite, et s’allument au passage du niveau 4 ; on peut toujours les couper. (3) La mention « Bientôt en partie de groupe » disparaît des quêtes de groupe de la boutique. Essayé dans Edge piloté : 159 tuiles gardées par le bouton de la carte, coche ensuite ; fiche de la tour Denecourt gardée puis rouverte avec la ligne grise ; calques au niveau 1 et au niveau 4 ; boutique sans la mention |
| 2026-11-26 | **Jeu : la version affichée dans le profil** (chef de projet : « comment savoir si j'ai la dernière version quand je lance le jeu ? ») | Le raccourci installé n'est pas une copie : il ouvre `/jeu/`, que `sw.js` redemande au serveur à chaque ouverture (§7 du 23/11) ; réinstaller ne sert à rien, sauf pour une nouvelle icône ou un nouveau nom (Android relit le manifeste à son rythme), et sur iPhone supprimer le raccourci efface la progression. Une ancienne version ne se voit que si l'app est restée ouverte en arrière-plan ou hors réseau. Pour le vérifier d'un coup d'œil, le profil dit « Version du 26/11/2026 à 11:02 » sous la note bêta. La date est celle du dernier changement du **code du jeu**, pas de la reconstruction de nuit : `jeuVersion()` (`scripts/live-collection-page.js`) prend l'empreinte des cinq fichiers `live-collection*.js` (fins de ligne ignorées) et garde la date de `jeu/version.json` tant qu'elle ne change pas. Pas de date tirée de git : les workflows ne récupèrent qu'un commit. Une modification poussée sans régénération locale prend la date de la nuit qui suit |
| 2026-11-26 | **Jeu : les titres suivent les récompenses de niveau** (chef de projet : « l'avatar du niveau 20 c'est Django, le titre du niveau 20 Denecourt… pas de titre au niveau 10 ; de Châtelain 30 à Empereur 60, ça fait un peu gros ») | Titres : Promeneur 1, Flâneur 3, Bellifontain 5, Bleausard 8, **Renard 10** (nouveau), Peintre de Barbizon 12, **Django 20** (à la place de Denecourt), Châtelain 30, **Denecourt 40** (avec le cadre « Sentiers bleus », ses marques), Empereur 60. Chaque avatar de niveau porte ainsi le titre du même nom. **Souverain 50** (avec le cadre « Couronne d'or », accord du chef de projet le 26/11). Les titres se calculent à partir du niveau, rien n'est stocké : un joueur entre 20 et 39 passe de « Denecourt » à « Django », sans rien perdre d'autre. GDD §8 mis à jour |
| 2026-11-26 | **Pages générées : CRLF sur le poste Windows** (chef de projet : « fais en sorte que le générateur écrive en CRLF ») | Après un `node scripts/generate-pages.js` local, git listait des dizaines de pages « modifiées » sans aucune différence de contenu : le dépôt les stocke en LF, le checkout Windows (`core.autocrlf`) les met en CRLF, le générateur les réécrivait en LF. Sous Windows (`process.platform === 'win32'`), `generate-pages.js` écrit maintenant en CRLF, comme le checkout, et compare au fichier existant après conversion : une page inchangée n'est plus réécrite. Jamais en CI (Linux) : du CRLF y serait commité. Jamais pour les `.ics`, déjà en CRLF et gardés octet pour octet (`-text`). Rien ne change dans le dépôt |
| 2026-12-02 | **Carrousel du 5-6/12 choisi à la main : le week-end des marchés de Noël** (chef de projet) | La règle (au plus deux cartes par catégorie, les plus proches d'abord) retenait un seul marché de Noël, le week-end où il y en a dix et où ils sont la nouvelle. Sélection par `PICK` : Samois, Bois-le-Roi (nocturne), château Rosa Bonheur, Fête des Lumières de Moret, La Flûte enchantée. `carouselPrice()` retire le point final (« Participation libre.. » dans le texte alternatif) et écarte « Tarifs » suivi d'un sigle (« Tarifs TMF ») : un nom de grille n'est pas un prix. Overrides : lieux de Samois (capitales), Rosa Bonheur (adresse complète), Moret (commune répétée) ; horaire de La Flûte enchantée (17h, fiche de l'office lue le 02/12). Les overrides n'atteignent `data.json` qu'au scan suivant : le carrousel de la semaine les a appliqués en mémoire. À revoir : une semaine à thème (marchés de Noël) devrait pouvoir lever la limite par catégorie |
| 2026-12-02 | **Le contrôle du flux de la Ville passe dans le scan** (chef de projet : « je croyais qu'on n'avait plus besoin de le faire depuis la réponse de la mairie ») | Le contrôle manuel (item 89) a encore trouvé deux spectacles du Théâtre municipal recopiés par Gemini le 02/12 : le flux de la Ville lu à chaque scan confirme les vraies fiches, mais ne retire pas les fausses. Comme la Ville publie toute la saison du théâtre et que le flux est lu depuis GitHub depuis le 21/11, le scan liste ces fiches dans son rapport (« 🎭 », seulement si le lecteur `ville-fontainebleau` a répondu) : fiche Gemini seule, lieu « Théâtre municipal », à Fontainebleau. Listées, jamais retirées seules : leçon du 28/10 (« La Dictée » était dans l'article des Impériales). La tâche manuelle tous les 15 jours s'arrête ; la revue 🧪 reste |
| 2026-12-02 | **La page du Salon Impérial Chocolat gardée jusqu’au 31/12** (GoatCounter, semaine du 25/11 : 196 visites, +317 %, première page du site ; supprimée le 30/11, ses visiteurs tombaient sur la 404) | Un `page` d’`overrides.json` accepte un `until` facultatif : la page reste en ligne jusqu’à cette date au lieu de s’arrêter aux dates annoncées (`to`) ; passé `to`, le bandeau montre le week-end qui vient (« Ce week-end, autour de Fontainebleau ») au lieu des « jours-là ». Site de l’organisateur relu le 02/12 : toujours la 8e édition (28-30/11/2025), ni date nouvelle, ni report, ni annulation ; le château ne l’inscrit pas. Constat réécrit en date du 02/12. Toujours aucune date publiée qu’on ne tient pas |
| 2026-12-02 | **`robots.txt` refuse les robots d'entraînement d'IA, pas ceux de recherche** (chef de projet, après GoatCounter : 43 visites de chatgpt.com, les réponses reprennent le site sans qu'on ait besoin de venir) | Refusés : GPTBot, Google-Extended, ClaudeBot, CCBot, Applebot-Extended, Meta-ExternalAgent, Bytespider. Admis : les robots de recherche des assistants (OAI-SearchBot, ChatGPT-User, Claude-SearchBot, PerplexityBot), qui citent le site avec un lien ; les bloquer ferait perdre ces visites et la mention de la marque sans empêcher les réponses (un fait ne se protège pas). Choix de principe, sans effet attendu sur le trafic. Suivi mensuel de `chatgpt.com` dans GoatCounter |
| 2026-12-03 | **Rapport d'indexation et performances Search Console relus : rien à corriger, pages de Noël inchangées avant le marché** (chef de projet, après le courriel de Google : 1 180 pages indexées) | Pages non indexées : 404 des fiches passées (268), versions `?lang=en` rattachées à leur canonique (212), redirections `noindex` (24), 37 « explorées / détectées, non indexées », dont les JSON du site, `/mentions-legales/`, d'anciens `/?event=…` et `/foret/` (page saine, en ligne depuis le 02/11 : indexation à redemander). Aucune ne demande de changement. Noël sur 7 jours : pages en position 4,9 à 7,5 mais taux de clic de 0,8 à 2,1 %, alors que titres et descriptions donnent déjà dates et horaires ; l'écart vient vraisemblablement de ce que Google affiche au-dessus (sites officiels, carte, encarts). Retoucher un titre la semaine du pic ferait relire la page au pire moment : relevé à refaire après le 13/12 (item 106 (d)). Chiffres détaillés sous l'item 106 |
| 2026-12-06 | **Noisy en Fête devient une source (lecteur `page`)** (chef de projet, après le courriel de l'association annonçant le premier marché de Noël de Noisy-sur-École, 12/12, 16h-21h, parvis de la mairie) | Le marché n'était dans aucune source. Pas d'ajout à la main : `overrides.json` corrige, il ne crée pas, et une fiche doit venir d'une source lue. Le site de l'association (PHP, texte dans le HTML, `robots.txt` sans interdiction sur les pages publiques) donne date, heures et lieu sur `agenda.php` : seule page lue, sans `follow`. Les affiches jointes au courriel ne sont pas utilisées (aucune image sur les fiches). Scan lancé à la main le même jour, sans les questions Gemini. Écarts relevés sur le site et signalés à l'association dans la réponse : Père Noël à 16 h 30 (17 h dans le courriel), bouton « Réserver ma place » à côté de « Sans réservation ». Après le scan (fiche `EVT_99443a33d4` publiée, titre « Marché de Noël du 12 décembre », point au centre de la commune, « Noël market » en anglais) : entrée d'`overrides.json` (titre « Marché de Noël de Noisy-sur-École », lieu « Parvis de la mairie », description reprise de l'article de l'association, sans l'heure du Père Noël), mairie dans `venues.json` (OSM, 1,2 km du centre), et la traduction de la nouvelle description écrite d'avance dans `translate-cache.json` (« Christmas market ») |
| 2026-12-06 | **Carrousel du jeudi publié automatiquement, avec droit de veto** (chef de projet : « c'est trop manuel », option A) | Revient sur le « sur un clic » du 21/11 (115 d). Un workflow fabrique le carrousel le mercredi soir, ouvre une issue GitHub avec les images et les légendes (l'aperçu, notifié par courriel), et publie le jeudi midi sur Instagram et la page Facebook par l'API officielle de Meta, sauf si l'issue a été fermée avant. Jeton de page dans les secrets GitHub, jamais de mot de passe ; images servies par le site (Instagram les lit à une adresse publique, en JPEG). La règle de sélection ne change pas : sources lues seulement, moins de trois sorties = pas de carrousel. Réglages Meta commencés le 06/12 |
| 2026-12-10 | **Carrousel : quatre créneaux de publication au lieu d'un** (correctif, après le premier jeudi manqué) | Le 10/12, le cron du mercredi est parti avec 14 h de retard et celui du jeudi jamais : rien n'a été publié. GitHub ne garantit pas ses crons. Le job `publier` part sur tout cron autre que la fabrication : jeudi 9 h 41, 13 h 41, 17 h 41 UTC et vendredi 6 h 41 UTC. Sans risque de double publication : le premier créneau réussi ferme l'issue, les labels `publie-*` limitent une reprise à ce qui a échoué. Le droit de veto ne change pas |
| 2026-12-10 | **Carrousel publié le mercredi soir** (chef de projet : « jeudi après-midi ou soir, c'est trop tard ») | Remplace le créneau du jeudi, le jour même du correctif précédent. Fabrication et aperçu mercredi 5 h 23 à Paris (rattrapage 11 h 23, sans effet si un aperçu du week-end existe déjà, même fermé), publication mercredi 18 h 41 (rattrapages 20 h 41 et jeudi 7 h 41). Le droit de veto reste : fermer l'issue dans la journée. Workflow renommé « Carrousel du week-end » |
| 2026-12-14 | **Doublons : une chaîne ne réunit plus deux fiches jugées différentes** (correctif, trouvé pendant la revue 🧪) | Au scan du 14/12, « Dans les coulisses du Père Noël » (Âne Vert, 19-24/12) a disparu du site : une fiche Gemini citant les deux spectacles de Noël du théâtre (`EVT_9c7a19f239`) avait été jugée « même événement » que des variantes de chacun, et `run()` (`dedupe-judge.js`) suivait la chaîne malgré le verdict « différents » entre les deux spectacles. Désormais, un seul verdict « différents » (ou un `keepSeparate`) entre les deux groupes bloque la fusion : un doublon coûte moins cher qu’un événement effacé. Reproduit hors ligne avec l’ancien code, corrigé avec le nouveau |
| 2026-12-14 | **Revue 🧪 : 13 fiches masquées, 13 corrigées** (chef de projet : « vérifie les 23 fiches sur les sites des organisateurs ») | Détail en item 89 et dans les notes d’`overrides.json`. Les erreurs de Gemini sont de trois sortes : une exposition d’une autre ville rattachée au château (Turner est à Lille, « Le Musée Imaginaire d’Oli » au Grand Palais) ; un ancien programme recopié (ANVL : « Samedi 1er février », un lundi en 2027) ; une date inventée là où l’organisateur n’en donne pas encore (CaniTrophy, Ultra Trail). Leçon : « Forêt enchantée », introuvable en recherche simple, est bien annoncée par la Maison des Artisans d’Art ; chercher le site du lieu avant de masquer |
| 2026-12-14 | **Le numéro de la fiche dans les liens Fnac** (chef de projet, après deux ventes Awin sans savoir pour quel spectacle) | `bookingFor()` ajoute `&clickref=<id>` au lien du bouton « Billets » ; Awin rend cette référence dans *Reports → Click References* et dans le détail des transactions. `ticketUrl`, le lien brut du flux, ne change pas : `isTicketUrl()` n’accepte que le format exact. La référence désigne la fiche, jamais le visiteur. Les ventes d’avant restent sans référence |
| 2026-12-14 | **Relecture du scan de 15:53 UTC : 2 fiches masquées, 7 corrigées, et « Disparu(s) d’un flux » moins bruyant** | Les corrections de la revue 🧪 sont passées. « Dans les coulisses du Père Noël » est revenu sous un autre id (`EVT_84682cbd82`), corrigé de nouveau. Masquées : « Damaskus » (Théâtre de Vanves, placée à Thomery par OpenAgenda) et un doublon du marché d’Épisy. Corrigées sur les sites des organisateurs : concert de la Gendarmerie du 17/12 (18h30), gala de glace (deux soirs, 23 et 30/12), randonnée du 20/12 (Rosa Bonheur, pas le Mont Ury). **Correctif** : « The Dark Side of the Moon » et « The Wall » étaient signalés disparus alors que la Fnac les vend sous un titre voisin ; `absorb()` (`dedupe-judge.js`) garde maintenant la date de relevé la plus récente des deux fiches, seulement si la fiche fondue vient d’une source lue |
| 2026-12-14 | **Facebook : plus de lien dans le carrousel, et un texte sans lien pour la page dans `/publier/`** (chef de projet) | Meta limite désormais la page à 2 publications ou commentaires avec lien par mois (message reçu le 14/12 ; au-delà, abonnement Meta One, refusé). Le texte Facebook du carrousel renvoie aux infos de la page, la dernière image affiche toujours l’adresse ; Instagram ne change pas. `/publier/` a deux boutons : pour un groupe (avec lien), pour la page (sans lien) |
| 2026-12-21 | **Jeu vérifié sur place ; page des vacances d’hiver** (chef de projet : « les jeux et quêtes sont vérifiés, le hors ligne marche » ; dates de la zone C données par le chef de projet) | Les 40 lieux passent à « sur place » et « relu » dans `scripts/live-collection.js` (38 prêts ; le Grand Veneur et la caverne des Brigands attendent une seconde source) ; le profil du jeu ne dit plus « questions en cours de vérification ». Les quêtes forêt et Barbizon s’ouvrent en partie de groupe (`play`, chef de projet : « ouvre les quêtes de groupe en forêt, on ne vend rien pour le moment ») : jouables gratuitement avec un code ; les vendre attend l’ONF (116h), les liens de paiement des groupes restent vides. `/sorties/vacances-hiver/` ajoutée à `HOLIDAYS` : du samedi 06/02/2027 à la reprise du lundi 22/02 (même convention que la Toussaint et Noël). Trafic de novembre : environ 4 000 visites, sous le seuil de 5 000 ; suivi mois par mois en 2027 (97 bis clos). |
| 2026-12-21 | **Le jeu se présente comme un « jeu de piste gratuit » pour Google ; page « Que faire avec des enfants à Fontainebleau ? »** (chef de projet : « je veux que Google amène des joueurs vers le jeu » ; item 116q, GDD §14 bis) | Search Console au 21/12 : `/jeu/` indexée mais 9 impressions en trois mois ; sans JavaScript, la page ne contenait que son titre. Sur « jeu de piste Fontainebleau », Google ne montre que des offres payantes (rallye urbain dès 39 €, team building) : aucun jeu de piste gratuit. Fait : sous le jeu, un texte en HTML simple (`aboutHtml()`) avec les trois quêtes sans leurs étapes, les 40 lieux par série, une FAQ en données structurées, un résumé en anglais ; caché une fois le jeu installé. Nouvelle page permanente `/sorties/en-famille/` (thème `evergreen` comme les concerts, règle `FAMILY` des pages de vacances, sans les sorties pour 12 ans et plus, ni les apéros-contes et stages photo que la règle attrapait), avec la carte du jeu en tête ; liée depuis l’accueil, la page du jeu et les fiches des sorties pour enfants. Les cartes et liens « Jouer » disent « Jeu de piste gratuit ». |
| 2026-12-22 | **Adresse complète de l’éditeur sur les mentions légales et les conditions de la boutique** (item 93, reste 1 ; chef de projet, décision prise pour helioso.com le même jour) | Pour un entrepreneur individuel, la LCEN demande une adresse complète, et une boutique (même à prix libre) aussi. Le chef de projet accepte son adresse personnelle **seulement sur les pages légales** : partout ailleurs (pied de page, résumé anglais, pages générées), on garde « Fontainebleau ». Mêmes mentions que https://www.helioso.com/mentions-legales ; la domiciliation reste possible plus tard |
| 2026-12-23 | **Posts à date fixe : Joyeux Noël (24/12) et bonne année (31/12)** (chef de projet, visuels et textes validés) | Un dossier `posts/<date>/` (image JPEG, `post.json`) et le workflow `posts-programmes.yml`, qui réutilise `publish-social.js` (une seule image acceptée dans `posts/`, au lieu de deux au moins pour un carrousel). Quatre créneaux par jour, les crons de GitHub étant peu fiables ; l’issue « Post du <date> » évite le double envoi. Pas de lien sur Facebook (règle du 14/12). Annuler : supprimer le dossier |
| 2026-12-23 | **Carrousel du 26-27/12 fait à la main, avec deux sorties** (chef de projet) | La règle n’en gardait que deux, sous le minimum de trois : pas de carrousel. Vérifié le 23/12 : Actua’Litté (page de la Ville, gratuit sur réservation) et la marche du Rocher Canon (site de l’association, 9h-12h, parking D142) confirmées à la main ; French Twins complet et rando célibataires à l’agenda fermé au public, écartés. Exception d’une semaine, `CAROUSEL_MIN` inchangé |
| 2026-12-23 | **Sortie complète : pastille « Complet »** (chef de projet : à faire sans le lui demander) | Un `price` qui commence par « Complet » (`overrides.json`) affiche une pastille sur les listes du jour et du week-end (`isSoldOut()`), le tarif « Complet » sur la fiche et l’accueil, et écarte la sortie du carrousel. Premier cas : French Twins à Montereau (26/12). La même valeur est portée dans `data.json`, sans attendre le prochain scan |
| 2026-12-23 | **Marché Saint-Louis avancé au jeudi (24 et 31/12) : post et fiches complétées** (chef de projet) | Vérifié sur les deux pages de la Ville. Les fiches existaient ; `overrides.json` ajoute l’horaire habituel et « pas de marché le vendredi ». Post unique pour les deux dates (`posts/2026-12-23/`), lancé à la main le soir même. Le marché hebdomadaire ordinaire reste hors périmètre (item 23) |
| 2026-12-28 | **Bilan de santé : deux fiches corrigées à la source** | « Paisible Retraite » (31/12, Thalie Théâtre) : trois séances complètes, pastille « Complet ». « Concert en famille & Marathon de fantaisies d’opéra » (28/02) : signalé absent de la saison de la Ville, il fait partie du festival Cadences Libres (fiche de l’office) ; deux horaires, 11h et 17h, et lien corrigé. Portées aussi dans `data.json`, sans attendre le scan |
| 2026-12-28 | **Six fiches masquées** (chef de projet) | Quatre réunions administratives (deux permanences d’enquête publique et une réunion photovoltaïque à Épisy, fibre optique à Moret) : pas des sorties. Deux balades ANVL du 30/12, Gemini seul, non revues depuis octobre et non confirmées. `hidden` dans `overrides.json` : supprimer la ligne rétablit la fiche au scan suivant, si une source la donne encore |
| 2026-12-28 | **Trail des Carriers et Cani Trophy : à Villiers-sous-Grez en 2027** (chef de projet : compléter la fiche du trail) | Les deux fiches Gemini les plaçaient à Fontainebleau. Les pages officielles (chronoteam.org) donnent Villiers-sous-Grez les 30 et 31/01, et un nouveau nom pour le trail, « Trail du Rocher Saint-Étienne ». L’ancien nom reste dans le titre : c’est lui qu’on cherche dans Google |
| 2026-12-28 | **Ne plus perdre les pages que Google connaît ; page « Fontainebleau Outdoor Festival »** (chef de projet : « ok ») | La Search Console listait près de 500 adresses en 404. (1) Une fiche terminée dont le titre relève d'une page de saison (marchés de Noël, messes, Halloween, brame, champignons, festival) mène à cette page, qui revient chaque année (`seasonOf()`, `moveTo()`, balise `fl-redirect` = `theme:<slug>`) ; 163 anciennes fiches rétablies depuis git. Les autres fiches terminées restent en 404, sans page équivalente. (2) Une commune de la zone garde sa page quand sa liste est vide (`quietCityPage()`) : elle le dit et montre les sorties des communes à moins de 12 km ; les anciennes communes de Moret et « Vernou » mènent à la commune actuelle (`TOWN_MOVED`). Hors zone (Montereau, Flagy…) : toujours 404. (3) `/sorties/fontainebleau-outdoor-festival/` : l'organisateur n'a publié ni dates ni programme pour 2027, la page le dit et liste les deux épreuves déjà datées. (4) L'extrait Google de chaque page de vacances a ses propres mots (`ideas`) : celui de l'hiver parlait d'Halloween. |
| 2026-12-29 | **Données structurées : champs facultatifs complétés, jamais inventés** (courriel de la Search Console transmis par le chef de projet) | Six avertissements non critiques sur les fiches (aucune erreur). Complétés dans `eventLd()` : prix le plus bas d'une fourchette, disponibilité quand elle est connue (complet, ou gratuit sans réservation), site de l'organisateur (`ORGANIZER_SITES`, liste à la main), description de repli. Laissés vides exprès : `performer`, `validFrom`, et tout organisateur ou prix qu'aucune source ne donne. Trouvé au passage : le billet d'entrée du château (flux Fnac) était publié comme sortie du 1er janvier, jour de fermeture ; masqué, et ces billets sont écartés du flux (`EXCLUDED_TITLES`). |
| 2026-12-31 | **Search Console, « Introuvable (404) » : normal pour une sortie terminée, sauf les adresses de saison déjà redirigées** (courriels transmis par le chef de projet) | Presque toutes les 404 sont des fiches terminées : voulu. Mais une adresse déjà redirigée vers une fiche de Noël, de brame ou d'Halloween était supprimée une fois cette fiche terminée : `seasonOf()` lit maintenant le `<title>` de la redirection, et 65 anciennes adresses sont rétablies depuis l'historique. `redirectPage()` n'envoie plus `noindex`, qui faisait oublier l'ancienne adresse au lieu de la remplacer. Pas de renvoi général des fiches terminées vers la page de la commune : Google le traite comme une fausse page. |
| 2027-01-01 | **Bandeau d’alerte : forêts interdites jusqu’au 04/01 (tempête Éric)** (chef de projet) | Vérifié sur le site de la préfecture (arrêté 2026-CAB-SIDPC-2327). Bandeau sur l’accueil (`#siteAlert`, masqué après `data-end`) et sur `/ce-week-end/`, `/aujourdhui/`, `/balades/`, `/foret/` (`ALERT` dans `generate-pages.js`, disparaît après `until`) ; la marche du 03/01 porte l’avertissement. `post.json` accepte `networks` : ici Facebook seul |
| 2027-01-01 | **Les chiffres du site dans le tableau de bord privé du chef de projet** (« Dashboard Apps Hugo », hors de ce dépôt ; item 118) | Le chef de projet veut voir au même endroit ses jeux et Fontainebleau Live. GoatCounter et Search Console sont lus par une fonction Firebase, toutes les trois heures, sans passer par ce dépôt. Facebook et Instagram sont lus ici (`reseaux.yml`, `scripts/social-stats.js`), car le jeton de Meta n’existe que dans les secrets GitHub ; le robot s’identifie avec le jeton OIDC de GitHub, sans clé partagée. Dépôt et journaux publics : aucun chiffre n’y est écrit ni affiché. Limite : le jeton ne lit ni les J’aime, commentaires et portée de Facebook, ni la portée d’Instagram |
| 2027-01-01 | **« La Reine des Neiges » au château : fin au 31/12** (et séance de 14h), `overrides.json` | La fiche l'annonçait encore le 2 janvier ; la page du château donne « du 19 au 31 décembre ». Trouvé en vérifiant les sorties du week-end |

## 8. Risks & Open Questions

| Risk / question | Mitigation / next step |
|---|---|
| LLM hallucination (dates, prices, venues, URLs) | Validation + URL checks + geocoding flags now; "report an error" link and source attribution planned; manual review of the first weeks of data before outreach |
| 🟠 **Google Search grounding terms** (§3.G): results may only be shown, with Search Suggestions, to the prompting end user; no caching, storing, syndicating or link collection. **Risk accepted knowingly on September 20** | Conditions: dedicated Google Cloud project, billing account and API key (done, item 43); key restricted to the Gemini API; budget alert; `data.json` versioned in git so the site survives a suspension. Exposure grows with visibility — **re-assess before contacting the City or INSEAD**, when DATAtourisme coverage will also be known. **Widened on September 24** (§7): Gemini-sourced events are now published as indexable pages and submitted to Google, with monetisation in view — both conditions of the September 20 acceptance no longer hold. Fallback if the key is suspended: DATAtourisme + OpenAgenda keep ~47 events and their pages. **Plan (Sept 24, item 72):** move to legitimate sources (organisers' own pages read directly, feeds) once they cover ≥ 90 % of published events, measured in shadow mode; the residue stays on Gemini as a known, accepted risk. Obscuring provenance was considered and rejected (§7). Same day: **calendar feeds and a free partner widget** (§3.Y) are two more syndication channels, free of charge. A paid widget would be syndication **for money**: a separate decision (item 71) |
| 🟢 Cost: estimated ≈ $7/month now, ≈ $14/month from January 2027 at a daily cadence (§3.G). **Divided by ~3 by the new cadence** → roughly $2–5/month | Still to be replaced by real run-summary numbers (item 39); budget alert on the dedicated project |
| DATAtourisme CSV schema may change | The probe validates the columns and **fails loudly**, listing the columns actually found, instead of producing an empty report |
| Legal / attribution: reuse of organizers' listings | Always link to the source; consider contacting large sources; prefer structured/open data where available |
| Scheduled workflows can be auto-disabled after 60 days of repository inactivity | Verify how bot commits count; add a keep-alive if needed |
| Model name / API changes (`gemini-3.6-flash`) | Model is configurable via `GEMINI_MODEL`; failure is loud (exit 1) |
| Recall of a single source family (web search only) | Source registry + open data (items 37, 27, 38) |
| Cancelled events stay listed until their end date | Future: stale/`lastSeen` detection, "report an error" feedback |
| Affiliation (item 83, §3.AA): undisclosed commission, a partner price above the official one, revenue on an unconfirmed date | « Lien partenaire » on every button and a funding paragraph on `/nos-sources/`; « même prix » only with `samePrice: true`, checked by hand; never on Gemini-only events; offer matched on venue **and** price wording. To check with the network before going live: whether its tracking cookie needs consent (CNIL) — the site itself sets none |

---

## 9. Roadmap & To-Do List

**Cette section ne liste que ce qui reste à faire.** Tout ce qui est livré est documenté là où
il se comprend : le journal des décisions (§7) dit *pourquoi*, les sections §3 disent *comment*.
Réécrite le 22/09, **nettoyée et re-priorisée le 04/10** : les items livrés (21, 22, 26b, 28,
38, 51b, 51c, 61, 72 étape 2, ménage du 23/09) en sont sortis ; les recherches closes passent en
E pour ne pas être refaites ; l'item 74 (trafic) est éclaté dans les nouveaux items 80, 81 et 70-bis.

État au 29/09 (scan du 27/09) : **290 événements** — sites des organisateurs 132, Gemini 113,
DATAtourisme 24, OpenAgenda 21 —, 60 % de positions exactes, FR/EN, PWA, boucle de signalement
fermée, fiches indexées par Google. Search Console (22-27/09) : 0 → 35 clics/jour, position
moyenne 7, **87 % mobile**, tout le trafic sur les fiches, recherches génériques (« que faire à
Fontainebleau ») en position 46-87. `/ce-week-end/` est la page la plus vue. Comparatif des
sources légitimes : **69 %** (seuil de sortie du grounding : 90 %).

**Ordre du 02/11 — un sujet à la fois (chef de projet : « priorise le backlog et on attaque »).**
Remplace l'ordre du 28/10, dont les lignes faites sont au journal (§7 : 92, 92b, 93, 94, 95, 96,
97, 98, 99, 101, 104 bis). État au scan du 27/10 : **424 événements** (sites 236, Gemini 106,
Fnac 29, OpenAgenda 28, DATAtourisme 25). Trafic : **3 589 visites/mois** (97, 28/10). **Seuil de
la démarche commerciale précisé le 02/11 : 5 000 visites/mois, stables sur 3 mois** (au plus tôt
fin janvier 2027) ; d'ici là, des points d'entrée et des liens entrants, rien à vendre aux
organisateurs.

| Ordre | Item | Pourquoi à ce rang | Effort |
|---|---|---|---|
| 1 | **107. Carnet d'explorateur de la forêt + mini-jeu** — en ligne le 02/11 ; reste le lien Stripe (107) et les itérations du chef de projet (107d) | Idée retenue par le chef de projet : contenu payant à prix libre, page indexable, ressource que les écoles et blogs de parents lient | M |
| 2 | **108. Campagne de contacts** (petites mairies + widget, hébergeurs, public anglophone) — listes par Claude, envois par le chef de projet | Les liens entrants sont l'écart principal avec fontyblog (106) ; le widget doit se propager | M |
| 3 | **72c. ✅ Mairie de Fontainebleau — courriel de relance envoyé le 03/11 ; appel téléphonique le mercredi 11/11 ; au 21/11, aucune réponse. **Réponse le 23/11** : le prestataire du site a ajusté le pare-feu le 21/11 (vérification anti-robot imposée aux serveurs situés aux États-Unis), flux et fiches ouverts ; la Ville demande si la prochaine synchronisation aboutit (heure et message d'erreur en cas d'échec). **Vérifié le 23/11** sur le rapport du run manuel du 21/11 à 23 h 26 : `ville-fontainebleau 84`, sans « copie du … » — le flux est lu directement depuis GitHub. Réponse à la mairie envoyée par le chef de projet le 23/11 (import confirmé, rappel de l'encart gratuit) ; la copie tous les 15 jours s'arrête (101)** (chef de projet) | Seule l'exception rend inutile la copie du flux tous les 15 jours (101) | XS |
| 4 | **39. Coûts — fait le 03/11 : cache des sites, scans Gemini une fois par semaine. Comparatif du 03/11 : Flash-Lite 3.1 refusé pour les dates, adopté pour les fiches de l'office. 19/11 : comparatif relancé avec le candidat par défaut du workflow (3.1) — même refus : 95 dates identiques, 5 différentes, dont les expositions du château ramenées à la date du jour (« Marie-Antoinette et Louis XVI » donnée du 20/12 au 02/01) et un « Noël au Château » sans source. 19/11 : `gemini-3.5-flash-lite` refusé aussi (perd 6 fiches sur 12 du château, débuts au jour même, deux week-ends réduits à un jour). Fin des comparatifs : la hausse du 15/12 est acceptée** | 14,85 € de Gemini du 02/10 au 03/11 ; 102 clos le 03/11 | XS |
| 5 | **106. Passer devant fontyblog.fr** — étape 1 (mesure Search Console), puis maillage vers `/foret/` et `/balades/`. **À faire le 21 ou 22/11, après le scan : contrôle et indexation de la page des marchés de Noël (106 (e))** | L'audience conditionne tout le reste ; 107 et 108 l'alimentent | M |
| 6 | **100. Rapport du 27/10** — point 7 (décision), points 5-6 au prochain scan | Suivi | XS |
| 7 | **97 bis. Relevé du trafic fin novembre** (GoatCounter + Search Console) — relevé intermédiaire fait le 17/11 (item 106) : 4 815 visites sur 30 jours, novembre probablement sous le seuil ; **14/12 : 4 900 visites du 14/11 au 14/12** (Google 1 875, chatgpt.com 160 contre 398 ; accueil 559, marchés de Noël 279, `/jeu/` 26) ; **clos le 21/12 : novembre autour de 4 000 visites**, sous le seuil de 5 000 ; suivi mois par mois en 2027 | Premier des trois mois du seuil | XS |
| 8 | **105, étape 2. Mise en avant payante** — **bloquée** jusqu'au seuil ci-dessus | Rien à vendre avant | S |
| 1 bis | **112. Calendrier de l'Avent de la forêt** (`/calendrier-de-l-avent/`) — page faite le 19/11 ; **14 nouveaux textes relus le 21/11** (4 corrigés), cases ouvertes à partir du 1er décembre | Revient chaque jour de décembre : trafic, recherche « calendrier de l'avent fontainebleau » | S |
| — | ~~**109. Calendrier 2027 illustré**~~ — **abandonné le 20/11** (§7) : 0 paiement sur les fiches et le carnet ; plus tard, éventuellement en version imprimée | — | M |
| 1 quinquies | **116. Fontainebleau Live Collection** (ex-Bleau Quest) (jeu de collection géolocalisé, [GDD](Live-Collection-GDD.md)) — maquette faite le 20/11 ; M1 prototype jouable en 4 à 6 semaines, après les décisions 116b | Le sujet du chef de projet (jeu vidéo) ; une expérience, pas une information ; l'agenda en direct comme avantage unique | L |
| 1 sexies | **115. Carrousel du jeudi** (`scripts/carousel.js`) — fait le 20/11 ; publier chaque jeudi, puis le faire évoluer (contenu personnel, vidéo) | Devenir un compte local suivi : la visibilité que les ventes futures demandent | XS / semaine |
| — | **114. Test de demande des professionnels** (`/professionnels/`) — en ligne le 20/11 ; relevé des `pro-contact` et `pro-promo` mi-janvier | Mesurer qui demande quoi avant de construire ; démarchage direct en 2027 si personne ne se manifeste | XS |
| 1 quater | **113. Spectacles à offrir pour Noël** (`/sorties/offrir-un-spectacle/`) — en ligne le 20/11 ; relevé des clics `booking-click` début janvier | Affiliation sur ce que les visiteurs font déjà ; recherche « idée cadeau » de décembre | S |
| — | ~~**110. Jeu de piste en ville pour les anniversaires**~~ — fondu dans 116 le 20/11, puis remplacé par Bleau Quest | Idée C du 02/11 | — |

Restes du chef de projet, hors ordre : déclarer les paiements des fiches comme recettes d'Helioso
(104 bis) — plus tard, aucun paiement reçu au 20/11.

- [x] **92. Clos le 03/11** : le chef de projet a écrit au Domaine de Courances, qui a répondu et
  remercié. Historique ci-dessous.
- **92. « Les Feux de Courances – Festival Médiéval Immersif » (`EVT_426d83189b`) — signalé
  le 27/10 par le formulaire** : « Ce site est frauduleux, aucun événement festif médiéval n'est
  organisé au Domaine de Courances. Le Domaine décline toute responsabilité et vous invite à
  supprimer ce faux événement. » **Traité le 28/10 (§7)** : fiche Gemini seule, publiée du 12 au
  18/10 (sortie seule une fois la date passée), lien vers une fausse billetterie ; id masqué et
  domaine refusé (`BLOCKED_HOSTS`). Courances : 4 variantes masquées, `EVT_7248f9339d` gardée.
  Lecteur `courances` en pause depuis le 05/10 : site Wix rendu en JavaScript, il le reste.
  **Reste, chef de projet** :
  - Répondre au Domaine ? Le formulaire ne donne pas de contact ; `info@domainedecourances.com`
    (le site précise qu'aucun message téléphonique n'est pris). Proposition : fiche retirée,
    domaine bloqué, excuses — et leur signaler que le faux site vend des places en leur nom.
  - [x] Signaler `feuxdecourances.com` — **fait le 28/10** sur PHAROS
    (internet-signalement.gouv.fr) et chez Cloudflare (registrar et hébergeur du domaine).
  - Vérifié au scan forcé du 28/10 : les 7 fiches masquées ont disparu. **Mais une 6ᵉ variante
    Gemini de Courances est apparue** (`EVT_3ac5e09c43`), masquée le même jour : un masquage par
    id ne tient pas contre un titre reformulé — c'est la famille 1 de l'item 94.
  - [x] **92b. Âge du domaine — fait le 28/10 (§7)** : `scripts/domain-age.js`, fiche Gemini seule
    sur un domaine de moins de **120 jours** (choix du chef de projet) **non publiée**, listée dans
    le rapport (« 🆕 »). Essai du 28/10 : la fausse fiche de Courances aurait été arrêtée le 12/10
    (94 jours) ; sur 112 fiches Gemini seules (46 domaines), une seule écartée — et elle citait
    notre propre site (`EVT_19dc3f9082`), d'où `fontainebleaulive.fr` dans `BLOCKED_HOSTS`.
    **Au prochain scan** : vérifier la ligne « 🆕 » du rapport et que `domain-age-cache.json`
    est commité par le bot.
- [x] **93. Page `/mentions-legales/` — faite le 28/10 (§7).** Écrite à la main, sans script ;
  liée depuis l'accueil (clé `legalLink`), les pages générées, `404.html` et `/widget/integrer/`.
  **Reste, chef de projet** : (1) ~~l'adresse de l'éditeur se limite à « 77300 Fontainebleau »~~ **réglé le 22/12** : adresse complète de l'éditeur sur `/mentions-legales/` et `/conditions-de-vente/`, alignée sur helioso.com (§7) ; texte d'origine : — pour
  un entrepreneur individuel, la LCEN demande une adresse complète (domicile ou domiciliation).
  **28/10 : pas d'adresse personnelle** (chef de projet) — options : société de domiciliation
  (~10-30 €/mois) ou adresse professionnelle existante (coworking qui domicilie). À trancher ;
  (2) « conservées le temps de traiter le signalement » engage : purger de temps en temps la
  feuille de réponses du formulaire. Texte d'origine — Page `/mentions-legales/` (mentions légales + confidentialité), liée depuis le pied de
  page de l'accueil et des pages générées, avec « © 2026 Fontainebleau Live ». Mentions :
  éditeur (dénomination, forme, siège, SIREN, TVA — à fournir par le chef de projet), directeur
  de la publication, hébergeur (GitHub Inc.). Confidentialité : formulaire de signalement
  (contact facultatif, Google Forms), GoatCounter (sans cookie), liens partenaires (cookies posés
  chez le partenaire), aucun compte, aucune publicité. **Pas de CGU** : non obligatoires, un
  paragraphe sur la fiabilité des données et l'affiliation suffit. Benchmark du chef de projet le
  28/10 : les sites comparables affichent tous ces liens en pied de page.
- [ ] **94. Doublons restants — traité le 28/10 (§7), reste à vérifier au prochain scan.** Trois
  règles : (A) une fiche liée à la même page qu'une période qui contient ses dates, titre strict,
  y est rangée — toutes sources, fiches stockées comprises (simulation : 15 fiches) ; (B) période ⊃
  jour soumis au juge (Tyreek, Nocturne, bryologie…) ; (C) Gemini seul contre une source vérifiée,
  même commune : fusion dans le doute, la fiche vérifiée gagne et garde ses dates (24 paires à
  juger au prochain scan, dont 15 verdicts « non » redemandés). Marchés de Noël Gemini de
  Fontainebleau (12-14/12, 18-20/12) masqués. **Au prochain scan** : lire « 📎 Dates rangées » et
  « 🧩 Doublons jugés » ; une fusion à tort se défait par `keepSeparate`.
  - [ ] **Marché de Noël de Fontainebleau — dates à confirmer, à ne pas perdre (chef de projet,
    28/10).** En ligne : la fiche de l'office de tourisme (`EVT_cdf020a3aa`, 11-13/12). Les deux
    fiches Gemini masquées (12-14/12, 18-20/12) ne prouvent rien. Confirmer les dates auprès de
    la Ville ou de l'office (fin novembre au plus tard) ; si elles diffèrent, corriger par
    `fields` dans `overrides.json`, et ajouter tout autre marché confirmé.
  Relevé d'origine — Une fiche par séance
  est voulue (§3.I) ; ne comptent ici que les paires qui se chevauchent. Cinq familles :
  1. **Gemini qui se répète** : Courances ×5 (voir 92), concert Tyreek McDole ×3 (Jazz au
     Théâtre), appartements royaux ×2, initiation à la bryologie ×2, Nocturne du Pays de Nemours
     ×2, « Les oiseaux en hiver » ×2 (Fontainebleau / Champagne-sur-Seine).
  2. **Gemini contre un site** : Boudoirs de Marie-Antoinette, expo Christoff Debusschere
     (Barbizon), visite « Biodiversité » du 22/11.
  3. **Une fiche « période » qui couvre ses propres séances** : École militaire d'équitation
     (10/10-19/12 + 4 dates), « Images dirigées » à Melun (20-27/01 + 3 dates), « Les insomnies de
     Molière » (31/10-01/11 + 01/11).
  4. **Deux fiches de la même source** : Meeting d'Automne TDA, semaine de réduction des déchets
     (Moret), illuminations d'Héricy, Halloween de l'agenda CCMSL publié à Montigny **et** à Moret.
  5. **Dates contradictoires** : marché de Noël de Fontainebleau — office de tourisme 11-13/12,
     Gemini 12-14/12 (« Grand Marché de Noël de la Cité Impériale ») et 18-20/12.
  Méthode : d'abord comprendre pourquoi le juge (§3.W2) et `isSameOccurrence()` laissent passer
  les familles 1 à 3, corriger la règle, et ne masquer à la main que le reste.
- [x] **95. Mesuré le 28/10.** Agenda fontyblog du 28/10 au 22/11 : **62 événements, presque tous à
  Fontainebleau ; ~40 chez nous, 22 absents.** Sur les 22, **16 sont dans le flux RSS de la Ville**
  (lu le 28/10 depuis le poste du chef de projet) : loto des pompiers, thé dansant du CCAS, don du
  sang, médiathèque (médiation numérique, Actua'litté), sortie de résidence au Théâtre, conférence
  à l'Hôtel de Ville, expositions (Ivan Loncle, Art de vivre au XVIIIᵉ, Olivier Long), Coupe de
  France de wushu, cafés des transitions, brocante de l'EHPAD… Deux hors périmètre (salon de
  l'emploi, croissant Marie-Antoinette des boulangeries) ; le reste, longue traîne (expo
  Artmosphère, ateliers du Bréau). **Conclusion : le manque, c'est 72c.** Pas de contournement du
  pare-feu (§3.Z2) : l'argument part dans la relance du 03/11. Vu aussi : les ciné-débats de
  l'Ermitage (3, 12, 17/11) sont chez nous sous un titre générique (« Séances débats à
  l'Ermitage ») — le titre du film manque. Texte d'origine — **95. Événements manquants — comparer avec fontyblog.fr** (agenda :
  `https://fontyblog.fr/en/all-events-4/`, centré sur Fontainebleau). Exemple relevé le 28/10 :
  **« Chasse aux bonbons et concours de déguisements » de l'UCAIF** (union des commerçants), sam.
  31/10 à 14 h 30, place de la République — absent du site. À faire : relever leurs événements
  sur 3 semaines, compter ceux qui nous manquent, et pour chacun dire quelle source aurait dû le
  trouver. Piste probable : beaucoup viennent de l'agenda de la Ville, que notre robot ne lit
  pas (HTTP 418, 72c). Ne pas lire fontyblog lui-même comme source (contenu d'un tiers, rédigé).
- [x] **101. Close le 23/11 : la Ville a ouvert son pare-feu le 21/11 (72c), le lecteur `city-rss` lit le flux à chaque scan. Plus de copie en séance ; `city-feed-snapshot.json` reste comme filet (repli ≤ 35 jours, puis inactif), le script et `install-city-robot.ps1` restent en sommeil ; la tâche planifiée du poste du chef de projet, restée active (copie poussée le 05/12), **désactivée le 06/12**. `check-city-feed.js` peut désormais tourner de n'importe où (contrôle de l'item 89).** Historique : fait le 28/10 (§7). Depuis le 03/11, sans tâche planifiée : Claude lance la copie en séance sur le poste du chef de projet tous les 15 jours, avec le contrôle de l'item 89 (copies du 11/11 et du 21/11, prochaine le 05/12 ; `node scripts/snapshot-city-feed.js`, qui copie si la dernière a 14 jours, `--force` sinon).** Texte du 28/10 :
  `scripts/snapshot-city-feed.js` (robot local) : tâche planifiée Windows quotidienne, travail
  seulement si la copie a 14 jours ou plus (un jour PC éteint se rattrape) ; clone réservé, commit
  « 🤖 Agenda de la Ville : copie du … », push (rebase et nouvel essai si le bot GitHub a poussé
  entre-temps). Le lecteur `city-rss` lit `city-feed-snapshot.json` quand la lecture directe
  échoue, si ≤ 35 jours ; rapport : « ville-fontainebleau N (copie du JJ/MM, item 101) ». Essais
  du 28/10 : flux lu (127 événements), repli testé (93 dans la fenêtre ; copie de 57 jours
  refusée). **Reste, chef de projet** : lancer une fois
  `powershell -ExecutionPolicy Bypass -File scriptsinstall-city-robot.ps1` (la création de la
  tâche est refusée à Claude par le mode automatique : action persistante sur le poste) ; puis
  vérifier au scan suivant la ligne `ville-fontainebleau`. Le PC doit être allumé et la session
  ouverte une fois tous les 15 jours environ. Proposition d'origine — routine mensuelle. Le flux RSS répond depuis une connexion domestique, pas depuis
  GitHub (418, 72c). Proposition de mise en œuvre :
  - `node scripts/snapshot-city-feed.js`, lancé à la main (ou par le Planificateur de tâches
    Windows) depuis le poste du chef de projet : une lecture du flux, même User-Agent que le
    robot, copie écrite dans `city-feed-snapshot.xml` (commitée) avec sa date.
  - Le lecteur `city-rss` (`sources.js`, déjà écrit) lit cette copie quand la lecture directe
    échoue, **si elle a moins de 35 jours** ; au-delà, la source reste ❌ comme aujourd'hui. Les
    fiches gardent le lien de leur page sur fontainebleau.fr. Ligne du rapport : « copie du JJ/MM ».
  - Fréquence : mensuelle (chef de projet). À trancher au moment de coder : tous les 15 jours,
    dans la même commande que le contrôle de l'item 89 — une seule routine, et les annulations
    vues deux fois plus vite.
  - La relance de la mairie (72c, 03/11) reste utile : seule l'exception donne une lecture
    quotidienne. Le jour où `ville-fontainebleau` passe ✅, la copie s'arrête.
  - Mettre à jour la note de `ville-fontainebleau` dans `sources.json` et `/nos-sources/`.
- [ ] **96. Search Console — relevé du 28/10 (§7).** 3 mois : **1 690 clics, 20 100
  impressions** (CTR 8,4 %) ; 28 derniers jours : 1 580 clics (+1 224 %), 18 600 impressions,
  France 99 %. Pages : **760 indexées**, 204 non indexées — alternative canonique 83, 404 59
  (fiches terminées), noindex 9 (anciennes adresses redirigées), **« Découverte, non indexée » 46**
  (51 le 12/10), « Explorée, non indexée » 7 : toutes voulues sauf les deux dernières. Sitemap lu le
  27/10, 442 pages. Événements : 57 valides, 0 erreur ; avertissements seulement (`performer` 57,
  `offers` 44, `organizer` 29, `organizer.url` 28, `availability`/`validFrom` 13, `description`
  11). Pages qui amènent le trafic : `/sorties/halloween/` 188 clics, `/sorties/brame-du-cerf/` 83,
  fiche du Championnat CCE 75, `/sorties/vacances-toussaint/` 61, accueil 43. Requêtes : « brame du
  cerf fontainebleau 2026 » 39/76, « fontainebleau live » 36/68, « halloween fontainebleau »
  31/197, « marche de noel fontainebleau 2026 » 21/102, **« le bouchon de nemours 2026 » 10/390**
  (événement passé, piste « événements annuels » de 87).
  - [x] **Trouvé et corrigé le 28/10 : Google montrait l'accueil en anglais** (« What's on in
    Fontainebleau? ») — `initialLang()` lisait la langue du navigateur, et Googlebot rend en en-US.
    Français par défaut, comme les pages générées depuis le 04/10 (§7).
  - **Décisions tirées du relevé** : 81 marche (Halloween, Toussaint, brame) → Noël est le suivant
    (`/sorties/marches-de-noel/` existe ; la requête fait déjà 102 impressions). 91 **pas encore** :
    « Découverte, non indexée » baisse (51 → 46) — revoir fin novembre. Avertissements Événements :
    rien à faire, ce ne sont pas des erreurs, et inventer un `performer` serait contraire à §5.
    Mée-sur-Seine (80) : peut partir, la période de mesure est close.
  - [x] **Mesure de 80, relevée le 28/10** (pages contenant `/evenements/`) : 22/09-04/10 (13 j) :
    333 clics, 6 630 impressions, **CTR 5 %**, position 7,7 ; 05/10-26/10 (22 j) : 956 clics,
    12 400 impressions, **CTR 7,7 %**, position 6,7. Par jour : 26 → 43 clics. **Les nouveaux
    titres restent** ; pas de deuxième variable à essayer. Réserve : la position a gagné un rang
    sur la même période, ce qui explique une part du CTR. Correctif poussé et indexation de
    l'accueil demandée le 28/10.
  - [ ] **Reste, chef de projet** : (2) 76/86/87 : filtre « Requête »
    contenant « que faire », onglet « Pages » (accueil, `/que-faire/`, `/que-faire/fontainebleau/`)
    ; (3) dans 2-3 semaines, vérifier que le titre de l'accueil est revenu en français (inspection
    de l'URL → « Demander une indexation » accélère) ; (4) les e-mails d'octobre, non relevés.
- [x] **97. GoatCounter — relevé du 28/10 (§7).** **3 589 visites du 28/09 au 28/10**, dont
  **1 430 du 21 au 28/10** (Halloween + Toussaint : pic de saison). Seuil de §3.AB (~5 000/mois)
  **pas atteint** ; le rythme de la dernière semaine l'atteindrait. Pages du mois : accueil 351,
  `/sorties/vacances-toussaint/` 236, `/sorties/halloween/` 230, `/ce-week-end/` 142, fiche du
  Championnat CCE 118, `/que-faire/fontainebleau/` 44, `/sorties/brame-du-cerf/` 43. Origine
  (semaine) : Google 33 %, **chatgpt.com 9 %** (135), inconnu 9 %, DuckDuckGo 2 %, **Facebook
  absent**. Appareils : téléphones 78 %, iOS 43 %, Android 36 %. Clics du mois : **`event-click`
  518** (lien de l'organisateur ; CCE 34), **`booking-click` 11** (billet du château ×6 environ,
  Fnac ×2), **`visit-click` 0**. Revenu d'affiliation au niveau estimé (0-5 €/mois).
  - **Revoir fin novembre** (après la Toussaint) : visites du mois ; si ≥ 5 000 deux mois de suite,
    rouvrir la mise en avant (§3.AB). Suivre chatgpt.com comme source à part entière.
  - **01/11, chef de projet : octobre a largement dépassé 5 000 visites** (Halloween et le week-end de la Toussaint). Chiffre exact et pages du mois à relever dans GoatCounter ; novembre dira si le niveau tient hors saison. La monétisation est ouverte sans attendre le deuxième mois (§7, item 105).
  - Le bloc « À visiter » (`visit-click`) n'a eu aucun clic en un mois : à regarder avant d'y
    ajouter des offres.
- [ ] **98. Plus de mesure en vue de monétiser — tranché le 28/10 (§7) : plus tard.** D'abord
  passer **5 000 visites/mois** (GoatCounter : 3 589 du 28/09 au 28/10, item 97). Ce jour-là, la
  mesure qu'exige la monétisation sera ajoutée **avec un bandeau de cookies** (CNIL), ce qui
  revient sur la décision du 21/09 « aucun cookie » : mettre à jour `/mentions-legales/` le jour
  même. D'ici là, GoatCounter (sans cookie) et les rapports des partenaires suffisent.
- [x] **102. Clos le 03/11** (rapports du 31/10 et du 03/11) : pas de recul visible avec la réflexion
  basse. Scan du 03/11 : 0,54 $ estimés (0,93 $ le 28/10) ; 463 fiches ; juge : 31 fusions, les 20
  relues sont justes (Ganne garde ses deux dates, 14-15/11) ; sites : 383 fiches sur 17 sites lus,
  aucun nouveau tombé à 0 hors saison finie ; villages sauté comme prévu (lancé le 31/10, le champ
  n'existant pas le 28/10). Les économies suivantes sont à l'item 39 (§7 du 03/11). Texte d'origine —
  **102. Revue des économies de l'item 39 — au premier scan après le 28/10, puis au suivant
  (chef de projet inquiet pour le juge des doublons et la mise en forme ; la traduction, non).**
  Comparer au rapport du 28/10 (dernier scan avec la réflexion par défaut) :
  - **Coût** : ligne « 💶 », par étape. Le scan villages doit être « ⏭️ » au premier scan et
    revenir au second.
  - **Mise en forme des scans** : événements bruts par scan (tableau du rapport) ; fiches perdues
    ou mal datées ; part des « dates à vérifier » (79b). Un scan qui rend nettement moins
    d'événements pour autant de recherches est le signe à chercher.
  - **Juge des doublons** : lignes « 🧩 Doublons jugés » et « 📎 Dates rangées » ; relire chaque
    fusion. Une fusion à tort supprime une fiche (pire qu'un doublon) : à la première, revenir en
    arrière. Le cache `dedupe-cache.json` garde les anciens verdicts, seuls les nouveaux sont
    jugés avec la réflexion basse.
  - **Lecture des sites** : fiches par site, comparées au 28/10 ; sites tombés à 0.
  - **En cas de recul** : la réflexion se règle par appel, pas tout ou rien. Rendre le niveau
    par défaut au seul juge, ou à la mise en forme, et garder l'économie ailleurs (traduction).
    En urgence, `GEMINI_THINKING_LEVEL=default` dans le workflow revient sur tout.
- [ ] **99. Lien « Soutenir le site »** (idée du chef de projet, 28/10 : coût de maintenance
  annoncé ~500 €/an). Réserves : la structure est une entreprise, un « don » y est un revenu
  déclaré, sans reçu fiscal ; **le coût affiché doit être vrai** (domaine ~10 €/an, Gemini ~110 $/an
  au rythme du rapport du 27/10, hébergement gratuit) ou dire qu'il compte le temps passé ; un
  simple lien (Ko-fi ou lien de paiement Stripe), sans widget tiers, dans « Comment le site est
  financé » sur `/nos-sources/`. Après 39.
  - **Correction du 28/10 (chef de projet)** : le coût réel ne se limite pas à Gemini et au domaine.
    Frais directs : Gemini (~13-15 €/mois, ~25-30 €/mois à partir de janvier, item 39), domaine
    (GoDaddy), abonnement Claude (développement). Frais partagés avec l'activité d'Helioso :
    connexion, bureau, ordinateur, licences, électricité, chauffage, charges de l'entreprise — et
    le temps passé. Les ~500 €/an annoncés sont donc **un minimum**, pas une exagération.
    Formulation proposée, toujours vraie : « Le site coûte au moins X € par an en frais directs
    (recherche par IA, nom de domaine, outils de développement), sans compter le temps passé ni le
    matériel. » Chiffres du chef de projet (28/10) : domaine ~10-12 €/an, Claude 20 €/mois.
    **Frais directs ≈ 500-600 €/an à partir de 2027** (Gemini 250-350 selon l'item 102, domaine 12,
    Claude 240) ; plancher affiché : **400 €**, vrai même si les économies de 39 réussissent.
  - [x] **Préparé le 28/10 (§7), inactif** : constante `SUPPORT` dans `generate-pages.js`
    (`url` vide = rien d'affiché). Paragraphe et bouton « Soutenir Fontainebleau Live » sous
    « Comment le site est financé » sur `/nos-sources/`, clic compté (`support-click`). « Soutien »,
    jamais « don » : l'éditeur est une entreprise, pas de reçu fiscal (dit sur la page).
  - [ ] **Reste, chef de projet** : créer le lien de paiement (recommandé : **Stripe Payment Link**,
    « le client choisit le montant », au nom d'Helioso ; Ko-fi possible) et me le donner. Le même
    jour : `SUPPORT.url`, Stripe nommé dans `/mentions-legales/` (tiers après le clic), et le
    soutien déclaré comme recette d'Helioso.
  - **28/10, chef de projet : Stripe retenu, mais le lien reste inactif — à retravailler (item
    103).** Un appel au soutien sec détonne à côté de liens d'affiliation : le visiteur doit
    recevoir quelque chose en échange.
- [ ] **103. Que pourrait apporter le paiement à un visiteur ? (idées du chef de projet, 28/10 —
  à travailler avant d'activer 99).** Première lecture, à discuter :
  | Idée | Ce qu'elle demande | Première lecture |
  |---|---|---|
  | T-shirt « Fontainebleau » | Logistique | Impression à la demande (aucun stock) ; marge faible, mais fait connaître la marque. Pas de logo du château ni de l'ONF |
  | Service spécial | À définir | **Alertes et sélection de la semaine par e-mail**, par commune ou par thème, tirées de `data.json` : utile, peu de travail. Il faut un service d'envoi et le RGPD (inscription, désinscription). Gratuit d'abord, pour faire l'audience ; payant ensuite (formule « plus ») |
  | Réduction chez un commerçant | Partenariats | « Carte ami de Fontainebleau Live » avec l'union des commerçants (UCAIF, vue dans l'item 95) : rapporte aux deux côtés, mais il faut démarcher et suivre les accords |
  | Mot sur un blog ou livre d'or | Modération | Peu de valeur pour le visiteur, et tout texte publié est à relire (contenu hostile, §5). Écarté sauf meilleure idée |
  | Ajouter un événement | Relecture | **Payer pour être listé abîme la confiance** : l'agenda vaut parce qu'il ne dépend pas de qui paie. Mieux : ajout gratuit par un formulaire, relu ; payant seulement une relecture accélérée |
  | Mettre en avant un événement | Règles de §3.AB | Déjà prévu (mise en avant, à partir de ~5 000 visites/mois) : c'est un produit pour les organisateurs, pas pour les visiteurs. Toujours marqué « mis en avant » |
  | Accueil « privé » à Fontainebleau | Temps du chef de projet | Ne passe pas à l'échelle. Une visite guidée dans un monument demande la carte de guide-conférencier : à vérifier avant d'aller plus loin |
  | Formule « gold » VIP | À définir | Il n'y a pas de publicité à retirer. Contenu possible : alertes avant tout le monde, sélection personnalisée, le téléchargement ci-dessous |
  | Téléchargement : visites, balades en forêt | Écriture | **Guides PDF** (« un week-end à Fontainebleau », « 5 balades en famille », « Fontainebleau sous la pluie ») : vendus une fois, sans stock. Concurrence des topo-guides (Amis de la Forêt, office de tourisme) : viser ce qu'ils n'ont pas, l'agenda du moment. **Pas d'itinéraire inventé par l'IA** : il faut le parcourir |
  - **Contenu proposé par le chef de projet (28/10)** : trois fiches PDF écrites et parcourues
    par lui — « 3 heures en ville : mon parcours idéal », « Mes 3 balades à vélo préférées (1 h,
    2 h, 3 h) », « En voiture : mon parcours idéal (3 h) ». C'est la piste « guides PDF » ci-dessus,
    avec ce qui manque aux topo-guides : une voix, des choix assumés. À prévoir : carte et
    distances vérifiées, mise à jour annuelle (horaires, travaux, fermetures), et pour les deux
    parcours les plus courus un renvoi vers l'agenda du jour (« ce week-end sur le parcours »).
  - Suite : **item 104** (les trois guides, à préparer).
  - **Benchmarks, à vérifier avant de décider** : bleau.info (site d'escalade de Fontainebleau, financé par les dons de ses utilisateurs) ; les agendas de ville à newsletter (formule gratuite, puis payante) ; les guides de ville vendus en PDF ou en application ; les cartes de réduction des unions commerciales.
  - **Première recommandation** : distinguer les **organisateurs** (mise en avant, widget premium, §3.AB) des **visiteurs**. Côté visiteurs, dans l'ordre : (1) la sélection par e-mail, gratuite, qui crée l'audience ; (2) les guides PDF ; (3) la carte de réduction avec les commerçants. Le soutien sec de 99 reste une option, une fois une contrepartie en place (« soutenir = recevoir la sélection plus tôt », par exemple).
  - Décision et chiffrage : chef de projet, après 100. Le RGPD et `/mentions-legales/` évoluent avec toute collecte d'e-mails.
- [ ] **104. Trois guides PDF « mes parcours » — à préparer bientôt (chef de projet, 28/10).**
  Écrits et parcourus par le chef de projet, en son nom : c'est leur valeur.
  1. **« 3 heures en ville : mon parcours idéal »** — à pied, dans Fontainebleau.
  2. **« Mes 3 balades à vélo préférées »** — 1 h, 2 h et 3 h.
  3. **« En voiture : mon parcours idéal (3 h) »** — autour de la forêt, villages et sites.
  Pour chacun : une carte (fond OpenStreetMap, attribution), distances et durées mesurées sur
  place, points d'arrêt avec horaires d'ouverture, où se garer, où manger ; une ligne « vérifié le
  JJ/MM/AAAA » et une relecture par an. Un lien (QR code) vers la page de la commune ou
  `/ce-week-end/`, pour l'agenda du jour sur le parcours. Version anglaise : plus tard, pour les
  visiteurs étrangers (INSEAD, touristes).
  - **Rôle de Claude** : mise en page (HTML → PDF, sans dépendance), cartes, relecture,
    traduction ; **jamais d'itinéraire ni d'adresse inventés** (§5).
  - **Diffusion à trancher** (avec 99/103) : gratuit contre e-mail, vendu (Stripe), ou offert en
    remerciement d'un soutien. Une page par guide sur le site, indexable, avec un extrait.
  - **30/10 : fiche n°1 « Fontainebleau à pied » faite** par le chef de projet (Google Docs, 2 pages,
    carte retravaillée sous Krita, 2 illustrations). **Version anglaise** « Fontainebleau on foot »
    faite par Claude : HTML imprimé en PDF par Edge, même mise en page. Fichiers **hors du dépôt**
    (le dépôt est publié tel quel par GitHub Pages) : `DesktopHeliosoFontainebleauLiveFiches`
    (`Fiche_Fontainebleau_a_pied_v2.pdf`, `Fiche_Fontainebleau_a_pied_EN.pdf`, source dans `EN`).
  - **À corriger avant toute diffusion** : mention « © les contributeurs d'OpenStreetMap » sur la
    carte française (licence ODbL, ajoutée à l'anglaise) ; droits des illustrations (faites à
    partir de quelles images ?) ; faits à vérifier — théâtre 1905-1912 et style, hôtel de ville
    1864, Aigle Noir « ancien hôtel de Retz », WC de la cour d'honneur, marché 7 h-13 h, « rue
    Grande vers l'ouest » (la carte va vers le château) ; château fermé le mardi (intérieur) et
    horaires du parc selon la saison, à ajouter.
  - **Diffusion recommandée (30/10)** : (1) **gratuite, sans e-mail**, une page indexable par
    fiche (`/balades/…`, texte des étapes en HTML pour Google, PDF en lien, téléchargements
    comptés) et **le bouton « Soutenir » de 99 sous la fiche** : la contrepartie qui manquait ;
    (2) quand la lettre d'information existera (103), la fiche devient le cadeau d'inscription ;
    (3) le revenu réel est **B2B** : la série imprimée ou aux couleurs d'un hébergeur (hôtels,
    gîtes, chambres d'hôtes), forfait annuel. Vendre la fiche seule (2-3 €) rapporterait peu et
    lui ôterait le référencement et le partage.
  - **30/10, chef de projet : v3 française (coquilles et points de vérification corrigés). Tranché :
    gratuite, avec le bouton « Soutenir » (99) ; le parcours exact (page, téléchargement, soutien)
    reste à concevoir.** Les illustrations sont des créations retouchées du chef de projet : sujet
    clos. Crédit OSM : copie de la carte avec la mention incrustée
    (`Mapscarte_parcours_foot_v2_credit-OSM.jpg`) à remettre dans le Google Doc ; l'original
    n'est pas modifié. Version anglaise refaite sur la géométrie exacte de la française (carte
    139,7 mm, colonne 38,4 mm, images à leurs proportions d'origine, jamais recadrées).
- [ ] **105. Monétisation ouverte — décision du chef de projet, 01/11 (§7).** ~~Octobre au-delà de 5 000 visites.~~ **Corrigé le 02/11** : le relevé de 97 donne 3 589 visites/mois ; seuil précisé par le chef de projet, **5 000 visites/mois stables sur 3 mois**. Le paiement des fiches (étape 1) reste en place ; les étapes 2 et 3 attendent le seuil. Dans l'ordre :
  1. **Paiement des fiches PDF (99 + 104)** : les trois fiches sont prêtes (à pied n°1, à vélo n°2, en voiture n°3) ; compte Stripe ouvert. Benchmark et formule proposée le 01/11 (prix libre), **à trancher par le chef de projet** — voir 104.
  2. **Mise en avant payante** (§3.AB, option 1) : premier emplacement offert à un organisateur pour mesurer les clics, puis tarif.
  3. **Mesure avec bandeau de cookies** (98) seulement si une offre en a besoin ; `/mentions-legales/` le même jour.
  4. Règle « rien de payant ne contient de donnée Gemini seule » (§3.AB) : toujours à trancher avant la première vente aux organisateurs. Les fiches PDF n'en contiennent aucune.
- [ ] **106. Passer devant fontyblog.fr dans Google (chef de projet, 01/11).** fontyblog est classé devant nous sur les requêtes génériques. À faire, dans l'ordre :
  1. **Mesurer** (Search Console, 3 mois) : requêtes où nous apparaissons sans clic (« que faire à Fontainebleau », « agenda Fontainebleau », « ce week-end Fontainebleau »…), position par page ; relever sur ces mêmes requêtes la page de fontyblog qui sort, et pourquoi (ancienneté, contenu rédigé, liens entrants).
  2. **Liens entrants** : c'est probablement l'écart principal (site plus ancien). Pistes : office de tourisme, mairies et associations via le widget gratuit (§3.Y, 72c), annuaires locaux, presse (La République de Seine-et-Marne), groupes Facebook (`/publier/`).
  3. **Contenu durable** : les pages des fiches balades (104) sont du texte rédigé, permanent, que l'agenda n'a pas ; les relier depuis `/que-faire/fontainebleau/` et l'accueil. Revoir le texte de `/que-faire/` pour la requête visée.
  4. **Technique** : données structurées `Event` (déjà présentes, à valider dans le test des résultats enrichis), vitesse mobile, maillage interne vers `/ce-week-end/`.
  5. Ne pas copier ni lire fontyblog (contenu d'un tiers, item 95).
  - **Relevé du 17/11 (étape 1, chef de projet + Claude).** Search Console, 23/09 → 15/11 :
    **2 738 clics, 33 050 impressions**, position moyenne 5 à 7. Octobre : 2 042 clics (66/jour,
    pic de 195 le 31/10) ; du 1er au 15/11 : 522 (35/jour) — la chute d'après Halloween.
    - **Les pages de saison portent le site** : `/sorties/halloween/` 479 clics (18 % du total,
      position 3,7, taux de clic 20 %), brame 93, Toussaint 69, champignons 52. Requêtes en tête :
      « halloween fontainebleau » (127 clics, position 3), « marche de noel fontainebleau 2026 »
      (46, position 2,6), « brame du cerf fontainebleau 2026 » (41), et la marque « fontainebleau
      live » (47). **Noël ne prend pas encore** : `/sorties/marches-de-noel/` 7 clics (position
      8,6), `/sorties/noel/` 3 (10,3) ; c'est la fiche du marché de Fontainebleau qui sort
      (1 001 impressions, 3,8 %).
    - **Les requêtes génériques restent hors de portée** : « que faire à fontainebleau » position
      76, « agenda fontainebleau » 65, « événements fontainebleau » 59, « que faire à fontainebleau
      ce week-end » 48 ; l'accueil 12,5 et `/ce-week-end/` 12,2 en moyenne.
    - **Impressions sans clic, position 8-10** : « fête du brie melun 2026 » (836 impressions,
      0,6 %), « balade du goût 2026 » (603), « bouchon de nemours 2026 » (498) — titres et
      descriptions des fiches à revoir pour ces événements à forte demande.
    - Requêtes conversationnelles (« et dans les villages alentours ? », « c'est quand les
      dates ? ») : le site est cité dans les réponses générées de Google.
    - **Une même fiche sous plusieurs adresses** : nouvel item 111.
  - **GoatCounter, 30 jours (18/10 → 17/11)** : **4 815 visites**. Référents : Google 1 567
    (33 %), inconnu 467, **chatgpt.com 398 (8 %)**, DuckDuckGo 38, Bing 14. iOS 42 %, Android
    40 %, Windows 12 % ; anglais 6 % (299). Pages : Halloween 458, accueil 302, Toussaint 216,
    `/ce-week-end/` 198. **Le jeu de la forêt n'apparaît pas dans les 100 premières lignes**
    (seuil : 7) : `forest-chip`, `forest-promo`, `forest-play` et `/foret/` font moins de
    7 visites ou clics chacun en 30 jours, quand `/balades/fontainebleau-a-velo/` en fait 9.
    **Seuil de 5 000 visites/mois** : le mois glissant est à 4 815 et la Search Console a divisé
    ses clics par deux après Halloween : novembre sera probablement sous le seuil. Le compter
    comme le premier mois des trois serait faux ; la règle du 02/11 (stable sur 3 mois) tient.
  - **19/11, Noël d'abord (§7 du 19/11)** : fiches absorbées redirigées au lieu d'une 404 (`absorbedBy()`),
    marchés de Fontainebleau et de Bourron-Marlotte en une fiche par série de jours. **Suite** :
    (a) vérifier au prochain scan que les fiches du 12 et du 13 sont fondues et que leurs adresses
    redirigent ; (b) règle générale des jours consécutifs, en `DRY_RUN` d'abord ; (c) ~~pages de
    Noël sur le modèle d'Halloween~~ fait le 19/11 (§7) ; (c2) ~~liens vers ces pages depuis
    l'accueil et les communes, encart des balades~~ fait le 19/11 (§7) ; (d) relevé Search Console mi-décembre
    sur « marché de noël fontainebleau 2026 » et `/sorties/noel/`.
    **21/11** : la fiche du marché de Fontainebleau (`EVT_cdf020a3aa`, notre meilleure requête de
    Noël) affichait « Vendredi et samedi à 19h30, dimanche à 15h », un horaire venu d'ailleurs ;
    corrigé dans `overrides.json` d'après les « Périodes d'ouverture » de l'office (10h-20h, 10h-21h,
    10h-18h), appliqué au prochain scan avec la fusion (a). **Même jour (§7)** : `/sorties/marches-de-noel/`
    ouvre sur le marché de Fontainebleau (encart, deux questions calculées, description) et range
    les autres par week-end ; doublons faux du Noël du château masqués. **Suite** :
    - [x] (e) **Fait le 21/11** (pages vérifiées après les runs du soir, indexation demandée par le chef de projet). **Dès que le scan suivant le 21/11 est passé** (aucun depuis le 18/11 ; repère : la page
      des marchés affiche « 10h à 20h » en tête) : 1. vérifier en séance que `/sorties/marches-de-noel/`
      montre l'encart, une seule fiche du marché de Fontainebleau et la liste par week-end, que
      les doublons du Noël du château ont disparu et que `…marche-de-noel-du-pays-de-fontainebleau-cdf020a3aa/`
      redirige vers `…marche-de-noel-a-fontainebleau-cdf020a3aa/` (106 (a)) ; 2. chef de projet,
      Search Console → « Inspection de l'URL » → « Tester l'URL en direct » → « Demander
      l'indexation » sur `https://fontainebleaulive.fr/sorties/marches-de-noel/` et
      `https://fontainebleaulive.fr/evenements/marche-de-noel-a-fontainebleau-cdf020a3aa/`. La
      demande du 21/11 sur la fiche a échoué, et c'est normal : avant le scan, cette adresse est
      une redirection `noindex` ; « pas sur Google » est attendu pour une adresse nouvelle, seul le
      test en direct compte. Si le scan du 22/11 ne passe pas non plus, regarder le journal du
      workflow « Daily Check » dans Actions ;
    - [x] (f) **Page « Noël dans les châteaux » faite le 21/11** (`/sorties/noel-dans-les-chateaux/`, §7) :
      code et corrections poussés ; la page part avec le prochain scan (sinon elle listerait les
      doublons masqués et l'ancien tarif de Vaux).
    - [x] (f2) **Fait le 21/11**, avec (e). **Après ce scan** : vérifier la page en séance (3 châteaux, 5 sorties, Vaux à
      25,90 €), puis, chef de projet, Search Console → « Inspection de l'URL » → « Tester l'URL en
      direct » → « Demander l'indexation » sur `https://fontainebleaulive.fr/sorties/noel-dans-les-chateaux/`
      (avec les deux adresses de (e)) ;
    (g) les illuminations sur `/sorties/noel/`, moins prioritaire.
  - **Relevé du 03/12 (chef de projet + Claude, §7).** Search Console depuis le 21/09 : **3 830 clics,
    53 100 impressions**, taux de clic 7,2 %, position moyenne 6,4 ; **1 180 pages indexées**.
    Pages en tête : `/sorties/halloween/` 479 clics, Salon Impérial Chocolat 389 (page gardée,
    §7 du 25/11 et du 02/12), brame 97, accueil 81. **Noël, 7 derniers jours** (filtre Page contient
    « noel ») : fiche du marché `…marche-de-noel-a-fontainebleau-cdf020a3aa/` 23 clics, 2 770
    impressions, 0,8 %, position 4,9 ; `/sorties/marches-de-noel/` 18 clics, 838 impressions, 2,1 %,
    position 7,5 ; `/sorties/noel-dans-les-chateaux/` 5 clics, 379 impressions, 1,3 %, position 7,5 ;
    l'ancienne fiche Gemini de la « Cité Impériale » (`EVT_de33599725`, masquée le 28/10, 404) :
    0 impression. Titres et descriptions déjà datés avec les horaires : rien changé avant le marché
    (11-13/12). **Suite** : (d) relevé après le 13/12, même filtre, pour comparer.
- [ ] **111. Une fiche, une adresse (relevé du 17/11).** L'adresse d'une fiche est faite du titre
  et de l'id ; quand un scan reformule le titre, l'adresse change. **L'ancienne ne casse pas** :
  depuis le 24/09 (item 68), `build()` y écrit une page de redirection (`meta refresh`,
  `canonical` vers la nouvelle, `noindex`) tant que l'événement vit — 54 au 17/11, pour 394
  fiches. Mais la Search Console compte encore les deux adresses le temps que Google suive la
  redirection : championnat CCE `08a39f58ca` (77 + 34 clics), randonnée solidaire `65bb236269`,
  Brass et Bleau `453c9d0696`, le Legs de Marivaux `f6b357bd56`, le Petit train (5 adresses).
  Piste restante : garder le premier slug publié d'un id (table commitée, comme les caches),
  pour que l'adresse ne change plus du tout. Une vingtaine d'adresses `/?event=EVT_…` ont aussi
  des impressions (l'accueil déclare `/` comme `canonical`, c'est voulu). Gain modeste : à
  faire après 106, pas avant.
- [ ] **107. « Carnet d'explorateur de la forêt » et son mini-jeu — idée A, retenue le 02/11 (chef de projet). En cours.**
  Pour les 6-11 ans, autour des animaux de la forêt de Fontainebleau. **Benchmark du 02/11** :
  les coloriages « forêt / animaux » se vendent en PDF de 0 à 4 $, souvent à prix libre
  (Gumroad, Payhip), mais ils sont génériques : la valeur doit venir du lieu. L'office de
  tourisme propose une balade guidée « animaux de la forêt », à date fixe, sans support à
  emporter ; Paris Region Aventures offre un jeu de piste gratuit en forêt (sur application).
  Aucun livret enfant sur la forêt de Fontainebleau trouvé en téléchargement.
  1. **Mini-jeu en ligne, `/foret/`** : gratuit, pensé pour le téléphone (87 % du trafic), FR/EN,
     sans dépendance ni appel réseau. « Qui suis-je ? » : une devinette par animal, trois
     réponses au choix, une carte « Le savais-tu ? » après chaque réponse, un score à partager
     (partage natif du téléphone, sinon copie du lien), puis le carnet. Le texte de toutes les
     cartes est dans la page : indexable, et lisible sans JavaScript. Contenu écrit à la main
     dans `scripts/foret.js`, rendu par `generate-pages.js` comme `/balades/`. Clics comptés :
     `forest-play`, `forest-share`, `forest-download`, `forest-pay`.
  2. **Livret PDF, 8 à 12 pages A4**, imprimable à la maison (traits noirs, peu d'aplats) :
     couverture à colorier avec le prénom de l'explorateur ; les règles de la forêt ; 4 à 6
     coloriages d'animaux avec leur « Le savais-tu ? » ; bingo de la balade (à cocher) ; qui a
     laissé cette trace ? ; les feuilles des arbres et un frottage ; mots mêlés et labyrinthe ;
     diplôme d'explorateur ; réponses. Mise en page HTML → PDF par Edge, comme
     `scripts/guides-pdf.js` ; mots mêlés et labyrinthe générés par le script.
  3. **Prix libre, 4 € conseillés**, même encart que les fiches balades ; un Payment Link Stripe
     de plus dans `PAY` (retour `/balades/merci/?fiche=carnet-foret` ou page de remerciement du
     carnet) ; `/mentions-legales/` à compléter le jour de la mise en ligne.
  - **Règles.** Les faits naturalistes sont rédigés par Claude (connaissances générales,
    vérifiables) et **relus par le chef de projet avant publication**, contre les fiches de
    l'ONF et de l'INPN : à la différence des balades (104), il ne s'agit pas d'un parcours vécu,
    mais rien n'est publié sans relecture. Seulement des espèces présentes dans la forêt, aucune
    consigne de sécurité inventée. Dessins : ceux du chef de projet, ou du domaine public avec
    leur crédit — **à trancher** ; pas d'image générée présentée comme une observation.
  - **Reste, chef de projet** : relire les faits du jeu ; choisir la source des dessins
    (coloriages, empreintes, feuilles) ; créer le lien Stripe.
  - [x] **Étape 1 faite le 02/11 (Claude), textes relus et validés par le chef de projet le 02/11** : `scripts/foret.js` (10 animaux :
    cerf, sanglier, chevreuil, écureuil roux, renard roux, blaireau, pic noir, chouette hulotte,
    geai des chênes, lucane cerf-volant ; trois règles de conduite), page `/foret/` rendue par
    `generate-pages.js` (questions et choix mélangés à chaque partie, barre de progression, score
    avec partage natif ou copie du lien), dans le sitemap, liée depuis `/balades/`. Images : des
    emojis, en attendant les dessins du carnet. Essayée dans Edge en largeur mobile, FR et EN.
    En ligne le 02/11.
  - [x] **Étape 2 faite le 02/11 (Claude) : le carnet, 12 pages A4.** Dessins (choix du chef de
    projet) : **gravures du domaine public**. Retenues : la série de Johann Elias Ridinger
    « Spuhren und Fahrten der Tiere » (eaux-fortes, Augsbourg, vers 1740-1750), Rijksmuseum,
    **CC0** sur Wikimedia Commons, 2 500 px : chaque planche montre un animal **et ses
    empreintes**, d'où la page « Qui a laissé cette trace ? ». Écartées : les dessins de De Sève
    pour Buffon (lavis gris, s'impriment mal), les planches Gallica de Buffon (520 px, et
    conditions de réutilisation commerciale de la BnF), l'édition Furne (photographie CC BY-SA,
    pas du domaine public). Pas de gravure exploitable trouvée pour les oiseaux et le lucane :
    ils restent dans les devinettes et les mots mêlés. Scènes recadrées et éclaircies (traits
    gris à ~35 %) pour que les couleurs ressortent, empreintes recadrées telles quelles, dans
    `public/foret/img/` (mêmes noms de fichiers si le chef de projet les retouche sous Krita).
    Pages : couverture, « Mon expédition », cerf en pleine page, sanglier et chevreuil, renard et
    blaireau, traces à relier, bingo de la balade (16 cases), frottage de feuilles, mots mêlés
    (12 × 12, sans mot à l'envers), labyrinthe et « Qui suis-je ? » (hulotte, pic noir, geai,
    lucane), diplôme, réponses et crédits. `scripts/carnet-pdf.js` (sans dépendance, Edge en
    local, comme `guides-pdf.js`) ; mots mêlés et labyrinthe tirés d'une graine fixe, les
    réponses suivent toujours. PDF : `public/foret/carnet-explorateur-foret.pdf` (4,8 Mo).
    Sur `/foret/` : encart « Le carnet d’explorateur de la forêt » avec la couverture, et lien
    vers lui sur l'écran de score (clic `forest-download`).
  - **Version modifiable** : `Carnet_explorateur_foret.docx`, mêmes pages, mêmes images, grilles
    en tableaux, **hors du dépôt** avec les fiches balades (`Desktop\Helioso\FontainebleauLive\Fiches`),
    ouvrable dans Word ou Google Docs (12 pages vérifiées dans Word). Elle est faite par un script
    de session (bibliothèque `docx`), pas par le dépôt (zéro dépendance) : **si le chef de projet
    la retouche, c'est elle qui devient la source**, et son export PDF remplace celui du script,
    comme pour les fiches balades.
  - [x] **02/11, retour du chef de projet sur le jeu** : la zone « Réponse » n'était pas vue, et
    l'encart du carnet montait et descendait à chaque question. Corrigé : avant la réponse, un
    cadre pointillé « Réponse — Choisis un animal ci-dessus… » et le bouton « Question suivante »
    grisé occupent déjà leur place ; hauteurs minimales sur la devinette et l'anecdote, plus
    grandes sous 560 px. L'encart ne bouge plus entre une question et sa réponse (vérifié dans
    Edge). `/balades/merci/` propose aussi le carnet (`?fiche=carnet-foret`), et
    `/mentions-legales/` nomme le carnet dans la section du prix libre.
  - [ ] **107c. Icônes des animaux — priorité haute (02/11).** Les emojis servent d'images : cerf et
    chevreuil partagent 🦌, le pic noir est un oiseau générique, le geai une plume, le lucane un
    scarabée. Le chef de projet fournit **10 images**, une par animal (`cerf`, `sanglier`,
    `chevreuil`, `ecureuil`, `renard`, `blaireau`, `pic`, `hulotte`, `geai`, `lucane`), plus
    facultativement une image d'accueil du jeu. Format : carré, fond blanc ou transparent, au
    moins 256 × 256 px, JPG ou PNG, **déposées dans `public/foret/img/icones/`** sous ces noms
    (une image collée dans la conversation se voit mais ne peut pas être enregistrée par Claude).
    Ensuite (Claude) : réduites à 160 px, champ `icon` dans `scripts/foret.js`, `<img>` à la
    place de l'emoji dans les boutons et la grande image, l'emoji gardé en secours ; droits à
    noter dans les crédits.
    **02/11, essai avec 3 icônes** (sanglier, chevreuil, geai ; PNG 512 px à fond transparent,
    déposés dans `public/foret/icones/`) : réduites à 192 px dans `public/foret/img/icones/<clé>.png`,
    champ `icon` dans `scripts/foret.js`, affichées dans les boutons (34 px), en grand après la
    réponse (72 px) et dans la liste des réponses ; un animal sans `icon` garde son emoji.
    **Crédits (02/11)** : icônes Flaticon, licence gratuite avec attribution — sanglier par Flat
    Icons, chevreuil par kerismaker, geai par Park Jisun ; champ `iconBy` dans `scripts/foret.js`,
    cités sous le jeu et dans la nouvelle section « Crédits des images » de `/mentions-legales/`
    (avec les gravures du carnet et les cartes OSM). **Décision du chef de projet : les 7 autres
    animaux gardent leur emoji.** Fait le 02/11 : le chevreuil retouché par le chef de projet (bois
    courts, miroir blanc ; crédit kerismaker gardé), et **le lucane, dessiné par le chef de projet
    sous Krita** (JPG à fond blanc rendu transparent ; crédité « Fontainebleau Live », `iconBy`
    sans lien). Item 107c terminé, sauf nouvelle icône.
  - [x] **02/11, soir : carnet retravaillé par le chef de projet, et version anglaise.** Le chef de
    projet a repris le carnet dans Google Docs (couverture, règle n° 4 « On garde ce carnet et un
    crayon prêts à l'emploi pendant la balade », brame à la première personne sur la page du cerf,
    notes de la page des traces, crédits en paragraphes) : **son export PDF remplace celui de
    `scripts/carnet-pdf.js`** dans `public/foret/carnet-explorateur-foret.pdf`, comme décidé
    (la version retouchée devient la source ; le script reste pour les grilles et le labyrinthe).
    **Anglais** (`carnet-explorateur-foret-en.pdf`, 12 pages vérifiées dans Word) : traduit de sa
    version par Claude, construit en Word par le script de session et exporté par Word ; les
    textes viennent du bloc `en` de `scripts/foret.js` ; mots mêlés refaits sur les noms anglais
    (DEER, BOAR, ROEDEER, SQUIRREL, FOX, BADGER, OWL, JAY, BEETLE, WOODPECKER). Le Word anglais
    est rangé avec les fiches (`Fiches\CarnetExplorateur-Jeux\Carnet_explorateur_foret_EN.docx`).
    Sur le site, le bouton, l'encart de paiement et `/balades/merci/` donnent le PDF anglais
    quand la page est lue en anglais (`CARNET.pdfEn`). **Lucane** : redessiné d'après l'emoji
    Fluent de Microsoft (licence MIT), source citée sous le jeu et dans les mentions légales.
    **Paiement en anglais** : un seul lien Stripe pour les deux langues ; la page Stripe se met
    dans la langue du navigateur, mais le nom du produit est celui saisi dans Stripe : à rendre
    bilingue par le chef de projet (voir la réponse du 02/11).
  - [x] **02/11 : le jeu mis en avant** (chef de projet : « comment le découvrir depuis l'accueil ? »).
    Accueil : pastille dorée « Jeu enfants » (« Animal game ») dans le bandeau, après « Balades en
    famille » (clic `forest-chip`) — sans emoji (cerf brun sur fond doré, illisible) et courte pour
    tenir sur la même ligne à 360 px (vérifié à 340, 360 et 390 px, FR et EN) ; carte « Pour les enfants · 6-11 ans — Le jeu des animaux de la forêt »
    (fond vert foncé, les icônes du chef de projet, bouton doré « Jouer → », clic `forest-promo`)
    dans le bloc des balades, donc aussi déplacée après le 4ᵉ événement ; lien « Jeu des animaux
    pour les enfants » dans « Idées de sortie ». Pages générées : la même carte (`kidsPromo()`,
    `KIDS_STYLE`) dans l'encart des balades — `/ce-week-end/`, `/aujourdhui/`, vacances, communes
    traversées, `/balades/` (à la place du lien texte) — et sur chaque fiche balade, avant « Les
    autres fiches ». Mesure : comparer `forest-chip` et `forest-promo` fin novembre.
  - [x] **03/11 : « Quelle est cette feuille ? » dans le carnet** (chef de projet ; §7 du 03/11) :
    chêne, hêtre, châtaignier, pin sylvestre, page 9, FR et EN (13 pages). Ajoutée aussi au jeu web
    (une question sur 11), puis **retirée le soir même** : le jeu reste à 10 devinettes d'animaux. Dessins SVG faits par Claude, textes dans `LEAVES` de
    `scripts/foret.js` : **anecdotes à relire par le chef de projet** (ONF), comme les animaux.
    **Le soir du 03/11, une seule version du carnet** (le chef de projet ne s'y retrouvait plus) :
    deux Word complets, `Fiches\CarnetExplorateur-Jeux\Derniere-version-2026-11-03\` —
    `Carnet_explorateur_foret_FR.docx` (le Word du 02/11, **ses retouches Google Docs reportées**
    d'après son PDF : couverture, règle n° 4, brame, notes des traces, crédits en paragraphes ;
    même texte, espacements à peine différents) et `_EN.docx`, tous deux avec la page des feuilles,
    sa réponse et « Textes et dessins des feuilles » dans les crédits ; à côté, leurs PDF exportés
    par Word, **les mêmes que ceux du site** (13 pages, ~6 Mo). Le chef de projet les importe dans
    Google Docs : **ces fichiers sont désormais la source**, son ancien Google Docs est périmé.
    Anecdote du pin revue le 03/11 (écorce grise en bas, orange en haut ; son fruit, la pomme de pin).
  - [x] **107e. Icônes des animaux à retravailler — sur `/foret/` et dans le carnet (chef de projet, 17/11).**
    « Il faut qu'on retravaille les icônes, sur le document pour les enfants et sur le site : elles
    sont vraiment moches. » État : sur le site, 4 images (sanglier, chevreuil, geai : Flaticon,
    trois auteurs ; lucane : dessin du chef de projet d'après Fluent Emoji) et 6 emojis (cerf,
    écureuil, renard, blaireau, pic noir, hulotte), donc 3 ou 4 styles côte à côte ; les mêmes
    icônes figurent dans la carte « Pour les enfants » de l'accueil et des pages générées. Le carnet
    a les gravures de Ridinger, et les quatre animaux sans gravure (hulotte, pic, geai, lucane).
    **À trancher (chef de projet)** : un seul style pour les 10 animaux, et sa source — ses propres
    dessins (Krita), un jeu d'icônes cohérent d'un seul auteur sous licence connue, ou des dessins
    au trait faits par Claude en SVG (comme les feuilles du 03/11), à relire. Puis (Claude) : les 10
    fichiers dans `public/foret/img/icones/`, plus aucun emoji, crédits mis à jour sur `/foret/` et
    dans `/mentions-legales/` le même jour ; pour le carnet, nouvelles images dans les deux Word du
    chef de projet (source du PDF depuis le 03/11) et réexport FR et EN.
    **19/11 : site fait** (§7 du 19/11) : les images du chef de projet (créées avec une IA,
    `public/foret/img/icones/Final/`) remplacent tout, réduites à 192 px dans `<clé>.png` ; crédits
    mis à jour. Le même jour : le pic noir ajouté, et le carnet mis à jour (Word et PDF FR/EN dans
    `Derniere-version-2026-11-19\`). **Item 107e terminé.** Sauvegarde : **les deux Word sont
    commités dans `public/foret/word/`** (choix du chef de projet, 19/11, plutôt que Google Drive) :
    publics comme tout le dépôt, jamais liés depuis le site ; les PDF du site sont leurs exports.
  - [ ] **107d. Itérations du carnet — chef de projet, à son rythme (02/11).** « Il est bien tel
    quel pour le moment. » Retouches dans la version Word et/ou les images sous Krita ; Claude
    reprend ensuite le PDF ou la page.
  - [x] **Lien Stripe du carnet collé le 02/11** (`PAY['carnet-foret']`, créé par le chef de projet,
    retour `/balades/merci/?fiche=carnet-foret`) : l'encart de `/foret/` est passé au prix libre.
    **6 € conseillés** (montant prérempli choisi par le chef de projet, `SUGGESTED.carnet`).
  - **Reste** : (1) ~~Payment Link Stripe « carnet » (4 € conseillés)~~ fait le 02/11, à coller dans
    `PAY['carnet-foret']` de `scripts/balades.js` — l'encart passe alors au prix libre ; la page
    `/balades/merci/` ne connaît que les trois fiches : y ajouter le carnet le même jour ;
    (2) version anglaise du carnet, plus tard ; (3) une gravure d'oiseau (chouette) si une
    planche CC0 de bonne taille apparaît.
- [ ] **108. Campagne de contacts — points d'entrée et liens entrants (chef de projet, 02/11).**
  Pas de démarche commerciale avant le seuil (ordre du 02/11) : on fait connaître le site et le
  widget gratuit. **Claude dresse les listes et rédige les courriels ; le chef de projet les
  envoie à la main**, depuis son adresse, un courriel par contact, une seule relance. Trois
  cibles, dans l'ordre :
  1. **Petites mairies de la zone, pour le widget** (§3.Y). Les sites des villages ont souvent un
     agenda vide ou périmé ; le widget, filtré sur leur commune, le remplit gratuitement, et une
     petite mairie répond plus vite qu'une grande (72c). Liste : les communes de `COMMUNE_TABLE`,
     avec l'état de leur agenda en ligne (vide, dernier événement de plus d'un mois, à jour) et
     l'adresse publique de la mairie ; on écrit d'abord aux agendas vides ou périmés.
  2. **Hébergeurs** : gîtes, chambres d'hôtes, campings, meublés. Ils écrivent tous un livret
     d'accueil ; un lien vers `/ce-week-end/` et vers `/balades/` leur fait gagner du temps. Même
     cible que l'affichette QR A5 « Que faire cette semaine ? » (à générer par commune) et que le
     B2B prévu à l'item 104. Seulement des adresses professionnelles publiées (site de
     l'établissement, annuaires de l'office de tourisme) ; **jamais par la messagerie d'Airbnb**,
     dont les conditions interdisent la prospection.
  3. **Public anglophone** : INSEAD (groupes et associations des conjoints, lettres internes),
     Reddit (r/paris, r/france : lire les règles d'autopromotion avant de poster), recherches
     « day trip from Paris ». L'interface anglaise n'a pas d'équivalent local. Publication à la
     main, comme 70-bis.
  - **Suivi** : un tableau (contact, date d'envoi, réponse, widget installé, lien obtenu) **hors
    du dépôt**, qui est public. Mesure : sites référents dans GoatCounter, « Liens » dans la
    Search Console (106).
  - **RGPD** : prospection par courriel vers des adresses professionnelles, en lien avec leur
    activité, avec un moyen simple de ne plus être contacté ; aucune adresse de particulier.
- [ ] **118. Tableau de bord privé (01/01/2027).** Fontainebleau Live, le jeu Collection, Facebook et Instagram
  dans « Dashboard Apps Hugo ». Le robot `reseaux.yml` est prêt ; il répond « 404 » tant que la fonction
  Firebase n’est pas en ligne.
- [ ] **117. Page Fontainebleau Outdoor Festival (28/12) — à tenir à jour.** Dès que Grand Parquet
  Endurance publie dates et programme, reprendre `intro` et `faq` du thème dans `generate-pages.js`
  (la FAQ est datée du 28/12/2026).
- [ ] **112. Calendrier de l'Avent de la forêt (19/11).** `/calendrier-de-l-avent/`, généré depuis
  `scripts/avent.js` : 24 cases, douze animaux (les dix du jeu, le pic vert et le lièvre), chacun
  deux jours (la devinette du jeu, puis « en hiver »), façades de cases en dessins de Noël (SVG),
  et sous chaque case la sortie de Noël du jour tirée de l'agenda (une par commune). Une case
  s'ouvre le jour venu (date du visiteur, Europe/Paris), les cases ouvertes sont gardées dans le
  navigateur ; sans JavaScript tout est lisible ; `?apercu=AAAA-MM-JJ` pour essayer. Lié depuis
  l'accueil (bloc `home-picks`) et `/foret/` du 15/11 au 06/01, et depuis les pages de Noël.
  **Relu le 21/11** par le chef de projet, sur une fiche de relecture préparée par Claude : 14
  textes, 10 gardés tels quels, 4 corrigés (hulotte : « en automne et en hiver » au lieu de
  « c'est en hiver qu'on l'entend le plus » ; chevreuil : seul le brocard porte des bois ; pic
  noir : ce qu'il fait en décembre avant le tambour de fin d'hiver ; pic vert : « on dit qu'il
  rit » au lieu d'un surnom « pic rieur » non établi). Reste : les cases s'ouvrent seules à
  partir du 1er décembre.
- [ ] **109. Calendrier 2027 illustré à imprimer — idée B du 02/11, décidé le 19/11 avec les 12 animaux.**
  Douze mois, une illustration par mois (dessins du chef de projet), vacances scolaires de la
  zone C et rendez-vous annuels confirmés (brame, marchés de Noël, journées du patrimoine), aucune
  date issue de Gemini seul (§3.AB). Prix libre, 5 € conseillés, à offrir. Sans intérêt s'il
  n'est pas en ligne avant mi-décembre.
  - **Abandonné pour 2027 le 20/11** (§7, chef de projet) : 0 paiement sur les fiches et le carnet
    en 18 jours de prix libre. À reprendre, si le seuil de 5 000 visites/mois est atteint, sous la
    forme d'un calendrier **imprimé** vendu en main propre (commerçants, office de tourisme).
- [ ] **113. Spectacles à offrir pour Noël (20/11).** `/sorties/offrir-un-spectacle/`, généré par
  `giftPage()` dans `generate-pages.js` (règle de sélection au §7 du 20/11). Fait le 20/11 : page,
  liens (accueil, `/sorties/`, pages de Noël, sitemap). **Reste** : (a) début janvier, relever dans
  GoatCounter les vues de la page et les `booking-click` des spectacles qu'elle liste, et la Search
  Console sur « idée cadeau » ; (b) **2027, à décider sur ces chiffres** : sélection de livres sur la
  forêt à offrir (nouveau programme d'affiliation, à nommer dans `/mentions-legales/`) et parrain du
  calendrier de l'Avent (premier emplacement offert, étape 2 de l'item 105) ; (c) doublons vus le
  20/11 dans le flux Fnac : « Le Seigneur des Anneaux & Le Hobbit - En Concert » et « The Lord of the
  Rings & The Hobbit – A Symphonic Experience », même salle, même jour — à vérifier (deux séances ou
  une seule ?).
- [x] **114. Test de demande des professionnels — fait le 20/11 (§3.AC).** `/professionnels/`
  (mairies, commerçants, hébergeurs, organisateurs : le gratuit qui existe, ce qui est en
  préparation, un bouton « Ça m'intéresse » par courriel), encarts sur les communes, `/ce-week-end/`
  et chaque fiche, lien dans le pied des pages générées, `/mentions-legales/`. **Reste** :
  (a) chef de projet, si souhaité : le même lien dans le pied de l'accueil (`index.html`, écrit à
  la main) ; (b) **mi-janvier** : relever `pro-contact/…`, `pro-promo/…` et les vues de la page
  dans GoatCounter, et les courriels reçus ; (c) sans demande, **démarchage direct en 2027**
  (chef de projet, 20/11 : « je ne pense pas qu'ils nous regardent »), en commençant par une
  interco (CA du Pays de Fontainebleau, CC Moret Seine & Loing) — préalables : règle « rien de
  payant ne contient de donnée Gemini seule » (§3.AB) et « Outreach gate » (Milestones) ;
  (d) ce que la page annonce « en préparation » ne se vend qu'une fois construit.
- [ ] **115. Carrousel du jeudi — moteur fait le 20/11 (§3.AC).** `node scripts/carousel.js`
  (`--story`, `PICK=…`, `RAYON=…`, `TODAY=…`), images, légende et `apercu.html` (le post sur un
  téléphone, à regarder avant de publier) dans `reports/carrousel/`. 20/11 : les sorties les plus
  proches de Fontainebleau d'abord (chef de projet). **Reste** :
  (a) chef de projet : publier chaque jeudi (Instagram, page Facebook — comptes créés le 20/11,
  liés en pied de page ; premier carrousel fabriqué le 20/11 pour le 21-22/11), relire la sélection avant
  (une fiche douteuse se retire avec `PICK`) ; (b) mesurer : référents `instagram.com` /
  `facebook.com` et vues de `/ce-week-end/` le vendredi dans GoatCounter, abonnés ; (c) évolutions,
  selon le chef de projet : une story « aujourd'hui », un visuel par commune pour les groupes
  (`/publier/`), une vidéo verticale (script + plans à filmer), une voix ou une mascotte (un
  animal du bestiaire), du contenu plus personnel (coup de cœur de la semaine, photo prise sur
  place) ; (d) **publication automatique avec droit de veto (06/12, §7 ; remplace le clic prévu le 21/11)** — réglages Meta faits le 06/12 (app publiée, jeton de la page dans `META_PAGE_TOKEN`), `carousel.yml` et `scripts/publish-social.js` écrits le même jour (§3.AC) . **Essai réussi le 06/12** (aperçu du 12/12 fabriqué, images envoyées à Instagram et à Facebook sans publier). Premier jeudi automatique prévu le 10/12 : **le cron du jeudi n'est pas parti** (la fabrication du mercredi est partie avec 14 h de retard, jeudi 7 h 18), rien de publié à 19 h ; publié à la main le soir même (Instagram et Facebook, 20 h 01). **Le même jour, avancé au mercredi soir** (§7) : fabrication mercredi 5 h 23 (rattrapage 11 h 23), publication mercredi 18 h 41 (rattrapages 20 h 41, jeudi 7 h 41). Vérifier le 16/12 — historique : publication semi-automatique (21/11, chef de projet : créer une page Facebook et
  un compte Instagram professionnel « Fontainebleau Live ») : quelques jeudis publiés à la main
  d'abord, puis un workflow qui fabrique le carrousel le mercredi, envoie l'aperçu, et publie le
  jeudi **sur un clic** (API Instagram Graph : app Meta en mode développement, jeton longue durée
  dans un secret GitHub, jamais de mot de passe ; images servies par le site). Le tout automatique
  seulement après plusieurs semaines sans correction.
  - [x] **115 bis. Les mêmes cartes sur le site, fait le 21/11 (§3.AC)** : bandeau à faire défiler
    sur `/ce-week-end/` (remplace la liste « À ne pas manquer »), les pages de vacances et de
    saison ; règle de sélection déplacée dans `generate-pages.js`, partagée avec `carousel.js`.
- [ ] **116. Bleau Quest — jeu de collection géolocalisé. Décidé le 20/11 (chef de projet, « je
  viens du jeu vidéo »), GDD : [Live-Collection-GDD.md](Live-Collection-GDD.md).** Remplace le jeu de piste
  envisagé le même jour (« les escape games, c'est relou ») et l'item 110. Le territoire comme un
  monde de jeu, **solo**, toute l'année : lieux réels à débloquer (cartes sourcées, séries, rareté),
  XP, niveaux, titres, quêtes **en couches** — dont **la couche événements** (les fiches confirmées
  deviennent des étapes le jour J : l'avantage que personne n'a) et **« 5 Must Climb »** pour les
  grimpeurs. Publics : INSEAD, jeunes adultes en week-end, hôtels et séminaires, grimpeurs.
  Validation généreuse (GPS **ou** question **ou** sur l'honneur). **Web d'abord** sur le site,
  application Android plus tard (compte développeur existant, TWA). Style graphique à essayer
  (pixel art pas acquis). Commerçants partenaires : plus tard. Benchmark (GDD §5) : Pokémon GO,
  Dragon Quest Walk, FlashInvaders, Tèrra Aventura, Fog of World, Pikmin Bloom, Monster Hunter Now,
  Boolder, et les jeux de piste locaux (concurrents relevés le 20/11 : myCityHunt dès 12,99 € par
  personne, Urban Quest, Forest Mystery 30-36 €, Paris Region Aventures gratuit, agences Funbooker
  30-50 € HT, « Enquête au château »).
  - [x] **116a. M0 — maquette cliquable, faite le 20/11** : `node scripts/live-collection-mock.js`
    écrit `reports/live-collection/maquette.html` (jamais commité) : carte avec les lieux et les
    événements du week-end (vraies données, fiches confirmées), fiche de lieu et ses trois
    validations, collection par séries, profil (niveau, XP, quêtes dont « 5 Must Climb »).
    Positions des lieux : OpenStreetMap ; **textes des cartes provisoires**, à écrire et sourcer.
  - [x] **116a bis. M0 v2, faite le 21/11, après les retours du chef de projet** : la maquette est
    servie sur `http://localhost:8517/` par le script (OSM refuse les tuiles à une page ouverte
    en `file://`, sans Referer : « Access blocked »), `--file` pour l'écrire seulement.
    Ajouts : **parcours d'entrée** en six écrans (GDD §6.1), **panneau de couches** façon
    application de cartes (Plan/Doux/Nuit ; Lieux, En direct, Quêtes, Grimpe, Noël, Brouillard),
    **événements mis en avant** (carrés aux couleurs des catégories, « LIVE » qui pulse, bandeau,
    onglet En direct, événement du jour à XP doublée, « J'y vais », quête « Toutes les scènes »),
    couche **Noël** (rendez-vous de Noël des 40 jours, bonus de saison), quêtes de saison
    (Avent, brame, champignons, éco-geste), **« 5 Must Climb, en famille »** (cinq sites à
    visiter, plus cinq blocs durs), **compte et boutique** dans le profil (rien de vendu).
    Style : celui du site, retenu. Reste : plusieurs propositions d'interface à comparer.
  - [ ] **116a ter. M0 v3, retours du chef de projet écran par écran (commencé le 21/11)** : nom
    décidé, **« Fontainebleau Live Collection »** (« Bleau » n'est pas compris de tous) ; parcours
    d'entrée ramené à trois écrans, puis la carte allégée (retirés : « Ce qui vous attire », l'écran
    du compte et la première quête imposée ; ajouté : « Un peu de tout »), GDD §6.1. Deuxième série
    (21/11) : En direct limité à aujourd'hui et demain ; « Quatre genres de sorties » au lieu de
    « Toutes les scènes » ; « Toujours là » et les sentiers bleus remontés, cinq lieux ; série des
    46 Space Invaders, sans position ni photo, sur l'honneur (GDD §7.1 bis : droits d'Invader, la
    carte de pixel-hunting.com n'est pas réutilisable, aucune dans OSM) ; profil dans la barre du
    haut, boutique dans celle du bas. **Boutique à revoir en séance dédiée.** Troisième série
    (21/11) : sorties à 12 km **autour du joueur**, la portée le suit (GDD §7.2) ; les quatre
    Invaders du parcours à pied du centre-ville sur la carte, à la rue (positions du chef de
    projet, nos données ; GDD §7.1 bis) ; icônes dessinées au trait
    (`scripts/live-collection-icons.js`, adoptées) ; essai pixel art **écarté**, style du site gardé
    (GDD §10). Quatrième série (21/11), les fiches : lien vers le site plus petit, sans flèche ;
    question d'observation en **trois choix** sur ce qu'on voit sur place, texte sourcé de trois
    phrases (GDD §9). Premiers brouillons pour quatre monuments (cour des Adieux, jardin de Diane,
    obélisque, théâtre) dans la maquette (`CARDS`), relus et approuvés, à vérifier sur place (116d).
    Cinquième série : couleurs des cartes et des fiches reprises de la palette du site (teinte claire,
    icône en couleur) ; XP divisée par trois environ, niveau n à 30·n·(n−1) XP, aucun gain ne vaut
    plus d'un niveau (GDD §8).
    Sixième série (22/11) : 31 lieux ; textes de la forêt et de Barbizon ; croix d'Augas à la place de
    la caverne (effondrée en 1986) ; points à collecter sans texte quand on n'a pas de source ; étapes
    de la fiche à pied, ancienne maison d'arrêt, parc de Bel-Ébat (Avon) ; plus de mention « brouillon »
    sur les fiches (tout est provisoire, passe complète en 116d) ; icônes des monuments choisies
    (château avec escalier en fer à cheval, cerf pour le jardin de Diane, masque, église).
    Fiches (22/11) : plus de « sur l'honneur » sur un lieu (GPS ou question) ; la question toujours
    visible, avant comme après la visite (GDD §9).
    Collection en badges (médailles rondes, rareté en anneau) ; profil : badges avec leur cible,
    titres à cadenas dans un cercle, e-mail et compte facultatifs dans « Ma sauvegarde » (GDD §12.1).
    Quêtes en médailles au trait ; **l'enquête remplacée par cinq « fils de l'histoire »** (rois,
    Napoléon, Denecourt, peintres, un cinquième à choisir) : des lieux à collecter avec leur question,
    pas de récit ; l'enquête payante est écartée (GDD §7.3, §12.2). Cinquième fil : le grès et les
    carriers ; 37 lieux (donjon, galerie François Ier, médaillon de Millet et Rousseau, Bas-Bréau,
    Chailly-en-Bière, gorges du Houx) ; la quête « Les sentiers bleus » retirée.
    **Boutique (22/11, séance dédiée, §7)** : « Jouer en groupe » (trois quêtes prêtes, code de
    démonstration, classement en direct avec des équipes fictives, comparatifs, récapitulatif de
    l'organisateur, devis), « Soutenir le jeu » (prix libre, badge Mécène sur le profil), « Pack
    collectionneur » (avatars et cadres, choisis dans le profil ; l'avatar remplace l'icône du
    bouton Profil), « Vos cartes imprimées » (bientôt). La pastille de l'équipe en haut ouvre le
    classement.
  - [ ] **116p. Emplacements des Invaders (chef de projet, sur le terrain)** : il a vu la plupart
    des 46 mosaïques en se promenant et va les relever dans les rues (rue, description, encore là
    ou détruite). Ses relevés sont nos propres données ; une fois reçus, les ajouter au jeu, à la
    rue (GDD §7.1 bis). Les 4 du parcours à pied du centre-ville y sont déjà. **23/11 : premier relevé
    reçu**, six mosaïques encore en place (FTBL_04 rue du Château, 07 rue de la Corne, 08 rue
    Dénecourt, 13 rue Saint-Merry, 43 rue du Conventionnel-Geoffroy, 44 rue Grande), les quatre de
    la fiche à pied comprises (07 est l'alien des Trois-Maillets, à l'angle ; 44 le Napoléon, angle
    place du Marché et rue Grande) : **six au total, liste complète**, à la rue (BAN). La série
    compte ces six, plus les 46 d'origine. Les détruites n'entrent pas au jeu. Noms
    écrits par nous, ni photo ni texte des sites de fans (le relevé reprenait leurs descriptions).
  - **M1 — prototype jouable (4 à 6 semaines)**, dans l'ordre :
    - [x] **116b. Décisions du chef de projet, prises le 23/11** : nom (« Fontainebleau Live
      Collection », 21/11), fils de l'histoire au lieu de l'enquête (22/11), **les 37 lieux de la
      maquette figés pour le M1** et leurs sept séries (GDD §7.1), page **`/jeu/`**. Restent
      ouverts (GDD §16) : les sites de grimpe à valider avec des grimpeurs, la date de l'ONF, les
      cartes imprimées, les illustrations.
    - [ ] **116c. Illustrations des cartes de lieux — reporté après le M1** (23/11) : la collection
      est en badges, le M1 n'en a pas besoin. Style à choisir plus tard (gravure, peinture de
      l'École de Barbizon), une même carte comparée sur téléphone dehors.
    - [ ] **116d. Contenu** : `scripts/live-collection.js` écrit à la main — lieux (position relevée
      sur place ou dans OSM, rayon, type, série, rareté), textes FR/EN **sourcés** (source affichée),
      question d'observation par lieu, les cinq fils de l'histoire, les Invaders relevés. Sources à
      recouper : liste du GDD §7.1. Relu par le chef de
      projet ; jamais de fait écrit par l'IA sans source.
      **Commencé le 23/11** : `scripts/live-collection.js` créé, la maquette le lit (plus de copie
      des données dans le mock). Les 37 lieux, sept séries, cinq fils, six Invaders ; textes et
      questions traduits en anglais (traduction du français, rien d'ajouté) ; un état `check` par lieu
      (sources, sur place, relu), rien n'est publié avant les trois. `node scripts/live-collection.js`
      : 25 textes, 16 questions, 12 simples points, 0 lieu prêt ; 15 points à faire (sources faibles,
      textes d'itinéraire des étapes en ville, questions manquantes), 20 lieux dont une source n'a pas
      de lien. **Passe des sources, même jour** (consigne : « fais simple », une première version
      jouable, peu de texte) : douze lieux recoupés et liés (Denecourt mort le 24 mars 1875, plaque et
      AAFF ; « D.F.D. » de la grotte du Serment = Dernière Folie Denecourt, pas ses initiales, corrigé ;
      Serlio et le cardinal d'Este pour le Grand Ferrare ; Retz puis l'Aigle Noir en 1810 ; mairie de
      1864 ; Saint-Louis sous Louis XIII ; Bel-Ébat ; maison d'arrêt), les faits non confirmés retirés,
      la fresque en simple point, les textes longs raccourcis. Reste : le lien Wikipédia du Grand
      Veneur, la cheminée de triangulation vue de la croix d'Augas (sur place), 15 sources sans lien,
      16 questions à vérifier sur place, la relecture du chef de projet.
      **21/12 : lieux, questions et quêtes vérifiés sur place par le chef de projet** (`check` complet
      pour 38 lieux sur 40 ; la mention « questions en cours de vérification » retirée du profil).
      Reste : une seconde source pour le Grand Veneur et la caverne des Brigands, 16 sources sans lien.
    - [ ] **116e. Moteur** : page générée par `generate-pages.js` (**`/jeu/`**, décidé le 23/11),
      `textContent` partout, `localStorage` sous try/catch, code d'export de la progression,
      Leaflet de `vendor/`, géolocalisation demandée au moment du jeu et jamais envoyée ;
      couche événements lue dans `data.json` (règle du carrousel : sources lues seulement) ;
      XP, niveaux, titres, badges, séries ; hors ligne une fois ouvert (à régler avec `sw.js`,
      réseau d'abord).
      **Première version jouable le 23/11** : `scripts/live-collection-page.js` (appelé par
      `generate-pages.js`, `jeu/index.html`), repris de la maquette sans la boutique (groupes, pack,
      avatars, Mécène, e-mail : rien de cela n'existe encore, rien n'en est montré). Réel : le GPS du
      téléphone (`watchPosition`, rayon + précision du téléphone jusqu'à 50 m ; trop loin, la distance
      est dite), la date du téléphone (Europe/Paris), FR/EN (choix du site, `lang`), code de
      sauvegarde à copier et coller (progression seule, jamais la position), quête de la semaine
      payée (+40 XP, deux sorties depuis lundi), ancres `#carte`, `#direct`, `#collection`,
      `#quetes`, `#profil`, `#lieu-<id>`. **Version de test** : `noindex`, hors du plan du site,
      liée de nulle part ; une mention « version de test » dans le profil. Essayée dans Edge (FR et EN,
      tous les onglets, une fiche), aucune erreur. Reste : ~~le hors ligne (`sw.js`)~~ fait le 25/11 (§7), l'essai sur un
      téléphone dehors (116i). Les deux workflows ajoutent `jeu/` à leurs commits.
      Essayée sur mobile par le chef de projet le 23/11 (« sur mobile c'est chouette »). Ajouts du
      même jour : série Napoléon portée à quatre (jardin anglais, salle du Trône, sourcés par le
      château ; la croix de Saint-Hérem écartée, sa page source a disparu), le carrousel de la place
      Napoléon-Bonaparte en simple point (l'Aigle Noir passe à son adresse), quête et badge
      « Sportif » (trois sorties sport de l'agenda, +40 XP). 40 lieux. Suite demandée : pousser le
      joueur à installer le jeu sur l'écran d'accueil (PWA), ou une application.
      **Écran d'accueil, fait le 23/11** (choisi avant l'application Android) : le jeu s'installe comme
      une application à part, `jeu/manifest.json` (généré, portée `/jeu/`, nom court « FL Collection »),
      icône dessinée pour le jeu (carte pliée et lieu coché, `public/assets/img/brand/Icon-FLC-*.png`).
      Un encart le propose après la première chose collectée, jamais à l'arrivée ; « Plus tard »
      attend 7 jours ; jamais une fois installé. Android : le vrai bouton d'installation
      (`beforeinstallprompt`) ; iPhone : la page ne peut pas installer, l'encart montre les deux gestes
      (Partager, « Sur l'écran d'accueil »). Une entrée permanente dans le profil. Hors ligne : la page
      enregistre le service worker du site (réseau d'abord), qui garde les pages ouvertes. Comptés :
      `jeu/install/shown`, `/later`, `/accepted`, `/dismissed`, `/done`.
    - [ ] **116f. Mesure** : événements GoatCounter du GDD §14. Comptés dès la version de test :
      `jeu/quest-start`, `jeu/spot-unlock/<id>`, `jeu/spot-method/<gps|question|honneur>`,
      `jeu/event-checkin`, `jeu/level/<n>`, `jeu/set-complete/<série>` ; reste à les lire.
    - [x] **116g. Mentions légales** (23/11) : progression dans le navigateur, position comparée sur le
      téléphone et jamais envoyée, code de sauvegarde sans la position ; FR et EN. Le jeu y est nommé
      sans lien (la page de test reste liée de nulle part).
    - [ ] **116h. ONF — revu le 23/11, plus un préalable au M1** : le jeu gratuit montre des lieux
      publics sur des sentiers balisés, comme un guide ou une carte de randonnée, sans autorisation à
      demander. L'ONF devient nécessaire pour **vendre la session de groupe en forêt** (une activité
      commerciale organisée en forêt domaniale se fait sous autorisation) ; et utile, sans être
      obligatoire, pour vérifier qu'aucun lieu n'est en zone sensible avant de lancer le jeu. La
      visibilité éventuelle est un bonus, pas la raison. Parc du château : même logique pour un
      groupe payant.
  - **M2-M3 — test et lancement**
    - [ ] **116i. Test sur place** : amis, puis un groupe d'étudiants de l'INSEAD ; grille
      d'observation (temps, méthode de validation, abandons, moments forts). **21/12** : le jeu, les
      quêtes (centre-ville, forêt, Barbizon) et la carte sans réseau essayés sur place par le chef de
      projet, ils marchent ; reste le test avec un groupe.
    - [x] **116j. Lancement, fait le 23/11** (avant 116i, décision du chef de projet, §7) : page indexable, liens (accueil, `/balades/`, communes,
      `/ce-week-end/`), carrousel dédié, quête de la semaine dans le carrousel du jeudi.
    - [x] **116q. Être trouvé sur Google** (21/12, chef de projet : « je veux que Google amène des joueurs
      vers le jeu », recherches « jeu de piste Fontainebleau » et « que faire avec des enfants à
      Fontainebleau » ; GDD §14 bis) : texte de `/jeu/` lisible sans JavaScript, page
      `/sorties/en-famille/`, « jeu de piste gratuit » dans les liens vers le jeu. **Reste** : des liens
      depuis d'autres sites (le chef de projet en parle à la mairie en janvier) ; relevé Search
      Console fin janvier, filtre *Page → Exact URL* sur les deux pages.
  - **M4-M5 — 2027**
    - [ ] **116k. « 5 Must Climb, en famille »** (revu le 21/11 : très accessible) : cinq **sites**
      de bloc à visiter en famille, pas cinq blocs durs : Bas Cuvier, Rocher Canon, Canche aux
      Merciers, Cul de Chien, l'Éléphant (Larchant), **validés par le chef de projet** (il y grimpe
      en famille ; 23/11 : « garde tel quel »), et dans les 37 lieux du M1. On valide la visite (GPS, question,
      honneur), renvoi vers Boolder, avertissement de sécurité, aucune cotation écrite par nous.
    - [ ] **116l. Couches suivantes** : brouillard des sentiers, quêtes de saison, éco-geste,
      enquête complète, Barbizon et villages.
    - [ ] **116m. Social et serveur** : classements (INSEAD par promotion), synchronisation,
      mode équipes pour les séminaires — décision du Cloudflare Worker.
    - [ ] **116n. Application Android** (TWA), si l'usage le justifie.
    - [ ] **116o. Compte et revenus** (GDD §12, pensés le 21/11) : **pas de compte pour jouer**
      (progression sur le téléphone, code de sauvegarde) ; compte facultatif par courriel sans mot
      de passe le jour où arrivent les équipes, les achats ou le multi-appareil (serveur de 116m).
      Ce qui s'achète ne donne jamais d'XP, de lieu ni d'événement. **Boutique décidée le 22/11
      (§7, GDD §12.2), pas de contenu vendu** : (1) session de groupe, priorité haute, première
      offre (classement en direct, comparatifs, récapitulatif, trois quêtes prêtes : centre-ville,
      forêt, Barbizon ; 29 € jusqu'à 10 joueurs, 59 € jusqu'à 30, au-delà sur contact ; serveur de 116m) ; (2) soutien à prix libre et badge Mécène,
      priorité haute (lien Stripe des balades, retour qui pose le badge ; sans serveur, contournable,
      accepté) ; (3) pack collectionneur, avatars dessinés et cadres de profil (`scripts/live-collection-avatars.js`), **fondu le 23/11 dans le soutien** (remerciement du Mécène, et gratuit à débloquer : §7 du 23/11 ; allégé le 26/11 à 4 avatars et 3 cadres, le renard, Napoléon et la couronne d’or devenus des récompenses de niveau, gardés par qui avait déjà le pack : §7) ; (4) cartes
      collectées imprimées, priorité basse (PDF prêt ou imprimeur partenaire, à réfléchir). Saison
      financée par un territoire et commerçants : plus tard. Stripe sur le web, facturation Google
      Play pour un contenu numérique dans l'appli (le pack), Stripe pour le groupe et l'objet.
      **23/11, en ligne** : onglet Boutique de `/jeu/` (soutien ouvert d'emblée, « 4 € conseillés », puis groupes) ; Payment Link réel du soutien créé par le chef de projet et collé dans `SHOP.mecene` le 23/11 : l'encaissement est ouvert. **Partie de groupe** (centre-ville) jouable le 23/11, sans serveur (§7) ; **forêt et Barbizon : textes et questions écrits le 25/11 (§7), à parcourir par le chef de projet avant de les ouvrir en groupe** ; reste : questions validées par le chef de projet ; **médiateur de la consommation : CM2C choisi et contacté le 23/11 par le chef de projet — suivi de sa réponse, paiement de l'adhésion et signature du contrat (chef de projet)**, puis ajouter le médiateur à `/conditions-de-vente/` et créer les deux Payment Links de groupe. **Serveur du classement en direct** (devis du 23/11 : Cloudflare Durable Objects, 0 € puis 5 $/mois ; construction 2 à 3 séances) : reporté, à lancer après les premières sorties de groupe vendues.
- [ ] **104 bis. Fiches balades en ligne — tranché le 01/11 (§7) : prix libre sans verrou, texte complet en HTML.**
  - **Reste, chef de projet** : (1) ~~PDF définitifs~~ fournis le 01/11 et commités avec les pages (à pied v3, coquilles de la fiche vélo et durées de la fiche voiture corrigées) ; (2) ~~quatre Payment Links Stripe~~ fait le 02/11 (ci-dessous) ; (3) soutien déclaré comme recette d'Helioso.
  - [x] **Fait le 01/11 (Claude)** : contenu dans `scripts/balades.js` (texte des PDF, sans ajout), rendu par `generate-pages.js` : `/balades/` (index), une page par fiche (étapes, cartes, mini-jeux, réponses repliées, JSON-LD `TouristTrip`, liens vers les communes du parcours et `/ce-week-end/`), `/balades/merci/` (noindex, compté). PDF et cartes (1 200 px) dans `public/balades/`. Encart « Prix libre — 3 € conseillés » (pack : 6 €) avec « Choisir mon prix » (Stripe) et « Télécharger sans payer » ; tant qu'un lien de `PAY` est vide, seul le bouton de téléchargement paraît. Clics comptés : `guide-download`, `guide-pay`. Rubrique « Balades » sur les pages des communes traversées, lien dans le pied de l'accueil, sitemap. Sur `/nos-sources/`, le bouton « Soutenir » sec de 99 est remplacé par un renvoi aux fiches, affiché dès qu'un lien est rempli. Un seul bouton de paiement (et non 3 €/5 €/autre) : un Payment Link ne reçoit pas le montant par l'adresse, le montant se choisit chez Stripe.
  - [x] **Fait le 01/11, suite** : pages en anglais (FR/EN), photos de la fiche à pied réduites (340 px), mise en avant sur l’accueil et les pages les plus vues (§7).
  - [x] **PDF anglais, 01/11** (chef de projet) : les trois fiches en anglais, dessinées par `scripts/guides-pdf.js` à partir du texte anglais de `scripts/balades.js` (traduit des dernières fiches françaises), sur la mise en page des fiches françaises, imprimées par Edge (`public/balades/*-en.pdf`). Sur les pages en anglais, le bouton mène au PDF anglais. Toute correction du texte anglais : relancer le script et commiter les PDF. Vignettes : les trois cartes (plus l’illustration du château), cartes de même hauteur ; accroche raccourcie : « Étapes, cartes, jeux pour les enfants. »
  - [x] **Fait le 02/11, ensemble (session Stripe guidée)** : créer les liens, les tester en mode test, les coller dans `PAY`, nommer Stripe dans `/mentions-legales/` le même jour.
    - **02/11, session commencée** : compte Stripe **distinct « Fontainebleau Live »** sous l'entreprise Helioso (nom public et libellé de relevé propres à la marque, paiements séparés des autres applis d'Helioso), liens créés en **mode de test** (réglages partagés avec le réel, produits copiables). Stripe Tax et Managed Payments désactivés, aucune donnée collectée hors e-mail, appel à l'action « Payer » (jamais « Faire un don »). Premier lien (à pied) testé : minimum, paiement, redirection. Les quatre liens testés en mode test (local), puis recréés en réel à 4 € (pack : 8 €) et publiés, voir §7 du 02/11. Corrigé au passage : sur `/balades/merci/`, le texte des boutons pleins prenait la couleur du fond (`ul.list a` plus spécifique que `.btn`) ; seule page touchée.
- [ ] **100. Rapport du 27/10 — points de suivi. Revu le 28/10 ; reste le point 7 (décision) et les
  points 5-6 au prochain scan (avec 102).** Réponses, dans l'ordre de la liste :
  1. Père Noël : note déjà corrigée dans `overrides.json` (`EVT_6c87a4e92d`, doublon de
     `EVT_c6ecc3650f`). ✅
  2. Contrôle de la Ville : fait le 28/10, et désormais copié tous les 15 jours par le robot
     local (101). ✅
  3. Sites à 0 fiche : `briardises` (3-10/10) et `grezarts` (2-4/10) — **saison finie**, normal.
     `anvl` : le flux RSS ne porte que des articles, limite connue (demander l'export .ics, 72c).
     **`moret` : la page `/agenda/` charge ses événements en JavaScript** (extension Modern Events
     Calendar, aucun lien `/events/` dans le HTML), et la commune n'a rien publié depuis le
     24/09. L'API `wp-json/wp/v2/mec-events` liste les fiches (robots.txt l'autorise) : lecteur
     possible (S), peu urgent, l'agenda CCMSL couvre Moret.
  4. Fnac sans nouveauté : rien à faire.
  5. « Disparus d'un flux » : les 4 fiches OpenAgenda (expositions du Bicentenaire de la
     photographie, sortie ornithologique) sont **toujours en ligne** sur OpenAgenda, sorties du
     portail seulement : gardées. Jazz au Théâtre (26-28/11) : une période + des fiches par jour
     d'OpenAgenda + 3 fiches Gemini par artiste, dont Tyreek McDole le 26 **et** le 28 (le site du
     festival ne donne pas le jour) — c'est la famille 1 de 94 : vérifier au prochain scan ce que
     le juge en fait, masquer à la main seulement le reste.
  6. Villages, 12 non publiés : à relire dans le rapport du prochain scan.
  7. **Règle de 89 — à trancher.** 24 fiches « dates à vérifier » non revues depuis 14 jours le
     28/10 : **on y trouve des événements vrais** (Fantasmagloria le 31/12, que la Ville
     confirme ; Pablo Mira sur la billetterie du Théâtre ; les cross de Nemours). Un retrait
     automatique les ôterait. Recommandation : **pas de retrait automatique** ; la copie du flux
     de la Ville (101) reconfirme désormais les fiches de Fontainebleau, et la liste reste à relire
     à la main tous les 15 jours avec le contrôle de la Ville.
     **Tranché le 28/10 (chef de projet) : on ne retire pas ; contrôle à la main régulier**, avec
     le contrôle de la Ville (rappel tous les 15 jours). La ligne « 🧪 » du rapport reste, comme
     liste à relire.
  Liste d'origine :
  - « Dans les coulisses du Père Noël » : la fiche Gemini masquée le 12/10 comme « saison
    recopiée » existe bien — DATAtourisme publie 6 dates (19-24/12, fiche de l'office de
    tourisme). Le masquage visait un doublon, pas une erreur : corriger la note dans
    `overrides.json`, et retenir que le contrôle de la Ville (89) ne voit pas tout le Théâtre.
  - Contrôle du flux de la Ville (89) : dû le 26/10, pas fait.
  - Sites à 0 fiche : `anvl`, `moret`, `briardises`, `grezarts` — saison vide ou lecteur cassé ?
  - Fnac : 27 dates, toutes déjà connues, aucune nouvelle (premier scan : 18 nouvelles).
  - 5 « disparus d'un flux », dont « Festival musical : Jazz au Théâtre » (26/11, vu le 04/10).
  - Scan villages : 12 non publiés à juger (90).
  - 28 fiches « dates à vérifier » non revues depuis 14 jours (règle de 89 à décider).

**Ordre de travail décidé le 05/10 — monétisation (A2), un item par session, dans cet ordre.**
L'ordre du 04/10 (croissance, ci-dessous) est terminé ; il ne reste que des mesures côté chef de
projet. Le principe de priorité : d'abord ce qui débloque tout le reste (les inscriptions), puis
ce qui rapporte vite pour peu de code, puis ce qui demande une mesure avant d'être construit.

| Ordre | Item | Pourquoi à ce rang | Effort |
|---|---|---|---|
| 0 | **83-0. Inscriptions aux programmes** (chef de projet, section C) — Tiqets, compte Awin et candidature Fnac Spectacles faits le 07/10, Fnac acceptée le 12/10 (0,30-0,50 €/billet), flux rangé dans `AWIN_FEED_URL` le 12/10 ; reste Cdiscount Billetterie (Ticketmaster absent d'Awin) | Bloque tout : aucun clic ne rapporte sans lien d'affilié, et la validation prend 1 à 15 jours. Awin débloque 83d | XS |
| 1 | ~~**83a. Socle de l'affiliation**~~ — fait le 05/10 (§3.AA) | Champ `booking`, `affiliates.json`, bouton, transparence ; offre du château livrée inactive | S |
| 2 | ~~**83b. Activer l'offre Tiqets du château**~~ — fait le 07/10 | Dix minutes dès le lien reçu ; 4 fiches aujourd'hui, et le château est la première attraction de la zone | XS |
| 3 | ~~**83c. Bloc « Visiter » hors événements**~~ — fait le 07/10 (château, Vaux) | Une offre de monument ne dépend d'aucune date : c'est le revenu le plus sûr. **Avant le 17/10** pour la page des vacances de la Toussaint, quand arrivent les visiteurs | S |
| 4 | **83d. Sonde du flux France Billet** (observation seule) — **faite le 12/10** : 21 dates dans la fenêtre, 18 nouvelles, agglomération de Melun | La couverture locale de la billetterie nationale est inconnue : on la mesure avant de construire l'intégration | S |
| 5 | **83e. Intégration du flux Awin** (France Billet, puis Cdiscount Billetterie si accepté) — **Fnac faite le 12/10** (§3.AA) | Seulement si 83d trouve assez d'événements dans la zone. Double bénéfice : boutons « Réserver » **et** source légitime pour l'item 72 | M |
| 6 | ~~**84. Chiffrer les revenus hors affiliation**~~ — étude livrée le 07/10 (§3.AB) ; reste la décision grounding | Rien à vendre avant l'audience ; mesure sur les pages générées faite le 07/10 (84a) | S (étude) |
| 7 | **83f. Bilan à deux mois** | Clics `booking-click`, ventes, revenus par offre. Décide de 83g et de l'abandon d'une plateforme | XS |
| 8 | **83g. Hébergement (Booking.com via CJ)** | En dernier : 4 %, suivi limité à la session, hors du cœur « sorties » du site | S |

**Ordre de travail décidé le 04/10 (croissance) — terminé, reste les mesures :**

| Ordre | Item | Pourquoi à ce rang | Effort |
|---|---|---|---|
| 1 | ~~**75. Défilement mobile**~~ — fait le 04/10 | 87 % du trafic est mobile, et la page se fait mal défiler : un défaut, pas une amélioration | S |
| 2 | ~~**81. Hubs Toussaint et Halloween**~~ — fait le 04/10, reste l'indexation | Vacances le 17/10, Halloween le 31/10. Google met 1 à 3 semaines à classer une page : c'est cette semaine ou l'an prochain | M |
| 3 | ~~**80. Titres et descriptions des fiches (CTR)**~~ — fait le 04/10, reste la mesure | Le trafic vient des fiches ; le levier « année + date » du 30/09 a marché, on le prolonge | S |
| 4 | ~~**76. Positionnement du bandeau**~~ — fait le 04/10 | Quelques lignes, mais une formule à trancher | XS |
| 5 | ~~**78. Pages « Aujourd'hui » et « Gratuit »**~~ — fait le 04/10 | Gabarit de `/ce-week-end/` réutilisé ; deux requêtes à fort volume | M |
| 6 | ~~**77. « Ce week-end », page star**~~ — fait le 04/10 | Déjà la plus vue : on l'améliore après lui avoir donné des sœurs (78), pour concevoir la rangée de boutons une seule fois | M |
| 7 | ~~**82. Événements similaires**~~ — fait le 04/10, reste la mesure | Pages vues par visite ; existe déjà en version simple (même commune) | S |
| 8 | ~~**79. Confiance visible**~~ — fait le 04/10 | Le plus de valeur à terme, mais demande d'abord la détection des dates recopiées (79b) pour ne rien afficher de faux | M |

En parallèle, à chaque scan : lire le rapport (B, premier item).

---

### A. Croissance — demandes du 04/10, dans l'ordre de travail

- [x] **75. Défilement de la page sur mobile — fait le 04/10 (§7), validé sur le Motorola.** Même jour : la mention « vérifiez auprès de l'organisateur » retirée de chaque fiche (elle est dans le pied de page). Constat du chef de projet sur Android (Motorola) :
  pour faire défiler la *page*, il faut viser la fine marge à côté de la carte et des fiches.
  **Cause, lue dans le code** : sur mobile, la carte fait 400 px de haut (le `min-height: 400px`
  l'emporte sur les 350 px du `@media`) et Leaflet capte tout glissement d'un doigt ; la liste des
  fiches est elle-même un ascenseur (`.cards-list` : `max-height: 600px; overflow-y: auto`).
  La page est donc deux pièges à défilement empilés, et seule la marge entre eux fait défiler la
  page. **Plus de marge ne soignerait pas la cause.** Recommandation :
  - **Carte à deux doigts sur écran tactile**, comme Google Maps : un doigt fait défiler la page,
    deux doigts déplacent la carte, et un message « Utilisez deux doigts pour déplacer la carte »
    s'affiche brièvement. Leaflet ne le fait pas nativement : une trentaine de lignes, sans
    dépendance (`dragging` désactivé au toucher, réactivé à deux doigts). Le zoom par pincement
    reste.
  - **Liste sans ascenseur propre sur mobile** (`max-height: none`) : elle s'allonge dans la page,
    un seul défilement.
  - **Carte plus basse** sur mobile (~45 % de la hauteur d'écran) et bouton « ↑ Haut de page ».
  - Vérifier aussi la vue Calendrier. **Fait quand** : sur le Motorola, on traverse la page de
    haut en bas d'un pouce sans jamais déplacer la carte par erreur.

- [ ] **81. Hubs thématiques : Toussaint, Halloween, puis Noël — Toussaint, Halloween et `/sorties/` faits le 04/10 (§3.X, §7). Reste, chef de projet : demander l'indexation de `/sorties/vacances-toussaint/` et `/sorties/halloween/` dans la Search Console. Fait aussi le 04/10 : rangée « En ce moment » sous la pastille du week-end sur l'accueil. Vacances de Noël faites le 17/11 (`/sorties/vacances-noel/`, §7). Reste : février et printemps (zone C), à ajouter à `HOLIDAYS` en janvier.** **Existe déjà** (§3.X) : cinq pages
  `/sorties/` (marchés de Noël, Noël, brame, champignons, Halloween), choisies sur le titre, jamais
  supprimées, liées depuis les fiches et `/ce-week-end/`. **Ce qui manque pour capter les requêtes
  génériques :**
  - **Un hub par dates, pas par titre** : « Que faire pendant les vacances de la Toussaint 2026
    autour de Fontainebleau ? » = tout ce qui a lieu pendant les vacances (sam. 17/10 → lun. 02/11,
    toutes zones — **à vérifier sur le calendrier officiel**), sorties enfants et famille en tête
    (tranche d'âge). Une table des vacances dans le code sert ensuite Noël, février, printemps, à
    la même adresse stable (`/sorties/vacances-toussaint/`).
  - **Titres alignés sur la requête** : « Que faire à Fontainebleau pour Halloween 2026 ? Sorties
    et animations », au lieu de « Halloween 2026 autour de Fontainebleau : … ».
  - **Du texte durable** : une page à deux événements est « mince » pour Google. Intro plus riche,
    courte FAQ (« Où fêter Halloween avec des enfants ? »), les classiques de la saison — rédigés
    par nous, aucune donnée inventée.
  - **Liens** : rangée « En ce moment » sur l'accueil (comme sur `/ce-week-end/`), `/que-faire/`.
  - ~~**Halloween ne reconnaît que le mot « halloween »** : mesurer ce qui manque (frisson,
    sorcières, citrouilles…) avant d'élargir — gare aux faux positifs.~~ **Mesuré le 12/10 (§7) :
    rien ne manque**, la règle reste la même. À refaire en octobre 2027 si la page paraît maigre.
  - Repris de 74 (6) : **adresses stables pour les événements annuels** — ce sont ces hubs.
  - **Fait quand** : hubs Toussaint et Halloween en ligne avant le 10/10 et soumis à
    l'indexation dans la Search Console.

- [ ] **80. Titres et descriptions des fiches : gagner le clic — fait le 04/10 (§3.X, §7). Reste, chef de projet : la mesure ci-dessous, du 05/10 au 26/10, sans toucher aux titres entre-temps.** Format d'avant : « Melun Fête son
  Brie 2026 — sam. 3 oct. · Melun | Fontainebleau Live ». Proposition du chef de projet :
  « … : Programme, Horaires & Accès - Fontainebleau Live ». **Recommandation, avec trois garde-fous :**
  - **N'annoncer que ce que la page contient** : « horaires » si `schedule` existe, « tarif »
    si `price`, « programme » seulement si la description en porte un. Un titre qui promet un
    programme absent fait revenir le visiteur sur Google — signal négatif, et contraire à §5.
    Mots déclencheurs donc **conditionnels**.
  - **La date reste en tête** : Google coupe vers 60 caractères sur mobile, et la date est le
    levier qui a marché le 30/09. Ex. : « Melun Fête son Brie 2026 (sam. 3 oct.) : horaires,
    accès ». Le suffixe de marque saute quand le titre est long (Google le retire souvent seul).
  - **La meta description compte autant que le titre** : la faire répondre directement —
    « Samedi 3 octobre 2026, 10 h-18 h, place Saint-Jean à Melun. Gratuit. Horaires, accès et
    lien de l'organisateur. »
  - **Mesurer** : pages ≥ 100 impressions et CTR < 2 % (Search Console), avant/après sur 3
    semaines, une seule variable changée à la fois. Repris de 74 : CTR de « Melun fête son Brie »,
    positions de `/sorties/marches-de-noel/`, rapport « Pages ».
  - **Reste à faire (ajouté le 04/10) :**
    - [ ] **Mesure, chef de projet** (05/10 → 26/10) : relever dans la Search Console le CTR
      des fiches avant (22/09-04/10) et après. La fiche « Melun Fête son Brie » est passée
      (supprimée le 04/10) : comparer sur l'ensemble des fiches et sur les pages ≥ 100
      impressions. Ne modifier ni titres ni descriptions pendant la période.
    - [ ] **Après le 26/10 — préposition des pages commune** : « Que faire à Le Mée-sur-Seine ? »
      doit devenir « Que faire au Mée-sur-Seine ? » (titre, `<h1>`, description, textes de
      `cityPage()`). `atCity()` existe déjà dans `generate-pages.js`. Repoussé pour ne pas
      changer une deuxième variable pendant la mesure.
    - [ ] **Selon la mesure** : si le CTR ne bouge pas, essayer une seule variable — par
      exemple remonter le seuil des mots (70 caractères) ou retirer la commune du titre quand
      elle figure dans le nom du lieu.
    - [ ] **« Programme »** : à ajouter aux mots du titre le jour où une source fournit un vrai
      programme (champ dédié, pas une détection dans la description).

- [x] **76. Positionnement : affirmer dans le bandeau — fait le 04/10 (§7) : formule « question + compteur ».** Reste, chef de projet : vérifier sur le Motorola que la ligne du compteur tient sur une ligne, et demander l'indexation de l'accueil dans la Search Console. Avant : « Agenda de Fontainebleau
  et ses environs » (kicker, FR/EN). Proposé : « Tout ce qu'il y a à faire autour de
  Fontainebleau ». **Recommandation** : affirmer, oui, mais avec une promesse qu'on tient chaque
  jour — « tout » est facile à prendre en défaut par un visiteur qui connaît un événement absent.
  Pistes : « **Toutes les sorties autour de Fontainebleau, mises à jour chaque jour** » (la
  fraîcheur est un argument que l'office de tourisme n'a pas) ; ou « Que faire autour de
  Fontainebleau ? » + compteur vivant « 290 sorties dans les 3 prochains mois ». Reprendre la même
  formule dans le `<title>` et la meta description de l'accueil, qui visent la requête « que
  faire à Fontainebleau ». **Tranché le 04/10** : la question + le compteur. « Mises à jour chaque
  jour » écarté : le scan a lieu tous les ~3 jours et la ligne « Mis à jour le … » juste en
  dessous le montrerait.
  - **Plus tard, après le 26/10** (fin de la mesure de 80) : comparer dans la Search Console les
    impressions et la position de l'accueil sur « que faire à Fontainebleau » (46-87 fin
    septembre) avant/après le 04/10.

- [x] **78. Pages « Aujourd'hui » et « Gratuit » — fait le 04/10 (§3.X, §7)** : interrupteur « Gratuit uniquement » dans les filtres de l'accueil, page `/aujourdhui/`, deux pastilles « Aujourd'hui » et « Ce week-end » dans le bandeau (le dimanche, seule « Aujourd'hui »). **Reste, chef de projet** : demander l'indexation de `/aujourdhui/` dans la Search Console ; vérifier un soir après minuit que la page montre bien le lendemain. **Reste, plus tard** : la page `/gratuit/` (ci-dessous) — l'interrupteur suffit au visiteur ; la page ne servirait qu'à Google, à reconsidérer si la Search Console montre des recherches « gratuit » qui arrivent sur l'accueil. Texte d'origine :
  - `/aujourdhui/` : « Que faire aujourd'hui autour de Fontainebleau ? ». **Piège** : la page est
    reconstruite par le workflow de 06:00 UTC ; entre minuit et ~8 h elle montrerait la veille.
    Un petit script compare la date de la page à celle du téléphone et l'annonce (ou bascule sur
    la liste du lendemain, déjà générée).
  - `/gratuit/` : « Sorties gratuites autour de Fontainebleau », 30 prochains jours, par date. Même
    règle que l'`Offer` schema.org : « Gratuit pour les adhérents » n'est **pas** gratuit.
  - **Accueil — décidé le 04/10 : pas de bouton « Gratuit » dans le bandeau**, qui porte déjà la
    pastille du week-end et la rangée « En ce moment » ; « Gratuit » devient un filtre (page
    week-end, filtres de l'accueil) et la page `/gratuit/` existe pour Google, liée depuis le pied
    de page et `/ce-week-end/`. Reste à décider avec 77 : « Aujourd'hui » à côté de « Ce week-end »
    en semaine.
  - Ajouter les nouveaux dossiers à la liste `git add` de `daily-check.yml` (leçon du 30/09, §3.X)
    et au `sitemap.xml`.

- [x] **77. « Ce week-end », page star — fait le 04/10 (§3.X, §7).** Titre daté (déjà en place depuis le 30/09), bouton au premier écran de l'accueil (78), « À ne pas manquer », filtre « Gratuit », « Le week-end prochain » le dimanche. **Écarté le 04/10 : la météo** (décision du chef de projet). **Reste, plus tard** : mesurer — depuis le 07/10 (84a) les vues de `/ce-week-end/` sont comptées ; les partages ne le sont toujours pas. Texte d'origine — Déjà : liste horodatée, filtres par catégorie, badge
  Gratuit, sommaire, partage, « En ce moment ». **Pistes, par rendement :**
  - **Titre daté** : « Que faire ce week-end à Fontainebleau ? (10-11 oct.) » — même levier que
    les fiches (80).
  - **« À ne pas manquer »** : 3 à 5 sorties en tête, choisies par une règle écrite, pas par goût :
    sortie de saison (`/sorties/`), confirmée par deux sources ou plus, ponctuelle (pas une
    exposition de quatre mois).
  - **Météo du samedi et du dimanche** (Open-Meteo : gratuit, sans clé, lu au moment de générer
    la page — aucun tiers dans le navigateur, la décision du 21/09 tient). Plus tard « S'il
    pleut » : demande de savoir ce qui est en intérieur, donnée qu'on n'a pas.
  - **Filtre « Gratuit »** à côté des catégories.
  - **Accueil, mobile** : le bouton passe au premier écran, au-dessus de la carte (rangée de 78).
  - **Le dimanche soir**, un lien « Le week-end prochain ».
  - **Mesurer** : clics sur le bouton de l'accueil et partages (GoatCounter).

- [x] **82. « À faire aussi » en bas de chaque fiche — fait le 04/10 (§7).** Trois suggestions, chacune avec sa raison en gras (« Le même jour, à 2 km », « Autre sortie nature », « Exposition ou visite ») ; distance affichée seulement entre deux positions exactes (`geoApprox` exclu). Rayons : 10 km pour les mêmes dates, 15 km pour la même catégorie. Jamais deux fois le même titre. Vérifié stable : un second passage du générateur n'écrit aucun fichier. **Reste** : mesurer les pages vues par visite. Texte d'origine — **Existe** : cinq autres événements de la
  même commune + lien vers le thème. **Proposé** : trois suggestions plus pertinentes — (1) même
  jour (ou chevauchement) à moins de ~10 km, (2) même catégorie dans les 14 jours, à proximité,
  (3) même commune pour compléter. Expositions longues seulement à défaut. Le lien « Tout ce qui se
  passe à {commune} » reste. **Contrainte** : le choix doit être **stable d'un jour à l'autre** —
  les pages ne sont écrites que si elles changent (§3.X) ; un tirage qui bouge chaque jour
  réécrirait 290 pages et ferait un commit quotidien. **Mesurer** : pages vues par visite.

- [x] **79. Confiance : montrer ce qu'on vérifie déjà — fait le 04/10 (§7).** 79b ; bloc de provenance des fiches ; page générée `/nos-sources/` (compteurs du jour, liée depuis le pied de page des pages générées, chaque fiche et le bandeau de l'accueil) ; cartes de l'accueil : « ✓ Confirmé par … » et « ⚠️ Dates à confirmer ». Le site est prudent jusqu'à la timidité
  (« Agenda collecté automatiquement : vérifiez les informations… »), alors que le pipeline vérifie
  beaucoup et n'en montre rien. Ce qu'on a et qu'on peut afficher : liens vérifiés (`urlStatus`),
  date de dernière vue (`lastSeen`), sources qui confirment un événement, date du scan
  (`generatedAt`). **Options :**
  - **Bandeau / pied de page** : « Données vérifiées le 2 oct. · 290 sorties · 5 sources ».
    Honnête : c'est la date du scan (tous les ~3 jours), pas « aujourd'hui ».
  - **Sur chaque fiche** : un bloc « Sources » — « Annoncé par : office de tourisme, OpenAgenda »,
    « Lien de l'organisateur vérifié le 2 oct. » ; un badge **« ✓ Confirmé par l'organisateur »**
    seulement quand un site ou un flux d'organisateur le porte.
  - **Note reformulée** en positif : « Informations relevées le 2 oct. sur le site de
    l'organisateur. Un changement ? Signalez-le. »
  - **Page « Nos sources »** : comment c'est collecté et vérifié. Aide aussi Google (fiabilité).
  - **Règle** : jamais « vérifié » sur une fiche que seul Gemini porte ; elle dit « Source :
    recherche web — à confirmer auprès de l'organisateur ». Masquer la provenance a été écarté (§7).
  - **79b — fait le 04/10.** `datesAtRisk()` (`fetch-events.js`) : Gemini seul **et** lien absent ou simple page d'accueil. Rapport : section « 📅 Dates à vérifier », les plus proches en tête. 72 fiches sur 299 au 04/10. Texte d'origine — **79b. Préalable — dates « recopiées de l'an dernier »** : signaler dans le rapport les fiches
    Gemini dont le lien n'est qu'une page d'accueil et qu'aucune source légitime ne confirme. Le
    marché de Noël de Fontainebleau portait les dates 2025 et rien ne l'avait vu. Afficher de la
    confiance sur une donnée fausse serait pire que la prudence actuelle.

### A2. Monétisation — démarrée le 05/10, dans l'ordre de travail

Règles communes à tous les items (§3.AA, §7 du 05/10) : le bouton partenaire s'ajoute **à côté**
du lien de l'organisateur, jamais à sa place ; **jamais sur une fiche Gemini seule** ; l'offre
doit correspondre au lieu **et** au tarif ; « lien partenaire » toujours affiché ; « même prix »
seulement si c'est vérifié à la main (`samePrice`). Benchmark du 05/10 : Tiqets et
GetYourGuide (8 %, cookie 30 jours), France Billet / Fnac Spectacles (Awin, taux non publié,
flux produit), Ticketmaster France (Awin, 0,32 € par billet), Booking.com (CJ, 4 %, session).
Écartés : comparateurs de revente, HelloAsso et Mapado (pas de programme), « Blackseat »
(introuvable). Attente réaliste au trafic actuel (~35 clics/jour) : **quelques ventes par mois**.
Le socle est posé pour le trafic à venir, pas pour couvrir les coûts tout de suite.

- [x] **83a. Socle de l'affiliation — fait le 05/10 (§3.AA).** Champ `booking` dérivé dans
  `serializeEvent()`, `affiliates.json` + `scripts/affiliates.js` (aperçu et `--write` sans
  scan), bouton sur l'accueil et les fiches, `rel="sponsored"`, paragraphe « Comment le site
  est financé » sur `/nos-sources/`, clics `booking-click`. Offre Tiqets du château **inactive**.
- [x] **83b. Activer l'offre Tiqets du château — fait le 07/10** : lien d'affilié (`partner=helioso-190732`,
  campagne `fontainebleaulive-chateau`), prix revérifié à 17 €, 4 fiches. **Reste, chef de projet** : le clic a
  été fait le 12/10 depuis le mobile ; vérifier le 13/10 qu'il est arrivé dans le tableau de bord Tiqets. Texte d'origine — dès le lien d'affilié reçu (83-0). Coller
  l'URL dans `affiliates.json`, `"active": true`, `node scripts/affiliates.js` (aperçu : 4 fiches
  attendues), `--write`, `generate-pages.js`, commit. Vérifier sur le site qu'un clic arrive bien
  dans le tableau de bord Tiqets. **XS.**
- [x] **83c. Bloc « Visiter » hors événements — fait le 07/10 (§3.AA)** pour le château de
  Fontainebleau et Vaux-le-Vicomte (prix Tiqets de Vaux = 18 €, « même prix » affiché ; exception
  `officialHosts` pour ses événements, §3.AA). **Reste** : (1) ~~vérifier que la
  fiche des vacances de la Toussaint à Vaux porte le bouton~~ — vérifié le 12/10 (`EVT_8068526141`) ; (2) après le 01/11, renseigner la saison 2027 de Vaux (`from`, `to`, `closed`) dès
  qu'elle est publiée ; (3) Blandy et Courances absents de Tiqets : GetYourGuide plus tard,
  seulement si un compte y est ouvert. Texte d'origine — Une rubrique de monuments (château de
  Fontainebleau, Vaux-le-Vicomte, Blandy si vendus chez un partenaire) avec billet partenaire,
  sur la page commune concernée, `/ce-week-end/` et `/sorties/vacances-toussaint/`. Nouveau type
  d'entrée dans `affiliates.json` (offre de lieu, sans condition d'événement). Avant de coder :
  vérifier chaque site chez Tiqets, puis GetYourGuide **seulement** pour un site absent de Tiqets
  ou pour les excursions (paniers de 100 € et plus, public anglophone). Prix comparé au prix
  officiel, comme pour le château. **S. Avant le 17/10.**
- [x] **83d. Sonde du flux France Billet — observation seule. Faite le 12/10** (`scripts/probe-francebillet.js`, journal du 12/10 : 21 dates dans la fenêtre, 18 absentes du site, toutes dans l'agglomération de Melun). Texte d'origine — Compte Awin validé le 07/10 (éditeur `3117734`) ; Fnac Spectacles FR accepté le 12/10, ce qui ouvre l'accès à son flux. Reste à créer l'URL du flux et la ranger dans le secret `AWIN_FEED_URL`. Alors :
  télécharger le flux produit (CSV compressé, `zlib`, clé en secret GitHub), compter les
  événements dans la zone (`inZone()`) et ceux qui correspondent déjà à une fiche (règle de
  doublons). Rapport seulement, rien de publié, comme le comparatif de §3.Z. **S.**
- [x] **83e. Intégration du flux Awin — Fnac Spectacles faite le 12/10** (§3.AA, journal du 12/10). Reste Cdiscount Billetterie, seulement s'il est accepté et vend des dates absentes du flux Fnac. Texte d'origine — si 83d trouve assez d'événements (seuil à fixer avec
  le chef de projet au vu du rapport). Correspondance → `booking` sur la fiche existante ;
  événement nouveau → observation, puis cinquième source publiée (`source: "francebillet"`,
  ajoutée à `CONFIRMED_SOURCES`). Cdiscount Billetterie par le même code s'il a des salles locales (Ticketmaster : absent d'Awin France au 07/10). **M.**
- [ ] **83f. Bilan à deux mois après 83b — vers le 07/12.** GoatCounter (`booking-click` par offre) et tableaux
  de bord des réseaux : clics, ventes, revenus. Décide de 83g, et de garder ou non chaque
  plateforme. **XS.**
  **Relevé du 14/12** : GoatCounter du 14/11 au 14/12, **21 `booking-click`** (Fnac 19, Tiqets 2 ; 11 au
  relevé du 28/10). Awin (Fnac) : du 1er au 13/11, 6 clics, 1 vente, 1 € ; du 1er au 13/12, 12 clics,
  1 vente, 2 €. Reste à relever : Tiqets. Depuis le
  14/12, les liens Fnac portent le numéro de la fiche (`clickref`, §7) : le spectacle de chaque vente se lit dans Awin.
- [ ] **83g. Hébergement (Booking.com via CJ) — seulement si 83f le justifie.** Bloc
  « Dormir à proximité » sur les grands événements (Grand Parquet, festival Django) et les
  pages `/sorties/`, jamais sur toutes les fiches. 4 %, suivi limité à la session. **S.**
- [x] **84. Chiffrer les revenus hors affiliation — étude livrée le 07/10 (§3.AB).** Conclusion :
  rien à vendre au trafic actuel ; widget premium d'abord (dès qu'un site utilise le gratuit),
  mise en avant à partir de ~5 000 visites/mois. **Reste, chef de projet** : (1) trancher la
  règle « rien de payant ne contient de donnée Gemini seule » (widget premium limité aux sources
  lues, mise en avant fournie par l'organisateur) ; (2) les idées du chef de projet, à voir après
  les inscriptions (83-0).
  - [x] **84a. GoatCounter sur les pages générées — fait le 07/10 (§3.AB).** Reste, chef de
    projet : après le déploiement, ouvrir une fiche et vérifier dans GoatCounter que la vue (chemin
    `/evenements/…`) et un clic `event-click/…` arrivent. Texte d'origine — **84a. GoatCounter sur les pages générées** (fiches, `/ce-week-end/`, communes,
    `/sorties/`) : même code, même règle (rien si `ANALYTICS.code` est vide), jamais dans le
    widget. Prérequis de toute vente de visibilité, et de la mesure de 80, 82 et 83f. **XS.**
  Texte d'origine — étude, rien à coder. Deux pistes, à
  comparer à l'affiliation au trafic réel : (1) **mise en avant payante pour les organisateurs**
  (encart signalé « sponsorisé », jamais mêlé au classement des sorties) ; (2) **widget premium**
  (item 71). Les deux vendent une visibilité construite en partie sur des données Gemini :
  **décision grounding explicite (§3.G, §8) avant le premier contrat**. Livrable : une
  recommandation chiffrée pour le chef de projet. **S.**
- [ ] **85. Billetterie d'activités — backlog (idée du 07/10, plus tard).** Activités vendues
  toute l'année, sans date d'événement : initiation à l'escalade de bloc, canoë sur le Loing,
  accrobranche, balades guidées. Même mécanique que le bloc « À visiter » (83c) : une entrée
  `places` (ou un type voisin) par activité, sur les pages communes, `/ce-week-end/`, les
  vacances, et les pages Sport et Nature. **Bloquant : aucun programme trouvé** — Ceetiz et
  Funbooker absents d'Awin France (07/10). Piste à vérifier d'abord : **GetYourGuide** (programme
  direct, 8 %, déjà prévu pour Blandy et Courances en 83c) vend des activités autour de
  Fontainebleau ; un seul compte servirait les deux. **S** une fois le programme trouvé.

- [x] **86. Accueil indexable : suggestions en HTML et texte sur les environs — fait le 08/10 (§3.X, §7).** Reste, chef de projet : après le déploiement, demander l'indexation de l'accueil dans la Search Console ; après le 26/10 (fin de la mesure de 80), comparer la position de l'accueil sur « que faire à Fontainebleau » (46-87 fin septembre). Pistes écartées le 08/10 : articles publiés automatiquement (contenu produit en masse, sanctionné par Google ; `/ce-week-end/`, `/aujourdhui/` et `/sorties/` en tiennent lieu), publication par robot dans les groupes Facebook (70-bis). Le lien sous l'encart du widget (§3.Y) est déjà le lien entrant suivi ; contact INSEAD soumis à l'« Outreach gate ».
- [ ] **87. Pages des communes : une intention par page, pas de page maigre — étape 1 faite le 11/10 (`/que-faire/` = hub par commune, §3.X, §7).** Reste, dans l'ordre :
  - **Chef de projet, maintenant** : demander l'indexation de `/que-faire/` dans la Search Console après le déploiement ; relever sur quelles requêtes sortent l'accueil, `/que-faire/` et `/que-faire/fontainebleau/`.
  - [x] **Bloc « Autour de … » — fait le 11/10 (§3.X)** : sur les pages de moins de 5 événements (22 le 11/10), les 3 communes les plus proches à moins de 8 km et leurs 2 prochaines sorties. Préféré au `noindex` sous un seuil, qui ferait basculer la page à chaque scan. Position d'une commune : médiane de ses événements (`COMMUNE_TABLE` n'a que la distance à Fontainebleau).
  - [x] **Texte propre aux 6 communes qui ont du volume — fait le 11/10 (§3.X)** : Barbizon, Moret, Samois, Thomery, Nemours, Avon, relus par le chef de projet (`CITY_ABOUT`). À étendre à une commune quand elle a du volume de façon durable ; une phrase dont on doute est retirée, pas gardée.
  - **Selon la Search Console** : décider entre l'accueil et `/que-faire/fontainebleau/` pour « que faire à Fontainebleau », et retitrer l'autre. Relevé du 11/10, 3 mois : 5 impressions en position 77 sur la requête, 1 sur « … gratuit », 1 sur « … ce week-end ». Trop peu pour trancher : à revoir quand la requête dépasse ~100 impressions.
  - **Piste notée le 11/10 — événements annuels** : « fete du brie melun 2026 » (828 impressions) et « bouchon de nemours 2026 » (460) continuent d'être cherchés après l'événement, dont la fiche est supprimée. Une adresse stable par événement annuel (déjà évoquée en 81) garderait ce classement d'une année sur l'autre. À chiffrer.

- [x] **88. « Ce week-end » à jour dès le lundi — fait le 12/10 (§3.X, §7).** Workflow `pages.yml` (pages seules, 23:17 UTC) et bascule côté navigateur vers le week-end suivant. **Reste, chef de projet** : mardi 13/10, vérifier dans Actions que « Pages statiques (reconstruction de nuit) » a tourné et à quelle heure ; lundi 19/10 au réveil, vérifier que `/ce-week-end/` montre le 24-25/10.

### B. Pipeline et données — en continu

- [ ] **Lire le rapport de chaque scan**, dans cet ordre :
  1. Colonne « Search queries / web sources » des scans Gemini : **0 partout le 27/09,
     « ⚠️ no grounding metadata » sur les 4 scans le 03/10**. Depuis le 04/10 ces scans sont
     écartés (« 🚫 écarté : aucune recherche », §7). **Cause trouvée le 04/10 : le prompt**
     (le compte et l'outil marchent) : **scan en deux temps** le même jour (§3.A, §7). **Reste** :
     relancer le diagnostic (il fait tourner les 5 vrais scans, dont `villages` depuis le 05/10) — champ « scans » = `villages` pour ne tester que lui, puis vérifier au scan suivant
     que la colonne affiche des requêtes et que « Questions sans recherche » reste rare. Les 10 fiches Gemini ajoutées le 03/10 sans recherche restent en ligne,
     signalées « dates à risque » quand leur lien est une page d'accueil (79b).
  2. « 🏛️ Sites des organisateurs » : `ccmsl`, `briardises` et `grezarts` (nouveaux le 05/10 : ~35 fiches pour `ccmsl` après l'exclusion des rendez-vous « micro », 19 représentations pour `briardises` au 05/10), ligne « 🏘️ Scan villages » et **sa liste des non publiés : à juger** (bonnes trouvailles et dates justes → retour à la publication signalée ; sinon retirer le scan, ~0,25 $ par run), le compte « Doublons fusionnés (… ville différente) » (36 le 05/10 avant le seuil de 3 mots : attendu en baisse), `jagis-anvl`, `ville-fontainebleau` (❌ 418
     attendu tant que la mairie n'a pas posé l'exception), la ligne « catégorie déduite du titre »
     qui remplace les 22 rejets `invalid_category`.
  3. La disparition des 3 sorties du Carreau Franc (hors rayon) dans le compte « trop loin » :
     le 04/10 elles étaient publiées au centre de Fontainebleau (`default=3`), corrigé le 05/10
     (§7). Attendu au prochain scan : « Hors rayon … Marolles-sur-Seine (3) » et plus de `default`.
  4. Fusions de doublons « frères » (51c) : une fusion à défaire tient en une ligne `keepSeparate`
     dans `overrides.json`.
  5. Tokens, requêtes, motifs de rejet, liens morts, géocodage, doublons signalés non fusionnés.
- [ ] **Concerts, suite de la règle du 24/11.** (1) Lire la ligne « 🎸 » des prochains rapports : un vrai concert écarté se corrige dans `scripts/concerts.js` (lieu à ajouter aux grands lieux, par exemple). (2) Sources à ajouter pour Saint-Louis : programme annuel de la chorale du Pôle (PDF, choralepolefontainebleau.org) ; Amis de l'orgue de Fontainebleau, si un agenda en ligne existe. (3) Festival Django Reinhardt : vérifier dès mars 2027 que sa programmation (fin juin) et le Off en ville entrent. (4) ✅ 24/11 : doublons de Jazz au Théâtre et des Vêpres masqués (§7) ; vérifier au prochain scan qu’il ne reste qu’une fiche de chaque. (5) ✅ 24/11 : page `/sorties/concerts/` (§7).
- [ ] **Ciné-débats de l'Ermitage, suite du 24/11.** (1) Vérifier au prochain scan la ligne « 🏛️ » de `flc` (cycle ciné-débats et expositions, lieu « Cinéma Ermitage ») et que la séance du 23/02 n'apparaît qu'une fois (Ville + FLC fusionnées). (2) ✅ 24/11 : le lecteur `city-rss` prend le lieu dans le bloc « Localisation » du flux (§7) ; vérifier au prochain scan que le ciné-débat du 23/02 est placé au cinéma. (3) Contrôle avec cineparadis.fr : une fiche à l'Ermitage dans les 7 jours dont le film n'est pas à l'affiche part en relecture, sans masquage automatique.
- [ ] **39. Coût réel par scan et choix du modèle avant la hausse du 1er janvier 2027.** Alertes
  de budget posées (23/09). **Coût estimé par run dans le rapport depuis le 12/10** (ligne
  « 💶 », §7) : total, par étape, par mois, au tarif actuel et à celui du 1er janvier, et recherches
  Google par mois. Reste : (1) relever la ligne sur 3 ou 4 scans et la comparer à la facture Google
  Cloud du mois ; (2) réévaluer `gemini-3.6-flash` (génération précédente) **avant le 15/12**, au vu
  de ces chiffres. Si le modèle change, mettre à jour `PRICING` dans `fetch-events.js`.
  - **Facture relevée le 28/10** (Google Cloud, du 1er au 28/10) : **13,19 €**, dont Gemini API
    13,14 € (+326 % sur septembre), Secret Manager 0,05 €. Le scan forcé du 28/10 : **1,04 €**.
    12 scans publiés en octobre (git), plus les essais et diagnostics : **~1,1 € par scan**,
    **~13-15 €/mois** au tarif actuel. Le rapport annonçait ~9 $/mois : il sous-estime d'environ
    un tiers (essais ratés non comptés, runs hors scan). **Au 1er janvier, ~2 € par scan, soit
    ~25-30 €/mois (~300-350 €/an)**. Les scans forcés comptent : chacun ≈ 1 €.
  - **Ligne « 💶 » du scan du 28/10** : estimé 0,934 $ (facturé 1,04 €, l'estimation est donc
    ~20 % basse), 172 546 tokens en entrée, 214 620 en sortie. Par étape : **villages 0,287 $
    (31 %)**, sites (lecture) 0,228 $, culture 0,102 $, famille 0,091 $, sport 0,085 $, nature
    0,063 $, juge 0,036 $, fiches complétées 0,030 $, traduction 0,012 $. Recherches : 98 par run,
    ~980/mois (gratuites jusqu'à 5 000). Analyse Gemini de la facture : **la sortie fait 88 %** du
    coût (11,54 € pour 3,5 M tokens, contre 1,53 € pour 2,3 M en entrée).
  - [x] **Fait le 28/10 (§7)** : scan villages un scan sur deux (`VILLAGES_EVERY_DAYS`), réflexion
    basse (`thinkingLevel: low`) sur tous les appels sans recherche. **Au prochain scan** : coût
    de la ligne 💶 et qualité (fiches des sites, verdicts du juge, traductions) ; un recul se
    défait par `GEMINI_THINKING_LEVEL=default` dans le workflow.
  - [x] **Fait le 03/11 (§7)** : facture relue par SKU (recherches gratuites, prix des tokens exacts ;
    le pic du 31/10 = deux runs), cache de la lecture des sites, scans Gemini une fois par semaine,
    lancement manuel sans Gemini par défaut, estimation par modèle.
  - **Relevé du 14/12** (Google Cloud) : **1,40 €** du 1er au 14/12 (−64 % sur la période précédente),
    dont 1,38 € de Gemini 3.6 Flash ; projection de décembre **3,98 €**, −41 % sur novembre (soit
    ~6,75 € en novembre), contre 13,19 € du 1er au 28/10. Les économies du 28/10 et du 03/11 tiennent.
  - [x] **Comparatif du 03/11 (§7)** : `gemini-3.1-flash-lite` refusé pour les dates (14 dates
    différentes, dont des débuts au 01/01/2027) ; adopté pour les fiches de l'office (`ENRICH_MODEL`).
  - [x] **Comparatif du 19/11 (§7)** : `gemini-3.5-flash-lite` refusé aussi (site du château : 6 fiches
    perdues sur 12, débuts au jour même). Rien ne change dans `daily-check.yml`. Les
    questions cherchées restent sur 3.6 Flash (3.8 Flash : même prix ; un changement se teste avec
    le diagnostic de la recherche). Au prochain scan : ligne « relues depuis le cache » des sites.
- [ ] **72. Comparatif des sources légitimes** (§3.Z) — **69,1 %** le 28/09 (181 + 5 probables sur
  269), il en manque 57 pour 90 %. Manqués : fontainebleau.fr 15 (HTTP 418, voir 72c),
  fontainebleau-tourisme.com 14, sites en JavaScript (AAFF, Vaux, Melun) 8, longue traîne ~20.
  **À faire** : lancer le workflow « Comparatif des sources » (Actions → *Run workflow*), relire
  « manqués » et « probables ». Puis, par rendement : ANVL (22, calendrier AJAX du plugin de
  réservation), Amis de la Forêt (8), Vaux (3), Melun (3). **Critère : ≥ 90 %** sur plusieurs
  runs ; alors seulement le grounding passe en observation, sauf pour le résidu accepté.
- [ ] **72b. API de recherche avec droit de stockage** pour le résidu, si les sources directes
  plafonnent sous 90 %. Relevé le 24/09 : Brave 5 $/1 000 requêtes (stockage seulement sur un plan
  qui l'accorde explicitement), Exa 7 $/1 000, Tavily 0,008 $/crédit. À mesurer, pas à supposer.

- [ ] **89. Fiches « dates à vérifier » (79b) — contrôle manuel récurrent, et règle à décider.**
  **12/10** : les 14 fiches Gemini liées à la page d'accueil de fontainebleau.fr, comparées à la
  main au flux de la Ville (lu depuis une connexion domestique, le site refusant GitHub) : 2
  confirmées, **10 spectacles du Théâtre municipal absents de la saison 2026-27 que la Ville publie
  en entier** (Phèdre, Félix Radu, Gus, Plexus, La Dictée, L'épopée impériale, La Yegros,
  À l'abordage ! — la Ville annonce La Flûte enchantée ce soir-là —, D.I.V.A — la Ville annonce
  Fantasmagloria —, Schubert in Love) : **la saison précédente, recopiée par Gemini**. Masqués
  dans `overrides.json` (choix du chef de projet). Le contrôle relève une 11ᵉ fiche du même genre,
  « Dans les coulisses du Père Noël » (19-24/12), masquée aussi le 12/10.
  - [ ] **Récurrent, tous les 15 jours — fait le 28/10 (2 masquages : « Le dernier Cèdre du Liban » du 17/01, la Ville dit 16/01 ; « L'épopée impériale » du 22/11 ; « La Dictée » et la mini-conférence des Impériales gardées, à tort signalées). **Fait le 19/11 (en retard ; copie du flux du 11/11) : 0 masquage** — 28 fiches comparées ; « La Dictée » et la mini-conférence de nouveau signalées à tort (programme des Impériales) ; Café des Sciences du 08/01/2027 juste (2ᵉ vendredi du mois, confirmé par l'office). **Revue 🧪 du même jour** (scan du 18/11, 39 fiches, sites des organisateurs lus un par un) : **3 masquées** — Salon Impérial Chocolat (le site n'annonce que 2025), Nocturne du Pays de Nemours du 22/01 (doublon, le CDR 77 dit 23/01), CaniTrophy 2027 (GPE n'annonce que 2026) ; 16 confirmées (Thalie ×6, Âne Vert, ANSA, Sportican, IEP, jeûne, Vaseux, Saint-Pierre, Trail des Carriers, Vaux, FLC) ; le reste (sites en JavaScript : ANVL, Barbizon, Nemours, Milly, château) gardé, la fiche le dit déjà au visiteur. **Fait le 21/11** (avancé à la demande du chef de projet ; copie du jour, 112 événements) : **0 masquage** — « La Dictée » et la mini-conférence encore signalées à tort ; Café des Sciences : la Ville donne le 11/12, la fiche le 08/01, deux séances mensuelles ; Salon Impérial Chocolat et CaniTrophy encore listés parce que leur masquage du 19/11 attend le prochain scan. Prochain : copie et contrôle le 05/12. **Revue 🧪 du 02/12** (scan du 02/12, 27 fiches ; liste refaite depuis `data.json`, sites des organisateurs lus) : les 16 confirmées le 19/11 non relues ; **3 masquées** — exposition Debusschere (Barbizon), « Colette, une grande sœur » (Milly), parcours biodiversité du château, qu'aucun site ne cite ; **3 corrigées** — Barbizon « Visites de Noël » (1-31/12) devient le spectacle « Un voyage inattendu » du 12/12 (musée), « Ça en jette ! » commence le 13/06 (musée), « Village de glace » le 11/12 Grande Rue, sans « franco-allemand » (durée à confirmer) ; Journée du Complet 23/01 confirmée (France Complet) ; gardées, illisibles ou introuvables sans preuve contraire : AAFF, ANVL ×3, Cabaret Grimm (Nemours), Verstraeten (office en 503), Salon du livre de Melun (absent de l'agenda de la Ville : à revoir mi-décembre). Même jour, doublons de marchés de Noël masqués (Samois, Bourron-Marlotte). **Revue 🧪 du 14/12** (liste des fiches non revues depuis 15 jours, sites des organisateurs lus, plus quelques nouvelles fiches du scan du jour) : **masquées** — Turner et Oli (à Lille et à Paris), appartements royaux (doublon), Verstraeten (terminée le 28/09), ANVL ×3 (ancien programme), fiches « programme » de l’Âne Vert ×2, CaniTrophy 2027 et Ultra Trail (dates non publiées), brocantes des 16 et 18/01 (c’est le dimanche 17) ; **confirmées, corrigées ou complétées** — Vaseux, Forêt enchantée (dès le 04/11), AAFF ×2, Cabaret Grimm, Saint-Sylvestre du Thalie, Âne Vert ×2, brocantes du 20/12 et du 17/01, jeûne, Salon du livre de Melun, Trail des Carriers (30/01, lieu et tarifs 2027 pas encore publiés) ; confirmées sans changement — Vice Versa, Journée du Complet, Nocturne de Nemours. Prochaine revue vers le 28/12. **Contrôle du flux de la Ville, même jour, puis automatisé** : 2 masquées (« Le dernier Cèdre du Liban » du 17/01, doublon du 16/01 de la Ville ; « Spectacle musical & Galette des Rois » du 28/01, absent de la saison). Depuis le 02/12, le rapport de chaque scan fait ce contrôle (ligne « 🎭 ») : plus de lancement manuel de `check-city-feed.js` ; reste la revue 🧪 tous les 15 jours. Avec l'item 101, les fiches de la Ville entrent au scan comme source : ce contrôle ne sert plus qu'à repérer les fiches Gemini du Théâtre recopiées d'une autre saison** : `node scripts/check-city-feed.js`
    depuis le poste du chef de projet ou une session Claude Code locale, puis masquer dans
    `overrides.json` ce que le script marque « à masquer probablement » et ce qu'il dit
    « autre spectacle ce soir-là ». **Leçon du 28/10** : deux masquages du 12/10 étaient faux.
    « La Dictée » (21/11) est au programme des Impériales, que la Ville publie en **un seul**
    article (le spectacle n'est que dans la description) ; « Dans les coulisses du Père Noël »
    se joue à l'Âne Vert, pas au Théâtre municipal (DATAtourisme le publie). Avant de masquer :
    chercher le titre **dans les descriptions** du flux, et vérifier le lieu. Les fiches « absentes » hors théâtre ne prouvent rien (château,
    forêt) : les laisser. Le jour où la Ville pose l'exception (72c), le lecteur `city-rss` fait ce
    travail à chaque scan et ce contrôle s'arrête.
  - [ ] **Règle, à décider** : 80 fiches « dates à vérifier » sur 331, dont **33 non revues par aucun
    scan depuis 14 jours ou plus**. Proposition : retirer du site une fiche 79b non revue depuis
    14 jours (elle revient seule si un scan la retrouve). D'abord une ligne du rapport qui les
    compte, sur deux scans. **Ligne ajoutée le 12/10** (« 🧪 Dont non revues… », sous « 📅 Dates à
    vérifier », seuil `RISK_STALE_DAYS` = 14) ; relevé sur les données du 12/10 : **19 sur 60**.
    Parmi elles, La Flûte enchantée et Fantasmagloria, que le flux de la Ville confirme :
    la règle telle quelle retirerait aussi des dates justes. **À décider après deux scans**, en
    regardant la liste : une fiche du Théâtre confirmée par le contrôle de 15 jours pourrait par
    exemple être exemptée.
  - Vu au passage : « 4211 km » ×4 au Théâtre municipal — **corrigé le 12/10** (§3.W2 : un nombre
    de 3 chiffres ou plus, hors année, compte comme mot distinctif ; « 4 211 » = « 4211 » ; 6 paires
    de plus, toutes « 4211 km »). « Jazz au Théâtre » : le festival (26-28/11), ses concerts et une
    fiche OpenAgenda par soir — un programme et ses rendez-vous, laissé au juge.
- [ ] **90. Lecteurs directs pour les mairies productives du scan villages (11/10).** Le scan
  villages ne publie jamais seul (`confirmOnly`) ; 32 trouvailles sont restées en attente, dont
  plusieurs sur des sites officiels : Le Châtelet-en-Brie (4), Saint-Mammès (3), Bourron-Marlotte,
  Héricy, Milly-la-Forêt. Pour chacune : `robots.txt`, format de l'agenda (flux, page HTML,
  IntraMuros), puis une entrée dans `sources.json` comme `ccmsl`. Commencer par les deux premières.
  - [x] **Le Châtelet-en-Brie et Saint-Mammès — ajoutés le 12/10** (§3.Z, §7), lecteur `page`.
    **Au prochain scan** : vérifier dans « 🏛️ Sites des organisateurs » que `chatelet-en-brie` et
    `saint-mammes` sont ✅ avec des fiches (attendu : ~10 et ~6), qu'aucune annonce municipale
    (balayeuse, cérémonie) n'est publiée comme sortie, et que la liste villages du rapport ne les
    porte plus en attente.
  - [x] **Héricy, Bourron-Marlotte, Milly-la-Forêt — ajoutés le 12/10** (§3.Z, §7) : Héricy par son
    export iCalendar (`ics`), les deux autres en `page` + `follow`. Même vérification au prochain
    scan (✅ et fiches pour `hericy`, `bourron-marlotte`, `milly-la-foret` ; aucun avis municipal
    publié ; catégories d'Héricy données par enrich()).
  - [ ] **Ensuite** : relire la liste « non publiés » du scan villages au prochain rapport pour
    trouver les mairies suivantes.
- [ ] **91. Adresses de fiches qui changent (Search Console, 12/10).** 37 dossiers de `evenements/`
  sont des redirections `noindex` : la partie lisible de l'adresse suit le titre, et une fusion
  adopte souvent le titre le plus long. Google découvre l'adresse, puis la voit partir. Piste :
  figer la partie lisible à la première publication (stockée dans `data.json`). Petit gain,
  à faire si « Découverte, non indexée » (51 le 12/10, surtout des fiches vivantes jamais explorées)
  ne baisse pas d'ici fin octobre.

### C. Pour le chef de projet — rien à coder

- [ ] **73. Page blanche sur Android — corrigé le 29/09** (§7). Pendant une semaine, ouvrir le site
  dans des conditions variées (4G faible, forêt, réveil du téléphone) ; si elle revient, noter
  l'heure et le réseau, brancher le câble **avant** de recharger (`chrome://inspect`). À faire en
  même temps que le test de 75.
- [ ] **68b. Search Console** : sitemap soumis (29/09). **07/10** : alertes d'indexation traitées (§7) ; **resoumettre le sitemap** une fois le correctif en ligne, ne **pas** lancer « Valider la correction » sur les raisons voulues (alternative canonique, 404, noindex), et vérifier dans les exemples que ce sont bien des `/?event=…` et des fiches passées. Restent : tester une fiche dans « Test des
  résultats enrichis », ouvrir une adresse inexistante pour voir la 404, suivre les rapports
  « Pages » et « Performances » — ce sont les chiffres de 80 et 81.
  **03/12** : 1 180 pages indexées ; non indexées : 404 (268, fiches passées), alternative avec
  canonique (212, `?lang=en` et paramètres), `noindex` (24, redirections), explorée non indexée (27),
  détectée non indexée (10). Toutes voulues ; parmi les 27, seule `/foret/` est une page à vouloir
  dans Google (dans le sitemap, sans défaut) : indexation à redemander, chef de projet.
- [ ] **61c. Favicon dans Google** : indexation de l'accueil demandée le 29/09 ; vérifier sous
  quelques semaines que la feuille de chêne a remplacé le soleil Helioso dans les résultats.
- [ ] **69. Tester l'abonnement `.ics` en vrai** (§3.Y) : Google Agenda → « Autres agendas » →
  « + » → « À partir de l'URL » crée un agenda **séparé**, qu'on supprime d'un clic. Idem Apple
  Calendrier et Outlook ; vérifier la mise à jour le lendemain.
- [ ] **70-bis. Groupes Facebook des communes** (repris de 74 (4)) : brouillons prêts dans
  `/publier/`, premier post rédigé le 30/09. Lire les règles de 2 ou 3 groupes, demander à
  l'administrateur, un post par mois et par groupe. Publication **manuelle** : publier par robot
  dans un groupe enfreint les conditions de Facebook et met le compte en jeu.
- [ ] **70b. Page Facebook « Fontainebleau Live » — plus tard** : une fois que les posts depuis le
  profil personnel ont pris. Pas depuis une page professionnelle de conseil.
- [ ] **72d. Direction de la communication de la Ville de Fontainebleau (25/11).** Courriel envoyé le
  25/11 par le chef de projet (§7) pour présenter le site et le jeu et obtenir un appel. (1) Relance
  envoyée le 06/12. **14/12 : rendez-vous avec la mairie début janvier 2027 ; item en pause
  jusque-là (chef de projet), la suite dépend du rendez-vous.** (2) Points pour l'échange (gratuité, sources
  et vérification, agenda de la Ville lu directement, public INSEAD, ce que la Ville pourrait relayer :
  encart gratuit §3.Y, jeu `/jeu/`, carrousel du jeudi). (3) La boutique et une saison financée
  (GDD §12.2, « Plus tard ») ne s'abordent que si la Ville pose la question.
- [ ] **72c / 74 (5). Liens entrants et partenariats** — mairie de Fontainebleau contactée le 29/09
  (exception pare-feu pour son flux RSS + widget) : surveiller la ligne `ville-fontainebleau`
  (❌ 418 → ✅ ; toujours 418 au scan du 11/10). **Relance envoyée le 03/11** (texte ci-dessous mis à jour le jour même : 4 fiches liées à l'accueil
  au lieu de 14, et la copie tous les 15 jours mentionnée) ; **appel téléphonique le 11/11**. Brouillon :
  > Objet : Agenda de Fontainebleau Live — accès au flux RSS de l'agenda municipal
  >
  > Bonjour,
  >
  > Je reviens vers vous au sujet de ma demande du 29 septembre. Fontainebleau Live
  > (fontainebleaulive.fr) reprend l'agenda de la Ville pour le faire connaître, avec un lien vers
  > chaque fiche de fontainebleau.fr. Notre robot lit uniquement le flux RSS public
  > (/bouger-et-sortir/agenda-133/flux-rss.xml), une fois par jour, en s'identifiant
  > « FontainebleauEventsBot ». Votre pare-feu le refuse (code 418) car il tourne depuis les serveurs
  > de GitHub ; ailleurs, le flux répond normalement.
  >
  > Pourriez-vous autoriser ce robot sur cette seule adresse ? Sans cela, une partie des
  > événements de la Ville reste absente ou moins précise sur notre agenda : aujourd'hui, 14 fiches
  > renvoient seulement à la page d'accueil de fontainebleau.fr, et sur les quatre prochaines
  > semaines, 16 rendez-vous publiés par la Ville (loto des pompiers, thé dansant du CCAS, don du
  > sang, médiathèque, expositions…) manquent sur notre agenda pour cette seule raison.
  >
  > Je reste disponible pour en parler, et pour vous présenter l'encart gratuit qui affiche
  > l'agenda sur un site partenaire.
  >
  > Bien cordialement,
  Ensuite : ANVL peut générer le `.ics` de son plugin en deux clics ; office de
  tourisme, associations ; plus tard un formulaire « Ajouter mon événement ». Le passage
  « Outreach gate » des Milestones s'applique.
- [ ] **83-0. Inscriptions aux programmes d'affiliation — priorité 0 de l'ordre du 05/10** (§3.AA).
  Ordre : Tiqets → Awin (France Billet, Cdiscount Billetterie) → GetYourGuide et CJ plus tard. Ajouter les
  revenus d'affiliation aux déclarations de la structure.
  - [x] **Tiqets — inscrit le 07/10**, lien d'affilié reçu et collé (83b, 83c).
    - [x] **Saisir le numéro de TVA intracommunautaire** (fait le 12/10) de la structure dans le compte
      partenaire (profil / informations de paiement). Sans lui, les commissions ne peuvent pas
      être facturées ni versées.
    - [ ] Cliquer le bouton sur une fiche en ligne et vérifier que le clic arrive dans le
      tableau de bord (83b). **Clic fait le 12/10 depuis le mobile** : vérifier le 13/10 dans
      le tableau de bord Tiqets qu'il y figure.
  - [x] **Compte éditeur Awin — validé le 07/10. Identifiant éditeur (publisher ID) : `3117734`.**
    Pas un secret (il figure dans chaque lien d'affilié Awin) ; la clé du flux produit, elle, ira
    dans un secret GitHub (83d).
    - [x] **Saisir le numéro de TVA intracommunautaire** (fait le 12/10) de la structure dans le compte Awin
      (Account → Payment details / Company details), comme pour Tiqets. Sans lui, les commissions
      ne peuvent pas être facturées ni versées.
  - [x] **Fnac Spectacles — candidature envoyée le 07/10.** France Billet est la société de
    billetterie du groupe Fnac Darty, Fnac Spectacles sa vitrine : un seul programme, un seul
    catalogue. **Acceptée le 12/10 : 0,30 à 0,50 € par billet selon la catégorie.** Conditions du
    programme lues le 12/10 par le chef de projet : la publication des données du flux est
    autorisée, et même recommandée. Flux produit créé (Toolbox → Create-a-Feed) et rangé dans le
    secret `AWIN_FEED_URL` le 12/10.
  - [ ] **Cdiscount Billetterie — en attente, pas de candidature pour l'instant (07/10).** Vérifié
    par le chef de projet : billets neufs (dont le château) ; lieux déjà vendus dans la zone —
    théâtre municipal, château (dont la chapelle de la Trinité), église Saint-Louis, halle de
    Villars, Grand Parquet, prairie du Bois d'Hyver — mais **aucun spectacle en vente** ce jour.
    Les noms de lieux au format « LIEU - VILLE - VILLE » sont ceux de France Billet : catalogue
    probablement revendu. Décision : attendre la sonde 83d ; ne candidater que si Fnac Spectacles
    refuse, ou si 83d montre que Cdiscount vend des dates absentes du flux France Billet. Le
    billet du château y fait doublon avec Tiqets : à comparer (prix, commission) seulement si
    Tiqets décevait en 83f. Texte d'origine — Avant de candidater, vérifier : (1) billets
    **neufs**, pas de revente entre particuliers (écartée le 05/10) ; (2) chercher un spectacle du
    théâtre municipal de Fontainebleau ou de L'Escale (Melun) sur leur site, pour voir quel
    billettiste fournit le catalogue (s'il recoupe France Billet, il n'apporte rien) ; (3) flux
    produit disponible ou non. Même sonde que 83d s'il est accepté.
  - **Absents d'Awin France (07/10)** : Ticketmaster, Ceetiz, Funbooker, Smartbox, Wonderbox.
    Ticketmaster sort de 83e tant qu'on ne lui trouve pas un autre réseau.
  - [ ] **GetYourGuide — suivi à faire (noté le 12/10).** Seul programme qui servirait à la fois
    83c (Blandy, Courances, absents de Tiqets) et 85 (escalade, canoë, accrobranche, visites
    guidées) : programme direct, 8 %, cookie 30 jours. Avant de candidater : relever ce que
    GetYourGuide vend **dans la zone** (lieu précis, prix affiché, comparable au tarif officiel) ;
    sans offre locale, rien à faire. C'est aussi la réponse aux visites guidées privées proposées
    par GoWithGuide (refusé le 12/10, section E).
  - [ ] **Plus tard** : CJ / Booking.com (seulement si 83f le justifie, 83g).
- [ ] **71. Widget premium** — le gratuit est en ligne (§3.Y). Le premium est de la syndication
  **contre paiement** de données issues en partie de Gemini : décision grounding explicite (§3.G,
  §8) **avant** le premier contrat. Contenu à définir avec les premiers partenaires (sans mention,
  couleurs, mise en avant, statistiques) ; un lien de paiement Stripe et une clé par partenaire,
  sans serveur ni dépendance.
- [ ] **61b. Ré-exporter les PNG sans entrelacement** et le lockup du pied de page à sa taille
  d'affichage. Quelques dizaines de Ko. Sans urgence.

### D. Finitions

- [x] **31. Cache des URL mortes — fait le 12/10 (§7)** : `dead-urls.json`, 14 jours. Reste : lire au
  prochain rapport la mention « dont N déjà connue(s) morte(s) » sur la ligne des liens morts.
- [ ] **32. Branche `data` dédiée — KIV, à planifier avec le chef de projet.** Basculer GitHub
  Pages sur un déploiement par workflow (Settings → Pages → Source : GitHub Actions), ensemble, en
  surveillant la première publication. Plus pressant à chaque page générée ajoutée (78, 81) : le
  bot committe chaque jour.
- [ ] **58c. Fond de carte plus sobre** (CARTO Positron/Voyager). Ajoute un fournisseur de tuiles :
  refusé (21/09), gardé ici parce que la question se reposera.

### E. Tranché — ne pas rouvrir sans raison nouvelle

- **23. Événements récurrents : abandonné (22/09).** Rien n'a jamais produit `dateType:
  "recurring"` ; les branches mortes sont retirées. Les marchés hebdomadaires restent hors périmètre.
- **67. Affichage des images : non (22/09).** 11 % des événements en portent, tous d'OpenAgenda :
  une photo sur une carte sur neuf donnerait un site qui a l'air cassé. Le champ `image` reste.
- **60. Application native : non.** La PWA couvre le besoin. À rouvrir si les analytics montrent
  des visites répétées.
- **37. Bascule vers l'extraction directe seule : abandonné (20/09).** Remplacée par 72 (sources
  légitimes mesurées en parallèle). À rouvrir si Google suspend la clé.
- **22. Filtre « Public cible » : retiré (23/09).** 147 événements sur 197 sont tout public, chaque
  option en renvoyait 73 à 90 %. Un marqueur `family` déduit du contenu reste possible si le
  besoin revient (le hub Toussaint de 81 utilisera la tranche d'âge, sans filtre).
- **38b. Sources d'événements sportifs : il n'en existe pas d'exploitable ici (23/09).** Vérifié
  une par une, pour que la recherche ne soit pas refaite : RNA (annuaire, aucune date) ; API
  Recherche d'entreprises (clubs NAF 93.12Z, mais aucune date d'événement ; nommer quelques clubs
  dans le prompt biaiserait la recherche) ; HelloAsso (pages publiques = scraping, exclu ; API v5
  = OAuth et compte) ; FFA `bases.athle.fr`, FFRandonnée (HTML seul, scraping). Le sport est passé
  de 11 % à 13 % (37 sur 290) après la correction du périmètre : question close.
- **48c. Filtrage des colonnes du tableau de réponses : non (23/09).** Risque accepté par le chef
  de projet ; l'URL est dans un secret GitHub. Rouvrir si le formulaire collecte plus qu'un
  e-mail, ou si l'URL circule.
- **Invitations Awin non sollicitées : refusées (12/10).** Deux invitations automatiques, sans
  réponse ni adhésion : **GoWithGuide** (guides privés sur mesure, 10 %, cookie 30 jours — aucune
  visite à Fontainebleau, public de touristes américains, offre sans lieu ni prix à vérifier, donc
  incompatible avec §3.AA ; les visites guidées passeront par GetYourGuide, section C) et
  **Brickzonehub** (vitrines pour LEGO, marque britannique — aucun rapport avec une sortie ; aucun
  set LEGO du château n'existe de toute façon). Règle pour les suivantes : une invitation n'est
  étudiée que si le partenaire vend un billet ou une activité **dans la zone**, à un lieu et un
  prix vérifiables ; sinon, ni réponse ni adhésion (adhérer, c'est accepter des conditions pour
  rien et encombrer les rapports de 83f).
- **30. Keep-alive du workflow : sans objet.** La règle d'inactivité de 60 jours ne peut pas se
  déclencher avec un cron quotidien.

### Milestones

**Beta gate (friends & family):** Step 0 + P0 (1–6) + P1 (7–12) + items 14–17 and 34–35 (item 15 needs the Google Form link), with at least one week of clean automated runs. **Only as a small private test** while items 37/27 are under way (decision 40).
**Outreach gate (city, clubs, INSEAD…):** **re-assess the grounding risk (§8) with the DATAtourisme coverage figures in hand (items 44, 45)** · item 39 · beta feedback processed · items 16, 24 · manual review of a few weeks of published data. The decision of September 20 accepts the risk for a private beta; institutional outreach is a deliberate increase in visibility and must be decided separately.

link data form to get feedback:
https://docs.google.com/forms/d/e/1FAIpQLScRjLM5_R4K_d-0UUJk7lT1hvP8UBKyBMtniKskJviaG8ZRgw/viewform?usp=publish-editor

