/**
 * Reads the public job boards that Greenhouse, Lever and Ashby publish for every
 * company that uses them (official, unauthenticated, read-only JSON APIs), and
 * turns them into one simple shape: { id, title, url, location }.
 */

const UA = { "user-agent": "FirstDibs/0.1 (+https://github.com/HarshikaSantoshi/first-dibs)", accept: "application/json" };

export async function fetchBoard(ats, slug) {
  const s = encodeURIComponent(slug);
  try {
    if (ats === "yc") return await fetchYcJobs(slug);
    if (ats === "greenhouse") {
      const r = await fetch(`https://boards-api.greenhouse.io/v1/boards/${s}/jobs`, { headers: UA });
      if (!r.ok) return null;
      const data = await r.json();
      return (data.jobs ?? []).map((j) => ({ id: String(j.id), title: String(j.title ?? ""), url: j.absolute_url, location: j.location?.name ?? "" }));
    }
    if (ats === "lever") {
      const r = await fetch(`https://api.lever.co/v0/postings/${s}?mode=json`, { headers: UA });
      if (!r.ok) return null;
      const data = await r.json();
      if (!Array.isArray(data)) return null;
      return data.map((j) => ({ id: String(j.id), title: String(j.text ?? ""), url: j.hostedUrl, location: j.categories?.location ?? "" }));
    }
    if (ats === "ashby") {
      const r = await fetch(`https://api.ashbyhq.com/posting-api/job-board/${s}`, { headers: UA });
      if (!r.ok) return null;
      const data = await r.json();
      return (data.jobs ?? [])
        .filter((j) => j.isListed !== false)
        .map((j) => ({ id: String(j.id), title: String(j.title ?? ""), url: j.jobUrl, location: [j.location, j.isRemote ? "Remote" : ""].filter(Boolean).join(" · ") }));
    }
  } catch {
    return null;
  }
  return null;
}

/**
 * A YC startup's jobs page (ycombinator.com/companies/<slug>/jobs): the roles the
 * company itself posts for YC, often with salary, equity and "new grads OK".
 * The page embeds its data as JSON; if that ever changes we fall back to its links.
 */
const unescapeHtml = (s) => s.replace(/&quot;/g, '"').replace(/&#39;|&#x27;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");

async function fetchYcJobs(slug) {
  const r = await fetch(`https://www.ycombinator.com/companies/${encodeURIComponent(slug)}/jobs`, { headers: { "user-agent": UA["user-agent"], accept: "text/html" } });
  if (!r.ok) return null;
  const html = (await r.text()).slice(0, 2_000_000);
  const jobs = [];
  const seen = new Set();
  const add = (j) => {
    if (!j.id || seen.has(j.id)) return;
    seen.add(j.id);
    jobs.push(j);
  };
  const abs = (u) => (String(u).startsWith("http") ? String(u) : `https://www.ycombinator.com${u}`);
  const pick = (o, re) => {
    const k = Object.keys(o).find((key) => re.test(key) && (typeof o[key] === "string" || typeof o[key] === "number"));
    return k ? String(o[k]) : "";
  };

  // 1) the embedded page data
  const m = html.match(/data-page="([^"]+)"/);
  if (m) {
    try {
      const walk = (v) => {
        if (Array.isArray(v)) return v.forEach(walk);
        if (!v || typeof v !== "object") return;
        const title = typeof v.title === "string" ? v.title : "";
        const url = v.url ?? v.show_path ?? v.showPath ?? v.applyUrl ?? v.apply_url;
        if (title && typeof url === "string" && /\/jobs\//.test(url)) {
          const pay = [pick(v, /salary/i), pick(v, /equity/i)].filter(Boolean).join(" · ");
          add({ id: String(v.id ?? url), title, url: abs(url), location: pick(v, /^location|locations?$/i), pay, experience: pick(v, /experience/i) });
          return;
        }
        Object.values(v).forEach(walk);
      };
      walk(JSON.parse(unescapeHtml(m[1])));
    } catch {
      // fall through to links
    }
  }
  // 2) fallback: job links on the page
  if (!jobs.length) {
    const re = new RegExp(`href="(/companies/${slug.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}/jobs/[^"#?]+)"[^>]*>([^<]{3,120})<`, "g");
    for (const [, path, text] of html.matchAll(re)) add({ id: path.split("/").pop(), title: unescapeHtml(text.trim()), url: abs(path), location: "" });
  }
  return jobs;
}

/** Look for a job board linked from a company's own website (so we know it's theirs). */
export async function boardFromWebsite(website) {
  if (!/^https?:\/\//i.test(website ?? "")) return null;
  try {
    const r = await fetch(website, { headers: { "user-agent": UA["user-agent"], accept: "text/html" }, redirect: "follow" });
    if (!r.ok) return null;
    return fromText((await r.text()).slice(0, 600_000));
  } catch {
    return null;
  }
}

const PATTERNS = [
  ["greenhouse", /(?:boards|job-boards)(?:\.eu)?\.greenhouse\.io\/(?:embed\/job_board\?for=)?([a-z0-9_-]+)/i],
  ["greenhouse", /greenhouse\.io\/embed\/job_board(?:\/js)?\?for=([a-z0-9_-]+)/i],
  ["lever", /jobs(?:\.eu)?\.lever\.co\/([a-z0-9_.-]+)/i],
  ["ashby", /jobs\.ashbyhq\.com\/([a-z0-9_.%-]+)/i],
  ["yc", /ycombinator\.com\/companies\/([a-z0-9_-]+)/i],
];

const IGNORE = new Set(["embed", "js", "api", "v1", "jobs", "industry", "location", "batch"]);

function fromText(text) {
  for (const [ats, re] of PATTERNS) {
    const m = text.match(re);
    if (m && !IGNORE.has(m[1].toLowerCase())) return { ats, slug: decodeURIComponent(m[1]) };
  }
  return null;
}

const label = (s) => s.replace(/[-_.]+/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());

/**
 * Find a company's job board from whatever someone typed: a job board link,
 * a company careers page (we look for an embedded board), or just a name.
 */
export async function resolveBoard(input) {
  const text = String(input ?? "").trim().slice(0, 300);
  if (!text) return null;

  // 1. A job board link, used directly.
  const direct = fromText(text);
  if (direct) return withJobs(direct, label(direct.slug));

  // 2. A careers page: fetch it and look for an embedded board.
  if (/^https?:\/\//i.test(text)) {
    try {
      const r = await fetch(text, { headers: { "user-agent": UA["user-agent"], accept: "text/html" }, redirect: "follow" });
      if (r.ok) {
        const html = (await r.text()).slice(0, 600_000);
        const finalUrl = r.url || text;
        const found = fromText(html) ?? fromText(finalUrl);
        if (found) return withJobs(found, label(new URL(finalUrl).hostname.replace(/^www\.|^careers\.|^jobs\./, "").split(".")[0]));
      }
    } catch {
      // fall through
    }
    return null;
  }

  // 3. Just a name: try the usual board names on all three platforms at once.
  const base = text.toLowerCase().replace(/[^a-z0-9 -]/g, "").trim();
  const slugs = [...new Set([base.replace(/\s+/g, ""), base.replace(/\s+/g, "-")])].filter(Boolean);
  const tries = slugs.flatMap((slug) => ["ashby", "greenhouse", "lever"].map((ats) => ({ ats, slug })));
  const results = await Promise.all(tries.map(async (t) => ({ ...t, jobs: await fetchBoard(t.ats, t.slug) })));
  const hit = results.filter((r) => r.jobs && r.jobs.length).sort((a, b) => b.jobs.length - a.jobs.length)[0];
  return hit ? { ats: hit.ats, slug: hit.slug, label: text.replace(/\b\w/g, (c) => c.toUpperCase()), count: hit.jobs.length } : null;
}

async function withJobs(board, name) {
  const jobs = await fetchBoard(board.ats, board.slug);
  return jobs ? { ...board, label: name, count: jobs.length } : null;
}

/** Does a job match the watch's keywords (any) and places (any)? Empty means "all". */
export function matches(job, keywords, places) {
  const title = job.title.toLowerCase();
  const loc = (job.location ?? "").toLowerCase();
  const kw = keywords.length === 0 || keywords.some((k) => title.includes(k.toLowerCase()));
  const pl = places.length === 0 || places.some((p) => loc.includes(p.toLowerCase()));
  return kw && pl;
}
