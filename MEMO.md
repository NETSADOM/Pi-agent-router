# Memo: should we route coding-agent calls across models?

**To:** VP of Engineering  **From:** NETSADOM (TRP2 Week 1)  **Date:** 12 December 2026

## Recommendation

**Run a two-week pilot of the router on non-critical work, on paid keys. Don't make it the default yet.** On our 5 held-out tasks it cut model spend about 5× against pinning the strongest model, and it passed as many tasks (1 of 5 each). It did lose the one task the strong model solved. Five tasks can show the saving but not that quality holds. The pilot should answer the quality question before any rollout.

## What we measured (12 December, 5 held-out SWE-rebench tasks, list prices; details in RESULTS.md)

| | A: strongest model pinned | B: cheapest model pinned | Best: the router |
|---|---|---|---|
| Tasks passed | 1 of 5 | 1 of 5 | 1 of 5 |
| Model spend, 5 tasks | $2.10 | $0.81 | **$0.40** |
| Spend per passed task | $2.10 | $0.81 | **$0.40** |
| Median time per model call | 4.8 s | 3.2 s | **2.7 s** |
| Cache hit rate | 0.94 | 0.98 | 0.82 |

- **The saving is real and large.** Best was cheaper than A on every task A completed, by 4.6× to 14×. It made 95% of its calls on the two cheaper models.
- **The quality cost is not measured yet.** Best missed the task A solved (pyinfra). It stepped down to the cheap model after a few clean turns and never saw a failing test that would have sent it back up.
- **It kept working when a provider throttled us.** When NVIDIA rate-limited the strong model, the pinned setup ended two tasks early on three attempts. The router switched models and finished every task.
- **Switching has a cost, and the router prices it.** Each switch throws away the provider's prompt cache. The router estimates that before each switch, and its estimates came within 6% of what the providers reported. The cache hit rate is still lower than for a pinned model (0.82 against 0.94).

## Pilot design

1. **Scope.** Internal tooling and test-writing tickets. Code under `payments/` and `auth/` stays on the strongest model regardless; this is already enforced in code.
2. **Keys.** Paid keys with one shared rate budget. Most of our run's failures were free-tier rate limits.
3. **Measure.** Pass rate on at least 50 tickets, routed against pinned, plus spend per merged change. Stop the pilot if the routed pass rate falls more than 5 points below pinned.

## What an engineer sees, and how to turn it off

- **While it works:** a status line after every decision, for example `router: nemotron-3.5-lightning · low · step_down`. Typing `/route` explains the last 5 decisions in plain words: which model, which rule fired, and what the engine advised. The estimated costs of staying and switching are in the decision records.
- **At the end of each task:** a receipt with the model mix, the cost, the cache hit rate, the number of switches, and an *estimate* of what the strong model alone would have cost.
- **To turn it off:** `/route off` pins the session to the strong model immediately and stops all routing; `/route on` resumes. To remove it entirely, delete `~/.pi/agent/extensions/router/`.

## Risks

- A cheap model that confidently writes a wrong fix doesn't trigger a step-up (KNOWN_GAPS.md G8). That is the main quality risk, and the pilot is there to measure it.
- Our prices are list prices from public catalogues. We ran on free tiers and paid $0.
