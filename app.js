/* MUSIA human-evaluation interface. Plain JS, no build step. */
(() => {
  "use strict";

  const CFG = Object.assign({ title: "", appsScriptUrl: "", assignments: {}, autoScoreMissing: true }, window.MUSIA_CONFIG || {});
  const CRITERIA = [
    { key: "visual_quality", label: "Visual quality",
      desc: "How good the images look on their own: clarity, detail, absence of artefacts or distortions.",
      anchors: ["Broken / unrecognisable", "Heavy artefacts", "Acceptable", "Good, minor flaws", "Clean, professional"] },
    { key: "relevance", label: "Relevance",
      desc: "How well the images depict the key moments, characters and setting of this story.",
      anchors: ["Unrelated to the story", "Loosely related", "Some key moments shown", "Most key moments shown", "Faithfully illustrates the story"] },
    { key: "consistency", label: "Consistency",
      desc: "Whether the sequence holds together: same characters, look and style from image to image.",
      anchors: ["Images unrelated to each other", "Mostly inconsistent", "Partly consistent", "Mostly consistent", "Fully coherent sequence"] },
  ];
  const LETTERS = "ABCDEFGHIJKLMNOPQRSTUVWXYZ";
  const $ = (s, el = document) => el.querySelector(s);

  let manifest = null, annotator = "", stories = [], cur = 0;
  let ratings = {};      // { storyId: { runCode: {visual_quality, relevance, consistency, comment}, _saved: iso } }
  let pending = [];      // story ids saved locally but not yet confirmed by server
  let lbImgs = [], lbIdx = 0, lbTitle = "";

  /* ---------- storage ---------- */
  const key = (k) => `musia:v1:${annotator.toLowerCase()}:${k}`;
  const load = (k, d) => { try { return JSON.parse(localStorage.getItem(key(k))) ?? d; } catch { return d; } };
  const store = (k, v) => { try { localStorage.setItem(key(k), JSON.stringify(v)); } catch {} };

  /* ---------- helpers ---------- */
  function hash(str) { let h = 2166136261; for (const c of str) { h ^= c.charCodeAt(0); h = Math.imul(h, 16777619); } return h >>> 0; }
  function seededShuffle(arr, seed) {
    const a = arr.slice(); let s = seed || 1;
    const rnd = () => ((s = Math.imul(s ^ (s >>> 15), 2246822507) ^ Math.imul(s ^ (s >>> 13), 3266489909)) >>> 0) / 4294967296;
    for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; }
    return a;
  }
  const systemOrder = (sid) => seededShuffle(manifest.runs, hash(annotator.toLowerCase() + "|" + sid));
  const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
  function toast(msg, ms = 2200) { const t = $("#toast"); t.textContent = msg; t.hidden = false; clearTimeout(toast._t); toast._t = setTimeout(() => (t.hidden = true), ms); }

  function storyStatus(sid) {
    const r = ratings[sid]; if (!r) return "none";
    let filled = 0, total = manifest.runs.length * CRITERIA.length;
    for (const code of manifest.runs) for (const c of CRITERIA) if (r[code]?.[c.key]) filled++;
    if (filled === total && r._saved) return "done";
    return filled ? "partial" : "none";
  }

  /* ---------- rubric ---------- */
  function renderRubric(el) {
    el.innerHTML = CRITERIA.map((c) => `<div class="crit"><h4>${c.label}</h4><p>${c.desc}</p>
      <ol>${c.anchors.map((a, i) => `<li><b>${i + 1}</b> ${a}</li>`).join("")}</ol></div>`).join("");
  }

  /* ---------- server sync (Google Apps Script) ---------- */
  function setSync(text, cls = "") { const s = $("#sync-status"); s.textContent = text; s.className = "sync " + cls; }

  function rowsFor(sid) {
    const order = systemOrder(sid);
    return manifest.runs.map((code) => {
      const r = ratings[sid]?.[code] || {};
      return { story_id: sid, run: code, label: "System " + LETTERS[order.indexOf(code)],
        visual_quality: r.visual_quality || "", relevance: r.relevance || "", consistency: r.consistency || "",
        comment: r.comment || "", saved_at: ratings[sid]?._saved || "" };
    });
  }

  async function push(sids) {
    if (!CFG.appsScriptUrl || !sids.length) return true;
    const body = JSON.stringify({ action: "save", annotator, rows: sids.flatMap(rowsFor) });
    try {
      const res = await fetch(CFG.appsScriptUrl, { method: "POST", body, headers: { "Content-Type": "text/plain;charset=utf-8" } });
      const j = await res.json();
      if (!j.ok) throw new Error(j.error || "server error");
      return true;
    } catch (e) {
      // CORS edge cases: fall back to fire-and-forget
      try { await fetch(CFG.appsScriptUrl, { method: "POST", body, mode: "no-cors", headers: { "Content-Type": "text/plain;charset=utf-8" } }); return true; }
      catch { console.warn("sync failed", e); return false; }
    }
  }

  async function flush() {
    if (!CFG.appsScriptUrl) { setSync("Saved in this browser"); return; }
    if (!pending.length) { setSync("✓ All synced", "ok"); return; }
    setSync("Syncing…");
    const batch = pending.slice();
    if (await push(batch)) {
      pending = pending.filter((s) => !batch.includes(s)); store("pending", pending);
      setSync("✓ All synced", "ok");
    } else setSync(`⚠ ${pending.length} not synced — will retry`, "warn");
  }

  async function pullFromServer() {
    if (!CFG.appsScriptUrl) return;
    try {
      const u = CFG.appsScriptUrl + (CFG.appsScriptUrl.includes("?") ? "&" : "?") + "action=get&annotator=" + encodeURIComponent(annotator);
      const j = await (await fetch(u)).json();
      if (!j.ok) return;
      let added = 0;
      for (const row of j.rows || []) {
        const sid = row.story_id, code = row.run;
        if (!manifest.runs.includes(code)) continue;
        ratings[sid] = ratings[sid] || {};
        if (ratings[sid][code] && ratings[sid]._saved && ratings[sid]._saved >= (row.saved_at || "")) continue;
        ratings[sid][code] = { visual_quality: +row.visual_quality || 0, relevance: +row.relevance || 0,
          consistency: +row.consistency || 0, comment: row.comment || "" };
        ratings[sid]._saved = ratings[sid]._saved || row.saved_at || new Date().toISOString();
        added++;
      }
      if (added) { store("ratings", ratings); renderList(); renderProgress(); render(); toast(`Restored ${added} ratings from the server`); }
    } catch (e) { console.warn("could not load server ratings", e); }
  }

  /* ---------- rendering ---------- */
  function renderList() {
    $("#story-list").innerHTML = stories.map((s, i) =>
      `<li data-i="${i}" class="${i === cur ? "active" : ""}"><span class="dot ${storyStatus(s.id)}"></span>${i + 1}. ${s.id.replace("eng_story_", "Story ")}</li>`).join("");
  }
  function renderProgress() {
    const done = stories.filter((s) => storyStatus(s.id) === "done").length;
    $("#progress-text").textContent = `${done} / ${stories.length}`;
    $("#progress-bar").style.width = (stories.length ? (100 * done) / stories.length : 0) + "%";
  }

  function render() {
    const s = stories[cur]; if (!s) return;
    $("#story-pos").textContent = `Story ${cur + 1} of ${stories.length}`;
    $("#story-id").textContent = s.id;
    const tx = $("#story-text");
    tx.classList.remove("expanded");
    if (s.text) { tx.textContent = s.text; tx.classList.remove("empty"); }
    else { tx.textContent = "Story text not available for this story — rate Relevance from what you know of the story, or ask the organisers."; tx.classList.add("empty"); }
    $("#toggle-text").hidden = !s.text || s.text.length < 600;
    $("#toggle-text").textContent = "Show full story";

    ratings[s.id] = ratings[s.id] || {};
    const order = systemOrder(s.id);
    $("#systems").innerHTML = order.map((code, i) => {
      const imgs = s.runs[code] || [];
      if (!imgs.length && CFG.autoScoreMissing && !ratings[s.id][code]) {
        ratings[s.id][code] = { visual_quality: 1, relevance: 1, consistency: 1, comment: "no images submitted" };
      }
      const r = ratings[s.id][code] || {};
      const strip = imgs.length
        ? `<div class="strip">${imgs.map((src, k) => `<figure><img loading="lazy" src="data/${esc(src)}" data-code="${code}" data-k="${k}" alt="System ${LETTERS[i]} image ${k + 1}"><figcaption>${k + 1}</figcaption></figure>`).join("")}</div>`
        : `<div class="no-img">This system submitted no images for this story.</div>`;
      return `<section class="system" data-code="${code}">
        <div class="sys-head"><h3>System ${LETTERS[i]}</h3>
          <span class="badge ${imgs.length ? "" : "warn"}">${imgs.length} image${imgs.length === 1 ? "" : "s"}</span>
          <span class="badge ok status" hidden>rated</span></div>
        ${strip}
        <div class="scores">
          ${CRITERIA.map((c) => `<div class="score"><label>${c.label}</label>
            <div class="scale" data-crit="${c.key}">${[1, 2, 3, 4, 5].map((v) =>
              `<button type="button" data-v="${v}" class="${r[c.key] === v ? "on" : ""}" title="${v} – ${esc(c.anchors[v - 1])}">${v}</button>`).join("")}</div></div>`).join("")}
          <div class="comment"><input placeholder="Optional comment" value="${esc(r.comment)}" data-comment></div>
        </div></section>`;
    }).join("");
    refreshCompleteness();
    $("#main").scrollTop = 0; window.scrollTo({ top: 0 });
    $("#btn-prev").disabled = cur === 0;
    $("#btn-skip").disabled = cur === stories.length - 1;
  }

  function refreshCompleteness() {
    const s = stories[cur]; let missing = 0;
    document.querySelectorAll(".system").forEach((el) => {
      const r = ratings[s.id][el.dataset.code] || {};
      const ok = CRITERIA.every((c) => r[c.key]);
      el.classList.toggle("complete", ok); $(".status", el).hidden = !ok;
      if (!ok) missing++;
    });
    $("#btn-save").disabled = missing > 0;
    $("#missing-msg").textContent = missing ? `${missing} system${missing > 1 ? "s" : ""} still need all three scores` : "";
  }

  /* ---------- actions ---------- */
  function go(i) { cur = Math.max(0, Math.min(stories.length - 1, i)); store("cur", stories[cur].id); renderList(); render(); $("#sidebar").classList.remove("open"); }

  function saveStory() {
    const s = stories[cur];
    ratings[s.id]._saved = new Date().toISOString();
    store("ratings", ratings);
    if (!pending.includes(s.id)) pending.push(s.id);
    store("pending", pending);
    flush();
    renderList(); renderProgress();
    const next = stories.findIndex((x, i) => i > cur && storyStatus(x.id) !== "done");
    const any = stories.findIndex((x) => storyStatus(x.id) !== "done");
    if (next >= 0) { toast("Saved ✓"); go(next); }
    else if (any >= 0) { toast("Saved ✓ — jumping to an unfinished story"); go(any); }
    else { toast("Saved ✓ — all stories done. Thank you!", 4000); render(); }
  }

  function downloadCSV() {
    const head = ["annotator", "story_id", "system_label", "run", "visual_quality", "relevance", "consistency", "comment", "saved_at"];
    const lines = [head.join(",")];
    for (const s of stories) {
      if (!ratings[s.id] || storyStatus(s.id) === "none") continue;
      for (const r of rowsFor(s.id)) lines.push([annotator, r.story_id, r.label, r.run, r.visual_quality, r.relevance, r.consistency, r.comment, r.saved_at]
        .map((v) => `"${String(v).replace(/"/g, '""')}"`).join(","));
    }
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob(["﻿" + lines.join("\n")], { type: "text/csv" }));
    a.download = `musia_ratings_${annotator.replace(/\W+/g, "_")}.csv`; a.click();
  }

  /* ---------- lightbox ---------- */
  function openLB(code, k) {
    const s = stories[cur]; lbImgs = s.runs[code]; lbIdx = k;
    lbTitle = "System " + LETTERS[systemOrder(s.id).indexOf(code)]; showLB(); $("#lightbox").hidden = false;
  }
  function showLB() { $("#lightbox img").src = "data/" + lbImgs[lbIdx]; $("#lightbox figcaption").textContent = `${lbTitle} · image ${lbIdx + 1} of ${lbImgs.length}`; }

  /* ---------- events ---------- */
  function bind() {
    $("#story-list").addEventListener("click", (e) => { const li = e.target.closest("li"); if (li) go(+li.dataset.i); });
    $("#btn-prev").onclick = () => go(cur - 1);
    $("#btn-skip").onclick = () => go(cur + 1);
    $("#btn-save").onclick = saveStory;
    $("#btn-csv").onclick = downloadCSV;
    $("#btn-guide").onclick = () => $("#guide").showModal();
    $("#toggle-list").onclick = () => $("#sidebar").classList.toggle("open");
    $("#btn-user").onclick = () => { if (confirm("Switch annotator? Your ratings stay saved under your name.")) { localStorage.removeItem("musia:v1:last"); location.reload(); } };
    $("#toggle-text").onclick = () => { const t = $("#story-text"); t.classList.toggle("expanded"); $("#toggle-text").textContent = t.classList.contains("expanded") ? "Collapse story" : "Show full story"; };

    $("#systems").addEventListener("click", (e) => {
      const img = e.target.closest("img[data-code]"); if (img) return openLB(img.dataset.code, +img.dataset.k);
      const b = e.target.closest(".scale button"); if (!b) return;
      const code = b.closest(".system").dataset.code, crit = b.parentElement.dataset.crit, sid = stories[cur].id;
      ratings[sid][code] = ratings[sid][code] || {};
      ratings[sid][code][crit] = +b.dataset.v;
      b.parentElement.querySelectorAll("button").forEach((x) => x.classList.toggle("on", x === b));
      store("ratings", ratings); refreshCompleteness(); renderList();
    });
    $("#systems").addEventListener("input", (e) => {
      if (!e.target.matches("[data-comment]")) return;
      const code = e.target.closest(".system").dataset.code, sid = stories[cur].id;
      ratings[sid][code] = ratings[sid][code] || {}; ratings[sid][code].comment = e.target.value; store("ratings", ratings);
    });

    const lb = $("#lightbox");
    lb.addEventListener("click", (e) => {
      if (e.target.closest(".lb-prev")) { lbIdx = (lbIdx - 1 + lbImgs.length) % lbImgs.length; showLB(); }
      else if (e.target.closest(".lb-next")) { lbIdx = (lbIdx + 1) % lbImgs.length; showLB(); }
      else if (e.target === lb || e.target.closest(".lb-close")) lb.hidden = true;
    });
    document.addEventListener("keydown", (e) => {
      if (!lb.hidden) {
        if (e.key === "Escape") lb.hidden = true;
        if (e.key === "ArrowLeft") { lbIdx = (lbIdx - 1 + lbImgs.length) % lbImgs.length; showLB(); }
        if (e.key === "ArrowRight") { lbIdx = (lbIdx + 1) % lbImgs.length; showLB(); }
      }
    });
    window.addEventListener("online", flush);
  }

  function startApp(name) {
    annotator = name.trim();
    localStorage.setItem("musia:v1:last", annotator);
    const assigned = CFG.assignments?.[annotator.toLowerCase()];
    stories = assigned ? manifest.stories.filter((s) => assigned.includes(s.id)) : manifest.stories.slice();
    ratings = load("ratings", {}); pending = load("pending", []);
    const last = load("cur", null); cur = Math.max(0, stories.findIndex((s) => s.id === last));
    $("#welcome").hidden = true; $("#app").hidden = false;
    $("#btn-user").textContent = "👤 " + annotator;
    renderList(); renderProgress(); render(); flush(); pullFromServer();
    if (!load("seenGuide", false)) { $("#guide").showModal(); store("seenGuide", true); }
  }

  async function init() {
    document.title = CFG.title || document.title;
    if (CFG.title) { $("#welcome-title").textContent = CFG.title.split("—")[0].replace(/^MUSIA ·\s*/, "").trim() || CFG.title; $("#brand").textContent = "MUSIA"; }
    renderRubric($("#rubric")); renderRubric($("#rubric2"));
    $("#mode-hint").textContent = CFG.appsScriptUrl
      ? "Your ratings are saved online, so you can stop and continue later — even on another device, using the same name."
      : "Ratings are saved in this browser. When you finish, use “Download CSV” and send the file to the organisers.";
    try {
      manifest = await (await fetch("data/manifest.json", { cache: "no-cache" })).json();
    } catch {
      document.body.innerHTML = `<div style="padding:40px;font-family:system-ui"><h2>Data not built yet</h2><p>Run the <b>Build &amp; deploy</b> GitHub Action (or <code>python scripts/prepare_data.py</code>) to create <code>docs/data/manifest.json</code>.</p></div>`;
      return;
    }
    bind();
    $("#signin").onsubmit = (e) => { e.preventDefault(); startApp($("#annotator").value); };
    const qp = new URLSearchParams(location.search).get("annotator");
    const last = qp || localStorage.getItem("musia:v1:last");
    if (last) startApp(last); else $("#welcome").hidden = false;
  }

  init();
})();
