"""Builds traces/ from the committed Best runs: one JSONL file per held-out task, one record per routing decision.

Each record is the router's own line from runs/Best/*/<task>__*/agent/router/decisions.jsonl, unchanged, with two fields added:
  taskOutcome   "pass" or "fail", from the trial's result.json (verifier reward 1.0 = pass)
  run           the trial directory the record came from
Decision records carry the engine's inputs and advice, the rule that fired, the stay and switch estimates (estimateUsd) and
the usage the provider reported for the next call (actual). The router's other events (loaded, receipt, and provider_fix from policy version 8) are kept too.

  python bench/traces.py
"""
import glob
import json
import os

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = os.path.join(ROOT, "traces", "Best")


def main():
    os.makedirs(OUT, exist_ok=True)
    for d in sorted(glob.glob(os.path.join(ROOT, "runs", "Best", "*", "*__*"))):
        res = json.load(open(os.path.join(d, "result.json"), encoding="utf-8"))
        reward = ((res.get("verifier_result") or {}).get("rewards") or {}).get("reward")
        outcome = "pass" if reward == 1.0 else "fail"
        task = res.get("task_name") or os.path.basename(d).rsplit("__", 1)[0]
        task = task.split("/")[-1]
        rel = os.path.relpath(d, ROOT).replace(os.sep, "/")
        rows = [json.loads(l) for l in open(os.path.join(d, "agent", "router", "decisions.jsonl"), encoding="utf-8") if l.strip()]
        with open(os.path.join(OUT, f"{task}.jsonl"), "w", encoding="utf-8", newline="\n") as f:
            for r in rows:
                f.write(json.dumps({**r, "taskOutcome": outcome, "run": rel}) + "\n")
        print(f"{task}: {len(rows)} records, {sum(1 for r in rows if 'estimateUsd' in r)} decisions, {outcome}")


if __name__ == "__main__":
    main()
