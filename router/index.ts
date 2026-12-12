// Pi router extension: load with `pi -e ./router/index.ts`.
// Level 1: picks model and effort before every LLM call. Level 2: the `delegate` tool runs a sub-task in a fresh Pi process.
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { spawn } from "node:child_process";
import { appendFileSync, mkdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { LLM_PROMPT, llm, rules, type Advice, type Effort, type Signals, type Tier } from "./engines.ts";
import { decide, type Policy } from "./policy.ts";

const here = dirname(fileURLToPath(import.meta.url));
const policy: Policy = JSON.parse(readFileSync(process.env.PI_ROUTER_POLICY ?? join(here, "policy.json"), "utf8"));
const traceDir = process.env.PI_ROUTER_TRACE_DIR ?? join(homedir(), ".pi", "router");
mkdirSync(traceDir, { recursive: true });
const trace = (rec: object) => appendFileSync(join(traceDir, "decisions.jsonl"), JSON.stringify({ ts: new Date().toISOString(), ...rec }) + "\n");

type Rates = { input: number; output: number; cacheRead: number; cacheWrite: number };
type Cost = Rates & { tiers?: (Rates & { inputTokensAbove: number })[] };
type Usage = { input: number; output: number; cacheRead: number; cacheWrite: number; cost?: { total: number } };

// USD for one call: `hit` is the share of the prefix expected from cache; the rest is sent fresh
// (billed at the cache-write price if the provider charges one).
// USD for one reported call at the price the policy names for the model (list price), else Pi's own figure.
function listUsd(key: string, u: Usage): number {
  const r = policy.prices?.[key];
  if (!r || !u) return u?.cost?.total ?? 0;
  const prefix = u.input + u.cacheRead + u.cacheWrite;
  const t = (r.tiers ?? []).filter((x) => prefix > x.inputTokensAbove).pop() ?? r;
  return (u.input * t.input + u.cacheRead * t.cacheRead + u.cacheWrite * t.cacheWrite + u.output * t.output) / 1e6;
}

function callCost(c: Cost, prefix: number, hit: number, out: number): number {
  const r = (c.tiers ?? []).filter((t) => prefix > t.inputTokensAbove).pop() ?? c;
  const fresh = r.cacheWrite > 0 ? r.cacheWrite : r.input;
  return (prefix * (hit * r.cacheRead + (1 - hit) * fresh) + out * r.output) / 1e6;
}

// Highest floor whose folder name appears as a path segment in the text, e.g. "services/payments" or "auth/login.py".
function floorIn(text: string): { tier: Tier; rule: string } | null {
  let hit: { tier: Tier; rule: string } | null = null;
  for (const f of policy.floors)
    if (new RegExp(`(^|[\\s/"'=])${f.pathSegment}(/|$|[\\s"'])`, "m").test(text) && (!hit || f.minTier > hit.tier))
      hit = { tier: f.minTier, rule: `floor:${f.pathSegment}` };
  return hit;
}

const effortFor = (t: Tier): Effort => (t === 3 ? "high" : t === 2 ? "medium" : "low");
const TEST_CMD = /\b(pytest|py\.test|unittest|tox|nox|jest|vitest|mocha|rspec|phpunit|go test|cargo test|mvn test|gradle test|make test|(npm|yarn|pnpm)( run)? test)\b/;
const TEST_FAIL = /\b\d+ (failed|failures?|errors?)\b|^FAILED |AssertionError|^FAIL\b/m;
// Errors that will not go away by asking the same model again.
const HARD_ERROR = /\b(401|402|403|404|429)\b|invalid.?api.?key|permission|not found|quota|RESOURCE_EXHAUSTED|no longer available|subscription|billing/i;
const geminiMajor = (id: string) => Number(/gemini-(\d+)/.exec(id)?.[1] ?? 0);

// Set by `delegate` on the child Pi it starts. Pi auto-loads extensions from ~/.pi/agent/extensions/ in the child too, so without
// this the child's own router would start unpinned with no floor and could route the sub-task below the parent's floor or pin.
const childOf = process.env.PI_ROUTER_CHILD;

export default function (pi: ExtensionAPI) {
  let on = !childOf; // a sub-task's child stays on the model its parent chose
  let tier: Tier = 3;
  let switches = 0;
  const s: Signals = { turn: 0, taskText: "", failedCommandsInRow: 0, failingTestRunsAfterEdit: 0, editsToOneFile: 0, turnsWithoutProgress: 0, cleanTurnsInRow: 0, prefixTokens: 0 };
  const editsSinceGreen = new Map<string, number>(); // edits per file since the last passing test run
  let editedSinceTestRun = false;
  const lastCallAt = new Map<string, number>(); // model key -> ms of its last completed call (cleared by compaction)
  const calledOnce = new Set<string>(); // models that have served a call in this session
  const cacheSeen = new Map<string, { eligible: number; cached: number }>(); // provider -> tokens on calls that could hit the cache
  let floor: Tier = 1, floorRule: string | null = null;
  let spent = 0, advisorUsd = 0, turnStartedAt = 0, lastLatencyS = 0, lastOutput = 1000;
  let estimated = 0, actual = 0; // the routed calls' estimated and billed cost, to check the estimator
  let pending: any = null; // decision waiting for the usage of the call it routed
  const calls: { model: string; input: number; cacheRead: number; cacheWrite: number; output: number }[] = [];
  const recent: string[] = [];

  const find = (key: string, ctx: any) => {
    const i = key.indexOf("/");
    return ctx.modelRegistry.find(key.slice(0, i), key.slice(i + 1));
  };
  const keyOf = (m: any) => `${m.provider}/${m.id}`;
  const providerOf = (key: string) => key.split("/")[0];
  const cacheable = (key: string, prefix = s.prefixTokens) => prefix >= (policy.cacheMinTokens[providerOf(key)] ?? 0);
  const warm = (key: string, prefix = s.prefixTokens) => {
    const t = lastCallAt.get(key);
    return t !== undefined && Date.now() - t < (policy.cacheLifetimeMinutes[providerOf(key)] ?? 0) * 60_000 && cacheable(key, prefix);
  };
  // Share of the prefix the provider actually served from cache on calls that could hit it; the policy prior until there is data.
  const hitRate = (provider: string) => {
    const o = cacheSeen.get(provider);
    return o && o.eligible > 0 ? o.cached / o.eligible : policy.cacheHitPrior[provider] ?? 0;
  };
  const sent = new Map<string, number[]>(); // model key -> request times in the last minute
  const sentLastMinute = (key: string) => {
    const now = Date.now(), times = (sent.get(key) ?? []).filter((t) => now - t < 60_000);
    sent.set(key, times);
    return times;
  };
  const failedUntil = new Map<string, number>(); // model key -> ms until which a model that errored is avoided
  const errorsInRow = new Map<string, number>();
  const hasBudget = (key: string) => sentLastMinute(key).length < (policy.limits[key]?.requestsPerMinute ?? Infinity)
    && Date.now() >= (failedUntil.get(key) ?? 0);
  let lastError: { model: string; message: string; avoided: boolean } | null = null, recoveries = 0, lastStop: string | null = null;
  const raiseFloor = (text: string) => {
    const f = floorIn(text);
    if (f && f.tier > floor) { floor = f.tier; floorRule = f.rule; }
  };
  const record = (key: string, u: Usage) => {
    spent += listUsd(key, u);
    calls.push({ model: key, input: u.input, cacheRead: u.cacheRead, cacheWrite: u.cacheWrite, output: u.output });
  };

  // The llm engine's advisor call: a cheap model, its own request budget, a timeout, and its cost counted in the task's spend.
  async function askAdvisor(ctx: any, prompt: string) {
    const key = policy.llmEngine.model, model = find(key, ctx);
    if (!model || !hasBudget(key)) throw new Error(`advisor ${key} unavailable`);
    sentLastMinute(key).push(Date.now());
    const r: any = await ctx.modelRegistry.complete(model,
      { systemPrompt: LLM_PROMPT, messages: [{ role: "user", content: [{ type: "text", text: prompt }], timestamp: Date.now() }] },
      { signal: AbortSignal.timeout(policy.llmEngine.timeoutMs) });
    const costUsd = r.usage ? listUsd(key, r.usage) : 0;
    spent += costUsd; advisorUsd += costUsd;
    if (r.usage) pi.appendUsage({ kind: "router-advisor", provider: model.provider, model: model.id, usage: r.usage, note: "router llm engine" } as any);
    if (r.stopReason === "error" || r.stopReason === "aborted") throw new Error(r.errorMessage ?? r.stopReason);
    return { text: r.content.filter((c: any) => c.type === "text").map((c: any) => c.text).join(""), costUsd, model: key };
  }

  async function route(ctx: any, at: string) {
    if (!on) return;
    if (pending) trace({ ...pending, superseded: true });
    const advice: Advice = policy.engine === "llm" ? await llm(s, (p) => askAdvisor(ctx, p)) : rules(s);
    const key = (t: Tier) => policy.models[t];
    const cost = (t: Tier) => (policy.prices?.[key(t)] ?? find(key(t), ctx).cost) as Cost;
    const nextCall = (t: Tier) => callCost(cost(t), s.prefixTokens, warm(key(t)) ? hitRate(providerOf(key(t))) : 0, lastOutput);
    const horizon = (t: Tier) => nextCall(t) + (policy.noSwitch.paybackCalls - 1)
      * callCost(cost(t), s.prefixTokens, cacheable(key(t)) ? hitRate(providerOf(key(t))) : 0, lastOutput);
    const fits = (t: Tier) => s.prefixTokens <= (policy.limits[key(t)]?.maxPrefixTokens ?? Infinity) && hasBudget(key(t));
    // The current model's cache is cold: it served earlier calls, but its last one is older than the cache lifetime, or a compaction reset it.
    const since = lastCallAt.get(key(tier));
    const cacheCold = s.turn > 0 && calledOnce.has(key(tier))
      && (since === undefined || Date.now() - since >= (policy.cacheLifetimeMinutes[providerOf(key(tier))] ?? 0) * 60_000);
    const d = decide(policy, advice, s, { current: tier, floor, floorRule, spentUsd: spent, lastLatencyS, cacheCold, fits, horizon });
    const prev = tier, from = key(tier), to = key(d.tier);
    if (to !== keyOf(ctx.model) && !(await pi.setModel(find(to, ctx)))) {
      ctx.ui.notify(`router: no API key for ${to}, staying on ${keyOf(ctx.model)}`, "warning");
      trace({ event: "switch_failed", session: ctx.sessionManager.getSessionId(), to, reason: "no API key" });
      return;
    }
    pi.setThinkingLevel(d.effort);
    if (d.tier !== tier) switches++;
    tier = d.tier;
    const r5 = (n: number) => +n.toFixed(5);
    pending = {
      session: ctx.sessionManager.getSessionId(), turn: s.turn, at, policyVersion: policy.version,
      inputs: { ...s, taskText: undefined, floor, spentUsd: r5(spent), lastLatencyS, cacheCold,
        cacheHitRate: Object.fromEntries(Object.keys(policy.cacheMinTokens).map((p) => [p, r5(hitRate(p))])) },
      advice, rule: d.rule, from, to, effort: d.effort,
      estimateUsd: { stay: r5(nextCall(prev)), switch: r5(nextCall(d.tier)),
        horizon: Object.fromEntries(([1, 2, 3] as Tier[]).map((t) => [t, r5(horizon(t))])) },
    };
    // A step-up gives the stronger model a fresh start: it is judged on its own failures, not on the ones that moved it here.
    if (d.rule.startsWith("step_up")) {
      s.failedCommandsInRow = s.failingTestRunsAfterEdit = s.turnsWithoutProgress = s.editsToOneFile = s.cleanTurnsInRow = 0;
      editsSinceGreen.clear();
      pending.countersReset = true;
    }
    const line = `turn ${s.turn}: ${from === to ? `stayed on ${to}` : `${from} -> ${to}`}, effort ${d.effort} (${d.rule}; ${advice.engine} said tier ${advice.tier}: ${advice.reason})`;
    recent.push(line);
    if (recent.length > 5) recent.shift();
    ctx.ui.setStatus("router", `router: ${to.split("/").pop()} · ${d.effort} · ${d.rule}`);
  }

  pi.on("session_start", async (_e, ctx) => {
    const t = Object.keys(policy.models).find((k) => ctx.model && policy.models[k] === keyOf(ctx.model));
    tier = Number(t ?? 3) as Tier;
    trace({ event: "loaded", session: ctx.sessionManager.getSessionId(), policyVersion: policy.version, engine: policy.engine, model: ctx.model ? keyOf(ctx.model) : null, cwd: ctx.cwd,
      ...(childOf ? { childOf, routing: "off (sub-task child)" } : {}) });
  });

  pi.on("before_agent_start", async (event: any, ctx) => {
    if (!s.taskText) { s.taskText = String(event.prompt ?? ""); raiseFloor(s.taskText); }
    await route(ctx, "first_call");
  });

  pi.on("turn_start", async () => { turnStartedAt = Date.now(); });

  pi.on("message_end", async (event: any) => {
    const m = event.message;
    if (m.role !== "assistant" || !m.usage) return;
    const u: Usage = m.usage, key = `${m.provider}/${m.model}`, prefix = u.input + u.cacheRead + u.cacheWrite;
    if (prefix > 0 && warm(key, prefix)) { // this call could have hit the cache: count what the provider actually served from it
      const o = cacheSeen.get(m.provider) ?? { eligible: 0, cached: 0 };
      o.eligible += prefix; o.cached += u.cacheRead;
      cacheSeen.set(m.provider, o);
    }
    lastCallAt.set(key, Date.now());
    calledOnce.add(key);
    lastLatencyS = (Date.now() - turnStartedAt) / 1000;
    lastOutput = u.output || lastOutput;
    if (prefix > 0) s.prefixTokens = prefix;
    record(key, u);
    lastStop = m.stopReason;
    if (m.stopReason === "error") {
      // One-off errors (a malformed tool call, a 5xx Pi gave up on) get one more try on the same model; hard errors or a second one in a row move off it.
      const message = String(m.errorMessage ?? "error").slice(0, 300), n = (errorsInRow.get(key) ?? 0) + 1;
      errorsInRow.set(key, n);
      const avoided = HARD_ERROR.test(message) || n >= 2;
      // A daily quota or a missing subscription will not come back within this task: avoid the model for the rest of it.
      if (avoided) failedUntil.set(key, /per.?day|PerDay|daily|\b402\b|subscription|billing/i.test(message) ? Infinity : Date.now() + policy.recovery.cooldownMinutes * 60_000);
      lastError = { model: key, message, avoided };
    } else {
      lastError = null; // a later call succeeded (for example Pi's own retry): nothing to recover
      errorsInRow.delete(key);
    }
    if (pending) {
      if (m.stopReason !== "error") { estimated += pending.estimateUsd.switch; actual += listUsd(key, u); }
      trace({ ...pending, model: key, appliedAtThisCall: key === pending.to, stopReason: m.stopReason,
        actual: { input: u.input, cacheRead: u.cacheRead, cacheWrite: u.cacheWrite, output: u.output, costUsd: listUsd(key, u), billedUsd: u.cost?.total ?? 0, latencyS: lastLatencyS } });
      pending = null;
    }
  });

  pi.on("turn_end", async (event: any, ctx) => {
    let failed = false, edited = false, testsFailed = false, testsPassed = false;
    const commands = new Map<string, string>();
    for (const b of event.message?.content ?? []) {
      if (b.type !== "toolCall") continue;
      raiseFloor(JSON.stringify(b.arguments ?? {}));
      if (b.name === "bash") commands.set(b.id, String(b.arguments?.command ?? ""));
      const path = (b.arguments as any)?.path;
      if ((b.name === "edit" || b.name === "write") && path) { editsSinceGreen.set(path, (editsSinceGreen.get(path) ?? 0) + 1); edited = editedSinceTestRun = true; }
    }
    for (const r of event.toolResults ?? []) {
      const text = (r.content ?? []).map((c: any) => c.text ?? "").join("\n");
      const isTest = r.toolName === "bash" && TEST_CMD.test(commands.get(r.toolCallId) ?? "");
      if (isTest) (r.isError || TEST_FAIL.test(text) ? (testsFailed = true) : (testsPassed = true));
      else if (r.toolName === "bash" && r.isError) failed = true;
    }
    const git = await pi.exec("git", ["status", "--porcelain"], { cwd: ctx.cwd, timeout: 3000 }).catch(() => null);
    if (git?.code === 0) raiseFloor(git.stdout.split("\n").map((l) => l.slice(3)).join("\n"));
    s.turn++; // counted across Pi runs, so a continuation does not restart it
    s.failedCommandsInRow = failed ? s.failedCommandsInRow + 1 : 0;
    if (testsFailed && editedSinceTestRun) s.failingTestRunsAfterEdit++; // a failing run before any edit reproduces the bug: not counted
    if (testsPassed) { s.failingTestRunsAfterEdit = 0; editsSinceGreen.clear(); }
    if (testsFailed || testsPassed) editedSinceTestRun = false;
    s.editsToOneFile = Math.max(0, ...editsSinceGreen.values());
    s.turnsWithoutProgress = edited || testsPassed ? 0 : s.turnsWithoutProgress + 1;
    s.cleanTurnsInRow = failed || testsFailed ? 0 : s.cleanTurnsInRow + 1;
    await route(ctx, "turn_end");
  });

  pi.on("before_provider_request", async (event: any, ctx) => {
    // Per-model request budget: if routing could not avoid a model that is out of requests this minute, wait for a slot instead of taking a 429.
    const key = keyOf(ctx.model), rpm = policy.limits[key]?.requestsPerMinute;
    const times = sentLastMinute(key);
    if (rpm && times.length >= rpm) {
      const waitMs = times[times.length - rpm] + 60_000 - Date.now() + 250;
      trace({ event: "rate_wait", session: ctx.sessionManager.getSessionId(), model: key, waitMs });
      await new Promise((r) => setTimeout(r, waitMs));
    }
    sentLastMinute(key).push(Date.now());
    // Gemini 3 rejects tool calls without a thought signature in the current task, and Pi strips another model's
    // signatures after a switch. Only then, and only for Gemini 3+, mark those steps with Google's placeholder
    // for history from another model (ai.google.dev/gemini-api/docs/thought-signatures).
    if (!policy.providerFixes.geminiSignaturePlaceholder || switches === 0 || ctx.model?.provider !== "google"
      || geminiMajor(ctx.model.id) < 3 || !Array.isArray(event.payload?.contents)) return;
    let steps = 0;
    for (const c of event.payload.contents) {
      if (c.role !== "model" || c.parts?.some((p: any) => p.thoughtSignature)) continue;
      const call = c.parts?.find((p: any) => p.functionCall);
      if (call) { call.thoughtSignature = "skip_thought_signature_validator"; steps++; }
    }
    if (!steps) return;
    trace({ event: "provider_fix", session: ctx.sessionManager.getSessionId(), fix: "gemini_signature_placeholder", model: key, steps });
    return event.payload;
  });

  // A floored path is caught before the edit runs, not after: switch up, then block the call so the stronger model redoes it.
  pi.on("tool_call", async (event: any, ctx) => {
    raiseFloor(JSON.stringify(event.input ?? {}));
    if (!on || floor <= tier || (event.toolName !== "edit" && event.toolName !== "write")) return;
    const from = policy.models[tier];
    await route(ctx, "before_edit");
    if (tier < floor) return;
    trace({ event: "edit_blocked", session: ctx.sessionManager.getSessionId(), tool: event.toolName, path: event.input?.path, rule: floorRule, from, to: policy.models[tier] });
    return { block: true, reason: `Router: ${floorRule} needs ${policy.models[floor]}. The model was switched; make this ${event.toolName} again.` };
  });

  // Compaction rewrites the prefix after turn_end's decision: every cache is cold, so decide again on cold prices.
  pi.on("session_compact", async (event: any, ctx) => {
    lastCallAt.clear();
    s.prefixTokens = ctx.getContextUsage()?.tokens ?? s.prefixTokens;
    trace({ event: "compaction", session: ctx.sessionManager.getSessionId(), reason: event.reason, prefixTokens: s.prefixTokens });
    await route(ctx, "after_compaction");
  });

  if (!childOf) pi.registerTool({ // no nested sub-tasks: a child cannot delegate again
    name: "delegate",
    label: "Delegate",
    description: "Run a self-contained sub-task in a fresh Pi session that sees only the spec you write, and return its final answer.",
    promptSnippet: "Hand a self-contained sub-task to a fresh agent with a written spec",
    promptGuidelines: [
      "Use delegate only for a self-contained sub-task whose result you can check, such as locating code, summarising a module or writing a focused test.",
      "A delegate spec must include every file path, fact, constraint and the expected output format, because the delegated agent does not see this conversation.",
    ],
    parameters: Type.Object({
      spec: Type.String({ description: "Complete written spec: goal, relevant files and facts, constraints, expected output." }),
      difficulty: Type.Union([Type.Literal("easy"), Type.Literal("normal"), Type.Literal("hard")]),
    }),
    async execute(_id, params, signal, _onUpdate, ctx) {
      raiseFloor(params.spec);
      const t = on ? (Math.max(policy.subtasks[params.difficulty], floor) as Tier) : 3;
      const key = on ? policy.models[t] : policy.pinnedModel;
      const effort = effortFor(t);
      const args = ["--mode", "json", "-p", "--no-session", "--model", key, "--thinking", effort, params.spec];
      const usage = { input: 0, cacheRead: 0, cacheWrite: 0, output: 0, costUsd: 0, calls: 0 };
      let answer = "", error = "";
      await new Promise<void>((resolve) => {
        const child = spawn(process.execPath, [process.argv[1], ...args],
          { cwd: ctx.cwd, stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, PI_ROUTER_CHILD: key } });
        signal?.addEventListener("abort", () => child.kill("SIGTERM"));
        let buf = "";
        child.stdout.on("data", (d) => {
          const lines = (buf + d.toString()).split("\n");
          buf = lines.pop() ?? "";
          for (const l of lines) {
            let e: any;
            try { e = JSON.parse(l); } catch { continue; }
            if (e.type !== "message_end" || e.message?.role !== "assistant") continue;
            const u: Usage = e.message.usage;
            usage.input += u.input; usage.cacheRead += u.cacheRead; usage.cacheWrite += u.cacheWrite; usage.output += u.output;
            usage.costUsd += listUsd(`${e.message.provider}/${e.message.model}`, u); usage.calls++;
            record(`${e.message.provider}/${e.message.model}`, u); // the model that actually answered, for the receipt's mix
            pi.appendUsage({ kind: "subagent", provider: e.message.provider, model: e.message.model, usage: u, note: "router delegate" } as any);
            answer = e.message.content.filter((c: any) => c.type === "text").map((c: any) => c.text).join("\n") || answer;
            if (e.message.stopReason === "error") error = e.message.errorMessage ?? "sub-task failed";
          }
        });
        child.stderr.on("data", (d) => { error ||= d.toString().slice(0, 500); });
        child.on("close", (code) => { if (code !== 0 && !answer) error ||= `exit ${code}`; resolve(); });
        child.on("error", (e) => { error = e.message; resolve(); });
      });
      trace({ event: "subtask", session: ctx.sessionManager.getSessionId(), level: "subtask", difficulty: params.difficulty, floor, rule: t > policy.subtasks[params.difficulty] ? floorRule : "subtask_difficulty",
        model: key, effort, specChars: params.spec.length, actual: usage, error: error || null });
      if (!answer) throw new Error(`delegate on ${key} failed: ${error}`);
      return { content: [{ type: "text", text: answer }], details: { model: key, effort, usage } };
    },
  });

  // A failed call ends Pi's run. Continue the task: on the same model after a one-off error, on another tier after a hard or repeated one.
  pi.on("agent_before_settle", async (event: any, ctx) => {
    if (!on || !lastError || recoveries >= policy.recovery.maxPerTask) return;
    const failed = lastError;
    lastError = null;
    recoveries++;
    await route(ctx, "after_error");
    trace({ event: "recovery", session: ctx.sessionManager.getSessionId(), failedModel: failed.model, error: failed.message,
      sameModel: !failed.avoided, to: policy.models[tier], attempt: recoveries });
    return {
      entries: [...event.entries, { type: "custom_message", customType: "router-recovery", display: false,
        content: `The last model call failed (${failed.message}). Continue the task from where it stopped.` }],
      continue: true,
    };
  });

  // One receipt per task: agent_settled fires once Pi will not continue (after retries and router continuations).
  pi.on("agent_settled", async (_event: any, ctx) => {
    if (!calls.length) return;
    const tokens = (c: typeof calls[0]) => c.input + c.cacheRead + c.cacheWrite;
    const all = calls.reduce((n, c) => n + tokens(c), 0);
    const hit = calls.reduce((n, c) => n + c.cacheRead, 0) / (all || 1);
    const a = (policy.prices?.[policy.pinnedModel] ?? find(policy.pinnedModel, ctx).cost) as Cost;
    const pinnedEst = calls.reduce((n, c) => n + callCost(a, tokens(c), hit, c.output), 0);
    const mix: Record<string, number> = {};
    for (const c of calls) mix[c.model] = (mix[c.model] ?? 0) + 1;
    const r4 = (n: number) => +n.toFixed(4);
    const receipt = { mix, costUsd: r4(spent), advisorUsd: r4(advisorUsd), cacheHitRate: +hit.toFixed(3), estimatedPinnedCostUsd: r4(pinnedEst),
      switches, recoveries, routedCalls: { estimatedUsd: r4(estimated), actualUsd: r4(actual) } };
    trace({ event: "receipt", session: ctx.sessionManager.getSessionId(), outcome: lastStop, ...receipt });
    ctx.ui.notify(`router receipt: ${JSON.stringify(mix)} | $${receipt.costUsd} | cache hit ${(hit * 100).toFixed(0)}% | ${switches} switches | pinned to ${policy.pinnedModel}: ~$${receipt.estimatedPinnedCostUsd} (estimate)`, "info");
  });

  pi.registerCommand("route", {
    description: "Explain recent routing decisions; '/route off' pins one model, '/route on' resumes",
    handler: async (args, ctx) => {
      const session = ctx.sessionManager.getSessionId();
      if (args.trim() === "off") {
        on = false;
        if (pending) { trace({ ...pending, superseded: true, by: "route_off" }); pending = null; }
        await pi.setModel(find(policy.pinnedModel, ctx));
        trace({ event: "route_off", session, pinned: policy.pinnedModel });
        ctx.ui.setStatus("router", `router: off · pinned ${policy.pinnedModel}`);
        return ctx.ui.notify(`Routing off. Pinned to ${policy.pinnedModel}.`, "info");
      }
      if (args.trim() === "on") { on = true; trace({ event: "route_on", session }); return ctx.ui.notify("Routing on.", "info"); }
      ctx.ui.notify(recent.length ? recent.join("\n") : "No routing decisions yet.", "info");
    },
  });
}
