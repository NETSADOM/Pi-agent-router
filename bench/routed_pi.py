"""Harbor's Pi agent, pinned (configurations A and B) or with the Copperline router loaded (configuration Best).

Pi auto-loads extensions from ~/.pi/agent/extensions/, so the router is copied there and Harbor's own Pi command runs
unchanged. Run from the repo root:
    PYTHONPATH=bench harbor run -p bench/tasks --agent-import-path routed_pi:RoutedPi -m google/gemini-3.1-pro-preview
Set ROUTER_POLICY to use another policy file (for example a free-tier one). Decision logs land in the trial's
agent logs as router/decisions.jsonl.
"""
import os
from pathlib import Path

from harbor.agents.installed.pi import Pi

ROUTER = Path(__file__).resolve().parent.parent / "router"
STAGE = "/tmp/pi-router"


KEYS = ("GEMINI_API_KEY", "NVIDIA_API_KEY", "MISTRAL_API_KEY")


class PinnedPi(Pi):
    """Plain Pi on one model, no router (configurations A and B). Only passes the provider keys Harbor does not know."""

    async def configure(self, environment) -> None:
        await super().configure(environment)
        for key in KEYS:
            if os.environ.get(key):
                self._extra_env.setdefault(key, os.environ[key])


class RoutedPi(Pi):
    async def configure(self, environment) -> None:
        await super().configure(environment)
        await environment.upload_dir(ROUTER, STAGE)
        if os.environ.get("ROUTER_POLICY"):
            await environment.upload_file(os.environ["ROUTER_POLICY"], f"{STAGE}/policy.json")
        await self.exec_as_agent(environment, command=(
            'mkdir -p "$HOME/.pi/agent/extensions" && rm -rf "$HOME/.pi/agent/extensions/router" '
            f'&& cp -r {STAGE} "$HOME/.pi/agent/extensions/router" && rm -f "$HOME/.pi/agent/extensions/router/test.mjs"'))
        # Harbor passes only the start model's key; the router also switches to the other providers in the policy.
        for key in KEYS:
            if os.environ.get(key):
                self._extra_env.setdefault(key, os.environ[key])
        self._extra_env["PI_ROUTER_TRACE_DIR"] = f"{self.environment_logs_dir}/router"
