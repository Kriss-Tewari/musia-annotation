/**
 * MUSIA annotation backend - paste into a Google Sheet's Extensions > Apps Script.
 *
 * Stores every rating in a "ratings" tab (one row per annotator x story x system;
 * re-saving a story overwrites that annotator's earlier rows), and adds a menu
 * "MUSIA" > "Build evaluation tabs" that lays the ratings out exactly like the
 * existing "MUSIA Evaluation" sheet (one tab per annotator) plus a summary tab.
 *
 * Deploy: Deploy > New deployment > type "Web app"
 *         Execute as: Me   |   Who has access: Anyone
 * Copy the /exec URL into docs/config.js -> appsScriptUrl.
 */

// System codes used by the site -> real run names (same order as config/runs.json).
const RUN_NAMES = {
  S1: "JU Team MCSE-I_run1",
  S2: "NLPFusion-run1",
  S3: "NLPFusion-run2",
  S4: "NLPFusion-run3",
  S5: "NLPFusion-run4",
  S6: "Retriever-run1",
  S7: "team_meoooorun1",
  S8: "Nandini_Divya_run1",
};
const HEADER = ["annotator", "story_id", "run", "run_name", "system_label",
                "visual_quality", "relevance", "consistency", "comment", "saved_at", "received_at"];
const CRIT = [["visual_quality", "visual quality"], ["consistency", "consistency"], ["relevance", "relevance"]];

function ratingsSheet_() {
  const ss = SpreadsheetApp.getActive();
  let sh = ss.getSheetByName("ratings");
  if (!sh) {
    sh = ss.insertSheet("ratings", 0);
    sh.appendRow(HEADER);
    sh.setFrozenRows(1);
    sh.getRange(1, 1, 1, HEADER.length).setFontWeight("bold");
  }
  return sh;
}

function json_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}

function doPost(e) {
  const lock = LockService.getScriptLock();
  try {
    lock.waitLock(20000);
    const body = JSON.parse(e.postData.contents);
    if (body.action !== "save") return json_({ ok: false, error: "unknown action" });
    const who = String(body.annotator || "").trim();
    if (!who || !Array.isArray(body.rows)) return json_({ ok: false, error: "bad payload" });

    const sh = ratingsSheet_();
    const data = sh.getDataRange().getValues();
    const index = {};                                  // "who|story|run" -> row number
    for (let i = 1; i < data.length; i++) {
      index[[String(data[i][0]).toLowerCase(), data[i][1], data[i][2]].join("|")] = i + 1;
    }
    const now = new Date().toISOString();
    const appends = [];
    body.rows.forEach(function (r) {
      const row = [who, r.story_id, r.run, RUN_NAMES[r.run] || r.run, r.label,
                   r.visual_quality, r.relevance, r.consistency, r.comment || "", r.saved_at || now, now];
      const k = [who.toLowerCase(), r.story_id, r.run].join("|");
      if (index[k]) sh.getRange(index[k], 1, 1, row.length).setValues([row]);
      else appends.push(row);
    });
    if (appends.length) sh.getRange(sh.getLastRow() + 1, 1, appends.length, HEADER.length).setValues(appends);
    return json_({ ok: true, saved: body.rows.length });
  } catch (err) {
    return json_({ ok: false, error: String(err) });
  } finally {
    lock.releaseLock();
  }
}

function doGet(e) {
  const p = (e && e.parameter) || {};
  if (p.action !== "get") return json_({ ok: true, service: "musia-annotation" });
  const who = String(p.annotator || "").trim().toLowerCase();
  const data = ratingsSheet_().getDataRange().getValues();
  const rows = [];
  for (let i = 1; i < data.length; i++) {
    if (String(data[i][0]).toLowerCase() !== who) continue;
    rows.push({ story_id: data[i][1], run: data[i][2], visual_quality: data[i][5], relevance: data[i][6],
                consistency: data[i][7], comment: data[i][8], saved_at: String(data[i][9]) });
  }
  return json_({ ok: true, rows: rows });
}

function onOpen() {
  SpreadsheetApp.getUi().createMenu("MUSIA")
    .addItem("Build evaluation tabs (per annotator + summary)", "buildEvaluationTabs")
    .addToUi();
}

/** One tab per annotator in the same layout as the existing "MUSIA Evaluation" sheet, plus "summary". */
function buildEvaluationTabs() {
  const ss = SpreadsheetApp.getActive();
  const data = ratingsSheet_().getDataRange().getValues().slice(1);
  const codes = Object.keys(RUN_NAMES);
  const byWho = {};
  data.forEach(function (r) {
    const who = r[0], sid = r[1], code = r[2];
    byWho[who] = byWho[who] || {};
    byWho[who][sid] = byWho[who][sid] || {};
    byWho[who][sid][code] = { visual_quality: r[5], relevance: r[6], consistency: r[7] };
  });

  const sums = {};  // code -> crit -> [sum, n]
  Object.keys(byWho).sort().forEach(function (who) {
    const name = ("eval - " + who).slice(0, 90);
    let sh = ss.getSheetByName(name);
    if (sh) sh.clear(); else sh = ss.insertSheet(name);
    const row1 = ["Stories"], row2 = ["Stories"];
    codes.forEach(function (c) { CRIT.forEach(function (cr, j) { row1.push(j === 0 ? RUN_NAMES[c] : ""); row2.push(cr[1]); }); });
    const out = [row1, row2];
    Object.keys(byWho[who]).sort().forEach(function (sid) {
      const line = [sid];
      codes.forEach(function (c) {
        CRIT.forEach(function (cr) {
          const v = (byWho[who][sid][c] || {})[cr[0]];
          line.push(v === undefined ? "" : v);
          if (v !== "" && v !== undefined) {
            sums[c] = sums[c] || {}; sums[c][cr[0]] = sums[c][cr[0]] || [0, 0];
            sums[c][cr[0]][0] += Number(v); sums[c][cr[0]][1] += 1;
          }
        });
      });
      out.push(line);
    });
    sh.getRange(1, 1, out.length, out[0].length).setValues(out);
    codes.forEach(function (c, i) { sh.getRange(1, 2 + i * 3, 1, 3).merge().setHorizontalAlignment("center"); });
    sh.getRange(1, 1, 2, 1).merge();
    sh.getRange(1, 1, 2, out[0].length).setFontWeight("bold");
    sh.setFrozenRows(2); sh.setFrozenColumns(1);
  });

  let sm = ss.getSheetByName("summary");
  if (sm) sm.clear(); else sm = ss.insertSheet("summary");
  const out = [["run", "visual quality (mean)", "consistency (mean)", "relevance (mean)", "overall (mean)", "n ratings"]];
  codes.forEach(function (c) {
    const s = sums[c] || {};
    const m = CRIT.map(function (cr) { const x = s[cr[0]]; return x && x[1] ? x[0] / x[1] : ""; });
    const valid = m.filter(function (v) { return v !== ""; });
    out.push([RUN_NAMES[c]].concat(m, [valid.length ? valid.reduce(function (a, b) { return a + b; }, 0) / valid.length : "",
              (s.visual_quality || [0, 0])[1]]));
  });
  sm.getRange(1, 1, out.length, out[0].length).setValues(out);
  sm.getRange(1, 1, 1, out[0].length).setFontWeight("bold");
  sm.getRange(2, 2, out.length - 1, 4).setNumberFormat("0.00");
  SpreadsheetApp.getUi().alert("Built " + Object.keys(byWho).length + " annotator tab(s) and the summary tab.");
}
