# Admission results

World `software/copperline-routing` **1.1.0** and three incidents, loaded from `copperline-routing-upload.zip` (built from `interim/world/`) with Sim Hours **Author → Import & check**.

Version 1.1.0 replaces 1.0.0 (never admitted). Changes: the router card now describes policy version 6 (first call follows the task analysis) and its two engines; each card quirk says whether it is documented or observed; `groq-429-storm` gained the evidence line `ev-groq-429-body`, written in the format of the 429 we observed.

Local pre-check (skill `check.py`, each incident folder checked together with `world.yaml`, 9 December 2026): 0 errors, 0 warnings for all three.

| Incident | Folder | Caused by | Mechanism (Sim Hours) | Admission | Date passed | Report notes |
|---|---|---|---|---|---|---|
| The kill switch that did not hold | `world/scenarios/kill-switch-leak/` | plugin (`delegate` sub-task children) | `gate-bypassed-by-mislabelled-source` | _fill in: passed / failed_ | _YYYY-MM-DD_ | _symptom under oracle, no-op drift, trivial baselines, browser/headless_ |
| Where did the cache hits go? | `world/scenarios/cache-hits-vanished/` | provider (usage field) read by Pi | `renamed-field-read-as-default` | | | |
| Sub-tasks dying on the cheap tier | `world/scenarios/groq-429-storm/` | Pi (per-process pacing) + provider (org limit) | `rate-limit-per-process` | | | |

Copy each check's code and result from the admission report (Sim Hours shows symptom under the oracle, no drift on a no-op run, trivial baselines fail, browser and headless agree).
