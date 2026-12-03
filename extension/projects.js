// AI replies: every chat can carry one project label. Default: none. The AI sets labels (set_chat_project);
// the extension has no project editor. Reply jobs = people waiting without a fresh draft, grouped by label.
// Plain script (no import/export): the background script loads it with `import "./projects.js"`, the dashboard as a content script / <script>.
// Storage: chrome.storage.local "chat_projects" = { chats: { chatId: label }, notify: true, drafting: true, watch: true }. Nothing here sends anything.
(() => {
if (globalThis.AIProjects) return;

const KEY = "chat_projects";
const MAX_CHATS = 3000;
const NONE = "none";
const SKIP = "skip"; // never a reply job (personal, family, spam, group chatter); set by the AI or the user

const clip = (v, n) => String(v == null ? "" : v).replace(/[\u0000-\u001f\u007f"<>]/g, " ").replace(/\s+/g, " ").trim().slice(0, n);
// A project label from the AI or the user: short plain text; "", "none", "no project" = no project
function cleanLabel(v) {
  const t = clip(v, 40);
  if (/^skip$/i.test(t)) return SKIP;
  return !t || /^(none|no project|-)$/i.test(t) ? "" : t;
}

function normalize(raw) {
  const s = raw && typeof raw === "object" ? raw : {};
  const chats = {};
  if (s.chats && typeof s.chats === "object") {
    for (const [k, v] of Object.entries(s.chats).slice(-MAX_CHATS)) {
      const l = cleanLabel(v);
      if (typeof k === "string" && k.length <= 120 && l) chats[k] = l;
    }
  }
  // Switches on the AI replies page, both on by default: drafting = the AI may list who is waiting for bulk drafting (get_reply_jobs);
  // watch = live watch and scheduled watch shifts (wait_for_reply_jobs). Off = the extension refuses that request.
  return { chats, notify: s.notify !== false, drafting: s.drafting !== false, watch: s.watch !== false };
}
async function load() {
  try { return normalize((await chrome.storage.local.get(KEY))[KEY]); } catch (_) { return normalize(null); }
}
async function save(s) {
  const n = normalize(s);
  await chrome.storage.local.set({ [KEY]: n });
  return n;
}
// Set one chat's project ("" = back to none). Returns the saved settings.
async function setLabel(chatId, label) {
  const s = await load();
  const l = cleanLabel(label);
  delete s.chats[chatId];   // re-insert at the end: the newest labels survive the size limit
  if (l) s.chats[chatId] = l;
  return save(s);
}

const labelOf = (s, chatId) => s.chats[chatId] || "";
const same = (a, b) => a.toLowerCase() === b.toLowerCase();

const LIVE = new Set(["pending", "inserted", "copied"]);
// The chat already has an answer waiting for the user: a draft not yet replied to, made after their latest message
function hasFreshDraft(drafts, w) {
  const after = w.last || w.since || "";
  return drafts.some((d) => d.chat_id === w.id && LIVE.has(d.status) && !d.actual_reply && String(d.created_at || "") >= after);
}

// Group people waiting by project label ("" = no project), minus chats with a fresh draft.
// only: undefined/null = all; "none" = chats without a project; otherwise one label (case-insensitive)
// opts.includeGroups false: leave out groups unless they carry a real project label
// opts.maxAgeMs: leave out people whose last message is older than this (stale backlog)
// Chats labelled "skip" are never jobs.
function computeJobs(s, waiting, drafts, only, opts = {}) {
  const want = only == null || only === "" ? null : (cleanLabel(only) || NONE);
  const per = new Map();
  const cut = opts.maxAgeMs ? Date.now() - opts.maxAgeMs : null;
  let left = 0;
  for (const w of waiting || []) {
    const label = labelOf(s, w.id);
    if (label === SKIP) { left++; continue; }
    if (opts.includeGroups === false && w.is_group && !label) { left++; continue; }
    if (cut && Date.parse(w.last || w.since || 0) < cut) { left++; continue; }
    if (want && !(want === NONE ? !label : label && same(label, want))) continue;
    const key = label.toLowerCase();
    if (!per.has(key)) per.set(key, { label, jobs: [], drafted: 0 });
    const g = per.get(key);
    if (hasFreshDraft(drafts || [], w)) g.drafted++;
    else g.jobs.push(w);
  }
  // labelled projects first (A–Z), "no project" last
  const groups = [...per.values()].sort((a, b) => (!a.label) - (!b.label) || a.label.localeCompare(b.label));
  // projects in use (one spelling each, case-insensitive): the AI should reuse these names
  const labels = [...new Map(Object.values(s.chats).filter((l) => l !== SKIP).map((l) => [l.toLowerCase(), l])).values()].sort((a, b) => a.localeCompare(b));
  return { groups, labels, left };
}

// Prompts for the AI app. Plain English (the AI answers in the user's language); never start with "/"; no chat content.
const SAFE = " Nothing is sent: save drafts only with save_draft; I check each draft and press send myself.";
function draftPrompt(label) {
  const p = label ? `project "${clip(label, 40)}"` : "";
  return `Draft my WhatsApp replies${p ? " for " + p : ""}. ` +
    `Use the AI for Business Chat Assistant tools: call get_reply_jobs${p ? ` with ${p}` : ""}, read each chat with get_messages, ` +
    `then save one reply draft per chat with save_draft.` + SAFE + ` If a reply needs facts you don't have, list those chats and ask me.`;
}
function watchPrompt() {
  return "Watch my WhatsApp and draft replies as people message me. " +
    "Use the AI for Business Chat Assistant tools: call wait_for_reply_jobs again and again; each time it returns new jobs, " +
    "read each chat with get_messages and save one reply draft with save_draft, then call wait_for_reply_jobs again. " +
    "Keep going until I say stop." + SAFE;
}
// One-click link: Claude Desktop opens claude:// links (a new chat with the prompt filled in; the user presses Enter).
// claude.ai in a browser cannot reach this computer, so it is not offered. Other AI apps: "Copy prompt".
function launchUrl(prompt) { return "claude://claude.ai/new?q=" + encodeURIComponent(prompt); }

globalThis.AIProjects = { KEY, NONE, SKIP, cleanLabel, normalize, load, save, setLabel, labelOf, hasFreshDraft, computeJobs, draftPrompt, watchPrompt, launchUrl };
})();
