# Design

A Pi extension (`router/`) that picks the model and reasoning effort for every LLM call and for every delegated sub-task. It prices each switch against the warm cache before making it, and explains itself to the engineer.

## Platform, pinned and tested

| | Version | How it is pinned |
|---|---|---|
| Pi | `@earendil-works/pi-coding-agent` **1.8.0** | `Dockerfile.pi` (local tests); Harbor runs pass `--ak version=1.8.0` (`bench/final.sh`) |
| Harbor | **0.28.0** | `pip install harbor==0.28.0` in `bench/final.sh` |
| Agent adapter | Harbor's built-in Pi agent (`harbor.agents.installed.pi.Pi`), subclassed in `bench/routed_pi.py` | `PinnedPi` for A and B (adds provider keys only); `RoutedPi` for Best (also copies `router/` to `~/.pi/agent/extensions/router/`, which Pi auto-loads) |

**Evidence that the plugin loaded in a Harbor run:** every Best trial has `agent/router/decisions.jsonl` starting with `{"event":"loaded", "policyVersion": …}`, followed by decision records. `bench/results.py` reports `router_loaded` per trial.

**A model change made during a run takes effect at the next LLM call.**
- **How we tested it:** the router calls `pi.setModel` at `turn_end` and records the model it chose (`to`). When the next call's `message_end` arrives, it records the model that actually answered, and `appliedAtThisCall` = (answering model == `to`).
- **Result:** in every live check and Harbor run on 9 December 2026, every decision had `appliedAtThisCall: true`, including step-downs and floor step-ups (`interim/SOURCES.md`, "Observed").
- **Ongoing check:** the same field is in every held-out Best record, so the claim is checked again on every run.

## Parts

```
router/policy.json   the rules (plain words: POLICY.md) — versioned, the only place thresholds live
router/engines.ts    decision engines: advice only (tier, effort, confidence, reason)
router/policy.ts     decide(): turns advice + run signals + prices into a decision; the same code for every engine
router/index.ts      the Pi extension: signals, switch pricing, setModel, traces, /route, receipt, delegate tool
router/test.mjs      offline tests: the real plugin with fake Pi events (72 checks)
bench/               Harbor adapter, run scripts, results.py (every figure in RESULTS.md)
```

**The policy is separate from the engine.**
- An engine returns `{tier, effort, confidence, reason}` and nothing else.
- `decide()` in `policy.ts` applies, in this order: the cost ceiling, the step-up triggers, the first-call rule, the floors, the step-down readiness and confidence, and the stay-or-switch estimate.
- It then moves the choice to the nearest model that can take the call (its request budget), never below a floor.
- Engine advice below `minConfidence` never moves the model. Text in the task can raise a floor (`floorIn`) but never lower one.

**Two engines, swapped with `engine` in policy.json; the policy code is unchanged.**
- `rules`: no LLM. Ticket keywords on the first call, run signals after that. It is the default and the engine of configuration Best.
- `llm`: sends the same signals to Nemotron 3.5 Lightning and parses one JSON object. On a timeout, an error or invalid JSON it falls back to `rules`, logged as `llm>rules`. The advisor's cost is counted in the task's spend.
- We did not use Jev. The `llm` engine is our stand-in for a hosted decision model.

## Two levels of routing

| Level | When it decides | What context the work receives | What it costs |
|---|---|---|---|
| Between LLM calls | `before_agent_start` (first call), every `turn_end`, before an edit under a floored path, after compaction, after an error | Pi's own context, untouched: the same system prompt, tools and history. Another model's thinking blocks are dropped by Pi | A switch on a warm session pays the whole prefix uncached on the first call of the new model (the cache rebuild); priced before switching, see below |
| Sub-task (`delegate` tool) | When the agent calls `delegate` with a spec and a difficulty | Only the written spec: goal, files, facts, constraints, expected output (the tool's guidelines require all of them). A fresh Pi process (`pi --mode json -p --no-session --model <tier>`) with no history | No warm cache to lose, so switching is free. The child's tokens are priced at list price and logged in a `subtask` record |

**A sub-task child cannot escape the parent's pin or floor.**
- Under Harbor, Pi auto-loads the router in the child too.
- `delegate` therefore sets `PI_ROUTER_CHILD=<model>`, and a router that loads under it does not route and does not register `delegate` again.
- We found this gap ourselves on 9 December: the child used to start unpinned with no floor (`interim/SOURCES.md`). It is now tested in `router/test.mjs`.

## Every switch is priced before it happens

For each tier t, `callCost(price, prefix, hit, output)` estimates the next call:

```
prefix × (hit × cachedPrice + (1 − hit) × (cacheWritePrice if the provider charges one, else inputPrice)) + output × outputPrice
```

- `prefix` is the size of the last prompt.
- `hit` is the provider's actual cache hit rate in this task, read from the cached tokens it reported. The prior is `cacheHitPrior` until there is data.
- `hit` is 0 when the model's cache is cold. A cache is cold when the time since the model's last call exceeds `cacheLifetimeMinutes`, when the prefix is below `cacheMinTokens`, or after a compaction.

To step down, the router compares the next 5 calls on each tier (`noSwitch.paybackCalls`):
- the first call on a new model is priced cold;
- the other 4 are priced warm.

It switches only if a cheaper tier is cheaper over those 5 calls. Otherwise it stays and lowers only the effort (`effort_only_no_payback`).

The estimate is logged in `estimateUsd.stay`, `estimateUsd.switch` and `estimateUsd.horizon` for each tier. After the call, the record gets `actual.input` (uncached), `actual.cacheRead`, `actual.cacheWrite`, `actual.output`, the cost at list price and Pi's billed figure (`billedUsd`). The receipt totals routed calls as estimated against actual (`routedCalls`).

**Worked example (the brief's question).** On a provider with cache read at 0.05× and cache write at 1.25×, a 60,000-token prefix:
- staying costs 3,000 token-equivalents;
- switching to a model at one fifth of the price costs 60,000 × 1.25 ÷ 5 = 15,000.

Our `horizon` makes the same comparison over 5 calls. Our pool's providers charge no cache-write premium (NVIDIA and Google list `cacheWrite` 0), so the rebuild costs the full input price, not 1.25×. The cheap moments to switch are the ones where the cache is already cold: the first call, after an idle gap longer than the lifetime, after compaction, and at a sub-task.

**Is changing effort cheaper than changing model?**
- **Our design:** a change of effort keeps the model, so the router prefers it when no switch pays back.
- **What we observed:** on Gemini (9 December runs) a change of `thinkingLevel` did not stop later calls from reporting cached tokens.
- **Our pool:** NVIDIA does not document cache behaviour across effort changes. Our records hold `effort` and `actual.cacheRead` for every call, so the question can be answered from the held-out traces; see RESULTS.md.

## Signals from the run

| Signal | Rule |
|---|---|
| Failed commands | 2 in a row → step up |
| Failing tests after an edit | 2 failing runs after attempted fixes → step up. A failing run before any edit reproduces the bug and does not count |
| Same file edited repeatedly | 4 edits to one file without a passing test → step up |
| Turns without progress | 10 turns with no edit and no passing test → step up |
| Clean turns | 3 in a row (or a call slower than the 40 s latency target), with confident advice, and the switch pays back → step down |

After a step-up the counters reset, so the stronger model is judged on its own results. One failure never switches.

## Context integrity

What a switch loses, and how the plugin handles it:
- **Thinking blocks.** Pi drops another model's thinking blocks after a switch (`pi-ai` `transform-messages.js`). The plugin leaves this alone.
- **Gemini thought signatures.** Gemini 3 rejects tool-call history without them (observed: `400 … missing a thought_signature`). Only for Gemini 3+, only after a switch and only when `providerFixes.geminiSignaturePlaceholder` is true, the plugin adds Google's documented placeholder in `before_provider_request` and logs `provider_fix`. In the final pool it fires only when a task returns to Gemini 3.1 Flash-Lite (tier 2) after another model.
- **Compaction.** Pi's compaction replaces the history with a summary. The plugin treats `session_compact` as a cache reset: it clears its warm-cache state, reads the new context size and decides again on cold prices. It does not change Pi's compaction settings.
- **Assembling context.** The plugin assembles context only for a sub-task's spec (`delegate` in `index.ts`: the child starts from the spec alone). Everything else is Pi's own context management.

**Every place the plugin changes what Pi sends** (`router/index.ts`). Outside sub-tasks it never changes the system prompt or the tool list.

| Where | What changes | Messages? |
|---|---|---|
| `before_provider_request` | Adds Google's `thoughtSignature` placeholder to earlier tool-call parts (Gemini 3+, after a switch, flag on). It may also wait for a free request slot (`rate_wait`), which changes nothing. | Adds one field to existing parts. No text is added or removed. |
| `agent_before_settle` (recovery) | After a failed call, adds one hidden `custom_message`: "The last model call failed (…). Continue the task from where it stopped." It happens at most `recovery.maxPerTask` (2) times a task. | Yes, one message per recovery. **No held-out Best trial produced one** (0 `recovery` records): Pi's own retries got past the errors. |
| `tool_call` (floor) | Blocks an edit or write to a floored path made on a weaker model. The block reason becomes that tool call's result. | Yes, one tool result per blocked edit. None in the held-out run (no floor paths). |
| `pi.setModel` / `pi.setThinkingLevel` in `route()` | Model and effort for the next call. | No. |

**The next-call test.** Every decision record carries `appliedAtThisCall`: whether the call that follows the decision went to the model the decision chose. It is written in `message_end` by comparing the reporting model with `pending.to`. In the held-out run it was true on all 296 of Best's decision records.

**Preferring a switch when the cache is cold.** There is no separate rule for this; the pricing does it. `warm()` is false after an idle gap longer than `cacheLifetimeMinutes`, below `cacheMinTokens`, or after `session_compact` (which clears `lastCallAt`). Then `nextCall()` prices *staying* cold as well, so a cheaper tier wins the horizon comparison more easily. `session_compact` also calls `route()` straight away. A sub-task always starts cold, on the tier set by its difficulty (`subtasks`). A step-down still needs the readiness condition (clean turns or slow latency), so a cold cache alone doesn't trigger one; see KNOWN_GAPS.md.

## The engineer can see and stop it

- **Status line:** `router: <model> · <effort> · <rule>` after every decision.
- **`/route`:** the last 5 decisions in plain words.
- **`/route off`:** pins `pinnedModel` (configuration A's model) and stops routing. `/route on` resumes.
- **Receipt at the end of every task:** model mix, cost, cache hit rate, switches, recoveries, and the **estimated** cost of the same calls pinned to configuration A's model, labelled as an estimate.

## Traces

One JSONL line per decision in `decisions.jsonl` (`$PI_ROUTER_TRACE_DIR`, in Harbor the trial's `agent/router/`). Each line holds:
- the policy version;
- the engine's inputs (every signal, floor, spend and cache hit rate) and its output (`advice`);
- the rule that fired, the from and to models, and the effort;
- the stay, switch and 5-call estimates;
- `appliedAtThisCall` and the actual usage and cost.

Other events: `loaded`, `subtask`, `edit_blocked`, `rate_wait`, `recovery`, `compaction`, `provider_fix`, `switch_failed`, `route_off`/`route_on`, and the `receipt` with the task's outcome (`stopReason`). The Harbor verifier's reward is in the trial's `result.json` next to it.

A policy change can be replayed against these records: the signals and estimates are all recorded inputs to `decide()`.

## Where this sits in the delivery loop

The policy is a guiderail set at Constrain; the router works inside Generate. We treat the policy as a versioned spec: `version` and `_changes` in `policy.json`, tuned on tasks outside HELDOUT.md and judged only on the held-out runs.

Of code confidence = Intent × Guiderails × Verification × Evidence, our weakest term is **Evidence**:
- five held-out tasks, one run each, on free tiers;
- a pass-rate difference of one task is 20 points, and that is inside run-to-run noise.

RESULTS.md says what the data supports and what it does not.

## What is ours

All of `router/`, `bench/` (except Harbor itself), the scripts, the documents and `interim/` are ours. Written with AI coding agents, and every claim checked against the code and the run files. We read `pi-jev-router` and Pi's `examples/extensions/subagent/` for the extension API and the sub-agent process model; no code was copied from either. Harbor 0.28.0 and Pi 1.8.0 are used as published.
