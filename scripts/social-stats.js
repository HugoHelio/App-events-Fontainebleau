#!/usr/bin/env node
/**
 * Reads the public side of the Facebook page and the Instagram account (followers, latest posts)
 * and hands it to the project lead's private dashboard. Run daily by .github/workflows/reseaux.yml.
 *
 * Read only at Meta: nothing is published, nothing is written in this repository. The repository and
 * its logs are public, so NO FIGURE IS EVER PRINTED here.
 *
 * Authentication to the dashboard is GitHub's own identity token for this workflow on main
 * (OIDC): there is no shared key to store. What the Meta token may not read (Facebook likes,
 * comments and reach, Instagram reach) is left out.
 *
 * Environment: META_PAGE_TOKEN, META_PAGE_ID, META_IG_USER_ID, and the two ACTIONS_ID_TOKEN_* set
 * by GitHub when the job has `id-token: write`. Zero dependencies (global fetch, Node ≥ 18).
 */
const GRAPH = `https://graph.facebook.com/${process.env.META_GRAPH_VERSION || 'v23.0'}`;
const DASHBOARD = 'https://europe-west1-helioso-virtual-center.cloudfunctions.net/mesuresReseaux';

async function graph(endpoint, params) {
  const res = await fetch(`${GRAPH}/${endpoint}?${new URLSearchParams({ ...params, access_token: process.env.META_PAGE_TOKEN })}`);
  const json = await res.json().catch(() => ({}));
  if (!res.ok || json.error) throw new Error(`Meta : code ${(json.error && json.error.code) || res.status}`);
  return json;
}

const firstLine = (text) => (String(text || '').split('\n').find((l) => l.trim()) || '').trim().slice(0, 120);

async function collect() {
  const page = process.env.META_PAGE_ID, ig = process.env.META_IG_USER_ID;
  const fb = await graph(page, { fields: 'followers_count' });
  const fbPosts = await graph(`${page}/published_posts`, { fields: 'message,created_time,permalink_url,shares', limit: 8 });
  const insta = await graph(ig, { fields: 'followers_count' });
  const igPosts = await graph(`${ig}/media`, { fields: 'caption,timestamp,permalink,like_count,comments_count', limit: 8 });
  return {
    facebook: {
      abonnes: fb.followers_count,
      posts: (fbPosts.data || []).map((p) => ({ titre: firstLine(p.message), date: p.created_time.slice(0, 10), lien: p.permalink_url, partages: (p.shares && p.shares.count) || 0 })),
    },
    instagram: {
      abonnes: insta.followers_count,
      posts: (igPosts.data || []).map((p) => ({ titre: firstLine(p.caption), date: p.timestamp.slice(0, 10), lien: p.permalink, jaime: p.like_count || 0, commentaires: p.comments_count || 0 })),
    },
  };
}

async function identity() {
  const res = await fetch(`${process.env.ACTIONS_ID_TOKEN_REQUEST_URL}&audience=helioso-mesures`, { headers: { Authorization: `Bearer ${process.env.ACTIONS_ID_TOKEN_REQUEST_TOKEN}` } });
  if (!res.ok) throw new Error(`jeton GitHub : ${res.status}`);
  return (await res.json()).value;
}

(async () => {
  const stats = await collect();
  console.log('Facebook et Instagram : lus (aucun chiffre affiché ici, le journal est public).');
  const res = await fetch(DASHBOARD, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${await identity()}` }, body: JSON.stringify(stats) });
  if (!res.ok) throw new Error(`tableau de bord : ${res.status}`);
  console.log('Tableau de bord : à jour.');
})().catch((err) => { console.error(err.message); process.exit(1); });
