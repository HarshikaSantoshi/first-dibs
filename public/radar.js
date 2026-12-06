const $ = (s) => document.querySelector(s);
const el = (tag, cls, text) => {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text !== undefined) n.textContent = text;
  return n;
};

const state = { view: "yc", q: "", ai: true, place: "", batch: "", round: "", page: 0 };
let shown = [];
const cards = new Map(); // slug -> card element

async function load(reset = true) {
  if (reset) {
    state.page = 0;
    shown = [];
    cards.clear();
    $("#list").replaceChildren();
  }
  const params = new URLSearchParams(
    state.view === "raised"
      ? { view: "raised", q: state.q, round: state.round }
      : { q: state.q, ai: state.ai ? "1" : "0", place: state.place, batch: state.batch, page: String(state.page) },
  );
  $("#count").textContent = state.view === "raised" ? "Reading the latest funding news…" : "Loading…";
  const res = await fetch(`/api/radar?${params}`);
  const data = await res.json();
  const sel = $("#batch");
  if (sel.options.length === 1) for (const b of data.batches ?? []) sel.append(new Option(b, b));
  shown.push(...data.companies);
  $("#count").textContent = data.total
    ? state.view === "raised" ? `${data.total} startups raised money in the last two weeks` : `${data.total} startups hiring`
    : "No startups match. Try fewer filters.";
  for (const c of data.companies) $("#list").append(card(c));
  $("#more").hidden = shown.length >= data.total;
  lookupMissing(data.companies);
}

function card(c) {
  const li = el("li", "card-co");
  const head = el("div", "co-head");
  if (c.logo) {
    const img = el("img", "logo");
    img.src = c.logo;
    img.alt = "";
    img.loading = "lazy";
    head.append(img);
  }
  const name = el("div");
  const title = el("a", "co-name", c.name);
  title.href = c.website || c.yc;
  title.target = "_blank";
  title.rel = "noreferrer";
  if (c.round) {
    title.href = c.article;
    const ago = Math.max(0, Math.round((Date.now() - c.date) / 86_400_000));
    name.append(title, el("span", "meta", [c.round, c.amount, c.date ? (ago === 0 ? "today" : `${ago} ${ago === 1 ? "day" : "days"} ago`) : ""].filter(Boolean).join(" · ")));
  } else {
    name.append(title, el("span", "meta", [c.batch, c.team ? `${c.team} people` : "", c.location.split(";")[0]].filter(Boolean).join(" · ")));
  }
  head.append(name);
  li.append(head, el("p", "one", c.oneLiner));
  if (c.round) {
    const read = el("a", "meta", "Read the news ↗");
    read.href = c.article;
    read.target = "_blank";
    read.rel = "noreferrer";
    li.append(read);
  }
  const roles = el("div", "roles");
  li.append(roles);
  cards.set(c.slug, { li, roles, c });
  paintRoles(c.slug, c.roles);
  return li;
}

function paintRoles(slug, r) {
  const entry = cards.get(slug);
  if (!entry) return;
  const { roles, c } = entry;
  roles.replaceChildren();
  if (r === undefined || r === null) {
    roles.append(el("span", "meta", "Checking their job board…"));
    return;
  }
  if (!r.ats) {
    const a = el("a", "small", c.yc ? "No open roles listed right now: see their YC page ↗" : "No public job board found yet: search their careers page ↗");
    a.href = c.yc ? c.yc : `https://www.google.com/search?q=${encodeURIComponent(`${c.name} careers`)}`;
    a.target = "_blank";
    a.rel = "noreferrer";
    roles.append(a);
    return;
  }
  if (r.suspect) {
    roles.append(el("p", "warn", `Heads up: ${r.count} roles for a ${c.team}-person team. These may belong to a different company with the same name, so check before applying.`));
  }
  const top = el("p", "role-count");
  top.append(`${r.count} open ${r.count === 1 ? "role" : "roles"}`);
  if (r.fresh) top.append(" ", el("span", "new", `+${r.fresh} new this week`));
  roles.append(top);
  const ul = el("ul", "titles");
  for (const t of r.titles.slice(0, 4)) {
    const li = el("li");
    const a = el("a", "", t.title);
    a.href = t.url;
    a.target = "_blank";
    a.rel = "noreferrer";
    li.append(a);
    const extra = [t.pay, t.experience].filter(Boolean).join(" · ");
    if (extra) li.append(el("span", "meta", extra));
    ul.append(li);
  }
  roles.append(ul);
  roles.append(el("span", "meta", r.ats === "yc" ? "Roles from their YC jobs page" : `Roles from ${r.ats === "ashby" ? "jobs.ashbyhq.com" : r.ats === "lever" ? "jobs.lever.co" : "boards.greenhouse.io"}/${r.board}`));
  const watch = el("a", "btn small", "Watch for new roles");
  watch.href = `/?add=${encodeURIComponent(`${r.ats}:${r.board}:${c.name}`)}`;
  roles.append(watch);
}

// Look up job boards for the companies on screen that we haven't checked yet, a few at a time.
async function lookupMissing(list) {
  const missing = list.filter((c) => !c.roles).map((c) => c.slug);
  for (let i = 0; i < missing.length; i += 4) {
    const slugs = missing.slice(i, i + 4);
    try {
      const res = await fetch("/api/radar/check", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ slugs }) });
      if (!res.ok) break;
      const { roles } = await res.json();
      for (const s of slugs) paintRoles(s, roles[s] ?? { ats: null });
    } catch {
      break;
    }
  }
}

document.querySelectorAll("[data-view]").forEach((b) =>
  b.addEventListener("click", () => {
    state.view = b.dataset.view;
    document.querySelectorAll("[data-view]").forEach((x) => x.setAttribute("aria-selected", String(x === b)));
    $("#yc-chips").hidden = state.view !== "yc";
    $("#raised-chips").hidden = state.view !== "raised";
    load();
  }),
);
document.querySelectorAll("[data-round]").forEach((b) =>
  b.addEventListener("click", () => {
    state.round = state.round === b.dataset.round ? "" : b.dataset.round;
    document.querySelectorAll("[data-round]").forEach((x) => x.setAttribute("aria-pressed", String(x.dataset.round === state.round)));
    load();
  }),
);

let t;
$("#q").addEventListener("input", (e) => {
  clearTimeout(t);
  t = setTimeout(() => {
    state.q = e.target.value;
    load();
  }, 350);
});
document.querySelector('[data-filter="ai"]').addEventListener("click", (e) => {
  state.ai = !state.ai;
  e.currentTarget.setAttribute("aria-pressed", String(state.ai));
  load();
});
document.querySelectorAll("[data-place]").forEach((b) =>
  b.addEventListener("click", () => {
    state.place = state.place === b.dataset.place ? "" : b.dataset.place;
    document.querySelectorAll("[data-place]").forEach((x) => x.setAttribute("aria-pressed", String(x.dataset.place === state.place)));
    load();
  }),
);
$("#batch").addEventListener("change", (e) => {
  state.batch = e.target.value;
  load();
});
$("#more").addEventListener("click", () => {
  state.page++;
  load(false);
});
load();
