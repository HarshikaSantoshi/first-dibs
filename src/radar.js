/**
 * Startup Radar: recent Y Combinator startups that are hiring, with their live
 * open roles. The company list comes from yc-oss (an open-source daily mirror of
 * YC's public directory); roles come from each startup's public job board.
 */

import { boardFromWebsite, fetchBoard } from "./ats.js";

const LIST_URL = "https://yc-oss.github.io/api/companies/hiring.json";
const MIN_YEAR = 2024;
const DAY = 86_400_000;

const yearOf = (batch) => Number(String(batch ?? "").match(/20\d\d/)?.[0] ?? 0);
const short = (batch) => {
  const m = String(batch ?? "").match(/(Winter|Summer|Spring|Fall|X)\D*(20)?(\d\d)/i);
  return m ? `${m[1][0].toUpperCase()}${m[3]}` : String(batch ?? "");
};

/** Refresh the company list at most once a day (one request). */
export async function companies(env) {
  const cached = await env.WATCHES.get("radar:list", "json");
  if (cached && Date.now() - cached.at < DAY) return cached.list;
  try {
    const r = await fetch(LIST_URL, { headers: { accept: "application/json" } });
    if (!r.ok) throw new Error(String(r.status));
    const all = await r.json();
    const list = all
      .filter((c) => yearOf(c.batch) >= MIN_YEAR && c.status !== "Inactive")
      .map((c) => ({
        slug: String(c.slug ?? "").slice(0, 80),
        name: String(c.name ?? "").slice(0, 80),
        oneLiner: String(c.one_liner ?? "").slice(0, 160),
        batch: short(c.batch),
        year: yearOf(c.batch),
        website: c.website ?? "",
        logo: c.small_logo_thumb_url ?? "",
        team: Number(c.team_size) || null,
        location: String(c.all_locations ?? "").slice(0, 120),
        tags: [...(c.tags ?? []), ...(c.industries ?? [])].map(String).slice(0, 12),
        yc: c.url ?? `https://www.ycombinator.com/companies/${c.slug}`,
      }))
      .filter((c) => c.slug && c.name)
      .sort((a, b) => b.year - a.year || a.name.localeCompare(b.name));
    await env.WATCHES.put("radar:list", JSON.stringify({ at: Date.now(), list }));
    return list;
  } catch {
    return cached?.list ?? [];
  }
}

/**
 * Find a startup's real open roles.
 * YC startups: their YC jobs page first, then a job board linked from their own
 * website. We never guess by name for YC companies: a guess like "render" can
 * land on a different company's board.
 * Funded startups from the news have no YC page or website, so we try their
 * name on Ashby, Greenhouse and Lever, and flag suspicious matches.
 */
async function findBoard(c) {
  if (c.yc) {
    const yc = await fetchBoard("yc", c.slug);
    if (yc && yc.length) return { ats: "yc", slug: c.slug, jobs: yc };
    const linked = await boardFromWebsite(c.website);
    if (linked && linked.ats !== "yc") {
      const jobs = await fetchBoard(linked.ats, linked.slug);
      if (jobs && jobs.length) return { ats: linked.ats, slug: linked.slug, jobs };
    }
    return null;
  }
  for (const ats of ["ashby", "greenhouse", "lever"]) {
    for (const slug of (c.guesses ?? []).slice(0, 2)) {
      const jobs = await fetchBoard(ats, slug);
      if (jobs && jobs.length) return { ats, slug, jobs };
    }
  }
  return null;
}

/** Look up one company's roles and remember them, tracking when each role first appeared. */
export async function checkCompany(env, c) {
  const key = `radar:co2:${c.slug}`;
  const prev = await env.WATCHES.get(key, "json");
  const found = prev?.ats ? { ats: prev.ats, slug: prev.board, jobs: await fetchBoard(prev.ats, prev.board) } : await findBoard(c);
  const now = Date.now();
  if (!found || !found.jobs) {
    const rec = { checked: now, ats: null };
    await env.WATCHES.put(key, JSON.stringify(rec));
    return rec;
  }
  const firstSeen = prev?.firstSeen ?? {};
  const baseline = !prev?.firstSeen; // the first look isn't "new", just what exists today
  for (const j of found.jobs) if (!(j.id in firstSeen)) firstSeen[j.id] = baseline ? 0 : now;
  const open = new Set(found.jobs.map((j) => j.id));
  for (const id of Object.keys(firstSeen)) if (!open.has(id)) delete firstSeen[id];
  const rec = {
    checked: now,
    ats: found.ats,
    board: found.slug,
    count: found.jobs.length,
    titles: found.jobs.slice(0, 6).map((j) => ({ title: j.title, url: j.url, location: j.location, pay: j.pay ?? "", experience: j.experience ?? "" })),
    firstSeen,
  };
  await env.WATCHES.put(key, JSON.stringify(rec));
  return rec;
}

export const newThisWeek = (rec) => Object.values(rec?.firstSeen ?? {}).filter((t) => t && Date.now() - t < 7 * DAY).length;

/** Hourly: check a few companies we haven't looked at recently. */
export async function radarPass(env, budget) {
  const list = await companies(env);
  let done = 0;
  for (const c of list) {
    if (done >= budget) break;
    const rec = await env.WATCHES.get(`radar:co2:${c.slug}`, "json");
    if (rec && Date.now() - rec.checked < (rec.ats ? DAY / 2 : 7 * DAY)) continue;
    await checkCompany(env, c);
    done++;
  }
  return done;
}
