// @ts-check
/**
 * @typedef {{start:number,end:number,at:string,text:string}} Sample
 * @typedef {{id:string,full:string,nick:string,shown:string}} PersonInfo
 * @typedef {{first:string,last:string,nick:string,display:string}} Fields
 * @typedef {{start:number,end:number,at:string,text:string}} Reply
 * @typedef {{label:string,unresolved:boolean,unassigned?:boolean,replies?:Reply[],language?:string|null,own?:boolean,mixed?:boolean,name:string,fields:Fields,person:PersonInfo|null,voice:VoiceMatch|null,voice_hint:VoiceHint|null,hint_name?:string,call?:{label:string,name:string,person:string,applied?:boolean,voice?:{person:string,score:number},voice_name?:string}|null,nearest?:{label:string,score:number}|null,confirmed?:boolean,seconds:number,count:number,hint:string,samples:Sample[],excerpts:{at:string,text:string}[]}} Speaker
 * @typedef {{id:string,first:string,last:string,nick:string,display:string,aliases:string[],prints?:number,voiceprint?:boolean}} Person
 * @typedef {{person:string,score:number,name:string}} VoiceMatch
 * @typedef {{person:string,name:string,score:number,fields:Fields,why:string,threshold:number}} VoiceHint
 * @typedef {{subject:string,start:string,end:string,teams:boolean,attendees?:string[],organizer?:string}} Candidate
 * @typedef {{source:string,subject:string,organizer:string,start:string,end:string,match:string,status:string,candidates:Candidate[]}} Calendar
 * @typedef {{title:string,title_source:string,calendar:Calendar|null,participants:{name:string,source:string}[],outlook_enabled:boolean,start:string}} Meeting
 * @typedef {{person:string,labels:string[],name:string}} SamePerson
 * @typedef {{stem:string,title:string,start:string,duration_s:number,source:string,transcribed:boolean,language:string|null,speaker_sources:string[],has_summary:boolean,has_mix:boolean,speakers:Speaker[],known_names:string[],people:Person[],display_default:string,meeting?:Meeting,same_person?:SamePerson[],can_unmerge?:boolean,edited?:string|null,export_folder?:string,minutes_auto?:boolean,dir?:string,md_viewer?:string,minutes_problem?:string,minutes_pull?:string,timings?:any[],voices_missing?:boolean,voices_mixed?:string[],recorded?:{source:string,call_app?:string|null,duration_s?:number|null,audio_bytes:number,video_bytes:number},failure?:{job:string,text:string,at:string,minutes?:boolean,hint?:{key?:boolean,credit?:boolean,text?:string}}|null,cloud?:{ok:boolean,missing:string,provider:string,model:string},transcribed_with?:{provider:string,model:string,languages:string[],unaligned?:boolean}}} Review
 * @typedef {{stem:string,title:string,start:string,transcribed:boolean,unresolved:number|null,summary?:boolean,unaligned?:boolean,edited?:string|null}} RecordingRow
 */

const $ = (/** @type {string} */ id) => /** @type {HTMLElement} */ (document.getElementById(id));
/** Inside the recordingz review window (review/ in the repository, Tauri): the same page and server, only a few details differ -
 * closing the window stops the server, and the window opens links to other sites in the default browser. */
const DESKTOP = new URLSearchParams(location.search).get("app") === "desktop";
if (DESKTOP) document.documentElement.classList.add("desktop");

/** links to other sites: a new tab in the browser; in the desktop window it opens them in the default browser */
function externalLinks(/** @type {ParentNode} */ root) {
  for (const a of root.querySelectorAll("a[href]")) {
    if (/^https?:/i.test(a.getAttribute("href") || "") && !DESKTOP) { a.setAttribute("target", "_blank"); a.setAttribute("rel", "noopener"); }
  }
}
const main = $("main"), peopleMain = $("peopleMain"), pick = /** @type {HTMLSelectElement} */ ($("pick")), meta = $("meta"), status = $("status");
const audio = /** @type {HTMLAudioElement} */ ($("audio"));
const titleInput = /** @type {HTMLInputElement} */ ($("title"));
let busy = false;  // a summary is being generated on the server
let baseline = "";  // names + title as loaded; anything else = unsaved changes

function snapshot() { return JSON.stringify({ names: collectNames(), title: titleInput.value.trim() }); }
function markClean() { baseline = snapshot(); updateDirty(); }
function isDirty() { return baseline !== "" && snapshot() !== baseline; }
function updateDirty() {
  const st = /** @type {HTMLButtonElement} */ ($("saveTitle"));
  st.disabled = !review || !titleInput.value.trim() || titleInput.value.trim() === (review.title || "").trim();
  const d = $("dirty");
  if (!review) { d.textContent = ""; d.className = "meta"; return; }
  if (!review.transcribed) {  // only the title can change before the transcript exists
    const changed = isDirty();
    d.textContent = changed ? "● neuložený název" : "";
    d.title = changed ? "Uložit ho zapíše (složka a soubory se přejmenují)" : "";
    d.className = changed ? "meta changed" : "meta";
    return;
  }
  if (isDirty()) { d.textContent = "● neuložené změny"; d.title = "Uložit je zapíše do přepisu a titulků (Ctrl+S)"; d.className = "meta changed"; }
  else { d.textContent = "✓ vše uloženo"; d.title = "Uložit je potřeba jen po změně, zápis se přegenerovává jen na vyžádání"; d.className = "meta clean"; }
}
document.addEventListener("input", ev => { if (ev.target instanceof HTMLInputElement || ev.target instanceof HTMLSelectElement) updateDirty(); });
document.addEventListener("change", ev => { if (ev.target instanceof HTMLSelectElement) updateDirty(); });
const MODE_LABEL = { "": "výchozí", first: "jméno", full: "jméno a příjmení", nick: "přezdívka" };
/** @type {Review|null} */ let review = null;
/** @type {Person[]} */ let people = [];
let displayDefault = "nick";
/** @type {HTMLButtonElement|null} */ let playingBtn = null;
let loadSeq = 0;  // guards against a slower, older recording load overwriting the newer one

/** @param {string} url @param {RequestInit=} init */
/** /api/recordings/<stem>/<rest> with the stem and every path part escaped */
function recUrl(/** @type {string} */ stem, /** @type {string[]} */ ...parts) {
  return ["/api/recordings", stem, ...parts].map((x, i) => i ? encodeURIComponent(x) : x).join("/");
}
/** @param {string} method @param {any=} body */
function send(method, body) {
  return { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body || {}) };
}

async function api(url, init) {
  const r = await fetch(url, init);
  const j = await r.json();
  if (!r.ok || j.error) throw new Error(j.error || r.statusText);
  return j;
}

/** @param {string} msg @param {"ok"|"err"|"busy"|""=} kind */
function setStatus(msg, kind = "") { status.textContent = msg; status.title = msg; status.className = kind; }
function setBusy(/** @type {boolean} */ on) {
  busy = on;
  const quit = /** @type {HTMLButtonElement} */ ($("quit"));
  quit.disabled = on; quit.title = on ? "zápis se generuje, počkejte na dokončení" : "";
}
window.addEventListener("beforeunload", ev => { if (busy || isDirty()) { ev.preventDefault(); ev.returnValue = ""; } });
function fmtMin(/** @type {number} */ s) { return s >= 60 ? `${(s / 60).toFixed(1)} min` : `${Math.round(s)} s`; }
function fmtDate(/** @type {string} */ iso) { return iso ? iso.replace("T", " ").slice(0, 16) : ""; }
/** "2.10.2026" – how a date is written in Czech, so the filter finds it typed that way too */
function czDate(/** @type {string} */ iso) {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso || "");
  return m ? `${Number(m[3])}.${Number(m[2])}.${m[1]}` : "";
}
function emptyBox(/** @type {string} */ text) {
  const d = document.createElement("div"); d.className = "empty"; d.textContent = text; return d;
}

/** An action that deletes, changes things or runs long: the first click only arms the button (it says what will
 * happen), the second does it; Zrušit or 6 s without a second click put it back. No browser dialogs. */
function armedButton(/** @type {HTMLButtonElement} */ btn, /** @type {string} */ confirmText, /** @type {() => void} */ action,
                     /** @type {string|(() => string)=} */ question) {
  const original = btn.textContent;
  const fixed = "zatím se nic nesmazalo – potvrďte kliknutím na červené tlačítko, nebo Zrušit";
  let ask = typeof question === "string" ? question : fixed;
  const cancel = document.createElement("button"); cancel.type = "button"; cancel.className = "link cancel"; cancel.textContent = "Zrušit"; cancel.hidden = true;
  let timer = 0;
  const disarm = () => {
    clearTimeout(timer);
    delete btn.dataset.armed; btn.classList.remove("armed"); btn.textContent = original; cancel.hidden = true;
    if (status.textContent === ask) setStatus("");
  };
  cancel.onclick = disarm;
  btn.onclick = () => {
    if (btn.dataset.armed) { disarm(); action(); return; }
    if (!cancel.isConnected && btn.parentElement) btn.insertAdjacentElement("afterend", cancel);
    if (typeof question === "function") ask = question();  // what it will do right now
    btn.dataset.armed = "1"; btn.classList.add("armed"); btn.textContent = confirmText; cancel.hidden = false;
    setStatus(ask, "busy");
    timer = window.setTimeout(() => { if (btn.dataset.armed) disarm(); }, 6000);
  };
}

/** the same for a button whose click handler is already set */
function confirmFirst(/** @type {HTMLButtonElement} */ btn, /** @type {string} */ confirmText, /** @type {string} */ question) {
  const act = btn.onclick;
  armedButton(btn, confirmText, () => { if (act) act.call(btn, new MouseEvent("click")); }, question);
}

/** after a choice in a dropdown that changes things: a button to confirm it (and Zrušit) next to the dropdown */
function confirmChoice(/** @type {HTMLSelectElement} */ sel, /** @type {(value: string) => string} */ label,
                       /** @type {(value: string) => void} */ action) {
  const go = document.createElement("button"); go.type = "button"; go.className = "play armed"; go.hidden = true;
  const no = document.createElement("button"); no.type = "button"; no.className = "link cancel"; no.textContent = "Zrušit"; no.hidden = true;
  const reset = () => { go.hidden = no.hidden = true; sel.value = ""; };
  sel.onchange = () => {
    if (!sel.value) { reset(); return; }
    if (!go.isConnected) { sel.insertAdjacentElement("afterend", no); sel.insertAdjacentElement("afterend", go); }
    go.textContent = label(sel.value); go.hidden = no.hidden = false;
  };
  go.onclick = () => { const v = sel.value; reset(); if (v) action(v); };
  no.onclick = reset;
}

function escapeHtml(/** @type {string} */ s) {
  return String(s).replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c] || c);
}

// ---------------------------------------------------------------- recordings

/** @type {RecordingRow[]} */
let allRows = [];
const filterInput = /** @type {HTMLInputElement} */ ($("filter"));

/** lower case without diacritics, so "team" finds "Team board" and "Jiří" finds "Jiri" */
function foldText(/** @type {string} */ s) {
  return s.normalize("NFKD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
}

/**
 * A picker you type into: the list narrows to items whose text (and `also`, e.g. aliases) contains every typed word,
 * anywhere, without regard to diacritics or case ("svob", "peta", "jiri"); arrows move, Enter or a click picks,
 * Esc closes. Focus alone shows the whole list, like a select.
 * @param {string} placeholder
 * @param {{value:string,text:string,also?:string}[]} items
 * @param {(value:string) => void} onPick
 */
function typeahead(placeholder, items, onPick) {
  const box = document.createElement("div"); box.className = "ta";
  const input = document.createElement("input"); input.type = "text"; input.className = "same taInput";
  input.placeholder = placeholder; input.autocomplete = "off";
  const list = document.createElement("ul"); list.className = "taList"; list.hidden = true;
  box.append(input, list);
  const keys = items.map(it => foldText(`${it.text} ${it.also || ""}`));
  /** @type {number[]} */ let shown = [];
  let active = 0;
  function render() {
    const words = foldText(input.value).split(/\s+/).filter(Boolean);
    shown = items.map((_, i) => i).filter(i => words.every(w => keys[i].includes(w)));
    active = Math.min(active, Math.max(shown.length - 1, 0));
    list.innerHTML = shown.length
      ? shown.map((i, n) => `<li data-n="${n}"${n === active ? ' class="on"' : ""}>${escapeHtml(items[i].text)}</li>`).join("")
      : '<li class="none">nic neodpovídá</li>';
    list.hidden = false;
    list.querySelector("li.on")?.scrollIntoView?.({ block: "nearest" });
  }
  function close() { list.hidden = true; input.value = ""; active = 0; }
  function pickAt(/** @type {number} */ n) {
    const i = shown[n];
    if (i === undefined) return;
    close(); input.blur();
    onPick(items[i].value);
  }
  input.addEventListener("focus", () => { active = 0; render(); });
  input.addEventListener("input", () => { active = 0; render(); });
  input.addEventListener("blur", () => { setTimeout(close, 150); });
  input.addEventListener("keydown", e => {
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      if (list.hidden) { render(); return; }
      active = (active + (e.key === "ArrowDown" ? 1 : -1) + shown.length) % Math.max(shown.length, 1);
      render();
    } else if (e.key === "Enter") {
      e.preventDefault();
      if (!list.hidden) pickAt(active);
    } else if (e.key === "Escape") {
      close(); input.blur();
    }
  });
  // mousedown, not click: picks before the input's blur closes the list
  list.addEventListener("mousedown", e => {
    const li = /** @type {HTMLElement} */ (e.target).closest("li[data-n]");
    if (li) { e.preventDefault(); pickAt(Number(/** @type {HTMLElement} */ (li).dataset.n)); }
  });
  return box;
}

/** the filter is a regular expression when it compiles, otherwise plain text */
function rowMatcher(/** @type {string} */ text) {
  const q = foldText(text.trim());
  if (!q) return () => true;
  let re = null;
  try { re = new RegExp(q); } catch { re = null; }
  filterInput.classList.toggle("bad", re === null && /[[\](){}*+?|\\^$]/.test(q));
  return (/** @type {RecordingRow} */ r) => {
    const hay = foldText(`${r.title} ${r.stem} ${fmtDate(r.start)} ${czDate(r.start)}`);
    return re ? re.test(hay) : hay.includes(q);
  };
}

/** @param {boolean} [jump] switch to the newest match instead of keeping what is open (preset filters) */
/** what is done with a recording: the dropdown has no colours, so it says it in words */
function rowState(/** @type {RecordingRow} */ r) {
  const q = queuePlace(r.stem);  // asked for: say where it is rather than what is missing
  if (q) return { key: "queued", text: q.running ? "⏳ zpracovává se" : `⏳ ve frontě, ${q.place}.` };
  if (!r.transcribed) return { key: "no-transcript", text: "○ bez přepisu" };
  const missing = [];
  if (r.summary === false) missing.push("bez zápisu");  // undefined = an older server that does not say
  if (r.unresolved) missing.push(`${r.unresolved} nepojmenovaných`);
  // names or replies changed after the minutes were written: they need writing again
  if (!missing.length) return r.edited ? { key: "edited", text: "✎ zápis zastaralý" } : { key: "done", text: "✓ hotovo" };
  return { key: r.summary === false ? "no-summary" : "unresolved",
           text: `◐ ${missing.join(", ")}${r.edited ? " · ✎ zápis zastaralý" : ""}` };
}

/** @type {string} */
let stateFilter = "";
/** the processing-state filters (second row); one at a time, a second click clears it */
const STATE_FILTERS = [
  { key: "todo", label: "◐ nezpracované", title: "nahrávky bez přepisu, bez zápisu nebo s nepojmenovanými mluvčími",
    test: (/** @type {RecordingRow} */ r) => rowState(r).key !== "done" || !!r.unaligned || !!r.edited },
  { key: "no-transcript", label: "○ bez přepisu", title: "nahrávky, které ještě nemají přepis",
    test: (/** @type {RecordingRow} */ r) => !r.transcribed },
  { key: "unresolved", label: "? nepojmenované", title: "přepsané nahrávky, kde zůstal někdo nepojmenovaný",
    test: (/** @type {RecordingRow} */ r) => !!r.transcribed && !!r.unresolved },
  { key: "unaligned", label: "⚠ bez zarovnání", title: "přepisy bez zarovnání slov – dlouhé repliky mohou míchat hlasy; vyplatí se je přepsat znovu",
    test: (/** @type {RecordingRow} */ r) => !!r.unaligned },
  { key: "edited", label: "✎ zastaralý zápis", title: "jména nebo repliky se změnily po vzniku všech zápisů – schůzka není hotová, dokud aspoň jeden zápis nepřegenerujete",
    test: (/** @type {RecordingRow} */ r) => !!r.edited },
  { key: "queued", label: "⏳ zpracovává se nebo ve frontě", title: "nahrávky, které se právě zpracovávají nebo čekají ve frontě",
    test: (/** @type {RecordingRow} */ r) => !!queuePlace(r.stem) },
  { key: "trash", label: "🗑 v koši", title: "schůzky dané do koše – jinde v seznamu nejsou; jdou obnovit, nebo smazat natrvalo",
    test: (/** @type {any} */ r) => !!r.inTrash },
];
/** the meetings in the trash: listed only under the "v koši" filter */
/** @type {any[]} */ let trashRows = [];
let trashDays = 0;
/** The filter group folded (meetings + states) or open (+ text search, dates). Folded, the count and "smazat filtry"
 * sit next to the caption (they show a hidden text or date filter too); open, in the Hledat row. Remembered here. */
function setFiltersOpen(/** @type {boolean} */ open) {
  $("filterRows").classList.toggle("folded", !open);
  const btn = $("moreFilters");
  btn.innerHTML = open ? '<span class="arrow">▴</span> méně filtrů' : '<span class="arrow">▾</span> další filtry: hledat, datum';
  btn.setAttribute("aria-expanded", String(open));
  const into = open ? $("textRow") : $("capSlot");
  into.append($("filterCount"), $("clearFilters"));
  try { localStorage.setItem("recordingz.filtersOpen", open ? "1" : "0"); } catch { /* not remembered */ }
}
$("moreFilters").onclick = () => setFiltersOpen($("filterRows").classList.contains("folded"));
{
  let stored = "";
  try { stored = localStorage.getItem("recordingz.filtersOpen") || ""; } catch { /* private mode */ }
  setFiltersOpen(stored === "1");
}
/** the rows a state filter looks at: the trash has its own */
function rowsFor(/** @type {string} */ key) { return key === "trash" ? trashRows : allRows; }
function trashLeft(/** @type {any} */ t) {
  if (t.days_left == null) return "smaže se jen ručně";
  return t.days_left <= 0 ? "smaže se dnes" : t.days_left === 1 ? "smaže se zítra" : `smaže se za ${t.days_left} dní`;
}
/** "1×" in the presets row: only meetings with a single recording (the repeating ones have their own presets).
 * It combines with the state and time rows; a meeting preset and it exclude each other. */
let singleOnly = false;
// ---- the third row: when. A button fills od/do with its range (so it is visible and can be adjusted); the
// list then filters by od/do. A second click on the active button clears it.
const dateFrom = /** @type {HTMLInputElement} */ ($("dateFrom")), dateTo = /** @type {HTMLInputElement} */ ($("dateTo"));
/** @type {string} */ let dateKey = "";
function isoDay(/** @type {Date} */ d) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}
function addDays(/** @type {Date} */ d, /** @type {number} */ n) { const x = new Date(d); x.setDate(x.getDate() + n); return x; }
/** the ranges as [from, to] day strings, both inclusive ("" = open); weeks start on Monday */
function dateRanges(now = new Date()) {
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const monday = addDays(today, -((today.getDay() + 6) % 7));
  const month = new Date(today.getFullYear(), today.getMonth(), 1);
  const lastMonth = new Date(today.getFullYear(), today.getMonth() - 1, 1);
  return [
    // short labels (the row stays one line), the full name in the tooltip
    { key: "today", label: "dnes", name: "dnes", from: isoDay(today), to: isoDay(today) },
    { key: "yesterday", label: "včera", name: "včera", from: isoDay(addDays(today, -1)), to: isoDay(addDays(today, -1)) },
    { key: "week", label: "týden", name: "tento týden", from: isoDay(monday), to: isoDay(today) },
    { key: "lastweek", label: "‹ týden", name: "minulý týden", from: isoDay(addDays(monday, -7)), to: isoDay(addDays(monday, -1)) },
    { key: "month", label: "měsíc", name: "tento měsíc", from: isoDay(month), to: isoDay(today) },
    { key: "lastmonth", label: "‹ měsíc", name: "minulý měsíc", from: isoDay(lastMonth), to: isoDay(addDays(month, -1)) },
    { key: "older", label: "« starší", name: "starší (před minulým měsícem)", from: "", to: isoDay(addDays(lastMonth, -1)) },
  ];
}
function inRange(/** @type {RecordingRow} */ r, /** @type {string} */ from, /** @type {string} */ to) {
  const day = String(r.start || "").slice(0, 10);
  return !!day && (!from || day >= from) && (!to || day <= to);
}
function dateMatcher() {
  const from = dateFrom.value, to = dateTo.value;
  return (/** @type {RecordingRow} */ r) => (!from && !to) || inRange(r, from, to);
}
function renderDates() {
  const box = $("dateBtns");
  box.innerHTML = "";
  for (const d of dateRanges()) {
    const n = allRows.filter(r => inRange(r, d.from, d.to)).length;
    const b = document.createElement("button");
    b.type = "button";
    b.dataset.key = d.key;
    b.textContent = d.label;
    const cnt = document.createElement("span"); cnt.className = "cnt"; cnt.textContent = String(n);
    b.appendChild(cnt);
    b.title = `${d.name}: ${d.from === d.to ? d.from : `${d.from || "…"} – ${d.to || "…"}`} (${n} nahrávek)`;
    if (!n && dateKey !== d.key) b.classList.add("none");
    if (dateKey === d.key) b.classList.add("on");
    b.onclick = () => {
      if (dragMoved) return;
      const off = dateKey === d.key;
      dateKey = off ? "" : d.key;
      dateFrom.value = off ? "" : d.from;
      dateTo.value = off ? "" : d.to;
      const stem = renderPick(true);
      if (stem && (!review || stem !== review.stem)) loadRecording(stem);
    };
    box.appendChild(b);
  }
}
for (const input of [dateFrom, dateTo]) {
  input.addEventListener("change", () => {
    dateKey = "";  // typed by hand: no button is the range any more
    const stem = renderPick(true);
    if (stem && (!review || stem !== review.stem)) loadRecording(stem);
  });
}

/** next to the count "N z M": every filter off at once (text, preset, 1×, state, dates); what is open stays open */
$("clearFilters").onclick = () => {
  filterInput.value = "";
  stateFilter = ""; singleOnly = false;
  dateKey = ""; dateFrom.value = ""; dateTo.value = "";
  filterInput.classList.remove("bad");
  renderPick();
};

/** how many recordings share this recording's meeting title (the same grouping as the presets) */
function titleCount(/** @type {RecordingRow} */ r) {
  const t = (r.title || "").trim();
  return t ? allRows.filter(x => (x.title || "").trim() === t).length : 1;
}

function renderPick(jump) {
  if (jump && !peopleMain.hidden) showTab("speakers", false);  // a filter picks a recording: show it, not the people
  const match = rowMatcher(filterInput.value);
  const inState = STATE_FILTERS.find(f => f.key === stateFilter);
  const inDates = dateMatcher();
  const pool = rowsFor(stateFilter);
  const shown = pool.filter(r => match(r) && (!inState || inState.test(r)) && inDates(r)
                                && (!singleOnly || titleCount(r) === 1));
  const hits = shown.length;
  let current = pick.value;
  if (jump && hits && !shown.some(r => r.stem === current)) current = shown[0].stem;
  // never hide what is open - the select would jump to another recording - but say why it is there
  const openOutside = current && !shown.some(r => r.stem === current)
    ? pool.find(r => r.stem === current) || null : null;
  if (openOutside) shown.unshift(openOutside);
  pick.innerHTML = "";
  for (const r of shown) {
    const o = document.createElement("option");
    o.value = r.stem;
    if (r.inTrash) {  // in the trash: when it goes for good, in its title
      o.textContent = `🗑 ${fmtDate(r.start)} – ${r.title} [${trashLeft(r)}]`;
      pick.appendChild(o);
      continue;
    }
    const q = queuePlace(r.stem);
    if (q) o.className = q.running ? "optRunning" : "optQueued";  // coloured in the open list
    o.textContent = (q ? (q.running ? "⏳ zpracovává se · " : `⏳ ve frontě ${q.place}. · `) : "")
      + (r.unaligned && !q ? "⚠ " : "")
      + `${fmtDate(r.start)} – ${r.title}` + (q ? "" : ` [${rowState(r).text}${r.unaligned ? ", bez zarovnání – přepsat znovu" : ""}]`)
    if (r.unaligned && !q) o.title = "přepis bez zarovnání slov: repliky jsou dlouhé a mohou míchat hlasy – Přepsat znovu od nuly";
      + (openOutside && r.stem === openOutside.stem ? " (otevřená, mimo filtr)" : "");
    pick.appendChild(o);
  }
  if (current && shown.some(r => r.stem === current)) pick.value = current;
  const filtered = !!(filterInput.value.trim() || stateFilter || singleOnly || dateFrom.value || dateTo.value);
  $("filterCount").textContent = filtered ? `${hits} z ${pool.length}` : "";
  $("clearFilters").hidden = !filtered;
  renderTitles();
  return pick.value;
}

function renderTitles() {
  const box = $("titles");
  /** @type {Map<string, number>} */ const counts = new Map();
  for (const r of allRows) {
    const t = (r.title || "").trim();
    if (t) counts.set(t, (counts.get(t) || 0) + 1);
  }
  // the meetings in the order of their newest recording (the list comes newest first)
  /** @type {Map<string, string>} */ const newest = new Map();
  for (const r of allRows) {
    const t = (r.title || "").trim();
    if (t && (!newest.has(t) || String(r.start) > /** @type {string} */ (newest.get(t)))) newest.set(t, String(r.start));
  }
  // presets only for meetings that repeat; the one-off ones are the "neopakující se" filter in the second row
  const top = [...counts.entries()].filter(([, n]) => n > 1)
    .sort((a, b) => String(newest.get(b[0])).localeCompare(String(newest.get(a[0]))) || a[0].localeCompare(b[0], "cs"));
  const active = foldText(filterInput.value.trim());
  box.innerHTML = '<span class="presetLabel" title="zobrazit jen nahrávky jedné opakované schůzky (počet nahrávek v závorce); „jednorázové“ jsou schůzky, které mají jen jednu nahrávku">Podle názvu:</span>';
  const singles = allRows.filter(r => titleCount(r) === 1).length;
  if (singles || singleOnly) {
    const one = document.createElement("button");
    one.type = "button";
    one.id = "singleBtn";
    one.textContent = `jednorázové (${singles})`;
    one.title = "schůzky, které mají jen jednu nahrávku (opakované jsou v dalších předvolbách)";
    if (singleOnly) one.classList.add("on");
    one.onclick = () => {
      if (dragMoved) return;
      singleOnly = !singleOnly;
      if (singleOnly && top.some(([t]) => foldText(t) === active)) filterInput.value = "";  // a meeting preset repeats
      const stem = renderPick(true);
      if (stem && (!review || stem !== review.stem)) loadRecording(stem);
    };
    box.appendChild(one);
  }
  const states = $("states");
  states.innerHTML = '<span class="presetLabel" title="zobrazit jen nahrávky v určitém stavu zpracování">Podle stavu:</span>';
  for (const f of STATE_FILTERS) {
    const n = rowsFor(f.key).filter(f.test).length;
    if (!n && stateFilter !== f.key) continue;
    const b = document.createElement("button");
    b.type = "button";
    b.textContent = `${f.label} (${n})`;
    b.title = f.title;
    if (stateFilter === f.key) b.classList.add("on");
    b.onclick = () => {
      if (dragMoved) return;
      stateFilter = stateFilter === f.key ? "" : f.key;
      const stem = renderPick(true);
      if (stem && (!review || stem !== review.stem)) loadRecording(stem);
    };
    states.appendChild(b);
  }
  states.hidden = states.childElementCount < 2;
  renderDates();
  box.hidden = !top.length && !singles && !singleOnly;
  for (const [title, n] of top) {
    const b = document.createElement("button");
    b.type = "button";
    b.textContent = `${title} (${n})`;
    b.title = `zobrazit jen nahrávky „${title}“`;
    if (active && foldText(title) === active) b.classList.add("on");
    b.onclick = () => {
      if (dragMoved) return;
      filterInput.value = b.classList.contains("on") ? "" : title;
      singleOnly = false;  // a repeating meeting is not a one-off
      const stem = renderPick(true);  // a preset shows its own recordings, so open the newest one
      if (stem && (!review || stem !== review.stem)) loadRecording(stem);
    };
    box.appendChild(b);
  }
}

/** drag a preset row sideways with the mouse (touch and the wheel scroll it natively); a drag is not a click */
let dragMoved = false;
for (const row of [$("titles"), $("states"), $("dates")]) {
  let startX = 0, startScroll = 0, down = false;
  row.addEventListener("pointerdown", ev => {
    if (ev.pointerType !== "mouse" || ev.button !== 0) return;
    if (/** @type {HTMLElement} */ (ev.target).closest("input")) return;  // the date fields take their own clicks
    down = true; dragMoved = false; startX = ev.clientX; startScroll = row.scrollLeft;
  });
  row.addEventListener("pointermove", ev => {
    if (!down) return;
    const dx = ev.clientX - startX;
    if (!dragMoved && Math.abs(dx) < 5) return;
    if (!dragMoved) { dragMoved = true; row.classList.add("dragging"); row.setPointerCapture(ev.pointerId); }
    row.scrollLeft = startScroll - dx;
  });
  const end = () => {
    down = false; row.classList.remove("dragging");
    window.setTimeout(() => { dragMoved = false; }, 0);  // after the click that ends the drag
  };
  row.addEventListener("pointerup", end);
  row.addEventListener("pointercancel", end);
  // a plain wheel scrolls the row sideways when it overflows
  row.addEventListener("wheel", ev => {
    if (row.scrollWidth <= row.clientWidth || Math.abs(ev.deltaX) > Math.abs(ev.deltaY)) return;
    row.scrollLeft += ev.deltaY; ev.preventDefault();
  }, { passive: false });
}

let listSeq = 0;
async function loadList() {
  const seq = ++listSeq;
  const [rows, bin] = await Promise.all([api("/api/recordings?limit=500"),
                                         api("/api/trash").catch(() => ({ items: [], trash_days: 0 }))]);
  if (seq !== listSeq) return;  // a newer request is on its way (e.g. after a rename): never go back to older rows
  allRows = rows;
  trashRows = (bin.items || []).map((/** @type {any} */ t) => ({ ...t, inTrash: true }));
  trashDays = bin.trash_days || 0;
  if (stateFilter === "trash" && !trashRows.length) stateFilter = "";  // emptied: back to the list
  const wanted = location.hash.slice(1);
  const known = (/** @type {string} */ s) => rowsFor(stateFilter).some(r => r.stem === s);
  if (wanted && known(wanted)) pick.value = wanted;
  renderPick();
  if (wanted && known(wanted)) pick.value = wanted;
  else if (!pick.value && pick.options.length) pick.value = pick.options[0].value;
}

async function loadRecording(/** @type {string} */ stem) {
  stopAudio();
  setStatus("");
  const seq = ++loadSeq;
  const binned = trashRows.find(t => t.stem === stem);
  if (binned && !allRows.some(r => r.stem === stem)) { renderTrashed(binned); return; }
  main.innerHTML = '<div class="empty">Načítám…</div>';
  /** @type {Review} */ let r;
  try {
    r = await api(recUrl(stem));
  } catch (e) {
    if (seq === loadSeq) { main.innerHTML = `<div class="empty">${escapeHtml(String(e))}</div>`; review = null; }
    return;
  }
  if (seq !== loadSeq) return;  // the user already switched to another recording
  if (!review || review.stem !== stem) scrollMemory = {};  // another recording starts at the top of each tab
  review = r;
  location.hash = stem;
  titleInput.value = r.title || "";
  people = r.people; displayDefault = r.display_default;
  if (!r.transcribed) {
    meta.textContent = `${fmtDate(r.start)} · ${Math.round((r.duration_s || 0) / 60)} min · bez přepisu`;
    showSub("speakers", false);
    renderNotTranscribed(r);
    renderFailBanner();
    markClean();  // the title can be changed and saved right after recording
    return;
  }
  meta.textContent = `${fmtDate(r.start)} · ${Math.round((r.duration_s || 0) / 60)} min · ${r.language || "?"} · mluvčí z: ${(r.speaker_sources || []).join(", ") || "diarizace"}`;
  renderSpeakers();
  markClean();
  docPick.innerHTML = ""; docPick.dataset.stem = "";
  showSub(subTab, subTab !== "speakers");
  renderQueueBanner();  // last: a running new transcript replaces what was just drawn
}

/** A meeting in the trash: no transcript to show, only what it is and what can be done with it. */
function renderTrashed(/** @type {any} */ t) {
  review = null;
  location.hash = t.stem;
  titleInput.value = t.title || "";
  meta.textContent = `${fmtDate(t.start)} · v koši od ${fmtDate(t.trashed)} · ${trashLeft(t)}`;
  showSub("speakers", false);
  renderQueueBanner();
  main.innerHTML = "";
  const box = document.createElement("div"); box.className = "empty trashBox"; box.dataset.trashed = t.stem;
  box.innerHTML = `<p>🗑 <b>${escapeHtml(t.title)}</b> je v koši – ${escapeHtml(trashLeft(t))}`
    + (trashDays ? ` (koš se vysypává po ${trashDays} dnech, Nastavení → Uchování)` : "") + `.</p>`
    + `<p>Přepis, zápisy i zvuk jsou zatím celé; obnovená schůzka se vrátí mezi ostatní.</p>`;
  const row = document.createElement("p"); row.className = "processActs";
  const back = document.createElement("button"); back.type = "button"; back.className = "primary-btn"; back.id = "trashRestore";
  back.textContent = "Obnovit";
  back.onclick = async () => {
    back.disabled = true;
    try { await api(`/api/trash/${encodeURIComponent(t.stem)}/restore`, send("POST")); }
    catch (e) { setStatus(String(e), "err"); back.disabled = false; return; }
    stateFilter = "";
    await loadList(); pick.value = t.stem; renderPick(); await loadRecording(t.stem);
    setStatus(`„${t.title}“ obnoveno z koše`, "ok");
  };
  const del = document.createElement("button"); del.type = "button"; del.className = "play candNo"; del.id = "trashDelete";
  del.textContent = "Smazat natrvalo";
  armedButton(del, "Potvrdit: smazat natrvalo (nejde vrátit)", async () => {
    try { await api(`/api/trash/${encodeURIComponent(t.stem)}`, send("DELETE")); }
    catch (e) { setStatus(String(e), "err"); return; }
    await afterRemoval(`„${t.title}“ smazáno natrvalo`);
  }, `„${t.title}“ se smaže i se zvukem, přepisem, zápisy a hlasovými otisky z ní – nejde to vrátit. Potvrďte, nebo Zrušit`);
  const all = document.createElement("button"); all.type = "button"; all.className = "play candNo"; all.id = "trashEmpty";
  all.textContent = `Vysypat koš (${trashRows.length})`;
  armedButton(all, `Potvrdit: smazat natrvalo všech ${trashRows.length} schůzek v koši`, async () => {
    /** @type {any} */ let r;
    try { r = await api("/api/trash/empty", send("POST")); }
    catch (e) { setStatus(String(e), "err"); return; }
    await afterRemoval(`koš vysypán: ${r.deleted.length} schůzek smazáno natrvalo`);
  }, `všechny schůzky v koši (${trashRows.length}) se smažou natrvalo – nejde to vrátit. Potvrďte, nebo Zrušit`);
  row.append(back, del, all);
  box.appendChild(row);
  main.appendChild(box);
  markClean();
}

/** a meeting left the list (trash or deleted): the list again, at the first one the filters show */
async function afterRemoval(/** @type {string} */ message) {
  await loadList();
  const stem = renderPick(true);
  if (stem) await loadRecording(stem);
  else { review = null; main.innerHTML = '<div class="empty">Žádná nahrávka.</div>'; }
  setStatus(message, "ok");
}

/** "Do koše" and "Smazat hned" for a meeting, transcribed or not; both ask for a second click. */
function deleteBar(/** @type {Review} */ r) {
  const bar = document.createElement("div"); bar.className = "toolbar deleteBar";
  const bin = document.createElement("button"); bin.type = "button"; bin.className = "play"; bin.id = "toTrash";
  bin.textContent = "🗑 Do koše";
  bin.title = trashDays ? `schůzka zmizí ze seznamu; ${trashDays} dní jde obnovit (filtr „v koši“), pak se smaže natrvalo`
    : "schůzka zmizí ze seznamu; obnovit jde z filtru „v koši“, dokud koš nevysypete";
  armedButton(bin, "Potvrdit: přesunout do koše", async () => {
    try { await api(recUrl(r.stem, "trash"), send("POST")); }
    catch (e) { setStatus(String(e), "err"); return; }
    await afterRemoval(`„${r.title}“ je v koši – obnovit jde přes filtr „🗑 v koši“`);
  }, `„${r.title}“ půjde do koše (obnovit jde přes filtr „v koši“${trashDays ? `, ${trashDays} dní` : ""}) – potvrďte, nebo Zrušit`);
  const del = document.createElement("button"); del.type = "button"; del.className = "play candNo"; del.id = "deleteNow";
  del.textContent = "Smazat hned";
  del.title = "smaže schůzku natrvalo bez koše: zvuk, přepis, zápisy i hlasové otisky z ní";
  armedButton(del, "Potvrdit: smazat natrvalo (nejde vrátit)", async () => {
    try { await api(recUrl(r.stem), send("DELETE")); }
    catch (e) { setStatus(String(e), "err"); return; }
    await afterRemoval(`„${r.title}“ smazáno natrvalo`);
  }, `„${r.title}“ se smaže hned, bez koše – zvuk, přepis, zápisy i hlasové otisky z ní. Nejde to vrátit. Potvrďte, nebo Zrušit`);
  bar.append(bin, del);
  return bar;
}

/** @param {Review} r */
/** Where a recording is in the job queue: "running", its 1-based place among the waiting ones, or null. */
/** does this waiting job wait for the recording's end? (the light ones – minutes in the cloud – run during it) */
function heldJob(/** @type {any} */ j, /** @type {any} */ q) { return !!(j && j.held && (j.hold_all || !q.light)); }
function queuePlace(/** @type {string} */ stem) {
  const j = jobsState;
  if (!j) return null;
  if (j.current && j.current.stem === stem)
    return { running: true, id: j.current.id, name: j.current.name, since: j.current.started || "",
             startedAt: j.current.started_at || "", force: !!j.current.force, held: false, plan: j.current.plan || {} };
  const at = (j.queue || []).findIndex((/** @type {any} */ q) => q.stem === stem);
  return at < 0 ? null : { running: false, id: j.queue[at].id, name: j.queue[at].name, place: at + 1, held: heldJob(j, j.queue[at]),
                           force: !!j.queue[at].force, plan: j.queue[at].plan || {},
                           before: j.current ? j.current.stem : "" };
}

/** What a process job will make, so the expectation is set before it ends: the minutes may wait for names.
 * In the words of the panel's "Provede se" (a 1:1 call names the other side, so its minutes go at once). */
function processWhat(/** @type {any} */ q) {
  if (q.name !== "process") return "zpracování";
  const p = q.plan || {};
  const transcript = p.cloud ? "přepis přes cloud" : "přepis";
  const speakers = (p.cloud ? (p.voices ? ", mluvčí lokálně podle hlasových otisků" : "") : ", rozpoznání mluvčích")
    + (p.only_with ? `, druhá strana pojmenovaná jako ${p.only_with}` : "");
  if (p.minutes === false) return `${transcript}${speakers}, bez zápisu`;
  if (p.only_with) return `${transcript}${speakers}; zápis hned`;
  if (!p.minutes_wait) return `${transcript}${speakers} a zápis`;
  return p.cloud && !p.voices
    ? `${transcript}; zápis počká, až pojmenujete mluvčí (cloud je nerozpozná)`
    : `${transcript}${speakers}; zápis jen když se poznají všichni mluvčí, jinak počká, až je pojmenujete`;
}

/** a waiting job forward: "next" = right after the running one, "now" = stop the running one (it runs again after) */
async function moveJob(/** @type {number} */ id, /** @type {string} */ how, /** @type {HTMLButtonElement} */ btn) {
  btn.disabled = true;
  try {
    const r = await api(`/api/jobs/${id}/${how}`, send("POST"));
    setStatus(r.text || "pořadí změněno", "ok");
    if (r.jobs) setJobs(r.jobs);
  } catch (e) { setStatus(String(e), "err"); btn.disabled = false; }
}

/** The last failed job of the open recording (<stem>.failed.json): pinned with the sub-tabs, so it stays in sight on
 * Mluvčí, Přepis and Zápis until a run of it succeeds or Skrýt; not while the recording waits or runs again. A refused
 * API key says where to fix it. */
function renderFailBanner() {
  const old = document.getElementById("failBanner");
  if (old) old.remove();
  const f = review && review.failure;
  if (!review || !f || queuePlace(review.stem)) return;
  const stem = review.stem;
  const bar = document.createElement("div"); bar.id = "failBanner"; bar.className = "failBanner"; bar.setAttribute("role", "alert");
  bar.innerHTML = `<span class="state">⚠ ${escapeHtml(JOB_NAME[f.job] || f.job || "zpracování")} selhalo</span>`
    + `<span class="note">${escapeHtml(String(f.at || "").replace("T", " ").slice(0, 16))}</span>`
    + (f.hint && f.hint.text ? `<span class="hint">${escapeHtml(f.hint.text)}</span>` : "")
    + `<span class="why">${escapeHtml(f.text)}</span>`;
  const row = document.createElement("p"); row.className = "queueActs";
  if (f.hint && f.hint.key) {
    const keys = document.createElement("button"); keys.type = "button"; keys.textContent = "Otevřít Nastavení";
    keys.onclick = () => $("settingsBtn").click();
    row.appendChild(keys);
  }
  if (f.minutes) {  // the transcript is there, only the minutes failed: write them again, with a model of your choice
    const again = document.createElement("button"); again.type = "button"; again.textContent = "Přegenerovat zápis…";
    again.title = "Vybrat model (třeba jiný než ten, který selhal) a vygenerovat zápis znovu; přepis zůstane";
    again.onclick = () => openMinutesPick(again);
    row.appendChild(again);
  } else if (String(f.job || "").startsWith("process")) {
    const again = document.createElement("button"); again.type = "button"; again.textContent = "Zkusit znovu";
    again.title = "Spustit stejné zpracování znovu (podle nastavení)";
    again.onclick = () => startProcess(stem, again, f.job.includes("--force") ? { force: true } : {});
    row.appendChild(again);
  }
  const hide = document.createElement("button"); hide.type = "button"; hide.textContent = "Skrýt";
  hide.title = "Zpráva zmizí i sama, až zpracování proběhne";
  hide.onclick = async () => {
    hide.disabled = true;
    try { await api(recUrl(stem, "failure"), send("DELETE")); }
    catch (e) { setStatus(String(e), "err"); hide.disabled = false; return; }
    if (review && review.stem === stem) review.failure = null;
    renderFailBanner();
  };
  row.appendChild(hide);
  bar.appendChild(row);
  $("subtabs").appendChild(bar);
}

/** A transcribed recording in the queue: a slim line pinned with the sub-tabs (the page stays readable and
 * editable – nothing changes until its turn). Once its processing starts, the old state is going away: the page
 * empties to the same "being processed" view as a new recording, with the queue buttons, and saving is off. */
function renderQueueBanner() {
  const old = document.getElementById("queueBanner");
  if (old) old.remove();
  renderFailBanner();
  const q = review && review.transcribed ? queuePlace(review.stem) : null;
  // only a new transcript replaces what the page shows; minutes and voices leave the transcript as it is
  const rewriting = !!(q && q.running && q.name === "process");
  const locked = !!(q && q.running && (q.name === "process" || q.name === "voices"));  // labels / names may change
  for (const id of ["save", "saveSum", "saveTitle"]) {
    const b = /** @type {HTMLButtonElement} */ ($(id));
    if (locked) { b.disabled = true; b.dataset.queueLock = "1"; }
    else if (b.dataset.queueLock) { delete b.dataset.queueLock; b.disabled = false; if (id === "saveTitle") updateDirty(); }
  }
  $("subtabs").classList.toggle("runningHere", rewriting);  // no old transcript or minutes to open
  if (!q || !review) return;
  if (q.name === "summary" || q.name === "summarize-as") return;  // minutes: said in the Zápis tab only (minutesJob)
  const what = q.name === "summary" ? "nový zápis" : q.name === "summarize-as" ? "zápis jiným modelem"
    : q.name === "voices" ? "doplnění hlasů" : q.force ? "nový přepis od nuly" : "zpracování";
  if (rewriting) {
    if (!main.querySelector("[data-running]")) {
      showSub("speakers", false);
      main.innerHTML = "";
      baseline = "";  // the cards are gone: nothing unsaved, so the page may reload the new transcript at the end
      updateDirty();
      const box = document.createElement("div"); box.className = "empty"; box.dataset.running = review.stem;
      box.innerHTML = `<p><b>${escapeHtml(review.title)}</b> se právě zpracovává znovu.</p>` +
        `<p class="queued">⏳ Běží ${what}${q.since ? ` (od ${escapeHtml(q.since)})` : ""} – přepis, mluvčí i zápis se nahrazují.</p>` +
        `<p>Až doběhne, nový přepis se tu ukáže sám.</p>`;
      box.appendChild(queueButtons(q));
      main.appendChild(box);
    }
    return;
  }
  const bar = document.createElement("div"); bar.id = "queueBanner"; bar.className = "queueBanner" + (q.running ? " running" : "");
  bar.innerHTML = q.running
    ? `<span class="state">⏳ právě běží: ${what}</span>` +
      `<span class="note">od ${escapeHtml(q.since)}${locked ? " · Uložit je do konce vypnuté" : " · přepis zůstává, jak je"}</span>`
    : `<span class="state">⏳ ve frontě ${q.place}.</span>` +
      `<span class="note">${what}${q.held ? " · čeká na konec nahrávání" : q.before ? ` · teď běží ${escapeHtml(q.before)}` : ""}` +
      ` · do té doby se nic nemění</span>`;
  bar.appendChild(queueButtons(q));
  $("subtabs").appendChild(bar);
}

/** Where a recording without a transcript is in the processing: the same words on Mluvčí, Přepis and Zápis. */
function queuedHtml(/** @type {any} */ q, /** @type {number} */ est) {
  return q.running
    ? `<p class="queued">⏳ Právě se zpracovává${q.since ? ` (od ${escapeHtml(q.since)})` : ""} – ${escapeHtml(processWhat(q))}, zhruba ${est} min.</p>`
    : `<p class="queued">⏳ Je ve frontě na zpracování (${escapeHtml(processWhat(q))}) – <b>${q.place}. v pořadí</b>.` +
      (q.held ? " Čeká na konec nahrávání." : q.before ? ` Teď běží ${escapeHtml(q.before)}.` : "") + `</p>`;
}

/** Minutes the processing of a recording of this length takes, roughly (what the page says up front). */
function processEstimate(/** @type {any} */ r) {
  return Math.max(2, Math.round(Math.round((r.duration_s || 0) / 60) / 6) + 3);
}

function renderNotTranscribed(r) {
  main.innerHTML = "";
  const facts = recordedLine(r);
  if (facts) main.appendChild(facts);
  const box = document.createElement("div"); box.className = "empty";
  box.dataset.queued = r.stem;
  const est = processEstimate(r);
  const q = queuePlace(r.stem);
  if (q) {  // already asked for: say where it is instead of offering it again
    box.innerHTML = `<p><b>${escapeHtml(r.title)}</b> ještě nemá přepis.</p>` + queuedHtml(q, est) +
      `<p>Až doběhne, přepis se tu ukáže sám.</p>`;
    box.appendChild(queueButtons(q));
    main.appendChild(box);
    return;
  }
  renderNotTranscribedOffer(r, box, est);
}

const RECORDED_FROM = { onsite: "na místě (mikrofon počítače)", playback: "přehrávání (zvuk počítače)",
                        manual: "ručně spuštěná nahrávka", import: "importovaný soubor" };
/** e.g. 24 min 49 s, 4 h 0 min */
function fmtLength(/** @type {number} */ s) {
  s = Math.round(s);
  if (s >= 3600) return `${Math.floor(s / 3600)} h ${Math.floor((s % 3600) / 60)} min`;
  return s >= 60 ? `${Math.floor(s / 60)} min ${s % 60} s` : `${s} s`;
}
function fmtBytes(/** @type {number} */ b) {
  if (b >= 1e9) return `${(b / 1e9).toFixed(1).replace(".", ",")} GB`;
  return `${Math.max(1, Math.round(b / 1e6))} MB`;
}
/** "Nahráno: Teams · 24 min 49 s · 507 MB (zvuk 476 MB, video 31 MB)" above the processing offer */
function recordedLine(/** @type {Review} */ r) {
  const f = r.recorded;
  if (!f) return null;
  const from = f.source === "live" ? (f.call_app || "Teams") : (RECORDED_FROM[f.source] || f.source);
  const parts = [from];
  if (f.duration_s) parts.push(fmtLength(f.duration_s));
  const total = f.audio_bytes + f.video_bytes;
  if (total) parts.push(fmtBytes(total) + (f.video_bytes ? ` (zvuk ${fmtBytes(f.audio_bytes)}, video ${fmtBytes(f.video_bytes)})` : ""));
  else parts.push("bez zvuku na disku");
  const p = document.createElement("p"); p.className = "recordedLine"; p.id = "recordedLine";
  p.innerHTML = `<b>Nahráno:</b> ${escapeHtml(parts.join(" · "))}`;
  return p;
}

/** "Zpracovat jako další", "Zpracovat hned", "Zrušit zpracování" for a queued or running job */
function queueButtons(/** @type {any} */ q) {
    const row = document.createElement("p"); row.className = "queueActs";
    if (!q.running) {
      if (q.place > 1) {
        const next = document.createElement("button"); next.type = "button";
        next.textContent = "Zpracovat jako další";
        next.title = "Zařadí se hned za to, co právě běží";
        next.onclick = () => moveJob(q.id, "next", next);
        row.appendChild(next);
      }
      if (q.before) {
        const now = document.createElement("button"); now.type = "button";
        now.textContent = "Zpracovat hned";
        now.title = `Přeruší ${q.before}; to poběží znovu od začátku hned po této nahrávce (co už udělalo, se zahodí)`;
        now.onclick = () => moveJob(q.id, "now", now);
        confirmFirst(now, "Potvrdit: přerušit a zpracovat hned",
                     `${q.before} se přeruší a poběží znovu od začátku – dosavadní práce se zahodí. Potvrďte druhým kliknutím, nebo Zrušit`);
        row.appendChild(now);
      }
    }
    // cancel: a waiting job goes out of the queue at once; the running one asks first (its work so far is lost)
    const cancel = document.createElement("button"); cancel.type = "button"; cancel.className = "danger";
    cancel.textContent = "Zrušit zpracování";
    cancel.onclick = () => moveJob(q.id, "cancel", cancel);
    if (q.running) {
      cancel.title = "Zastaví zpracování; co dosud udělalo, se zahodí. Nahrávku jde zpracovat znovu.";
      confirmFirst(cancel, "Potvrdit: zastavit zpracování",
                   "zpracování se zastaví a dosavadní práce se zahodí – potvrďte druhým kliknutím, nebo Zrušit");
    } else cancel.title = "Vyřadí nahrávku z fronty; zpracovat ji jde znovu kdykoli";
    row.appendChild(cancel);
    return row;
}

function renderNotTranscribedOffer(/** @type {Review} */ r, /** @type {HTMLElement} */ box, /** @type {number} */ est) {
  box.innerHTML = "";
  if (!r.has_mix) box.innerHTML = `<p><b>${escapeHtml(r.title)}</b>: nahrávka nemá zvuk (chybí mix i stopy), přepsat ji nejde.</p>`;
  else {
    const b = document.createElement("button"); b.type = "button"; b.className = "primary-btn";
    b.textContent = "Přepsat a zpracovat";
    armedButton(b, "Potvrdit: přepsat a zpracovat", () => startProcess(r.stem, b), () => processQuestion());
    box.appendChild(processPanel(r, est, b));
  }
  box.appendChild(deleteBar(r));
  main.appendChild(box);
  syncProcess();  // the panel is in the page now
}

/** "✎ zápis zastaralý": names or replies changed after every minutes was written – they may say the old names.
 * Přegenerovat zápis lets the user pick the model (the same as "Uložit a přegenerovat zápis"); one fresh minutes
 * clears the mark. */
function editedBar(/** @type {Review} */ r) {
  const bar = document.createElement("div"); bar.className = "toolbar editedBar";
  const when = String(r.edited || "").replace("T", " ").slice(0, 16);
  bar.innerHTML = `<span>✎ <b>Zápis zastaralý</b> – upraveno ${escapeHtml(when)}, všechny zápisy vznikly dřív a mohou uvádět stará jména.</span> `;
  const b = document.createElement("button"); b.type = "button"; b.className = "play"; b.textContent = "Přegenerovat zápis…";
  b.onclick = () => openMinutesPick(b);
  bar.appendChild(b);
  return bar;
}

/** One processing, a choice per step (fasttrack.choose): the transcript with the speakers and the minutes, each on
 * this PC or in the cloud; the defaults follow the settings (a cloud choice without its key is off, with the reason).
 * Under the steps: the options of each, "Schůzka 1:1", what will be done, and the one button. One panel on the page
 * at a time (the offer of a recording without a transcript, or Přepsat znovu od nuly). */
/** @type {any} */ let procChoices = null;
/** @type {number} */ let procEst = 0;
function processPanel(/** @type {Review} */ r, /** @type {number} */ est, /** @type {HTMLButtonElement} */ button) {
  const c = procChoices = r.choices || null;
  procEst = est;
  const el = document.createElement("div"); el.className = "procPanel";
  if (!c) { el.appendChild(button); return el; }
  const pick = (/** @type {any} */ step, /** @type {string} */ want) =>
    step[want] && !step[want].missing ? want : ["local", "cloud", "off"].find(w => w === "off" || (step[w] && !step[w].missing)) || want;
  const asr = pick(c.transcribe, c.transcribe.default), min = pick(c.minutes, c.minutes.default);
  const radio = (/** @type {string} */ name, /** @type {string} */ value, /** @type {string} */ where,
                 /** @type {any} */ o, /** @type {string} */ chosen) =>
    `<label class="procOpt${o && o.missing ? " off" : ""}"${o && o.missing ? ` title="${escapeHtml(o.missing)}"` : ""}>`
    + `<input type="radio" name="${name}" value="${value}"${value === chosen ? " checked" : ""}${o && o.missing ? " disabled" : ""}> `
    + `<b>${where}</b>${o ? ` – ${escapeHtml(o.label)}` : ""}${o && o.missing ? ` <span class="why">(${escapeHtml(o.missing)})</span>` : ""}</label>`;
  // two columns: this PC on the left, the cloud ("rychlé") on the right; a heading picks its whole column
  const cell = (/** @type {string} */ name, /** @type {string} */ value, /** @type {any} */ o, /** @type {string} */ chosen) =>
    `<label class="procOpt${o.missing ? " off" : ""}"${o.missing ? ` title="${escapeHtml(o.missing)}"` : ""}>`
    + `<input type="radio" name="${name}" value="${value}"${value === chosen ? " checked" : ""}${o.missing ? " disabled" : ""}>`
    + `<span>${escapeHtml(o.label)}${o.missing ? ` <span class="why">(${escapeHtml(o.missing)})</span>` : ""}</span></label>`;
  const step = (/** @type {string} */ name, /** @type {string} */ what, /** @type {number} */ rows) =>
    `<div class="procStep" style="grid-row: span ${rows}"><b>${name}</b><span>${what}</span></div>`;
  const steps = document.createElement("div"); steps.className = "procGrid";
  steps.innerHTML =
    `<div class="procRow procHeads"><div></div>`
    + `<button type="button" class="procHead col-local" data-col="local" title="Vybrat všechno lokálně">`
    + `<b>🖥 Lokální</b><span>na tomto PC – nic neodchází</span></button>`
    + `<button type="button" class="procHead col-cloud" data-col="cloud" title="Vybrat všechno v cloudu">`
    + `<b>⚡ Rychlé</b><span>v cloudu – bez grafické karty</span></button></div>`
    + `<div class="procRow">${step("Přepis a mluvčí", "text z řeči a kdo kdy mluví", 1)}`
    + `<div class="procCell col-local">${cell("procAsr", "local", c.transcribe.local, asr)}</div>`
    + `<div class="procCell col-cloud">${cell("procAsr", "cloud", c.transcribe.cloud, asr)}`
    + `<div class="procSub" data-for="cloud"><label title="Cloud mluvčí nepozná podle hlasu (nevrací hlasy). Po jeho přepisu se `
    + `lokálně (grafická karta, jen rozlišení hlasů, bez přepisu) poznají mluvčí podle hlasových otisků.">`
    + `<input type="checkbox" class="cloudVoicesBox"> doplnit mluvčí lokálně podle hlasových otisků</label>`
    + `<span class="voicesWhy" hidden></span></div></div></div>`
    + `<div class="procRow">${step("Zápis", "shrnutí, závěry a úkoly z přepisu", 2)}`
    + `<div class="procCell col-local">${cell("procMin", "local", c.minutes.local, min)}</div>`
    + `<div class="procCell col-cloud">${cell("procMin", "cloud", c.minutes.cloud, min)}</div>`
    + `<div class="procCell procBoth">`
    + cell("procMin", "off", { label: "nevytvářet – jen přepis a titulky, zápis jde vygenerovat kdykoli později", missing: "" }, min)
    + `<div class="procSub" data-for="minutes">`
    + (c.compare ? `<label title="Navíc zápisy z Nastavení → Zápis → Porovnávací zápisy. Předem zaškrtnuté podle Nastavení → Zápis → `
                   + `Vytvářet alternativní zápis pro porovnání, a jen u lokálního zápisu – velkému modelu v cloudu věříme."><input type="checkbox" class="compareBox"> srovnávací zápis: ${escapeHtml(c.compare)}</label>` : "")
    + `<label title="Bez zaškrtnutí vznikne zápis jen tehdy, když se poznají všichni mluvčí; jinak počká, až je pojmenujete `
    + `(Uložit a přegenerovat zápis). Zaškrtnuto: zápis hned, i s nepojmenovanými SPEAKER_xx.">`
    + `<input type="checkbox" class="minutesAnywayBox"> zápis hned, i když mluvčí nebudou poznaní</label></div></div></div>`;
  for (const head of /** @type {NodeListOf<HTMLElement>} */ (steps.querySelectorAll(".procHead")))
    head.onclick = () => {
      for (const name of ["procAsr", "procMin"]) {
        const r = /** @type {HTMLInputElement|null} */ (steps.querySelector(`input[name="${name}"][value="${head.dataset.col}"]`));
        if (r && !r.disabled && !r.checked) { r.checked = true; r.dispatchEvent(new Event("change", { bubbles: true })); }
      }
      syncProcess();
    };
  el.appendChild(steps);
  if (r.call_offer) {
    const one = document.createElement("div"); one.className = "procRow callBox";
    one.title = "Po přepisu dostanou všechny delší hlasy, které mikrofon nepřiřadil vám, toto jméno – potvrzené jméno, "
      + "a zápis tak nemusí čekat. Nehodí se, když na schůzce mluvil ještě někdo další.";
    const list = `procPeople`;
    one.innerHTML = `${step("Schůzka 1:1", "jen vy a jeden další", 1)}<div class="procCell procBoth procOpts"><label class="procOpt">`
      + `<input type="checkbox" class="callOnly"> <b>${escapeHtml(r.user_name || "já")}</b> a </label>`
      + `<input type="text" class="callWith" list="${list}" placeholder="jméno druhé strany">`
      + `<datalist id="${list}">${(r.people_names || []).map(n => `<option value="${escapeHtml(n)}">`).join("")}</datalist>`
      + `<div class="procSub">${r.call_with ? "druhá strana podle okna hovoru / pozvánky; " : ""}`
      + `zaškrtnuté: všichni ostatní mluvčí jsou tento člověk, zápis nečeká na pojmenování</div></div>`;
    const name = /** @type {HTMLInputElement} */ (one.querySelector("input.callWith"));
    const tick = /** @type {HTMLInputElement} */ (one.querySelector("input.callOnly"));
    name.value = r.call_with || "";
    name.addEventListener("input", () => { tick.checked = !!name.value.trim(); });
    steps.appendChild(one);
  }
  callVoiced = new Set(r.people_voiced || []);
  const voices = /** @type {HTMLInputElement|null} */ (el.querySelector("input.cloudVoicesBox"));
  // "input" comes before the panel's own "input" handler (syncProcess); setting .checked fires nothing
  if (voices) voices.addEventListener("input", () => { voices.dataset.touched = "1"; });
  const what = document.createElement("p"); what.className = "procWhat minutesWhen";
  const go = document.createElement("div"); go.className = "procGo";
  go.appendChild(button);
  el.append(what, go);
  const compare = /** @type {HTMLInputElement|null} */ (el.querySelector("input.compareBox"));
  if (compare) {
    compare.checked = min === "local" && c.compare_auto !== false;  // Nastavení → Zápis → Vytvářet alternativní zápis
    compare.addEventListener("change", () => { compare.dataset.touched = "1"; });
  }
  el.addEventListener("change", e => {
    const t = /** @type {HTMLInputElement} */ (e.target);
    if (compare && t.name === "procMin" && !compare.dataset.touched) compare.checked = t.value === "local" && c.compare_auto !== false;
    syncProcess();
  });
  el.addEventListener("input", () => syncProcess());
  return el;
}
/** @type {Set<string>} */ let callVoiced = new Set();
/** A name the way the server compares them (people._norm): no accents, single spaces, lower case. */
function normName(/** @type {string} */ s) {
  return s.normalize("NFKD").replace(/[^\x00-\x7f]/g, "").replace(/\s+/g, " ").trim().toLowerCase();
}
/** Schůzka 1:1 with a cloud transcript: the local voices are what gives the other side a voice print, so they are
 * ticked beforehand when that person has none yet and left off when they have (a minute of GPU, the minutes sooner);
 * a box the user clicked stays as they set it. The reason is under the box. */
function syncCallVoices() {
  const box = /** @type {HTMLInputElement|null} */ (document.querySelector(".procPanel input.cloudVoicesBox"));
  const why = /** @type {HTMLElement|null} */ (document.querySelector(".procPanel .voicesWhy"));
  if (!box || !why) return;
  const other = onlyWith();
  why.hidden = !other || box.disabled;
  if (!other) return;
  const has = callVoiced.has(normName(other));
  if (!box.dataset.touched) box.checked = !has;
  why.textContent = has ? `${other} už hlasový otisk má – doplnění není potřeba, zápis přijde dřív`
                        : `${other} zatím hlasový otisk nemá – doplnění mu ho při zpracování vytvoří`;
}
/** The chosen value of a step's radios, null when the page offers none. */
function choice(/** @type {string} */ name) {
  const on = /** @type {HTMLInputElement|null} */ (document.querySelector(`input[name="${name}"]:checked`));
  return on ? on.value : (document.querySelector(`input[name="${name}"]`) ? "" : null);
}
/** The options follow the choices: the local voices only with a cloud transcript, the minutes options only with minutes. */
function syncProcess() {
  const asr = choice("procAsr"), min = choice("procMin");
  // the heading of the column everything is in lights up (the minutes may be off in either)
  const panel = /** @type {HTMLElement|null} */ (document.querySelector(".procPanel"));
  if (panel) panel.dataset.way = asr && (min === asr || min === "off") ? asr : "";
  for (const sub of /** @type {NodeListOf<HTMLElement>} */ (document.querySelectorAll(".procSub[data-for]"))) {
    const on = sub.dataset.for === "cloud" ? asr === "cloud" : min !== "off";
    sub.classList.toggle("off", !on);
    sub.querySelectorAll("input").forEach(i => { /** @type {HTMLInputElement} */ (i).disabled = !on; });
  }
  syncCallVoices();
  const what = /** @type {HTMLElement|null} */ (document.querySelector(".procWhat"));
  if (what) what.innerHTML = whatHappens();
}
function minutesOn() {
  const min = choice("procMin");
  return min === null ? null : min !== "off";
}
function compareOn() {
  const box = /** @type {HTMLInputElement|null} */ (document.querySelector("input.compareBox"));
  return box ? box.checked && !box.disabled : null;
}
function onlyWith() {
  const p = document.querySelector(".callBox");
  if (!p || !(/** @type {HTMLInputElement} */ (p.querySelector("input.callOnly"))).checked) return "";
  return /** @type {HTMLInputElement} */ (p.querySelector("input.callWith")).value.trim();
}
function minutesAnyway() {
  return [...document.querySelectorAll("input.minutesAnywayBox")].some(b => /** @type {HTMLInputElement} */ (b).checked && !(/** @type {HTMLInputElement} */ (b).disabled));
}
function cloudVoices() {
  return [...document.querySelectorAll("input.cloudVoicesBox")].some(b => /** @type {HTMLInputElement} */ (b).checked && !(/** @type {HTMLInputElement} */ (b).disabled));
}
/** "Provede se: …" – what the processing will do with the choices as they are now. */
function whatHappens() {
  const c = procChoices;
  if (!c) return "";
  const asr = choice("procAsr"), min = choice("procMin"), other = onlyWith(), voices = cloudVoices();
  const steps = [asr === "cloud"
    ? `přepis i mluvčí v cloudu (${escapeHtml(c.transcribe.cloud.service)} – zvuk schůzky odejde z počítače)`
      + (voices ? ", mluvčí pak lokálně podle hlasových otisků" : "")
    : `přepis a rozpoznání mluvčích na tomto PC (zhruba ${procEst} min, grafická karta bude vytížená)`, "titulky"];
  if (other) steps.push(`druhá strana pojmenovaná jako <b>${escapeHtml(other)}</b>`);
  if (min === "off") steps.push("<b>bez zápisu</b> (jde vygenerovat kdykoli později: ✎ Zápis ▾)");
  else {
    const where = min === "cloud" ? `v cloudu (${escapeHtml(c.minutes.cloud.service)} – text přepisu odejde z počítače)`
                                  : "na tomto PC";
    steps.push(other || minutesAnyway() ? `zápis ${where} hned`
      + (other ? "" : ", i když se nepoznají všichni mluvčí (nepoznaní zůstanou SPEAKER_xx)")
      : asr === "cloud" && !voices ? `zápis ${where}, až pojmenujete mluvčí (cloud je nepozná)`
      : `zápis ${where}, jen když se poznají všichni mluvčí – jinak počká, až je pojmenujete`);
    if (compareOn()) steps.push(`srovnávací zápis (${escapeHtml(c.compare)})`);
  }
  return `<b>Provede se:</b> ${steps.join(", ")}.`;
}
/** The second click asks with what leaves the PC, or how long the graphics card will be busy. */
function processQuestion(prefix = "") {
  const c = procChoices, out = [];
  if (c && choice("procAsr") === "cloud") out.push(`zvuk schůzky půjde do ${c.transcribe.cloud.service}`);
  if (c && choice("procMin") === "cloud") out.push(`text přepisu do ${c.minutes.cloud.service}`);
  return prefix + (out.length ? out.join(", ") : `přepis zabere zhruba ${procEst} min a vytíží grafickou kartu`)
    + " – potvrďte druhým kliknutím, nebo Zrušit";
}
/** The body of a process request, from the panel's choices; `extra` last (force, or minutes asked for by Uložit). */
function processBody(extra = {}) {
  const asr = choice("procAsr"), min = choice("procMin"), minutes = minutesOn();
  return { minutes_anyway: minutesAnyway(),
           ...(minutes === null ? {} : { minutes }),
           ...(asr ? { transcribe: asr } : {}),
           ...(min && min !== "off" ? { minutes_with: min } : {}),
           ...(compareOn() === null ? {} : { compare: compareOn() }),
           ...(onlyWith() ? { only_with: onlyWith() } : {}),
           ...(cloudVoices() ? { voices: true } : {}), ...extra };
}

async function startProcess(/** @type {string} */ stem, /** @type {HTMLButtonElement} */ btn, extra = {}) {
  btn.disabled = true;
  /** @type {any} */ let r;
  try {
    r = await api(recUrl(stem, "process"), send("POST", processBody(extra)));
    if (!r.ok) throw new Error(r.error || "nelze spustit");
  } catch (e) { setStatus(String(e), "err"); btn.disabled = false; return; }
  setBusy(true);
  setStatus("zpracovávám: přepis, mluvčí, zápis (když se poznají všichni)… běží na serveru, stránku můžete obnovit i zavřít", "busy");
  queuedNote(r, "zpracování");
  let error = "";
  try { error = await waitForJob(r.job); }
  catch (e) { error = String(e); }
  finally { setBusy(false); }
  await loadList(); pick.value = stem; await loadRecording(stem);  // clears the status line, so write it after
  const end = finishedJobs.get(r.job);
  if (error) setStatus(`zpracování selhalo: ${error}`, "err");
  else if (end && /zrušeno/.test(end.text)) setStatus(end.text, "ok");  // cancelled from the page
  else setStatus(review && review.has_summary ? "hotovo: přepis, titulky i zápis"
                 : "hotovo: přepis a titulky; zápis počká, až pojmenujete mluvčí (Uložit a přegenerovat zápis)", "ok");
}

// ---------------------------------------------------------------- speakers tab

const LANG_NAME = { cs: "čeština", sk: "slovenština", en: "angličtina", de: "němčina", pl: "polština" };
const langName = (/** @type {string|null|undefined} */ code) => code ? (LANG_NAME[code] || code) : "neznámý";

/** one line above the speakers: in which language the transcript was made, and with what */
function languageLine(/** @type {Review} */ r) {
  const p = document.createElement("p"); p.className = "langLine";
  const w = r.transcribed_with || { provider: "", model: "", languages: [] };
  const own = r.speakers.filter(sp => sp.own);
  p.innerHTML = `<b>Jazyk přepisu:</b> ${escapeHtml(langName(r.language))}` +
    (w.languages && w.languages.length ? ` <span class="meta">(zjištěn automaticky z ${escapeHtml(w.languages.join(", "))})</span>` : "") +
    (own.length ? ` · ${own.length === 1 ? "jeden mluvčí přepsán" : `${own.length} mluvčí přepsáni`} zvlášť ve vlastním jazyce` : "") +
    (w.provider ? ` · <span class="meta">${escapeHtml(w.provider)}${w.model ? " " + escapeHtml(w.model) : ""}</span>` : "") +
    (w.unaligned ? `<br><span class="unaligned">⚠ Přepis je bez zarovnání slov: repliky jsou dlouhé (kolem 30 s) a jedna ` +
      `může obsahovat víc hlasů. Pomůže Přepsat znovu od nuly.</span>` : "");
  return p;
}

/** Fast-track post-processing: a transcript from the cloud has no voices; the local diarization can lend them (one GPU
 * pass, no new transcript), so the speakers can be recognised by voice prints and confirmed names store prints. */
function voicesBar(/** @type {Review} */ r) {
  const bar = document.createElement("div"); bar.className = "toolbar";
  const note = document.createElement("span"); note.className = "meta";
  note.textContent = "Přepis je z rychlé cesty přes cloud – mluvčí zatím nemají hlasy, takže se nepoznávají po hlase. ";
  const b = document.createElement("button"); b.type = "button"; b.className = "play";
  b.textContent = "Doplnit hlasy lokálně";
  b.title = "Na grafické kartě proběhne jen rozlišení mluvčích (bez nového přepisu, zhruba minuta): skupiny z cloudu "
    + "dostanou hlas, poznají se po hlasových otiscích a potvrzená jména pak otisky ukládají. Skupiny zůstávají z cloudu.";
  armedButton(b, "Potvrdit: doplnit hlasy (~1 min, grafická karta)", async () => {
    const stem = r.stem;
    /** @type {any} */ let res;
    try {
      res = await api(recUrl(stem, "voices"), send("POST"));
      if (!res.ok) throw new Error(res.error || "nelze spustit");
    } catch (e) { setStatus(String(e), "err"); return; }
    setBusy(true);
    setStatus("doplňují se hlasy (lokální rozlišení mluvčích)…", "busy");
    queuedNote(res, "doplnění hlasů");
    let error = "";
    try { error = await waitForJob(res.job); } catch (e) { error = String(e); } finally { setBusy(false); }
    await loadList(); pick.value = stem; await loadRecording(stem);
    setStatus(error ? `doplnění hlasů selhalo: ${error}` : "hlasy doplněny, mluvčí poznaní po hlase jsou vyplnění", error ? "err" : "ok");
  });
  bar.append(note, b);
  return bar;
}

/** "⏱ Časy zpracování": how long each part of the last jobs took (<stem>.timings.json) – information only. */
const PART_NAME = /** @type {Record<string,string>} */ ({
  load_audio_s: "načtení zvuku", load_model_s: "načtení modelu", transcribe_s: "přepis řeči", align_s: "zarovnání slov",
  diarize_s: "rozlišení mluvčích", speaker_language_s: "jazyk po mluvčích", upload_s: "odeslání", request_s: "služba v cloudu (přepis i mluvčí)",
  convert_s: "převod zvuku", encode_s: "komprese zvuku", total_s: "celkem",
});
const JOB_NAME = /** @type {Record<string,string>} */ ({
  "process": "zpracování", "process --force": "přepis od nuly", "process --cloud": "zpracování přes cloud",
  "process --force --cloud": "přepis od nuly přes cloud", "summary": "přegenerování zápisu", "summarize-as": "zápis jiným modelem",
  "voices": "doplnění hlasů",
});
function fmtSecs(/** @type {number} */ s) {
  if (s < 60) return `${s.toFixed(s < 10 ? 1 : 0)} s`;
  const m = Math.floor(s / 60), r = Math.round(s % 60);
  return `${m} min ${String(r).padStart(2, "0")} s`;
}
function timingsBox(/** @type {any[]} */ runs) {
  const box = document.createElement("details"); box.className = "timings";
  const last = runs[0];
  box.innerHTML = `<summary>⏱ Časy zpracování – naposledy ${escapeHtml(JOB_NAME[last.job] || last.job)} ` +
    `${escapeHtml(String(last.started || "").replace("T", " ").slice(0, 16))}, celkem ${fmtSecs(last.total_s || 0)}` +
    `${last.ok === false ? " (nedoběhlo)" : ""}</summary>`;
  for (const run of runs) {
    const t = document.createElement("table");
    t.innerHTML = `<caption>${escapeHtml(JOB_NAME[run.job] || run.job)} · ${escapeHtml(String(run.started || "").replace("T", " ").slice(0, 16))}` +
      ` · celkem ${fmtSecs(run.total_s || 0)}${run.ok === false ? " · nedoběhlo" : ""}</caption>` +
      (run.steps || []).map((/** @type {any} */ s) =>
        `<tr><td>${escapeHtml(s.step)}</td><td class="num">${fmtSecs(s.s)}</td></tr>` +
        Object.entries(s.parts || {}).filter(([k]) => k !== "total_s" && k !== "dropped_replies")
          .map(([k, v]) => `<tr class="part"><td>– ${escapeHtml(PART_NAME[k] || k)}</td><td class="num">${fmtSecs(Number(v))}</td></tr>`).join("")
      ).join("");
    box.appendChild(t);
  }
  return box;
}

function renderSpeakers() {
  if (!review) return;
  main.innerHTML = "";
  if (!review.speakers.length) { main.appendChild(emptyBox("V přepisu nejsou žádní mluvčí.")); return; }
  if (review.meeting) main.appendChild(meetingPanel(review.meeting));
  main.appendChild(languageLine(review));
  if (review.edited) main.appendChild(editedBar(review));
  if (review.voices_missing) main.appendChild(voicesBar(review));
  if ((review.timings || []).length) main.appendChild(timingsBox(review.timings || []));
  if (review.speakers.some(sp => sp.unresolved && !sp.person)) {
    const bar = document.createElement("div"); bar.className = "toolbar";
    const b = document.createElement("button"); b.type = "button"; b.className = "play";
    b.textContent = "Zkusit poznat neznámé po hlase (podle otisků uložených od té doby)";
    b.onclick = async () => {
      b.disabled = true; setStatus("porovnávám s otisky…");
      try {
        const r = await api(recUrl(review ? review.stem : "", "recognize"), send("POST"));
        const n = Object.keys(r.matches).length;
        if (review) { const stem = review.stem; await loadList(); pick.value = stem; await loadRecording(stem); }
        setStatus(n ? `poznáno ${n} mluvčích, uloženo do přepisu a titulků; zápis přegenerujte tlačítkem dole` : "nikdo nepoznán (shoda pod prahem nebo příliš krátká promluva)", n ? "ok" : "");
      } catch (e) { setStatus(String(e), "err"); b.disabled = false; }
    };
    confirmFirst(b, "Potvrdit: poznat po hlase",
                 "neznámí mluvčí dostanou jména podle hlasových otisků a přepis i titulky se přegenerují – potvrďte, nebo Zrušit");
    bar.appendChild(b); main.appendChild(bar);
  }
  const same = review.same_person || [];
  if (same.length) {
    const bar = document.createElement("div"); bar.className = "toolbar";
    const extra = same.reduce((n, g) => n + g.labels.length - 1, 0);
    const b = document.createElement("button"); b.type = "button"; b.className = "play";
    b.textContent = `Sloučit podle osoby (${extra > 1 ? extra + " označení navíc" : "1 označení navíc"})`;
    b.title = "Označení, která patří jedné osobě, se spojí do jednoho mluvčího; jejich hlasové vzorky zůstanou "
      + "jako otisky, pokud se dost liší:\n"
      + same.map(g => `${g.name || g.person}: ${g.labels.join(" + ")}`).join("\n");
    b.onclick = async () => {
      if (isDirty()) { setStatus("nejdřív uložte jména (slučuje se podle uloženého přiřazení)", "err"); return; }
      b.disabled = true; setStatus("slučuji…");
      try {
        const stem = review ? review.stem : "";
        const r = await api(recUrl(stem, "speakers", "merge"), send("POST"));
        await loadList(); pick.value = stem; await loadRecording(stem);
        setStatus(r.merged ? `sloučeno ${r.merged} označení, přepis a titulky přegenerovány`
                             + (r.prints ? `; hlasových otisků přibylo ${r.prints}` : "; nové otisky nepřibyly (vzorky byly skoro stejné)")
                           : "nebylo co sloučit", r.merged ? "ok" : "");
      } catch (e) { setStatus(String(e), "err"); b.disabled = false; }
    };
    confirmFirst(b, "Potvrdit sloučení",
                 "označení jedné osoby se spojí do jednoho mluvčího (jde vrátit tlačítkem Vrátit sloučení) – potvrďte, nebo Zrušit");
    bar.appendChild(b); main.appendChild(bar);
  }
  {
    // Přepsat znovu od nuly: folded, it opens the same panel as the first processing (a choice per step)
    const bar = document.createElement("details"); bar.className = "toolbar redoBar";
    const head = document.createElement("summary"); head.textContent = "↻ Přepsat znovu od nuly…";
    head.title = "Nový přepis, diarizace i analýza oken Teams (transcribe --force): mluvčí se rozdělí znovu, "
      + "jmenovky z videa se přečtou znovu a ruční přiřazení jmen u této nahrávky se zahodí, stejně jako hlasové otisky "
      + "z této nahrávky (otisky z jiných schůzek zůstanou; nové se uloží, až jména znovu uložíte). "
      + "Hodí se, když se do jednoho označení promíchali dva lidé.";
    const b = document.createElement("button"); b.type = "button"; b.className = "play";
    const mins = Math.max(2, Math.round((review.duration_s || 0) / 60 / 6) + 3);
    b.textContent = "Přepsat znovu od nuly";
    const fromScratch = async () => {
      const stem = review ? review.stem : "";
      setStatus("spouštím nový přepis…");
      /** @type {any} */ let r;
      try {
        r = await api(recUrl(stem, "process"), send("POST", processBody({ force: true })));
        if (!r.ok) throw new Error(r.error || "nelze spustit");
      } catch (e) { setStatus(String(e), "err"); return; }
      setBusy(true);
      setStatus(`nový přepis běží na serveru (~${mins} min)`, "busy");
      queuedNote(r, "nový přepis");
      let error = "";
      try { error = await waitForJob(r.job); }
      catch (e) { error = String(e); }
      finally { setBusy(false); }
      await loadList(); pick.value = stem; await loadRecording(stem);  // clears the status line, so write it after
      if (error) setStatus(`nový přepis selhal: ${error}`, "err");
      else setStatus("hotovo: nový přepis, mluvčí jsou znovu k pojmenování", "ok");
    };
    armedButton(b, "Potvrdit nový přepis (jména i hlasové otisky z této schůzky se zahodí)", () => fromScratch(),
                () => processQuestion("jména a otisky z této schůzky se zahodí; "));
    bar.append(head, processPanel(review, mins, b));
    bar.addEventListener("toggle", () => syncProcess());
    main.appendChild(bar);
    syncProcess();
  }
  if (review.can_unmerge) {
    const bar = document.createElement("div"); bar.className = "toolbar";
    const u = document.createElement("button"); u.type = "button"; u.className = "play";
    u.textContent = "Vrátit sloučení";
    u.title = "Vrátí repliky pod původní označení (například když se sloučili dva různí lidé)";
    u.onclick = async () => {
      u.disabled = true; setStatus("vracím…");
      try {
        const stem = review ? review.stem : "";
        const r = await api(recUrl(stem, "speakers", "unmerge"), send("POST"));
        await loadList(); pick.value = stem; await loadRecording(stem);
        setStatus(`vráceno ${r.restored} replik pod původní označení`, "ok");
      } catch (e) { setStatus(String(e), "err"); u.disabled = false; }
    };
    confirmFirst(u, "Potvrdit vrácení sloučení", "repliky se vrátí pod původní označení – potvrďte, nebo Zrušit");
    bar.appendChild(u); main.appendChild(bar);
  }
  review.speakers.forEach((sp, i) => main.appendChild(sp.unassigned ? unassignedCard(sp) : card(sp, i)));
  main.appendChild(deleteBar(review));
}

/** what the exports will print for these fields (same rules as the server) */
function shownFor(/** @type {Fields} */ f) {
  const mode = f.display || displayDefault;
  if (mode === "nick" && f.nick) return f.nick;
  if ((mode === "nick" || mode === "first") && f.first) return f.first;
  return `${f.first} ${f.last}`.trim() || f.nick;
}

/** the registered person these fields point to, if any (full name, or nickname alone) */
function personFor(/** @type {Fields} */ f) {
  const full = `${f.first} ${f.last}`.trim().toLocaleLowerCase("cs");
  const nick = f.nick.trim().toLocaleLowerCase("cs");
  return people.find(p => (full && `${p.first} ${p.last}`.trim().toLocaleLowerCase("cs") === full) || (!full && nick && p.nick.toLocaleLowerCase("cs") === nick)) || null;
}

const SOURCE_LABEL = { calendar: "z kalendáře", window: "z okna Teams", manual: "ručně", file: "z názvu souboru",
  "teams-name": "z názvu souboru Teams", container: "z metadat souboru", generic: "obecný titulek okna", unknown: "?" };
const MATCH_LABEL = { title: "podle názvu schůzky", time: "jen podle času, ověřte", manual: "vybráno ručně" };

/** @param {Meeting} m */
function meetingPanel(m) {
  const box = document.createElement("div"); box.className = "meeting";
  const cal = m.calendar;
  const head = document.createElement("div"); head.className = "row2";
  head.innerHTML = `<b>Schůzka</b> název <span class="badge">${escapeHtml(SOURCE_LABEL[m.title_source] || m.title_source)}</span>` +
    (cal ? ` · kalendář: <b>${escapeHtml(cal.subject || "")}</b> ${escapeHtml((cal.start || "").slice(11, 16))}–${escapeHtml((cal.end || "").slice(11, 16))}` +
           (cal.organizer ? `, organizátor ${escapeHtml(cal.organizer)}` : "") +
           `<span class="badge ${cal.status === "confirmed" ? "ok" : ((cal.match || "time") === "time" ? "warn" : "")}">${cal.status === "confirmed" ? "potvrzeno" : escapeHtml(MATCH_LABEL[cal.match || "time"] || cal.match)}</span>`
         : ` · <span class="badge warn">bez schůzky v kalendáři</span>`);
  box.appendChild(head);
  const people = document.createElement("div"); people.className = "row2";
  people.innerHTML = "účastníci: " + (m.participants.length
    ? m.participants.map(p => `${escapeHtml(p.name)}<span class="badge">${escapeHtml(SOURCE_LABEL[p.source] || p.source)}</span>`).join(" ")
    : "<span class='meta'>žádní</span>");
  box.appendChild(people);
  const actions = document.createElement("div"); actions.className = "row2";
  const btn = (/** @type {string} */ text, /** @type {() => void} */ fn) => { const b = document.createElement("button"); b.type = "button"; b.className = "play"; b.textContent = text; b.onclick = fn; actions.appendChild(b); return b; };
  if (cal && cal.status !== "confirmed") btn("Potvrdit spojení se schůzkou", () => meetingAction("confirm"));
  if (cal) confirmFirst(btn("Odpojit od schůzky", () => meetingAction("detach")), "Potvrdit odpojení",
                        "nahrávka přestane být spojená se schůzkou v kalendáři (účastníci z kalendáře zmizí) – potvrďte, nebo Zrušit");
  if (m.outlook_enabled) {
    const sel = document.createElement("select"); sel.className = "same"; sel.style.width = "auto";
    sel.innerHTML = '<option value="">spojit s jinou schůzkou z kalendáře…</option>';
    let loaded = false;
    sel.onfocus = async () => {
      if (loaded || !review) return; loaded = true;
      try {
        const r = await api(recUrl(review.stem, "meeting", "candidates"));
        for (const c of r.candidates) {
          const o = document.createElement("option"); o.value = JSON.stringify({ subject: c.subject, start: c.start });
          o.textContent = `${c.start.slice(11, 16)}–${c.end.slice(11, 16)} ${c.subject}${c.teams ? " (Teams)" : ""}, ${(c.attendees || []).length} lidí`;
          sel.appendChild(o);
        }
        if (r.candidates.length === 0) { const o = document.createElement("option"); o.disabled = true; o.textContent = "v kalendáři nic v okolí"; sel.appendChild(o); }
      } catch (e) { setStatus(String(e), "err"); }
    };
    actions.appendChild(sel);
    confirmChoice(sel, v => `Potvrdit spojení s „${JSON.parse(v).subject}“ (přejmenuje složku)`,
                  v => meetingAction("attach", JSON.parse(v)));
  }
  if (actions.children.length) box.appendChild(actions);
  if (m.outlook_enabled && (!cal || ((cal.match || "time") === "time" && cal.status !== "confirmed")))
    suggestMeetings(m, box);
  return box;
}

/** No meeting linked, or one picked only by time: the meetings that ran when the call started, one click each.
 * Two or more = "which one was it?" (2026-10-07: a call in Team standup, Tooling discussion at the same time). */
async function suggestMeetings(/** @type {Meeting} */ m, /** @type {HTMLElement} */ box) {
  if (!review || !m.start) return;
  const stem = review.stem;
  /** @type {any[]} */ let cands = [];
  try { cands = (await api(recUrl(stem, "meeting", "candidates"))).candidates || []; } catch { return; }
  if (!review || review.stem !== stem) return;
  const at = new Date(m.start).getTime();
  const running = cands.filter(c => new Date(c.start).getTime() - 10 * 60e3 <= at && at <= new Date(c.end).getTime())
    .filter(c => !(m.calendar && c.subject === m.calendar.subject && c.start.slice(0, 16) === String(m.calendar.start || "").slice(0, 16)));
  if (!running.length) return;
  const sameTitle = (/** @type {any} */ c) => foldText(c.subject) === foldText(m.title || "");
  running.sort((a, b) => Number(sameTitle(b)) - Number(sameTitle(a)));
  const row = document.createElement("div"); row.className = "row2 suggestMeeting";
  row.append(m.calendar
    ? `⚠ v tu dobu byla v kalendáři i jiná schůzka – nebyla to tahle? `
    : running.length > 1 ? "⚠ v tu dobu bylo v kalendáři víc schůzek – kterou to byla? " : "v kalendáři v tu dobu: ");
  for (const c of running) {
    const b = document.createElement("button"); b.type = "button"; b.className = "play";
    b.textContent = `${c.start.slice(11, 16)}–${c.end.slice(11, 16)} ${c.subject}${c.teams ? " (Teams)" : ""}, ${(c.attendees || []).length} lidí`
      + (sameTitle(c) ? " · stejný název" : "");
    b.title = (c.attendees || []).join(", ");
    armedButton(b, `Potvrdit spojení s „${c.subject}“ (účastníci z kalendáře; přejmenuje složku)`,
                () => meetingAction("attach", { subject: c.subject, start: c.start }));
    row.appendChild(b); row.append(" ");
  }
  box.appendChild(row);
}

async function meetingAction(/** @type {string} */ action, /** @type {any=} */ candidate) {
  if (!review) return;
  setStatus(action === "attach" ? "spojuji se schůzkou (přejmenuje se složka)…" : "ukládám…");
  try {
    const r = await api(recUrl(review.stem, "meeting"), send("POST", { action, candidate: candidate || null }));
    await loadList(); pick.value = r.stem; await loadRecording(r.stem);
    setStatus({ confirm: "spojení potvrzeno", detach: "odpojeno; účastníci z kalendáře odebráni, název zůstal (upravte nahoře)",
                attach: "spojeno s vybranou schůzkou: název, účastníci a složka" }[action] || "hotovo", "ok");
  } catch (e) { setStatus(String(e), "err"); }
}

/** @param {Speaker} sp @param {number} i */
function card(sp, i) {
  const c = document.createElement("section");
  c.className = "card" + (sp.unresolved ? "" : " done");
  const left = document.createElement("div");
  const named = sp.name && sp.name !== sp.label ? sp.name : "";
  left.innerHTML = `<span class="label ${sp.unresolved ? "" : "named"}">${escapeHtml(named || sp.label)}</span>` +
    (named ? `<span class="chip" title="označení v přepisu (z diarizace, videa nebo mikrofonu)">${escapeHtml(sp.label)}</span>` : "") +
    (named && !sp.confirmed ? '<span class="chip" title="jméno odhadla aplikace (jmenovka z videa, mikrofonní stopa, '
      + 'hlasový otisk). Uložením ho potvrdíte – teprve pak se hlasový vzorek uloží mezi otisky a osoba do '
      + 'společného seznamu lidí.">nepotvrzeno</span>' : "") +
    `<span class="chip">${fmtMin(sp.seconds)} · ${sp.count} replik</span>` +
    `<span class="chip lang${sp.own ? " own" : ""}" title="${sp.own ? "přepsáno znovu v jazyce tohoto mluvčího (jazyk po mluvčích)" : "jazyk, ve kterém byl mluvčí přepsán"}${sp.mixed ? "; část replik v jiném jazyce" : ""}">${escapeHtml(langName(sp.language))}${sp.own ? " · vlastní" : ""}${sp.mixed ? " +" : ""}</span>` +
    (sp.voice ? `<p class="voice">poznáno po hlase: ${escapeHtml(sp.voice.name)} (shoda ${sp.voice.score.toFixed(2)}) – už použito v přepisu i zápisu; pokud nesedí, opravte jméno a uložte</p>` : "") +
    (sp.hint ? `<p class="hint">${escapeHtml(sp.hint)}</p>` : "") +
    (sp.call && sp.call.applied && !sp.voice
      ? `<p class="voice">podle přímého hovoru: ${escapeHtml(sp.call.name)} – už použito v přepisu i zápisu; pokud nesedí, opravte jméno a uložte</p>` : "") +
    (review && (review.voices_mixed || []).includes(sp.label)
      ? '<p class="hint">podle lokálních hlasů tu možná mluví dva lidé – poslechněte si „Projít repliky“</p>' : "");
  /** a name into the fields: a known person with all their fields, otherwise first + last */
  function fillName(/** @type {string} */ name) {
    const n = name.toLowerCase();
    const known = people.find(p => `${p.first} ${p.last}`.trim().toLowerCase() === n || (p.aliases || []).some(a => a.toLowerCase() === n));
    const parts = name.split(/\s+/);
    setFields(known ? { first: known.first, last: known.last, nick: known.nick, display: known.display }
                    : { first: parts[0] || "", last: parts.slice(1).join(" "), nick: "", display: "" });
    updateDirty();
  }
  if (sp.call && !sp.call.applied && sp.unresolved && !(sp.name && sp.name !== sp.label)) {
    // a direct call: the window says who the other person is; the voice disagrees, or the person is new
    const p = document.createElement("p"); p.className = "hint callHint";
    p.textContent = sp.call.voice
      ? `⚠ přímý hovor s ${sp.call.name}, ale hlas připomíná ${sp.call.voice_name} (shoda ${sp.call.voice.score.toFixed(2)}) – kdo to je? `
      : `přímý hovor s ${sp.call.name} `;
    const opts = sp.call.voice ? [sp.call.name, sp.call.voice_name || ""] : [sp.call.name];
    for (const name of opts.filter(Boolean)) {
      const b = document.createElement("button"); b.type = "button"; b.className = "play";
      b.textContent = sp.call.voice ? name : "použít toto jméno";
      b.title = `vyplní ${name}; uložením se potvrdí a hlas se uloží k této osobě`;
      b.onclick = () => fillName(name);
      p.appendChild(b); p.appendChild(document.createTextNode(" "));
    }
    left.appendChild(p);
  }
  if (sp.hint && sp.hint_name) {  // the minutes guessed a name: one click fills it in, like the voice hint
    const hp = left.querySelector("p.hint");
    if (hp) {
      const use = document.createElement("button"); use.type = "button"; use.className = "play"; use.textContent = "použít toto jméno";
      use.title = `vyplní ${sp.hint_name} (odhad ze zápisu – ověřte poslechem)`;
      use.onclick = () => {
        const known = people.find(p => `${p.first} ${p.last}`.trim().toLowerCase() === String(sp.hint_name).toLowerCase()
                                       || (p.aliases || []).some(a => a.toLowerCase() === String(sp.hint_name).toLowerCase()));
        const parts = String(sp.hint_name).split(/\s+/);
        setFields(known ? { first: known.first, last: known.last, nick: known.nick, display: known.display }
                        : { first: parts[0] || "", last: parts.slice(1).join(" "), nick: "", display: "" });
        /** @type {HTMLInputElement|null} */ (side.querySelector('[data-key="first"]'))?.focus();
      };
      hp.appendChild(document.createTextNode(" "));
      hp.appendChild(use);
    }
  }
  if (sp.voice_hint) {
    const vh = sp.voice_hint;
    const p = document.createElement("p"); p.className = "hint";
    p.textContent = `nejpodobnější hlas: ${vh.name} (shoda ${vh.score.toFixed(2)}, ${vh.why}, nepřiřazeno automaticky) `;
    const use = document.createElement("button"); use.type = "button"; use.className = "play"; use.textContent = "použít toto jméno";
    use.onclick = () => { setFields(vh.fields); /** @type {HTMLInputElement|null} */ (side.querySelector('[data-key="first"]'))?.focus(); };
    p.appendChild(use);
    left.appendChild(p);
  }
  if (sp.nearest && review) {  // another voice group of this meeting sounds alike: listen, then join with one click
    const other = review.speakers.find(o => o.label === sp.nearest.label);
    if (other) {
      const p = document.createElement("p"); p.className = "hint";
      const who = other.name && other.name !== other.label ? `${other.name} (${other.label})` : other.label;
      p.textContent = `hlasem podobná skupina: ${who}, shoda ${sp.nearest.score.toFixed(2)} – poslechněte si ukázky obou `;
      const join = document.createElement("button"); join.type = "button"; join.className = "play";
      join.textContent = "stejná osoba";
      join.title = "vyplní stejné jméno jako u té skupiny; po Uložit se obě skupiny sloučí do jednoho mluvčího";
      join.onclick = () => {
        const src = /** @type {HTMLElement|null} */ (main.querySelector(`.side[data-label="${CSS.escape(other.label)}"]`));
        if (src) { const f = collectFields(src); if (!(f.first || f.last || f.nick)) f.first = other.label; setFields(f); }
        updateDirty();
      };
      p.appendChild(join);
      left.appendChild(p);
    }
  }
  left.appendChild(walkReplies(sp));
  const samples = document.createElement("div"); samples.className = "samples";
  if (!review || !review.has_mix) samples.innerHTML = '<span class="excerpt">zvuk nahrávky chybí</span>';
  for (const s of sp.samples) {
    const b = document.createElement("button");
    b.type = "button"; b.textContent = `▶ ${s.at}`; b.title = s.text;
    b.onclick = () => play(b, s);
    samples.appendChild(b);
  }
  left.appendChild(samples);
  for (const e of sp.excerpts) {
    const p = document.createElement("p"); p.className = "excerpt";
    p.innerHTML = `<b>${e.at}</b> ${escapeHtml(e.text)}`;
    left.appendChild(p);
  }
  const side = document.createElement("div"); side.className = "side"; side.dataset.label = sp.label;
  const field = (/** @type {keyof Fields} */ key, /** @type {string} */ labelText, /** @type {string} */ ph) => {
    const wrap = document.createElement("div");
    const lab = document.createElement("label"); lab.textContent = labelText;
    const inp = document.createElement("input"); inp.type = "text"; inp.placeholder = ph; inp.autocomplete = "off";
    inp.value = sp.fields[key] || ""; inp.dataset.key = key;
    inp.addEventListener("input", updateShown);
    inp.addEventListener("keydown", ev => { if (ev.key === "Enter") { ev.preventDefault(); focusNext(i); } });
    wrap.appendChild(lab); wrap.appendChild(inp);
    return wrap;
  };
  const row1 = document.createElement("div"); row1.className = "row";
  row1.appendChild(field("first", "Jméno", "John")); row1.appendChild(field("last", "Příjmení", "Smith"));
  const row2 = document.createElement("div"); row2.className = "row";
  row2.appendChild(field("nick", "Přezdívka", "Joe"));
  const modeWrap = document.createElement("div");
  const modeLab = document.createElement("label"); modeLab.textContent = "V zápisu";
  const mode = document.createElement("select"); mode.dataset.key = "display";
  for (const m of ["", "first", "full", "nick"]) {
    const o = document.createElement("option"); o.value = m; o.textContent = m ? MODE_LABEL[m] : `výchozí (${MODE_LABEL[displayDefault]})`;
    if ((sp.fields.display || "") === m) o.selected = true; mode.appendChild(o);
  }
  mode.addEventListener("change", updateShown);
  modeWrap.appendChild(modeLab); modeWrap.appendChild(mode); row2.appendChild(modeWrap);
  side.appendChild(row1); side.appendChild(row2);
  const shown = document.createElement("div"); shown.className = "shown";
  side.appendChild(shown);

  const head = /** @type {HTMLElement|null} */ (left.querySelector(".label"));
  function fields() { return collectFields(side); }
  function updateShown() {
    const f = fields();
    const full = `${f.first} ${f.last}`.trim() || f.nick;
    if (head) head.textContent = full || sp.label;  // the heading is the person, not the label under it
    if (!(f.first || f.last || f.nick)) { shown.innerHTML = sp.unresolved ? "prázdné = nechat SPEAKER" : ""; return; }
    const known = personFor(f);
    shown.innerHTML = `v zápisu: <b>${escapeHtml(shownFor(f))}</b>${known ? "" : " · nová osoba"}`;
  }
  function setFields(/** @type {Fields} */ f) {
    for (const k of /** @type {const} */ (["first", "last", "nick", "display"])) {
      const el = /** @type {HTMLInputElement|HTMLSelectElement|null} */ (side.querySelector(`[data-key="${k}"]`));
      if (el) el.value = f[k] || "";
    }
    updateShown();
  }
  if (people.length) {
    side.appendChild(typeahead("vybrat známou osobu… (pište pro hledání)",
      people.map(p => ({ value: p.id, text: `${`${p.first} ${p.last}`.trim() || p.nick}${p.nick ? ` (${p.nick})` : ""}`,
                         also: [p.display, ...(p.aliases || [])].join(" ") })),
      id => {
        const p = people.find(x => x.id === id);
        if (p) setFields({ first: p.first, last: p.last, nick: p.nick, display: p.display });
        updateDirty();
      }));
  }
  const others = (review ? review.speakers : []).filter(o => o.label !== sp.label);
  if (others.length) {
    side.appendChild(typeahead("stejná osoba jako… (pište pro hledání)",
      others.map(o => ({ value: o.label, text: `${o.label}${o.name && o.name !== o.label ? " = " + o.name : ""}` })),
      label => {
        const src = /** @type {HTMLElement|null} */ (main.querySelector(`.side[data-label="${CSS.escape(label)}"]`));
        if (src) { const f = collectFields(src); if (!(f.first || f.last || f.nick)) f.first = label; setFields(f); }
        updateDirty();
      }));
  }
  updateShown();
  const rm = document.createElement("button"); rm.type = "button"; rm.className = "link danger small";
  rm.textContent = "✕ smazat repliky tohoto mluvčího (šum, klikání, vymyšlený text)";
  rm.title = "odstraní všechny jeho repliky z přepisu a titulků; přepis --force je vrátí";
  armedButton(rm, `Potvrdit smazání ${sp.count} replik mluvčího ${sp.label}`, async () => {
    setStatus("mažu…");
    try {
      const r = await api(recUrl(review ? review.stem : "", "speakers", sp.label), send("DELETE"));
      if (review) { const stem = review.stem; await loadList(); pick.value = stem; await loadRecording(stem); }
      setStatus(`smazáno ${r.removed} replik a rovnou uloženo (přepis a titulky přegenerovány); zápis je beze změny, přegenerujte ho tlačítkem dole, pokud chcete`, "ok");
    } catch (e) { setStatus(String(e), "err"); }
  });
  side.appendChild(rm);
  c.appendChild(left); c.appendChild(side);
  return c;
}

/** @param {HTMLElement} side @returns {Fields} */
function collectFields(side) {
  const get = (/** @type {string} */ k) => /** @type {HTMLInputElement|HTMLSelectElement|null} */ (side.querySelector(`[data-key="${k}"]`));
  return { first: get("first")?.value.trim() || "", last: get("last")?.value.trim() || "",
    nick: get("nick")?.value.trim() || "", display: get("display")?.value || "" };
}

function focusNext(/** @type {number} */ i) {
  const sides = /** @type {HTMLElement[]} */ ([...main.querySelectorAll(".side")]);
  const next = sides[i + 1] ? /** @type {HTMLInputElement|null} */ (sides[i + 1].querySelector('[data-key="first"]')) : null;
  (next || /** @type {HTMLButtonElement} */ ($("save"))).focus();
}

/** "Projít repliky": every reply of this speaker with play and text, each can go to another speaker, a new one, or
 * back to unassigned – for a group that mixes two voices. Loaded when opened (a speaker can have hundreds). */
function walkReplies(/** @type {Speaker} */ sp) {
  return walkRepliesOf(review ? review.stem : "", sp.label, sp.count, async (res) => {
    if (review) { const stem = review.stem; await loadList(); pick.value = stem; await loadRecording(stem); }
    setStatus(`přesunuto ${res.assigned} replik, přepis a titulky přegenerovány`, "ok");
  });
}

/** "Projít repliky" of a speaker group in any recording: every reply to play, and where it belongs – another
 * speaker of that meeting, a new one, or unassigned. The same view on the speaker card and in Lidé (a sample);
 * saving moves the replies in the meeting (it is then "✎ upraveno" when it has minutes). */
function walkRepliesOf(/** @type {string} */ stem, /** @type {string} */ label, /** @type {number} */ count,
                       /** @type {(res: any) => void} */ onSaved) {
  const box = document.createElement("details"); box.className = "walk";
  box.innerHTML = `<summary>Projít repliky (${count}) – přesunout ty, které řekl někdo jiný</summary>`;
  box.addEventListener("toggle", async () => {
    if (!box.open || box.dataset.loaded || !stem) return;
    box.dataset.loaded = "1";
    /** @type {any} */ let r;
    try { r = await api(recUrl(stem, "speakers", label, "replies")); }
    catch (e) { box.append(emptyBox(String(e))); return; }
    const others = (r.speakers || []).filter((/** @type {any} */ o) => o.label !== label);
    const who = (/** @type {any} */ o) => (o.name && o.name !== o.label ? `${o.name} (${o.label})` : o.label);
    const options = `<option value="">ponechat</option>` +
      others.map(o => `<option value="${escapeHtml(o.label)}">→ ${escapeHtml(who(o))}</option>`).join("") +
      `<option value="${escapeHtml(r.new_speaker)}">→ nový mluvčí</option><option value="UNKNOWN">→ nepřiřazeno</option>`;
    const list = document.createElement("div"); list.className = "replies";
    for (const rep of r.replies) {
      const row = document.createElement("div"); row.className = "reply"; row.dataset.start = String(rep.start);
      const b = document.createElement("button"); b.type = "button"; b.className = "play"; b.textContent = `▶ ${rep.at}`;
      b.disabled = !r.has_mix; b.onclick = () => play(b, rep, stem);
      const text = document.createElement("span"); text.className = "replyText"; text.textContent = rep.text;
      const sel = document.createElement("select"); sel.innerHTML = options;
      sel.onchange = () => row.classList.toggle("moved", !!sel.value);
      row.append(b, text, sel);
      list.appendChild(row);
    }
    const save = document.createElement("button"); save.type = "button"; save.className = "primary-btn";
    save.textContent = "Uložit přesuny";
    save.onclick = async () => {
      const moves = [...list.querySelectorAll(".reply")].map(row => ({
        start: Number(/** @type {HTMLElement} */ (row).dataset.start), from: label,
        speaker: /** @type {HTMLSelectElement} */ (row.querySelector("select")).value,
      })).filter(m => m.speaker);
      if (!moves.length) { setStatus("u replik, které řekl někdo jiný, vyberte komu patří", "err"); return; }
      save.disabled = true;
      try {
        const res = await api(recUrl(stem, "segments", "assign"), send("POST", { segments: moves }));
        await onSaved(res);
      } catch (e) { setStatus(String(e), "err"); save.disabled = false; }
    };
    box.append(list, save);
  });
  return box;
}

/** @param {HTMLButtonElement} btn @param {Sample} s @param {string=} stem */
/** Replies the diarization gave nobody: each can be given to a speaker of the recording (or all at once). */
function unassignedCard(/** @type {Speaker} */ sp) {
  const c = document.createElement("section"); c.className = "card unassigned";
  const replies = sp.replies || [];
  const others = (review ? review.speakers : []).filter(o => !o.unassigned);
  const who = (/** @type {Speaker} */ o) => (o.name && o.name !== o.label ? `${o.name} (${o.label})` : o.label);
  const options = `<option value="">komu patří…</option>` +
    others.map(o => `<option value="${escapeHtml(o.label)}">${escapeHtml(who(o))}</option>`).join("");
  const left = document.createElement("div");
  left.innerHTML = `<span class="label">Nepřiřazeno</span>` +
    `<span class="chip" title="v tom čase diarizace nezachytila žádného mluvčího, takže je nejde očíslovat">diarizace nikoho nezachytila</span>` +
    `<span class="chip">${replies.length === 1 ? "1 replika" : `${replies.length} replik`}</span>` +
    `<p class="hint">Přehrajte repliku a vyberte, kdo ji řekl. Patří-li všechny jednomu člověku, stačí výběr „přiřadit všechny“.</p>`;
  const all = document.createElement("select"); all.className = "assignAll";
  all.innerHTML = options.replace("komu patří…", "přiřadit všechny…");
  const list = document.createElement("div"); list.className = "replies";
  for (const r of replies) {
    const row = document.createElement("div"); row.className = "reply"; row.dataset.start = String(r.start);
    const b = document.createElement("button"); b.type = "button"; b.className = "play"; b.textContent = `▶ ${r.at}`;
    b.disabled = !review || !review.has_mix; b.onclick = () => play(b, r);
    const text = document.createElement("span"); text.className = "replyText"; text.textContent = r.text;
    const sel = document.createElement("select"); sel.className = "assignTo"; sel.innerHTML = options;
    row.append(b, text, sel);
    list.appendChild(row);
  }
  all.onchange = () => { for (const s of list.querySelectorAll("select.assignTo")) /** @type {HTMLSelectElement} */ (s).value = all.value; };
  const save = document.createElement("button"); save.type = "button"; save.className = "primary-btn"; save.textContent = "Uložit přiřazení";
  save.onclick = async () => {
    const moves = [...list.querySelectorAll(".reply")].map(row => ({
      start: Number(/** @type {HTMLElement} */ (row).dataset.start),
      speaker: /** @type {HTMLSelectElement} */ (row.querySelector("select.assignTo")).value,
    })).filter(m => m.speaker);
    if (!moves.length) { setStatus("vyberte u replik, kdo je řekl", "err"); return; }
    save.disabled = true;
    try {
      const r = await api(recUrl(review ? review.stem : "", "segments", "assign"), send("POST", { segments: moves }));
      if (review) { const stem = review.stem; await loadList(); pick.value = stem; await loadRecording(stem); }
      setStatus(`přiřazeno ${r.assigned} replik, přepis a titulky přegenerovány`, "ok");
    } catch (e) { setStatus(String(e), "err"); save.disabled = false; }
  };
  const tools = document.createElement("div"); tools.className = "sumTools";
  tools.append(all, save);
  left.append(list, tools);
  const side = document.createElement("div"); side.className = "assignSide";
  const rm = document.createElement("button"); rm.type = "button"; rm.className = "link danger small";
  rm.textContent = "✕ smazat nepřiřazené repliky (šum, vymyšlený text)";
  armedButton(rm, `Potvrdit smazání ${replies.length} replik`, async () => {
    try {
      const r = await api(recUrl(review ? review.stem : "", "speakers", sp.label), send("DELETE"));
      if (review) { const stem = review.stem; await loadList(); pick.value = stem; await loadRecording(stem); }
      setStatus(`smazáno ${r.removed} replik, přepis a titulky přegenerovány`, "ok");
    } catch (e) { setStatus(String(e), "err"); }
  });
  side.appendChild(rm);
  c.append(left, side);
  return c;
}

function play(btn, s, stem) {
  if (playingBtn === btn && !audio.paused) { stopAudio(); return; }
  stopAudio();
  const which = stem || (review ? review.stem : "");
  if (!which) return;
  audio.src = `${recUrl(which, "clip")}?start=${s.start}&end=${s.end}`;
  audio.play().catch(e => setStatus(`přehrávání selhalo: ${e}`, "err"));
  btn.classList.add("playing"); playingBtn = btn;
}
function stopAudio() {
  audio.pause();
  if (playingBtn) playingBtn.classList.remove("playing");
  playingBtn = null;
}
audio.onended = stopAudio;

/** @returns {Record<string,Fields>} */
function collectNames() {
  /** @type {Record<string,Fields>} */ const names = {};
  for (const el of main.querySelectorAll(".side[data-label]")) {
    const side = /** @type {HTMLElement} */ (el);
    names[String(side.dataset.label)] = collectFields(side);
  }
  return names;
}

async function save(/** @type {boolean} */ withSummary) {
  if (!review) return;
  const buttons = [$("save"), $("saveSum")].map(b => /** @type {HTMLButtonElement} */ (b));
  buttons.forEach(b => b.disabled = true);
  setStatus("ukládám…");
  try {
    const r = await api(recUrl(review.stem, "names"),
      send("PUT", { names: collectNames(), summary: withSummary, title: titleInput.value }));
    const n = Object.keys(r.written).length;
    markClean();  // the names are saved now; only the minutes may still be generated
    setStatus(`uloženo (${n} jmen), přepis a titulky přegenerovány${withSummary ? ", zápis se generuje…" : ""}`, "ok");
    if (withSummary && r.job) { queuedNote(r, "zápis"); setBusy(true); try { await waitForSummary(r.job); } finally { setBusy(false); } }
    const stem = r.stem || review.stem;  // a new title renames the folder, so the stem may have changed
    await loadList(); pick.value = stem;
    await loadRecording(stem);  // people may have been created; refresh the "v zápisu" previews
    if (withSummary) { setStatus("uloženo, zápis přegenerován", "ok"); if (subTab === "summary") renderDoc(); }
    else setStatus(`uloženo (${n} jmen), přepis a titulky přegenerovány`, "ok");
    return true;
  } catch (e) {
    setStatus(String(e), "err");
    return false;
  } finally {
    buttons.forEach(b => b.disabled = false);
  }
}

/** The title only: the recording is renamed (folder and files); unsaved names on the cards stay where they are. */
async function saveTitle() {
  if (!review) return;
  const btn = /** @type {HTMLButtonElement} */ ($("saveTitle"));
  btn.disabled = true;
  try {
    const r = await api(recUrl(review.stem, "title"), send("PUT", { title: titleInput.value }));
    const names = JSON.parse(baseline || "{}").names;  // what was saved before: name edits stay unsaved
    review.stem = r.stem; review.title = r.title;
    titleInput.value = r.title;
    location.hash = r.stem;
    baseline = JSON.stringify({ names: names === undefined ? collectNames() : names, title: r.title.trim() });
    await loadList(); pick.value = r.stem;
    updateDirty();
    setStatus(`název uložen: ${r.title}`, "ok");
  } catch (e) { setStatus(String(e), "err"); updateDirty(); }
}
$("saveTitle").onclick = () => { saveTitle(); };
titleInput.addEventListener("keydown", ev => {
  if (ev.key === "Enter" && !(/** @type {HTMLButtonElement} */ ($("saveTitle"))).disabled) { ev.preventDefault(); saveTitle(); }
});

async function waitForSummary(/** @type {number} */ job) {
  setStatus("zápis se generuje na serveru (lokální model, 1–3 min); stránku můžete obnovit i zavřít", "busy");
  const error = await waitForJob(job);
  if (error) setStatus(`zápis se nepodařil: ${error}`, "err");
}

// background jobs (processing, minutes) run one at a time on the server, queued; each has an id. A page waits
// for its own job: the event stream says when it ended, a status check every 10 s covers a stream that is down.
/** @type {Map<number, {text:string,level:string}>} */ const finishedJobs = new Map();
/** @type {Set<number>} */ const waitingFor = new Set();
/** @type {(() => void)[]} */ let finishWaiters = [];
function noteFinish(/** @type {{text:string,level:string,job?:number}|undefined} */ ev) {
  if (ev && typeof ev.job === "number") finishedJobs.set(ev.job, ev);
  finishWaiters.splice(0).forEach(wake => wake());
}
/** The error text of job `id`, or "" when it went well. */
async function waitForJob(/** @type {number} */ id) {
  waitingFor.add(id);
  try {
    for (;;) {
      const ev = finishedJobs.get(id);
      if (ev) return ev.level === "err" ? ev.text : "";
      const woken = await new Promise(res => {
        finishWaiters.push(() => res(true));
        setTimeout(() => res(false), 10000);
      });
      if (woken) continue;
      const s = await api("/api/status");
      const j = s.jobs || { current: null, queue: [] };
      if (!(j.current && j.current.id === id) && !j.queue.some((/** @type {any} */ q) => q.id === id)) {
        const end = (s.events || []).find((/** @type {any} */ e) => e.job === id && e.job_end);
        return end && end.level === "err" ? end.text : "";
      }
    }
  } finally { waitingFor.delete(id); }
}

/** "⏳ běží: … · ve frontě N" next to the status line, for every page (also after a reload, in another window) */
/** A warning appeared: when the window is not in front, make it come forward – the desktop window flashes in the
 * taskbar until focused (Tauri), a browser tab gets a system notification (if allowed) and a marked title. */
function callAttention(/** @type {string} */ text) {
  if (document.visibilityState === "visible" && document.hasFocus()) return;
  const w = /** @type {any} */ (window);
  try { w.__TAURI__?.window?.getCurrentWindow?.().requestUserAttention(1); } catch { /* an old desktop window */ }
  if (!document.title.startsWith("⚠ ")) document.title = "⚠ " + document.title;
  try {
    if (!DESKTOP && "Notification" in window) {
      if (Notification.permission === "granted") new Notification("recordingz", { body: text });
      else if (Notification.permission === "default") Notification.requestPermission().catch(() => {});
    }
  } catch { /* notifications not available */ }
}
window.addEventListener("focus", () => { document.title = document.title.replace(/^⚠ /, ""); });

let askTimer = 0;
/** the last job queue state from the server (SSE or a poll) */
/** @type {any} */ let jobsState = null;
function setJobs(/** @type {any} */ j) {
  const before = JSON.stringify(jobsState && [jobsState.current, jobsState.queue, jobsState.held, jobsState.hold_all]);
  jobsState = j;
  if (before !== JSON.stringify(j && [j.current, j.queue, j.held, j.hold_all])) {
    if (allRows.length) renderPick();  // the list says what is being processed or waits
    renderQueueBanner();
    // the Zápis tab says that minutes are being written; at their end the page reloads the recording by itself
    if (review && subTab === "summary" && !docMain.hidden && minutesKey() !== docMain.dataset.mjobs)
      renderDoc(scroller().scrollTop);
    // an open recording without a transcript shows its place in the queue: keep it current
    if (review && !review.transcribed && main.querySelector("[data-queued]")) renderNotTranscribed(review);
    if (review && !review.transcribed && !docMain.hidden && docMain.querySelector("[data-queued]")) renderDoc();
  }
  // a recording started while something runs: ask (the server stops it by itself if nobody answers in time)
  const ask = $("recAsk");
  if (j && j.asking) {
    if (ask.hidden) {
      let left = Math.round(j.ask_s || 10);
      const show = () => { $("recAskText").textContent = `Začalo nahrávání a běží náročné zpracování (grafická karta) – může rozbít nahrávaný zvuk. Bez odpovědi se za ${left} s přeruší náročné.`; };
      show(); clearInterval(askTimer);
      askTimer = window.setInterval(() => { left = Math.max(0, left - 1); show(); }, 1000);
      callAttention("Začalo nahrávání – zpracování se za chvíli přeruší.");
    }
    ask.hidden = false;
  } else { ask.hidden = true; clearInterval(askTimer); }
  const badge = $("jobBadge");
  if (!j || (!j.current && !(j.queue || []).length)) { badge.hidden = true; return; }
  const cur = j.current ? `běží: ${j.current.text}${j.current.started ? ` · od ${j.current.started}` : ""}` : "";
  const held = (j.queue || []).filter((/** @type {any} */ q) => heldJob(j, q)).length;
  const waiting = [held ? `čeká na konec nahrávání: ${held}` : "",
                   (j.queue || []).length - held ? `ve frontě: ${(j.queue || []).length - held}` : ""].filter(Boolean).join(" · ");
  $("jobText").textContent = [cur, waiting].filter(Boolean).join(" · ");
  badge.querySelector(".jobSpin").textContent = j.held && !j.current ? "⏸" : "⏳";
  badge.title = (j.queue || []).map((/** @type {any} */ q, /** @type {number} */ n) => `${n + 1}. ${q.text}`).join("\n") || "";
  badge.hidden = false;
}
$("recAskStop").onclick = async () => {
  try { await api("/api/jobs/pause", send("POST", {})); setStatus("náročné zpracování přerušeno, doběhne po konci nahrávání; zápisy přes cloud běží dál", "ok"); }
  catch (e) { setStatus(String(e), "err"); }
};
$("recAskStopAll").onclick = async () => {
  try { await api("/api/jobs/pause", send("POST", { all: true })); setStatus("veškeré zpracování přerušeno, doběhne po konci nahrávání", "ok"); }
  catch (e) { setStatus(String(e), "err"); }
};
$("recAskGo").onclick = async () => {
  try { await api("/api/jobs/continue", send("POST")); setStatus("zpracování běží dál, zvuk nahrávky se může trhat", "busy"); }
  catch (e) { setStatus(String(e), "err"); }
};

/** a job was queued behind others: say so, it starts by itself */
function queuedNote(/** @type {any} */ r, /** @type {string} */ what) {
  const js = r && (r.jobs || (r.status && r.status.jobs));
  const me = js && (js.queue || []).find((/** @type {any} */ q) => q.id === r.job);
  if (js && (me ? heldJob(js, me) : js.held))
    setStatus(`${what} – čeká na konec nahrávání, pak se spustí sama`, "busy");
  else if (r && r.position > 1) setStatus(`${what} – ve frontě, před ní ${r.position - 1}; spustí se sama`, "busy");
}

// ---------------------------------------------------------------- people tab

async function loadPeople() {
  const r = await api("/api/people");
  people = r.people; displayDefault = r.display_default;
  if (r.path) $("scope").textContent = `společný seznam lidí pro všechny nahrávky (${r.path})`;
  renderPeople();
}

function renderPeople() {
  peopleMain.innerHTML = `<p class="people-help">Co se píše do přepisu a zápisu: výchozí volba je <b>${MODE_LABEL[displayDefault] || displayDefault}</b>
    (nastavení <code>[people] display</code> v konfiguraci); u osoby ji lze změnit. Přezdívka bez vyplnění znamená jméno.
    Aliasy jsou další podoby jména, třeba jak ho ukazuje Teams. Sloupec Hlas = počet uložených hlasových otisků
    (vznikají až potvrzením jména; podle nich se lidé poznají v dalších nahrávkách). Kdo si nepřeje být poznáván
    po hlase, tomu zrušte zaškrtnutí – po Uložit lidi se jeho otisky smažou a nové nevzniknou.
    „Sloučit do…“ spojí dva zápisy téhož člověka.</p>`;
  const t = document.createElement("table");
  t.innerHTML = `<thead><tr><th>Jméno</th><th>Příjmení</th><th>Přezdívka</th><th>V zápisu</th><th>Aliasy</th><th>Hlas</th><th>Sloučit</th><th></th></tr></thead>`;
  const tb = document.createElement("tbody");
  for (const p of people) tb.appendChild(personRow(p));
  t.appendChild(tb);
  peopleMain.appendChild(t);
  if (!people.length) peopleMain.appendChild(emptyBox("Zatím nikdo. Osoby vznikají při ukládání jmen na záložce Mluvčí, nebo tlačítkem Přidat osobu."));
}

/** @param {Person} p */
function personRow(p) {
  const tr = document.createElement("tr");
  tr.dataset.id = p.id;
  if (p.id) {  // click the name to open the detail with the stored voice prints
    tr.addEventListener("dblclick", ev => { if (ev.target instanceof HTMLInputElement) return; openPerson(p.id); });
  }
  const cell = (/** @type {string} */ key, /** @type {string} */ ph = "") => {
    const td = document.createElement("td");
    const inp = document.createElement("input"); inp.type = "text"; inp.value = /** @type {any} */ (p)[key] || ""; inp.placeholder = ph;
    inp.dataset.key = key; td.appendChild(inp); return td;
  };
  tr.appendChild(cell("first", "John")); tr.appendChild(cell("last", "Smith")); tr.appendChild(cell("nick", "Joe"));
  const tdMode = document.createElement("td");
  const sel = document.createElement("select"); sel.dataset.key = "display";
  for (const m of ["", "first", "full", "nick"]) {
    const o = document.createElement("option"); o.value = m; o.textContent = MODE_LABEL[m]; if (p.display === m) o.selected = true; sel.appendChild(o);
  }
  tdMode.appendChild(sel); tr.appendChild(tdMode);
  const tdAl = document.createElement("td");
  const al = document.createElement("input"); al.type = "text"; al.value = (p.aliases || []).join(", "); al.placeholder = "John Smith (ACME)"; al.dataset.key = "aliases";
  tdAl.appendChild(al); tr.appendChild(tdAl);
  const tdPr = document.createElement("td");
  const voice = document.createElement("span"); voice.className = "voiceCell";  // one line, the same columns in every row
  const ok = document.createElement("input"); ok.type = "checkbox"; ok.dataset.key = "voiceprint";
  ok.checked = p.voiceprint !== false;
  ok.title = "poznávat po hlase (ukládat hlasový otisk); zrušení smaže jeho otisky při Uložit lidi";
  voice.appendChild(ok);
  const count = document.createElement("span"); count.className = "prints";
  const sm = /** @type {any} */ (p).assigned;
  count.textContent = p.id ? String(p.prints || 0) + (p.candidates ? ` · ${p.candidates} ke kontrole` : "")
    + (sm && sm.attention ? ` · ⚠ ${sm.attention}` : "") : "";
  if (sm && sm.attention) count.classList.add("lvl2");
  count.title = "potvrzené hlasové otisky (používají se k poznávání)" +
    (p.candidates ? `; ${p.candidates} skupin z nahrávek aplikace přiřadila sama – v detailu je poslechnete a potvrdíte` : "");
  voice.appendChild(count);
  if (p.id) {
    const b = document.createElement("button"); b.type = "button"; b.className = "link";
    b.textContent = "detail"; b.title = "uložené hlasové otisky a ukázky";
    b.onclick = () => openPerson(p.id);
    voice.appendChild(b);
  }
  tdPr.appendChild(voice);
  tr.appendChild(tdPr);
  const tdMerge = document.createElement("td");
  if (p.id) {
    const ms = document.createElement("select"); ms.className = "same";
    ms.innerHTML = '<option value="">sloučit do…</option>' + people.filter(o => o.id && o.id !== p.id)
      .map(o => `<option value="${escapeHtml(o.id)}">${escapeHtml(`${o.first} ${o.last}`.trim() || o.nick)}</option>`).join("");
    tdMerge.appendChild(ms);
    confirmChoice(ms, v => {
      const k = people.find(o => o.id === v);
      return `Potvrdit: ${`${p.first} ${p.last}`.trim() || p.nick} → ${k ? `${k.first} ${k.last}`.trim() || k.nick : v}`;
    }, v => mergePerson(v, p.id));
  }
  tr.appendChild(tdMerge);
  const tdAct = document.createElement("td"); tdAct.className = "act";
  const del = document.createElement("button"); del.type = "button"; del.title = "odebrat osobu (potvrdit druhým klikem, uloží se tlačítkem Uložit lidi)"; del.textContent = "✕";
  armedButton(del, "Potvrdit odebrání", () => tr.remove());
  tdAct.appendChild(del); tr.appendChild(tdAct);
  return tr;
}

/** @returns {Person[]} */
function collectPeople() {
  /** @type {Person[]} */ const out = [];
  for (const tr of peopleMain.querySelectorAll("tbody tr")) {
    const row = /** @type {HTMLTableRowElement} */ (tr);
    const get = (/** @type {string} */ k) => /** @type {HTMLInputElement|HTMLSelectElement|null} */ (row.querySelector(`[data-key="${k}"]`));
    out.push({ id: row.dataset.id || "", first: get("first")?.value.trim() || "", last: get("last")?.value.trim() || "",
      nick: get("nick")?.value.trim() || "", display: get("display")?.value || "",
      aliases: (get("aliases")?.value || "").split(",").map(s => s.trim()).filter(Boolean),
      voiceprint: /** @type {HTMLInputElement|null} */ (get("voiceprint"))?.checked !== false });
  }
  return out;
}

async function savePeople() {
  const btn = /** @type {HTMLButtonElement} */ ($("savePeople"));
  btn.disabled = true; setStatus("ukládám lidi…");
  try {
    const r = await api("/api/people", send("PUT", { people: collectPeople(), stem: review ? review.stem : null }));
    people = r.people; renderPeople();
    setStatus(`uloženo (${people.length} osob)${review ? ", přepis a titulky přegenerovány" : ""}`, "ok");
  } catch (e) { setStatus(String(e), "err"); }
  finally { btn.disabled = false; }
}

/**
 * @typedef {{stem:string,label:string,added:string,dims:number,title:string|null,start:string|null,seconds:number|null,samples:Sample[],has_mix:boolean}} PrintRow
 * @typedef {{stem:string,title:string,start:string|null,label:string,source:string,score:number|null,seconds:number,short:boolean,can_reject:boolean,samples:Sample[],has_mix:boolean}} CandidateRow
 * @typedef {{id:string,first:string,last:string,nick:string,display:string,aliases:string[],shown:string,model:string,limit?:number,prints:PrintRow[],candidates?:CandidateRow[],assignments?:any[],summary?:any,samples_view?:any,recordings:string[]}} PersonDetail
 */
async function openPerson(/** @type {string} */ id) {
  stopAudio(); setStatus("");
  peopleMain.innerHTML = '<div class="empty">Načítám…</div>';
  /** @type {PersonDetail} */ let d;
  try { d = await api(`/api/people/${encodeURIComponent(id)}`); }
  catch (e) { setStatus(String(e), "err"); renderPeople(); return; }
  peopleMain.innerHTML = "";
  const back = document.createElement("button"); back.type = "button"; back.className = "link"; back.textContent = "← Lidé";
  back.onclick = () => loadPeople();
  peopleMain.appendChild(back);
  const h = document.createElement("h2"); h.className = "person-h";
  h.textContent = `${d.first} ${d.last}`.trim() || d.nick;
  peopleMain.appendChild(h);
  const info = document.createElement("p"); info.className = "people-help";
  info.innerHTML = `id <code>${escapeHtml(d.id)}</code> · v zápisu: <b>${escapeHtml(d.shown)}</b>` +
    (d.nick ? ` · přezdívka ${escapeHtml(d.nick)}` : "") + (d.aliases.length ? ` · aliasy: ${escapeHtml(d.aliases.join(", "))}` : "") +
    `<br>${summaryText(d.summary)}. Otisky: ${d.prints.length} (jeden na nahrávku = průměr hlasu v ní, nejvýš ${d.limit || 20} – nad limit odpadne nejslabší: smíchaný či vybočující hlas, krátká řeč, jinak ten, který se nejvíc podobá jinému; model ${escapeHtml(d.model || "?")}). ` +
    "";
  peopleMain.appendChild(info);
  // three views: the prints recognition uses (managed here), the person in all meetings (evaluation), every reply
  const sv = d.samples_view || { used: [], limit: 20, addable: [], excluded: [] };
  const view = personTab[d.id] || "samples";
  const tabs = document.createElement("div"); tabs.className = "personTabs";
  for (const [k, label] of [["samples", `Vzorky pro rozpoznávání (${sv.used.length}/${sv.limit})`],
                            ["meetings", `Ve schůzkách (${(d.assignments || []).length})`],
                            ["replies", "Všechny repliky"]]) {
    const b = document.createElement("button"); b.type = "button"; b.className = "subtab" + (view === k ? " active" : "");
    b.textContent = label;
    b.onclick = () => { personTab[d.id] = k; openPerson(d.id); };
    tabs.appendChild(b);
  }
  peopleMain.appendChild(tabs);
  if (view === "meetings") assignmentsTable(d);
  else if (view === "replies") repliesView(d);
  else samplesTable(d, sv);
}

/** @type {Record<string, string>} */ const personTab = {};  // person id -> "samples" | "meetings" | "replies"

/** The voice prints recognition uses (at most the limit): each compared with the person's other prints only.
 * Nepoužívat = out of recognition (the name in the meeting stays, the print does not come back); → jinému = it is
 * somebody else's voice (the meeting changes, it gets "✎ upraveno"). Below: the person's other groups to add, best
 * first, and the excluded ones. */
function samplesTable(/** @type {any} */ d, /** @type {any} */ sv) {
  const who = { id: d.id, name: `${d.first} ${d.last}`.trim() || d.nick };
  const help = document.createElement("p"); help.className = "people-help";
  help.innerHTML = `Tyto vzorky (nejvýš ${sv.limit}) se používají k poznávání po hlase. <b>Jeden řádek = jeden vzorek</b>: `
    + "průměrný hlas osoby v jedné schůzce, spočítaný ze všech jejích replik tam; v „Projít repliky“ si je poslechnete "
    + "a ty, které řekl někdo jiný, přesunete (schůzka se tím upraví). <b>Podobnost</b> porovnává vzorek "
    + "s ostatními vzorky této osoby: <span class='lvl0'>■ odpovídá</span> <span class='lvl1'>■ trochu jiný</span> "
    + "<span class='lvl2'>■ jiný – poslechněte</span> <span class='lvl3'>■ velmi jiný</span>. <b>Nepoužívat</b> = vzorek "
    + "z poznávání vypadne (jméno ve schůzce zůstane); <b>→ jinému</b> = je to hlas někoho jiného (schůzka se upraví).";
  peopleMain.appendChild(help);
  if (!sv.used.length) peopleMain.appendChild(emptyBox("Zatím žádný vzorek – přidejte některý z jeho schůzek níže."));
  else {
    const stale = sv.used.filter((/** @type {any} */ u) => u.stale).length;
    const bar = document.createElement("div"); bar.className = "assignBar";
    const all = document.createElement("button"); all.type = "button"; all.className = stale ? "primary-btn" : "play";
    all.textContent = `↻ Přepočítat všechny vzorky (${sv.used.length})` + (stale ? ` – ${stale} to potřebuje` : "");
    all.title = "každý vzorek se spočítá znovu jako průměr současných replik své skupiny";
    all.onclick = () => recompute(d.id, all, null);
    bar.appendChild(all);
    peopleMain.appendChild(bar);
    const t = document.createElement("table"); t.className = "candidates samplesUsed";
    t.innerHTML = "<thead><tr><th>Vzorek (= hlas osoby v jedné schůzce)</th><th>Označení</th><th>Mluvil</th><th>Podobnost</th><th>Repliky</th><th></th></tr></thead>";
    const tb = document.createElement("tbody");
    for (const c of sv.used) {
      const tr = document.createElement("tr");
      if (c.match && c.match.level >= 2) tr.className = "attention";
      if (c.stale) tr.classList.add("stale");
      const gone = c.status === "print_only";
      const open = gone ? `${fmtDate(c.start || "")} ${escapeHtml(c.title || c.stem)} <small class="muted">(skupina už neexistuje)</small>`
        : `<a href="#" class="openRec" title="otevřít nahrávku u tohoto mluvčího">${fmtDate(c.start || "")} ${escapeHtml(c.title || c.stem)}</a>`;
      const staleChip = c.stale ? `<br><span class="staleChip" title="v této skupině se přesouvaly repliky: vzorek je průměr hlasu z doby přepisu a skupině už neodpovídá – přepočítejte ho z jejích současných replik">↻ potřeba přepočítat</span>`
        : c.recomputed ? `<br><small class="muted" title="vzorek je průměr ${c.recomputed} replik skupiny">přepočítáno z replik</small>` : "";
      for (const html of [open + staleChip, escapeHtml(c.label), c.seconds != null ? fmtMin(c.seconds) : "?", matchCell(c)]) {
        const td = document.createElement("td"); td.innerHTML = html; tr.appendChild(td);
      }
      tr.appendChild(samplesCell(c, d.id));
      const tdA = document.createElement("td"); tdA.className = "act candAct";
      if (c.stale) {
        const re = document.createElement("button"); re.type = "button"; re.className = "play candYes"; re.textContent = "↻ Přepočítat";
        re.title = "vzorek se spočítá znovu ze současných replik skupiny (co chybí, dopočítá grafická karta)";
        re.onclick = () => recompute(d.id, re, c);
        tdA.appendChild(re);
      }
      const off = document.createElement("button"); off.type = "button"; off.className = "play candNo"; off.textContent = "Nepoužívat";
      off.title = "vzorek vypadne z poznávání a už se nevrátí; jméno ve schůzce zůstane";
      armedButton(off, "Potvrdit: nepoužívat pro rozpoznávání", () => sampleAction(d.id, "exclude", c));
      tdA.appendChild(off);
      if (!gone) {
        const other = document.createElement("button"); other.type = "button"; other.className = "play candOther";
        other.textContent = "→ jinému…"; other.title = "je to hlas jiné osoby: skupina ve schůzce i vzorek přejdou k ní";
        other.onclick = () => reassignPicker(d.id, c, other);
        tdA.appendChild(other);
      }
      tr.appendChild(tdA);
      const link = /** @type {HTMLElement|null} */ (tr.querySelector("a.openRec"));
      if (link) link.onclick = e => { e.preventDefault(); openRecordingAt(c.stem, c.label, who); };
      tb.appendChild(tr);
    }
    t.appendChild(tb); peopleMain.appendChild(t);
  }

  // adding: the person's other groups, the most representative first
  const h = document.createElement("h3"); h.className = "person-h3";
  h.textContent = `Přidat vzorek z jeho schůzek (${sv.addable.length})`;
  peopleMain.appendChild(h);
  const full = sv.used.length >= sv.limit;
  const weakest = full ? sv.used.filter((/** @type {any} */ u) => u.match).sort((/** @type {any} */ a, /** @type {any} */ b) => a.match.own - b.match.own)[0] : null;
  const help2 = document.createElement("p"); help2.className = "people-help";
  help2.textContent = "Seřazeno od nejpodobnějších vzorkům výše a podle délky řeči. Poslechněte si a ＋ přidejte – skupina "
    + "ke kontrole se tím zároveň potvrdí." + (full && weakest ? ` Vzorků je ${sv.limit}: přidání nahradí nejslabší (${weakest.title}, ${weakest.match.own.toFixed(2)}).` : "");
  peopleMain.appendChild(help2);
  if (!sv.addable.length) peopleMain.appendChild(emptyBox("Další skupiny s hlasem této osoby nejsou."));
  else {
    const t = document.createElement("table"); t.className = "candidates samplesAdd";
    t.innerHTML = "<thead><tr><th>Nahrávka</th><th>Stav</th><th>Mluvil</th><th>Podobnost</th><th>Repliky</th><th></th></tr></thead>";
    const tb = document.createElement("tbody");
    for (const c of sv.addable) {
      const tr = document.createElement("tr");
      const state = (c.status === "confirmed" ? "potvrzeno" : "ke kontrole") + `<br><small>${escapeHtml(SOURCE_NAME[c.source] || c.source)}</small>`;
      for (const html of [`<a href="#" class="openRec">${fmtDate(c.start || "")} ${escapeHtml(c.title || c.stem)}</a> <small class="muted">${escapeHtml(c.label)}</small>`,
                          state, fmtMin(c.seconds) + (c.short ? " · krátké" : ""), matchCell(c)]) {
        const td = document.createElement("td"); td.innerHTML = html; tr.appendChild(td);
      }
      tr.appendChild(samplesCell(c, d.id));
      const tdA = document.createElement("td"); tdA.className = "act candAct";
      const add = document.createElement("button"); add.type = "button"; add.className = "play candYes";
      add.textContent = full ? "＋ místo nejslabšího" : "＋ přidat";
      add.disabled = !!c.short;
      add.title = c.short ? "mluví méně než 30 s – na vzorek je to málo" : full && weakest ? `nahradí ${weakest.title} (${weakest.match.own.toFixed(2)})` : "přidá se mezi vzorky pro poznávání";
      add.onclick = () => sampleAction(d.id, "add", c, full && weakest ? { stem: weakest.stem, label: weakest.label } : null);
      tdA.appendChild(add);
      tr.appendChild(tdA);
      /** @type {HTMLElement} */ (tr.querySelector("a.openRec")).onclick = e => { e.preventDefault(); openRecordingAt(c.stem, c.label, who); };
      tb.appendChild(tr);
    }
    t.appendChild(tb); peopleMain.appendChild(t);
  }

  if (sv.excluded.length) {
    const det = document.createElement("details"); det.className = "excludedBox";
    det.innerHTML = `<summary>Nepoužité vzorky (${sv.excluded.length}) – vyřazené z poznávání</summary>`;
    const ul = document.createElement("ul");
    for (const e of sv.excluded) {
      const li = document.createElement("li");
      li.textContent = `${e.title} · ${e.label} · vyřazeno ${String(e.at || "").replace("T", " ").slice(0, 16)} `;
      const back = document.createElement("button"); back.type = "button"; back.className = "link"; back.textContent = "vrátit";
      back.title = "vyřazení se zruší; skupina se objeví mezi těmi, které jde přidat";
      back.onclick = () => sampleAction(d.id, "include", e);
      li.appendChild(back); ul.appendChild(li);
    }
    det.appendChild(ul); peopleMain.appendChild(det);
  }
  if (sv.used.length) {
    const all = document.createElement("button"); all.type = "button"; all.className = "link danger"; all.textContent = "smazat všechny vzorky této osoby";
    armedButton(all, "opravdu smazat všechny vzorky? (klikněte znovu)", async () => {
      try { await api(`/api/people/${encodeURIComponent(d.id)}/voiceprints`, send("DELETE")); openPerson(d.id); }
      catch (e) { setStatus(String(e), "err"); }
    });
    peopleMain.appendChild(all);
  }
}

/** a group's replies to listen to and move: the same "Projít repliky" as on the speaker card */
function samplesCell(/** @type {any} */ c, /** @type {string} */ pid) {
  const tdS = document.createElement("td"); tdS.className = "samples";
  if (c.status === "print_only") { tdS.textContent = "skupina už neexistuje"; return tdS; }
  tdS.appendChild(walkRepliesOf(c.stem, c.label, c.replies || 0, async (/** @type {any} */ res) => {
    await openPerson(pid);
    setStatus(`${c.title}: přesunuto ${res.assigned} replik, schůzka je upravená (zápis přegenerujte)` +
              (c.has_print ? "; vzorek z této skupiny je označený k přepočítání (↻)" : ""), "ok");
  }));
  return tdS;
}

/** Recalculate one print (c) or all of the person's: first the GPU estimate and a confirmation, then a queued job. */
async function recompute(/** @type {string} */ pid, /** @type {HTMLButtonElement} */ btn, /** @type {any} */ c) {
  /** @type {any} */ let est;
  const q = c ? `?stem=${encodeURIComponent(c.stem)}&label=${encodeURIComponent(c.label)}` : "";
  try { est = await api(`/api/people/${encodeURIComponent(pid)}/recompute${q}`); } catch (e) { setStatus(String(e), "err"); return; }
  const go = async () => {
    btn.disabled = true;
    /** @type {any} */ let j;
    try { j = await api(`/api/people/${encodeURIComponent(pid)}/recompute`, send("POST", c ? { stem: c.stem, label: c.label } : {})); }
    catch (e) { setStatus(String(e), "err"); btn.disabled = false; return; }
    setStatus("vzorky se přepočítávají – průběh je dole u zpracování", "busy");
    const error = await waitForJob(j.job).catch(e => String(e));
    if (error) { setStatus(`přepočítání se nepodařilo: ${error}`, "err"); return; }
    setStatus(c ? `${c.title}: vzorek přepočítán ze současných replik` : "vzorky přepočítány ze současných replik", "ok");
    if (!peopleMain.hidden) openPerson(pid);
  };
  if (!est.missing_replies) { go(); return; }  // the replies' voices are there: no GPU work
  const mins = Math.max(1, Math.round(est.estimate_s / 60));
  btn.onclick = null;
  btn.onclick = go;
  confirmFirst(btn, `Potvrdit: vytížit grafickou kartu ~${mins} min`,
               `nejdřív se dopočítají hlasy ${est.missing_replies} replik na grafické kartě (zhruba ${mins} min) – potvrďte druhým kliknutím, nebo Zrušit`);
  btn.click();
}

async function sampleAction(/** @type {string} */ pid, /** @type {string} */ action, /** @type {any} */ c, /** @type {any} */ replace = null) {
  try {
    const r = await api(`/api/people/${encodeURIComponent(pid)}/samples`, send("POST", { action, stem: c.stem, label: c.label, replace }));
    await openPerson(pid);
    if (!r.ok) { setStatus(`${c.title}: ${r.reason}`, "err"); return; }
    setStatus(action === "exclude" ? `${c.title}: vzorek se už pro poznávání nepoužívá`
      : action === "include" ? `${c.title}: vyřazení zrušeno – skupinu jde znovu přidat`
      : `${c.title}: přidáno mezi vzorky` + (replace ? " (nahradilo nejslabší)" : "")
        + ((r.dropped || []).length ? `; nad limit vypadl nejslabší vzorek` : ""), "ok");
  } catch (e) { setStatus(String(e), "err"); }
}

/** @type {Record<string, {sort:string, odd:boolean, shown:number}>} */ const replyView = {};

/** Všechny repliky: every reply of the person, its own voice compared with their prints. The voices are GPU work:
 * computed only when the user asks (a queued job), then kept per recording. */
async function repliesView(/** @type {any} */ d) {
  const box = document.createElement("div"); box.className = "repliesBox";
  box.innerHTML = '<div class="empty">Načítám repliky…</div>';
  peopleMain.appendChild(box);
  /** @type {any} */ let r;
  try { r = await api(`/api/people/${encodeURIComponent(d.id)}/replies`); }
  catch (e) { box.innerHTML = ""; setStatus(String(e), "err"); return; }
  box.innerHTML = "";
  const who = { id: d.id, name: `${d.first} ${d.last}`.trim() || d.nick };
  const st = replyView[d.id] || (replyView[d.id] = { sort: "own-asc", odd: false, shown: 200 });
  const help = document.createElement("p"); help.className = "people-help";
  help.innerHTML = `Každá replika této osoby (aspoň 1,5 s) má vlastní otisk hlasu a ten se porovná se vzorky osoby. `
    + `Tak se najdou místa, kde ve skupině mluví někdo jiný. Vyhodnoceno <b>${r.evaluated_recordings}</b> z ${r.recordings} schůzek.`;
  box.appendChild(help);
  if (r.todo.length) {
    const p = document.createElement("p");
    const b = document.createElement("button"); b.type = "button"; b.className = "primary-btn";
    const mins = Math.max(1, Math.round(r.estimate_s / 60));
    b.textContent = `Vyhodnotit repliky (${r.todo.length} schůzek, ${r.todo_replies} replik)`;
    b.title = `poběží na grafické kartě ve frontě zpracování, zhruba ${mins} min; během nahrávání počká`;
    b.onclick = async () => {
      b.disabled = true;
      /** @type {any} */ let j;
      try { j = await api(`/api/people/${encodeURIComponent(d.id)}/replies`, send("POST")); }
      catch (e) { setStatus(String(e), "err"); b.disabled = false; return; }
      setStatus("repliky se vyhodnocují – průběh je dole u zpracování; stránku můžete používat", "busy");
      const error = await waitForJob(j.job).catch(e => String(e));
      if (error) { setStatus(`vyhodnocení se nepodařilo: ${error}`, "err"); return; }
      setStatus("repliky vyhodnoceny", "ok");
      if (!peopleMain.hidden && personTab[d.id] === "replies") openPerson(d.id);
    };
    confirmFirst(b, `Potvrdit: vytížit grafickou kartu ~${mins} min`,
                 `vyhodnocení ${r.todo_replies} replik poběží ve frontě na grafické kartě zhruba ${mins} min – potvrďte druhým kliknutím, nebo Zrušit`);
    p.appendChild(b); box.appendChild(p);
  }
  if (!r.replies.length) { if (!r.todo.length) box.appendChild(emptyBox("Osoba nemá žádné repliky delší než 1,5 s.")); return; }

  const bar = document.createElement("div"); bar.className = "assignBar";
  const odd = r.replies.filter((/** @type {any} */ x) => x.level >= 2).length;
  for (const [k, label] of [["own-asc", "od nejméně podobných"], ["own-desc", "od nejpodobnějších"], ["long", "nejdelší"], ["date", "podle data"]]) {
    const b = document.createElement("button"); b.type = "button"; b.className = "chip" + (st.sort === k ? " active" : "");
    b.textContent = label; b.onclick = () => { st.sort = k; st.shown = 200; openPerson(d.id); };
    bar.appendChild(b);
  }
  const oddBtn = document.createElement("button"); oddBtn.type = "button"; oddBtn.className = "chip" + (st.odd ? " active" : "");
  oddBtn.textContent = `⚠ jen k pozornosti (${odd})`; oddBtn.onclick = () => { st.odd = !st.odd; st.shown = 200; openPerson(d.id); };
  bar.appendChild(oddBtn);
  box.appendChild(bar);

  let rows = r.replies.slice();
  if (st.odd) rows = rows.filter((/** @type {any} */ x) => x.level >= 2);
  const own = (/** @type {any} */ x) => x.own == null ? 2 : x.own;
  rows.sort(st.sort === "own-asc" ? (a, b) => own(a) - own(b) : st.sort === "own-desc" ? (a, b) => own(b) - own(a)
    : st.sort === "long" ? (a, b) => (b.end - b.start) - (a.end - a.start)
    : (a, b) => (String(b.date) + String(b.start).padStart(8, "0")).localeCompare(String(a.date) + String(a.start).padStart(8, "0")));
  const t = document.createElement("table"); t.className = "candidates repliesTable";
  t.innerHTML = "<thead><tr><th>Schůzka</th><th>Čas</th><th>Délka</th><th>Podobnost</th><th>Text</th><th></th></tr></thead>";
  const tb = document.createElement("tbody");
  for (const x of rows.slice(0, st.shown)) {
    const tr = document.createElement("tr");
    if (x.level >= 2) tr.className = "attention";
    const at = fmtClock(x.start);
    const m = x.own == null ? null : { own: x.own, level: x.level, why: x.why, n: 0, other: x.other };
    for (const html of [`<a href="#" class="openRec">${fmtDate(x.date || "")} ${escapeHtml(x.title)}</a> <small class="muted">${escapeHtml(x.label)}</small>`,
                        at, `${(x.end - x.start).toFixed(1)} s`, m ? matchCell({ match: m }) : "–", escapeHtml(x.text)]) {
      const td = document.createElement("td"); td.innerHTML = html; tr.appendChild(td);
    }
    const tdP = document.createElement("td");
    const b = document.createElement("button"); b.type = "button"; b.className = "play"; b.textContent = "▶";
    b.title = "přehrát repliku"; b.onclick = () => play(b, { start: x.start, end: Math.min(x.end, x.start + 30), at, text: x.text }, x.stem);
    tdP.appendChild(b); tr.appendChild(tdP);
    /** @type {HTMLElement} */ (tr.querySelector("a.openRec")).onclick = e => { e.preventDefault(); openRecordingAt(x.stem, x.label, who); };
    tb.appendChild(tr);
  }
  t.appendChild(tb); box.appendChild(t);
  if (rows.length > st.shown) {
    const more = document.createElement("button"); more.type = "button"; more.className = "link";
    more.textContent = `zobrazit dalších ${Math.min(200, rows.length - st.shown)} (z ${rows.length})`;
    more.onclick = () => { st.shown += 200; openPerson(d.id); };
    box.appendChild(more);
  }
}

/** seconds -> "01:02:03" */
function fmtClock(/** @type {number} */ sec) {
  const s = Math.floor(sec);
  return `${String(Math.floor(s / 3600)).padStart(2, "0")}:${String(Math.floor(s / 60) % 60).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`;
}

const SOURCE_NAME = /** @type {Record<string, string>} */ ({ "ručně": "uloženo vámi", hlas: "podle hlasu",
  video: "jmenovka z videa Teams", mikrofon: "mikrofon (vy)", "přímý hovor": "přímý hovor", otisk: "jen otisk" });
const LEVEL_CLASS = ["lvl0", "lvl1", "lvl2", "lvl3"];

/** "13 potvrzeno (10 s otiskem) · 9 ke kontrole · ⚠ 2 k pozornosti" */
function summaryText(/** @type {any} */ sm) {
  if (!sm) return "";
  return `<b>${sm.confirmed}</b> potvrzeno (${sm.with_print} s otiskem) · <b>${sm.review}</b> ke kontrole` +
    (sm.print_only ? ` · ${sm.print_only} otisk bez přiřazení` : "") +
    (sm.attention ? ` · <b class="lvl2">⚠ ${sm.attention} k pozornosti</b>` : "");
}

/** Every group assigned to this person, confirmed or guessed, with how its voice compares with the person's other
 * prints (Lidé → osoba): listen, ✓ confirm, ✗ "not them" (the name and its print go), or go to the meeting. */
/** @type {Record<string, string>} */ const personView = {};  // person id -> "all" | "attention" | "review"
/** @type {Record<string, boolean>} */ const personSort = {};  // person id -> sorted by similarity

function assignmentsTable(/** @type {any} */ d) {
  /** @type {any[]} */ const all = d.assignments || [];
  const who = { id: d.id, name: `${d.first} ${d.last}`.trim() || d.nick };
  const h = document.createElement("h3"); h.className = "person-h3";
  h.textContent = `Přiřazení v nahrávkách (${all.length})`;
  peopleMain.appendChild(h);
  const help = document.createElement("p"); help.className = "people-help";
  help.innerHTML = "Každá skupina replik, kterou má tato osoba přiřazenou. <b>Ke kontrole</b> = přiřadila ji aplikace sama "
    + "(hlas, video, mikrofon) a otisk se neukládá. ✓ Potvrdit = jméno platí a uloží se hlasový otisk; ✗ Není to = jméno "
    + "i otisk z té skupiny zmizí a stejný odhad se nevrátí. <b>Podobnost</b> porovnává hlas skupiny s ostatními otisky "
    + "osoby (bez jejího vlastního): <span class='lvl0'>■ odpovídá</span> <span class='lvl1'>■ trochu jiný</span> "
    + "<span class='lvl2'>■ jiný – poslechněte</span> <span class='lvl3'>■ velmi jiný / podobnější někomu jinému</span>.";
  peopleMain.appendChild(help);
  if (!all.length) { peopleMain.appendChild(emptyBox("Zatím nikde přiřazená.")); return; }

  const view = personView[d.id] || "all";
  const bar = document.createElement("div"); bar.className = "assignBar";
  const counts = { all: all.length, attention: all.filter(r => r.match && r.match.level >= 2).length,
                   review: all.filter(r => r.status === "review").length };
  for (const [k, label] of [["all", "vše"], ["attention", "⚠ k pozornosti"], ["review", "ke kontrole"]]) {
    const b = document.createElement("button"); b.type = "button"; b.className = "chip" + (view === k ? " active" : "");
    b.textContent = `${label} (${counts[/** @type {"all"|"attention"|"review"} */ (k)]})`;
    b.onclick = () => { personView[d.id] = k; openPerson(d.id); };
    bar.appendChild(b);
  }
  const sortBtn = document.createElement("button"); sortBtn.type = "button"; sortBtn.className = "chip" + (personSort[d.id] ? " active" : "");
  sortBtn.textContent = "seřadit od nejméně podobných";
  sortBtn.onclick = () => { personSort[d.id] = !personSort[d.id]; openPerson(d.id); };
  bar.appendChild(sortBtn);
  peopleMain.appendChild(bar);

  let rows = view === "attention" ? all.filter(r => r.match && r.match.level >= 2)
    : view === "review" ? all.filter(r => r.status === "review") : all.slice();
  if (personSort[d.id]) rows.sort((a, b) => (a.match && a.match.own != null ? a.match.own : 2) - (b.match && b.match.own != null ? b.match.own : 2));
  const t = document.createElement("table"); t.className = "candidates assignments";
  t.innerHTML = "<thead><tr><th>Nahrávka</th><th>Označení</th><th>Stav</th><th>Mluvil</th><th>Podobnost</th><th>Repliky</th><th></th></tr></thead>";
  const tb = document.createElement("tbody");
  for (const c of rows) {
    const tr = document.createElement("tr");
    if (c.match && c.match.level >= 2) tr.className = "attention";
    const open = c.status === "print_only" ? `${fmtDate(c.start || "")} ${escapeHtml(c.title || c.stem)}`
      : `<a href="#" class="openRec" title="otevřít nahrávku u tohoto mluvčího">${fmtDate(c.start || "")} ${escapeHtml(c.title || c.stem)}</a>`;
    const state = c.status === "confirmed" ? `<span class="ok">potvrzeno</span>`
      : c.status === "review" ? "ke kontrole" : "otisk bez přiřazení";
    const why = escapeHtml(SOURCE_NAME[c.source] || c.source) + (c.score != null ? ` ${c.score.toFixed(2)}` : "")
      + (c.has_print ? " · otisk ✓" : "");
    for (const html of [open, escapeHtml(c.label), `${state}<br><small>${why}</small>`,
                        c.status === "print_only" ? "–" : fmtMin(c.seconds) + (c.short ? " · krátké" : ""), matchCell(c)]) {
      const td = document.createElement("td"); td.innerHTML = html; tr.appendChild(td);
    }
    tr.appendChild(samplesCell(c, d.id));
    const tdA = document.createElement("td"); tdA.className = "act candAct";
    if (c.status === "review") {
      const yes = document.createElement("button"); yes.type = "button"; yes.className = "play candYes"; yes.textContent = "✓ Potvrdit";
      yes.title = c.short ? "jméno se potvrdí; otisk se neuloží – mluví méně než 30 s" : "jméno platí natrvalo a uloží se hlasový otisk";
      yes.onclick = () => decideCandidate(d.id, c, true, yes);
      tdA.appendChild(yes);
    }
    if (c.status !== "print_only") {  // somebody else's voice: give the group to that person (and their print)
      const other = document.createElement("button"); other.type = "button"; other.className = "play candOther";
      other.textContent = "→ jinému…"; other.title = "patří jiné osobě: vyberte ji – skupina dostane její jméno a hlasový otisk se přesune k ní";
      other.onclick = () => reassignPicker(d.id, c, other);
      tdA.appendChild(other);
    }
    if (c.can_reject) {
      const no = document.createElement("button"); no.type = "button"; no.className = "play candNo"; no.textContent = "✗ Není to";
      no.title = "jméno se z této skupiny odebere" + (c.has_print ? " a smaže se její hlasový otisk" : "") + "; stejný odhad se u ní už neobjeví";
      if (c.status === "confirmed") armedButton(no, "Potvrdit: není to – odebrat jméno i otisk", () => decideCandidate(d.id, c, false, no));
      else no.onclick = () => decideCandidate(d.id, c, false, no);
      tdA.appendChild(no);
    }
    if (c.status === "print_only") {
      const del = document.createElement("button"); del.type = "button"; del.className = "play candNo"; del.textContent = "✕ smazat otisk";
      armedButton(del, "Potvrdit smazání otisku", async () => {
        try { await api(`/api/people/${encodeURIComponent(d.id)}/voiceprints?stem=${encodeURIComponent(c.stem)}&label=${encodeURIComponent(c.label)}`, send("DELETE")); openPerson(d.id); }
        catch (e) { setStatus(String(e), "err"); }
      });
      tdA.appendChild(del);
    } else if (!c.can_reject) {
      const fix = document.createElement("button"); fix.type = "button"; fix.className = "link candFix";
      fix.textContent = "opravit v nahrávce"; fix.title = "jmenovku z videa / mikrofon opravíte na kartě mluvčího";
      fix.onclick = () => openRecordingAt(c.stem, c.label, who);
      tdA.appendChild(fix);
    }
    tr.appendChild(tdA);
    const link = /** @type {HTMLElement|null} */ (tr.querySelector("a.openRec"));
    if (link) link.onclick = e => { e.preventDefault(); openRecordingAt(c.stem, c.label, who); };
    tb.appendChild(tr);
  }
  t.appendChild(tb); peopleMain.appendChild(t);
}

/** the similarity of a group's voice to the person's other prints: a coloured number, the reason in the tooltip */
function matchCell(/** @type {any} */ c) {
  const m = c.match;
  if (!m) return `<span class="muted" title="pro tuto skupinu není hlasový vzorek (jmenovka z videa bez diarizace, jiný model)">–</span>`;
  if (m.own == null) return `<span class="muted" title="${escapeHtml(m.why)}">?</span>`;
  const other = m.other ? `; nejbližší jiná osoba: ${m.other.name} ${m.other.score.toFixed(2)}` : "";
  const tip = `${m.why}. Podobnost ${m.own.toFixed(2)} se ${m.n} otisky této osoby (průměr tří nejbližších)${other}.`;
  return `<span class="matchChip ${LEVEL_CLASS[m.level] || ""}" title="${escapeHtml(tip)}">${m.own.toFixed(2)}${m.level >= 2 ? " ⚠" : ""}</span>`
    + (m.level === 3 && m.other && m.other.score > m.own ? `<br><small class="lvl3">→ ${escapeHtml(m.other.name)}?</small>` : "");
}

/** "→ jinému…": a person picker in place of the button; the pick gives the group to that person. */
function reassignPicker(/** @type {string} */ pid, /** @type {any} */ c, /** @type {HTMLButtonElement} */ btn) {
  const others = people.filter(p => p.id && p.id !== pid);
  const ta = typeahead("komu patří? (pište jméno)",
    others.map(p => ({ value: p.id, text: `${`${p.first} ${p.last}`.trim() || p.nick}${p.nick ? ` (${p.nick})` : ""}`,
                       also: [p.display, ...(p.aliases || [])].join(" ") })),
    async to => {
      const p = others.find(x => x.id === to);
      try {
        const r = await api(`/api/people/${encodeURIComponent(pid)}/candidates`, send("POST", { stem: c.stem, label: c.label, to }));
        await openPerson(pid);
        setStatus(`${c.label} v ${c.title}: přiřazeno ${p ? `${p.first} ${p.last}`.trim() : to}` +
                  (r.prints_added ? ", hlasový otisk uložen u ní" : "") + (r.prints_removed ? ", otisk odebrán odsud" : ""), "ok");
      } catch (e) { setStatus(String(e), "err"); }
    });
  ta.classList.add("reassign");
  btn.replaceWith(ta);
  /** @type {HTMLInputElement} */ (ta.querySelector("input")).focus();
}

async function decideCandidate(/** @type {string} */ pid, /** @type {CandidateRow} */ c, /** @type {boolean} */ confirm,
                               /** @type {HTMLButtonElement} */ btn) {
  btn.disabled = true;
  try {
    const r = await api(`/api/people/${encodeURIComponent(pid)}/candidates`, send("POST", { stem: c.stem, label: c.label, confirm }));
    await openPerson(pid);
    setStatus(!confirm ? `${c.label} v ${c.title}: jméno odebráno${r.prints_removed ? " i s hlasovým otiskem" : ""}`
      : r.prints_added ? `${c.label} v ${c.title}: potvrzeno, hlasový otisk uložen`
      : `${c.label} v ${c.title}: potvrzeno; otisk se neuložil (krátká řeč, nebo skoro stejný jako už uložený)`, "ok");
  } catch (e) { setStatus(String(e), "err"); btn.disabled = false; }
}

async function mergePerson(/** @type {string} */ keep, /** @type {string} */ drop) {
  const k = people.find(p => p.id === keep), d = people.find(p => p.id === drop);
  if (!k || !d) return;
  setStatus(`slučuji ${`${d.first} ${d.last}`.trim()} do ${`${k.first} ${k.last}`.trim()}…`);
  try {
    const r = await api("/api/people/merge", send("POST", { keep, drop, stem: review ? review.stem : null }));
    people = r.people; await loadPeople();
    setStatus("sloučeno, přiřazení v nahrávkách přepsána", "ok");
  } catch (e) { setStatus(String(e), "err"); }
}

function addPerson() {
  const tb = peopleMain.querySelector("tbody");
  if (!tb) { renderPeople(); return addPerson(); }
  const empty = peopleMain.querySelector(".empty"); if (empty) empty.remove();
  const tr = personRow({ id: "", first: "", last: "", nick: "", display: "", aliases: [] });
  tb.appendChild(tr);
  /** @type {HTMLInputElement|null} */ (tr.querySelector("input"))?.focus();
}

// ---------------------------------------------------------------- tabs, footer, start

/** @type {"speakers"|"transcript"|"summary"} */ let subTab = "speakers";
const docMain = $("docMain"), docPick = /** @type {HTMLSelectElement} */ ($("docPick"));

/** the open meeting changed while Lidé was shown: reload it when the user switches back */
let meetingStale = false;
/** the person whose page sent the user to a meeting ("← zpět na …") */
/** @type {{id:string,name:string}|null} */ let returnToPerson = null;

function showTab(/** @type {"speakers"|"people"} */ which, reload = true) {
  const sp = which === "speakers";
  peopleMain.hidden = sp; $("subtabs").hidden = !sp;
  pick.hidden = !sp; $("pickLabel").hidden = !sp; $("titleLabel").hidden = !sp; meta.hidden = !sp; titleInput.hidden = !sp; $("saveTitle").hidden = !sp; $("scope").hidden = sp;
  // the recording filters mean nothing for the shared people list
  $("filterRows").hidden = !sp; filterInput.hidden = !sp; $("filterCount").hidden = !sp;
  if (!sp) $("clearFilters").hidden = true; else renderPick();  // the people registry is shared
  $("peopleButtons").hidden = sp;
  $("tabSpeakers").classList.toggle("active", sp); $("tabPeople").classList.toggle("active", !sp);
  setStatus("");
  if (sp) showSub(subTab, false); else { main.hidden = true; docMain.hidden = true; $("speakerButtons").hidden = true; $("tip").hidden = true; $("dirty").hidden = true; }
  if (!sp) $("backToPerson").hidden = true;
  if (!reload && !(sp && meetingStale)) return;
  meetingStale = false;
  if (sp) { if (review) loadRecording(review.stem); }
  else if (returnToPerson) { const id = returnToPerson.id; returnToPerson = null; openPerson(id); }
  else loadPeople().catch(e => setStatus(String(e), "err"));
}

/** From a person's page to one of their meetings: the Schůzka tab, that recording, the speaker's card in view and
 * a way back to the person. (A plain #stem link did nothing when that recording was already open.) */
async function openRecordingAt(/** @type {string} */ stem, /** @type {string} */ label,
                               /** @type {{id:string,name:string}} */ from) {
  if (isDirty()) { setStatus("nejdřív uložte rozdělanou práci v otevřené nahrávce", "busy"); return; }
  stopAudio();
  await loadList();
  if (![...pick.options].some(o => o.value === stem)) { setStatus(`nahrávka ${stem} v seznamu není (filtr?)`, "err"); return; }
  meetingStale = false;
  showTab("speakers", false);
  pick.value = stem;
  if (location.hash.slice(1) !== stem) history.replaceState(null, "", `#${stem}`);
  showSub("speakers", false);
  await loadRecording(stem);
  returnToPerson = from;
  const back = $("backToPerson");
  back.textContent = `← zpět na ${from.name} (Lidé)`;
  back.hidden = false;
  const card = /** @type {HTMLElement|null} */ (main.querySelector(`.side[data-label="${CSS.escape(label)}"]`));
  const section = card ? card.closest(".card") : null;
  if (section) {
    section.scrollIntoView?.({ block: "center" });
    section.classList.add("flash");
    setTimeout(() => section.classList.remove("flash"), 2500);
  }
}

/** where each sub-tab was scrolled to, for the open recording */
/** @type {Record<string, number>} */ let scrollMemory = {};
const scroller = () => document.scrollingElement || document.documentElement;

function showSub(/** @type {"speakers"|"transcript"|"summary"} */ which, render = true) {
  const switching = which !== subTab;
  if (switching) scrollMemory[subTab] = scroller().scrollTop;
  subTab = which;
  if (!busy && status.className === "busy") setStatus("");  // a question about the tab we leave (delete?) is moot
  const sp = which === "speakers";
  main.hidden = !sp; docMain.hidden = sp;
  const cards = sp && !!review && !!review.transcribed;  // without a transcript: no names to save, the panel processes
  $("speakerButtons").hidden = !cards; $("tip").hidden = !cards; $("dirty").hidden = !cards;
  for (const b of $("subtabs").querySelectorAll("button")) b.classList.toggle("active", b.dataset.sub === which);
  docPick.hidden = sp || which === "summary" || docList().length < 2;
  $("sumBar").hidden = which !== "summary";
  const back = switching ? scrollMemory[which] || 0 : null;  // null: the same tab re-rendered, stay where we are
  if (render && !sp) renderDoc(back);
  else if (back !== null) scroller().scrollTop = back;
  if (switching && !sp) refreshDocs();
}

/** Minutes or a transcript written by another tool (📋 Prompt do schránky → an agent): no polling, no file watch –
 * the page looks once when the Přepis/Zápis tab opens and when the window comes back to the front, and redraws
 * only when the files changed. */
let docsLooking = false;
async function refreshDocs() {
  if (!review || !review.docs || subTab === "speakers" || docsLooking) return;
  const stem = review.stem;
  docsLooking = true;
  try {
    const docs = await api(recUrl(stem, "docs"));
    if (!review || review.stem !== stem || JSON.stringify(docs) === JSON.stringify(review.docs)) return;
    const before = new Set((review.docs.summaries || []).map((/** @type {any} */ d) => d.file));
    const added = (docs.summaries || []).find((/** @type {any} */ d) => !before.has(d.file));
    review.docs = docs;
    review.has_summary = review.has_summary || (docs.summaries || []).length > 0;
    if (added && subTab === "summary") activeSum = added.file;  // the new minutes, shown
    if (subTab !== "summary") { docPick.innerHTML = ""; docPick.dataset.stem = ""; }
    renderDoc(scroller().scrollTop);
    if (added) setStatus(`nový zápis: ${added.label}`, "ok");
  } catch { /* the next look */ }
  finally { docsLooking = false; }
}
window.addEventListener("focus", () => refreshDocs());

// keep the sticky sub-tabs right under the header, whatever its height (presets wrap, window width)
(() => {
  const header = document.querySelector("header"), sub = $("subtabs");
  const measure = () => {
    document.documentElement.style.setProperty("--hdr", `${header ? header.offsetHeight : 0}px`);
    document.documentElement.style.setProperty("--sub", `${sub.offsetHeight}px`);
  };
  if (typeof ResizeObserver !== "undefined") {
    const ro = new ResizeObserver(measure);
    if (header) ro.observe(header);
    ro.observe(sub);
  }
  window.addEventListener("resize", measure);
  measure();
})();

/** the documents of the open sub-tab: the transcript and comparison transcripts, or the summaries */
function docList() {
  if (!review || !review.docs) return [];
  if (subTab === "transcript") {
    const main = review.docs.transcript ? [{ file: review.docs.transcript, label: "přepis (hlavní)" }] : [];
    return main.concat(review.docs.transcripts || []);
  }
  return subTab === "summary" ? review.docs.summaries : [];
}

let docRender = 0;  // a newer renderDoc wins: an older one's fetch must not overwrite what it shows
async function renderDoc(/** @type {number|null=} */ scrollTo = null) {
  const mine = ++docRender;
  if (!review || !review.docs) {
    docMain.innerHTML = '<div class="empty">Nahrávka ještě nemá přepis.</div>';
    if (review && !review.transcribed) {  // where it is in the processing, or where to start it
      const box = /** @type {HTMLElement} */ (docMain.firstElementChild);
      box.dataset.queued = review.stem;
      const q = queuePlace(review.stem);
      if (q) {
        box.insertAdjacentHTML("beforeend", queuedHtml(q, processEstimate(review)) +
                               "<p>Až doběhne, přepis se tu ukáže sám (zrušit jde v záložce Mluvčí).</p>");
        return;
      }
      const go = document.createElement("p");
      go.innerHTML = 'Zpracování spustíte v záložce <button type="button" class="linkish" id="toSpeakers">Mluvčí</button>.';
      box.appendChild(go);
      /** @type {HTMLElement} */ (go.querySelector("#toSpeakers")).onclick = () => showSub("speakers");
    }
    return;
  }
  let file = null;
  const list = docList();
  if (subTab === "summary") {  // tabs instead of the dropdown
    docMain.dataset.mjobs = minutesKey();
    renderSumBar();
    file = activeSum && activeSum !== QUEUE_TAB ? activeSum : null;
  } else if (list.length) {
    const key = `${review.stem}:${subTab}`;
    if (!docPick.options.length || docPick.dataset.stem !== key) {
      docPick.innerHTML = list.map(d => `<option value="${escapeHtml(d.file)}">${escapeHtml(d.label)}</option>`).join("");
      docPick.dataset.stem = key;
    }
    file = docPick.value || list[0].file;
  }
  const making = subTab === "summary" ? minutesJobs() : [];
  const problem = subTab === "summary" && review.minutes_problem
    ? `<p class="minutesProblem" data-pull="${escapeHtml(review.minutes_pull || "")}">⚠ ${escapeHtml(review.minutes_problem)}</p>` : "";
  if (!file && making.length) {  // the queue tab (or no minutes yet): what is being written, each one stoppable
    docMain.innerHTML = problem;
    docMain.appendChild(minutesQueueBox(making));
    addPullButtons();
    return;
  }
  if (!file) {
    docMain.innerHTML = problem + `<div class="empty">${subTab === "transcript" ? "Přepis zatím není."
        : review.speakers.some(sp => sp.unresolved && !sp.unassigned)
          ? "Zápis zatím není – počká, až budou mluvčí pojmenovaní (aby nevznikal dvakrát). Pojmenujte je na kartě Mluvčí a dejte Uložit a přegenerovat zápis; nebo ho vygenerujte hned: model nahoře, pak ✎ Zápis ▾ → Vygenerovat zápis."
          : "Zápis zatím není – vyberte model nahoře a v nabídce ✎ Zápis ▾ dejte Vygenerovat zápis."}</div>`;
    addPullButtons();
    return;
  }
  docMain.innerHTML = '<div class="empty">Načítám…</div>';
  try {
    const r = await api(recUrl(review.stem, "docs", file));
    if (mine !== docRender) return;
    setTimeout(addPullButtons, 0);
    const shownDoc = subTab === "summary" ? (review.docs.summaries || []).find((/** @type {any} */ d) => d.file === file) : null;
    const staleNote = shownDoc && shownDoc.stale
      ? `<p class="minutesRunNote staleNote">⚠ Tento zápis vznikl před poslední úpravou jmen nebo replik a může uvádět stará jména – přegenerujte ho (Uložit a přegenerovat zápis).</p>` : "";
    docMain.innerHTML = problem + staleNote + (making.length ? `<p class="minutesRunNote" data-minutes-run="1">⏳ ${making.length === 1
        ? escapeHtml(minutesJobText(making[0])) : `${making.length} nové zápisy ve frontě`} – tady je zatím ten předchozí; `
        + `<button type="button" class="link" data-queue-tab="1">ve frontě</button> je jde zastavit.</p>` : "")
      + (subTab === "transcript" ? renderTranscript(r.text) : renderMarkdown(r.text));
    if (subTab === "transcript") {
      const bar = document.createElement("div"); bar.className = "docTools";
      bar.appendChild(fileMenu(docActions(file, "txt"), "txtFileMenu"));
      docMain.prepend(bar);
    }
    const toQueue = docMain.querySelector("[data-queue-tab]");
    if (toQueue) /** @type {HTMLElement} */ (toQueue).onclick = () => { activeSum = QUEUE_TAB; renderDoc(); };
    externalLinks(docMain);  // a link in the minutes must not replace the page
    if (scrollTo !== null && scrollTo !== undefined) scroller().scrollTop = scrollTo;
  } catch (e) { if (mine === docRender) docMain.innerHTML = `<div class="empty">${escapeHtml(String(e))}</div>`; }
}

/** "Stáhnout <model>" in every note that says the local minutes model is missing: a queued job (it can be
 * cancelled; its progress shows in the job line at the bottom); asks first – the model has tens of GB. */
function addPullButtons() {
  for (const note of document.querySelectorAll(".minutesProblem[data-pull]")) {
    const model = /** @type {HTMLElement} */ (note).dataset.pull;
    if (!model || note.querySelector("button")) continue;
    const b = document.createElement("button"); b.type = "button"; b.className = "play pullBtn";
    b.textContent = `Stáhnout ${model}`;
    b.title = "Ollama model stáhne do své složky modelů; běží ve frontě zpracování, jde zrušit";
    armedButton(b, `Potvrdit stažení ${model} (desítky GB, může trvat i desítky minut)`, async () => {
      /** @type {any} */ let r;
      try {
        r = await api("/api/ollama/pull", send("POST", { model }));
        if (!r.ok) throw new Error(r.error || "nelze spustit");
      } catch (e) { setStatus(String(e), "err"); return; }
      setStatus(`stahuje se ${model} – průběh je dole u zpracování; stránku můžete používat`, "busy");
      const error = await waitForJob(r.job).catch(e => String(e));
      if (error) { setStatus(`stažení ${model} se nepodařilo: ${error}`, "err"); return; }
      setStatus(`${model} stažen – lokální zápis teď půjde`, "ok");
      if (review) { const stem = review.stem; await loadRecording(stem); }
      if (!settingsBox.hidden) openSettings();
    });
    note.appendChild(document.createTextNode(" "));
    note.appendChild(b);
  }
}

/** The open recording's minutes jobs: the running one first, then the waiting ones in queue order. */
function minutesJobs() {
  const j = jobsState;
  if (!review || !j) return [];
  const stem = review.stem;
  const mine = (/** @type {any} */ x) => !!x && x.stem === stem && ["summary", "summarize-as"].includes(String(x.name));
  const model = (/** @type {any} */ x) => ((String(x.text || "")).match(/zápis (\S+) se generuje/) || [])[1] || "";
  /** @type {{id:number,running:boolean,model:string,since?:string,place?:number,held?:boolean}[]} */ const out = [];
  if (mine(j.current)) out.push({ id: j.current.id, running: true, model: model(j.current), since: j.current.started || "" });
  (j.queue || []).forEach((/** @type {any} */ x, /** @type {number} */ i) => {
    if (mine(x)) out.push({ id: x.id, running: false, model: model(x), place: i + 1, held: heldJob(j, x) });
  });
  return out;
}
/** what the list shows changed: the Zápis tab renders again */
function minutesKey() { return JSON.stringify(minutesJobs()); }
function minutesJobText(/** @type {any} */ q) {
  const what = q.model ? `Zápis ${q.model}` : "Nový zápis";
  return q.running ? `${what} se právě generuje${q.since ? ` (od ${q.since})` : ""}`
    : `${what} čeká ve frontě (${q.place}. v pořadí${q.held ? ", až skončí nahrávání" : ""})`;
}

/** "⏳ ve frontě": every minutes job of this meeting, each with Zastavit, and all at once when there are more */
function minutesQueueBox(/** @type {any[]} */ jobs) {
  const box = document.createElement("div"); box.className = "minutesQueue"; box.dataset.minutesRun = "1";
  const h = document.createElement("h3"); h.textContent = `Zápisy této schůzky ve frontě (${jobs.length})`;
  const ul = document.createElement("ul");
  for (const q of jobs) {
    const li = document.createElement("li"); li.dataset.job = String(q.id);
    const t = document.createElement("span"); t.textContent = (q.running ? "⏳ " : "⌛ ") + minutesJobText(q);
    const b = document.createElement("button"); b.type = "button"; b.className = "play candNo stopJob";
    b.textContent = q.running ? "Zastavit" : "Zrušit";
    b.title = q.running ? "generování se zastaví, co dosud vzniklo, se zahodí; předchozí zápis zůstává"
      : "vyřadí ho z fronty; vygenerovat jde znovu kdykoli";
    b.onclick = () => stopMinutes([q.id], b);
    li.append(t, b);
    ul.appendChild(li);
  }
  box.append(h, ul);
  if (jobs.length > 1) {
    const all = document.createElement("button"); all.type = "button"; all.className = "play candNo"; all.id = "stopAllMinutes";
    all.textContent = `Zastavit všechny (${jobs.length})`;
    all.onclick = () => stopMinutes(jobs.map(q => q.id), all);
    box.appendChild(all);
  }
  const p = document.createElement("p"); p.className = "muted"; p.textContent = "Až bude zápis hotový, ukáže se ve vlastní záložce sám.";
  box.appendChild(p);
  return box;
}

async function stopMinutes(/** @type {number[]} */ ids, /** @type {HTMLButtonElement} */ btn) {
  btn.disabled = true;
  let n = 0;
  for (const id of ids) {
    try { await api(`/api/jobs/${id}/cancel`, send("POST")); n++; }
    catch (e) { setStatus(String(e), "err"); }  // it may have just finished
  }
  if (n) setStatus(n === 1 ? "generování zápisu zastaveno" : `zastaveno ${n} generování zápisu`, "ok");
}

/** Minutes being written or waiting for this recording, as a sentence for the Zápis tab ("" = none). */
function minutesJob() {
  const q = review ? queuePlace(review.stem) : null;
  if (!q || !["summary", "summarize-as"].includes(String(q.name))) return "";
  const which = (jobsState && ((q.running ? jobsState.current : (jobsState.queue || []).find((/** @type {any} */ x) => x.id === q.id)) || {}).text) || "";
  const model = (which.match(/zápis (\S+) se generuje/) || [])[1];
  const what = q.name === "summarize-as" && model ? `Zápis ${model}` : "Nový zápis";
  return q.running ? `${what} se právě generuje (od ${q.since})` : `${what} čeká ve frontě (${q.place}. v pořadí)`;
}

/** the .txt export: header lines, then [hh:mm:ss] Name: text */
function renderTranscript(/** @type {string} */ text) {
  const out = [];
  const metaLines = [];
  for (const raw of text.split(/\r?\n/)) {
    const m = raw.match(/^\[(\d\d:\d\d:\d\d)\] (?:([^:]{1,60}): )?(.*)$/);
    if (m) out.push(`<div class="line"><span class="t">${m[1]}</span><span class="who">${escapeHtml(m[2] || "")}</span><span>${escapeHtml(m[3])}</span></div>`);
    else if (raw.startsWith("# ")) out.push(`<h1>${escapeHtml(raw.slice(2))}</h1>`);
    else if (raw.trim()) metaLines.push(escapeHtml(raw));
  }
  if (metaLines.length) out.splice(out[0] && out[0].startsWith("<h1>") ? 1 : 0, 0, `<div class="meta-block">${metaLines.join("<br>")}</div>`);
  return out.join("");
}

/** Links in the minutes come from an LLM that read what people said, so only web, mail and relative targets
 * become links; `javascript:` and other schemes stay plain text. */
function safeHref(/** @type {string} */ href) {
  const scheme = href.match(/^([a-z][a-z0-9+.-]*):/i);
  return !scheme || ["http", "https", "mailto"].includes(scheme[1].toLowerCase());
}

/** minimal Markdown: headings, paragraphs, bullet/numbered lists, tables, bold/italic/code, HTML comments as a stamp */
function renderMarkdown(/** @type {string} */ md) {
  const inline = (/** @type {string} */ s) => escapeHtml(s)
    .replace(/`([^`]+)`/g, "<code>$1</code>")
    .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
    .replace(/(^|[^*])\*([^*\n]+)\*(?!\*)/g, "$1<em>$2</em>")
    .replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (_, text, href) => safeHref(href) ? `<a href="${href}">${text}</a>` : text)
    .replace(/&lt;(https?:\/\/[^\s&]+)&gt;/g, '<a href="$1">$1</a>');
  const lines = md.split(/\r?\n/);
  const out = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) { i++; continue; }
    const cm = line.match(/^<!--\s*(.*?)\s*-->$/);
    if (cm) { out.push(`<div class="stamp">${escapeHtml(cm[1])}</div>`); i++; continue; }
    const h = line.match(/^(#{1,3})\s+(.*)$/);
    if (h) { out.push(`<h${h[1].length}>${inline(h[2])}</h${h[1].length}>`); i++; continue; }
    if (line.startsWith("|")) {
      const rows = [];
      while (i < lines.length && lines[i].startsWith("|")) rows.push(lines[i++]);
      const cells = (/** @type {string} */ r) => r.replace(/^\||\|$/g, "").split("|").map(c => c.trim());
      const [head, ...rest] = rows.filter(r => !/^[\s|:-]+$/.test(r));  // drop the |---|---| separator
      out.push("<table><thead><tr>" + cells(head).map(c => `<th>${inline(c)}</th>`).join("") + "</tr></thead><tbody>" +
        rest.map(r => "<tr>" + cells(r).map(c => `<td>${inline(c)}</td>`).join("") + "</tr>").join("") + "</tbody></table>");
      continue;
    }
    const lm = line.match(/^(\s*)([-*]|\d+\.)\s+(.*)$/);
    if (lm) {
      const ordered = /\d/.test(lm[2]);
      const tag = ordered ? "ol" : "ul";
      const items = [];
      while (i < lines.length) {
        const m2 = lines[i].match(/^(\s*)([-*]|\d+\.)\s+(.*)$/);
        if (!m2) break;
        const depth = Math.floor(m2[1].replace(/\t/g, "  ").length / 2);
        const text = [m2[3]];
        i++;
        // an item wrapped onto indented lines (CHANGELOG.md) goes on in the same item
        while (i < lines.length && /^\s+\S/.test(lines[i]) && !/^\s*([-*]|\d+\.)\s/.test(lines[i])) text.push(lines[i++].trim());
        items.push({ depth, text: text.join(" ") });
      }
      let html = `<${tag}>`; let cur = 0;
      for (const it of items) {
        while (cur < it.depth) { html += "<ul>"; cur++; }
        while (cur > it.depth) { html += "</ul>"; cur--; }
        html += `<li>${inline(it.text)}</li>`;
      }
      while (cur > 0) { html += "</ul>"; cur--; }
      out.push(html + `</${tag}>`);
      continue;
    }
    const para = [];
    while (i < lines.length && lines[i].trim() && !/^(#{1,3}\s|\||\s*([-*]|\d+\.)\s|<!--)/.test(lines[i])) para.push(lines[i++]);
    out.push(`<p>${inline(para.join(" "))}</p>`);
  }
  return out.join("\n");
}

for (const b of $("subtabs").querySelectorAll("button")) b.onclick = () => showSub(/** @type {any} */ (b.dataset.sub));
docPick.onchange = () => renderDoc();

$("tabSpeakers").onclick = () => showTab("speakers");
$("tabPeople").onclick = () => showTab("people");
$("backToPerson").onclick = () => showTab("people");  // back to the person whose page opened this meeting
$("save").onclick = () => save(false);
$("saveSum").onclick = () => openMinutesPick(/** @type {HTMLButtonElement} */ ($("saveSum")));

/** "Uložit a přegenerovat zápis": which minutes to write – this meeting's ones (outdated marked) or any model; only
 * that one is generated (not every minutes the meeting has). The names are saved first. */
async function openMinutesPick(/** @type {HTMLButtonElement} */ from) {
  if (!review) return;
  $("minutesPick")?.remove();
  const box = document.createElement("div"); box.id = "minutesPick"; box.className = "minutesPick";
  const close = () => { box.remove(); document.removeEventListener("keydown", onKey); };
  const onKey = (/** @type {KeyboardEvent} */ ev) => { if (ev.key === "Escape") close(); };
  document.addEventListener("keydown", onKey);
  const no = document.createElement("button"); no.type = "button"; no.className = "play"; no.textContent = "Zrušit"; no.onclick = close;
  const go = document.createElement("button"); go.type = "button"; go.className = "primary"; go.id = "minutesGo";
  const head = document.createElement("p"); head.innerHTML = "<b>Uložit jména a vygenerovat zápis modelem:</b>";
  const { sel, other } = makeCombo(() => {});
  sel.id = "minutesModel"; other.placeholder = "služba:model, např. ollama:qwen3:32b";
  const hint = document.createElement("p"); hint.className = "muted";
  hint.textContent = "Vznikne jen tento zápis; ostatní zůstanou, zastaralé jsou označené. Ollama běží na grafické kartě (1–3 min), Claude a OpenAI posílají text přepisu do cloudu.";
  const mine = /** @type {SummaryDoc[]} */ ((review.docs && review.docs.summaries) || []).filter(d => d.provider && d.model);
  const fill = (/** @type {any} */ m) => {
    const known = new Set(mine.map(d => `${d.provider}:${d.model}`));
    const groups = [{ label: "Zápisy této schůzky", items: mine.map(d => ({ value: `${d.provider}:${d.model}`,
                        note: `${d.main ? "hlavní, " : ""}${d.stale ? "zastaralý" : "aktuální"}` })) },
                    { label: "Ollama – v tomto počítači", items: m.ollama.filter((/** @type {any} */ o) => !known.has("ollama:" + o.value)).map((/** @type {any} */ o) => ({ ...o, value: "ollama:" + o.value })) },
                    { label: "Claude – cloud", items: m.anthropic.filter((/** @type {any} */ o) => !known.has("anthropic:" + o.value)).map((/** @type {any} */ o) => ({ ...o, value: "anthropic:" + o.value, note: "" })) },
                    { label: "OpenAI – cloud", items: (m.openai || []).filter((/** @type {any} */ o) => !known.has("openai:" + o.value)).map((/** @type {any} */ o) => ({ ...o, value: "openai:" + o.value, note: "" })) }]
      .filter(g => g.items.length);
    const current = sel.options.length > 1 ? comboValue(sel) : "";
    const stale = mine.find(d => d.stale && d.main) || mine.find(d => d.stale);
    const preferred = stale ? `${stale.provider}:${stale.model}` : m.default && m.default.model ? `${m.default.provider}:${m.default.model}` : "";
    setCombo(sel, other, groups, current || preferred);
  };
  setCombo(sel, other, [], "");
  loadSummaryModels().then(fill);
  sel.addEventListener("focus", () => { if (!summaryModels || !summaryModels.loaded) loadSummaryModels(true).then(fill); });
  go.textContent = "Uložit a vygenerovat";
  go.onclick = async () => {
    const [provider, ...rest] = comboValue(sel).split(":");
    const model = rest.join(":");
    if (!["ollama", "anthropic", "openai"].includes(provider) || !model) { setStatus("vyberte model, např. ollama:gemma4:31b", "err"); return; }
    close();
    if (!(await save(false))) return;
    showSub("summary");
    await generateSummary(provider, model);
  };
  const row = document.createElement("p"); row.className = "pickActs"; row.append(sel, other, go, no);
  box.append(head, row, hint);
  document.body.appendChild(box);
  sel.focus();
  void from;
}
$("savePeople").onclick = savePeople;
$("addPerson").onclick = addPerson;
if (DESKTOP) $("quit").hidden = true;  // closing the window stops the server
$("quit").onclick = async () => {
  if (busy) { setStatus("zápis se generuje, počkejte na dokončení", "busy"); return; }
  stopAudio();
  try { await api("/api/quit", { method: "POST" }); }
  catch (e) { if (String(e).includes("generated")) { setStatus("zápis se generuje, počkejte na dokončení", "busy"); return; } }
  document.body.innerHTML = '<div class="empty">Hotovo, tuto záložku můžete zavřít.</div>';
};
pick.onchange = () => {
  returnToPerson = null; $("backToPerson").hidden = true;  // another meeting picked by hand: no way back to offer
  showTab("speakers", false); loadRecording(pick.value);
};
document.addEventListener("keydown", ev => { if (ev.key === "Escape") stopAudio(); });
// heartbeat: the server stops itself ~90 s after the last one, i.e. when this tab is closed
// typing a filter opens its first match (after a short pause, so not every keystroke loads a recording); with
// unsaved edits the open recording stays, marked "mimo filtr", and the status line says why
let filterTimer = 0;
filterInput.addEventListener("input", () => {
  if (isDirty()) {
    renderPick();
    if (filterInput.value.trim()) setStatus("neuložené změny: otevřená nahrávka zůstává – uložte ji, pak se otevře první nalezená", "busy");
    return;
  }
  renderPick(true);
  clearTimeout(filterTimer);
  filterTimer = window.setTimeout(() => {
    const stem = pick.value;
    if (stem && (!review || stem !== review.stem) && !isDirty()) loadRecording(stem);
  }, 350);
});

// ---- help: the guides from docs/, shown over the page; links between them stay inside
const helpBox = $("help"), helpMain = $("helpMain"), helpPick = /** @type {HTMLSelectElement} */ ($("helpPick"));

async function openHelp(/** @type {string} */ doc) {
  helpBox.hidden = false;
  helpPick.value = doc;
  helpMain.innerHTML = '<div class="empty">Načítám…</div>';
  if (doc === "about") { await openAbout(); return; }
  /** @type {any} */ let r;
  try { r = await api(`/api/help/${encodeURIComponent(doc)}`); }
  catch (e) { helpMain.innerHTML = `<div class="empty">${escapeHtml(String(e))}</div>`; return; }
  if (helpPick.value !== doc) return;  // another guide was picked meanwhile
  if (r.url) {  // no local docs folder (installed package): the same page on GitHub
    helpMain.innerHTML = `<p>Nápověda k této instalaci je na webu: <a href="${escapeHtml(r.url)}">${escapeHtml(r.url)}</a></p>`;
    externalLinks(helpMain);
    return;
  }
  helpMain.innerHTML = renderMarkdown(r.text);
  helpBox.scrollTop = 0;
  for (const a of helpMain.querySelectorAll("a")) {
    const href = a.getAttribute("href") || "";
    const local = href.match(/(?:^|\/)(user-guide|install|privacy)\.md(?:#.*)?$/);
    if (local) a.addEventListener("click", ev => { ev.preventDefault(); openHelp(local[1]); });
  }
  externalLinks(helpMain);
}

/** @typedef {{version:string,date:string,markdown:string}} ReleaseNote */
/** the release notes as the help and the "what is new" panel show them: a heading with the date, then the notes */
function releaseNotesHtml(/** @type {ReleaseNote[]} */ notes) {
  return notes.map(n => `<section class="releaseNote"><h2>${escapeHtml(n.version)} <span class="meta">${escapeHtml(n.date)}</span></h2>
${renderMarkdown(n.markdown)}</section>`).join("\n");
}

/** Nápověda → O aplikaci: the running version and every release's notes (CHANGELOG.md, in English) */
async function openAbout() {
  /** @type {any} */ let r;
  try { r = await api("/api/release-notes"); }
  catch (e) { helpMain.innerHTML = `<div class="empty">${escapeHtml(String(e))}</div>`; return; }
  if (helpPick.value !== "about") return;
  helpMain.innerHTML = `<h1>recordingz <span id="aboutVersion">${escapeHtml(r.version)}</span></h1>
<p>Nahrávání schůzek v Teams, přepis, mluvčí a zápisy. <a href="https://github.com/drzdez/recordingz">Stránka projektu</a> ·
<a href="https://github.com/drzdez/recordingz/releases">Vydání</a></p>
<div class="updateBox" id="updateBox"><button type="button" id="updateCheck" class="play">Zkontrolovat aktualizace</button>
<button type="button" id="updateInstall" class="primary-btn" hidden></button><p class="updateLine" id="updateLine" hidden></p></div>
<h1>Co je nového</h1>
${r.notes.length ? releaseNotesHtml(r.notes) : '<p class="meta">Poznámky k vydání tu nejsou (chybí CHANGELOG.md).</p>'}`;
  helpBox.scrollTop = 0;
  externalLinks(helpMain);
  $("updateCheck").onclick = () => askUpdate("check");
  $("updateInstall").onclick = () => askUpdate("install");
  showUpdate(await updateState());
  if (checkOnOpen) { checkOnOpen = false; askUpdate("check"); }
}

// ---- updates: the capture app (tray) checks GitHub and installs; the page asks it through the server (/api/update)
let checkOnOpen = false;
const UPDATE_WAIT_S = 30;
async function updateState() {
  try { return await api("/api/update"); } catch (e) { return { running: true, state: "failed", message: String(e) }; }
}
/** The update line in O aplikaci: what the last check said, and Nainstalovat … when there is something newer. */
function showUpdate(/** @type {any} */ u) {
  const line = document.getElementById("updateLine");
  const install = /** @type {HTMLButtonElement|null} */ (document.getElementById("updateInstall"));
  if (!line || !install) return;
  const say = (/** @type {string} */ text, /** @type {string} */ cls = "") => {
    line.hidden = !text; line.textContent = text; line.className = "updateLine " + cls;
  };
  install.hidden = true;
  const at = u.at ? ` (zjištěno ${String(u.at).replace("T", " ").slice(0, 16)})` : "";
  if (!u.running) return say("Aplikace recordingz pro nahrávání neběží – aktualizace hledá a instaluje ona. "
                             + "Spusťte ji (nabídka Start) a zkuste to znovu.", "err");
  if (u.state === "checking") return say(u.message || "Hledám novější verzi…");
  if (u.state === "current") return say(`Máte nejnovější verzi ${u.current}${at}.`, "ok");
  if (u.state === "failed") return say(u.message || "Kontrola se nepodařila.", "err");
  if (u.state === "installing") return say(u.message || `Instaluji ${u.available}…`);
  if (u.state === "available") {
    install.hidden = false;
    install.textContent = `Nainstalovat ${u.available}`;
    return say(`K dispozici je verze ${u.available} (máte ${u.current}).${u.message ? " " + u.message : ""}`, "ok");
  }
  say("");
}
/** check / install: the request goes to the capture app; its answer comes in a file, so the page asks until it changes */
async function askUpdate(/** @type {string} */ action) {
  const before = await updateState();
  const check = /** @type {HTMLButtonElement|null} */ (document.getElementById("updateCheck"));
  try { await api("/api/update", send("POST", { action })); }
  catch (e) { showUpdate({ ...before, state: "failed", message: String(e) }); return; }
  if (check) check.disabled = true;
  showUpdate({ ...before, state: action === "check" ? "checking" : "installing", message: "Ptám se aplikace recordingz…" });
  try {
    for (let i = 0; i < UPDATE_WAIT_S * 2; i++) {
      await new Promise(done => setTimeout(done, 500));
      const u = await updateState();
      if (u.at && u.at !== before.at && u.state !== "checking") { showUpdate(u); return; }  // a new answer
    }
    showUpdate({ ...before, state: "failed",
                 message: "Aplikace recordingz neodpověděla – zkuste to z nabídky její ikony (Check for updates)." });
  } finally { if (check) check.disabled = false; }
}

function closeHelp() { helpBox.hidden = true; }
// Nápověda ▾: the guides (the one read last), O aplikaci, or O aplikaci checking for updates right away
const helpMenu = $("helpMenu");
function toggleHelpMenu(/** @type {boolean} */ open) {
  helpMenu.hidden = !open;
  $("helpBtn").setAttribute("aria-expanded", String(open));
}
$("helpBtn").onclick = ev => { ev.stopPropagation(); toggleHelpMenu(helpMenu.hidden); };
for (const item of /** @type {NodeListOf<HTMLButtonElement>} */ (helpMenu.querySelectorAll("button[data-help]")))
  item.onclick = () => {
    toggleHelpMenu(false);
    const what = item.dataset.help;
    if (what === "update") checkOnOpen = true;
    openHelp(what === "guide" ? (helpPick.value && helpPick.value !== "about" ? helpPick.value : "user-guide") : "about");
  };
document.addEventListener("click", ev => {
  if (!helpMenu.hidden && !helpMenu.contains(/** @type {Node} */ (ev.target))) toggleHelpMenu(false);
});
$("helpClose").onclick = closeHelp;
helpPick.onchange = () => openHelp(helpPick.value);
document.addEventListener("keydown", ev => {
  if (ev.key === "Escape" && !helpMenu.hidden) toggleHelpMenu(false);
  else if (ev.key === "Escape" && !helpBox.hidden) closeHelp();
});
setInterval(() => { fetch("/api/ping", { method: "POST" }).catch(() => {}); }, 15000);

// ---- a dropdown of known values plus "jiný…" for anything else (models, microphones)
const OTHER = "__other__";
/** @typedef {{label:string,items:SetOption[]}} OptGroup */
const optText = (/** @type {SetOption} */ o) =>
  o.note ? `${o.value}   —   ${o.local === true ? "✓ " : o.local === false ? "↓ " : ""}${o.note}` : o.value;

/** fill a combo: groups of options, the value selected, or "jiný…" with the value in the text box */
function setCombo(/** @type {HTMLSelectElement} */ sel, /** @type {HTMLInputElement} */ other, /** @type {OptGroup[]} */ groups,
                  /** @type {string} */ value, /** @type {string=} */ emptyLabel) {
  sel.innerHTML = "";
  if (emptyLabel !== undefined) { const o = document.createElement("option"); o.value = ""; o.textContent = emptyLabel; sel.appendChild(o); }
  for (const g of groups) {
    if (!g.items.length) continue;
    /** @type {HTMLElement} */ let parent = sel;
    if (g.label) { const og = document.createElement("optgroup"); og.label = g.label; sel.appendChild(og); parent = og; }
    for (const it of g.items) { const o = document.createElement("option"); o.value = it.value; o.textContent = optText(it); parent.appendChild(o); }
  }
  const o = document.createElement("option"); o.value = OTHER; o.textContent = "jiný…"; sel.appendChild(o);
  const known = [...sel.options].some(x => x.value === value && x.value !== OTHER);
  sel.value = known ? value : (value ? OTHER : (emptyLabel !== undefined ? "" : OTHER));
  other.value = known ? "" : value;
  other.hidden = sel.value !== OTHER;
}

function comboValue(/** @type {HTMLSelectElement} */ sel) {
  if (sel.value !== OTHER) return sel.value;
  const other = /** @type {HTMLInputElement|null} */ (sel.parentElement && sel.parentElement.querySelector("input.comboOther"));
  return other ? other.value.trim() : "";
}

function makeCombo(/** @type {(v: string) => void} */ onChange) {
  const sel = document.createElement("select"); sel.className = "combo";
  const other = document.createElement("input"); other.type = "text"; other.className = "comboOther"; other.hidden = true;
  other.placeholder = "napište název"; other.autocomplete = "off";
  sel.addEventListener("change", () => {
    other.hidden = sel.value !== OTHER;
    if (!other.hidden) other.focus();
    onChange(comboValue(sel));
  });
  other.addEventListener("input", () => onChange(comboValue(sel)));
  return { sel, other };
}

// ---- settings: the fields of the shared recordingz.toml (both apps) and the API keys, over the page like the help
/** @typedef {{key:string,label:string,type:string,help:string,choices:string[],labels?:string[],default:any,value:any,suggest:string,restart:boolean}} SetField */
/** @typedef {{id:string,title:string,note:string,fields:SetField[]}} SetSection */
/** @typedef {{name:string,label:string,used_for:string,state:"env"|"vault"|"missing",env:string,env_names:string[]}} SecretState */
/** @typedef {{value:string,note:string,local:boolean|null}} SetOption */
/** @typedef {{path:string,sections:SetSection[],secrets:SecretState[],vault:boolean,inputs:string[],suggestions:Record<string,any>}} SettingsData */
const settingsBox = $("settings"), settingsMain = $("settingsMain");
/** @type {SettingsData|null} */ let settingsData = null;
/** @type {Record<string, any>} */ let settingsLoaded = {};
let settingsCloseArmed = false;
const KEY_STATE = { env: "✓ proměnná prostředí", vault: "✓ uložen ve Správci", missing: "chybí" };
/** which setting needs which key: [field key, value, secret] */
const NEEDS_KEY = [["transcribe.provider", "openai", "openai"], ["transcribe.provider", "elevenlabs", "elevenlabs"],
                   ["summarize.provider", "anthropic", "anthropic"], ["summarize.provider", "openai", "openai"]];

async function openSettings() {
  settingsBox.hidden = false;
  settingsCloseArmed = false;
  settingsMain.innerHTML = '<div class="empty">Načítám…</div>';
  try { renderSettings(await api("/api/settings")); }
  catch (e) { settingsMain.innerHTML = `<div class="empty">${escapeHtml(String(e))}</div>`; }
}

function closeSettings() {
  if (settingsDirty().length && !settingsCloseArmed) {
    settingsCloseArmed = true;
    setStatus("nastavení má neuložené změny – Uložit nastavení, nebo Zavřít ještě jednou (změny se zahodí)", "busy");
    return;
  }
  settingsBox.hidden = true;
  setStatus("");
}

/** @param {SettingsData} d */
/** "Kde se co zpracovává": every part of the processing with where it runs under these settings (this PC or the
 * cloud), and which setting chooses it – recomputed after every save. */
function placesCard(/** @type {any[]} */ rows, /** @type {any} */ ollama) {
  const card = document.createElement("section"); card.className = "card setSec places";
  const all = rows.filter(r => !r.fasttrack && r.where !== "off");
  const anyCloud = all.some(r => r.where === "cloud");
  card.innerHTML = `<h2>Kde se co zpracovává</h2>` +
    `<p class="note">${anyCloud ? "Běžné zpracování kombinuje tento počítač a cloud – u cloudových částí odchází zvuk nebo text schůzky ven."
                               : "Běžné zpracování běží celé v tomto počítači; cloud jen na vyžádání tlačítkem ⚡ u nahrávky."}</p>`;
  const t = document.createElement("table");
  const badge = (/** @type {string} */ w) => w === "local" ? '<span class="place local">🖥 lokálně</span>'
    : w === "cloud" ? '<span class="place cloud">☁ cloud</span>' : '<span class="place off">— vypnuto</span>';
  t.innerHTML = rows.map(r => `<tr${r.fasttrack ? ' class="fast"' : ""}><td>${escapeHtml(r.step)}</td><td>${badge(r.where)}</td>` +
    `<td class="how">${escapeHtml(String(r.how || ""))}${r.choice ? ` <span class="setKey">· nastavení ${escapeHtml(r.choice)}</span>` : ""}</td></tr>`).join("");
  card.appendChild(t);
  if (ollama && !ollama.ok) {
    const w = document.createElement("p"); w.className = "minutesProblem";
    if (ollama.running) w.dataset.pull = ollama.model;
    w.textContent = ollama.running
      ? `⚠ Ollama nemá model ${ollama.model} – lokální zápis nevznikne. Stáhněte ho (ollama pull ${ollama.model}) nebo zkontrolujte složku modelů v nastavení Ollamy.`
      : `⚠ Ollama neběží – lokální zápis (${ollama.model}) nevznikne, dokud ji nespustíte.`;
    card.appendChild(w);
  }
  return card;
}

function renderSettings(d) {
  settingsData = d;
  settingsLoaded = {};
  $("settingsPath").textContent = d.path;
  settingsMain.innerHTML = "";
  if (d.places) settingsMain.appendChild(placesCard(d.places, d.ollama));
  addPullButtons();
  settingsMain.appendChild(keysCard(d));

  for (const s of d.sections) {
    const card = document.createElement("section"); card.className = "card setSec"; card.dataset.section = s.id;
    const h = document.createElement("h2"); h.textContent = s.title; card.appendChild(h);
    if (s.note) { const n = document.createElement("p"); n.className = "note"; n.textContent = s.note; card.appendChild(n); }
    for (const f of s.fields) { settingsLoaded[f.key] = f.value; card.appendChild(settingRow(f)); }
    const warn = document.createElement("p"); warn.className = "setWarn"; warn.dataset.needs = "1"; warn.hidden = true;
    card.appendChild(warn);
    if (s.id === "capture") card.appendChild(soundTools());
    if (s.id === "summarize") card.appendChild(modelTools());
    settingsMain.appendChild(card);
  }
  const prov = settingsMain.querySelector('[data-type][data-key="summarize.provider"]');
  if (prov) prov.addEventListener("change", refreshSummaryModels);
  refreshSummaryModels();
  updateSettingsState();
}


/** all known options of a field's list; the summary models follow the chosen service */
function optionsOf(/** @type {string} */ suggest) {
  if (!settingsData) return [];
  if (suggest === "inputs") return settingsData.inputs.map(v => ({ value: v, note: "", local: null }));
  const all = settingsData.suggestions || {};
  if (suggest === "summary") {
    const prov = /** @type {HTMLSelectElement|null} */ (settingsMain.querySelector('[data-type][data-key="summarize.provider"]'));
    return (all.summary || {})[prov ? prov.value : "ollama"] || [];
  }
  return Array.isArray(all[suggest]) ? all[suggest] : [];
}

/** the Ollama / Claude model lists, asked now (the settings open with the last known ones) */
let modelsLoading = /** @type {Promise<void>|null} */ (null);
function loadLiveModels(/** @type {boolean} */ quiet = false) {
  if (modelsLoading) return modelsLoading;
  if (!quiet) setStatus("načítám aktuální modely (Ollama, Claude)…", "busy");
  modelsLoading = api("/api/settings/models").then(r => {
    if (!settingsData) return;
    settingsData.suggestions = r.suggestions;
    refreshSummaryModels();
    refreshCompareAdder();
    const s = r.suggestions.summary;
    setStatus(`modely načteny: Ollama ${s.ollama.filter((/** @type {SetOption} */ o) => o.local).length}, Claude ${s.anthropic.length}, OpenAI ${(s.openai || []).length}`, "ok");
  }).catch(e => setStatus(String(e), "err")).finally(() => { modelsLoading = null; });
  return modelsLoading;
}

/** open a model dropdown for the first time: ask for the current lists (once) */
function lazyModels(/** @type {HTMLElement} */ el) {
  const ask = () => { if (settingsData && !settingsData.suggestions.models_loaded) loadLiveModels(true); };
  el.addEventListener("focus", ask); el.addEventListener("mousedown", ask);
}

/** the compare "přidat…" list, rebuilt after the models were loaded */
function refreshCompareAdder() {
  const add = /** @type {HTMLSelectElement|null} */ (settingsMain.querySelector('.setRow[data-key="summarize.compare"] select.adder'));
  if (!add) return;
  const items = optionsOf("compare");
  add.innerHTML = `<option value="">${items.length ? "přidat…" : "nabídka není k dispozici (bez klíče / Ollamy)"}</option>` +
    items.map((/** @type {SetOption} */ o) => `<option value="${escapeHtml(o.value)}">${escapeHtml(optText(o))}</option>`).join("");
  add.disabled = !items.length;
}

/** a different summary service: its models in the model dropdown, the typed/chosen value kept */
function refreshSummaryModels() {
  const sel = /** @type {HTMLSelectElement|null} */ (settingsMain.querySelector('select.combo[data-key="summarize.model"]'));
  if (!sel) return;
  const other = /** @type {HTMLInputElement} */ (sel.parentElement?.querySelector("input.comboOther"));
  setCombo(sel, other, [{ label: "", items: optionsOf("summary") }], comboValue(sel));
  updateSettingsState();
}

/** under a model field: is the chosen value on this PC, to be downloaded, or in the cloud */
function updateModelNotes() {
  for (const row of settingsMain.querySelectorAll(".setRow[data-suggest]")) {
    const r = /** @type {HTMLElement} */ (row);
    const sel = /** @type {HTMLSelectElement|null} */ (r.querySelector("select.combo"));
    const note = /** @type {HTMLElement|null} */ (r.querySelector(".modelNote"));
    if (!sel || !note) continue;
    const value = comboValue(sel);
    const opt = optionsOf(r.dataset.suggest || "").find((/** @type {SetOption} */ o) => o.value === value);
    const prov = /** @type {HTMLSelectElement|null} */ (settingsMain.querySelector('[data-type][data-key="summarize.provider"]'));
    let text = "", cls = "";
    if (opt && opt.note) { text = opt.note; cls = opt.local === false ? "down" : opt.local ? "here" : ""; }
    else if (r.dataset.suggest === "summary" && prov && prov.value === "ollama" && value) {
      text = settingsData && settingsData.suggestions.ollama_ready
        ? `není stažený – stáhněte ho: ollama pull ${value}` : "Ollama neběží, nelze ověřit";
      cls = "down";
    }
    note.textContent = text; note.className = "modelNote " + cls;
  }
}

/** under Zápis: ask for the current model lists (they are not fetched when the settings open: that takes seconds) */
function modelTools() {
  const p = document.createElement("div"); p.className = "sumTools setTools";
  const b = document.createElement("button"); b.type = "button"; b.className = "play"; b.id = "loadModels";
  b.textContent = "Načíst aktuální modely pro výběr";
  b.title = "zeptá se Ollamy v tomto počítači a Claude API, které modely jsou k dispozici (pár sekund)";
  b.onclick = () => { loadLiveModels(); };
  const hint = document.createElement("span"); hint.className = "meta";
  hint.textContent = "Načtou se i samy při prvním rozbalení seznamu modelů.";
  p.append(b, hint);
  return p;
}

/** under Nahrávání: the Windows sound dialog (enable the mic array, levels) and where the mic test is */
function soundTools() {
  const p = document.createElement("div"); p.className = "sumTools setTools";
  const b = document.createElement("button"); b.type = "button"; b.className = "play"; b.id = "soundSettings";
  b.textContent = "Otevřít nastavení zvuku Windows";
  b.title = "zařízení pro nahrávání, hlasitost, zapnutí mikrofonního pole notebooku";
  b.onclick = async () => {
    try { await api("/api/system/sound-settings", send("POST")); setStatus("nastavení zvuku Windows otevřeno", "ok"); }
    catch (e) { setStatus(String(e), "err"); }
  };
  const hint = document.createElement("span"); hint.className = "meta";
  hint.textContent = "Test mikrofonu: pravým tlačítkem na ikonu nahrávání v liště → Test microphone.";
  p.append(b, hint);
  return p;
}

/** @param {SetField} f */
function settingRow(f) {
  const row = document.createElement("div"); row.className = "setRow"; row.dataset.key = f.key;
  const id = "set-" + f.key.replace(".", "-");
  const lab = document.createElement("label"); lab.htmlFor = id; lab.textContent = f.label;
  /** @type {HTMLInputElement|HTMLSelectElement|HTMLTextAreaElement} */ let el;
  if (f.type === "bool") {
    const c = document.createElement("input"); c.type = "checkbox"; c.checked = !!f.value; el = c;
  } else if (f.type === "enum") {
    const s = document.createElement("select");
    f.choices.forEach((ch, n) => {
      const o = document.createElement("option"); o.value = ch; o.textContent = (f.labels && f.labels[n]) || ch; s.appendChild(o);
    });
    s.value = String(f.value); el = s;
  } else if (f.type === "list") {
    const t = document.createElement("textarea"); t.value = (f.value || []).join("\n"); t.rows = Math.max(2, (f.value || []).length + 1); el = t;
  } else if (f.suggest) {  // known values in a dropdown, "jiný…" for anything else
    const { sel, other } = makeCombo(() => updateSettingsState());
    row.dataset.suggest = f.suggest;
    if (f.suggest === "summary") lazyModels(sel);
    const ctl = document.createElement("div"); ctl.className = "setCtl";
    const note = document.createElement("div"); note.className = "modelNote";
    ctl.append(sel, other, note);
    sel.id = id; sel.dataset.key = f.key; sel.dataset.type = f.type;
    setCombo(sel, other, [{ label: "", items: optionsOf(f.suggest) }], f.value == null ? "" : String(f.value),
             f.suggest === "inputs" ? "výchozí vstup Windows" : undefined);
    const lab2 = document.createElement("label"); lab2.htmlFor = id; lab2.textContent = f.label;
    const help2 = document.createElement("div"); help2.className = "help";
    const def2 = String(f.default);
    help2.textContent = [f.help, def2 !== "" ? `výchozí: ${def2}` : "", f.restart ? "platí po restartu aplikací" : ""].filter(Boolean).join(" · ");
    row.append(lab2, ctl, help2);
    return row;
  } else {
    const i = document.createElement("input"); i.type = "text"; i.value = f.value == null ? "" : String(f.value); i.autocomplete = "off";
    if (f.type === "int" || f.type === "float") i.inputMode = "decimal";
    el = i;
  }
  el.id = id; el.dataset.key = f.key; el.dataset.type = f.type;
  el.addEventListener("input", updateSettingsState); el.addEventListener("change", updateSettingsState);
  const help = document.createElement("div"); help.className = "help";
  const defIndex = f.type === "enum" ? f.choices.indexOf(String(f.default)) : -1;
  const def = f.type === "list" ? (f.default || []).join(", ")
    : f.type === "bool" ? (f.default ? "zapnuto" : "vypnuto")
    : defIndex >= 0 && f.labels && f.labels[defIndex] ? f.labels[defIndex] : String(f.default);
  help.textContent = [f.help, def !== "" ? `výchozí: ${def}` : "", f.restart ? "platí po restartu aplikací" : ""].filter(Boolean).join(" · ");
  if (f.type === "list" && f.suggest) {  // a list of values: pick one to add it as a line
    const ctl = document.createElement("div"); ctl.className = "setCtl";
    const add = document.createElement("select"); add.className = "adder";
    if (f.suggest === "compare") lazyModels(add);
    const items = optionsOf(f.suggest);
    add.innerHTML = `<option value="">${items.length ? "přidat…" : "nabídka není k dispozici (bez klíče / Ollamy)"}</option>` +
      items.map((/** @type {SetOption} */ o) => `<option value="${escapeHtml(o.value)}">${escapeHtml(o.value)}  —  ${escapeHtml((o.local === true ? "✓ " : o.local === false ? "↓ " : "") + o.note)}</option>`).join("");
    add.disabled = !items.length;
    add.onchange = () => {
      const t = /** @type {HTMLTextAreaElement} */ (el);
      const lines = t.value.split("\n").map(x => x.trim()).filter(Boolean);
      if (add.value && !lines.includes(add.value)) { lines.push(add.value); t.value = lines.join("\n"); t.rows = lines.length + 1; }
      add.value = ""; updateSettingsState();
    };
    ctl.append(el, add);
    row.append(lab, ctl, help);
    return row;
  }
  row.append(lab, el, help);
  return row;
}

/** the value of one field's control, in the type the server expects */
function settingValue(/** @type {HTMLElement} */ el) {
  const t = el.dataset.type;
  if (el.classList.contains("combo")) return comboValue(/** @type {HTMLSelectElement} */ (el));
  if (t === "bool") return /** @type {HTMLInputElement} */ (el).checked;
  const v = /** @type {HTMLInputElement} */ (el).value;
  if (t === "list") return v.split("\n").map(x => x.trim()).filter(Boolean);
  if (t === "int" || t === "float") { const n = Number(v.replace(",", ".").trim()); return v.trim() !== "" && !isNaN(n) ? n : v; }
  return v.trim();
}

/** keys whose control differs from what was loaded */
function settingsDirty() {
  if (!settingsData || settingsBox.hidden) return [];
  const out = [];
  for (const el of settingsMain.querySelectorAll("[data-key][data-type]")) {
    const key = /** @type {HTMLElement} */ (el).dataset.key || "";
    if (JSON.stringify(settingValue(/** @type {HTMLElement} */ (el))) !== JSON.stringify(settingsLoaded[key])) out.push(key);
  }
  return out;
}

function updateSettingsState() {
  updateModelNotes();
  const dirty = new Set(settingsDirty());
  for (const row of settingsMain.querySelectorAll(".setRow")) row.classList.toggle("changed", dirty.has(/** @type {HTMLElement} */ (row).dataset.key || ""));
  /** @type {HTMLButtonElement} */ ($("settingsSave")).disabled = !dirty.size;
  settingsCloseArmed = false;
  if (!settingsData) return;
  // a cloud service without its key would fail at the next job: say so where it is chosen
  const secrets = Object.fromEntries(settingsData.secrets.map(s => [s.name, s]));
  for (const card of settingsMain.querySelectorAll(".setSec")) {
    const warn = /** @type {HTMLElement|null} */ (card.querySelector(":scope > p.setWarn[data-needs]"));
    if (!warn) continue;  // the keys card has no fields to warn about
    const missing = NEEDS_KEY.filter(([key, value, secret]) => {
      const el = /** @type {HTMLElement|null} */ (card.querySelector(`[data-type][data-key="${key}"]`));
      return el && settingValue(el) === value && secrets[secret] && secrets[secret].state === "missing";
    });
    warn.hidden = !missing.length;
    warn.textContent = missing.map(([, value, secret]) => `${value} potřebuje klíč ${secrets[secret].label} – zadejte ho nahoře v Klíčích API.`).join(" ");
  }
}

async function saveSettings() {
  const keys = settingsDirty();
  if (!keys.length) return;
  /** @type {Record<string, any>} */ const values = {};
  for (const key of keys) values[key] = settingValue(/** @type {HTMLElement} */ (settingsMain.querySelector(`[data-type][data-key="${key}"]`)));
  const btn = /** @type {HTMLButtonElement} */ ($("settingsSave")); btn.disabled = true;
  try {
    const r = await api("/api/settings", send("PUT", { values }));
    renderSettings(r);
    setStatus(r.changed.length ? `nastavení uloženo (${r.changed.length})${r.restart ? " – složka nahrávek platí po restartu aplikací" : ""}` : "nic se nezměnilo", "ok");
  } catch (e) { setStatus(String(e), "err"); updateSettingsState(); }
}

/** @param {SettingsData} d */
function keysCard(d) {
  const card = document.createElement("section"); card.className = "card setSec"; card.dataset.section = "keys";
  card.innerHTML = '<h2>Klíče API</h2><p class="note">Klíč se uloží šifrovaně do Správce přihlašovacích údajů Windows ' +
    '(jen pro váš účet) a hned platí. Zobrazit ho už nejde, jen přepsat nebo smazat. Má přednost před klíčem v proměnné ' +
    'prostředí; ta platí, jen když tady klíč uložený není.</p>';
  if (!d.vault) card.innerHTML += '<p class="setWarn">Správce přihlašovacích údajů není dostupný – klíče jde nastavit jen proměnnými prostředí.</p>';
  for (const s of d.secrets) {
    const row = document.createElement("div"); row.className = "keyRow"; row.dataset.secret = s.name;
    const lab = document.createElement("strong"); lab.textContent = s.label; lab.title = s.used_for;
    const st = document.createElement("span"); st.className = "keyState " + s.state;
    st.textContent = KEY_STATE[s.state];
    st.title = (s.state === "env" ? `klíč z proměnné ${s.env}; ` : "") +
               (s.state === "vault" && s.env ? `proměnná ${s.env} se nepoužívá (přednost má uložený klíč); ` : "") +
               (s.state === "missing" ? `potřeba pro: ${s.used_for}` : `používá se pro: ${s.used_for}`);
    const inp = document.createElement("input"); inp.type = "password"; inp.autocomplete = "off"; inp.placeholder = "nový klíč";
    inp.disabled = !d.vault; inp.dataset.secretInput = s.name;
    const saveBtn = document.createElement("button"); saveBtn.type = "button"; saveBtn.className = "play"; saveBtn.textContent = "Uložit klíč";
    saveBtn.disabled = true;
    inp.addEventListener("input", () => { saveBtn.disabled = !inp.value.trim(); });
    inp.addEventListener("keydown", ev => { if (ev.key === "Enter" && inp.value.trim()) { ev.preventDefault(); saveBtn.click(); } });
    saveBtn.onclick = async () => {
      saveBtn.disabled = true;
      try {
        const r = await api(`/api/secrets/${encodeURIComponent(s.name)}`, send("PUT", { value: inp.value }));
        inp.value = "";
        updateSecrets(r.secrets);
        setStatus(`klíč ${s.label} uložen do Správce přihlašovacích údajů`, "ok");
      } catch (e) { setStatus(String(e), "err"); saveBtn.disabled = false; }
    };
    const del = document.createElement("button"); del.type = "button"; del.className = "play"; del.textContent = "Smazat";
    del.disabled = s.state !== "vault";
    del.title = s.state === "env" ? `klíč z proměnné ${s.env} se tady smazat nedá` : "smazat klíč ze Správce přihlašovacích údajů";
    row.append(lab, st, inp, saveBtn, del);
    armedButton(del, "Opravdu smazat", async () => {
      try {
        const r = await api(`/api/secrets/${encodeURIComponent(s.name)}`, send("DELETE"));
        updateSecrets(r.secrets);
        setStatus(`klíč ${s.label} smazán`, "ok");
      } catch (e) { setStatus(String(e), "err"); }
    });
    card.appendChild(row);
  }
  return card;
}

/** new key states without touching unsaved field changes */
function updateSecrets(/** @type {SecretState[]} */ secrets) {
  if (!settingsData) return;
  settingsData.secrets = secrets;
  const old = settingsMain.querySelector('[data-section="keys"]');
  if (old) old.replaceWith(keysCard(settingsData));
  updateSettingsState();
}

$("settingsBtn").onclick = openSettings;
$("settingsSave").onclick = saveSettings;
$("settingsClose").onclick = closeSettings;
document.addEventListener("keydown", ev => { if (ev.key === "Escape" && !settingsBox.hidden) closeSettings(); });
document.addEventListener("keydown", ev => {  // Ctrl+S: the save button of what is on screen
  if (!(ev.ctrlKey || ev.metaKey) || ev.altKey || ev.key.toLowerCase() !== "s") return;
  ev.preventDefault();
  const b = /** @type {HTMLButtonElement | null} */ (!settingsBox.hidden ? $("settingsSave")
    : !$("speakerButtons").hidden ? $("save") : !$("peopleButtons").hidden ? $("savePeople")
    : !main.hidden && review ? $("saveTitle") : null);  // no transcript yet: the title
  if (b && !b.disabled) b.click();
});
window.addEventListener("beforeunload", ev => { if (settingsDirty().length) { ev.preventDefault(); ev.returnValue = ""; } });

// ---- Zápis: a tab per summary (named by the model that wrote it); drag to reorder, x deletes the summary (a second
// click confirms), generate another one with any model. The order is remembered per recording in this browser.
/** @typedef {{file:string,label:string,provider:string,model:string,created:string,main:boolean}} SummaryDoc */
/** @type {string} */ let activeSum = "";
const QUEUE_TAB = "\u0000queue";  // activeSum of the "⏳ ve frontě" tab (no file is named so)
/** @type {{ollama:any[],anthropic:any[],openai?:any[],default:{provider:string,model:string}}|null} */ let summaryModels = null;
/** @type {Record<string, string>} */
const PROVIDER_LABEL = { ollama: "Ollama (v tomto počítači)", anthropic: "Claude (cloud)", openai: "OpenAI (cloud)" };

function sumPrefs(/** @type {string} */ stem) {
  try { return JSON.parse(localStorage.getItem("recordingz.sumtabs." + stem) || "") || { order: [] }; }
  catch { return { order: [] }; }
}
function saveSumPrefs(/** @type {string} */ stem, /** @type {{order:string[]}} */ prefs) {
  try { localStorage.setItem("recordingz.sumtabs." + stem, JSON.stringify(prefs)); } catch { /* private mode: not remembered */ }
}

/** the summaries in the user's order */
function orderedSummaries() {
  if (!review || !review.docs) return [];
  const all = /** @type {SummaryDoc[]} */ (review.docs.summaries || []);
  const prefs = sumPrefs(review.stem);
  const rank = (/** @type {SummaryDoc} */ d) => { const i = prefs.order.indexOf(d.file); return i < 0 ? 1000 + all.indexOf(d) : i; };
  return all.slice().sort((a, b) => rank(a) - rank(b));
}

async function loadSummaryModels(/** @type {boolean} */ live = false) {
  if (summaryModels && (!live || summaryModels.loaded)) return summaryModels;
  try { summaryModels = await api("/api/summary-models" + (live ? "?live=1" : "")); }
  catch { summaryModels = summaryModels || { ollama: [], anthropic: [], loaded: false, default: { provider: "ollama", model: "" } }; }
  return summaryModels;
}

/** "Uložit jako…": a copy of the shown minutes into a folder – the one used last time for this meeting name is
 * offered, "Jiný adresář…" opens the Windows folder dialog on this PC. */
async function saveSummaryCopy(/** @type {string} */ file, /** @type {string} */ folder, /** @type {HTMLButtonElement} */ btn) {
  if (!review) return;
  btn.disabled = true;
  try {
    const r = await api(recUrl(review.stem, "summaries", file, "export"), send("POST", { folder }));
    review.export_folder = r.folder;
    setStatus(`kopie uložena: ${r.path}`, "ok");
    return r;
  } catch (e) { setStatus(String(e), "err"); return null; }
  finally { btn.disabled = false; }
}

async function exportSummary(/** @type {string} */ file, /** @type {HTMLElement} */ where) {
  if (!review) return;
  const stem = review.stem;
  document.getElementById("exportBox")?.remove();
  /** @type {any} */ let info;
  try { info = await api(recUrl(stem, "summaries", file, "export")); } catch (e) { setStatus(String(e), "err"); return; }
  const box = document.createElement("div"); box.id = "exportBox"; box.className = "exportBox";
  box.innerHTML = `<span class="meta">Uložit kopii jako <b>${escapeHtml(info.name)}</b> do:</span>`;
  const folder = document.createElement("input"); folder.type = "text"; folder.value = info.folder || "";
  folder.placeholder = "adresář (celá cesta) – nebo vyberte"; folder.id = "exportFolder";
  const pickB = document.createElement("button"); pickB.type = "button"; pickB.className = "play"; pickB.textContent = "Vybrat…";
  pickB.onclick = async () => {
    pickB.disabled = true;
    setStatus("vyberte adresář v okně Windows (může být za tímto oknem)…", "busy");
    try {
      const r = await api("/api/system/pick-folder", send("POST", { initial: folder.value }));
      if (r.folder) folder.value = r.folder;
      setStatus(r.folder ? "" : "výběr zrušen", r.folder ? "ok" : "busy");
    } catch (e) { setStatus(String(e), "err"); }
    finally { pickB.disabled = false; }
  };
  const save = document.createElement("button"); save.type = "button"; save.className = "primary"; save.textContent = "Uložit";
  save.onclick = async () => {
    if (await saveSummaryCopy(file, folder.value, save)) { box.remove(); renderSumBar(); }  // now "Uložit jako minule" too
  };
  const cancel = document.createElement("button"); cancel.type = "button"; cancel.className = "play"; cancel.textContent = "Zrušit";
  cancel.onclick = () => box.remove();
  box.append(folder, pickB, save, cancel);
  where.insertAdjacentElement("afterend", box);
  if (!info.folder) pickB.click();  // the first time for this meeting: straight to the folder dialog
  else folder.focus();
}

/** text onto the clipboard: the async API, else the old way (a browser without it on http) */
async function copyText(/** @type {string} */ text) {
  try { await navigator.clipboard.writeText(text); return; } catch { /* below */ }
  const ta = document.createElement("textarea"); ta.value = text; ta.style.position = "fixed"; ta.style.opacity = "0";
  document.body.appendChild(ta); ta.select();
  const ok = document.execCommand && document.execCommand("copy");
  ta.remove();
  if (!ok) throw new Error("schránka není dostupná");
}

/** a document of the open recording: copy its path, copy the file itself (to paste into a mail or a folder),
 * open it (.md in the viewer of the settings, .txt in the default app); ids start with `id` */
function docActions(/** @type {string} */ file, /** @type {string} */ id) {
  /** @type {HTMLButtonElement[]} */ const out = [];
  if (!review) return out;
  const stem = review.stem, path = `${review.dir || ""}\\${file}`;
  const cp = document.createElement("button"); cp.type = "button"; cp.id = id + "CopyPath";
  cp.textContent = "📋 Kopírovat cestu"; cp.title = path;
  cp.onclick = async () => {
    try { await copyText(path); setStatus(`cesta zkopírována: ${path}`, "ok"); }
    catch (e) { setStatus(String(e), "err"); }
  };
  const cf = document.createElement("button"); cf.type = "button"; cf.id = id + "CopyFile";
  cf.textContent = "📎 Kopírovat soubor";
  cf.title = "soubor do schránky jako soubor – pak ho jen vložte (Ctrl+V) do e-mailu nebo do složky";
  cf.onclick = async () => {
    cf.disabled = true;
    try { await api(recUrl(stem, "docs", file, "copy"), send("POST")); setStatus(`soubor ${file} je ve schránce – vložte ho Ctrl+V do e-mailu nebo složky`, "ok"); }
    catch (e) { setStatus(String(e), "err"); }
    finally { cf.disabled = false; }
  };
  const md = file.endsWith(".md");
  const op = document.createElement("button"); op.type = "button"; op.id = id + "Open";
  op.textContent = md && review.md_viewer ? `↗ Otevřít v ${review.md_viewer}` : "↗ Otevřít";
  op.title = md ? "otevře soubor .md v prohlížeči; který to je, se nastaví v Nastavení → Obecné → Prohlížeč zápisů (.md)"
    : "otevře text v aplikaci, kterou má Windows pro .txt";
  op.onclick = async () => {
    try { const r = await api(recUrl(stem, "docs", file, "open"), send("POST")); setStatus(`otevřeno ${r.viewer ? "v " + r.viewer : "ve výchozí aplikaci"}: ${file}`, "ok"); }
    catch (e) { setStatus(String(e), "err"); }
  };
  out.push(op, cp, cf);
  return out;
}

/** "📄 Soubor ▾": the less frequent actions with a document's file, folded in a menu */
function fileMenu(/** @type {HTMLButtonElement[]} */ items, /** @type {string} */ id,
                  label = "📄 Soubor ▾", tip = "otevřít, uložit kopii, zkopírovat cestu nebo soubor (do e-mailu, do složky)") {
  const menu = document.createElement("details"); menu.className = "fileMenu"; menu.id = id;
  const head = document.createElement("summary"); head.textContent = label;
  head.title = tip;
  const list = document.createElement("div"); list.className = "menuItems";
  for (const b of items) {
    const act = b.onclick;
    b.onclick = ev => {  // an item done: the menu closes (one asking to confirm stays open for the second click)
      if (act) act.call(b, ev);
      if (!b.dataset.armed) menu.open = false;
    };
    list.appendChild(b);
  }
  menu.append(head, list);
  return menu;
}
document.addEventListener("click", ev => {  // a click elsewhere closes an open menu
  for (const m of document.querySelectorAll("details.fileMenu[open]"))
    if (!m.contains(/** @type {Node} */ (ev.target))) /** @type {HTMLDetailsElement} */ (m).open = false;
});
document.addEventListener("keydown", ev => {
  if (ev.key === "Escape") for (const m of document.querySelectorAll("details.fileMenu[open]")) /** @type {HTMLDetailsElement} */ (m).open = false;
});

function renderSumBar() {
  const bar = $("sumBar");
  if (!review || !review.docs) { bar.innerHTML = ""; return; }
  const shown = orderedSummaries();
  const waiting = minutesJobs();
  if (!shown.some(d => d.file === activeSum) && !(activeSum === QUEUE_TAB && waiting.length))
    activeSum = shown.length ? shown[0].file : waiting.length ? QUEUE_TAB : "";
  bar.innerHTML = "";
  const tools = document.createElement("div"); tools.className = "sumTools";
  const { sel: model, other } = makeCombo(() => {});
  model.id = "sumModel"; other.id = "sumModelOther"; other.placeholder = "služba:model, např. ollama:qwen3:32b";
  model.title = "Ollama běží v tomto počítači, Claude je cloud (posílá text přepisu ven)";
  const gen = document.createElement("button"); gen.type = "button"; gen.id = "sumGen"; gen.textContent = "Vygenerovat zápis";
  gen.onclick = () => { const [provider, ...rest] = comboValue(model).split(":"); generateSummary(provider, rest.join(":")); };
  confirmFirst(gen, "Potvrdit generování zápisu",
               "nový zápis vybraným modelem: lokálně 1–3 min na grafické kartě, Claude posílá text přepisu do cloudu – potvrďte, nebo Zrušit");
  tools.append(model, other);
  // ☆: the chosen model becomes the one preselected here next time ([summarize] offer)
  const star = document.createElement("button"); star.type = "button"; star.id = "sumDefault"; star.className = "play";
  const isDefault = () => {
    const d = summaryModels && summaryModels.default;
    return !!d && comboValue(model) === `${d.provider}:${d.model}`;
  };
  const showStar = () => {
    const on = isDefault();
    star.textContent = on ? "★" : "☆";
    star.classList.toggle("on", on);
    star.title = on ? "tento model je v roletce předvybraný (Nastavení → Zápis → Předvybraný model v Zápisu)"
      : "předvybírat v roletce tento model";
  };
  star.onclick = async () => {
    const value = comboValue(model);
    if (!value || isDefault()) return;
    try { await api("/api/settings", send("PUT", { values: { "summarize.offer": value } })); }
    catch (e) { setStatus(String(e), "err"); return; }
    const [provider, ...rest] = value.split(":");
    if (summaryModels) summaryModels.default = { provider, model: rest.join(":") };
    showStar();
    setStatus(`předvybraný model zápisu: ${value}`, "ok");
  };
  model.addEventListener("change", showStar);
  other.addEventListener("input", showStar);
  tools.appendChild(star);
  const promptBtn = document.createElement("button"); promptBtn.type = "button"; promptBtn.id = "sumPrompt";
  promptBtn.textContent = "📋 Prompt do schránky";
  const txt = review.docs.transcript;
  promptBtn.disabled = !txt;
  promptBtn.title = txt ? "prompt pro agenta (např. Claude Code): zápis vybraným modelem z přepisu do "
    + "<nahrávka>.summary.<model>.md podle skillu recordingz-zapis, který je součástí instalace (stejná pravidla jako "
    + "vlastní zápisy aplikace) – hotový se tu objeví jako záložka toho modelu" : "nahrávka ještě nemá přepis";
  promptBtn.onclick = async () => {
    if (!review) return;
    const [provider, ...rest] = comboValue(model).split(":");
    /** @type {any} */ let r;
    try {
      r = await api(recUrl(review.stem, "minutes-prompt"), send("POST", { provider, model: rest.join(":") }));
      await copyText(r.text);
    } catch (e) { setStatus(String(e), "err"); return; }
    setStatus(`prompt ve schránce (skill: ${r.skill}): ${r.text}`, "ok");
  };
  /** @type {HTMLButtonElement[]} */ const making = [gen];
  const active = shown.find(d => d.file === activeSum);
  if (active && active.provider && active.model) {
    const again = document.createElement("button"); again.type = "button"; again.id = "sumAgain";
    again.textContent = `Přegenerovat „${active.label}“`;
    again.onclick = () => generateSummary(active.provider, active.model);
    confirmFirst(again, `Potvrdit přegenerování „${active.label}“`,
                 `zápis „${active.label}“ se přepíše novým (${active.provider === "ollama" ? "lokálně, 1–3 min" : PROVIDER_LABEL[active.provider]}) – potvrďte, nebo Zrušit`);
    making.push(again);
  }
  making.push(promptBtn);
  tools.appendChild(fileMenu(making, "sumMakeMenu", "✎ Zápis ▾",
                             "vygenerovat nový zápis vybraným modelem, přegenerovat zobrazený, nebo prompt pro jiný nástroj"));
  if (active) {
    /** @type {HTMLButtonElement[]} */ const items = [];
    if (review.export_folder) {  // this meeting name was saved before: one click, the same folder
      const again = document.createElement("button"); again.type = "button"; again.id = "sumExportAgain";
      again.textContent = "Uložit jako minule";
      again.title = `kopie tohoto zápisu do ${review.export_folder}`;
      again.onclick = () => saveSummaryCopy(active.file, String(review?.export_folder || ""), again);
      items.push(again);
    }
    const exp = document.createElement("button"); exp.type = "button"; exp.id = "sumExport";
    exp.textContent = "Uložit jako…";
    exp.title = "kopie tohoto zápisu do vybraného adresáře; adresář si stránka pamatuje podle jména schůzky";
    exp.onclick = () => exportSummary(active.file, tools);
    const [open, ...copies] = docActions(active.file, "sum");
    items.unshift(open);
    items.push(exp, ...copies);
    tools.appendChild(fileMenu(items, "sumFileMenu"));
  }
  bar.appendChild(tools);
  setCombo(model, other, [], "");
  const fill = (/** @type {any} */ m) => {
    const groups = [{ label: "Ollama – v tomto počítači", items: m.ollama.map((/** @type {SetOption} */ o) => ({ ...o, value: "ollama:" + o.value })) },
                    { label: "Claude – cloud (text přepisu jde ven)", items: m.anthropic.map((/** @type {SetOption} */ o) => ({ ...o, value: "anthropic:" + o.value, note: "" })) },
                    { label: "OpenAI – cloud (text přepisu jde ven)", items: (m.openai || []).map((/** @type {SetOption} */ o) => ({ ...o, value: "openai:" + o.value, note: "" })) }];
    const current = model.options.length > 1 ? comboValue(model) : "";
    setCombo(model, other, groups, current || (m.default && m.default.model ? `${m.default.provider}:${m.default.model}` : ""));
    showStar();
  };
  loadSummaryModels().then(fill);  // the last known lists at once (the configured model is always there)
  const ask = () => { if (!summaryModels || !summaryModels.loaded) loadSummaryModels(true).then(fill); };
  model.addEventListener("focus", ask); model.addEventListener("mousedown", ask);

  const tabs = document.createElement("div"); tabs.className = "sumTabs"; tabs.id = "sumTabs";
  for (const d of shown) {
    const t = document.createElement("div"); t.className = "sumTab" + (d.file === activeSum ? " active" : "");
    t.draggable = true; t.dataset.file = d.file; t.tabIndex = 0;
    t.title = [PROVIDER_LABEL[d.provider] || "",
               d.created ? "vytvořeno " + d.created.replace("T", " ") : "", "přetažením změníte pořadí"].filter(Boolean).join(" · ");
    const label = document.createElement("span"); label.textContent = d.label;
    t.appendChild(label);
    if (d.main) { const m = document.createElement("span"); m.className = "main"; m.textContent = "hlavní"; t.appendChild(m); }
    if (d.stale) {
      const m = document.createElement("span"); m.className = "staleMark"; m.textContent = "zastaralý";
      m.title = "vznikl před poslední úpravou jmen nebo replik – může uvádět stará jména"; t.appendChild(m);
      t.classList.add("stale");
    }
    const x = document.createElement("button"); x.type = "button"; x.className = "x"; x.textContent = "✕";
    x.title = "zavřít = smazat tento zápis (potvrdíte druhým kliknutím)";
    x.onclick = ev => {
      ev.stopPropagation();
      if (x.dataset.armed) { deleteSummary(d); return; }
      x.dataset.armed = "1"; x.textContent = "smazat?"; t.classList.add("armed");
      const warning = `zápis ${d.label}${d.main ? " (hlavní)" : ""} se smaže i se souborem – potvrďte druhým kliknutím na „smazat?“`;
      setStatus(warning, "busy");
      setTimeout(() => {  // not confirmed: back to ✕, and the question leaves the status line
        if (x.isConnected && x.dataset.armed) { delete x.dataset.armed; x.textContent = "✕"; t.classList.remove("armed"); }
        if (status.textContent === warning) setStatus("");
      }, 4000);
    };
    t.appendChild(x);
    t.onclick = () => { activeSum = d.file; renderDoc(); };
    t.addEventListener("keydown", ev => { if (ev.key === "Enter") { activeSum = d.file; renderDoc(); } });
    t.addEventListener("dragstart", ev => { ev.dataTransfer?.setData("text/plain", d.file); });
    t.addEventListener("dragover", ev => { ev.preventDefault(); t.classList.add("dragOver"); });
    t.addEventListener("dragleave", () => t.classList.remove("dragOver"));
    t.addEventListener("drop", ev => { ev.preventDefault(); t.classList.remove("dragOver"); moveSummary(ev.dataTransfer?.getData("text/plain") || "", d.file); });
    tabs.appendChild(t);
  }
  if (waiting.length) {  // the minutes being written: a tab of their own with the list (and Zastavit)
    const t = document.createElement("div"); t.className = "sumTab queueTab" + (activeSum === QUEUE_TAB ? " active" : "");
    t.tabIndex = 0; t.id = "queueTab";
    t.title = "zápisy této schůzky, které se generují nebo čekají ve frontě – tady je jde zastavit";
    const label = document.createElement("span"); label.textContent = `⏳ ve frontě (${waiting.length})`;
    t.appendChild(label);
    t.onclick = () => { activeSum = QUEUE_TAB; renderDoc(); };
    t.addEventListener("keydown", ev => { if (ev.key === "Enter") { activeSum = QUEUE_TAB; renderDoc(); } });
    tabs.appendChild(t);
  }
  bar.appendChild(tabs);
}

/** put tab `file` in front of tab `before` */
function moveSummary(/** @type {string} */ file, /** @type {string} */ before) {
  if (!review || !file || file === before) return;
  const order = orderedSummaries().map(d => d.file).filter(f => f !== file);
  order.splice(Math.max(0, order.indexOf(before)), 0, file);
  const prefs = sumPrefs(review.stem); prefs.order = order; saveSumPrefs(review.stem, prefs);
  renderSumBar();
}

async function deleteSummary(/** @type {SummaryDoc} */ d) {
  if (!review) return;
  const stem = review.stem;
  try { await api(recUrl(stem, "summaries", d.file), send("DELETE")); }
  catch (e) { setStatus(String(e), "err"); return; }
  if (activeSum === d.file) activeSum = "";
  await loadRecording(stem);  // clears the status line, so write it after
  showSub("summary");
  setStatus(`zápis ${d.label} smazán`, "ok");
}

async function generateSummary(/** @type {string} */ provider, /** @type {string} */ model) {
  if (!review) return;
  if (!["ollama", "anthropic", "openai"].includes(provider) || !model) { setStatus("zadejte službu a model, např. ollama:gemma4:31b, anthropic:claude-opus-5-5 nebo openai:gpt-5", "err"); return; }
  const stem = review.stem;
  /** @type {any} */ let r;
  try { r = await api(recUrl(stem, "summaries"), send("POST", { provider, model })); }
  catch (e) { setStatus(String(e), "err"); return; }
  const file = r.file;
  if (r.jobs) setJobs(r.jobs);  // the new job in the list at once, not only when the server's event comes
  activeSum = QUEUE_TAB; renderDoc();
  setBusy(true);
  setStatus(`zápis ${model} se generuje${provider === "ollama" ? " (lokálně, 1–3 min)" : ` (${PROVIDER_LABEL[provider]}, text přepisu jde do cloudu)`}`, "busy");
  queuedNote(r, `zápis ${model}`);
  let error = "";
  try { error = await waitForJob(r.job); } catch (e) { error = String(e); } finally { setBusy(false); }
  const stopped = /zrušeno/.test((finishedJobs.get(r.job) || { text: "" }).text);
  if (!review || review.stem !== stem) return;  // the user went elsewhere meanwhile
  await loadList(); pick.value = stem; await loadRecording(stem);  // clears the status line, so write it after
  if (!stopped) activeSum = file;  // only now: a render with the old list of minutes would drop an unknown file
  showSub("summary");
  if (stopped) setStatus(`zápis ${model} zastaven`, "ok");
  else if (error) setStatus(`zápis ${model} se nepodařil: ${error}`, "err"); else setStatus(`zápis ${model} hotový`, "ok");
}

// ---- event log: the server says what it did, the page shows the newest line and reloads when needed
/** @type {{n:number,at:string,text:string,level:string,stem:string,reload:boolean,job_end?:boolean}[]} */
let events = [];
let lastSeq = -1;
let wasBusy = false;

function renderEvents() {
  const box = $("events");
  if (box.hidden) return;
  box.innerHTML = events.length
    ? events.slice().reverse().map(e =>
        `<div class="ev ${escapeHtml(e.level)}"><span class="at">${escapeHtml(e.at)}</span>` +
        `<span class="tx">${escapeHtml(e.text)}</span></div>`).join("")
    : '<div class="empty-ev">Zatím se nic nestalo.</div>';
}

async function pollStatus() {
  /** @type {any} */ let s;
  try {
    s = await api("/api/status");
  } catch {
    setOnline(false);
    return;  // the server is gone or busy; the next tick tries again
  }
  setOnline(true);
  events = s.events || [];
  setCapture(s.capture);
  setJobs(s.jobs);
  const fresh = events.filter(e => e.n > lastSeq);
  const first = lastSeq < 0;
  lastSeq = typeof s.seq === "number" ? s.seq : lastSeq;
  const finished = wasBusy && !s.busy;   // a background job ended: what is on the screen is stale
  wasBusy = !!s.busy;
  for (const e of fresh) if (e.job_end && !first) noteFinish(e);
  if (first) { renderEvents(); return; }  // the page just opened: keep the old lines, do not shout them
  if (!fresh.length && !finished) return;
  const mine = finished || fresh.some(e => e.reload && (!e.stem || (review && e.stem === review.stem)));
  // on Lidé the meeting is not shown: it is reloaded when the user switches back (showTab), never into this view
  // (2026-10-09: "Potvrdit" on a person's page put the open meeting's cards under the Lidé tab)
  if (mine && review && !isDirty() && !busy && !peopleMain.hidden) meetingStale = true;
  else if (mine && review && !isDirty() && !busy) {
    const stem = review.stem;
    await loadList(); pick.value = stem; await loadRecording(stem);  // clears the status line, so write it after
  }
  const last = fresh[fresh.length - 1];
  if (last) setStatus(`${last.at} · ${last.text}`, last.level === "err" ? "err" : last.level === "busy" ? "busy" : "ok");
  renderEvents();
}

$("histBtn").addEventListener("click", () => {
  const box = $("events");
  box.hidden = !box.hidden;
  renderEvents();
});
// the history closes with a click anywhere else (or Esc), like a menu
document.addEventListener("click", ev => {
  const box = $("events"), t = /** @type {Node} */ (ev.target);
  if (!box.hidden && !box.contains(t) && !$("histBtn").contains(t)) box.hidden = true;
});
document.addEventListener("keydown", ev => { if (ev.key === "Escape") $("events").hidden = true; });
/** what the capture app does: a red dot + "Nahrávání probíhá · title · od hh:mm" while it records */
let captureWasRecording = false;
function setCapture(/** @type {any} */ c) {
  const badge = $("recBadge");
  const recording = !!(c && c.recording);
  // a recording ended: it appears in the list once its sidecar is written (after the mix), so look twice
  if (captureWasRecording && !recording) for (const ms of [20000, 90000]) window.setTimeout(refreshList, ms);
  captureWasRecording = recording;
  if (!recording) { badge.hidden = true; return; }
  const since = c.started ? String(c.started).slice(11, 16) : "";
  const kind = { onsite: "na místě", playback: "přehrávání", manual: "ruční" }[/** @type {string} */ (c.source)] || "";
  $("recText").textContent = ["Nahrávání probíhá", c.title || c.stem, since ? `od ${since}` : "", kind].filter(Boolean).join(" · ");
  badge.title = `recordingz nahrává${c.stem ? " do " + c.stem : ""}`;
  badge.hidden = false;
}

/** one event from the server (SSE or a poll), in order; replayed ones only fill the history */
async function onEvents(/** @type {any[]} */ fresh, /** @type {boolean} */ busyNow, /** @type {boolean} */ replay) {
  for (const e of fresh) if (!events.some(x => x.n === e.n)) events.push(e);
  events.sort((a, b) => a.n - b.n);
  if (events.length > 200) events = events.slice(-200);
  if (fresh.length) lastSeq = Math.max(lastSeq, ...fresh.map(e => e.n));
  const finished = wasBusy && !busyNow;
  wasBusy = busyNow;
  // the end of a job this page started and waits for: that code reloads and writes the status line itself
  const awaited = !replay && fresh.some(e => e.job_end && typeof e.job === "number" && waitingFor.has(e.job));
  if (!replay) for (const e of fresh) if (e.job_end) noteFinish(e);
  if (replay || awaited) { renderEvents(); return; }
  const mine = finished || fresh.some(e => e.reload && (!e.stem || (review && e.stem === review.stem)));
  // on Lidé the meeting is not shown: it is reloaded when the user switches back (showTab), never into this view
  // (2026-10-09: "Potvrdit" on a person's page put the open meeting's cards under the Lidé tab)
  if (mine && review && !isDirty() && !busy && !peopleMain.hidden) meetingStale = true;
  else if (mine && review && !isDirty() && !busy) {
    const stem = review.stem;
    await loadList(); pick.value = stem; await loadRecording(stem);  // clears the status line, so write it after
  }
  const last = fresh[fresh.length - 1];
  if (last) setStatus(`${last.at} · ${last.text}`, last.level === "err" ? "err" : last.level === "busy" ? "busy" : "ok");
  renderEvents();
}

/** new recordings in the list without touching what is open (selection and unsaved edits stay) */
async function refreshList() {
  try { await loadList(); } catch { /* the server is gone: the offline line says so */ }
}
document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") { refreshList(); refreshDocs(); } });

/** the server stopped answering: say so instead of looking idle (a new server has another address) */
let offlineMisses = 0;
function setOnline(/** @type {boolean} */ ok) {
  offlineMisses = ok ? 0 : offlineMisses + 1;
  const box = $("offline"), wasOff = !box.hidden;
  if (ok) box.hidden = true;
  else if (offlineMisses === 2) { box.hidden = false; callAttention("Spojení se serverem přepisů je přerušené."); }
  if (ok && wasOff) refreshList();
}
$("offlineHide").onclick = () => { $("offline").hidden = true; };

let pollTimer = 0;
function startPolling() {
  if (pollTimer) return;
  pollTimer = window.setInterval(() => { pollStatus().catch(() => {}); }, 5000);
  pollStatus().catch(() => {});
}

/** Server-Sent Events: the browser reconnects by itself and asks for what it missed (Last-Event-ID) */
function startEvents() {
  if (typeof EventSource === "undefined") { startPolling(); return; }
  const es = new EventSource("/api/events");
  let failures = 0;
  es.addEventListener("hello", ev => {
    failures = 0;
    setOnline(true);
    const h = JSON.parse(/** @type {MessageEvent} */ (ev).data);
    wasBusy = !!h.busy;
    setCapture(h.capture);
    setJobs(h.jobs);
    if (pollTimer) { clearInterval(pollTimer); pollTimer = 0; }
  });
  es.addEventListener("capture", ev => setCapture(JSON.parse(/** @type {MessageEvent} */ (ev).data)));
  es.addEventListener("jobs", ev => setJobs(JSON.parse(/** @type {MessageEvent} */ (ev).data)));
  es.addEventListener("log", ev => {
    const e = JSON.parse(/** @type {MessageEvent} */ (ev).data);
    onEvents([e], !!e.busy, !!e.replay).catch(() => {});
  });
  es.onerror = () => {
    failures += 1;
    if (failures >= 3) { es.close(); startPolling(); }  // a proxy or an old server: fall back to polling
  };
}
startEvents();

// another recording asked from outside (the desktop window after a click on "Saved …"): switch to it
window.addEventListener("hashchange", async () => {
  const stem = decodeURIComponent(location.hash.slice(1));
  if (!stem || (review && review.stem === stem)) return;  // our own navigation sets the hash too
  if (isDirty()) { setStatus(`nahrávka ${stem}: nejdřív uložte rozdělanou práci, pak ji vyberte v seznamu`, "busy"); return; }
  await loadList();
  if (![...pick.options].some(o => o.value === stem)) return;
  pick.value = stem;
  if (!settingsBox.hidden) closeSettings();
  showTab("speakers", false);
  await loadRecording(stem);
});

// ---------------------------------------------------------------- setup wizard (first start of the installed suite)

/** The wizard writes the same settings as Nastavení (PUT /api/settings, keys via /api/secrets); the server
 * recommends by the GPU (setup.py). Shown once (POST /api/setup/done), again from Nastavení → Průvodce. */
const wizardBox = /** @type {HTMLElement} */ ($("wizard"));
const wizardMain = /** @type {HTMLElement} */ ($("wizardMain"));
const WIZ_LANGS = [["cs", "čeština"], ["sk", "slovenština"], ["en", "angličtina"], ["de", "němčina"], ["pl", "polština"],
                   ["hu", "maďarština"], ["uk", "ukrajinština"]];
/** @type {any} */ let wiz = null;

async function openWizard() {
  /** @type {any} */ let st;
  try { st = await api("/api/setup"); } catch (e) { setStatus(String(e), "err"); return; }
  const v = st.values;
  const rec = st.recommend || {};
  const langs = /** @type {string[]} */ (v["transcribe.languages"] || []);
  wiz = {
    st, step: 0, hfOk: st.secrets.huggingface !== "missing" ? null : false,
    v: {
      "recordings.out_dir": v["recordings.out_dir"], "user.name": v["user.name"],
      "transcribe.languages": langs.length ? langs : ["cs"], "summarize.language": v["summarize.language"] || "cs",
      "transcribe.provider": rec.local === false && v["transcribe.provider"] === "whisperx" ? "elevenlabs" : v["transcribe.provider"],
      "transcribe.diarize": v["transcribe.diarize"],
      "summarize.enabled": v["summarize.enabled"], "summarize.provider": v["summarize.provider"],
      "summarize.model": v["summarize.model"],
      "voiceprints.enabled": v["voiceprints.enabled"], "calendar.outlook": v["calendar.outlook"],
    },
  };
  wizardBox.hidden = false;
  renderWizard();
}

function closeWizard() { wizardBox.hidden = true; wiz = null; }

const WIZ_STEPS = ["Vítejte", "Přepis a mluvčí", "Zápisy", "Soukromí", "Hotovo"];

function renderWizard() {
  if (!wiz) return;
  const s = wiz.step;
  $("wizardSteps").innerHTML = WIZ_STEPS.map((t, i) =>
    `<span class="${i === s ? "on" : i < s ? "done" : ""}">${i + 1}. ${escapeHtml(t)}</span>`).join("");
  wizardMain.innerHTML = "";
  [wizWelcome, wizTranscribe, wizMinutes, wizPrivacy, wizDone][s]();
  /** @type {HTMLButtonElement} */ ($("wizardBack")).disabled = s === 0;
  $("wizardNext").textContent = s === WIZ_STEPS.length - 1 ? "Uložit a začít" : "Další →";
}

/** a labelled row in the wizard */
function wizRow(/** @type {string} */ label, /** @type {Node|string} */ ctl, /** @type {string=} */ help) {
  const row = document.createElement("div"); row.className = "setRow";
  const l = document.createElement("label"); l.textContent = label; row.appendChild(l);
  const c = document.createElement("div"); c.className = "setCtl";
  if (typeof ctl === "string") c.innerHTML = ctl; else c.appendChild(ctl);
  if (help) { const h = document.createElement("div"); h.className = "help"; h.textContent = help; c.appendChild(h); }
  row.appendChild(c);
  wizardMain.appendChild(row);
  return c;
}

function wizText(/** @type {string} */ key, /** @type {string=} */ placeholder) {
  const i = document.createElement("input"); i.type = "text"; i.value = String(wiz.v[key] ?? ""); i.placeholder = placeholder || "";
  i.oninput = () => { wiz.v[key] = i.value; };
  return i;
}

/** radio choices; the selected one may show more below it (detail) */
function wizChoice(/** @type {string} */ name, /** @type {[string, string, string?][]} */ opts, /** @type {string} */ value,
                   /** @type {(v: string) => void} */ onPick) {
  const box = document.createElement("div"); box.className = "wizChoice";
  for (const [val, label, note] of opts) {
    const l = document.createElement("label"); l.className = "wizOpt" + (val === value ? " on" : "");
    l.innerHTML = `<input type="radio" name="${escapeHtml(name)}" value="${escapeHtml(val)}"${val === value ? " checked" : ""}> ` +
      `<b>${escapeHtml(label)}</b>${note ? `<span class="help">${escapeHtml(note)}</span>` : ""}`;
    /** @type {HTMLInputElement} */ (l.querySelector("input")).onchange = () => { onPick(val); renderWizard(); };
    box.appendChild(l);
  }
  return box;
}

/** a key field for a cloud service: stored right away in the vault (never sent back) */
function wizKey(/** @type {string} */ name, /** @type {string} */ label) {
  const state = wiz.st.secrets[name];
  const c = document.createElement("div");
  if (state && state !== "missing") {
    c.innerHTML = `<span class="ok">✓ klíč ${escapeHtml(label)} je nastavený</span>`;
    return c;
  }
  const i = document.createElement("input"); i.type = "password"; i.placeholder = `klíč ${label}`; i.autocomplete = "off";
  const b = document.createElement("button"); b.type = "button"; b.className = "play"; b.textContent = "Uložit klíč";
  const msg = document.createElement("span"); msg.className = "help";
  b.onclick = async () => {
    try {
      await api(`/api/secrets/${name}`, send("PUT", { value: i.value }));
      wiz.st.secrets[name] = "vault"; renderWizard();
    } catch (e) { msg.textContent = String(e); }
  };
  c.append(i, " ", b, " ", msg);
  return c;
}

function wizWelcome() {
  wizardMain.insertAdjacentHTML("beforeend", `<p class="note">recordingz nahrává hovory v Teams a z nahrávek dělá přepis, rozlišení
    mluvčích a zápis. Pár otázek a je hotovo – všechno jde později změnit v Nastavení.</p>`);
  const folder = wizText("recordings.out_dir");
  const pickBtn = document.createElement("button"); pickBtn.type = "button"; pickBtn.className = "play"; pickBtn.textContent = "Vybrat…";
  pickBtn.onclick = async () => {
    try {
      const r = await api("/api/system/pick-folder", send("POST", { initial: folder.value }));
      if (r.folder) { folder.value = r.folder; wiz.v["recordings.out_dir"] = r.folder; }
    } catch (e) { setStatus(String(e), "err"); }
  };
  const fc = document.createElement("div"); fc.className = "wizInline"; fc.append(folder, pickBtn);
  wizRow("Složka nahrávek", fc, "Sem se ukládají nahrávky, přepisy a zápisy.");
  wizRow("Vaše jméno", wizText("user.name", "Jan Novák"), "Vaše repliky (z mikrofonu) dostanou toto jméno.");
  const lc = document.createElement("div"); lc.className = "wizLangs";
  for (const [code, name] of WIZ_LANGS) {
    const l = document.createElement("label");
    l.innerHTML = `<input type="checkbox" value="${code}"${wiz.v["transcribe.languages"].includes(code) ? " checked" : ""}> ${escapeHtml(name)}`;
    /** @type {HTMLInputElement} */ (l.querySelector("input")).onchange = e => {
      const on = /** @type {HTMLInputElement} */ (e.target).checked;
      const cur = /** @type {string[]} */ (wiz.v["transcribe.languages"]).filter(c => c !== code);
      wiz.v["transcribe.languages"] = on ? [...cur, code] : cur;
    };
    lc.appendChild(l);
  }
  wizRow("Jazyky schůzek", lc, "Přepis pozná jazyk sám, ale jen z těchto (smíšené schůzky cs/sk zvládne po mluvčích).");
  const sl = document.createElement("select");
  sl.innerHTML = WIZ_LANGS.map(([c, n]) => `<option value="${c}"${wiz.v["summarize.language"] === c ? " selected" : ""}>${escapeHtml(n)}</option>`).join("");
  sl.onchange = () => { wiz.v["summarize.language"] = sl.value; };
  wizRow("Jazyk zápisu", sl);
}

/** "~8 min" for seconds of processing */
function wizMins(/** @type {number} */ s) {
  return s < 90 ? "~1 min" : `~${Math.round(s / 60)} min`;
}

/** How long processing takes here, locally and by the fast track, and what to prefer (setup.estimates). */
function wizEstimates() {
  const e = wiz.st.estimates;
  if (!e) return;
  const t = document.createElement("table"); t.className = "wizTimes";
  t.innerHTML = `<tr><th>schůzka</th><th>v tomto počítači</th>${e.minutes_local ? "<th>… se zápisem přes Claude</th>" : ""}<th>⚡ rychle přes cloud</th></tr>` +
    e.rows.map((/** @type {any} */ r) => `<tr><td>${escapeHtml(r.label)}</td><td>${wizMins(r.local)}</td>` +
      (e.minutes_local ? `<td>${wizMins(r.local_cloud_minutes)}</td>` : "") + `<td>${wizMins(r.cloud)}</td></tr>`).join("");
  const c = wizRow("Jak dlouho to trvá", t, `${e.source}. ${e.advice}`);
  c.classList.add("wizTimesCell");
}

function wizTranscribe() {
  const rec = wiz.st.recommend || {};
  wizardMain.insertAdjacentHTML("beforeend", `<p class="note">${escapeHtml(rec.why || "")}</p>`);
  wizEstimates();
  const prov = wiz.v["transcribe.provider"];
  wizRow("Přepis", wizChoice("tprov", [
    ["whisperx", "V tomto počítači (WhisperX)" + (rec.local ? " – doporučeno" : ""),
     "Zvuk neopouští počítač. Model (asi 3 GB) se stáhne při prvním přepisu."],
    ["elevenlabs", "ElevenLabs – cloud" + (rec.local === false ? " – doporučeno" : ""),
     "Přesný přepis i rozlišení mluvčích; zvuk schůzky jde do ElevenLabs. Potřebuje klíč."],
    ["openai", "OpenAI – cloud", "Přepis i rozlišení mluvčích; zvuk jde do OpenAI. Potřebuje klíč."],
  ], prov, v => { wiz.v["transcribe.provider"] = v; }));
  if (prov !== "whisperx") {
    wizRow(`Klíč ${prov === "openai" ? "OpenAI" : "ElevenLabs"}`, wizKey(prov, prov === "openai" ? "OpenAI" : "ElevenLabs"));
    return;
  }
  const repo = String(wiz.st.values["transcribe.diarize_model"] || "");
  wizRow("Rozlišení mluvčích", wizChoice("diar", [
    ["on", "Lokálně (pyannote)", "Kdo kdy mluví, v tomto počítači. Potřebuje účet Hugging Face (zdarma) a přijetí licence modelu."],
    ["off", "Bez rozlišení", "Odliší jen vás (mikrofon) od ostatních; jména se pak doplňují jen z videa oken Teams."],
  ], wiz.v["transcribe.diarize"] ? "on" : "off", v => { wiz.v["transcribe.diarize"] = v === "on"; }));
  if (!wiz.v["transcribe.diarize"]) return;
  const c = document.createElement("div");
  const have = wiz.st.secrets.huggingface !== "missing";
  c.innerHTML = `<ol class="wizSteps">
      <li>Účet na <a href="https://huggingface.co/join" target="_blank">huggingface.co</a> (zdarma).</li>
      <li>Na stránce modelu <a href="https://huggingface.co/${escapeHtml(repo)}" target="_blank">${escapeHtml(repo)}</a> přijměte podmínky.</li>
      <li>Vytvořte token typu Read na <a href="https://huggingface.co/settings/tokens" target="_blank">huggingface.co/settings/tokens</a> a vložte ho sem.</li>
    </ol>`;
  const i = document.createElement("input"); i.type = "password"; i.autocomplete = "off";
  i.placeholder = have ? "token už je nastavený – nový jen při změně" : "hf_…";
  const b = document.createElement("button"); b.type = "button"; b.className = "play"; b.textContent = "Ověřit";
  const msg = document.createElement("div"); msg.className = "help wizHf";
  if (wiz.hfMsg) { msg.textContent = wiz.hfMsg; msg.classList.add(wiz.hfOk ? "ok" : "err"); }
  b.onclick = async () => {
    b.disabled = true; msg.textContent = "ověřuji…"; msg.className = "help wizHf";
    try {
      const r = await api("/api/setup/hf-check", send("POST", { token: i.value.trim() }));
      wiz.hfOk = r.ok; wiz.hfMsg = r.message;
      if (i.value.trim()) wiz.st.secrets.huggingface = "vault";
    } catch (e) { wiz.hfOk = false; wiz.hfMsg = String(e); }
    renderWizard();
  };
  const line = document.createElement("div"); line.className = "wizInline"; line.append(i, b);
  c.append(line, msg);
  wizRow("Hugging Face", c);
}

function wizMinutes() {
  const st = wiz.st;
  const prov = wiz.v["summarize.enabled"] ? wiz.v["summarize.provider"] : "none";
  wizardMain.insertAdjacentHTML("beforeend", `<p class="note">Zápis (shrnutí, rozhodnutí, úkoly) píše jazykový model.
    Lokálně přes Ollamu nic neodchází z počítače; v cloudu jde ven text přepisu, ne zvuk.</p>`);
  wizRow("Zápis", wizChoice("sprov", [
    ["ollama", "V tomto počítači (Ollama)", st.ollama.running
      ? `Ollama běží, modely: ${st.ollama.models.join(", ") || "žádný zatím"}.` : "Ollama tu zatím není – nainstalujte ji z ollama.com, pak vyberte model."],
    ["anthropic", "Claude – cloud", "Nejúplnější zápisy (srovnáno na vašich schůzkách). Potřebuje klíč Anthropic."],
    ["openai", "OpenAI – cloud", "Potřebuje klíč OpenAI."],
    ["none", "Bez zápisů", "Jen přepis; zápis jde vygenerovat později ručně."],
  ], prov, v => {
    wiz.v["summarize.enabled"] = v !== "none";
    if (v !== "none") {
      if (v !== wiz.v["summarize.provider"])
        wiz.v["summarize.model"] = v === "anthropic" ? String(st.values["summarize.cloud_model"] || "")
          : v === "ollama" ? (st.recommend.ollama_model || st.ollama.models[0] || "") : "";
      wiz.v["summarize.provider"] = v;
    }
  }));
  if (prov === "none") return;
  if (prov === "anthropic") wizRow("Klíč Anthropic", wizKey("anthropic", "Claude"));
  if (prov === "openai") wizRow("Klíč OpenAI", wizKey("openai", "OpenAI"));
  const model = wizText("summarize.model", prov === "ollama" ? "gemma4:31b" : prov === "anthropic" ? "claude-opus-5-5" : "název modelu OpenAI");
  const mc = document.createElement("div"); mc.className = "wizInline"; mc.appendChild(model);
  if (prov === "ollama" && st.ollama.running && model.value && !st.ollama.models.includes(model.value)) {
    const pull = document.createElement("button"); pull.type = "button"; pull.className = "play"; pull.textContent = `Stáhnout ${model.value}`;
    pull.title = "Ollama model stáhne ve frontě zpracování (desítky GB); průvodce můžete dokončit hned";
    pull.onclick = async () => {
      try { await api("/api/ollama/pull", send("POST", { model: model.value })); pull.disabled = true; pull.textContent = "stahuje se (průběh dole)"; }
      catch (e) { setStatus(String(e), "err"); }
    };
    mc.appendChild(pull);
  }
  wizRow("Model", mc, prov === "ollama"
    ? (st.recommend.ollama_model ? `Pro vaši kartu změřeno: ${st.recommend.ollama_model}.` : "Pro kartu pod 24 GB nemám změřený model – zvolte některý stažený, nebo cloud.")
    : prov === "anthropic" ? "Např. claude-opus-5-5." : "Seznam modelů je v Nastavení, až bude klíč uložený.");
}

function wizPrivacy() {
  const box = (/** @type {string} */ key, /** @type {string} */ label, /** @type {string} */ help) => {
    const l = document.createElement("label"); l.className = "wizCheck";
    l.innerHTML = `<input type="checkbox"${wiz.v[key] ? " checked" : ""}> ${escapeHtml(label)}`;
    /** @type {HTMLInputElement} */ (l.querySelector("input")).onchange = e => { wiz.v[key] = /** @type {HTMLInputElement} */ (e.target).checked; };
    wizRow("", l, help);
  };
  box("voiceprints.enabled", "Poznávat lidi po hlase",
      "Hlasové otisky kolegů (biometrické údaje) zůstávají jen v tomto počítači; ukládají se, až jméno potvrdíte. Kolegové by o tom měli vědět.");
  if (wiz.st.outlook) box("calendar.outlook", "Brát schůzky z kalendáře Outlooku",
      "Klasický Outlook v tomto počítači: název schůzky a účastníci k nahrávce. Nic neodchází ven.");
}

function wizDone() {
  const v = wiz.v;
  const tName = { whisperx: "v tomto počítači (WhisperX)", elevenlabs: "ElevenLabs (cloud)", openai: "OpenAI (cloud)" }[String(v["transcribe.provider"])];
  const sName = !v["summarize.enabled"] ? "bez zápisů" : `${PROVIDER_LABEL[v["summarize.provider"]] || v["summarize.provider"]}, ${v["summarize.model"] || "model nevybrán"}`;
  const warn = [];
  if (v["transcribe.provider"] === "whisperx" && v["transcribe.diarize"] && wiz.hfOk === false)
    warn.push("Rozlišení mluvčích: token Hugging Face zatím není ověřený – bez něj přepis proběhne, jen bez rozlišení mluvčích.");
  for (const [p, name] of [["elevenlabs", "elevenlabs"], ["openai", "openai"]])
    if (v["transcribe.provider"] === p && wiz.st.secrets[name] === "missing") warn.push(`Přepis: chybí klíč ${p}.`);
  if (v["summarize.enabled"] && v["summarize.provider"] !== "ollama" && wiz.st.secrets[v["summarize.provider"]] === "missing")
    warn.push("Zápis: chybí klíč služby.");
  wizardMain.innerHTML = `<ul class="wizSummary">
      <li>Nahrávky: <b>${escapeHtml(String(v["recordings.out_dir"]))}</b></li>
      <li>Vaše jméno: <b>${escapeHtml(String(v["user.name"] || "–"))}</b>, jazyky: ${escapeHtml(v["transcribe.languages"].map(langName).join(", "))}</li>
      <li>Přepis: <b>${escapeHtml(tName || "")}</b>${v["transcribe.provider"] === "whisperx" ? `, rozlišení mluvčích ${v["transcribe.diarize"] ? "lokálně" : "vypnuté"}` : ""}</li>
      <li>Zápis: <b>${escapeHtml(sName)}</b>, jazyk ${escapeHtml(langName(String(v["summarize.language"])))}</li>
      ${wiz.st.estimates ? `<li>Hodinová schůzka: ${v["transcribe.provider"] === "whisperx"
          ? `${wizMins(v["summarize.enabled"] && v["summarize.provider"] === "ollama" && wiz.st.estimates.minutes_local ? wiz.st.estimates.rows[1].local : wiz.st.estimates.rows[1].local_cloud_minutes)} v tomto počítači`
          : `${wizMins(wiz.st.estimates.rows[1].cloud)} v cloudu`}, ⚡ rychle přes cloud ${wizMins(wiz.st.estimates.rows[1].cloud)}</li>` : ""}
      <li>Hlasové otisky: ${v["voiceprints.enabled"] ? "ano" : "ne"}${wiz.st.outlook ? `, kalendář Outlooku: ${v["calendar.outlook"] ? "ano" : "ne"}` : ""}</li>
    </ul>` + warn.map(w => `<p class="setWarn">⚠ ${escapeHtml(w)}</p>`).join("") +
    `<p class="note">Modely pro přepis se stáhnou při prvním zpracování (pár GB, jednou).</p>`;
}

async function finishWizard() {
  const v = { ...wiz.v };
  const langs = /** @type {string[]} */ (v["transcribe.languages"]);
  /** @type {Record<string, any>} */ const values = { ...v, "transcribe.language": langs.length === 1 ? langs[0] : "auto" };
  if (v["transcribe.provider"] === "whisperx") Object.assign(values, (wiz.st.recommend || {}).values || {});
  try {
    await api("/api/settings", send("PUT", { values }));
    await api("/api/setup/done", send("POST"));
  } catch (e) { setStatus(String(e), "err"); return; }
  closeWizard();
  setStatus("nastavení uloženo – průvodce jde kdykoli znovu otevřít v Nastavení", "ok");
  await loadList();
}

$("wizardNext").onclick = () => {
  if (!wiz) return;
  if (wiz.step === WIZ_STEPS.length - 1) { finishWizard(); return; }
  wiz.step++; renderWizard();
};
$("wizardBack").onclick = () => { if (wiz && wiz.step > 0) { wiz.step--; renderWizard(); } };
$("wizardSkip").onclick = async () => {
  try { await api("/api/setup/done", send("POST")); } catch { /* shown again next time */ }
  closeWizard();
};
$("wizardOpen").onclick = () => { closeSettings(); openWizard(); };

// ---- what is new: once after an install or update, the notes since the version last seen (the server remembers it)
const whatsNew = $("whatsNew");
async function showWhatsNew() {
  /** @type {any} */ let r;
  try { r = await api("/api/release-notes"); } catch { return; /* an older server: nothing to show */ }
  if (!r.unseen.length) return;
  $("whatsNewTitle").textContent = `Co je nového ve verzi ${r.version}`;
  $("whatsNewMain").innerHTML = releaseNotesHtml(r.unseen);
  externalLinks($("whatsNewMain"));
  whatsNew.hidden = false;
}
async function closeWhatsNew() {
  whatsNew.hidden = true;
  try { await api("/api/release-notes/seen", send("POST")); } catch { /* shown again next time */ }
}
$("whatsNewClose").onclick = closeWhatsNew;
$("whatsNewAll").onclick = () => { closeWhatsNew(); openHelp("about"); };
document.addEventListener("keydown", ev => { if (ev.key === "Escape" && !whatsNew.hidden && helpBox.hidden) closeWhatsNew(); });

(async () => {
  const opening = new URLSearchParams(location.search).get("open");
  if (opening === "settings") openSettings();  // the tray's Settings…
  else if (opening === "wizard") openWizard();  // the tray's Setup wizard…
  else api("/api/setup?needed=1").then(st => {
    if (st.needed) {  // a fresh install: the wizard, and nothing "new" to tell
      openWizard();
      api("/api/release-notes/seen", send("POST")).catch(() => {});
    } else showWhatsNew();
  }).catch(() => { /* an older server */ });
  try {
    await loadList();
    if (pick.value) await loadRecording(pick.value);
    else main.innerHTML = '<div class="empty">Žádná nahrávka ve složce nahrávek.</div>';
  } catch (e) { main.innerHTML = `<div class="empty">${escapeHtml(String(e))}</div>`; }
})();
