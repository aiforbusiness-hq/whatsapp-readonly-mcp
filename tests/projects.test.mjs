// AI replies: per-chat project labels (default none, set by the AI), reply jobs, prompts, and the MCP tools
// get_reply_jobs / set_chat_project / wait_for_reply_jobs. Dummy data, in-process.
// Run: node --test tests/projects.test.mjs
import test from "node:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
process.env.WA_READONLY_TEST_DOWN_GRACE_MS = "1500";
import assert from "node:assert/strict";

const store = {};
globalThis.chrome = { storage: { local: {
  get: async (k) => { const r = {}; for (const x of [].concat(k)) if (x in store) r[x] = structuredClone(store[x]); return r; },
  set: async (o) => { Object.assign(store, structuredClone(o)); }
} } };
await import("../extension/projects.js");
const AP = globalThis.AIProjects;
const { TOOLS } = await import("../plugins/aiforbusiness-chat-assistant/server/lib/tools.js");
const tool = (n) => TOOLS.find((t) => t.name === n);

const T0 = "2026-12-01T10:00:00.000Z";
const later = "2026-12-01T11:00:00.000Z";
const earlier = "2026-12-01T09:00:00.000Z";
const w = (id, extra = {}) => ({ id, name: "Person " + id, is_group: false, since: T0, last: T0, waiting_hours: 2, their_last_message: "hello", ...extra });

test("default: no project for any chat, notifications on", async () => {
  const s = await AP.load();
  assert.deepEqual(s.chats, {});
  assert.equal(s.notify, true);
  assert.equal(AP.labelOf(s, "1@c.us"), "");
});

test("labels: cleaned, short, \"none\" clears", async () => {
  assert.equal(AP.cleanLabel("  Sedap   Kitchen "), "Sedap Kitchen");
  assert.equal(AP.cleanLabel("none"), "");
  assert.equal(AP.cleanLabel("No project"), "");
  assert.equal(AP.cleanLabel("a\"b<c>\nd").includes('"'), false);
  assert.equal(AP.cleanLabel("x".repeat(99)).length, 40);
  await AP.setLabel("1@c.us", "Sedap");
  assert.equal(AP.labelOf(await AP.load(), "1@c.us"), "Sedap");
  await AP.setLabel("1@c.us", "none");
  assert.equal(AP.labelOf(await AP.load(), "1@c.us"), "");
});

test("reply jobs: grouped by label, no-project last, fresh drafts left out", () => {
  const s = AP.normalize({ chats: { "2@c.us": "AI Class", "3@c.us": "Sedap", "5@g.us": "sedap" } });
  const waiting = [w("1@c.us"), w("2@c.us"), w("3@c.us"), w("4@c.us"), w("5@g.us", { is_group: true })];
  const drafts = [
    { chat_id: "4@c.us", status: "pending", created_at: later },     // fresh: not a job
    { chat_id: "1@c.us", status: "pending", created_at: earlier },   // older than their message: still a job
    { chat_id: "2@c.us", status: "dismissed", created_at: later }    // dismissed: still a job
  ];
  const r = AP.computeJobs(s, waiting, drafts);
  assert.deepEqual(r.groups.map((g) => g.label), ["AI Class", "Sedap", ""]);
  assert.deepEqual(r.groups[1].jobs.map((j) => j.id), ["3@c.us", "5@g.us"]); // labels match case-insensitively
  assert.deepEqual(r.groups[2].jobs.map((j) => j.id), ["1@c.us"]);
  assert.equal(r.groups[2].drafted, 1);
  assert.equal(r.labels.length, 2);
  assert.equal(r.labels[0], "AI Class");
  assert.equal(r.labels[1].toLowerCase(), "sedap");
  assert.deepEqual(AP.computeJobs(s, waiting, drafts, "none").groups.map((g) => g.label), [""]);
  assert.deepEqual(AP.computeJobs(s, waiting, drafts, "SEDAP").groups.map((g) => g.jobs.length), [2]);
  assert.deepEqual(AP.computeJobs(s, waiting, drafts, "nothing").groups, []);
});

test("prompts: plain instructions, no chat content, never start with /", () => {
  for (const t of [AP.draftPrompt(""), AP.draftPrompt("Sedap"), AP.watchPrompt()]) {
    assert.ok(!t.startsWith("/"));
    assert.ok(!t.includes("\n"));
    assert.ok(/Nothing is sent/.test(t));
  }
  assert.ok(AP.draftPrompt("Sedap").includes('get_reply_jobs with project "Sedap"'));
  assert.ok(AP.watchPrompt().includes("wait_for_reply_jobs"));
  const url = AP.launchUrl(AP.draftPrompt(""));
  assert.ok(url.startsWith("claude://claude.ai/new?q="));
  assert.equal(decodeURIComponent(url.split("?q=")[1]), AP.draftPrompt(""));
});

test("MCP tools: no send tool; get_reply_jobs and wait are read-only; set_chat_project is the only new write", () => {
  assert.ok(!TOOLS.some((t) => /send/i.test(t.name)));
  assert.notEqual(tool("get_reply_jobs").readOnly, false);
  assert.notEqual(tool("wait_for_reply_jobs").readOnly, false);
  assert.equal(tool("set_chat_project").readOnly, false);
});

test("get_reply_jobs / set_chat_project pass their arguments and explain an old extension", async () => {
  let seen = null;
  const fake = { request: async (op, p) => { seen = { op, p }; return { ok: true, groups: [] }; } };
  await tool("get_reply_jobs").run(fake, { project: "Shop", limit: 99 });
  assert.deepEqual(seen, { op: "reply_jobs", p: { project: "Shop", limit: 50, include_groups: true } });
  await tool("set_chat_project").run(fake, { chat: "Ali", project: "Sedap" });
  assert.deepEqual(seen, { op: "set_chat_project", p: { chat: "Ali", project: "Sedap" } });
  const old = { request: async () => ({ ok: false, code: "OP_NOT_ALLOWED" }) };
  assert.equal((await tool("get_reply_jobs").run(old, {})).code, "UPDATE_NEEDED");
  assert.equal((await tool("wait_for_reply_jobs").run(old, {})).code, "UPDATE_NEEDED");
});

test("skip label, groups filter and age filter leave chats out", () => {
  const s = AP.normalize({ chats: { "1@c.us": "skip", "3@g.us": "Sedap" } });
  const old = new Date(Date.now() - 48 * 3600000).toISOString();
  const now = new Date().toISOString();
  const waiting = [w("1@c.us", { last: now }), w("2@g.us", { is_group: true, last: now }), w("3@g.us", { is_group: true, last: now }), w("4@c.us", { last: old }), w("5@c.us", { last: now })];
  const all = AP.computeJobs(s, waiting, []);
  assert.deepEqual(all.groups.flatMap((g) => g.jobs.map((j) => j.id)).sort(), ["2@g.us", "3@g.us", "4@c.us", "5@c.us"]); // skip always out
  assert.equal(all.left, 1);
  const lean = AP.computeJobs(s, waiting, [], null, { includeGroups: false, maxAgeMs: 24 * 3600000 });
  assert.deepEqual(lean.groups.flatMap((g) => g.jobs.map((j) => j.id)).sort(), ["3@g.us", "5@c.us"]); // labelled group stays
  assert.equal(lean.left, 3);
  assert.equal(AP.cleanLabel("SKIP"), "skip");
  assert.ok(!all.labels.includes("skip"));
});

test("wait_for_reply_jobs: recent messages inline, one watcher at a time, quick stop when WhatsApp is down", async () => {
  const dir = mkdtempSync(join(tmpdir(), "watch-"));
  const groups = [{ project: null, jobs: [{ chat_id: "9@c.us", name: "Z", last_message_at: T0, their_last_message: "hi" }] }]; // T0 is long past: no typing delay
  const calls = [];
  const req = async (op, p) => { calls.push(op); return op === "get_messages" ? { ok: true, messages: [{ from_me: false, time: T0, text: "hi there", type: "chat" }] } : { ok: true, groups, projects_in_use: ["Sedap"] }; };
  const a = { dataDir: dir, seenJobs: new Map(), request: req };
  const b = { dataDir: dir, seenJobs: new Map(), request: req };
  const wait = tool("wait_for_reply_jobs");
  const r1 = await wait.run(a, { wait_seconds: 5 });
  assert.equal(r1.new_jobs[0].recent[0].text, "hi there");
  assert.equal(r1.new_jobs[0].their_last_message, undefined);
  assert.deepEqual(r1.projects_in_use, ["Sedap"]);
  assert.deepEqual(calls.slice(0, 2), ["reply_jobs", "get_messages"]);
  const n = calls.length;
  const r2 = await wait.run(b, { wait_seconds: 5 }); // a holds the watch
  assert.equal(r2.another_watch, true);
  assert.equal(r2.stop, true);
  assert.equal(calls.length, n); // stopped without asking the extension
  const over = await wait.run(a, { stop_at: new Date(Date.now() - 1000).toISOString() }); // a ends its shift: lease released
  assert.equal(over.shift_over, true);
  const r3 = await wait.run(b, { wait_seconds: 5 });
  assert.notEqual(r3.another_watch, true);
  // a lock left by a server that has quit (pid gone) does not block
  const { writeFileSync: wf } = await import("node:fs");
  wf(join(dir, "watch-lease.json"), JSON.stringify({ holder: "999999-dead", until: Date.now() + 300000 }));
  const c = { dataDir: dir, seenJobs: new Map(), request: req };
  const r5 = await wait.run(c, { wait_seconds: 5 });
  assert.notEqual(r5.another_watch, true);
  const down = { dataDir: mkdtempSync(join(tmpdir(), "watch-")), seenJobs: new Map(), request: async () => ({ ok: false, code: "EXTENSION_NOT_CONNECTED" }) };
  const t = Date.now();
  const r4 = await wait.run(down, { wait_seconds: 280 });
  assert.equal(r4.code, "EXTENSION_NOT_CONNECTED");
  assert.equal(r4.stop, true);
  assert.ok(Date.now() - t < 10000);
});

test("wait_for_reply_jobs: waits until a person stops typing; looks back further after time away", async () => {
  const { writeFileSync } = await import("node:fs");
  const dir = mkdtempSync(join(tmpdir(), "watch-"));
  writeFileSync(join(dir, "watch-state.json"), JSON.stringify({ last_seen: new Date(Date.now() - 72 * 3600000).toISOString() }));
  let params = null;
  const justNow = new Date().toISOString();
  const br = { dataDir: dir, seenJobs: new Map(), request: async (op, p) => { if (op === "reply_jobs") params = p; return op === "get_messages" ? { ok: true, messages: [] } : { ok: true, groups: [{ project: null, jobs: [{ chat_id: "7@c.us", name: "Typing", last_message_at: justNow }] }] }; } };
  const wait = tool("wait_for_reply_jobs");
  const r = await wait.run(br, { wait_seconds: 5 });
  assert.deepEqual(r.new_jobs, []); // wrote seconds ago: not handed out yet
  assert.ok(params.max_age_hours >= 72 && params.max_age_hours <= 75, String(params.max_age_hours)); // 3 days away: looks back 3 days
  const r2 = await wait.run(br, { wait_seconds: 5, settle_seconds: 0 });
  assert.equal(r2.new_jobs.length, 1);
  assert.ok(params.max_age_hours >= 72); // still working through the same backlog
  // 3 hours later, watched all along: back to 24 h (does not keep growing)
  const { readFileSync } = await import("node:fs");
  const st = JSON.parse(readFileSync(join(dir, "watch-state.json"), "utf8"));
  st.cutoff_set = new Date(Date.now() - 3 * 3600000).toISOString();
  writeFileSync(join(dir, "watch-state.json"), JSON.stringify(st));
  await wait.run(br, { wait_seconds: 5 });
  assert.equal(params.max_age_hours, 24);
});

test("wait_for_reply_jobs: first call returns who is waiting, then only new ones; empty when nothing new", async () => {
  let groups = [{ project: null, jobs: [{ chat_id: "1@c.us", name: "A", last_message_at: T0 }] }];
  const calls = [];
  const fake = { seenJobs: new Map(), request: async (op, p) => { calls.push({ op, p }); return { ok: true, groups }; } };
  const wait = tool("wait_for_reply_jobs");
  const a = await wait.run(fake, { wait_seconds: 5 });
  assert.deepEqual(a.new_jobs.map((j) => j.chat_id), ["1@c.us"]);
  assert.equal(calls[0].p.quiet, true);
  const b = await wait.run(fake, { wait_seconds: 5 });
  assert.deepEqual(b.new_jobs, []);
  assert.match(b.next_step, /again/);
  groups = [{ project: "Sedap", jobs: [{ chat_id: "1@c.us", name: "A", last_message_at: later }, { chat_id: "2@c.us", name: "B", last_message_at: T0 }] }];
  const c = await wait.run(fake, { wait_seconds: 5 });
  assert.deepEqual(c.new_jobs.map((j) => [j.chat_id, j.project]), [["1@c.us", "Sedap"], ["2@c.us", "Sedap"]]);
  // shift end: never waits past stop_at; once reached, says shift_over without asking the extension
  const past = await wait.run(fake, { stop_at: new Date(Date.now() - 1000).toISOString() });
  assert.equal(past.shift_over, true);
  const n = calls.length;
  const t = Date.now();
  const soon = await wait.run(fake, { wait_seconds: 280, stop_at: new Date(Date.now() + 6000).toISOString() });
  assert.ok(Date.now() - t < 8000);
  assert.equal(soon.shift_over, true);
  assert.ok(calls.length > n);
  const down = { seenJobs: new Map(), request: async () => ({ ok: false, code: "WA_TAB_NOT_OPEN" }) };
  assert.equal((await wait.run(down, { wait_seconds: 5 })).code, "WA_TAB_NOT_OPEN");
});

test("switches: drafting and watch are on by default; when the user turns one off the watch stops at once", async () => {
  assert.deepEqual([AP.normalize(null).drafting, AP.normalize(null).watch], [true, true]);
  assert.equal(AP.normalize({ watch: false }).watch, false);
  for (const code of ["WATCH_OFF", "DRAFTING_OFF"]) {
    const br = { seenJobs: new Map(), request: async () => ({ ok: false, code, reason: "off" }) };
    const t = Date.now();
    const r = await tool("wait_for_reply_jobs").run(br, { wait_seconds: 60 });
    assert.equal(r.stop, true);
    assert.equal(r.code, code);
    assert.ok(Date.now() - t < 3000);
  }
});

test("every extension script parses (a broken quote in one file breaks the whole page)", async () => {
  const { execFileSync } = await import("node:child_process");
  const { readdirSync } = await import("node:fs");
  const { fileURLToPath } = await import("node:url");
  const dir = fileURLToPath(new URL("../extension/", import.meta.url));
  for (const f of readdirSync(dir).filter((x) => x.endsWith(".js"))) execFileSync(process.execPath, ["--check", dir + f], { stdio: "pipe" });
});
