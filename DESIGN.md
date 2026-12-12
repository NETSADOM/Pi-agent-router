# Design

`router/` is a Pi extension that picks the model and reasoning effort for every LLM call and every delegated sub-task. It prices each switch against the warm cache before making it.

## Platform, pinned and tested

- **Pi:** `@earendil-works/pi-coding-agent` **1.8.0**. Harbor runs pass `--ak version=1.8.0`, and `Dockerfile.pi` pins it for local tests.
- **Harbor:** **0.28.0**.
- **Adapter:** Harbor's Pi agent (`harbor.agents.installed.pi.Pi`), subclassed in `bench/routed_pi.py`. `RoutedPi` (Best) copies `router/` into `~/.pi/agent/extensions/`, which Pi auto-loads. `PinnedPi` (A, B) adds only the keys.
- **Loaded in Harbor:** every held-out Best trace starts with `{"event":"loaded","policyVersion":8,…}` (`traces/Best/*.jsonl`).
- **Next-call test.** `route()` calls `pi.setModel` and records the chosen model (`to`). When the next call's `message_end` arrives, the record gets `appliedAtThisCall` = (answering model == `to`). It was true on all 296 held-out Best decisions, and on every development run of 9 December (`interim/SOURCES.md`).

## Engines and policy

| File | Role |
|---|---|
| `policy.json` | Every threshold, versioned; POLICY.md in plain words |
| `engines.ts` | Engines: `rules(s)` and `llm(s, ask)` both return `Advice {tier, effort, confidence, reason}` |
| `policy.ts` | `decide(policy, advice, signals, context)`, the same code for every engine |
| `index.ts` | Signals, pricing, `setModel`, traces, `/route`, the receipt and the `delegate` tool |

- **`rules`** uses no LLM: ticket keywords on the first call, run signals after that. It is the engine for Best.
- **`llm`** sends the same signals to Nemotron Lightning and falls back to `rules` on failure (`llm>rules`). We didn't use Jev; this is our hosted-model engine.
- **Swapping engines:** `engine` in `policy.json`. The policy code doesn't change.
- **The engine recommends; the policy enforces.** `choose()` applies the floors (`lowestAllowed`) after the advice, and `decide()` never goes below them. Each POLICY.md rule is mapped to its function in POLICY.md's last table.
- **Signals:** step up on 2 failed commands in a row, 2 failing test runs after an edit, 4 edits to one file, or 10 turns without progress (`trouble()`). Step down after 3 clean turns or a slow call, at confidence ≥ 0.6, and only if it pays.

## Two levels of routing

| Level | Decides at | Context the work receives | Cost |
|---|---|---|---|
| Between calls | First call, every `turn_end`, before an edit under a floor, after compaction, after an error | Pi's own context, unchanged. Pi drops another model's thinking blocks | A switch on a warm session pays the whole prefix uncached once |
| Sub-task (`delegate`) | The agent calls it with a spec and a difficulty | The written spec only (goal, files, facts, constraints, output format), in a fresh `pi -p --no-session` | Cold by design, so a switch is free. Tier from `subtasks`, raised to any floor; tokens logged in a `subtask` record |

**The child stays inside the parent's pin and floor.** It runs with `PI_ROUTER_CHILD` set, so a router auto-loaded in it doesn't route and can't delegate again. We found this gap on 9 December, and `router/test.mjs` now tests it.

## Every switch is priced before it happens

For each tier, `callCost()` estimates the next call:

```
prefix × (hit × cacheReadPrice + (1 − hit) × (cacheWritePrice if charged, else inputPrice)) + lastOutput × outputPrice
```

- **`prefix`** is the last prompt's size.
- **`hit`** is the cache hit rate the provider reported in this task (`hitRate()`; `cacheHitPrior` until there is data).
- **`hit` is 0 when the cache is cold** (`warm()`): the model's last call was longer ago than `cacheLifetimeMinutes`, the prefix is under `cacheMinTokens`, or a compaction has cleared `lastCallAt`.
- **Payback check (`horizon()`):** a step-down happens only if a cheaper tier costs less over the next 5 calls (`paybackCalls`), with the first call on the new model priced cold. Otherwise the router keeps the model and lowers only the effort (`effort_only_no_payback`).

`route()` logs `estimateUsd.stay`, `estimateUsd.switch` and `estimateUsd.horizon` before the call. `message_end` adds what the provider reported: `actual.input` (uncached), `cacheRead`, `cacheWrite`, `output`, the list-price `costUsd` and Pi's own catalogue figure `billedUsd` (not a charge on our free keys).

**How the estimates held up:**
- **Held-out run:** the estimates totalled $0.428 against $0.402 reported (−6%), with a median error of 25% per call. The per-call error comes mainly from the prompt growing before the call (RESULTS.md).
- **Our pool:** NVIDIA and Google charge no write premium, so a rebuild costs the plain input price.
- **When a switch pays:** when the cache is already cold (first call, idle gap, compaction, sub-task). Then `warm()` prices *staying* cold too, and since policy version 9 an explicit rule acts on it.
  - **Idle gap or compaction:** `route()` sets `cacheCold` (the last call is older than `cacheLifetimeMinutes`, or `session_compact` cleared `lastCallAt`). `choose()` then steps down without waiting for clean turns, if `cheaperThatPays()` (`step_down:cold_cache`). Both cases reach `route()`, through `before_agent_start` and `session_compact`.
  - **Sub-task start:** `delegate` picks the child's own tier (`subtasks`).
  - The held-out runs used version 8 and don't show this rule. It is covered by tests in `router/test.mjs`.

**Worked example: one real switch** (`traces/Best/olofk__fusesoc-776_interface.jsonl`, turn 3, `python bench/explain.py <that file> 3`):
- **Before the decision:** the model was Gemini Flash-Lite (tier 2). The record's `inputs.prefixTokens` was **3,564** and `cleanTurnsInRow` was 3. The `rules` engine advised tier 1 at confidence 0.65.
- **Why the step-down was allowed:** 3 clean turns made it ready, and 0.65 ≥ 0.6.
- **Staying, next call:** 3,564 is under Google's 4,096-token minimum, so the prefix is uncached: 3,564 × $0.25/M + ~99 output tokens × $1.50/M = **$0.00104**.
- **Switching, next call:** Lightning cold: 3,564 × $0.05/M + 99 × $0.16/M = **$0.00019**.
- **Over 5 calls (`horizon`):** tier 1 **$0.00068** (1 cold call plus 4 at the 0.5 prior hit rate), tier 2 **$0.00519** (5 uncached), tier 3 **$0.00711**. Tier 1 is cheapest and below staying, so the rule was `step_down`.
- **Reported:** the next call's prompt was **8,337** tokens, after a tool result was added: 0 cached, 341 output, **$0.00047**. The estimate prices the last prompt size, so it came in low, and staying would have been about twice as dear.

**Effort against model:**
- **Design:** an effort change keeps the model, so the router prefers it when no switch pays back.
- **Measured:** the next call still hit the cache 80% of the time after an effort change, against 98% with no change (RESULTS.md). Cheaper than a switch, but not free (G4).

## Context integrity

**What a switch loses:**
- **Cache:** the whole prefix (priced, above).
- **Thinking:** the old model's thinking blocks, which Pi drops (`pi-ai` `transform-messages.js`).
- **Gemini 3 signatures:** Gemini 3 needs its own thought signatures on earlier tool calls, which Pi drops for another model, and returns `400 … missing a thought_signature` without them. Since version 9 the router doesn't patch the request for this. `historyOk()` in `fits()` keeps Gemini 3 out once another model has answered in the task.

**Compaction.** `session_compact` replaces the history with a summary, and the plugin treats it as a cache reset. It clears `lastCallAt`, reads the new context size, logs `compaction` and calls `route()` on cold prices. Pi's compaction settings are untouched.

**Pi's context is left alone outside sub-tasks (version 9).** The plugin changes no message, system prompt or tool list in any request.
- `before_provider_request` only waits for a free request slot (`rate_wait`) and returns nothing, so Pi sends its own payload.
- There is no `agent_before_settle` handler, so no message is ever added to keep a run going. After an error, Pi's own retry goes to the model chosen at `turn_end` (FAILURES.md F1).
- **The only gate is the floor.** The `tool_call` handler refuses an `edit` or `write` under `payments/` or `auth/` made on a weaker model, through Pi's standard tool-block result, switches up, and lets the stronger model redo it. It changes no request content; it refuses one tool action, which is the floor's purpose. There were 0 `edit_blocked` events in the held-out runs.

**Version 8, which ran the held-out tasks, did change requests.** It added Google's `thoughtSignature` placeholder in `before_provider_request` (58 `provider_fix` events in `traces/Best/`) and had a recovery message (0 used). Version 9 removed both. The tests now check that the payload is untouched and that there is no settle handler.

## Engineer controls and traces

- **Live view:** a status line, and `/route` for the last 5 decisions in words.
- **Off switch:** `/route off` pins configuration A's model and stops routing; `/route on` resumes (`registerCommand("route")`).
- **Receipt** (`agent_settled`): model mix, cost, cache hit rate, switches, and the estimated cost if pinned to A's model, labelled "(estimate)".
- **Records:** one JSONL record per decision (inputs, advice, rule, from/to, effort, estimates, `appliedAtThisCall`, actual usage, plus the error text in version 9). `traces/Best/` adds the outcome.

**Weakest term** of Intent × Guiderails × Verification × Evidence: **Evidence** (5 held-out tasks, one run each). Credits and what is ours: README.md.
