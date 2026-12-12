// Offline tests for the router: the real plugin code, fake Pi events and provider replies, no API calls.
// Run inside the Pi container: node router/test.mjs   (needs Node 22.18+ for .ts imports and the typebox package)
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const dir = mkdtempSync(join(tmpdir(), "router-test-"));
process.env.PI_ROUTER_TRACE_DIR = dir;
const base = JSON.parse(readFileSync(new URL("./policy.json", import.meta.url), "utf8"));
// The tests check the routing logic on a fixed pool with known prices and limits, whatever pool policy.json uses.
base.models = { 3: "google/gemini-3.1-pro-preview", 2: "google/gemini-3-flash-preview", 1: "groq/openai/gpt-oss-120b" };
base.pinnedModel = base.models[3];
base.limits = {
  "groq/openai/gpt-oss-120b": { maxPrefixTokens: 7000, requestsPerMinute: 30 },
  "google/gemini-3.1-pro-preview": { requestsPerMinute: 5 }, // free-tier budget, to test the limiter
  "google/gemini-3-flash-preview": { requestsPerMinute: 5 },
};
base.cacheLifetimeMinutes = { google: 5, groq: 120 };
base.cacheMinTokens = { google: 4096, groq: 0 };
base.cacheHitPrior = { google: 0.5, groq: 0.5 };
base.llmEngine = { model: "groq/openai/gpt-oss-120b", timeoutMs: 8000 };
let loads = 0;
async function load(change = {}) { // a fresh copy of the plugin reading a changed policy
  const file = join(dir, `policy${loads}.json`);
  writeFileSync(file, JSON.stringify({ ...base, ...change }));
  process.env.PI_ROUTER_POLICY = file;
  return (await import(`./index.ts?v=${loads++}`)).default;
}
const waits = []; // the rate limiter's waits, run instantly
const realTimeout = globalThis.setTimeout;
globalThis.setTimeout = (f, ms) => (ms > 1000 ? (waits.push(ms), realTimeout(f, 0)) : realTimeout(f, ms));

const PRO = "google/gemini-3.1-pro-preview", FLASH = "google/gemini-3-flash-preview", GROQ = "groq/openai/gpt-oss-120b";
const prices = { // Pi 1.8.0 catalog, $/M tokens
  [PRO]: { input: 2, output: 12, cacheRead: 0.2, cacheWrite: 0, tiers: [{ inputTokensAbove: 200000, input: 4, output: 18, cacheRead: 0.4, cacheWrite: 0 }] },
  [FLASH]: { input: 0.5, output: 3, cacheRead: 0.05, cacheWrite: 0 },
  [GROQ]: { input: 0.33, output: 0.71, cacheRead: 0.17, cacheWrite: 0 },
  "google/gemini-2.5-flash": { input: 0.3, output: 2.5, cacheRead: 0.03, cacheWrite: 0 },
};
let pass = 0, fail = 0;
const ok = (cond, msg) => { console.log(`${cond ? "PASS" : "FAIL"}  ${msg}`); cond ? pass++ : fail++; };
const section = (name) => console.log(`\n# ${name}`);
const traces = (session) => readFileSync(join(dir, "decisions.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l)).filter((r) => r.session === session);

const defaultPlugin = await load();
let sessions = 0;
function session({ plugin = defaultPlugin, keys = true, advisor = null } = {}) {
  const h = {}, commands = {}, setModels = [], id = `s${++sessions}`;
  const model = (key) => { const i = key.indexOf("/"); return { provider: key.slice(0, i), id: key.slice(i + 1), cost: prices[key] }; };
  const ctx = {
    model: model(PRO), cwd: "/tmp",
    modelRegistry: {
      find: (p, m) => model(`${p}/${m}`),
      complete: async () => { // the llm engine's advisor call
        const text = await advisor();
        return { content: [{ type: "text", text }], stopReason: "stop", usage: { input: 300, output: 40, cacheRead: 0, cacheWrite: 0, cost: { total: 0.0002 } } };
      },
    },
    ui: { notify() {}, setStatus() {} },
    sessionManager: { getSessionId: () => id },
    getContextUsage: () => ({ tokens: null }),
  };
  const pi = {
    on: (n, f) => (h[n] = f),
    setModel: async (m) => { if (!keys) return false; setModels.push(`${m.provider}/${m.id}`); ctx.model = m; return true; },
    setThinkingLevel() {}, registerTool() {}, appendUsage() {},
    registerCommand: (n, c) => (commands[n] = c),
    exec: async () => ({ code: 0, stdout: "" }),
  };
  plugin(pi);
  const call = async (prefix = 5000, cachedShare = 0.9, extra = {}) => { // one assistant reply from the current model
    const cached = Math.round(prefix * cachedShare);
    await h.turn_start?.({}, ctx);
    await h.message_end({ message: { role: "assistant", provider: ctx.model.provider, model: ctx.model.id, stopReason: "toolUse",
      usage: { input: prefix - cached, cacheRead: cached, cacheWrite: 0, output: 800, cost: { total: 0.01 } }, ...extra } }, ctx);
  };
  let n = 0;
  const turnEnd = async (toolCalls = [], results = []) =>
    h.turn_end({ turnIndex: n++, message: { content: toolCalls.map((t, i) => ({ type: "toolCall", id: `c${i}`, ...t })) },
      toolResults: results.map((r, i) => ({ toolCallId: `c${i}`, toolName: "bash", ...r })) }, ctx);
  const turn = async (toolCalls, results, prefix) => { await call(prefix); await turnEnd(toolCalls, results); };
  const start = async (prompt) => { await h.session_start({}, ctx); await h.before_agent_start({ prompt }, ctx); };
  const model_ = () => `${ctx.model.provider}/${ctx.model.id}`;
  return { h, ctx, commands, setModels, call, turnEnd, turn, start, model: model_, traces: () => traces(id), id };
}
const read = [{ name: "read", arguments: { path: "README.md" } }];
const pytest = (failed) => [[{ name: "bash", arguments: { command: "python -m pytest -q" } }],
  [{ isError: failed, content: [{ text: failed ? "1 failed, 4 passed" : "5 passed" }] }]];
const editA = [{ name: "edit", arguments: { path: "src/a.py" } }];
async function onGroq() { // easy task: the cheapest tier from the first call; three clean turns at a small prefix
  const t = session();
  await t.start("Fix the typo in README");
  for (let i = 0; i < 3; i++) await t.turn(read);
  return t;
}
const rules = (t) => t.traces().filter((r) => r.rule).map((r) => r.rule);

section("first call: the task is analysed, not a fixed starting model");
{
  const first = async (prompt) => {
    const t = session(); // Pi was started on Pro in every case
    await t.start(prompt); await t.call();
    return { model: t.model(), d: t.traces().find((r) => r.rule) };
  };
  let r = await first("Fix the spelling mistake in README.md");
  ok(r.model === GROQ && r.d.rule === "task_analysis" && r.d.appliedAtThisCall, `easy ticket: the first call already runs on the cheapest tier (${r.model})`);
  r = await first("Refactor the session cache to remove the race condition");
  ok(r.model === PRO && r.d.rule === "task_analysis", "hard ticket: top tier");
  r = await first("Implement the export feature");
  ok(r.model === FLASH && r.d.rule === "task_analysis", "no clear signal: the middle tier, not the starting model");
  r = await first("Fix the typo in services/payments/README.md");
  ok(r.model === PRO && r.d.rule === "floor:payments", "an easy ticket that names payments/ still starts on the top tier");
}

section("step-down and the stay-versus-switch estimate");
{
  const t = session();
  await t.start("Implement the export feature"); // starts on the middle tier
  for (let i = 0; i < 3; i++) await t.turn(read);
  await t.call();
  const d = t.traces().filter((r) => r.rule === "step_down")[0];
  ok(t.model() === GROQ && !!d, `mid-task, after 3 clean turns, it steps down to ${t.model()}`);
  ok(d && d.estimateUsd.horizon[1] < d.estimateUsd.horizon[2], `because 5 calls on Groq, counting the cache rebuild, cost less: $${d?.estimateUsd.horizon[1]} vs $${d?.estimateUsd.horizon[2]} staying`);
  ok(d?.appliedAtThisCall === true && d?.model === GROQ, "the switch is applied at the very next call (appliedAtThisCall, model in the reply)");
}
{
  const t = session();
  await t.start("Refactor the parser"); // hard ticket: top tier
  await t.turn(read); await t.call();
  ok(t.model() === PRO && rules(t).includes("hold_not_ready"), "mid-task, one clean turn is not enough to step down (hold_not_ready)");
}
{ // no cheaper model pays back: keep the model (and its cache), lower only the effort
  const SAME = "google/gemini-3.1-pro-preview-customtools";
  prices[SAME] = prices[PRO]; // same price as Pro: switching only loses the warm cache
  const t = session({ plugin: await load({ models: { 3: PRO, 2: SAME, 1: SAME } }) });
  await t.start("Refactor the parser"); // hard ticket: stays on Pro
  for (let i = 0; i < 3; i++) { await t.call(50000, 0.95); await t.turnEnd(read); }
  await t.call(50000, 0.95);
  const d = t.traces().filter((r) => r.rule).at(-1);
  ok(d?.rule === "effort_only_no_payback" && d.to === PRO && d.effort === "low",
    `when no cheaper tier pays back the cache rebuild it stays, lower effort only (${d?.rule}: stay $${d?.estimateUsd.horizon[3]} vs switch $${d?.estimateUsd.horizon[2]})`);
}

section("floors: payments and auth");
{
  const t = await onGroq();
  ok((await t.h.tool_call({ toolName: "read", input: { path: "services/payments/fees.py" } }, t.ctx)) === undefined, "a read of payments/ is not blocked");
  const r = await t.h.tool_call({ toolName: "edit", input: { path: "services/payments/fees.py", edits: [] } }, t.ctx);
  ok(r?.block === true && t.model() === PRO, `an edit of payments/ on Groq is blocked and the model switched to ${t.model()}`);
  ok(t.traces().some((x) => x.event === "edit_blocked" && x.from === GROQ && x.to === PRO), "the block is logged (edit_blocked)");
  ok((await t.h.tool_call({ toolName: "edit", input: { path: "services/payments/fees.py", edits: [] } }, t.ctx)) === undefined, "the retried edit on Pro runs");
  for (let i = 0; i < 6; i++) await t.turn(read);
  ok(t.model() === PRO, "the floor holds for the rest of the task: 6 more clean turns, still Pro");
}
{
  const t = session();
  await t.start("Rename the helper in auth/session.py");
  ok(t.model() === PRO, "a floor in the task text binds from the first call (auth/)");
  for (let i = 0; i < 4; i++) await t.turn(read);
  ok(t.model() === PRO, "and an easy-looking task under auth/ is never stepped down");
}
{
  const t = session({ keys: false });
  t.ctx.model = { provider: "google", id: "gemini-3-flash-preview", cost: prices[FLASH] };
  await t.h.session_start({}, t.ctx);
  ok((await t.h.tool_call({ toolName: "write", input: { path: "auth/login.py", content: "" } }, t.ctx)) === undefined,
    "with no key for Pro the edit is not blocked (blocking would loop); a switch_failed is logged");
  ok(t.traces().some((x) => x.event === "switch_failed"), "switch_failed logged");
}

section("failing tests, repeated edits, no progress: a second chance before switching");
{
  const t = await onGroq();
  await t.turn(...pytest(true));
  ok(t.model() === GROQ, "a failing test run before any edit reproduces the bug: no switch");
  await t.turn(editA); await t.turn(...pytest(true));
  ok(t.model() === GROQ, "first fix attempt still failing: no switch (second chance)");
  await t.turn(editA); await t.turn(...pytest(true));
  await t.call();
  ok(t.model() === FLASH && rules(t).includes("step_up:tests_still_failing"), `second fix attempt still failing: step up to ${t.model()}`);
  ok(t.traces().some((x) => x.rule === "step_up:tests_still_failing" && x.countersReset), "the counters reset, so Flash is judged on its own results");
  await t.turn(editA); await t.turn(...pytest(true));
  ok(t.model() === FLASH, "Flash's own first failing attempt does not move it again");
}
{
  const t = await onGroq();
  await t.turn([{ name: "bash", arguments: { command: "ls nope" } }], [{ isError: true, content: [{ text: "No such file" }] }]);
  ok(t.model() === GROQ, "one failed command: no switch");
  await t.turn([{ name: "bash", arguments: { command: "cat nope" } }], [{ isError: true, content: [{ text: "No such file" }] }]);
  ok(t.model() === FLASH, "two failed commands in a row: step up (step_up:failed_commands)");
}
{
  const t = await onGroq();
  for (let i = 0; i < 3; i++) await t.turn(editA);
  ok(t.model() === GROQ, "three edits to one file: no switch");
  await t.turn(editA);
  ok(t.model() === FLASH, "a fourth edit to the same file with no passing test: step up (step_up:repeated_edits)");
  const g = await onGroq();
  for (let i = 0; i < 3; i++) await g.turn(editA);
  await g.turn(...pytest(false)); await g.turn(editA);
  ok(g.model() === GROQ, "a passing test run in between resets the edit count: no switch");
}
{
  const t = await onGroq(); // 3 read-only turns so far
  for (let i = 0; i < 6; i++) await t.turn(read);
  ok(t.model() === GROQ, "9 turns with no edit and no passing test: no switch");
  await t.turn(read); await t.call();
  ok(t.model() === FLASH && rules(t).includes("step_up:no_progress"), "the 10th: step up (step_up:no_progress)");
  for (let i = 0; i < 2; i++) await t.turn(read);
  ok(t.model() === FLASH, "and it does not step straight back down (clean turns reset after a step-up)");
}

section("cache: actual provider usage, compaction resets it");
{
  const t = session();
  await t.start("Implement the feature");
  await t.call(5000, 0.3); await t.turnEnd(read); // first call: cold, not counted
  await t.call(5000, 0.3); await t.turnEnd(read); // warm, eligible: the provider served 30% from cache
  await t.call(5000, 0.3);
  const [first, , d] = t.traces().filter((r) => r.rule);
  ok(first.inputs.cacheHitRate.google === base.cacheHitPrior.google, `before any data the prior is used (${first.inputs.cacheHitRate.google})`);
  ok(d.inputs.cacheHitRate.google === 0.3, `after a warm call the observed hit rate is used (${d.inputs.cacheHitRate.google})`);
  const p = prices[d.from], expected = (5000 * (0.3 * p.cacheRead + 0.7 * p.input) + 800 * p.output) / 1e6;
  ok(Math.abs(d.estimateUsd.stay - expected) < 1e-5, `staying is priced at that rate: $${d.estimateUsd.stay} (expected ${expected.toFixed(5)})`);
}
{
  const t = session();
  await t.start("Implement the feature");
  await t.call(2000); await t.turnEnd(); await t.call(2000);
  const d = t.traces().filter((r) => r.at === "turn_end")[0], p = prices[d.from];
  ok(Math.abs(d.estimateUsd.stay - (2000 * p.input + 800 * p.output) / 1e6) < 1e-5, "a prefix under Google's 4,096-token minimum is priced uncached even when warm");
}
{
  const t = session();
  await t.start("Implement the feature");
  for (let i = 0; i < 4; i++) { await t.call(150000, 0.95); await t.turnEnd(read); }
  await t.call(150000, 0.95); await t.turnEnd(read); // the current model is warm now
  t.ctx.getContextUsage = () => ({ tokens: 40000 });
  await t.h.session_compact({ reason: "threshold" }, t.ctx);
  await t.call(40000, 0);
  const d = t.traces().find((x) => x.at === "after_compaction"), c = prices[d?.from];
  ok(t.traces().some((x) => x.event === "compaction"), "compaction is logged");
  ok(d?.inputs.prefixTokens === 40000, "a new decision uses the post-compaction size (40k)");
  ok(c && Math.abs(d.estimateUsd.stay - (40000 * c.input + 800 * c.output) / 1e6) < 1e-5, `and prices the current model cold: $${d?.estimateUsd.stay}`);
}

section("a cold cache is a free moment to switch");
{
  const later = async (t, minutes, fn) => { const realNow = Date.now; Date.now = () => realNow() + minutes * 60_000; try { await fn(); } finally { Date.now = realNow; } };
  const onPro = async (plugin) => { // hard ticket: top tier, warm, one clean turn (not enough to step down normally)
    const t = session(plugin ? { plugin } : {});
    await t.start("Refactor the parser");
    await t.call(20000, 0.9); await t.turnEnd(read);
    return t;
  };
  let t = await onPro();
  await t.h.before_agent_start({ prompt: "Now also handle empty input" }, t.ctx); // next prompt within the cache lifetime
  await t.call(20000, 0.9);
  let d = t.traces().filter((r) => r.rule).at(-1);
  ok(t.model() === PRO && d.inputs.cacheCold === false, `warm cache, one clean turn: it stays (${d.rule})`);

  t = await onPro();
  await later(t, 10, () => t.h.before_agent_start({ prompt: "Now also handle empty input" }, t.ctx)); // 10 minutes idle: Google's 5-minute cache is gone
  await t.call(20000, 0);
  d = t.traces().filter((r) => r.rule).at(-1);
  ok(d.rule === "step_down:cold_cache" && t.model() === FLASH && d.inputs.cacheCold === true,
    `after an idle gap longer than the cache lifetime it steps down at once, no clean turns needed (${d.rule} to ${t.model()})`);
  ok(d.estimateUsd.horizon[2] < d.estimateUsd.horizon[3], `still only because it pays: 5 calls $${d.estimateUsd.horizon[2]} vs $${d.estimateUsd.horizon[3]} staying cold`);

  t = await onPro();
  t.ctx.getContextUsage = () => ({ tokens: 20000 });
  await t.h.session_compact({ reason: "threshold" }, t.ctx);
  await t.call(20000, 0);
  d = t.traces().find((r) => r.at === "after_compaction");
  ok(d?.rule === "step_down:cold_cache" && d.inputs.cacheCold === true, `after a compaction the same rule fires (${d?.rule})`);

  t = session();
  await t.start("Refactor services/payments/fees.py");
  await t.call(20000, 0.9); await t.turnEnd(read);
  await later(t, 10, () => t.h.before_agent_start({ prompt: "Now also handle empty input" }, t.ctx));
  await t.call(20000, 0);
  ok(t.model() === PRO, `a cold cache never moves payments/ work below its floor (${t.traces().filter((r) => r.rule).at(-1).rule})`);

  t = await onPro(await load({ stepDown: { cleanTurnsInRow: 3, whenCacheCold: false } }));
  await later(t, 10, () => t.h.before_agent_start({ prompt: "Now also handle empty input" }, t.ctx));
  await t.call(20000, 0);
  ok(t.model() === PRO, "with stepDown.whenCacheCold off, a cold cache alone does not switch");
}

section("request budget");
{
  const t = session();
  await t.start("Implement the feature");
  const busy = t.model();
  for (let i = 0; i < 5; i++) { await t.h.before_provider_request({ payload: {} }, t.ctx); await t.call(); }
  await t.turnEnd(); await t.call();
  ok(t.model() !== busy && rules(t).some((r) => /model_unavailable/.test(r)), `${busy} out of requests this minute: moved to ${t.model()}`);
  ok(waits.length === 0, "no waiting while another model is free");
  const f = session();
  await f.start("Fix services/payments/fees.py");
  for (let i = 0; i < 5; i++) { await f.h.before_provider_request({ payload: {} }, f.ctx); await f.call(); }
  await f.turnEnd();
  ok(f.model() === PRO, "with a payments floor it stays on Pro even when Pro is out of requests");
  await f.h.before_provider_request({ payload: {} }, f.ctx);
  ok(waits.length === 1 && waits[0] > 50000 && waits[0] <= 60250, `and waits for a slot instead of taking a 429 (${waits[0]} ms, logged as rate_wait)`);
}

section("provider fix: Gemini signature placeholder, only when needed");
{
  const payload = () => ({ contents: [
    { role: "user", parts: [{ text: "go" }] },
    { role: "model", parts: [{ functionCall: { name: "read" } }, { functionCall: { name: "read" } }] },
    { role: "model", parts: [{ functionCall: { name: "edit" }, thoughtSignature: "abcd" }] },
  ] });
  const t = session();
  await t.start("Refactor the parser"); // hard ticket: stays on the starting model, so no switch has happened
  ok((await t.h.before_provider_request({ payload: payload() }, t.ctx)) === undefined, "no switch yet: the request is untouched");
  const g = await onGroq(); // one switch made
  g.ctx.model = { provider: "google", id: "gemini-3-flash-preview", cost: prices[FLASH] };
  const out = await g.h.before_provider_request({ payload: payload() }, g.ctx);
  ok(out?.contents[1].parts[0].thoughtSignature === "skip_thought_signature_validator" && !out.contents[1].parts[1].thoughtSignature,
    "after a switch, on Gemini 3: placeholder on the first call of each unsigned step");
  ok(out?.contents[2].parts[0].thoughtSignature === "abcd", "a real signature is kept");
  ok(g.traces().some((x) => x.event === "provider_fix" && x.steps === 1), "the fix is logged (provider_fix, 1 step)");
  g.ctx.model = { provider: "google", id: "gemini-2.5-flash", cost: prices["google/gemini-2.5-flash"] };
  ok((await g.h.before_provider_request({ payload: payload() }, g.ctx)) === undefined, "Gemini 2.x is untouched");
  g.ctx.model = { provider: "groq", id: "openai/gpt-oss-120b", cost: prices[GROQ] };
  ok((await g.h.before_provider_request({ payload: { messages: [] } }, g.ctx)) === undefined, "Groq is untouched");
  const off = session({ plugin: await load({ providerFixes: { geminiSignaturePlaceholder: false } }) });
  await off.start("Fix the typo in README");
  for (let i = 0; i < 3; i++) await off.turn(read);
  off.ctx.model = { provider: "google", id: "gemini-3-flash-preview", cost: prices[FLASH] };
  ok((await off.h.before_provider_request({ payload: payload() }, off.ctx)) === undefined, "with the fix disabled in policy.json nothing is changed");
}

section("errors: a second chance on the same model, hard errors switch");
{
  const t = await onGroq();
  const fail = (msg) => t.h.message_end({ message: { role: "assistant", provider: t.ctx.model.provider, model: t.ctx.model.id, stopReason: "error",
    errorMessage: msg, usage: { input: 0, cacheRead: 0, cacheWrite: 0, output: 0, cost: { total: 0 } } } }, t.ctx);
  await fail("Failed to parse tool call arguments as JSON");
  const r1 = await t.h.agent_before_settle({ entries: [] }, t.ctx);
  ok(r1?.continue === true && t.model() === GROQ, "a one-off error: continue on the same model");
  ok(r1?.entries?.[0]?.content.includes("Failed to parse"), "the agent is told the last call failed");
  await fail("Failed to parse tool call arguments as JSON");
  const r2 = await t.h.agent_before_settle({ entries: [] }, t.ctx);
  ok(r2?.continue === true && t.model() !== GROQ, `the same error again: move off Groq to ${t.model()}`);
  await fail("x"); ok((await t.h.agent_before_settle({ entries: [] }, t.ctx)) === undefined, "a third recovery is refused (maxPerTask 2)");
  const k = await onGroq();
  await k.h.message_end({ message: { role: "assistant", provider: "groq", model: "openai/gpt-oss-120b", stopReason: "error",
    errorMessage: "401 Invalid API Key", usage: { input: 0, cacheRead: 0, cacheWrite: 0, output: 0 } } }, k.ctx);
  await k.h.agent_before_settle({ entries: [] }, k.ctx);
  ok(k.model() !== GROQ, `a hard error (401) switches at once, to ${k.model()}`);
  const p = session();
  await p.start("x");
  await p.h.message_end({ message: { role: "assistant", provider: "google", model: "gemini-3.1-pro-preview", stopReason: "error", errorMessage: "503", usage: { input: 0, cacheRead: 0, cacheWrite: 0, output: 0 } } }, p.ctx);
  await p.call();
  ok((await p.h.agent_before_settle({ entries: [] }, p.ctx)) === undefined, "an error Pi's own retry already fixed is not recovered again");
  // A daily quota does not come back within the task: the model is avoided for the rest of it, not for 5 minutes.
  const q = await onGroq();
  await q.h.message_end({ message: { role: "assistant", provider: "groq", model: "openai/gpt-oss-120b", stopReason: "error",
    errorMessage: "429 RESOURCE_EXHAUSTED: Quota exceeded for metric GenerateRequestsPerDayPerProjectPerModel-FreeTier", usage: { input: 0, cacheRead: 0, cacheWrite: 0, output: 0 } } }, q.ctx);
  await q.h.agent_before_settle({ entries: [] }, q.ctx);
  const realNow = Date.now;
  Date.now = () => realNow() + 60 * 60_000; // an hour later: a 5-minute cooldown would be long over
  try { for (let i = 0; i < 5; i++) await q.turn(read); } finally { Date.now = realNow; }
  ok(q.model() !== GROQ, `a per-day quota keeps the model out for the rest of the task (still on ${q.model()} an hour later)`);
}

section("list prices from the policy");
{
  const priced = await load({ prices: { [GROQ]: { input: 1, output: 1, cacheRead: 1, cacheWrite: 0 } } });
  const t = session({ plugin: priced });
  await t.start("Fix the typo in README"); // easy: the first call runs on the cheapest tier (Groq)
  await t.call(5000, 0.9); await t.turnEnd(read);
  const d = t.traces().find((r) => r.rule && r.actual);
  ok(d && Math.abs(d.actual.costUsd - 0.0058) < 1e-9 && d.actual.billedUsd === 0.01,
    `a priced model's call is costed at the policy's list price ((5000 + 800) x $1/M = $0.0058), Pi's billed figure kept beside it (${d?.actual.costUsd}, billed ${d?.actual.billedUsd})`);
}

section("llm engine: same policy, falls back to rules");
{
  const llm = await load({ engine: "llm" });
  const a = session({ plugin: llm, advisor: async () => '{"tier":1,"effort":"low","confidence":0.9,"reason":"small doc fix"}' });
  await a.start("Fix the typo in README");
  for (let i = 0; i < 3; i++) await a.turn(read);
  await a.call();
  const d = a.traces().find((r) => r.rule);
  ok(d?.advice.engine === "llm" && d.advice.usage?.costUsd === 0.0002, "advice comes from the advisor model, with its cost logged");
  ok(a.model() === GROQ, "and goes through the same policy (confident tier 1 on the first call: cheapest tier)");
  await a.h.agent_settled({}, a.ctx);
  ok(a.traces().find((r) => r.event === "receipt")?.advisorUsd > 0, "advisor spend is in the receipt");
  const f = session({ plugin: llm, advisor: async () => '{"tier":1,"effort":"low","confidence":0.99,"reason":"easy"}' });
  await f.start("Fix the typo in services/payments/README");
  for (let i = 0; i < 4; i++) await f.turn(read);
  ok(f.model() === PRO, "a confident tier-1 answer cannot break the payments floor");
  const b = session({ plugin: llm, advisor: async () => "I think tier one" });
  await b.start("x"); await b.call();
  ok(b.traces().find((r) => r.rule)?.advice.engine === "llm>rules", "invalid JSON: the rules engine answers (llm>rules)");
  const c = session({ plugin: llm, advisor: async () => { throw new Error("timeout"); } });
  await c.start("x"); await c.call();
  ok(/llm failed \(timeout\)/.test(c.traces().find((r) => r.rule)?.advice.reason), "advisor error: falls back, reason says why");
}

section("/route and /route off");
{
  const t = await onGroq();
  await t.commands.route.handler("", t.ctx);
  await t.commands.route.handler("off", t.ctx);
  ok(t.model() === PRO && t.traces().some((x) => x.event === "route_off"), "/route off pins the configured model and is logged");
  const n = rules(t).length;
  for (let i = 0; i < 4; i++) await t.turn(read);
  ok(t.model() === PRO && rules(t).length === n, "with routing off there are no decisions and no switches");
  ok((await t.h.tool_call({ toolName: "edit", input: { path: "auth/x.py" } }, t.ctx)) === undefined, "and nothing is blocked");
  await t.commands.route.handler("on", t.ctx);
  await t.turn(read); await t.call();
  ok(rules(t).length > n && t.traces().some((x) => x.event === "route_on"), "/route on resumes routing");
  await t.h.agent_settled({}, t.ctx);
  const r = t.traces().find((x) => x.event === "receipt");
  ok(r && r.routedCalls.estimatedUsd > 0 && r.routedCalls.actualUsd > 0, `receipt compares estimated and billed cost of routed calls: ${JSON.stringify(r?.routedCalls)}`);
}

section("a delegated sub-task's child Pi does not route on its own");
{
  // Pi auto-loads the router in the child process too; delegate marks the child with PI_ROUTER_CHILD.
  process.env.PI_ROUTER_CHILD = FLASH;
  const childPlugin = await load();
  delete process.env.PI_ROUTER_CHILD;
  const t = session({ plugin: childPlugin });
  t.ctx.model = { provider: "google", id: "gemini-3-flash-preview", cost: prices[FLASH] };
  await t.start("Fix the typo in README"); // easy text: a routing parent would step down after 3 clean turns
  for (let i = 0; i < 4; i++) await t.turn(read);
  ok(t.setModels.length === 0 && t.model() === FLASH, "the child stays on the model its parent chose, even after clean turns");
  ok(rules(t).length === 0, "the child writes no routing decisions");
  const loaded = t.traces().find((x) => x.event === "loaded");
  ok(loaded?.childOf === FLASH, "the child's loaded record names it as a sub-task child");
  let tools = 0;
  childPlugin({ on() {}, registerTool: () => tools++, registerCommand() {} });
  ok(tools === 0, "a child cannot delegate again");
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
