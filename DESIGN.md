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
- **Advice is only advice.** `choose()` applies the cost ceiling, the step-up triggers, the first-call rule, the floors (`lowestAllowed`, computed after the advice), step-down readiness and the payback check. `decide()` then moves to the nearest tier with requests left, never below the floor. Advice below `minConfidence` never moves the model. Task text can only raise a floor (`floorIn`, `raiseFloor`).

**Step up** on any one of: 2 failed commands in a row; 2 failing test runs after an edit; 4 edits to one file; 10 turns without progress (`trouble()`). The counters reset after a step-up. **Step down** needs 3 clean turns, or a call slower than 40 s, plus confidence ≥ 0.6, plus payback (below).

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
- **The brief's example:** with a 60,000-token prefix, reads at 0.05× and writes at 1.25×, staying costs 3,000 token-equivalents and switching to a model at one fifth the price costs 15,000.
- **Our pool:** NVIDIA and Google charge no write premium, so a rebuild costs the plain input price.
- **When a switch pays:** when the cache is already cold (first call, idle gap, compaction, sub-task). Then `warm()` prices *staying* cold too, and since policy version 9 an explicit rule acts on it.
  - **Idle gap or compaction:** `route()` sets `cacheCold` when the current model served earlier calls but its last call is older than `cacheLifetimeMinutes`, or a compaction cleared `lastCallAt`. `choose()` then skips the clean-turn wait and steps down to the advised tier (`firstCall.unsureTier` if the advice is unsure) through `cheaperThatPays()`, logged as `step_down:cold_cache`. A new prompt after an idle gap is routed in `before_agent_start`, and a compaction in `session_compact`.
  - **Sub-task start:** `delegate` always picks the sub-task's own tier (`subtasks`), because the child starts cold.
  - **Tests:** 6 in `router/test.mjs`. The held-out runs used version 8, so their traces don't show this rule.

**Effort against model:**
- **Design:** an effort change keeps the model, so the router prefers it when no switch pays back.
- **Measured:** the next call still hit the cache 80% of the time after an effort change, against 98% with no change (RESULTS.md). Cheaper than a switch, but not free (G4).

## Context integrity

**What a switch loses:**
- **Cache:** the whole prefix (priced, above).
- **Thinking:** the old model's thinking blocks, which Pi drops (`pi-ai` `transform-messages.js`).
- **Gemini 3 signatures:** Gemini 3 needs thought signatures that Pi has dropped, and returns `400 … missing a thought_signature` without them. See the placeholder below.

**Compaction.** `session_compact` replaces the history with a summary, and the plugin treats it as a cache reset. It clears `lastCallAt`, reads the new context size, logs `compaction` and calls `route()` on cold prices. Pi's compaction settings are untouched.

**Every change to what Pi sends** (`index.ts`). Outside sub-tasks the plugin never touches the system prompt or the tool list.

| Hook | Change | Held-out count |
|---|---|---|
| `before_provider_request` | Adds Google's documented `thoughtSignature` placeholder to earlier tool-call parts. Only for Gemini 3+, only after a switch, only with `providerFixes` on. No text changes. May also wait for a request slot | 58 `provider_fix` |
| `agent_before_settle` | After a failed call, adds one hidden message: "The last model call failed (…). Continue the task." At most 2 a task | 0 `recovery` |
| `tool_call` | Blocks a floored edit made on a weaker model; the reason becomes the tool result | 0 `edit_blocked` |

## Engineer controls and traces

- **Live view:** a status line, and `/route` for the last 5 decisions in words.
- **Off switch:** `/route off` pins configuration A's model and stops routing; `/route on` resumes (`registerCommand("route")`).
- **Receipt** (`agent_settled`): model mix, cost, cache hit rate, switches, and the estimated cost if pinned to A's model, labelled "(estimate)".
- **Records:** one JSONL record per decision, with the inputs, advice, rule, from/to, effort, estimates, `appliedAtThisCall` and actual usage. `traces/Best/` adds each task's outcome. A new policy version can be replayed against them.

## Weakest term, and what is ours

**Weakest term.** Of Intent × Guiderails × Verification × Evidence, our weakest is **Evidence**: 5 held-out tasks, one run each, so one task is 20 points of pass rate.

**What is ours.** All of `router/`, `bench/`, `scripts/`, the documents and `interim/` were written with AI agents, and we checked them against the code and the runs. We read pi-jev-router and Pi's subagent example, and copied no code from either.
