#!/bin/sh
# Runs the routed Pi agent on bench/tasks with Harbor. Harbor starts the task containers through the host's Docker,
# so run this in a container that has the Docker socket and sees the repo at the same path the daemon does
# (on Docker Desktop for Windows, C:\ is /run/desktop/mnt/host/c). Keys come from your shell:
#   docker run --rm -e GEMINI_API_KEY -e NVIDIA_API_KEY -e FREE_TIER=1 -v /var/run/docker.sock:/var/run/docker.sock \
#     -v "C:\path\to\repo:/run/desktop/mnt/host/c/path/to/repo" -w /run/desktop/mnt/host/c/path/to/repo docker:cli sh bench/run.sh
set -e
apk add -q python3 py3-pip >/dev/null
pip install -q --break-system-packages harbor 2>/dev/null
MODEL=google/gemini-4-hydrogen
if [ -n "$FREE_TIER" ]; then # lighter models and free-tier request budgets
  MODEL=google/gemini-4-hydrogen
  python3 - <<'EOF'
import json
p = json.load(open("router/policy.json"))
p["models"] = {"3": "google/gemini-4-hydrogen", "2": "google/gemini-3.5-flash-lite", "1": "nvidia/nvidia/nemotron-3.5-lightning-30b-a3b"}
p["pinnedModel"] = p["models"]["3"]
p["limits"] = {"nvidia/nvidia/nemotron-3.5-lightning-30b-a3b": {"requestsPerMinute": 40},
               "google/gemini-4-hydrogen": {"requestsPerMinute": 5}, "google/gemini-3.5-flash-lite": {"requestsPerMinute": 5}}
json.dump(p, open("/tmp/policy.free.json", "w"), indent=1)
EOF
  export ROUTER_POLICY=/tmp/policy.free.json
fi
PYTHONPATH=bench harbor run -y -p bench/tasks --agent-import-path routed_pi:RoutedPi -m "$MODEL" -o bench/jobs -n 1 "$@"
