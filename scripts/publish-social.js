#!/usr/bin/env node
/**
 * Posts the Thursday carousel (item 115 d, 06/12) to Instagram and to the Facebook page through
 * Meta's official Graph API. Run by .github/workflows/carousel.yml on Thursday, after the preview
 * issue of Wednesday was left open (closing it is the project lead's veto).
 *
 *   node scripts/publish-social.js carrousel/2026-12-12                 both networks
 *   node scripts/publish-social.js carrousel/2026-12-12 --only=facebook  one (retry after a failure)
 *   node scripts/publish-social.js carrousel/2026-12-12 --essai          upload without publishing
 *
 * Reads carrousel/<saturday>/post.json (written by carousel.js --publier). The images must already
 * be served by the site: the Instagram API fetches them by URL and accepts JPEG only.
 *
 * Also posts a one-off dated message, posts/<date>/post.json (Christmas, New Year: 23/12), run by
 * .github/workflows/posts-programmes.yml. Same format; one image is enough there.
 *
 * Environment:
 *   META_PAGE_TOKEN   page access token that never expires (GitHub secret, never printed)
 *   META_PAGE_ID      Facebook page id, META_IG_USER_ID  Instagram professional account id
 *   SITE_BASE         default https://fontainebleaulive.fr
 *   RESULT_FILE       optional: JSON summary written there ({ instagram: url, facebook: url, errors })
 *
 * --essai creates Instagram's item containers and Facebook's unpublished photos: it proves the
 * token, the rights and the image addresses, and shows nothing to anyone (containers expire after
 * 24 h; unpublished photos stay hidden).
 *
 * Zero dependencies (global fetch, Node ≥ 18).
 */

const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
// Meta upgrades calls to a retired version to the oldest one still served.
const GRAPH = `https://graph.facebook.com/${process.env.META_GRAPH_VERSION || 'v23.0'}`;
const SITE_BASE = (process.env.SITE_BASE || 'https://fontainebleaulive.fr').replace(/\/+$/, '');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

class GraphError extends Error {}

// The token travels in the POST body or in the query of GETs to graph.facebook.com only; error
// messages are Meta's, which never echo it.
async function graph(method, endpoint, params = {}) {
  const token = process.env.META_PAGE_TOKEN;
  const body = new URLSearchParams({ ...params, access_token: token });
  const url = method === 'GET' ? `${GRAPH}/${endpoint}?${body}` : `${GRAPH}/${endpoint}`;
  const res = await fetch(url, method === 'GET' ? {} : { method, body });
  const json = await res.json().catch(() => ({}));
  if (!res.ok || json.error) {
    const e = json.error || {};
    throw new GraphError(`${method} ${endpoint.replace(/\d{6,}/g, '…')} : ${e.message || res.status}${e.code ? ` (code ${e.code}${e.error_subcode ? `/${e.error_subcode}` : ''})` : ''}`);
  }
  return json;
}

// Alt text fields are newer than the rest of the API: if Meta refuses the field, post without it
// rather than not at all (the caption still describes every slide).
async function withAlt(fn, alt) {
  try { return await fn(alt); } catch (err) {
    if (alt && err instanceof GraphError && /alt_text/i.test(err.message)) {
      console.log(`  (texte alternatif refusé, image envoyée sans : ${err.message})`);
      return fn(null);
    }
    throw err;
  }
}

async function checkImages(urls) {
  // Pages deploys a few minutes after the Wednesday commit; on Thursday this is a formality.
  for (const url of urls) {
    let ok = false, last = '';
    for (let i = 0; i < 10 && !ok; i++) {
      const res = await fetch(url, { method: 'HEAD' }).catch((e) => ({ ok: false, status: e.message, headers: new Map() }));
      const type = res.headers.get ? res.headers.get('content-type') || '' : '';
      ok = res.ok && /image\/jpeg/.test(type);
      last = `${res.status} ${type}`;
      if (!ok) await sleep(30000);
    }
    if (!ok) throw new Error(`image pas encore servie par le site : ${url} (${last})`);
  }
}

async function instagram(post, urls, essai) {
  const ig = process.env.META_IG_USER_ID;
  // A single image is posted directly: a carousel needs at least two.
  if (urls.length === 1) {
    const { id } = await withAlt((a) => graph('POST', `${ig}/media`, { image_url: urls[0], caption: post.caption.instagram, ...(a ? { alt_text: a } : {}) }), post.images[0].alt);
    console.log('  Instagram : image reçue');
    return essai ? null : publishContainer(ig, id);
  }
  const children = [];
  for (const [i, url] of urls.entries()) {
    const alt = post.images[i].alt;
    const { id } = await withAlt((a) => graph('POST', `${ig}/media`, { image_url: url, is_carousel_item: 'true', ...(a ? { alt_text: a } : {}) }), alt);
    children.push(id);
    console.log(`  Instagram : image ${i + 1}/${urls.length} reçue`);
  }
  if (essai) return null;
  const { id: container } = await graph('POST', `${ig}/media`, { media_type: 'CAROUSEL', children: children.join(','), caption: post.caption.instagram });
  return publishContainer(ig, container);
}

async function publishContainer(ig, container) {
  // Instagram fetches and checks the images in the background; publishing before FINISHED fails.
  let status = '';
  for (let i = 0; i < 30 && status !== 'FINISHED'; i++) {
    ({ status_code: status } = await graph('GET', container, { fields: 'status_code' }));
    if (status === 'ERROR' || status === 'EXPIRED') throw new Error(`Instagram : publication refusée (${status})`);
    if (status !== 'FINISHED') await sleep(5000);
  }
  if (status !== 'FINISHED') throw new Error(`Instagram : publication toujours en préparation (${status})`);
  const { id } = await graph('POST', `${ig}/media_publish`, { creation_id: container });
  const { permalink } = await graph('GET', id, { fields: 'permalink' }).catch(() => ({}));
  return permalink || `https://www.instagram.com/fontainebleaulive/`;
}

async function facebook(post, urls, essai) {
  const pageId = process.env.META_PAGE_ID;
  const photos = [];
  for (const [i, url] of urls.entries()) {
    const alt = post.images[i].alt;
    const { id } = await withAlt((a) => graph('POST', `${pageId}/photos`, { url, published: 'false', ...(a ? { alt_text_custom: a } : {}) }), alt);
    photos.push(id);
    console.log(`  Facebook : image ${i + 1}/${urls.length} reçue`);
  }
  if (essai) return null;
  const params = { message: post.caption.facebook };
  photos.forEach((id, i) => { params[`attached_media[${i}]`] = JSON.stringify({ media_fbid: id }); });
  const { id } = await graph('POST', `${pageId}/feed`, params);
  return `https://www.facebook.com/${id}`;
}

async function main() {
  const args = process.argv.slice(2);
  const dir = args.find((a) => !a.startsWith('--'));
  const essai = args.includes('--essai');
  const only = (args.find((a) => a.startsWith('--only=')) || '').slice(7);
  if (!dir) throw new Error('usage : node scripts/publish-social.js carrousel/<samedi> [--essai] [--only=instagram|facebook]');
  if (only && !['instagram', 'facebook'].includes(only)) throw new Error(`--only=${only} : instagram ou facebook`);
  for (const k of ['META_PAGE_TOKEN', 'META_PAGE_ID', 'META_IG_USER_ID']) if (!process.env[k]) throw new Error(`${k} manquant`);

  const rel = path.relative(ROOT, path.resolve(ROOT, dir)).replace(/\\/g, '/');
  if (!/^(carrousel|posts)\/\d{4}-\d{2}-\d{2}$/.test(rel)) throw new Error(`dossier inattendu : ${dir}`);
  const post = JSON.parse(fs.readFileSync(path.join(ROOT, rel, 'post.json'), 'utf8'));
  const min = rel.startsWith('posts/') ? 1 : 2;
  if (!post.images || post.images.length < min || post.images.length > 10) throw new Error(`post.json : ${min} à 10 images attendues (limite d’un carrousel Instagram)`);
  const urls = post.images.map((im) => `${SITE_BASE}/${rel}/${encodeURIComponent(im.file)}`);

  console.log(`${essai ? 'Essai (rien de publié)' : 'Publication'} : ${post.sat ? `week-end du ${post.sat}` : `post du ${post.date}`}, ${urls.length} image(s)`);
  await checkImages(urls);

  const result = { instagram: null, facebook: null, errors: [] };
  const targets = only ? [only] : ['instagram', 'facebook'];
  // One network failing must not stop the other: the workflow retries only what failed.
  for (const t of targets) {
    try {
      result[t] = await (t === 'instagram' ? instagram : t === 'facebook' ? facebook : null)(post, urls, essai);
      console.log(`✅ ${t}${essai ? ' : essai réussi' : ` : ${result[t]}`}`);
    } catch (err) {
      result.errors.push(`${t} : ${err.message}`);
      console.error(`❌ ${t} : ${err.message}`);
    }
  }
  if (process.env.RESULT_FILE) fs.writeFileSync(process.env.RESULT_FILE, JSON.stringify(result, null, 2));
  if (result.errors.length) process.exitCode = 1;
}

if (require.main === module) {
  main().catch((err) => {
    console.error('❌ publish-social:', err && err.message ? err.message : err);
    process.exit(1);
  });
}

module.exports = { graph };
