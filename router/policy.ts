// Policy: turns engine advice into a decision using policy.json. Both engines (rules, llm) go through the same decide().
import type { Advice, Effort, Signals, Tier } from "./engines.ts";

export interface Policy {
  version: number;
  models: Record<string, string>;
  pinnedModel: string;
  engine: "rules" | "llm";
  llmEngine: { model: string; timeoutMs: number };
  costCeilingUsd: number;
  latencyTargetSeconds: number;
  floors: { pathSegment: string; minTier: Tier }[];
  stepUp: { failedCommandsInRow: number; failingTestRunsAfterEdit: number; editsToOneFile: number; turnsWithoutProgress: number };
  minConfidence: number;
  firstCall: { unsureTier: Tier };
  stepDown: { cleanTurnsInRow: number; whenCacheCold?: boolean };
  noSwitch: { paybackCalls: number };
  limits: Record<string, { maxPrefixTokens?: number; requestsPerMinute?: number }>;
  subtasks: Record<"easy" | "normal" | "hard", Tier>;
  cacheLifetimeMinutes: Record<string, number>;
  cacheMinTokens: Record<string, number>;
  cacheHitPrior: Record<string, number>;
  recovery: { maxPerTask: number; cooldownMinutes: number };
  providerFixes: { geminiSignaturePlaceholder: boolean };
  // List prices per model (USD per million tokens). Used for every estimate and receipt when present; Pi's catalog otherwise.
  prices?: Record<string, { input: number; output: number; cacheRead: number; cacheWrite: number; tiers?: { inputTokensAbove: number; input: number; output: number; cacheRead: number; cacheWrite: number }[] }>;
}

export interface Context {
  current: Tier;
  floor: Tier; // highest floor that applies, 1 if none
  floorRule: string | null;
  spentUsd: number;
  lastLatencyS: number;
  cacheCold?: boolean; // the current model's cache has expired (idle gap past cacheLifetimeMinutes) or was reset by a compaction
  fits: (t: Tier) => boolean; // the tier's model accepts the current prefix and has requests left this minute
  horizon: (t: Tier) => number; // estimated USD for the next paybackCalls calls on tier t
}

export interface Decision { tier: Tier; effort: Effort; rule: string }

const tiers: Tier[] = [1, 2, 3];

// Which step-up trigger fired, if any. Each needs repeated evidence, so one failure or a reproduction run never switches.
export function trouble(p: Policy, s: Signals): string | null {
  if (s.failedCommandsInRow >= p.stepUp.failedCommandsInRow) return "failed_commands";
  if (s.failingTestRunsAfterEdit >= p.stepUp.failingTestRunsAfterEdit) return "tests_still_failing";
  if (s.editsToOneFile >= p.stepUp.editsToOneFile) return "repeated_edits";
  if (s.turnsWithoutProgress >= p.stepUp.turnsWithoutProgress) return "no_progress";
  return null;
}

// The chosen tier, moved to the nearest tier that can take the call now (never below the floor).
export function decide(p: Policy, a: Advice, s: Signals, c: Context): Decision {
  const d = choose(p, a, s, c);
  if (c.fits(d.tier)) return d;
  const alt = tiers.filter((t) => t >= c.floor && c.fits(t)).sort((x, y) => Math.abs(x - d.tier) - Math.abs(y - d.tier) || y - x)[0];
  return alt ? { tier: alt, effort: d.effort, rule: `${d.rule}>model_unavailable` } : d;
}

function choose(p: Policy, a: Advice, s: Signals, c: Context): Decision {
  const lowestAllowed = tiers.find((t) => t >= c.floor && c.fits(t)) ?? 3;

  if (c.spentUsd >= p.costCeilingUsd) return { tier: lowestAllowed, effort: "low", rule: "cost_ceiling" };
  const t = trouble(p, s);
  if (t) return { tier: Math.max(Math.min(c.current + 1, 3), lowestAllowed) as Tier, effort: "high", rule: `step_up:${t}` };
  // First call: nothing is cached yet, so a switch costs nothing. Act on the task analysis now instead of waiting for
  // clean turns; unsure advice starts on the middle tier. Floors and model limits still apply.
  if (s.turn === 0) {
    const start = a.confidence >= p.minConfidence ? a.tier : p.firstCall.unsureTier;
    if (lowestAllowed > start) return { tier: lowestAllowed, effort: a.effort, rule: c.floorRule ?? "model_limit" };
    return { tier: start, effort: a.effort, rule: "task_analysis" };
  }
  // Weak advice ("no strong signal") never moves the model either way; only repeated trouble or confident advice does.
  if (a.tier > c.current && a.confidence >= p.minConfidence) return { tier: Math.max(a.tier, lowestAllowed) as Tier, effort: a.effort, rule: "engine_up" };
  if (lowestAllowed > c.current) return { tier: lowestAllowed, effort: a.effort, rule: c.floorRule ?? "model_limit" };

  // A cold cache makes this a free moment to switch, as on the first call: there is nothing warm to lose. Act on the
  // advice without waiting for clean turns (unsure advice: the first-call tier). Floors and the payback check still apply.
  if (p.stepDown.whenCacheCold && c.cacheCold) {
    const target = a.confidence >= p.minConfidence ? a.tier : p.firstCall.unsureTier;
    if (target < c.current) {
      const pick = cheaperThatPays(c, Math.max(target, lowestAllowed) as Tier);
      if (pick) return { tier: pick, effort: a.effort, rule: "step_down:cold_cache" };
    }
  }

  if (a.tier < c.current) {
    const ready = s.cleanTurnsInRow >= p.stepDown.cleanTurnsInRow || c.lastLatencyS > p.latencyTargetSeconds;
    if (!ready || a.confidence < p.minConfidence) return { tier: c.current, effort: "medium", rule: "hold_not_ready" };
    if (!tiers.some((t) => t >= Math.max(a.tier, lowestAllowed) && t < c.current)) return { tier: c.current, effort: "medium", rule: c.floorRule ?? "model_limit" };
    const pick = cheaperThatPays(c, Math.max(a.tier, lowestAllowed) as Tier);
    if (pick) return { tier: pick, effort: a.effort, rule: "step_down" };
    return { tier: c.current, effort: a.effort, rule: "effort_only_no_payback" };
  }
  return { tier: c.current, effort: a.effort, rule: "stay" };
}

// The cheapest tier from `lowest` up to (not including) the current one, if it costs less than staying over the payback horizon.
function cheaperThatPays(c: Context, lowest: Tier): Tier | null {
  const options = tiers.filter((t) => t >= lowest && t < c.current);
  if (!options.length) return null;
  const best = options.reduce((x, y) => (c.horizon(y) < c.horizon(x) ? y : x));
  return c.horizon(best) < c.horizon(c.current) ? best : null;
}
