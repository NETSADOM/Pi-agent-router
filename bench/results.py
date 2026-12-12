"""Builds the figures in RESULTS.md from the committed run files only.

For each configuration (A, B, Best) it reads runs/<config>/*/<task>__*/ (held-out) or bench/jobs/<set>-<config>/ (tuning):
  result.json                       pass (verifier reward 1.0), wall-clock (started_at -> finished_at), exceptions
  agent/pi/sessions/*.jsonl         every LLM call: model, uncached input, cached input, output, latency
  agent/router/decisions.jsonl      Best only: switches (receipt), sub-task usage, decisions
Costs are at list price (router/policy.json "prices", USD per million tokens); models without one use Pi's own figure.
We ran on free tiers and paid $0; the list price is what the same tokens cost on a paid key.

  python bench/results.py [heldout|tuning]   prints the markdown tables
"""
import glob
import json
import os
import statistics
import sys
from datetime import datetime

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
POLICY = json.load(open(os.path.join(ROOT, "router", "policy.json"), encoding="utf-8"))
PRICES = POLICY.get("prices", {})


def jobs(set_, name):
    """Held-out runs live in runs/<config>/, tuning runs in bench/jobs/<set>-<config>/."""
    return os.path.join(ROOT, "runs", name) if set_ == "heldout" else os.path.join(ROOT, "bench", "jobs", f"{set_}-{name}")


def ts(s):
    return datetime.fromisoformat(s.replace("Z", "+00:00")).timestamp()


def call_cost(key, u):
    """(cached input, uncached input, output) USD for one call at list price."""
    p = PRICES.get(key)
    if not p:
        c = u.get("cost") or {}
        return c.get("cacheRead", 0) + c.get("cacheWrite", 0), c.get("input", 0), c.get("output", 0)
    return (u.get("cacheRead", 0) * p["cacheRead"] + u.get("cacheWrite", 0) * p["cacheWrite"]) / 1e6, \
        u.get("input", 0) * p["input"] / 1e6, u.get("output", 0) * p["output"] / 1e6


def trial(d):
    r = json.load(open(os.path.join(d, "result.json"), encoding="utf-8"))
    reward = ((r.get("verifier_result") or {}).get("rewards") or {}).get("reward")
    t = {"task": r["task_name"].split("/")[-1], "dir": os.path.relpath(d, ROOT).replace("\\", "/"),
         "passed": reward == 1.0, "reward": reward,
         "error": (r.get("exception_info") or {}).get("exception_type"),
         "wall_s": ts(r["finished_at"]) - ts(r["started_at"]) if r.get("finished_at") else None,
         "calls": 0, "tokens": {"cached": 0, "uncached": 0, "output": 0}, "usd": {"cached": 0.0, "uncached": 0.0, "output": 0.0},
         "latencies": [], "mix": {}, "switches": 0, "subtasks": 0, "errors": 0}
    last = None
    for f in sorted(glob.glob(os.path.join(d, "agent", "pi", "sessions", "*.jsonl"))):
        for line in open(f, encoding="utf-8"):
            e = json.loads(line)
            m = e.get("message") or {}
            if e.get("type") != "message" or m.get("role") != "assistant" or not m.get("usage"):
                continue
            u, key = m["usage"], f'{m.get("provider")}/{m.get("model")}'
            t["calls"] += 1
            t["mix"][key] = t["mix"].get(key, 0) + 1
            if m.get("stopReason") == "error":
                t["errors"] += 1
            if last and key != last:
                t["switches"] += 1
            last = key
            c, n, o = call_cost(key, u)
            t["tokens"]["cached"] += u.get("cacheRead", 0) + u.get("cacheWrite", 0)
            t["tokens"]["uncached"] += u.get("input", 0)
            t["tokens"]["output"] += u.get("output", 0)
            t["usd"]["cached"] += c; t["usd"]["uncached"] += n; t["usd"]["output"] += o
            if m.get("timestamp") and e.get("timestamp"):  # call start (message) to entry written (call end)
                t["latencies"].append(ts(e["timestamp"]) - m["timestamp"] / 1000)
    dec = os.path.join(d, "agent", "router", "decisions.jsonl")
    t["router_loaded"] = False
    if os.path.exists(dec):
        for line in open(dec, encoding="utf-8"):
            e = json.loads(line)
            if e.get("event") == "loaded" and not e.get("childOf"):
                t["router_loaded"] = True
            if e.get("event") == "subtask":  # a delegated child's calls are not in the parent's session file
                a = e.get("actual") or {}
                t["subtasks"] += 1
                t["calls"] += a.get("calls", 0)
                t["tokens"]["cached"] += a.get("cacheRead", 0) + a.get("cacheWrite", 0)
                t["tokens"]["uncached"] += a.get("input", 0)
                t["tokens"]["output"] += a.get("output", 0)
                c, n, o = call_cost(e.get("model"), a)
                t["usd"]["cached"] += c; t["usd"]["uncached"] += n; t["usd"]["output"] += o
    return t


def config(set_, name):
    trials = {}
    for d in sorted(glob.glob(os.path.join(jobs(set_, name), "*", "*__*"))):
        if os.path.exists(os.path.join(d, "result.json")):
            t = trial(d)
            trials[t["task"]] = t  # the latest run of a task counts; reruns are listed in the run files
    return trials


def fmt(x, n=4):
    return "—" if x is None else f"{x:.{n}f}"


def main(set_="heldout"):
    ids = None
    if set_ == "heldout":
        text = open(os.path.join(ROOT, "HELDOUT.md"), encoding="utf-8").read()
        ids = [l.split(":")[0] for l in text.splitlines() if "__" in l and l.split(":")[0].count(" ") == 0]
    rows, per_task = [], []
    for name in ("A", "B", "Best"):
        trials = config(set_, name)
        tasks = ids or sorted(trials)
        ts_ = [trials[i] for i in tasks if i in trials]
        passed = sum(t["passed"] for t in ts_)
        usd = {k: sum(t["usd"][k] for t in ts_) for k in ("cached", "uncached", "output")}
        total = sum(usd.values())
        tok = {k: sum(t["tokens"][k] for t in ts_) for k in ("cached", "uncached", "output")}
        inp = tok["cached"] + tok["uncached"]
        lat = [x for t in ts_ for x in t["latencies"]]
        walls = [t["wall_s"] for t in ts_ if t["wall_s"]]
        per = (lambda v: v / passed) if passed else (lambda v: None)
        rows.append(f"| {name} | {passed}/{len(tasks)} (run: {len(ts_)}) | {fmt(per(total))} | {fmt(per(usd['cached']))} | {fmt(per(usd['uncached']))} | "
                    f"{fmt(per(usd['output']))} | {fmt(total)} | {fmt(tok['cached'] / inp if inp else None, 3)} | "
                    f"{fmt(statistics.median(lat) if lat else None, 1)} | {fmt(statistics.median(walls) / 60 if walls else None, 1)} | "
                    f"{sum(t['switches'] for t in ts_)} | {sum(t['calls'] for t in ts_)} |")
        for i in tasks:
            t = trials.get(i)
            if not t:
                per_task.append(f"| {i} | {name} | not run | | | | | | |")
                continue
            per_task.append(f"| {i} | {name} | {'pass' if t['passed'] else 'fail'}{' (' + t['error'] + ')' if t['error'] else ''} | "
                            f"{t['calls']} | {fmt(sum(t['usd'].values()))} | {fmt(t['wall_s'] / 60 if t['wall_s'] else None, 1)} | "
                            f"{t['switches']} | {', '.join(f'{k.split('/')[-1]}: {v}' for k, v in sorted(t['mix'].items()))} | `{t['dir']}` |")
    print("| Config | Passed | USD per passed task | cached input | uncached input | output | USD total | Cache hit rate | Median latency per call (s) | Median wall-clock per task (min) | Switches | LLM calls |")
    print("|---|---|---|---|---|---|---|---|---|---|---|---|")
    print("\n".join(rows))
    print()
    print("| Task | Config | Outcome | LLM calls | USD | Wall-clock (min) | Switches | Model mix (calls) | Run files |")
    print("|---|---|---|---|---|---|---|---|---|")
    print("\n".join(per_task))
    print()
    estimates(set_)


def estimates(set_):
    """Switch economics: each decision's estimate for the next call (estimateUsd.switch, i.e. the chosen tier) against the
    usage the provider then reported for that call (actual.costUsd, list price). Calls that errored carry no usage and are left out.
    Also: does a change of effort on the same model lose the cache? (cacheRead on the next call, prefix above the cache minimum)."""
    recs = []
    for f in sorted(glob.glob(os.path.join(jobs(set_, "Best"), "*", "*", "agent", "router", "decisions.jsonl"))):
        rows = [json.loads(l) for l in open(f, encoding="utf-8") if l.strip()]
        recs.append([r for r in rows if "estimateUsd" in r and r.get("actual") and r.get("stopReason") != "error" and not r.get("superseded")])
    groups = {"stayed on the same model": lambda r: r["from"] == r["to"], "switched model": lambda r: r["from"] != r["to"]}
    print("| Decisions | n | Estimated USD (sum) | Reported USD (sum) | Reported ÷ estimated | Median abs. error per call |")
    print("|---|---|---|---|---|---|")
    for label, pick in list(groups.items()) + [("all", lambda r: True)]:
        rs = [r for f in recs for r in f if pick(r)]
        if not rs:
            continue
        e = sum(r["estimateUsd"]["switch"] for r in rs)
        a = sum(r["actual"]["costUsd"] for r in rs)
        err = statistics.median(abs(r["actual"]["costUsd"] - r["estimateUsd"]["switch"]) / r["actual"]["costUsd"]
                                for r in rs if r["actual"]["costUsd"] > 0)
        print(f"| {label} | {len(rs)} | {e:.4f} | {a:.4f} | {a / e:.2f} | {err * 100:.0f}% |")
    print()
    mins = POLICY.get("cacheMinTokens", {})
    same, changed = [0, 0], [0, 0]
    for f in recs:
        for p, r in zip(f, f[1:]):
            a = r["actual"]
            prefix = a["input"] + a["cacheRead"] + a["cacheWrite"]
            if p["model"] != r["model"] or prefix < mins.get(r["model"].split("/")[0], 0):
                continue
            bucket = changed if p["effort"] != r["effort"] else same
            bucket[0] += 1
            bucket[1] += a["cacheRead"] > 0
    print("| Consecutive calls on the same model, prefix above the cache minimum | Calls | Next call reported cached tokens |")
    print("|---|---|---|")
    for label, (n, hit) in (("effort unchanged", same), ("effort changed", changed)):
        print(f"| {label} | {n} | {hit} ({hit / n * 100:.0f}%) |" if n else f"| {label} | 0 | |")


if __name__ == "__main__":
    main(*(sys.argv[1:2] or ["heldout"]))
