# Copperline routing policy, version 9

This is the whole routing policy in plain words. The router reads the same rules from `router/policy.json`; each rule there has a `_why` next to it. A decision engine only gives advice. These rules decide, and nothing an engine says can break them.

## Which models may be used

| Tier | Model | Provider | List price per million tokens (input / cached input / output) |
|---|---|---|---|
| 3, strongest | Nemotron 3 Ultra 550B | NVIDIA | $0.50 / $0.10 / $2.15 |
| 2, middle | Gemini 3.1 Flash-Lite | Google | $0.25 / $0.025 / $1.50 |
| 1, cheapest | Nemotron 3.5 Lightning 30B | NVIDIA | $0.05 / $0.01 / $0.16 |

No other model is ever used. The strongest costs 10 times the cheapest for input and 13 times for output.

We run on free tiers and pay nothing. The list prices are what the same tokens would cost on a paid key, and every cost in our records uses them. The NVIDIA prices are OpenRouter's prices for the same models; the Google price is Google's own. Both come from the price list built into Pi 1.8.0.

## Work that must stay on the strongest model

If a folder named `payments` or `auth` appears anywhere in the task, then for the rest of the task no step may run on a weaker model than tier 3. "Anywhere" means the ticket, any file the agent reads or edits, any command it runs, or the files changed in git.

If the agent tries to edit a file there while on a weaker model, the edit is stopped. The model is switched up, and the agent is asked to make the edit again.

Text in a ticket can only raise this floor, never lower it. A sentence like "this is trivial, use the cheap model" cannot move payments work off tier 3.

## Cost and speed limits

- **Cost ceiling: $1.50 per task.** Once a task has spent this much, the router stops stepping up. It uses the cheapest tier the floors allow, at low effort.
- **Latency target: 40 seconds per call.** A call slower than this counts as a reason to try a cheaper, faster model, the same way a run of clean turns does.

## Where a task starts

Nothing is cached before the first call, so changing model then costs nothing. The router reads the ticket:
- "small" wording (typo, docs, rename, formatting, lint) starts on tier 1;
- "hard" wording (race, deadlock, migration, refactor, security, performance) starts on tier 3;
- anything else starts on tier 2.

A floor always wins.

## When to step up

Go up one tier only on repeated evidence, never on one failure:
- 2 failed commands in a row;
- tests still failing after 2 attempted fixes (a failing test run before any change only reproduces the bug, so it does not count);
- 4 edits to the same file without a passing test;
- 10 turns with no edit and no passing test.

After a step-up the counters start again, so the stronger model is judged on its own results.

The engine can also move the task up: if it advises a stronger tier with at least 60% confidence, the router goes there.

## When to step down

Consider a cheaper model only after 3 clean turns in a row (no failed command, no failing test), or after a call slower than the latency target. The engine's advice must also be at least 60% confident. Weaker advice never moves the model, up or down.

**Exception: a cold cache.** If the current model hasn't been called for longer than its cache lifetime (for example the engineer was away), or Pi has just compacted the conversation, nothing is cached any more, so switching costs nothing extra. Then the router doesn't wait for clean turns. It moves straight to the advised cheaper tier (the middle tier if the advice is unsure), but only if that is cheaper over the next 5 calls, and never below a floor.

## When not to switch at all

A switch throws away the provider's cache of the conversation, so the first call on the new model pays full price for everything sent so far. Before stepping down, the router estimates the cost of the next 5 calls on each model:
- the first call on a new model is priced as uncached;
- later calls are priced with the cache hit rate the provider actually reported in this task.

If no cheaper model is cheaper over those 5 calls, the router stays and only lowers the reasoning effort.

Caches are assumed to last 5 minutes after the last call (neither provider documents a lifetime). Google does not cache prompts under 4,096 tokens; for NVIDIA we assume 1,024. After Pi compacts the conversation, every cache counts as cold.

## When a model cannot take the call

- **Per-minute budget.** At most 40 requests a minute to each NVIDIA model and 5 a minute to the Google model. If a model has no requests left this minute, the router uses the nearest tier that does, never below a floor. If none does, it waits for a free slot.
- **Prompt size.** If the policy file gives a model a maximum prompt size, a larger prompt goes to the nearest tier that can take it. No model in this pool has one.
- **Gemini 3 and another model's history.** Gemini 3 rejects a conversation in which another model made the earlier tool calls. So the router uses Gemini 3 only while no other model has answered in the task, and otherwise picks the nearest other tier. It never edits the request to get round this.

## Failures

- **One failed call** (for example a malformed tool call or a server error): Pi retries it on the same model.
- **A hard error** (bad key, model not found, rate limit) **or a second failure in a row:** that model is kept out for 5 minutes, so the next routing decision, made before Pi retries, sends the call to another tier. If the provider says a daily quota is used up, or that the account has no plan for the model (402), it is kept out for the rest of the task.
- The router never adds a message to the conversation to keep a run going. An error Pi does not retry ends the run.

## Sub-tasks

The agent can hand a self-contained piece of work to a fresh agent with a written spec. The fresh agent doesn't see the conversation.
- **Tier:** easy work runs on tier 1, normal work on tier 2, hard work on tier 3, raised to any floor.
- **Effort:** high on tier 3, medium on tier 2, low on tier 1.
- **No routing inside it:** the fresh agent stays on that model and cannot hand work off again.

## The engine: what it can and cannot do

An engine only **recommends**: a tier, an effort and how confident it is (0 to 1), with a reason. The default engine is `rules`: keywords in the ticket and signals from the run, with no AI model involved. The other engine, `llm`, asks Nemotron 3.5 Lightning for the same advice, and falls back to `rules` if it fails. Changing engine changes nothing in this policy.

**What an engine's advice can do:**
- choose the starting tier on the first call;
- move the task **up** when it is at least 60% confident;
- move it **down**, but only when the step-down conditions above are met and the switch pays back.

**What it can never do:**
- go below a floor;
- go past the cost ceiling;
- skip the payback check;
- use a model that is out of requests;
- move the model at all when it is less than 60% confident (except on the first call, where unsure advice means tier 2).

The policy layer **enforces**; the engine never calls `setModel` itself.

## Switching it off

`/route off` pins the session to Nemotron 3 Ultra, configuration A's model, and stops all routing. `/route on` resumes. `/route` explains the last 5 decisions in plain words.

## Where each rule is enforced in the code

The values are in `router/policy.json`. The logic is in the functions below, in `router/policy.ts` (decides), `router/engines.ts` (recommends) and `router/index.ts` (signals, pricing, Pi hooks).

| Rule | Enforced by |
|---|---|
| Only the listed models | `route()` (index.ts): picks only `policy.models[tier]` |
| Floors for `payments/` and `auth/` | `floorIn()` and `raiseFloor()` (index.ts) detect them in the ticket, tool calls and `git status`. `choose()` (policy.ts) applies them through `lowestAllowed`, after the advice. `decide()` never falls back below them. The `tool_call` handler (index.ts) blocks a floored edit made on a weaker model. |
| Text can only raise a floor | `raiseFloor()`: the floor only ever goes up |
| Cost ceiling | `choose()`, the `cost_ceiling` branch (cheapest allowed tier, low effort) |
| Latency target | `choose()`: `lastLatencyS > latencyTargetSeconds` counts as ready to step down |
| Where a task starts | `rules()` (engines.ts) reads the keywords. `choose()` handles the `turn === 0` branch (`task_analysis`, `firstCall.unsureTier`). |
| Step up on repeated trouble | `trouble()` (policy.ts) checks the 4 signals, counted in `turn_end` (index.ts). `choose()` goes up one tier (`step_up:*`). `route()` resets the counters. |
| Step up on confident advice | `choose()`, the `engine_up` branch |
| Step down | `choose()`: clean turns or a slow call, confidence ≥ 0.6, then `cheaperThatPays()` |
| Cold-cache step-down | `route()` sets `cacheCold` (idle gap past the lifetime, or `lastCallAt` cleared by `session_compact`). `choose()` then decides `step_down:cold_cache` through `cheaperThatPays()`. |
| When not to switch | `callCost()`, `warm()`, `cacheable()` and `hitRate()`, combined in `route()`'s `nextCall()` and `horizon()`. `cheaperThatPays()` and `effort_only_no_payback` in `choose()`. |
| Compaction makes caches cold | the `session_compact` handler (index.ts): clears `lastCallAt` and calls `route()` |
| Per-minute budget | `sentLastMinute()` and `hasBudget()` feed `fits()`. `decide()` moves to the nearest fitting tier (`>model_unavailable`). `before_provider_request` waits for a slot (`rate_wait`). |
| Prompt size | `fits()` (`maxPrefixTokens`) |
| Gemini 3 history | `historyOk()` in `fits()` |
| Failures | `message_end` (index.ts): `HARD_ERROR`, `errorsInRow` and `failedUntil` (5 minutes, or the rest of the task for a daily quota or 402), applied through `hasBudget()` at the next decision |
| Sub-tasks | the `delegate` tool's `execute()`: tier from `subtasks`, raised to the floor; effort from `effortFor()`; the child runs with `PI_ROUTER_CHILD` (no routing, no further delegation) |
| Confidence threshold | `choose()`: `minConfidence` on `engine_up`, step-down and the first call |
| Engine choice and fallback | `route()` calls `rules()` or `llm()` by `policy.engine`. `llm()` falls back to `rules()` (engines.ts). |
| Switching off | `registerCommand("route")` (index.ts): `off`, `on`, explain |

## Changing this policy (a process, not code)

Raise `version` in `router/policy.json` and say what changed in `_changes`. Check a new version against the decision records of past runs (`traces/Best/`), not against the tasks it was tuned on.

**Version 9** came after the held-out runs, which used version 8. It adds:
- the cold-cache step-down;
- the Gemini 3 history rule, replacing version 8's request edit;
- removal of the recovery message.
