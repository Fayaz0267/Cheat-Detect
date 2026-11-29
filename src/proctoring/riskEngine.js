// src/proctoring/riskEngine.js
//
// Risk model (all numbers come from proctoringConfig.js):
//
//   impact of an event = base x confidence x repetition multiplier
//   while the condition keeps going: + ongoingPerSecond x confidence per second
//                                      (capped per episode = duration)
//   while NO condition is active:    live risk decays by decayPerSecond
//
// The score is split in two parts:
//   live    - what is happening now; decays when behaviour is normal
//   history - a small share of every increase that never decays, so many
//             separate events still leave a visible mark on the session
//
// score = min(100, live + history).  `peak` is the highest score reached,
// which is what a faculty member reviewing after the exam cares about.
//
// This file has no React or browser dependencies, so it can be unit-tested
// and reused by the backend later.

import { PROCTORING_CONFIG } from "./proctoringConfig";

const clamp = (value, min, max) => Math.max(min, Math.min(max, value));
const round1 = (value) => Math.round(value * 10) / 10;

let idCounter = 0;

function makeId(type) {
  const random =
    typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
      ? crypto.randomUUID()
      : `${Date.now().toString(36)}-${(idCounter++).toString(36)}-${Math.random()
          .toString(36)
          .slice(2, 8)}`;

  return `${type}-${random}`;
}

export function getRiskLevel(score, levels = PROCTORING_CONFIG.risk.levels) {
  if (score <= levels.lowMax) return "LOW";
  if (score <= levels.mediumMax) return "MEDIUM";
  if (score <= levels.highMax) return "HIGH";
  return "CRITICAL";
}

/**
 * Event shape: { id, type, confidence, timestamp, metadata }
 * `id` is unique, so evidence can be linked to the exact event.
 *
 * metadata.confidenceSource explains what `confidence` means:
 *   "model"       - detector score (phone)
 *   "frame_ratio" - share of frames that agreed during the episode (off-screen)
 *   "rule"        - observed continuously for the required time; there is no
 *                   probability behind it, so it should not be shown as "100%"
 */
export function createEvent(type, confidence = 1, metadata = {}) {
  return {
    id: makeId(type),
    type,
    confidence,
    timestamp: new Date().toISOString(),
    metadata,
  };
}

/** Human-readable confidence text for the UI. Works for events and evidence records. */
export function describeConfidence(item) {
  const confidence = item?.confidence ?? 1;
  const percent = Math.round(confidence * 100);

  switch (item?.metadata?.confidenceSource) {
    case "model":
      return `Detector score: ${percent}%`;
    case "frame_ratio":
      return `Consistency: ${percent}%`;
    case "rule":
      return "Rule-based (observed continuously)";
    default:
      return `Confidence: ${percent}%`;
  }
}

export function createRiskEngine(riskConfig = PROCTORING_CONFIG.risk) {
  let live = 0;
  let history = 0;
  let peak = 0;

  const recent = {}; // type -> [timestampMs] of earlier events (for repetition)
  const active = {}; // type -> { confidence, accrued } for conditions still going

  function total() {
    return Math.min(100, live + history);
  }

  function addRisk(points) {
    const remembered = points * riskConfig.historyShare;

    live = clamp(live + (points - remembered), 0, 100);
    history = Math.min(history + remembered, riskConfig.historyCap);

    peak = Math.max(peak, total());
  }

  function snapshot() {
    const score = Math.round(total());
    const peakScore = Math.round(peak);

    return {
      score,
      level: getRiskLevel(score, riskConfig.levels),
      peak: peakScore,
      peakLevel: getRiskLevel(peakScore, riskConfig.levels),
    };
  }

  /**
   * Add a new event to the score.
   * Returns { event, snapshot } where event is a copy with `risk` (its impact)
   * and `repeatCount` (earlier events of the same type in the window).
   */
  function registerEvent(event, nowMs = Date.now()) {
    const rule = riskConfig.events[event.type];

    if (!rule) {
      return { event: { ...event, risk: 0, repeatCount: 0 }, snapshot: snapshot() };
    }

    const confidence = clamp(event.confidence ?? 1, 0, 1);

    const earlier = (recent[event.type] || []).filter(
      (time) => nowMs - time <= riskConfig.repeatWindowMs
    );

    const multiplier = Math.min(
      1 + earlier.length * riskConfig.repeatStep,
      riskConfig.repeatMaxMultiplier
    );

    recent[event.type] = [...earlier, nowMs];

    const impact = rule.base * confidence * multiplier;

    addRisk(impact);

    active[event.type] = { confidence, accrued: 0 };

    return {
      event: { ...event, risk: round1(impact), repeatCount: earlier.length },
      snapshot: snapshot(),
    };
  }

  /**
   * Call once per frame.
   * activeTypes: event types whose condition is STILL going on right now.
   * Returns the current snapshot.
   */
  function tick(dtSeconds, activeTypes = []) {
    const dt = clamp(dtSeconds, 0, 1);
    const activeSet = new Set(activeTypes);

    // A condition that ended closes its episode.
    for (const type of Object.keys(active)) {
      if (!activeSet.has(type)) delete active[type];
    }

    // Conditions that continue keep adding risk, up to a per-episode cap.
    for (const type of activeSet) {
      const rule = riskConfig.events[type];
      const state = active[type];

      if (!rule || !state) continue;

      const room = rule.maxOngoing - state.accrued;
      if (room <= 0) continue;

      const gain = Math.min(rule.ongoingPerSecond * state.confidence * dt, room);

      state.accrued += gain;
      addRisk(gain);
    }

    // Normal behaviour: the live part falls back towards zero.
    if (activeSet.size === 0) {
      live = Math.max(0, live - riskConfig.decayPerSecond * dt);
    }

    return snapshot();
  }

  function reset() {
    live = 0;
    history = 0;
    peak = 0;

    for (const key of Object.keys(recent)) delete recent[key];
    for (const key of Object.keys(active)) delete active[key];
  }

  return { registerEvent, tick, reset, getSnapshot: snapshot };
}