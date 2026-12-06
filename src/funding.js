/**
 * "Just raised": startups that announced funding in the last two weeks.
 * Reads public news feeds (RSS), keeps funding headlines, and asks Workers AI to
 * pull out the company, round, amount and what it does. Refreshed twice a day.
 */

const HOURS_12 = 12 * 3600_000;
// A single site's feed only carries its latest ~20 stories, so we also search
// Google News across all publishers for the last 14 days of funding headlines.
const gnews = (q) => `https://news.google.com/rss/search?q=${encodeURIComponent(`${q} when:14d`)}&hl=en-US&gl=US&ceid=US:en`;
const DEFAULT_FEEDS = [
  gnews('"raises" "seed round"'),
  gnews('"raises" "Series A"'),
  gnews('"raises" "Series B"'),
  gnews('"raises" "Series C" OR "Series D"'),
  "https://techcrunch.com/category/venture/feed/",
  "https://techcrunch.com/category/artificial-intelligence/feed/",
  "https://news.crunchbase.com/feed/",
];
const FUNDING_WORDS = /\b(raises?|raised|funding|seed round|pre-seed|series [a-f]\b|secures|lands|closes .*round)\b/i;

const decode = (s) =>
  String(s ?? "")
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
    .replace(/<[^>]+>/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&#8217;|&rsquo;/g, "’")
    .replace(/&#8216;|&lsquo;/g, "‘")
    .replace(/&#8220;|&#8221;|&quot;/g, '"')
    .replace(/&#8211;|&#8212;/g, "–")
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)))
    .replace(/\s+/g, " ")
    .trim();

const tag = (block, name) => block.match(new RegExp(`<${name}[^>]*>([\\s\\S]*?)</${name}>`, "i"))?.[1] ?? "";

/** Funding headlines from the feeds, newest first, last 14 days. */
async function headlines(feeds) {
  const out = [];
  for (const url of feeds) {
    try {
      const r = await fetch(url, { headers: { "user-agent": "FirstDibs/0.1 (+https://github.com/HarshikaSantoshi/first-dibs)", accept: "application/rss+xml, application/xml, text/xml" } });
      if (!r.ok) continue;
      const xml = (await r.text()).slice(0, 2_000_000);
      for (const item of xml.split(/<item[\s>]/i).slice(1)) {
        // Google News titles end with " - Publisher"; drop it.
        const title = decode(tag(item, "title")).replace(/\s+-\s+[^-]{2,60}$/, "");
        const link = decode(tag(item, "link"));
        const date = Date.parse(decode(tag(item, "pubDate"))) || 0;
        if (!title || !link || !FUNDING_WORDS.test(title)) continue;
        if (date && Date.now() - date > 14 * 86_400_000) continue;
        out.push({ title, link, date, summary: decode(tag(item, "description")).slice(0, 300) });
      }
    } catch {
      // one feed failing shouldn't stop the others
    }
  }
  const seen = new Set();
  return out.filter((h) => !seen.has(h.title.toLowerCase()) && seen.add(h.title.toLowerCase())).sort((a, b) => b.date - a.date).slice(0, 160);
}

/**
 * Most funding headlines follow one pattern: "Corgi Labs raises $18M Series A to
 * build AI agents". Reading them with rules is instant, free and catches nearly
 * all of them; the AI only handles oddly worded leftovers, in the background.
 */
const VERBS = "raises|raised|lands|secures|closes|nabs|bags|snags|pulls in|picks up|scores|gets";
const DESCRIPTOR = /\b(startup|company|firm|maker|platform|developer|unicorn|rival|spinout|backed|founded|lab|biotech|fintech)\b/i;
const NOT_A_NAME = /^(AI|The|A|An|This|Startup|Startups|Investors|VCs?|Report|Funding|It|They)$/i;

export function parseHeadline(title) {
  const t = title.replace(/^(exclusive|scoop|breaking)\s*:\s*/i, "").trim();
  const m = t.match(new RegExp(`^(.{2,120}?)\\s+(?:${VERBS})\\s+(.+)$`, "i"));
  if (!m) return null;
  // "Discovery Loop, founded by ex-Google researchers," -> "Discovery Loop"
  const who = m[1].split(",")[0].replace(/[:]\s*$/, "").trim();
  // Drop leading descriptions: "Jeff Dean's new startup Discovery Loop" -> "Discovery Loop"
  const words = who.split(/\s+/);
  const name = [];
  for (let i = words.length - 1; i >= 0; i--) {
    const w = words[i];
    if (/^([A-Z0-9&][\w.&'’-]*|&|de|of|and)$/.test(w) && !DESCRIPTOR.test(w) && !/['’]s$/.test(w)) name.unshift(w);
    else break;
  }
  while (name.length && /^(and|of|de|&)$/i.test(name[0])) name.shift();
  if (!name.length || name.length > 5) return null;
  const company = name.join(" ");
  if (NOT_A_NAME.test(company)) return null;
  const rest = m[2];
  const r = rest.match(/pre-?seed|seed|series\s+[a-h]\b/i)?.[0] ?? "";
  const round = /pre-?seed/i.test(r) ? "Pre-seed" : /^seed$/i.test(r) ? "Seed" : r ? `Series ${r.slice(-1).toUpperCase()}` : "Other";
  const what = (rest.match(/\b(?:to|for)\s+(.{6,90})$/i)?.[1] ?? "").replace(/[.\s]+$/, "");
  return { company, round, what };
}

const PROMPT = `You read startup funding news headlines and pull out structured facts.
For each headline that announces a specific company raising money, return one object:
{"i": headline number, "company": "company name only", "round": "Pre-seed|Seed|Series A|Series B|Series C|Series D+|Other", "amount": "e.g. $20M, or empty if not stated", "what": "what the company does, under 80 characters, from the headline or summary"}
Skip roundups, funds raising money for themselves, and headlines that aren't about one company's round.
Reply with JSON only: {"deals": [...]}`;

/** "$18M" -> 18, "$1.2B" -> 1200, anything else -> null */
const millions = (amount) => {
  if (!/\d/.test(String(amount))) return null;
  const m = String(amount).replace(/,/g, "").match(/[$€£]?\s*([\d.]+)\s*(k|m|mn|million|b|bn|billion)?/i);
  if (!m) return null;
  const n = Number(m[1]);
  const unit = (m[2] ?? "m").toLowerCase();
  return unit.startsWith("b") ? n * 1000 : unit === "k" ? n / 1000 : n;
};

/**
 * Keep an amount only if the headline actually states it, and not as a valuation
 * ("valued at $2B"). Mega-rounds are real (a $1.2B seed happens), so we check the
 * source rather than guessing what's plausible.
 */
function amountFromHeadline(amount, headline) {
  const want = millions(amount);
  const raises = [];
  for (const m of headline.matchAll(/[$€£]\s?[\d.,]+\s*(?:k|m|mn|million|b|bn|billion)?/gi)) {
    const before = headline.slice(Math.max(0, m.index - 25), m.index);
    const after = headline.slice(m.index + m[0].length, m.index + m[0].length + 12);
    if (/valu(e|ed|ation)|worth/i.test(before) || /valuation/i.test(after)) continue;
    raises.push(m[0].trim());
  }
  // The AI's amount, if the headline states it as the raise…
  if (want && raises.some((r) => Math.abs(millions(r) - want) <= want * 0.02)) return amount;
  // …otherwise the first raise amount the headline does state, if any.
  return raises[0]?.replace(/\s+/g, "") ?? "";
}

const slugify = (s) => s.toLowerCase().replace(/&/g, "and").replace(/[^a-z0-9]+/g, "");
const hyphenate = (s) => s.toLowerCase().replace(/&/g, "and").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");

/** The "Just raised" list, refreshed at most twice a day. */
export async function fundedStartups(env, { refresh = true, useAI = false } = {}) {
  const cached = await env.WATCHES.get("funding:list:v4", "json");
  if (!refresh) return cached?.list ?? [];
  if (cached && Date.now() - cached.at < HOURS_12) return cached.list;
  // Built-in sources, plus any extra feeds listed in FUNDING_FEEDS.
  const extra = String(env.FUNDING_FEEDS ?? "").split(",").map((s) => s.trim()).filter(Boolean);
  const items = await headlines([...new Set([...DEFAULT_FEEDS, ...extra])]);
  if (!items.length) {
    console.log("[funding] no funding headlines came back from the feeds");
    return cached?.list ?? [];
  }

  // 1) Rules: instant, and they read most headlines.
  const deals = [];
  const leftovers = [];
  items.forEach((h, i) => {
    const d = parseHeadline(h.title);
    if (d) deals.push({ i, ...d, amount: "" });
    else leftovers.push(i);
  });

  // 2) The AI reads the leftovers, only during the background refresh (nobody waits for it).
  if (useAI && leftovers.length && env.AI) {
    const batches = [];
    for (let k = 0; k < leftovers.length; k += 25) batches.push(leftovers.slice(k, k + 25));
    const results = await Promise.all(
      batches.map(async (idx) => {
        try {
          const numbered = idx.map((i) => `${i}. ${items[i].title}`).join("\n");
          const result = await env.AI.run(env.AI_MODEL || "@cf/zai-org/glm-4.7-flash", {
            messages: [
              { role: "system", content: PROMPT },
              { role: "user", content: numbered },
            ],
            max_tokens: 3000,
          });
          const raw = result?.response ?? result?.choices?.[0]?.message?.content ?? result;
          if (Array.isArray(raw)) return raw.filter((d) => d && typeof d === "object");
          if (raw && typeof raw === "object") {
            const list = Array.isArray(raw.deals) ? raw.deals : Object.values(raw).find((v) => Array.isArray(v));
            if (list) return list.filter((d) => d && typeof d === "object");
            if (raw.company) return [raw];
          }
          const text = typeof raw === "string" ? raw : JSON.stringify(raw ?? "");
          const found = [];
          for (const m of text.matchAll(/\{[^{}]*"company"[^{}]*\}/g)) {
            try {
              found.push(JSON.parse(m[0]));
            } catch {}
          }
          return found;
        } catch (e) {
          console.log("[funding] AI batch failed:", e?.message ?? e);
          return [];
        }
      }),
    );
    deals.push(...results.flat());
  }
  console.log(`[funding] read ${items.length} headlines: ${items.length - leftovers.length} by rules, ${leftovers.length} left over${useAI ? " (AI read them)" : ""}; ${deals.length} deals`);
  if (!deals.length) return cached?.list ?? [];

  const list = [];
  const names = new Set();
  for (const d of deals) {
    const name = String(d?.company ?? "").trim().slice(0, 60);
    if (!name || names.has(name.toLowerCase())) continue;
    // Trust, but verify: the headline must actually mention the company.
    const mentions = (x) => x && `${x.title} ${x.summary}`.toLowerCase().includes(name.toLowerCase());
    const h = mentions(items[Number(d?.i)]) ? items[Number(d?.i)] : items.find(mentions);
    if (!h) continue;
    names.add(name.toLowerCase());
    list.push({
      slug: `f-${slugify(name)}`.slice(0, 60),
      name,
      round: String(d.round ?? "Other").slice(0, 20),
      amount: amountFromHeadline(String(d.amount ?? "").slice(0, 20), h.title),
      oneLiner: String(d.what ?? "").slice(0, 120),
      date: h.date,
      article: h.link,
      headline: h.title.slice(0, 200),
      // board guesses: "Acme Robotics" -> acmerobotics, acme-robotics (not just "acme": too easy to match the wrong company)
      guesses: [...new Set([slugify(name), hyphenate(name)])].filter((g) => g.length > 1),
    });
  }
  list.sort((a, b) => b.date - a.date);
  await env.WATCHES.put("funding:list:v4", JSON.stringify({ at: Date.now(), list }));
  return list;
}
