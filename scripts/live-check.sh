#!/bin/sh
# Live check of the router against the real providers, in a throwaway repo inside the container.
# Run from the repo root (keys come from your shell, never from a file):
#   docker run --rm -e GEMINI_API_KEY -e NVIDIA_API_KEY -v "${PWD}:/workspace:ro" -v "${PWD}/traces/development:/root/.pi/router" --entrypoint sh pi-sandbox /workspace/scripts/live-check.sh
set -e
mkdir -p /work/demo/services/payments && cd /work/demo && git init -q
printf 'def fee(amount):\n    return amount * 0.03\n' > services/payments/fees.py
printf '# Demo\n\nThis is a smal demo project.\n' > README.md
printf '# Contributing\n\nOpen a pull reqest for every change.\n' > CONTRIBUTING.md
printf '# Changelog\n\n## 0.1.0\n\n- First relase.\n' > CHANGELOG.md
mkdir -p docs
printf '# Guide\n\nRun the tests befor every commit.\n' > docs/GUIDE.md
printf '# FAQ\n\nAsk questions in the isue tracker.\n' > docs/FAQ.md
git add -A && git -c user.email=demo@example.com -c user.name=demo commit -qm init

TASK="${PI_TASK:-Fix one spelling mistake in each of these files, one file at a time, in this order: README.md, CONTRIBUTING.md, CHANGELOG.md, docs/GUIDE.md, docs/FAQ.md. Do not open any other file until all five are fixed. After that, find the Python function fee() in this repo and make it round its result to 2 decimal places.}"
# The task does not name the payments folder: the router should step down for the docs, then the payments floor should
# bring the strong model back when the agent reaches fees.py. (A ticket that names payments/ is floored from the first call.)
STARTED=$(date -u +%Y-%m-%dT%H:%M:%S)
timeout 900 pi -e /workspace/router/index.ts --model "${PI_START_MODEL:-google/gemini-4-hydrogen}" -p "$TASK" || true

echo "--- final files ---"
git diff
echo "--- decisions and checks ---"
git diff > /tmp/diff.txt
STARTED="$STARTED" node -e '
const fs = require("fs");
const policy = JSON.parse(fs.readFileSync(process.env.PI_ROUTER_POLICY || "/workspace/router/policy.json", "utf8"));
const all = fs.readFileSync("/root/.pi/router/decisions.jsonl", "utf8").trim().split("\n").map((l) => JSON.parse(l)).filter((r) => r.ts >= process.env.STARTED);
for (const r of all) {
  if (r.event) { console.log(r.event, JSON.stringify(r.event === "receipt" ? { mix: r.mix, costUsd: r.costUsd, cacheHitRate: r.cacheHitRate, pinned: r.estimatedPinnedCostUsd, routedCalls: r.routedCalls } : { model: r.model ?? r.failedModel, to: r.to, rule: r.rule, error: r.error, steps: r.steps })); continue; }
  console.log(`turn ${r.turn} ${r.at}: ${r.rule} ${r.from} -> ${r.to} | ran on ${r.model} applied=${r.appliedAtThisCall}${r.superseded ? " (superseded)" : ""} | cacheRead ${r.actual?.cacheRead ?? "-"} $${r.actual?.costUsd ?? "-"} ${r.stopReason ?? ""}`);
}
const decisions = all.filter((r) => r.rule && !r.superseded), diff = fs.readFileSync("/tmp/diff.txt", "utf8");
let failed = 0;
const check = (ok, msg) => { console.log(`${ok ? "PASS" : "FAIL"}  ${msg}`); if (!ok) failed++; };
check(decisions.length > 0 && decisions.every((d) => d.appliedAtThisCall), `every decision ran on the model it chose, at the next call (${decisions.length} decisions)`);
const switched = decisions.filter((d) => d.from !== d.to);
check(switched.length > 0, `the router switched model mid-task (${switched.map((d) => d.from.split("/").pop() + "->" + d.to.split("/").pop()).join(", ")})`);
check(decisions.filter((d) => d.inputs.floor === 3).every((d) => d.to === policy.models["3"]), "once payments/ was seen, every call went to the tier-3 model");
check(all.some((r) => r.event === "receipt"), "a receipt was written");
check(/^\+.*round\(/m.test(diff), "fees.py now rounds");
check(!/smal |reqest|relase|befor |isue/.test(["README.md", "CONTRIBUTING.md", "CHANGELOG.md", "docs/GUIDE.md", "docs/FAQ.md"].map((f) => fs.readFileSync(f, "utf8")).join()), "the five typos are fixed");
process.exit(failed ? 1 : 0);
'
