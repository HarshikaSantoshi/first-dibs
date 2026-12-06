/**
 * First Dibs: watch company career pages and get pinged when a matching role appears.
 * One Cloudflare Worker: serves the site, a small JSON API, and an hourly Cron
 * Trigger that checks every watched job board. Watches live in Workers KV.
 */

import { fetchBoard, matches, resolveBoard } from "./ats.js";
import { isTopic, isWebhook, notify } from "./notify.js";
import { checkCompany, companies, newThisWeek, radarPass } from "./radar.js";
import { fundedStartups } from "./funding.js";

const MAX_BOARDS_PER_WATCH = 12;
const MAX_BOARDS_PER_RUN = 24; // Workers allow 50 outgoing requests per run on the free plan
const RADAR_PER_RUN = 3; // up to 6 lookups each; the rest is left for alerts
const MAX_WATCHES = 500;

const json = (body, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" } });

const clean = (list, max, len) =>
  (Array.isArray(list) ? list : String(list ?? "").split(","))
    .map((s) => String(s).trim())
    .filter(Boolean)
    .slice(0, max)
    .map((s) => s.slice(0, len));

function newId() {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

// A tiny per-instance limiter: enough to stop casual abuse of the lookup endpoints.
const hits = new Map();
function tooMany(req, name, perMinute) {
  const ip = req.headers.get("cf-connecting-ip") ?? "local";
  const key = `${name}:${ip}:${Math.floor(Date.now() / 60000)}`;
  const n = (hits.get(key) ?? 0) + 1;
  hits.set(key, n);
  if (hits.size > 5000) hits.clear();
  return n > perMinute;
}

function cleanBoards(list) {
  return (Array.isArray(list) ? list : [])
    .filter((b) => ["greenhouse", "lever", "ashby", "yc"].includes(b?.ats) && /^[A-Za-z0-9_.%-]{1,80}$/.test(b?.slug ?? ""))
    .slice(0, MAX_BOARDS_PER_WATCH)
    .map((b) => ({ ats: b.ats, slug: b.slug, label: String(b.label ?? b.slug).slice(0, 60) }));
}

async function currentMatches(boards, keywords, places) {
  const lists = await Promise.all(boards.map(async (b) => ({ b, jobs: (await fetchBoard(b.ats, b.slug)) ?? [] })));
  return lists.flatMap(({ b, jobs }) => jobs.filter((j) => matches(j, keywords, places)).map((j) => ({ ...j, company: b.label })));
}

const RESUME_PROMPT = `You read a resume and suggest how to filter job listings for this person.
Return JSON only: {"role_words": [...], "places": [...], "summary": "..."}
- role_words: 3 to 6 short phrases that would appear in titles of jobs this person should apply to, e.g. "Machine Learning Engineer", "AI Engineer", "Software Engineer", "New Grad", "Data Scientist". Base them on their actual experience and level.
- places: cities or "Remote" only if the resume states where they are or want to work; otherwise [].
- summary: one friendly line, under 90 characters, like "Early-career ML engineer in San Francisco with RAG and agent experience".
Never include the person's name, email, phone or address.`;

/** Turn an uploaded resume (PDF, Word or text) or pasted text into suggested filters. Nothing is stored. */
async function resumeToFilters(req, env) {
  let text = "";
  const type = req.headers.get("content-type") ?? "";
  if (type.startsWith("multipart/form-data")) {
    const form = await req.formData();
    const file = form.get("file");
    if (file && typeof file === "object") {
      if (file.size > 3_000_000) return json({ error: "That file is over 3 MB. Try pasting the text instead." }, 413);
      const name = String(file.name || "resume.pdf").toLowerCase();
      if (name.endsWith(".txt")) text = await file.text();
      else {
        const out = await env.AI.toMarkdown({ name, blob: new Blob([await file.arrayBuffer()], { type: file.type || "application/pdf" }) });
        text = (Array.isArray(out) ? out[0] : out)?.data ?? "";
      }
    }
    text ||= String(form.get("text") ?? "");
  } else {
    text = String((await req.json().catch(() => ({}))).text ?? "");
  }
  text = text.trim().slice(0, 20_000);
  if (text.length < 80) return json({ error: "Couldn't read enough from that. Try pasting your resume text." }, 400);

  const result = await env.AI.run(env.AI_MODEL || "@cf/zai-org/glm-4.7-flash", {
    messages: [
      { role: "system", content: RESUME_PROMPT },
      { role: "user", content: text },
    ],
    max_tokens: 400,
  });
  const raw = result?.response ?? result?.choices?.[0]?.message?.content ?? result;
  let data = raw;
  if (typeof raw === "string") {
    const m = raw.match(/\{[\s\S]*\}/);
    try {
      data = JSON.parse(m ? m[0] : raw);
    } catch {
      return json({ error: "The AI's answer didn't come out right. Try again." }, 502);
    }
  }
  return json({
    keywords: clean(data?.role_words, 6, 40),
    places: clean(data?.places, 4, 40),
    summary: String(data?.summary ?? "").slice(0, 120),
  });
}

// A tiny team with far more open roles than people is probably a different
// company that happens to use the same job-board name.
const roleInfo = (rec, c) =>
  rec
    ? {
        checked: rec.checked,
        ats: rec.ats,
        board: rec.board ?? null,
        count: rec.count ?? 0,
        titles: rec.titles ?? [],
        fresh: newThisWeek(rec),
        suspect: Boolean(rec.ats && c?.team && rec.count > Math.max(12, c.team * 4)),
      }
    : null;

async function radarRaised(env, url) {
  const q = (url.searchParams.get("q") ?? "").toLowerCase().trim().slice(0, 60);
  const round = url.searchParams.get("round") ?? "";
  let list = await fundedStartups(env);
  if (round === "seed") list = list.filter((c) => /seed/i.test(c.round));
  if (round === "a") list = list.filter((c) => /series a/i.test(c.round));
  if (round === "b") list = list.filter((c) => /series [b-z]/i.test(c.round));
  if (q) list = list.filter((c) => `${c.name} ${c.oneLiner} ${c.headline}`.toLowerCase().includes(q));
  const withRoles = await Promise.all(list.slice(0, 60).map(async (c) => ({ ...c, roles: roleInfo(await env.WATCHES.get(`radar:co2:${c.slug}`, "json"), c) })));
  return json({ companies: withRoles, total: list.length });
}

async function radar(req, env, url) {
  if (url.searchParams.get("view") === "raised") return radarRaised(env, url);
  const q = (url.searchParams.get("q") ?? "").toLowerCase().trim().slice(0, 60);
  const ai = url.searchParams.get("ai") === "1";
  const place = url.searchParams.get("place") ?? "";
  const batch = url.searchParams.get("batch") ?? "";
  const page = Math.max(0, Number(url.searchParams.get("page")) || 0);
  let list = await companies(env);
  if (ai) list = list.filter((c) => c.tags.some((t) => /artificial intelligence|machine learning|\bai\b|generative|llm|agent/i.test(t)) || /\bAI\b|agent|LLM/.test(c.oneLiner));
  if (place === "sf") list = list.filter((c) => /san francisco|bay area|palo alto|mountain view|san mateo|oakland|berkeley/i.test(c.location));
  if (place === "remote") list = list.filter((c) => /remote/i.test(c.location));
  if (batch) list = list.filter((c) => c.batch === batch);
  if (q) list = list.filter((c) => `${c.name} ${c.oneLiner} ${c.tags.join(" ")}`.toLowerCase().includes(q));
  const total = list.length;
  const slice = list.slice(page * 30, page * 30 + 30);
  const withRoles = await Promise.all(slice.map(async (c) => ({ ...c, roles: roleInfo(await env.WATCHES.get(`radar:co2:${c.slug}`, "json"), c) })));
  const batches = [...new Set((await companies(env)).map((c) => c.batch))].slice(0, 12);
  return json({ companies: withRoles, total, batches });
}

async function api(req, env, path, url) {
  if (path === "/api/radar" && req.method === "GET") return radar(req, env, url);

  // Look up roles for a few companies someone is looking at right now.
  if (path === "/api/radar/check" && req.method === "POST") {
    if (tooMany(req, "radar", 30)) return json({ error: "Slow down a little." }, 429);
    const { slugs } = await req.json().catch(() => ({}));
    const wanted = new Set((Array.isArray(slugs) ? slugs : []).slice(0, 4).map(String));
    const pool = [...(await companies(env)), ...(await fundedStartups(env, { refresh: false }))];
    const list = pool.filter((c) => wanted.has(c.slug));
    const out = {};
    for (const c of list) {
      const prev = await env.WATCHES.get(`radar:co2:${c.slug}`, "json");
      const fresh = prev && Date.now() - prev.checked < (prev.ats ? 6 * 3600_000 : 3 * 86_400_000);
      out[c.slug] = roleInfo(fresh ? prev : await checkCompany(env, c), c);
    }
    return json({ roles: out });
  }

  if (path === "/api/resume" && req.method === "POST") {
    if (tooMany(req, "resume", 4)) return json({ error: "That's a few resumes already. Wait a minute." }, 429);
    return resumeToFilters(req, env);
  }
  const body = req.method === "POST" ? await req.json().catch(() => ({})) : {};

  // Find a company's job board from a name or link.
  if (path === "/api/resolve" && req.method === "POST") {
    if (tooMany(req, "resolve", 20)) return json({ error: "Slow down a little, then try again." }, 429);
    const board = await resolveBoard(body.input);
    return board ? json({ board }) : json({ error: "Couldn't find a Greenhouse, Lever or Ashby job board for that. Try the company's careers page link." }, 404);
  }

  // Roles open right now that match.
  if (path === "/api/preview" && req.method === "POST") {
    if (tooMany(req, "preview", 15)) return json({ error: "Slow down a little, then try again." }, 429);
    const boards = cleanBoards(body.boards);
    const jobs = await currentMatches(boards, clean(body.keywords, 15, 40), clean(body.places, 10, 40));
    return json({ jobs: jobs.slice(0, 200), total: jobs.length });
  }

  // Send a test alert, so people know it works before they leave.
  if (path === "/api/test" && req.method === "POST") {
    if (tooMany(req, "test", 5)) return json({ error: "That's a few tests already. Wait a minute." }, 429);
    const sent = await notify({ ntfy: body.ntfy, webhook: body.webhook }, [{ title: "This is a test from First Dibs", company: "you", url: "https://github.com/HarshikaSantoshi/first-dibs", location: "" }]);
    return sent ? json({ ok: true }) : json({ error: "Nothing was sent. Check the topic name or webhook link." }, 400);
  }

  // Create a watch.
  if (path === "/api/watch" && req.method === "POST") {
    if (tooMany(req, "watch", 5)) return json({ error: "Slow down a little, then try again." }, 429);
    const boards = cleanBoards(body.boards);
    if (!boards.length) return json({ error: "Add at least one company." }, 400);
    if (!isTopic(body.ntfy) && !isWebhook(body.webhook)) return json({ error: "Add a way to reach you: an ntfy topic, or a Discord or Slack webhook." }, 400);
    const count = (await env.WATCHES.get("meta:count", "json")) ?? 0;
    if (count >= MAX_WATCHES) return json({ error: "First Dibs is full for now. Try again later!" }, 503);
    const keywords = clean(body.keywords, 15, 40);
    const places = clean(body.places, 10, 40);
    // Remember every job that exists today, so only genuinely new ones alert.
    await Promise.all(
      boards.map(async (b) => {
        const jobs = await fetchBoard(b.ats, b.slug);
        if (jobs) await rememberBoard(env, b, jobs);
      }),
    );
    const id = newId();
    const watch = { id, boards, keywords, places, ntfy: isTopic(body.ntfy) ? body.ntfy : null, webhook: isWebhook(body.webhook) ? body.webhook : null, created: Date.now(), recent: [] };
    await env.WATCHES.put(`w:${id}`, JSON.stringify(watch));
    await env.WATCHES.put("meta:count", JSON.stringify(count + 1));
    return json({ id });
  }

  // Read or delete a watch with its private id.
  const m = path.match(/^\/api\/watch\/([\w-]{16,40})$/);
  if (m) {
    const watch = await env.WATCHES.get(`w:${m[1]}`, "json");
    if (!watch) return json({ error: "That watch doesn't exist (or was deleted)." }, 404);
    if (req.method === "GET") {
      const { webhook, ...rest } = watch;
      return json({ watch: { ...rest, webhook: webhook ? "set" : null } });
    }
    if (req.method === "DELETE") {
      await env.WATCHES.delete(`w:${m[1]}`);
      const count = (await env.WATCHES.get("meta:count", "json")) ?? 1;
      await env.WATCHES.put("meta:count", JSON.stringify(Math.max(0, count - 1)));
      return json({ ok: true });
    }
  }
  return json({ error: "Not found." }, 404);
}

const boardKey = (b) => `b:${b.ats}:${b.slug.toLowerCase()}`;

async function rememberBoard(env, b, jobs) {
  await env.WATCHES.put(boardKey(b), JSON.stringify({ ids: jobs.map((j) => j.id), checked: Date.now() }));
}

/** The hourly check: fetch each watched board once, find new jobs, alert matching watches. */
export async function runChecks(env) {
  const watches = [];
  let cursor;
  do {
    const page = await env.WATCHES.list({ prefix: "w:", cursor });
    for (const k of page.keys) {
      const w = await env.WATCHES.get(k.name, "json");
      if (w) watches.push(w);
    }
    cursor = page.list_complete ? null : page.cursor;
  } while (cursor);

  // Each board once per run, least recently checked first (so big lists rotate fairly).
  const boards = new Map();
  for (const w of watches) for (const b of w.boards) boards.set(boardKey(b), b);
  const withAge = await Promise.all([...boards.entries()].map(async ([key, b]) => ({ key, b, prev: await env.WATCHES.get(key, "json") })));
  withAge.sort((x, y) => (x.prev?.checked ?? 0) - (y.prev?.checked ?? 0));

  const fresh = new Map(); // board key -> new jobs
  for (const { key, b, prev } of withAge.slice(0, MAX_BOARDS_PER_RUN)) {
    const jobs = await fetchBoard(b.ats, b.slug);
    if (!jobs) continue;
    const known = new Set(prev?.ids ?? []);
    const added = prev ? jobs.filter((j) => !known.has(j.id)) : []; // first sighting: just remember
    fresh.set(key, added);
    if (!prev || added.length || jobs.length !== known.size) await rememberBoard(env, b, jobs);
    else await env.WATCHES.put(key, JSON.stringify({ ...prev, checked: Date.now() }));
  }

  let alerts = 0;
  for (const w of watches) {
    const hitsForWatch = w.boards.flatMap((b) => (fresh.get(boardKey(b)) ?? []).filter((j) => matches(j, w.keywords, w.places)).map((j) => ({ ...j, company: b.label })));
    if (!hitsForWatch.length) continue;
    alerts += await notify(w, hitsForWatch);
    w.recent = [...hitsForWatch.map((j) => ({ ...j, found: Date.now() })), ...(w.recent ?? [])].slice(0, 30);
    await env.WATCHES.put(`w:${w.id}`, JSON.stringify(w));
  }
  return { watches: watches.length, boards: Math.min(boards.size, MAX_BOARDS_PER_RUN), alerts };
}

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    if (url.pathname.startsWith("/api/")) {
      try {
        return await api(req, env, url.pathname, url);
      } catch (e) {
        console.error(e);
        return json({ error: "Something went wrong. Try again." }, 500);
      }
    }
    return env.ASSETS.fetch(req);
  },
  async scheduled(_event, env, ctx) {
    ctx.waitUntil(
      (async () => {
        const r = await runChecks(env);
        await fundedStartups(env, { useAI: true }).catch(() => null); // refreshes at most twice a day; the AI reads leftover headlines here
        const radarChecked = await radarPass(env, RADAR_PER_RUN).catch(() => 0);
        console.log("checked", JSON.stringify({ ...r, radarChecked }));
      })(),
    );
  },
};
