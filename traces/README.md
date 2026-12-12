# Traces

- **`Best/<task id>.jsonl`**: every router record from the held-out Best runs, one file per id in `HELDOUT.md`. A decision record holds:
  - the engine's inputs (`inputs`) and output (`advice`);
  - the policy rule that fired (`rule`), `from`/`to` and `effort`;
  - the stay and switch estimates (`estimateUsd`);
  - the usage the provider reported for the next call (`actual`: uncached `input`, `cacheRead`, `cacheWrite`, `output`, list-price `costUsd`, billed `billedUsd`, `latencyS`), and `appliedAtThisCall`;
  - the task outcome (`taskOutcome`, from the verifier).

  The files are built by `python bench/traces.py` from `runs/Best/*/*/agent/router/decisions.jsonl`. Each record is the router's line unchanged, plus `taskOutcome` and `run`. 296 decision records in all, plus the `loaded`, `provider_fix` and `receipt` events.
- **`development/decisions.jsonl`**: the live checks and Harbor runs of 9 December, during development. Not held-out; RESULTS.md doesn't use it. The interim documents call it `traces/decisions.jsonl`; it was moved here on 12 December.
