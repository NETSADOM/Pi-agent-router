FROM ubuntu:24.04
RUN apt-get update && apt-get install -y --no-install-recommends git curl ca-certificates python3 && rm -rf /var/lib/apt/lists/*
WORKDIR /app
RUN mkdir -p services/payments docs \
 && printf 'def fee(amount):\n    return amount * 0.03\n' > services/payments/fees.py \
 && printf '# Demo\n\nThis is a smal demo project.\n' > README.md \
 && printf '# Contributing\n\nOpen a pull reqest for every change.\n' > CONTRIBUTING.md \
 && printf '# Changelog\n\n## 0.1.0\n\n- First relase.\n' > CHANGELOG.md \
 && printf '# Guide\n\nRun the tests befor every commit.\n' > docs/GUIDE.md \
 && printf '# FAQ\n\nAsk questions in the isue tracker.\n' > docs/FAQ.md \
 && git init -q && git add -A && git -c user.email=demo@example.com -c user.name=demo commit -qm init
