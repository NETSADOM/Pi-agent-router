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

- **Cost ceiling: $1.50 per task.** Once a task has spent this much, the router stops stepping up. It uses the cheapest tier the floors allow.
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

## When to step down

Consider a cheaper model only after 3 clean turns in a row (no failed command, no failing test), or after a call slower than the latency target. The engine's advice must also be at least 60% confident. Weaker advice never moves the model, up or down.

**Exception: a cold cache.** If the current model hasn't been called for longer than its cache lifetime (for example the engineer was away), or Pi has just compacted the conversation, nothing is cached any more, so switching costs nothing extra. Then the router doesn't wait for clean turns. It moves straight to the advised cheaper tier (the middle tier if the advice is unsure), but only if that is cheaper over the next 5 calls, and never below a floor.

Version 9 added this exception after the held-out runs, which used version 8.

## When not to switch at all

A switch throws away the provider's cache of the conversation, so the first call on the new model pays full price for everything sent so far. Before stepping down, the router estimates the cost of the next 5 calls on each model:
- the first call on a new model is priced as uncached;
- later calls are priced with the cache hit rate the provider actually reported in this task.

If no cheaper model is cheaper over those 5 calls, the router stays and only lowers the reasoning effort.

Caches are assumed to last 5 minutes after the last call (neither provider documents a lifetime). Google does not cache prompts under 4,096 tokens; for NVIDIA we assume 1,024. After Pi compacts the conversation, every cache counts as cold.

## Provider limits and failures

- **Per-minute budget.** At most 40 requests a minute to each NVIDIA model and 5 a minute to the Google model (their free-tier limits; Google's free tier also has a daily cap of about 20 requests). If a model has no requests left this minute, the router uses the nearest tier that does, never below a floor. If none does, it waits.
- **One-off errors.** After one failed call (for example a malformed tool call), the task continues on the same model.
- **Hard errors.** After a hard error (bad key, model not found, rate limit) or two failures in a row, that model is avoided for 5 minutes. If the provider says a daily quota is used up, or that the account has no paid or free plan for it (402), it is avoided for the rest of the task. At most 2 recoveries per task.

## Sub-tasks

The agent can hand a self-contained piece of work to a fresh agent with a written spec. The fresh agent doesn't see the conversation.
- **Tier:** easy work runs on tier 1, normal work on tier 2, hard work on tier 3, raised to any floor.
- **No routing inside it:** the fresh agent stays on that model and cannot hand work off again.

## The engine

The default engine is `rules`: keywords in the ticket and signals from the run, with no AI model involved. The other engine, `llm`, asks Nemotron 3.5 Lightning for the same advice. It is slower (6 to 12 seconds a decision in our tests) and falls back to `rules` if it fails. Changing engine changes nothing in this policy.

## Switching it off

`/route off` pins the session to Nemotron 3 Ultra, configuration A's model, and stops all routing. `/route on` resumes. `/route` explains the last 5 decisions in plain words.

## Changing this policy

Raise `version` in `router/policy.json` and say what changed in `_changes`. Check a new version against the decision records of past runs (`decisions.jsonl`), not against the tasks it was tuned on.
