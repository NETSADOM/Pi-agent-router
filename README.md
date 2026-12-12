# Copperline routing: a Pi router plugin, evaluated on SWE-rebench

TRP2 Week 1. A Pi extension that picks the model and reasoning effort for every LLM call and every delegated sub-task, prices each switch against the warm cache, and explains itself. It is tested on five held-out SWE-rebench tasks through Harbor.

## What I built (original work)

I wrote everything below for this project, using AI coding agents, and checked it against the code and the run files. No code was copied from other routers (see Credits).

- **The router plugin** (`router/`, about 540 lines of TypeScript):
  - **Policy:** a readable policy file (`policy.json`, explained in POLICY.md) and a decision layer separate from the engines (`policy.ts`).
  - **Engines:** two of them, `rules` with no LLM and `llm` (`engines.ts`).
  - **Switch pricing:** every switch is priced against the warm cache before it happens.
  - **Run signals:** these step the tier up or down.
  - **Floors:** `payments/` and `auth/` work stays on the strongest model.
  - **Sub-tasks:** a `delegate` tool runs them from a written spec.
  - **Compaction:** handled as a cache reset.
  - **Engineer controls:** `/route` and `/route off`, and an end-of-task receipt.
  - **Traces:** one JSONL record per decision.
- **Offline tests** (`router/test.mjs`): 74 checks that drive the real plugin with fake Pi events.
- **The evaluation:**
  - **Harbor adapters** (`bench/routed_pi.py`) and the run script (`bench/final.sh`).
  - **The runs:** A, B and Best on the 5 held-out tasks, in `runs/` and `traces/`.
  - **Scripts:** `bench/results.py` computes every figure in RESULTS.md, and `bench/explain.py` explains any decision in plain words.
- **Documents:** design, policy, results, failures with a Brier score, claims, known gaps, and a memo to the VP of Engineering.
- **Interim:** the Sim Hours world and failure scenarios (`interim/`).

| Part | Where |
|---|---|
| The plugin | [router/](router/): `index.ts` (Pi extension), `policy.ts` (decides), `engines.ts` (advises), `policy.json` (the rules) |
| The policy in plain words | [POLICY.md](POLICY.md) |
| How it works, and why | [DESIGN.md](DESIGN.md) |
| Held-out results: configurations A, B, Best | [RESULTS.md](RESULTS.md), from [HELDOUT.md](HELDOUT.md) |
| What went wrong in our runs | [FAILURES.md](FAILURES.md), scored against [PREDICTIONS.md](PREDICTIONS.md) |
| Claims and how sure we are | [CLAIMS.md](CLAIMS.md) |
| What it doesn't do (yet) | [KNOWN_GAPS.md](KNOWN_GAPS.md) |
| Recommendation to the VP of Engineering | [MEMO.md](MEMO.md) |
| Held-out run files (Harbor output: test result, provider usage, Best's receipt) | [runs/](runs/): `A/`, `B/`, `Best/`; `A-ratelimited/` keeps A's two 429-ended attempts |
| Decision records of the Best runs, one file per held-out id | [traces/Best/](traces/Best/) (see [traces/README.md](traces/README.md)) |
| Harbor adapter, run scripts, figures | [bench/](bench/): `routed_pi.py` (adapter), `final.sh` (runs a configuration), `results.py` (figures), `traces.py` (builds `traces/`); development runs in `bench/jobs/` |
| Interim: Sim Hours world and incidents | [interim/](interim/) |

**Platform:**
- Pi `@earendil-works/pi-coding-agent` 1.8.0.
- Harbor 0.28.0 with its built-in Pi agent, subclassed in `bench/routed_pi.py`.
- Every run in a container; keys come from an env file outside the repo.

**Pool for the final (free tiers; held-out runs on policy version 8, current version 9 adds the cold-cache step-down):**

| Tier | Model | List price per million tokens (input / output) |
|---|---|---|
| 3, and configuration A | NVIDIA Nemotron 3 Ultra 550B | $0.50 / $2.15 |
| 2 | Google Gemini 3.1 Flash-Lite | $0.25 / $1.50 |
| 1, and configuration B | NVIDIA Nemotron 3.5 Lightning | $0.05 / $0.16 |

We paid $0; every cost is at list price.

**Held-out headline (12 December, 5 tasks, details in [RESULTS.md](RESULTS.md)):** each configuration passed 1 of 5. Best spent $0.40 at list price, against $2.10 for A (5.2× less) and $0.81 for B. Its median latency per call was 2.7 s, against 4.8 s and 3.2 s. It lost the one task A solved (pyinfra) and had a lower cache hit rate (0.82 against 0.94). Five tasks can't separate the three configurations on quality.

## Quick start

**Install the plugin into the pinned Pi version** (run this inside a container, never where your own keys sit):

```sh
npm install -g @earendil-works/pi-coding-agent@1.8.0 && mkdir -p ~/.pi/agent/extensions && cp -r router ~/.pi/agent/extensions/router
```

**Run one configuration (A, B or Best) through Harbor on a list of task ids.** This uses Harbor 0.28.0 with its built-in Pi agent, subclassed as `bench/routed_pi.py:RoutedPi` (Best) or `PinnedPi` (A, B). The keys come from an env file outside the repo:

```sh
docker run --rm --env-file <keys.env> -e CONFIG=Best -e SET=tuning -e TASKS="<id> <id> ..." -v /var/run/docker.sock:/var/run/docker.sock -v "<repo>:<repo>" -w "<repo>" docker:cli sh bench/final.sh
```

Leave out `SET` and `TASKS` to run the ids in HELDOUT.md into `runs/<CONFIG>/`. Then `python bench/results.py heldout` prints the RESULTS.md tables and `python bench/traces.py` rebuilds `traces/`.

**Versions:** Pi `@earendil-works/pi-coding-agent` 1.8.0, Harbor 0.28.0, agent adapter `harbor.agents.installed.pi.Pi` (Harbor's own), subclassed in `bench/routed_pi.py`.

## Findings nobody asked about

- **The effort change costs cache.** On the same model, the call after a change of reasoning effort hit the cache 80% of the time, against 98% with no change (50 and 174 calls; RESULTS.md). Routers that prefer effort changes on the grounds that they keep the cache are only partly right with these providers.
- **NVIDIA's free tier throttles the strongest model at a single agent's pace.** Pinned Ultra got `429 Too Many Requests` after 8 to 23 calls on three separate attempts, the last with nothing else on the key. A single probe straight after returned 200 (FAILURES.md F1). The 40 requests a minute we had assumed for the free tier did not hold.
- **Gemini 3 rejects tool history from another model.** After a switch, Pi drops the other model's thought signatures, and Gemini 3 then returns `400 … missing a thought_signature`. Version 8 patched the request with Google's documented placeholder (`provider_fix`, 58 times in the held-out Best runs). Version 9 doesn't touch the request: it keeps Gemini 3 out once another model has answered.

## Explaining a decision

`python bench/explain.py traces/Best/<task>.jsonl [turn ...]` prints decision records in plain words: which model ran, which rule fired and why, the engine's advice, the signals, the estimated cost of staying against switching, and what the provider then reported. `python bench/explain.py --sample 5` draws five decisions at random from all the Best traces.

## Related work found since 5 December

- **[pi-smart-router](https://pi.dev/packages/pi-smart-router)** (version 1.5.0, published 21 November 2026; it predates 5 December, but the brief's survey doesn't list it). It is an auto-model router for Pi that is "cache-aware" by **pinning the model for the session**. Its notes reject turn-by-turn routing because it destroys the cache, and it breaks the pin on compaction or overflow.
- Its fork, [pi-router-pintar](https://pi.dev/packages/pi-router-pintar), adds loop-escalation detection.
- **How ours differs:** neither prices an individual switch against the warm cache, routes sub-tasks or reports held-out results. Our data partly backs their choice: switching lowered Best's cache hit rate from 0.94 to 0.82 (RESULTS.md). It also shows the price gap in our pool paid for those rebuilds many times over.

## The brief's questions, answered from our runs

- **When does a switch pay?** When the cache is already cold, or the price gap pays the rebuild back within 5 calls. Fusesoc, turn 3, is one example. The prefix was 3,564 tokens, under Google's 4,096 minimum, so staying on Flash-Lite had no cache to keep. Staying was estimated at $0.00104 and switching to Lightning at $0.00019, so the router switched. Over the run, the estimates came within 6% of reported usage (RESULTS.md).
- **Is changing effort cheaper than changing model?** Yes, but it isn't free with our providers. The next call kept its cache 80% of the time after an effort change, against 98% with no change. A model switch always starts cold.
- **Who assembles the context?** Pi does, everywhere except a sub-task. There, `delegate`'s guidelines require every file path, fact, constraint and the expected output format, because the child sees nothing else. Since version 9 the plugin changes no request outside sub-tasks. The only gate is the floor's blocked edit (DESIGN.md, Context integrity).
- **Can text in the task move the router?** Text can **raise** a floor, but never lower one. It can still move unfloored work. Words like "typo" or "docs" start a task on tier 1, and words like "refactor" or "security" start it on tier 3. So an attacker can either push a non-sensitive task onto the cheapest model, which risks a worse fix until a step-up signal fires, or push cost up, which stops at the $1.50 ceiling. They can't put `payments/` or `auth/` work below tier 3 (KNOWN_GAPS.md G17).
- **Are we measuring routing or labels?** Task success: the repository's own tests in Harbor's verifier, not difficulty labels. We started from "routing adds nothing". On quality, the data doesn't move us off it: 1 of 5 for each configuration, a different task each time. On cost, it does: 5.2× less than A.
- **What is the baseline doing for us?** A is the strongest model at **default** effort, which is what Copperline runs today, not a maximum-effort straw man. B shows that the cheapest model alone isn't automatically cheapest per task: it looped on one task until the timeout.
- **Weakest term of code confidence:** Evidence (5 tasks, one run each); see DESIGN.md.
- **Harness routing** is out of scope, as the brief says: everything here runs inside Pi.

**Credits:**
- Harbor and Pi are used as published.
- We read [pi-jev-router](https://www.npmjs.com/package/pi-jev-router) (MIT) and Pi's `examples/extensions/subagent/` for the extension API and the sub-agent process model, and copied no code from them.
- Everything in `router/`, `bench/`, `scripts/` and `interim/` is ours, written with AI coding agents and checked by us against the code and the run files.

## How the router decides

Pool history: Groq gpt-oss as tier 1 until 9 December, then NVIDIA Nemotron 3.5 Lightning. Gemini 3.1 Pro, then Gemini 4 Hydrogen, as tier 3 until 11 December. Then policy 8, above, because Gemini's free tier allows only about 20 requests a day. The `llm` engine's advisor is Nemotron 3.5 Lightning. All thresholds, with the reason for each, are in [router/policy.json](router/policy.json).

1. **Two engines, one policy.** An engine only gives advice (tier, effort, confidence). `rules` reads the task text and run signals; `llm` sends the same signals to a cheap advisor model and falls back to `rules` if the call fails or returns invalid JSON (logged as `llm>rules`). Both go through the same `decide()` in [router/policy.ts](router/policy.ts), so neither engine can break a floor, the cost ceiling or the payback check. Advice below `minConfidence` never moves the model.
2. **Floors.** If `payments` or `auth` appears as a path segment in the ticket, in any tool call or among the files changed in git, no call goes below tier 3 for the rest of the task. An `edit`/`write` under a floored path on a cheaper model is blocked before it runs, the model is switched, and the agent is told to make the edit again.
3. **The first call follows the task analysis.** Nothing is cached yet, so switching then costs nothing: an easy ticket (typo, docs, rename…) starts on the cheapest tier, a hard one (race, migration, refactor…) on the top tier, an unclear one on the middle tier (`firstCall.unsureTier`), whatever model Pi was started with. A floor in the ticket still wins. A wrong "easy" guess is caught by the step-up rules below.
4. **Stay vs switch, mid-task.** A step-down needs 3 clean turns and confident advice. The router then compares the estimated cost of the next 5 calls on each tier: the first call on a new model pays for the whole prefix uncached (the cache rebuild), later calls are priced at the cache hit rate the provider actually reported in this session (`cacheHitPrior` until there is data). Prefixes below a provider's cache minimum (Google: 4,096 tokens) are priced uncached. If no cheaper tier pays back, it keeps the model and lowers only the effort (`effort_only_no_payback`).
5. **A second chance before stepping up.** One failure never switches. Step up one tier only on repeated evidence: 2 failed commands in a row, tests still failing after 2 fix attempts (a failing run before any edit reproduces the bug and is not counted), 4 edits to one file without a passing test, or 10 turns with no edit and no passing test. After a step-up the counters reset, so the stronger model is judged on its own results.
6. **Errors.** After a one-off error (for example a malformed tool call), Pi's own retry stays on the same model. After a hard error (401/403/404/429, quota) or the same model failing twice, the router keeps that model out for 5 minutes (for the rest of the task on a daily quota or 402), so its next decision sends Pi's retry to the nearest tier that can take the call. The error text is kept in the decision record. The router never adds a message to the conversation.
7. **Compaction** makes every cache cold: the router clears its cache state, reads the new context size and decides again on cold prices.
8. **Provider limits.** Per-model request budgets and prefix limits: a model with no requests left this minute is skipped (never below a floor); if nothing else is allowed, the router waits for a slot instead of taking a 429.
9. **Gemini 3 and another model's history.** Gemini 3 rejects tool-call history without its own thought signatures, which Pi drops after a switch. The router doesn't edit the request: Gemini 3 takes calls only while no other model has answered in the task (`historyOk()`). Version 8 used a request placeholder instead.
10. **Sub-tasks.** The `delegate` tool runs a self-contained spec in a fresh Pi process (no warm cache to lose), on the tier for its stated difficulty, raised to any floor. The child is started with `PI_ROUTER_CHILD` set, so a router that Pi auto-loads in the child stays on the model the parent chose and cannot delegate again (before 9 December the child routed on its own and could go below the parent's floor or pin).

## Engineer controls and logs

- `/route` shows the last 5 decisions with their reasons. `/route off` pins `pinnedModel` and stops routing; `/route on` resumes.
- Every decision is one JSONL line in `~/.pi/router/decisions.jsonl` (or `$PI_ROUTER_TRACE_DIR`): inputs, engine advice (and the advisor's own cost), rule, from/to model, effort, estimated cost of staying and switching, then the model that actually served the next call (`appliedAtThisCall`), its token usage, cost and latency. Other events: `loaded`, `edit_blocked`, `switch_failed`, `rate_wait`, `compaction`, `subtask` (and in version 8's held-out traces `provider_fix`), `route_off`, `route_on` and one `receipt` per task (model mix, cost, cache hit rate, estimated cost pinned to one model, estimated vs billed cost of routed calls).

## Running it

Pi runs only in a container: it has no permission prompts and extensions get full machine access. Keys come from your shell environment and are never written to a file.

```sh
docker build -f Dockerfile.pi -t pi-sandbox .
# offline tests (fake Pi events, real plugin code, no API calls)
docker run --rm -v "${PWD}:/workspace:ro" --entrypoint sh pi-sandbox -c 'mkdir -p /node_modules && ln -s $(npm root -g)/@earendil-works/pi-coding-agent/node_modules/typebox /node_modules/typebox; node /workspace/router/test.mjs'
# live check against the real providers, with pass/fail assertions
docker run --rm -e GEMINI_API_KEY -e NVIDIA_API_KEY -v "${PWD}:/workspace:ro" -v "${PWD}/traces/development:/root/.pi/router" --entrypoint sh pi-sandbox /workspace/scripts/live-check.sh
# held-out runs, one configuration at a time (A, B, Best), then the figures:
#   see the header of bench/final.sh;  python bench/results.py heldout
```

In your own Pi: `pi -e ./router/index.ts`, or copy `router/` to `~/.pi/agent/extensions/router/`.

## Development results (9 December, small custom task; not the held-out evaluation)

All on 9 December 2026, with a free-tier Gemini key (tier 3 Gemini 4 Hydrogen, tier 2 gemini-3.5-flash-lite, tier 1 NVIDIA Nemotron 3.5 Lightning). "Pinned" is the router's estimate of the same calls on the tier-3 model alone.

| Check | Result |
|---|---|
| Offline suite, `router/test.mjs` | 74/74 pass (12 Dec, policy 9) |
| Live check, `scripts/live-check.sh`, rules engine | 6/6 pass: Nemotron from the first call (`task_analysis`), 13 of 15 calls on it, Hydrogen at payments/, every switch applied at the next call; $0.0086 vs $0.0367 pinned to Hydrogen. With Flash-Lite as tier 3 before: $0.0014 vs $0.0058 |
| Live check, `engine: "llm"` (before first-call analysis) | 6/6 pass; 14 of 15 decisions from the advisor (one timed out and fell back to rules); advice took a median of 12 s, so the run took about 5 minutes; $0.0043 vs $0.0075 pinned |
| Harbor 0.28, `bench/run.sh` on `docs-then-payments` | reward 1.0; 13 of 16 calls on Nemotron, Hydrogen at payments/, no errors; $0.013 vs $0.037 pinned to Hydrogen |

Earlier runs with Groq gpt-oss as tier 1 (live check and Harbor, also passing) are recorded in SOURCES.md; Groq's rate limits and tool-call errors are why it was replaced.

Not yet observed live: compaction (tested offline only). Details and caveats: [interim/SOURCES.md](interim/SOURCES.md), "Observed".
