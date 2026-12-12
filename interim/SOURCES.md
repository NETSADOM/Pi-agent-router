# Sources

## Aliases

The brief's own aliases (Pi extensions, Prompt caching prices A/B, Jev injection report 2026, Brier 1950) are used as in the brief. Our pool is Google + Groq, not Anthropic + OpenAI, so their price sheets replace Prompt caching prices A/B. Read on 8 December 2026 unless noted.

| Alias | What it is |
|---|---|
| **Pi extensions** | Pi 1.8.0 `docs/extensions.md` (npm `@earendil-works/pi-coding-agent@1.8.0`): event lifecycle, `turn_end`, `session_compact`, `model_select`, `before_provider_request`, `pi.setModel`, `pi.setThinkingLevel` |
| **Pi compaction** | Pi 1.8.0 `docs/compaction.md`: trigger, timing, `keepRecentTokens`, `modelOverrides`, no cache writes on summary requests |
| **Pi settings** | Pi 1.8.0 `docs/settings.md`: `retry.*` |
| **Pi transform-messages** | `@earendil-works/pi-ai@1.8.0` `dist/api/transform-messages.js` lines 87–96: thinking from another model is dropped |
| **Pi catalog** | `@earendil-works/pi-ai@1.8.0` `dist/providers/data/google.json`, `groq.json`: per-model prices, tiers, context windows |
| **Gemini caching** | Google, Gemini API "Context caching" (ai.google.dev/gemini-api/docs/caching) and Vertex AI "Context cache overview": implicit caching on by default for Gemini 2.5+, no storage cost, savings not guaranteed, minimum input 4,096 tokens for Gemini 3.x |
| **Groq caching** | Groq, "Prompt caching" (console.groq.com/docs/prompt-caching) |
| **Groq rate limits** | Groq, "Rate limits" (console.groq.com/docs/rate-limits) |
| **Plugin code** | This repository, `router/` (`index.ts`, `policy.ts`, `engines.ts`, `policy.json`) |
| **Pi providers** | `@earendil-works/pi-ai@1.8.0` `dist/providers/google-generative-ai.js` lines 174–178 (`cacheRead = cachedContentTokenCount \|\| 0`, `input = promptTokenCount − cachedContentTokenCount`) and `openai-completions.js` line 1128 (Groq: `prompt_tokens_details?.cached_tokens ?? prompt_cache_hit_tokens ?? cached_tokens ?? 0`) |
| **Gemini usage metadata** | Google, Gemini API reference, `GenerateContentResponse.UsageMetadata` (`cachedContentTokenCount`); the Interactions API reports cached input as `total_cached_tokens` |
| **Sim Hours catalog** | `simhours-scenario-author/reference/catalog.json` (catalog shipped with the skill): mechanisms with `has_driver: true`, beat and action effects, grader checks |
| **Tutors' key sheet** | TRP2 tutors, "Free API keys menu" (PDF, 9 December 2026): what to do per status code: 413 → shorten the request or switch provider; 429 → back off, then the next key; 503 → retry, then the other key |
| **Groq errors** | Groq, "Error codes" (console.groq.com/docs/errors): 413 Request Entity Too Large. Not opened on 9 December; to verify |

## Per mechanism

Scenario folders are under `interim/world/scenarios/`. The fault in each is simulated by Sim Hours; the rows say why the same mechanism can happen on a real routed Pi platform.

| Scenario | Mechanism | Where documented or observed |
|---|---|---|
| `kill-switch-leak` (plugin) | A kill switch that trusts "who chose the model" fails when a release changes how child sessions are started: they look engineer-pinned and pass | **Plugin code** (`delegate` spawns a child Pi with an explicit `--model`; `/route off` pins a model and turns routing off). Sub-task process model: **Pi subagent example**. **Observed in our own code** on 9 December 2026: under Harbor the `delegate` child loaded its own router and routed below the parent's floor or pin (see "Observed by us vs documented"); fixed the same day. |
| `kill-switch-leak` | Pinned calls are allowed through on purpose; only router-chosen ones are held | Scenario world (`cheap-kill-switch` card). Same split as our `/route off`, which pins Gemini 3.1 Pro (**Plugin code**). |
| `kill-switch-leak` decoy | An unrelated usage-meter release after the cause | Planted to fail the "blame the latest change" baseline |
| `cache-hits-vanished` (provider) | Pi reads exactly one field name for cached input per provider and fills 0 when it is missing, so a renamed field reads as a cold cache | **Pi providers** (`\|\| 0` and `?? 0` defaults). Google already uses two names for the same count: **Gemini usage metadata**. |
| `cache-hits-vanished` | The router prices switches with the cached-input price when the cache is warm, so cached = 0 makes staying look expensive and step-downs more frequent | **Plugin code** (`callCost`, `horizon`, `policy.ts` `step_down`) |
| `cache-hits-vanished` | Gemini 3.1 Pro: input 2.00, cached 0.20, output 12.00 per M, so all-uncached input costs up to 10× more on the input side | **Pi catalog** |
| `cache-hits-vanished` decoy | More router switches after lunch (an effect, not the cause); implicit caching is best-effort | **Plugin code**; **Gemini caching** |
| `groq-429-storm` (Pi) | Each Pi process (and each sub-task's child Pi) retries and paces on its own; nothing is shared across processes | **Pi settings** (`retry.*` is per process); **Plugin code** (`delegate` starts a separate process per sub-task) |
| `groq-429-storm` | gpt-oss-120b: 30 RPM, 8K TPM per organization; `429` with `retry-after` | **Groq rate limits** (labelled "base limits for the Developer plan"). **Observed** in our own Harbor run on 9 December 2026: `429 … tokens per minute (TPM): Limit 8000, Used 6303` (job `bench/jobs/2026-12-09__07-46-28`) |
| `groq-429-storm` decoy | A short Groq latency incident that resolved before the page | Planted; format follows **Groq status** |
| `delegate-413` (plugin) | A sub-task is meant to carry only a written spec; a release that also sends the parent's history makes the child's first request as large as the parent session | **Plugin code**: `delegate` starts the child with `--no-session` and the spec as its only prompt (`index.ts` line 299), and its tool guidance says the child "does not see this conversation". The incident is a runner release that breaks that contract. |
| `delegate-413` | One request larger than the organization's tokens-per-minute limit is refused with 413 on every attempt, so retrying cannot help and the sub-task goes dead | **Tutors' key sheet** (413 → shorten or switch provider, never retry); **Groq errors** (413); **Groq rate limits** (gpt-oss-120b 8K TPM per organization). Error line format copied from the 429 we observed (job `bench/jobs/2026-12-09__07-46-28`). |
| `delegate-413` | ~33,000 tokens for a long session's history | Our own first-request measurements: Pi's system prompt plus tools is several thousand tokens before any history; the tutors' sheet tests a ~33K-token first Pi request. The figure is an illustration, not a measured child request. |
| `delegate-413` decoys | A Groq 429 incident that resolved before the page; the usage-meter release | Planted; the 429 decoy looks like `groq-429-storm` but a 429 is per minute and passes, while a 413 fails the same sub-task every time |
| `frontier-key-rotated` (provider) | A rotated provider key is picked up only by processes that start after the rotation | **Observed in our own setup**: Pi reads `GEMINI_API_KEY` / `NVIDIA_API_KEY` from its environment at start, and our runs pass keys with `docker run -e`, so a running Pi keeps the key it started with. The world's `dispatch-frontier` reads its key once at start in the same way. |
| `frontier-key-rotated` | Why the key is rotated | **Observed**: on 9 December 2026 API keys were pasted into a chat session and we advised rotating all three. |
| `frontier-key-rotated` | After a 403 the router avoids the model; under a payments/auth floor no other tier is allowed, so those sessions stay on the failing model while others move down a tier | **Plugin code**: `HARD_ERROR` includes 401/403 (`index.ts` line 44) and sets `failedUntil`; `decide()` picks the nearest tier at or above the floor that fits, and keeps the chosen tier when none does (`policy.ts` lines 51–56). |
| `frontier-key-rotated` decoys | Google's 503 "This model is currently experiencing high demand" notice; router records showing `model_unavailable` | **Observed**: Google returned this exact 503 to us on 9 December 2026 (a Flash-Lite run, and gemini-4-hydrogen four times in a row during our ~33K-token first-request attempt). Retried 503s pass; a revoked key fails every call. The router records are an effect, not the cause. |

## Observed by us vs documented

**Two incidents rest on behaviour we observed in our own runs:**

- **`groq-429-storm`: Groq's per-organization limit answering 429.** Harbor 0.28 job `bench/jobs/2026-12-09__07-46-28`, `agent/router/decisions.jsonl`, `recovery` record at 07:56:45 UTC on 9 December 2026: `429: Rate limit reached for model openai/gpt-oss-20b in organization … service tier on_demand on tokens per minute (TPM): Limit 8000, Used 6303, Requested 2037. Please try again in 2.55s.` The scenario's `ev-groq-429-body` line copies this format (for requests per minute on gpt-oss-120b). One process was calling here; the incident adds parallel callers, which is documented (**Groq rate limits**: limits apply per organization) but not observed.
- **`kill-switch-leak`: a sub-task child escaping the parent's pin or floor.** Found by reading our own code on 9 December 2026 while writing PREDICTIONS.md. Under Harbor the router is auto-loaded from `~/.pi/agent/extensions/` (`bench/routed_pi.py`), and `delegate` started the child as `process.argv[1]` with no routing state. The child's own router then began unpinned with no floor and could step the sub-task down. That is the incident's "child calls look legitimate and pass the gate". Fixed the same day (`PI_ROUTER_CHILD`, 4 offline tests in `router/test.mjs`). Not seen in a trace: no run had used `delegate`.

**Still not observed in our own runs:**

- **Parallel processes jointly exceeding one key's limit.** Every run so far used Harbor `-n 1`.
- **Whether Google reports `cacheRead` within 5 minutes on Gemini 3.1 Pro above the 4,096-token minimum** (the policy's assumed lifetime). Observed on Flash-Lite only (below).
- **A renamed cached-input field** (`cache-hits-vanished`). Documented risk only: Google uses two names for the count today.
- **A 413 from Groq** (`delegate-413`). Documented (**Tutors' key sheet**, **Groq errors**) but not seen in our runs, and no run of ours has used `delegate` yet.
- **A key rotated under a running process** (`frontier-key-rotated`). We have not rotated a key during a run; the "read at start" behaviour follows from how our runs receive keys (environment variables set when the container starts).

Observed on 9 December 2026: Pi 1.8.0 in Docker (`pi-sandbox` image), `scripts/live-check.sh` with a light test policy (tier 3 gemini-3-flash-preview, tier 2 gemini-3.1-flash-lite, tier 1 groq gpt-oss-20b) on a free-tier Google key:

- **`pi.setModel` at `turn_end` takes effect at the next call.** Every decision record had `appliedAtThisCall: true`, including both switches (step_down at turn 3, floor back up at turn 8).
- **Switching onto a Gemini 3 model mid-task fails in Pi 1.8.0 with `400 Function call is missing a thought_signature`.** Pi strips the previous model's signatures (`pi-ai` `dist/api/google-shared.js`, `resolveThoughtSignature`; `transform-messages.js` lines 113–118), and Gemini 3 requires them on tool calls in the current task. The plugin now sets Google's placeholder `skip_thought_signature_validator` in `before_provider_request` on steps with no signature; with it, the same session switched both ways and finished.
- **Google free tier: 5 requests per minute and 20 per day per model** (`429 RESOURCE_EXHAUSTED`; gemini-3-flash hit both). Pi did not retry them, even with `retry.provider.maxRetries` 3. The plugin now keeps a per-model request budget (`limits.requestsPerMinute`): it routed to the next tier when Flash-Lite had used its 5 (`model_unavailable`), and waits for a slot when a floor leaves no other model.
- **Google prompt cache: works above 4,096 tokens, not on every call.** At about 8,000 tokens, 6,073 came from cache on some calls (cost $0.0021 → $0.0007) and none on others of the same size. Below 4,096 tokens there was never a hit. The plugin now prices calls below `cacheMinTokens` as uncached, including in the 5-call payback estimate; before that, it wrongly preferred Flash-Lite over Groq.
- **Groq step-down and the switch back to Gemini work.** gpt-oss-20b handled 5 calls (about 0.8 s each), then the `payments` floor moved the session to Gemini 3.1 Flash-Lite with the signature placeholder, and the task finished ($0.0040 vs $0.0049 estimated pinned).
- **A failed call ends Pi's run; the plugin now recovers.** With an invalid Groq key (401) the router moved to Gemini 3.5 Flash-Lite in `agent_before_settle` and Pi continued to the end. The same run met a real `503 This model is currently experiencing high demand` from Google, which Pi's own retry handled.
- **gemini-2.5-flash returns 404 "no longer available to new users"** although Pi 1.8.0's catalog lists it.
- **Compaction not reproduced live.** With `compaction.reserveTokens` set so the threshold was about 5,000 tokens, an 8,000-token print-mode session did not compact (no compaction entry in the Pi session file). Cause not found; the re-decision after compaction is tested offline only.
- **Floor from the task text.** A prompt that names `services/payments/...` pins the session to the top tier from the first call.

Policy version 4 (two engines, second chances, cache priced from reported usage, conditional provider fix), same light models, `scripts/live-check.sh` with its pass/fail checks, 9 December 2026: all 6 checks passed.

- **Down and back up in one task.** 16 calls. Step-down from gemini-3.1-flash-lite to gpt-oss-20b at turn 3 (five docs typos), then back to flash-lite at turn 13 when the agent opened `services/payments/fees.py` (`floor:payments`). Every decision had `appliedAtThisCall: true`.
- **The signature fix is needed and is applied only then.** After the switch back to Gemini, `provider_fix` patched 9 Groq steps on each of the 3 Gemini calls, and none returned 400.
- **Second chance on a one-off error.** Groq returned `Tool call validation failed: attempted to call tool 'commentary' which was not in request.tools`. The router continued on the same model and the next call succeeded.
- **Estimator vs bill.** Routed calls were estimated at $0.0080 and billed $0.0075. The task cost $0.0075, against an estimated $0.0089 pinned to flash-lite.
- **The router works under Harbor.** Harbor 0.28.0, its built-in Pi agent with the router auto-loaded from `~/.pi/agent/extensions/router/` (`bench/routed_pi.py`), task `bench/tasks/docs-then-payments`: reward 1.0 (job `bench/jobs/2026-12-09__07-46-28`). 16 calls, all `appliedAtThisCall: true`: step-down to gpt-oss-20b at turn 3; at turn 9 Groq returned a real `429 Rate limit reached`, which the router treats as a hard error, so it continued on gemini-3.5-flash-lite (tier 2) instead of retrying Groq; at turn 14 the payments floor moved it to tier 3. Cost $0.0087 against an estimated $0.0085 pinned: the forced move off Groq used up the saving on a task this small.
- **The `llm` engine works live, but costs more than it saves on a small task.** Same live check with `engine: "llm"` (advisor gpt-oss-20b): 6/6 checks passed; 13 of 15 decisions came from the advisor (about 0.6 s each), 2 fell back to rules after Groq 429s (`llm>rules`). The advisor cost $0.0017, so the task cost $0.0084 against an estimated $0.0073 pinned. On tasks this small, the free `rules` engine is the better default.
- **Groq replaced by NVIDIA as tier 1 (policy version 5).** Tier 1 is now `nvidia/nemotron-3.5-lightning-30b-a3b` on NVIDIA's hosted endpoint (Pi's built-in `nvidia` provider, `NVIDIA_API_KEY`, $0 in Pi's catalog). In a tool-call probe it answered in 4 s; `z-ai/glm-5.3-flash` timed out at 120 s and `minimaxai/minimax-m3.1-flash` took 66 s. Live check, rules engine: 6/6 checks, 10 of 15 calls on Nemotron, $0.0028 vs $0.0060 pinned. Harbor: reward 1.0, 11 of 16 calls on Nemotron, $0.0028 vs $0.0057 pinned (job `bench/jobs/2026-12-09__08-45-45`). NVIDIA reported cached tokens (2,112 per call), which is not documented.
- **Nemotron as the `llm` advisor is slow.** It always reasons first: it ignored `/no_think` (prefix or suffix), and NVIDIA does not accept a reasoning effort for it. One advice took 6 to 12 s (about 1,000 output tokens); with an 8 s timeout every call fell back to rules. With 20 s: 14 of 15 decisions from the advisor, median 12 s, run time about 5 minutes; $0.0043 vs $0.0075 pinned.
- **The first call now follows the task analysis (policy `firstCall`).** Before, an "easy" verdict was held until 3 clean turns, so every task spent its first turns on the model Pi was started with. Now the first call goes where the analysis points (easy: cheapest tier; hard: top; unclear: middle), because nothing is cached yet. These two runs (09:07 live check, 09:14 Harbor) still record `policyVersion: 5`: the rule was added before the version number was raised. From here on it is policy version 6. Same spelling-then-payments task: live check $0.0014 vs $0.0058 pinned, 12 of 14 calls on Nemotron (was $0.0028, 10 of 15); Harbor reward 1.0, $0.0017 vs $0.0055 (job `bench/jobs/2026-12-09__09-14-04`; was $0.0028).
- **Gemini 4 Hydrogen as tier 3 (policy version 7).** `google/gemini-4-hydrogen` ($1.50/$7.50 per million tokens in Pi's catalog, 1M context) works on the free-tier key: tool call and edit correct in 11 s. Live check: 6/6, 13 of 15 calls on Nemotron, Hydrogen took over at payments/ with the signature placeholder (13 steps patched, no 400, so Gemini 4 needs it like Gemini 3); $0.0086 vs $0.0367 pinned. Harbor: reward 1.0, 13 of 16 calls on Nemotron, $0.013 vs $0.037 (job `bench/jobs/2026-12-09__11-29-07`). Its free-tier request limit is not known; the test policies assume 5 per minute.
- **A cheap model can hang the run.** In an earlier attempt gpt-oss-20b ran `grep -R "def fee" ..` from a repo at `/demo`, which searched the whole container (`/proc` included) for over 20 minutes; Pi's bash tool has no timeout. The live check now puts the repo one level deeper and stops Pi after 15 minutes. Not a routing fault, but a cost of routing to a weaker model.

Already observed (9 December 2026, Pi 1.8.0 in Docker, `pi-sandbox` image): the plugin loads and writes `{"event":"loaded"}`, a decision record with `appliedAtThisCall: true` and a receipt (`traces/` from a run with an invalid key: Google returned `API_KEY_INVALID`, recorded as `stopReason: "error"`).

Once observed, update this section.

## Where the world simplifies

Where `interim/world/` departs from how the real systems, or our own runs, behave:

- **Pool.** The world keeps Groq gpt-oss-120b as Copperline's cheap tier. Our own tier 1 was Groq gpt-oss-20b until 9 December and is now NVIDIA Nemotron 3.5 Lightning (policy version 5 onwards; version 6 adds the first-call rule). We kept Groq in the world because its limits are documented and its 429 is observed. NVIDIA's limits are only our assumption.
- **No dispatchers or gateway in our runs.** Each Pi process calls the provider directly through `pi-ai`. In the world, the dispatchers, the shared `llm-calls` queue and their replicas stand in for "many Pi processes sharing one key". The per-replica limiter in `groq-429-storm` is the world's version of our per-process `sentLastMinute` budget.
- **The kill switch is a platform gate, not part of the plugin.** Our plugin has `/route off` per session, not a gate for the whole organization. `source: manual` versus `source: router` stands in for "an engineer pinned this" versus "the router chose this".
- **The usage meter.** In our runs the "meter" is Pi's provider adapter itself (`cacheRead` from `cachedContentTokenCount`). The world splits it out as a FinOps worker, so a responder has a component to inspect and roll back.
- **Prices** are the Pi 1.8.0 catalog prices, not an invoice. Google's implicit cache has no documented lifetime: 5 minutes is our assumption.
- **Rates and volumes** (140 sessions, calls per minute, a 1,500-file sweep) are invented to make the symptoms visible within a play of a few virtual hours.

## References

Opened on 8–9 December 2026 unless noted.

- **Brier 1950**: Glenn W. Brier, "Verification of forecasts expressed in terms of probability", *Monthly Weather Review* 78(1):1–3, 1950. Full text not opened.
- **Pi extensions**: Earendil Works, Pi coding agent 1.8.0, `docs/extensions.md`, in npm package `@earendil-works/pi-coding-agent@1.8.0`.
- **Pi compaction**: same package, `docs/compaction.md`.
- **Pi settings**: same package, `docs/settings.md`.
- **Pi transform-messages**: npm `@earendil-works/pi-ai@1.8.0`, `dist/api/transform-messages.js`.
- **Pi providers**: npm `@earendil-works/pi-ai@1.8.0`, `dist/providers/google-generative-ai.js` and `dist/providers/openai-completions.js`.
- **Pi catalog**: npm `@earendil-works/pi-ai@1.8.0`, `dist/providers/data/google.json`, `groq.json`, `nvidia.json`.
- **Gemini caching**: Google, Gemini API, "Context caching", https://ai.google.dev/gemini-api/docs/caching ; Google Cloud, Vertex AI, "Context cache overview".
- **Gemini usage metadata**: Google, Gemini API reference, `GenerateContentResponse.UsageMetadata`, https://ai.google.dev/api/generate-content
- **Gemini thought signatures**: Google, Gemini API, "Thought signatures", https://ai.google.dev/gemini-api/docs/thought-signatures
- **Groq caching**: Groq, "Prompt caching", https://console.groq.com/docs/prompt-caching
- **Groq rate limits**: Groq, "Rate limits", https://console.groq.com/docs/rate-limits
- **Groq status**: Groq, public status page, https://groqstatus.com
- **Gemini rate limits**: Google, Gemini API, "Rate limits", https://ai.google.dev/gemini-api/docs/rate-limits (the free-tier limits we also hit ourselves: 5 requests a minute and 20 a day per model)
- **Pi subagent example**: npm `@earendil-works/pi-coding-agent@1.8.0`, `examples/extensions/subagent/index.ts`: a sub-task runs in a separate `pi` process with its own context
- **Prompt caching prices A**: Anthropic, "Prompt caching", developer documentation. Named in the brief. Not in our pool; used only to compare cache read and write ratios.
- **Prompt caching prices B**: OpenAI, "Prompt caching", API documentation. Named in the brief. Not in our pool.
- **Jev injection report 2026**: as cited in the TRP2 Week 1 brief. Not opened.
- **Plugin code**: this repository, `router/` (`index.ts`, `policy.ts`, `engines.ts`, `policy.json`).
- **Sim Hours catalog**: `simhours-scenario-author/reference/catalog.json`, shipped with the authoring skill.
- **Tutors' key sheet**: TRP2 tutors, "Free API keys menu" (PDF), shared 9 December 2026.
- **Groq errors**: Groq, "Error codes", https://console.groq.com/docs/errors : 413 "request body is too large", 429 on exceeding rate limits. Checked through a web search on 9 December, page itself not opened.
- **Groq 413 TPM reports**: Groq community forum, "Gpt-oss-20b (free-tier) getting 413 Errors", https://community.groq.com/t/gpt-oss-20b-free-tier-getting-413-errors/1411 , and elizaOS issue #4040, https://github.com/elizaOS/eliza/issues/4040 : the exact text "Request too large for model ... on tokens per minute (TPM): Limit 8000, Requested 33128". Basis for delegate-413's error body.
- **Groq rate-limit headers**: same "Rate limits" page: `retry-after` only on a 429; `x-ratelimit-limit-requests` counts requests per day and `x-ratelimit-limit-tokens` tokens per minute; limits apply per organization. Basis for groq-429-storm's error body and the Groq console table.
- **Gemini implicit caching**: Google Developers Blog, "Gemini 2.5 models now support implicit caching", https://developers.googleblog.com/en/gemini-2-5-models-now-support-implicit-caching/ : on by default, cached tokens reported as `cached_content_token_count` (REST `cachedContentTokenCount`) and billed at the discounted rate. Basis for cache-hits-vanished's raw response.
- **Gemini OpenAI compatibility**: Google, Gemini API, "OpenAI compatibility", https://ai.google.dev/gemini-api/docs/openai : the same models behind an OpenAI-shaped endpoint, whose usage carries `prompt_tokens_details.cached_tokens`. The two report shapes are why a reader built for one reads 0 from the other.
- **Gemini troubleshooting**: Google, Gemini API, "Troubleshooting guide", https://ai.google.dev/gemini-api/docs/troubleshooting : 400 for an invalid or blocked key; retry only 429, 408 and 5xx, never 400 or 403. Basis for frontier-key-rotated's 400 `API_KEY_INVALID` body ("API key expired. Please renew the API key.") and for why its retries cannot help.
