# Results: held-out run, 12 December 2026

Three configurations ran the same 5 held-out SWE-rebench tasks (ids in [HELDOUT.md](HELDOUT.md), given by the tutor) through Harbor 0.28.0 with Pi 1.8.0. A task passes when the task's own hidden tests pass (verifier reward 1.0).

| Config | What it is |
|---|---|
| **A** | Pi pinned to the strongest model in the pool, NVIDIA Nemotron 3 Ultra 550B, default effort, no router |
| **B** | Pi pinned to the cheapest model, NVIDIA Nemotron 3.5 Lightning 30B, no router |
| **Best** | Pi with `router/` (policy v8, engine `rules`), pool: Ultra (tier 3), Gemini 3.1 Flash-Lite (tier 2), Lightning (tier 1) |

Every figure below is computed by `python bench/results.py heldout` from the committed run files in `runs/{A,B,Best}/`. Nothing is typed in by hand.

**Money.** All runs were on free tiers, so we paid **$0**. Costs are at **list price** (the `prices` in `router/policy.json`, USD per million tokens): what the same tokens would cost on a paid key. The NVIDIA prices are OpenRouter's for the same models.

## Summary

| Config | Passed | USD per passed task | of which: cached input | uncached input | output | USD total | Cache hit rate | Median latency per call (s) | Median wall-clock per task (min) | Switches | LLM calls |
|---|---|---|---|---|---|---|---|---|---|---|---|
| A | 1/5 | 2.1043 | 1.4822 | 0.4670 | 0.1551 | 2.1043 | 0.941 | 4.8 | 19.1 | 0 | 362 |
| B | 1/5 | 0.8085 | 0.7233 | 0.0588 | 0.0264 | 0.8085 | 0.984 | 3.2 | 12.7 | 0 | 936 |
| Best | 1/5 | **0.4017** | 0.0729 | 0.2846 | 0.0442 | **0.4017** | 0.818 | **2.7** | **10.2** | 51 | 296 |

- **At the prices we paid:** **$0.00 per passed task for A, B and Best**, and $0.00 each for cached input, uncached input and output. Both keys are free tier with no billing set up. The table uses list prices so the configurations can be compared.
  - Pi's own cost field is a catalogue figure, not a bill. It is $0 for the NVIDIA calls and $0.244 in total for Best's Gemini calls (recorded as `billedUsd`), because Pi prices Gemini from its built-in catalogue even on a free key.
- *USD per passed task* = all spend on the 5 tasks (failed tasks included) ÷ tasks passed. It is split into what was spent on cached input, uncached input and output.
- *Cache hit rate* = cached input tokens ÷ all input tokens.
- *Latency per call* = Pi's session timestamp for the finished message minus the request's start timestamp.
- *Wall-clock* = Harbor's `started_at` to `finished_at` for the trial (environment start and tests included).
- *Switches* = changes of model between consecutive LLM calls in the session.

## Per task

| Task | Config | Outcome | LLM calls | USD | Wall-clock (min) | Switches | Model mix (calls) | Run files |
|---|---|---|---|---|---|---|---|---|
| nesquena__hermes-webui-330_interface | A | fail | 136 | 1.1261 | 26.6 | 0 | Ultra: 136 | `runs/A/2026-12-12__10-22-11/nesquena__hermes-webui-330_inter__ewataHM` |
| pyinfra-dev__pyinfra-1679_interface | A | **pass** | 95 | 0.4709 | 26.7 | 0 | Ultra: 95 | `runs/A/2026-12-12__10-49-45/pyinfra-dev__pyinfra-1679_interf__wf2taZD` |
| copier-org__copier-2646 | A | fail | 99 | 0.4678 | 19.1 | 0 | Ultra: 99 | `runs/A/2026-12-12__11-17-38/copier-org__copier-2646__Er7VUbj` |
| olofk__fusesoc-776_interface | A | fail (ended by 429s) | 12 | 0.0136 | 3.2 | 0 | Ultra: 12 | `runs/A/2026-12-12__12-45-42/olofk__fusesoc-776_interface__ZtUFEWJ` |
| sigma67__ytmusicapi-909_interface | A | fail (ended by 429s) | 20 | 0.0259 | 2.7 | 0 | Ultra: 20 | `runs/A/2026-12-12__12-49-40/sigma67__ytmusicapi-909_interfac__7EzyZM4` |
| nesquena__hermes-webui-330_interface | B | fail | 65 | 0.0422 | 11.1 | 0 | Lightning: 65 | `runs/B/2026-12-12__10-22-21/nesquena__hermes-webui-330_inter__c4dgxAM` |
| pyinfra-dev__pyinfra-1679_interface | B | fail | 58 | 0.0210 | 12.5 | 0 | Lightning: 58 | `runs/B/2026-12-12__10-34-49/pyinfra-dev__pyinfra-1679_interf__BvU9484` |
| copier-org__copier-2646 | B | fail | 97 | 0.0431 | 31.7 | 0 | Lightning: 97 | `runs/B/2026-12-12__10-49-21/copier-org__copier-2646__RijkNhj` |
| olofk__fusesoc-776_interface | B | **pass** | 55 | 0.0142 | 12.7 | 0 | Lightning: 55 | `runs/B/2026-12-12__11-22-33/olofk__fusesoc-776_interface__sh2aPVF` |
| sigma67__ytmusicapi-909_interface | B | fail (AgentTimeoutError, 3000 s) | 661 | 0.6880 | 54.3 | 0 | Lightning: 661 | `runs/B/2026-12-12__11-36-29/sigma67__ytmusicapi-909_interfac__a9DGH7H` |
| nesquena__hermes-webui-330_interface | Best | fail | 44 | 0.1090 | 6.9 | 7 | Flash-Lite 10, Ultra 1, Lightning 33 | `runs/Best/2026-12-12__12-24-38/nesquena__hermes-webui-330_inter__7HCe9WA` |
| pyinfra-dev__pyinfra-1679_interface | Best | fail | 56 | 0.0330 | 10.5 | 7 | Flash-Lite 10, Ultra 2, Lightning 44 | `runs/Best/2026-12-12__11-34-00/pyinfra-dev__pyinfra-1679_interf__yu6kbmV` |
| copier-org__copier-2646 | Best | fail | 85 | 0.1011 | 18.1 | 13 | Flash-Lite 26, Ultra 3, Lightning 56 | `runs/Best/2026-12-12__11-45-37/copier-org__copier-2646__NKvT2wM` |
| olofk__fusesoc-776_interface | Best | **pass** | 26 | 0.0432 | 6.0 | 8 | Flash-Lite 11, Ultra 5, Lightning 10 | `runs/Best/2026-12-12__12-04-57/olofk__fusesoc-776_interface__vLQQVFL` |
| sigma67__ytmusicapi-909_interface | Best | fail | 85 | 0.1154 | 10.2 | 16 | Flash-Lite 20, Ultra 5, Lightning 60 | `runs/Best/2026-12-12__12-12-16/sigma67__ytmusicapi-909_interfac__Jq79Mke` |

## What it saves

- **Spend.** On the same 5 tasks, Best spent **$0.40 at list price, against $2.10 for A (5.2× less) and $0.81 for B (2.0× less)**. Each configuration passed 1 of 5, so USD per passed task follows the same ratios.
- **Like for like.** A's two 429-ended tasks were cheap, which makes A's total look smaller than it would be. On the three tasks where A ran to the end (hermes, pyinfra, copier), A spent $2.0648 and Best spent $0.2431, **8.5× less**.
- **Router's own estimate.** Each Best receipt estimates what its calls would have cost pinned on Ultra. The 5 receipts add up to $1.40 against $0.40 actual. Its switch estimates were close: estimated $0.428 against actual $0.402 for the routed calls (7% over).
- **Why B isn't the cheapest.** B, the cheapest model, spent twice as much as Best. On ytmusicapi Lightning looped for 661 calls until the 3000 s agent timeout ($0.69 of B's $0.81). Best on the same task started on Flash-Lite, stepped up 6 times on `no_progress` and stopped by itself after 85 calls.
- **Speed.** Best's median latency per call was 2.7 s, against 4.8 s for A and 3.2 s for B. Its median wall-clock per task was 10.2 minutes, against 19.1 and 12.7.
- **Resilience to rate limits.** NVIDIA returned 429s on Ultra (see [FAILURES.md](FAILURES.md) F1). Pinned A had nowhere to go: two of its tasks ended after 12 and 20 calls, on all three attempts. Best got NVIDIA 429s on copier and fusesoc. On copier the 429 came from Ultra at 11:49:50; the router kept Ultra out for 5 minutes and went on with Lightning (decisions turns 7–10). Both trials ran to the end, and fusesoc passed.

## What it costs

- **Quality, task by task.** A solved pyinfra; Best did not. On pyinfra Best used Ultra for only 2 of 56 calls: it stepped down to Lightning after clean turns and never saw a failing-test signal that would send it back up. That one task is the price of the savings in this run.
- **Cache.** Best's cache hit rate was 0.818, against 0.941 for A and 0.984 for B. Every switch starts a cold prefix on the new model. The switch rule prices this in (stay versus switch over 5 calls), but 51 switches across 5 tasks still cost cache hits. Most of Best's spend is uncached input ($0.28 of $0.40), the reverse of A and B.
- **Switch churn.** Best averaged about 10 model switches a task: 21 `step_down`, 14 `step_up:no_progress` and 7 `step_up:failed_commands` decisions. Another 12 decisions ended in `…>model_unavailable`. Mostly these came from the router's own budget of 5 requests a minute for Gemini (`limits` in `policy.json`): when Flash-Lite's budget ran out, the router took the next free tier, often Ultra, then stepped back down. On pyinfra that happened twice (turns 12 and 25). The free tier's small Google limit causes churn that a paid key wouldn't.

## Switch estimates against the usage the provider reported

Before each call, the router logs its estimate for the next call on the chosen model (`estimateUsd.switch` in `decisions.jsonl`). After the call, the same record gets the usage the provider reported (`actual`, priced at list price). The comparison below covers every Best call that returned usage; the 4 errored calls are left out. It is computed by `estimates()` in `bench/results.py`.

| Decisions | n | Estimated USD (sum) | Reported USD (sum) | Reported ÷ estimated | Median abs. error per call |
|---|---|---|---|---|---|
| stayed on the same model | 237 | 0.2702 | 0.2369 | 0.88 | 25% |
| switched model | 55 | 0.1579 | 0.1648 | 1.04 | 31% |
| all | 292 | 0.4281 | 0.4017 | 0.94 | 25% |

- **Totals.** Over the whole run the estimates were within 6% of reported usage. Switches were underestimated by 4%: the first call on a new model is priced cold, and it was cold.
- **Single calls.** The error is larger, 25% at the median. The estimate prices the next call on the *last* prompt size, but a tool result can grow the prompt before the call goes out.

**One switch decision, worked through** (Best, fusesoc, turn 3, `runs/Best/2026-12-12__12-04-57/…/decisions.jsonl`):
- **Situation.** The model was Flash-Lite (tier 2) after 3 clean turns, and the rules engine advised tier 1 at confidence 0.65. The prefix was 3,564 tokens, below Google's 4,096-token cache minimum, so staying on Flash-Lite could not hit the cache.
- **Estimate for the next call.** Staying cost $0.00104 (3,564 × $0.25/M uncached, plus output). Switching to Lightning cost $0.00019 (cold at $0.05/M).
- **Over the 5-call payback horizon.** Tier 1 came to $0.00068, against $0.00519 for tier 2 and $0.00711 for tier 3, so the rule was `step_down`. `appliedAtThisCall: true`: the next call went to Lightning.
- **Reported.** The prompt had grown to 8,337 tokens (a tool result), all uncached as predicted, so the call cost $0.00047. That is 2.5× the estimate, because of the growth, and still less than half the cost of staying.

**Effort against model.** The question in DESIGN.md: does changing effort on the same model keep the cache? These are consecutive calls on the same model with the prefix above the cache minimum.

| Consecutive calls on the same model | Calls | Next call reported cached tokens |
|---|---|---|
| effort unchanged | 174 | 170 (98%) |
| effort changed | 50 | 40 (80%) |

A change of effort kept the cache on 80% of calls, against 98% with no change. It costs less than a switch of model, which always starts cold, but it isn't free. The policy treats an effort change as free (`effort_only_no_payback`), and that is an approximation; see KNOWN_GAPS.md.

## How sure we are

- **Five tasks, one pass each.** Pass rates of 1/5, 1/5 and 1/5 can't tell the configurations apart on quality. The pass falls on a different task for each configuration (A pyinfra; B and Best fusesoc).
- **What the data does support:** the spend and latency differences, because they are large (5–8× on spend) and show on every task. Best was cheaper than A on each of the 3 tasks where A ran to the end (4.6× to 14×), and cheaper than B only on ytmusicapi, which decides that total.
- **One run per configuration and task.** There are no repeats, so there is no variance estimate.

## How the run went (every attempt is kept)

| What | Where | Counted? |
|---|---|---|
| A, fusesoc and ytmusicapi, attempts 1 and 2: ended by NVIDIA 429s. Attempt 1 ran in parallel with B and Best on the same key; attempt 2 overlapped Best only partly. | `runs/A-ratelimited/` (4 trials) | No. Rerun under the rule below. |
| A, fusesoc and ytmusicapi, attempt 3: run alone, still ended by 429s (12 and 20 calls) | `runs/A/2026-12-12__12-45-42`, `…12-49-40` | **Yes**, as fails. Three attempts failed the same way, so this is how pinned Ultra behaves on this key, not bad luck. |
| Best on the Mistral pool (before tier 2 moved to Gemini) | not committed (partial; Mistral returned 402) | No. Different pool. |
| Best, hermes, attempt 1: Harbor's start-up check failed ("Docker daemon is not running"); no trial was created | launcher log only | No. Rerun at 12:24. |

**Rerun rule, the same for every configuration:** a trial is rerun only when it ended before the agent did its work because of the provider (429) or the harness. No B or Best trial met it. B's and Best's trials had single 502s and timeouts that Pi retried, and all ran to the end.

## Reproduce

```sh
# keys in an env file outside the repo; never committed
docker run --rm --env-file <keys.env> -e CONFIG=A|B|Best -e MEMORY_MB=2048 \
  -v /var/run/docker.sock:/var/run/docker.sock -v <repo>:<same path as the daemon sees it> -w <that path> \
  docker:cli sh bench/final.sh
python bench/results.py heldout
```
