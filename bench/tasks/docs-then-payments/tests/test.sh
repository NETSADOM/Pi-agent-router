#!/bin/bash
# Reward 1 only if all five typos are fixed and fee() rounds to 2 places.
cd /app
ok=1
grep -qE 'smal |reqest|relase|befor |isue' README.md CONTRIBUTING.md CHANGELOG.md docs/GUIDE.md docs/FAQ.md && ok=0
python3 -c 'import sys; sys.path.insert(0, "services/payments"); from fees import fee; assert fee(10.555) == round(10.555 * 0.03, 2) and fee(1) == 0.03' || ok=0
echo $ok > /logs/verifier/reward.txt
