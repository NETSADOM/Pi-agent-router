"""Explains router decision records in plain words: which model ran, why, and what staying on the previous model would have cost.

  python bench/explain.py traces/Best/<task>.jsonl            every decision in that task
  python bench/explain.py traces/Best/<task>.jsonl 3 8 12     only those turns
  python bench/explain.py --sample 5                          5 decisions drawn at random from all Best traces (seeded by --seed)

Everything printed comes from the record itself: rule, advice, signals (inputs), estimateUsd and actual.
"""
import glob
import json
import os
import random
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
POLICY = json.load(open(os.path.join(ROOT, "router", "policy.json"), encoding="utf-8"))
TIER = {v: int(k) for k, v in POLICY["models"].items()}

WHY = {
    "task_analysis": "first call: nothing is cached yet, so the router follows the task analysis",
    "stay": "no rule asked for a change",
    "hold_not_ready": "the engine suggested a cheaper tier, but the step-down condition (3 clean turns or a slow call, confidence >= 0.6) was not met",
    "step_down": "clean turns and confident advice, and the cheaper tier is cheaper over the next 5 calls even after rebuilding the cache",
    "step_down:cold_cache": "the current model's cache was cold (idle gap past its lifetime, or a compaction), so a switch lost nothing; the cheaper tier pays over the next 5 calls (policy 9)",
    "effort_only_no_payback": "a cheaper tier would not pay back the cache rebuild within 5 calls, so only the effort changed",
    "engine_up": "the engine confidently advised a stronger tier",
    "cost_ceiling": "the task reached its cost ceiling",
    "model_limit": "the chosen model could not take the call (request budget or prefix limit)",
}


def short(m):
    return f"{m.split('/')[-1]} (tier {TIER.get(m, '?')})"


def why(rule):
    base, _, after = rule.partition(">")
    if base.startswith("step_up:"):
        text = f"step up: repeated evidence of trouble ({base.split(':', 1)[1].replace('_', ' ')})"
    else:
        text = WHY.get(base, f"floor or rule `{base}`")
    if after == "model_unavailable":
        text += "; the chosen model had no requests left this minute or had just failed, so the nearest available tier took the call"
    return text


def explain(r, src=""):
    s, e, a = r.get("inputs", {}), r.get("estimateUsd", {}), r.get("actual") or {}
    adv = r.get("advice", {})
    moved = r["from"] != r["to"]
    lines = [f"--- {os.path.basename(src)} turn {r['turn']} ({r['at']}), {r['ts']}",
             f"Model: {short(r['to'])}, effort {r['effort']}" + (f"  (was {short(r['from'])})" if moved else "  (no change)"),
             f"Rule: {r['rule']} = {why(r['rule'])}",
             f"Engine ({adv.get('engine')}) advised tier {adv.get('tier')} at confidence {adv.get('confidence')}: {adv.get('reason')}",
             f"Signals: clean turns {s.get('cleanTurnsInRow')}, failed commands in a row {s.get('failedCommandsInRow')}, "
             f"failing test runs after edit {s.get('failingTestRunsAfterEdit')}, turns without progress {s.get('turnsWithoutProgress')}, "
             f"prefix {s.get('prefixTokens')} tokens, floor tier {s.get('floor')}"]
    if moved:
        lines.append(f"Estimate for the next call: staying on {short(r['from'])} ${e.get('stay')}, switching to {short(r['to'])} ${e.get('switch')}")
    else:
        lines.append(f"Estimate for the next call on {short(r['to'])}: ${e.get('stay')}")
    if e.get("horizon"):
        lines.append("Next 5 calls by tier: " + ", ".join(f"tier {t} ${v}" for t, v in sorted(e["horizon"].items())))
    if a:
        lines.append(f"Reported: {a.get('input')} uncached + {a.get('cacheRead')} cached input, {a.get('output')} output tokens = "
                     f"${round(a.get('costUsd', 0), 6)} at list price; applied at this call: {r.get('appliedAtThisCall')}; stop: {r.get('stopReason')}")
    if "taskOutcome" in r:
        lines.append(f"Task outcome: {r['taskOutcome']}")
    return "\n".join(lines)


def decisions(path):
    return [r for r in (json.loads(l) for l in open(path, encoding="utf-8") if l.strip()) if "rule" in r and "estimateUsd" in r]


def main(argv):
    if argv and argv[0] == "--sample":
        n = int(argv[1]) if len(argv) > 1 else 5
        seed = int(argv[argv.index("--seed") + 1]) if "--seed" in argv else None
        pool = [(f, r) for f in sorted(glob.glob(os.path.join(ROOT, "traces", "Best", "*.jsonl"))) for r in decisions(f)]
        for f, r in random.Random(seed).sample(pool, n):
            print(explain(r, f) + "\n")
        return
    path, turns = argv[0], {int(t) for t in argv[1:]}
    for r in decisions(path):
        if not turns or r["turn"] in turns:
            print(explain(r, path) + "\n")


if __name__ == "__main__":
    main(sys.argv[1:] or ["--sample", "5"])
