# Failures

What went wrong in the final week, from the committed run files. Then the interim predictions (`PREDICTIONS.md`, frozen on 9 December) scored against what happened.

## 1. Failures seen in the held-out runs (12 December)

| # | What happened | Where it shows | What we did |
|---|---|---|---|
| F1 | **NVIDIA 429s on Ultra; the pinned config can't get round them.** A, B and Best ran in parallel, three Pi processes on one NVIDIA key. From about 11:43 UTC, NVIDIA returned `429 Too Many Requests` on Ultra. A (pinned to Ultra, no router) has no fallback: its `fusesoc` and `ytmusicapi` trials ended after 23 and 8 calls. Rerun at 12:33 with only Best's last task still running, they ended the same way. Rerun a third time at 12:45 with nothing else running, they ended again (12 and 20 calls). A one-off probe right after returned 200, so the limit comes in bursts: a single Pi agent's own pace (a call every 1–5 s) is enough on its own to trigger it. Best got a 429 from Ultra in the shared minute (11:49:50), kept Ultra out for 5 minutes and went on; none of its trials ended early. | `runs/A-ratelimited/` (attempts 1 and 2, 4 trials); attempt 3 in `runs/A/2026-12-12__12-45-42` and `…12-49-40`. Best: `runs/Best/2026-12-12__11-45-37/copier-org__copier-2646__NKvT2wM/agent/pi/sessions/*.jsonl` (the 429) and `agent/router/decisions.jsonl` turn 7 (`stopReason: error`), then turns 8–10 (`step_down`, `…>model_unavailable`) | We counted attempt 3 as A's result (fail), since three attempts failed the same way. Lesson: on a free key, `limits` for Ultra (40 a minute, assumed) is too high, and it ought to come from the provider's 429 rate rather than an assumption. |
| F2 | **The router keeps the 429 text out of its decision record.** The decision record for the failed call shows `stopReason: "error"` but not the message. The text is only in Pi's session file. A responder reading `decisions.jsonl` alone can't tell a 429 from a malformed tool call. | `router/index.ts`, `message_end`: `lastError` is set, but `trace({...pending, …})` writes no `error` field | Not changed during the held-out run, so all Best trials ran the same code. Next fix: write `lastError.message` into the record. |
| F3 | **Harbor "Docker daemon is not running" on Best's first task.** It was a one-off failure of Harbor's start-up check; the next task in the same loop started normally. | `scratchpad` launcher log (not committed); no trial dir was created | `hermes` reran for Best after the other four. |
| F4 | **Slow network: Harbor couldn't be installed.** On 12 December, `pip install harbor==0.28.0` inside `docker:cli` timed out twice. | — | `bench/final.sh` can unpack a tar of Python + Harbor mounted at `/harbor-py.tar` (files only, copied from a running launcher; no environment and no keys). |
| F5 | **Connect timeouts and 502s from NVIDIA.** These were single calls that Pi retried. A's `copier` session has 24 errored calls (`Connect Timeout Error`), A's and B's `hermes` sessions have 502 Bad Gateway. | `agent/pi/sessions/*.jsonl` of those trials | None needed. The trials ran to the end (95–136 calls), so they count. |
| F6 | **Gemini's free budget forces hops to Ultra.** The router allows Flash-Lite 5 requests a minute (`limits`). When they ran out, 12 decisions ended in `…>model_unavailable` and took the next free tier, often Ultra, then stepped back down. That adds switches and cold prefixes. | `runs/Best/*/…/decisions.jsonl` (e.g. pyinfra turns 12 and 25: `stay>model_unavailable` Flash-Lite → Ultra, then `step_down`) | Counted in RESULTS ("What it costs"). Fix: when tier 2 is out of budget, prefer staying on tier 1 to stepping up. |
| F7 | **Gemini 503 "model is currently overloaded".** It happened once on Best's ytmusicapi; Pi retried. | `runs/Best/2026-12-12__12-12-16/…/agent/pi/sessions/*.jsonl` | None; the trial ran to the end. |

**Matched to the interim scenarios.**
- **F1 → `groq-429-storm`:** the same mechanism, per-process pacing against a limit counted per key, shown on NVIDIA. Scored as happened in §3.
- **F6** is the same per-model budget working as designed, and it doesn't fail a task.
- **F2** made F1 harder to diagnose from router records, which is the "responder sees the symptom first" point of that scenario.
- **F3, F4, F5 and F7** are harness, network or provider failures, not the plugin's, and no scenario covers them.
- **`cache-hits-vanished`, `kill-switch-leak` and `frontier-key-rotated`:** no failure matched them (§3).

## 2. Failures before the held-out run (11–12 December)

| # | What happened | Fix |
|---|---|---|
| P1 | Debian's `docker.io` has no `docker compose` plugin, so every trial failed with `RuntimeError: Docker compose command failed`. | Launch from the `docker:cli` image (`bench/final.sh` header). |
| P2 | Network at about 79 KB/s overnight: `EnvironmentStartTimeoutError` after 1800 s pulling the 4.5 GB task images. | Pre-pulled all 5 images once the network recovered. The failed trials are not committed. |
| P3 | Harbor installs Pi `@latest` by default, so the Pi version wasn't pinned. | `--ak version=1.8.0`; `trial.log` shows `pi-coding-agent@1.8.0`. |
| P4 | Tier 2 was Mistral, but Mistral's free key returned `402 You need a subscription` on the first call. | The router now treats 402/billing as a hard error and keeps the model out for the rest of the task (commit "Treat 402/billing errors as hard…", test in `router/test.mjs`). Tier 2 moved to Gemini 3.1 Flash-Lite (free). The partial Best trials from the Mistral pool aren't counted. |
| P5 | Gemini's free tier (about 20 requests a day per model) was too small for Config A on a Gemini model. | The pool is NVIDIA-led: Ultra (tier 3) and Lightning (tier 1) on NVIDIA, Gemini Flash-Lite only as tier 2. |
| P6 | (9 December, interim) A `delegate` child loaded its own router and could step below the parent's floor or pin. | `PI_ROUTER_CHILD`: the child doesn't route and doesn't register `delegate` (4 tests). |

## 3. Predictions scored (Brier)

**When the predictions were committed.** PREDICTIONS.md was written on 9 December and submitted with the interim. Its first commit in this repository is `1b0123d`, at 2026-12-12 10:04 UTC. It hasn't changed since. The first held-out run that reached the agent started at 10:22 UTC (`runs/A/2026-12-12__10-22-11`), and the first Best run at 11:34 UTC. Two earlier attempts of configuration A, at 00:45 and 01:16 UTC, failed while Harbor started the task environment (P2): no agent ran, and A doesn't load the plugin. They aren't committed. The sentence in PREDICTIONS.md that says it was "committed on Wednesday" refers to the interim submission, not to this repository's history.

Outcome 1 = the mechanism shows in the committed traces under the condition written in `PREDICTIONS.md`; 0 = it does not.

| Incident | Predicted p | Outcome | Evidence | (p − o)² |
|---|---|---|---|---|
| `groq-429-storm` | 0.55 | **1** | Best's copier trial: Pi session shows `429 Too Many Requests` from `nvidia/nemotron-3-ultra-550b-a55b` at 11:49:50.778Z; the router's decision record for that call shows `stopReason: error`, and the next decisions keep Ultra out (`model_unavailable`). In the same minute A's Pi process (`runs/A-ratelimited/2026-12-12__11-45-57`, session started 11:49:37) was sending to the same model with the same key and also getting 429s. Caveat: the condition asked for a router record that *shows* the 429; ours shows the error but not its text (F2). The Pi session is a committed trace from the same process, so we score it 1. | 0.2025 |
| `cache-hits-vanished` | 0.04 | **0** | 238 of 296 Best decision records have `actual.cacheRead` > 0 (NVIDIA and Google both). | 0.0016 |
| `kill-switch-leak` | 0.07 | **0** | 0 `subtask` records in every Best trial; no floor path (`auth/`, `payments/`) was touched. | 0.0049 |

**Brier score = (0.2025 + 0.0016 + 0.0049) / 3 = 0.0697** (sum 0.209). Always guessing 0.5 would score 0.25.

**A scenario with no prediction.** The final interim submission (`round2-upload.zip`) had four scenarios. PREDICTIONS.md gives probabilities for three of them. It has none for `frontier-key-rotated`, a provider key rotated under a running process. We didn't add one afterwards, because a probability written after the runs would score nothing honestly. Outcome: **did not happen.** No key was rotated during any held-out run, and no trace has a 401, 403 or `API_KEY_INVALID`. The Brier score above is over the three predictions that exist. (`delegate-413` was in an earlier upload but not the final one; it didn't happen either, since `delegate` was never called.)

What it says: the 429 call was right in direction but too cautious. The reason we gave held: per-process pacing can't see other processes on the same key. But we underrated how sure it was once we chose to run three configurations in parallel on one free key. The two "no" calls were sharp because both mechanisms had been fixed or checked before the run.
