# Predictions

For each incident in `interim/world/`, the probability that **our own plugin causes its mechanism during this week's tuning and held-out runs**. "This week's runs" means configuration Best: Pi 1.8.0 with `router/` at policy version 6, engine `rules`, run through Harbor 0.28 on SWE-rebench tasks, tuning and held-out ids both. It also covers any Harbor or live-check run we make with the router loaded before Saturday.

Scored on Saturday against `FAILURES.md` with a Brier score (Brier 1950). Written and committed on Wednesday 9 December 2026, before 20:00 UTC, and not edited afterwards.

"Happens" means the committed traces show the mechanism at least once, under the condition given in each row. It does not have to fail a task.

| Incident | Probability | Counts as happened when |
|---|---|---|
| `groq-429-storm`: Pi processes pace themselves alone against a limit that the provider counts per key or organization | **0.55** | A `recovery` or decision record shows a `429` (or `RESOURCE_EXHAUSTED`) from a model in our pool, and in the same minute another Pi process (a parallel Harbor trial or a `delegate` child) sent a request to the same model with the same key |
| `cache-hits-vanished`: the provider serves from cache, but the cached count is read as 0 | **0.04** | In a Best session, a provider's raw usage shows cached input tokens, while every call after the first, on a warm prefix above the cache minimum, has `actual.cacheRead` 0 in our records |
| `kill-switch-leak`: routed work escapes a pin or floor through a sub-task | **0.07** | A `subtask` record, or a child's calls, ran on a tier below the session's floor (for example, the child edited a `payments/` or `auth/` path on tier 1 or 2), or below the pinned model after `/route off` |

## Reasons

### `groq-429-storm`: 0.55

The plugin has the same per-process pacing that the incident rests on:

- The request budget is an in-memory list in each Pi process (`sentLastMinute`, [router/index.ts](router/index.ts) near line 80). It counts requests only, not tokens.
- A parallel Harbor trial is its own Pi process. A `delegate` child is another Pi process, with an empty budget of its own.
- The providers count limits per key or per organization: Groq per organization (documented), Google per project and model, NVIDIA per key (our assumption of 40 a minute, `policy.json` `_why_limits`).

We have seen this provider behaviour in our own runs. On 9 December, a single Harbor trial got Groq's `429 Rate limit reached … tokens per minute (TPM): Limit 8000, Used 6303, Requested 2037` (job `bench/jobs/2026-12-09__07-46-28`, `recovery` record). It doesn't count here, because only one process was calling.

What pushes it up: the held-out runs are 3 configurations × the whole list at 10 to 30 minutes a task, so we will want Harbor's `-n` above 1. Every trial then shares one Gemini key and one NVIDIA key, and no trial knows what the others send. If we stay on a free-tier Google key (5 requests a minute per model, observed), two parallel trials already exceed it.

Policy version 6 pushes it up a little. The first call now follows the task analysis. Any ticket with an "easy" keyword (`docs`, `readme`, `typo`, `format`, `lint`, `comments`) starts on Nemotron from its first call, and such words are common in GitHub issue text. So more of each task's calls go to the one NVIDIA key. In the 9 December Harbor run, Nemotron's share went from 11 of 16 calls to 12 of 14.

What holds it at 0.55:
- If we run with `-n 1` and a paid Google key, the only concurrent caller is a `delegate` child.
- `delegate` has not been used in any run so far: there are 0 `subtask` records in `traces/` and `bench/jobs/`.
- Each Nemotron call takes about 4 s, so a single process stays far under 40 a minute.

### `cache-hits-vanished`: 0.04

Pi 1.8.0 reads Google's cached input only from `cachedContentTokenCount` and fills 0 when the field is missing (**Pi providers**, `google-generative-ai.js` lines 174–178). The mechanism needs Google to rename or move that field during our week, on the preview models we use.

Evidence against it: on 9 December our own records showed Google cache hits (about 6,000 of an 8,000-token prefix on some calls). NVIDIA also reported cached tokens. So the reader works today, and we pin Pi 1.8.0 for the week.

What keeps it above 0: Google already names the same count differently in another API (`total_cached_tokens`), and Gemini 3.1 Pro is a preview. The trap for our scoring is ordinary best-effort misses. Calls under 4,096 tokens, or cold calls, also record `cacheRead` 0. Those don't count: the row needs the raw usage to show cached tokens.

### `kill-switch-leak`: 0.07

On 9 December, while writing these predictions, we found the incident's mechanism in our own plugin:
- Under Harbor, the router is auto-loaded from `~/.pi/agent/extensions/`, so a `delegate` child Pi loaded its own router.
- That router started with routing on, no floor and no `/route off`. After 3 clean turns it could step the sub-task down to tier 1, below the parent's floor or pin.

That was the same shape as the incident: child calls that the gate treats as legitimate. We fixed it before any held-out run:
- `delegate` now starts the child with `PI_ROUTER_CHILD=<model>`.
- A router loaded under that variable does not route and does not register `delegate`.
- 4 offline tests cover this (`router/test.mjs`, last section, 66/66 pass).

Two paths remain:
1. **A floor that appears inside the sub-task.** The child's tier is set from the floor known when it starts (the spec text, earlier tool calls, `git status`). A child that discovers and edits a `payments/` or `auth/` file on its own is not blocked, because the child no longer routes. The parent sees the change only in `git status` on its next turn.
2. **`/route off` mid-run.** It does not apply in Harbor runs, which are non-interactive.

Path 1 needs all three of:
- the agent to use `delegate` at all, which it has not done in any run yet;
- a SWE-rebench repository with an `auth/` or `payments/` path segment (`auth/` is common in web frameworks);
- the child to edit there.

Hence 0.07.

## What would change these numbers before Saturday (not edited in this file)

- Running Best with `-n 1` and a paid Google key would make `groq-429-storm` much less likely.
- A prompt that makes the agent delegate more would raise `kill-switch-leak`.
