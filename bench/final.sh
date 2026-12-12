#!/bin/sh
# Runs one configuration on SWE-rebench tasks through Harbor 0.28 with Pi 1.8.0, one task at a time.
#   CONFIG=A    Pi pinned to the strongest model in the pool (policy.json pinnedModel), default effort, no router
#   CONFIG=B    Pi pinned to the cheapest model (policy.json models["1"]), no router
#   CONFIG=Best Pi with router/ (engine from policy.json), started on the pinned model
# SET=heldout (default) runs the five ids in HELDOUT.md into runs/<CONFIG>/;
# SET=tuning runs $TASKS (space-separated SWE-rebench ids) into bench/jobs/tuning-<CONFIG>/.
# Run it in a container with the Docker socket and the repo at the path the daemon sees, keys from an env file
# outside the repo (never committed, never printed):
#   docker run --rm --env-file <keys.env outside the repo> -e CONFIG=A -v /var/run/docker.sock:/var/run/docker.sock \
#     -v "<repo>:<repo path as the Docker daemon sees it>" -w "<that path>" \
#     docker:cli sh bench/final.sh      (docker:cli has the compose plugin Harbor needs; Debian's docker.io does not)
set -e
: "${CONFIG:?CONFIG=A|B|Best}"
SET=${SET:-heldout}
PI_VERSION=1.8.0
MEMORY_MB=${MEMORY_MB:-4096}   # tasks ask for 8G; this machine's Docker has less, so Harbor's request is lowered
# Offline option: a tar of python3 + harbor (files only, no environment) mounted at /harbor-py.tar skips the downloads
[ -f /harbor-py.tar ] && ! command -v harbor >/dev/null && tar xf /harbor-py.tar -C /
command -v python3 >/dev/null || apk add -q python3 py3-pip >/dev/null
command -v harbor >/dev/null || pip install -q --break-system-packages harbor==0.28.0 2>/dev/null
model() { python3 -c "import json;p=json.load(open('router/policy.json'));print($1)"; }
case "$CONFIG" in
  A)    AGENT=routed_pi:PinnedPi; MODEL=$(model 'p["pinnedModel"]') ;;
  B)    AGENT=routed_pi:PinnedPi; MODEL=$(model 'p["models"]["1"]') ;;
  Best) AGENT=routed_pi:RoutedPi; MODEL=$(model 'p["pinnedModel"]') ;;
  *) echo "CONFIG must be A, B or Best"; exit 1 ;;
esac
if [ "$SET" = heldout ]; then
  TASKS=$(grep -o '^[a-z0-9_.-]*__[A-Za-z0-9_.-]*:' HELDOUT.md | tr -d ':' | tr '\n' ' ')
fi
: "${TASKS:?no tasks}"
if [ "$SET" = heldout ]; then OUT=runs/$CONFIG; else OUT=bench/jobs/$SET-$CONFIG; fi
mkdir -p "$OUT"
for t in $TASKS; do
  short=$(printf %.32s "$t")   # Harbor cuts trial dir names to 32 characters
  if ls "$OUT"/*/"$short"__*/result.json >/dev/null 2>&1; then echo "skip $t (already run)"; continue; fi
  echo "== $CONFIG $t on $MODEL"
  PYTHONPATH=bench harbor run -y -t "swe-rebench/$t" --agent-import-path "$AGENT" -m "$MODEL" --ak version=$PI_VERSION \
    --skip-credential-checks --override-memory-mb "$MEMORY_MB" -n 1 -o "$OUT" || echo "harbor exited $? on $t"
done
