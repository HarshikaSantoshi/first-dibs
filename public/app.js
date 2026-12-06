const $ = (s) => document.querySelector(s);
const el = (tag, cls, text) => {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text !== undefined) n.textContent = text;
  return n;
};

const post = async (path, body, method = "POST") => {
  const res = await fetch(path, { method, headers: { "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || "Something went wrong. Try again.");
  return data;
};

const list = (v) => v.split(",").map((s) => s.trim()).filter(Boolean);
const boards = [];

// ---------------------------------------------------------------------------
// 1. companies

async function addCompany(input) {
  const msg = $("#add-msg");
  if (!input.trim()) return;
  if (boards.length >= 12) {
    msg.className = "msg error";
    msg.textContent = "That's 12 companies, the most one watch can hold.";
    return;
  }
  msg.className = "msg";
  msg.textContent = `Looking for ${input.trim()}'s job board…`;
  try {
    const { board } = await post("/api/resolve", { input });
    if (boards.some((b) => b.ats === board.ats && b.slug === board.slug)) {
      msg.textContent = `${board.label} is already on your list.`;
      return;
    }
    boards.push(board);
    msg.textContent = `Added ${board.label}: ${board.count} open ${board.count === 1 ? "role" : "roles"} right now.`;
    $("#add-input").value = "";
    renderBoards();
    preview();
  } catch (e) {
    msg.className = "msg error";
    msg.textContent = e.message;
  }
}

function renderBoards() {
  const ul = $("#boards");
  ul.replaceChildren();
  boards.forEach((b, i) => {
    const li = el("li", "", `${b.label} `);
    li.append(el("small", "", `${b.count} open`));
    const x = el("button", "", "×");
    x.type = "button";
    x.setAttribute("aria-label", `Remove ${b.label}`);
    x.addEventListener("click", () => {
      boards.splice(i, 1);
      renderBoards();
      preview();
    });
    li.append(x);
    ul.append(li);
  });
}

$("#add-form").addEventListener("submit", (e) => {
  e.preventDefault();
  addCompany($("#add-input").value);
});
document.querySelectorAll(".quick").forEach((b) => b.addEventListener("click", () => addCompany(b.textContent)));

// ---------------------------------------------------------------------------
// 2. live preview of matching roles open today

let previewTimer;
function preview() {
  clearTimeout(previewTimer);
  previewTimer = setTimeout(async () => {
    const box = $("#preview");
    if (!boards.length) {
      box.replaceChildren();
      return;
    }
    try {
      const { jobs, total } = await post("/api/preview", { boards, keywords: list($("#keywords").value), places: list($("#places").value) });
      box.replaceChildren(el("p", "count", total ? `${total} matching ${total === 1 ? "role is" : "roles are"} open right now` : "No matching roles open right now. Good: you'll hear first when one appears."));
      const ul = el("ul", "jobs");
      for (const j of jobs.slice(0, 60)) {
        const li = el("li");
        const a = el("a", "", j.title);
        a.href = j.url;
        a.target = "_blank";
        a.rel = "noreferrer";
        li.append(a, el("span", "meta", [j.company, j.location].filter(Boolean).join(" · ")));
        ul.append(li);
      }
      if (jobs.length) box.append(ul);
    } catch (e) {
      box.replaceChildren(el("p", "msg error", e.message));
    }
  }, 450);
}
$("#keywords").addEventListener("input", preview);
$("#places").addEventListener("input", preview);

// fill role words and places from a resume (read once, never stored)

$("#resume-file").addEventListener("change", (e) => ($("#resume-name").textContent = e.target.files[0]?.name ?? ""));

$("#resume-go").addEventListener("click", async (e) => {
  const button = e.currentTarget;
  const msg = $("#resume-msg");
  const file = $("#resume-file").files[0];
  const text = $("#resume-text").value.trim();
  if (!file && !text) {
    msg.className = "msg error";
    msg.textContent = "Choose a file or paste your resume first.";
    return;
  }
  button.disabled = true;
  msg.className = "msg";
  msg.textContent = "Reading your resume…";
  try {
    let res;
    if (file) {
      const form = new FormData();
      form.append("file", file);
      res = await fetch("/api/resume", { method: "POST", body: form });
    } else {
      res = await fetch("/api/resume", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ text }) });
    }
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || "Couldn't read that. Try pasting the text.");
    const merge = (input, words) => {
      const have = list(input.value);
      const lower = have.map((w) => w.toLowerCase());
      input.value = [...have, ...words.filter((w) => !lower.includes(w.toLowerCase()))].join(", ");
    };
    merge($("#keywords"), data.keywords);
    merge($("#places"), data.places);
    msg.textContent = `${data.summary ? `${data.summary}. ` : ""}Filled in below: edit anything that's off.`;
    $("#resume-text").value = "";
    $("#resume-file").value = "";
    $("#resume-name").textContent = "";
    preview();
  } catch (err) {
    msg.className = "msg error";
    msg.textContent = err.message;
  } finally {
    button.disabled = false;
  }
});

// ---------------------------------------------------------------------------
// 3. where to ping you

const topic = (() => {
  const bytes = crypto.getRandomValues(new Uint8Array(10));
  return `firstdibs-${[...bytes].map((b) => b.toString(36).padStart(2, "0")).join("").slice(0, 16)}`;
})();
$("#topic").textContent = topic;

$("#copy-topic").addEventListener("click", async () => {
  try {
    await navigator.clipboard.writeText(topic);
    $("#copy-topic").textContent = "Copied ✓";
  } catch {
    $("#copy-topic").textContent = "Select and copy";
  }
});

$("#test").addEventListener("click", async (e) => {
  const button = e.currentTarget;
  const msg = $("#test-msg");
  button.disabled = true;
  msg.className = "msg";
  msg.textContent = "Sending…";
  try {
    await post("/api/test", { ntfy: topic, webhook: $("#webhook").value.trim() || undefined });
    msg.textContent = "Sent! Check your phone (or channel).";
  } catch (err) {
    msg.className = "msg error";
    msg.textContent = err.message;
  } finally {
    button.disabled = false;
  }
});

// ---------------------------------------------------------------------------
// start

$("#start").addEventListener("click", async (e) => {
  const button = e.currentTarget;
  const msg = $("#start-msg");
  button.disabled = true;
  msg.className = "msg";
  msg.textContent = "Setting it up…";
  try {
    const { id } = await post("/api/watch", {
      boards,
      keywords: list($("#keywords").value),
      places: list($("#places").value),
      ntfy: topic,
      webhook: $("#webhook").value.trim() || undefined,
    });
    location.hash = `w=${id}`;
  } catch (err) {
    msg.className = "msg error";
    msg.textContent = err.message;
    button.disabled = false;
  }
});

// ---------------------------------------------------------------------------
// manage: #w=<private id>

async function showManage(id) {
  $("#create").hidden = true;
  $("#manage").hidden = false;
  $("#manage-link").textContent = location.href;
  try {
    const { watch } = await post(`/api/watch/${id}`, null, "GET");
    const names = watch.boards.map((b) => b.label).join(", ");
    const words = watch.keywords.length ? ` for “${watch.keywords.join(", ")}”` : "";
    const where = watch.places.length ? ` in ${watch.places.join(" or ")}` : "";
    $("#manage-lede").textContent = `Watching ${names}${words}${where}. Checked every hour; you'll get a ping${watch.ntfy ? ` on ntfy topic ${watch.ntfy}` : ""}${watch.webhook ? " in your channel" : ""} when something new appears.`;
    const ul = $("#recent");
    ul.replaceChildren();
    if (!watch.recent?.length) ul.append(el("li", "", "Nothing new yet. That's normal: you'll hear the moment something appears."));
    for (const j of watch.recent ?? []) {
      const li = el("li");
      const a = el("a", "", j.title);
      a.href = j.url;
      a.target = "_blank";
      a.rel = "noreferrer";
      li.append(a, el("span", "meta", [j.company, j.location, new Date(j.found).toLocaleDateString()].filter(Boolean).join(" · ")));
      ul.append(li);
    }
  } catch (e) {
    $("#manage-lede").textContent = e.message;
  }
  $("#copy-link").onclick = async () => {
    try {
      await navigator.clipboard.writeText(location.href);
      $("#copy-link").textContent = "Copied ✓";
    } catch {}
  };
  $("#delete").onclick = async () => {
    if (!confirm("Stop watching and delete this watch?")) return;
    try {
      await post(`/api/watch/${id}`, null, "DELETE");
      location.hash = "";
      location.reload();
    } catch (e) {
      alert(e.message);
    }
  };
}

// Arriving from the Startup Radar with a company to watch: /?add=ats:board:Name
(async () => {
  const add = new URLSearchParams(location.search).get("add");
  if (!add) return;
  const [ats, slug, ...rest] = add.split(":");
  const label = rest.join(":") || slug;
  if (!["greenhouse", "lever", "ashby", "yc"].includes(ats) || !slug) return;
  history.replaceState(null, "", "/");
  await addCompany(
    ats === "yc" ? `https://www.ycombinator.com/companies/${slug}/jobs`
    : ats === "ashby" ? `https://jobs.ashbyhq.com/${slug}`
    : ats === "lever" ? `https://jobs.lever.co/${slug}`
    : `https://boards.greenhouse.io/${slug}`,
  );
  const b = boards.find((x) => x.slug === slug);
  if (b) {
    b.label = label;
    renderBoards();
  }
})();

function route() {
  const m = location.hash.match(/^#w=([\w-]{16,40})$/);
  if (m) showManage(m[1]);
  else {
    $("#create").hidden = false;
    $("#manage").hidden = true;
  }
}
addEventListener("hashchange", route);
route();
