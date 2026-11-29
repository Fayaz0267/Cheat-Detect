// src/proctoring/headPose.js

/*
 * Gaze + head direction detection using MediaPipe Face Landmarker.
 *
 * What's improved over the first version:
 *  1. Aspect-ratio correction  - landmarks are normalized to 0..1 on BOTH axes,
 *     so on a 16:9 video a "0.1" move in x is not the same distance as in y.
 *     We scale x by the video aspect before measuring anything.
 *  2. Roll-corrected eye axes  - iris offset is projected onto each eye's own
 *     corner-to-corner axis, so tilting the head doesn't fake a gaze shift.
 *  3. Stable vertical gaze     - normalized by eye WIDTH (constant) instead of
 *     eyelid height (which collapses when blinking / looking down).
 *  4. Head yaw + pitch         - turning the whole head away is now detected
 *     (the old version only looked at iris-in-eye, so a head turn with the
 *     eyes "locked" to the face was invisible).
 *  5. Gaze + head are fused    - both are expressed in units of their own
 *     threshold and added, so head turn + eye turn together trigger sooner.
 *  6. Blink rejection          - blink frames are ignored, not treated as DOWN.
 *  7. Robust calibration       - median of N good frames, with progress.
 *  8. Median smoothing + hysteresis + debounce - no flicker at the threshold.
 */

// -------------------------
// MediaPipe landmark indices
// -------------------------

const LEFT_EYE = {
  cornerA: 33,
  cornerB: 133,
  upper: 159,
  lower: 145,
  iris: [468, 469, 470, 471, 472],
};

const RIGHT_EYE = {
  cornerA: 362,
  cornerB: 263,
  upper: 386,
  lower: 374,
  iris: [473, 474, 475, 476, 477],
};

const NOSE_TIP = 1;
const FACE_LEFT = 234;
const FACE_RIGHT = 454;
const FOREHEAD = 10;
const CHIN = 152;

// -------------------------
// TUNING (all in one place)
// -------------------------

// Number of good frames used to learn the "looking at the screen" baseline.
const CALIBRATION_FRAMES = 40;

// Wait this long after (re)calibration starts before sampling the baseline, so the
// student can settle into a normal posture and look at the screen centre.
// Two recorder rounds showed baseline offsets of 0.03-0.05 in head yaw and about
// 0.02 in eye V when sampling started right after clicking Recalibrate.
const CALIBRATION_SETTLE_MS = 3000;
// Eyes: iris offset as a fraction of eye width, AFTER subtracting baseline.
const EYE_H_THRESHOLD = 0.09; // left / right
const EYE_V_THRESHOLD = 0.06; // up / down

// Head: nose offset as a fraction of face width/height, minus baseline.
const HEAD_YAW_THRESHOLD = 0.1; // roughly 15-20 degrees

// Ignore the first part of any head-yaw reading. Posture drift of up to about 0.03
// was measured while looking sideways with the eyes only, and it cancelled the eye
// signal on one side. A small deliberate head turn reads about 0.22.
const HEAD_YAW_DEADZONE = 0.05;
const HEAD_PITCH_THRESHOLD = 0.16;

// Head pitch (nose position) is a weak signal: bending the head, leaning in or the
// camera angle all change it while the eyes stay on the screen. So pitch alone may
// contribute at most this share of one threshold, and UP/DOWN needs the EYES to agree.
const HEAD_PITCH_MAX_SHARE = 0.6;
// A score of 1.0 == exactly at threshold. Hysteresis stops flicker.
const ENTER_SCORE = 1.0; // leave CENTER when score goes above this
const STAY_SCORE = 0.7; // return to CENTER only when it drops below this

// Debounce (frames at ~15 fps).
const ENTER_FRAMES = 4; // ~0.25 s before we report a direction
const EXIT_FRAMES = 3; // ~0.2 s before we report CENTER again

// Eye-open ratio (eyelid gap / eye width) below which we call it a blink.
const BLINK_RATIO = 0.12;

// Median filter window.
const SMOOTHING_FRAMES = 5;

// -------------------------
// State
// -------------------------

let baseline = null;
let history = [];
let stableDirection = "CENTER";
let candidateDirection = "CENTER";
let candidateFrames = 0;
let lastResult = null;
let calibrationStartAt = 0;
// -------------------------
// Utilities
// -------------------------

function clamp(value, min, max) {
  return Math.max(min, Math.min(max, value));
}

// Shrinks a value towards zero by `zone`, and returns 0 inside the zone.
function deadZone(value, zone) {
  if (Math.abs(value) <= zone) return 0;
  return value > 0 ? value - zone : value + zone;
}

function median(values) {
    if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2
    ? sorted[mid]
    : (sorted[mid - 1] + sorted[mid]) / 2;
}

function toPoint(landmark, aspect) {
  if (!landmark) return null;
  // Scale x so that x and y use the same units.
  return { x: landmark.x * aspect, y: landmark.y };
}

function averagePoint(points) {
  const valid = points.filter(Boolean);
  if (!valid.length) return null;

  return {
    x: valid.reduce((sum, p) => sum + p.x, 0) / valid.length,
    y: valid.reduce((sum, p) => sum + p.y, 0) / valid.length,
  };
}

function midpoint(a, b) {
  return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
}

function distance(a, b) {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

function dot(a, b) {
  return a.x * b.x + a.y * b.y;
}

/*
 * Builds a local coordinate system from two points.
 * u points along the line (towards image-right),
 * v is perpendicular (towards image-down).
 * Using this makes every measurement independent of head roll.
 */
function buildAxes(p1, p2) {
  const [a, b] = p1.x <= p2.x ? [p1, p2] : [p2, p1];
  const length = distance(a, b);

  if (length < 1e-6) return null;

  const u = { x: (b.x - a.x) / length, y: (b.y - a.y) / length };
  const v = { x: -u.y, y: u.x };

  return { a, b, u, v, length };
}

// -------------------------
// Per-eye measurement
// -------------------------

function measureEye(landmarks, eye, aspect) {
  const cornerA = toPoint(landmarks[eye.cornerA], aspect);
  const cornerB = toPoint(landmarks[eye.cornerB], aspect);
  const upper = toPoint(landmarks[eye.upper], aspect);
  const lower = toPoint(landmarks[eye.lower], aspect);
  const iris = averagePoint(
    eye.iris.map((index) => toPoint(landmarks[index], aspect))
  );

  if (!cornerA || !cornerB || !upper || !lower || !iris) return null;

  const axes = buildAxes(cornerA, cornerB);
  if (!axes) return null;

  const center = midpoint(axes.a, axes.b);
  const offset = { x: iris.x - center.x, y: iris.y - center.y };

  return {
    horizontal: dot(offset, axes.u) / axes.length,
    vertical: dot(offset, axes.v) / axes.length,
    openRatio: distance(upper, lower) / axes.length,
  };
}

// -------------------------
// Head yaw / pitch
// -------------------------

function measureHead(landmarks, aspect) {
  const nose = toPoint(landmarks[NOSE_TIP], aspect);
  const left = toPoint(landmarks[FACE_LEFT], aspect);
  const right = toPoint(landmarks[FACE_RIGHT], aspect);
  const forehead = toPoint(landmarks[FOREHEAD], aspect);
  const chin = toPoint(landmarks[CHIN], aspect);

  if (!nose || !left || !right || !forehead || !chin) return null;

  const axes = buildAxes(left, right);
  const faceHeight = distance(forehead, chin);

  if (!axes || faceHeight < 1e-6) return null;

  const faceCenter = midpoint(axes.a, axes.b);
  const verticalCenter = midpoint(forehead, chin);

  // Nose position relative to the middle of the face.
  const yaw =
    dot({ x: nose.x - faceCenter.x, y: nose.y - faceCenter.y }, axes.u) /
    axes.length;

  const pitch =
    dot(
      { x: nose.x - verticalCenter.x, y: nose.y - verticalCenter.y },
      axes.v
    ) / faceHeight;

  return { yaw, pitch };
}

// -------------------------
// Combined measurement for one frame
// -------------------------

function measureFrame(landmarks, aspect) {
  if (!landmarks || landmarks.length < 478) return null;

  const left = measureEye(landmarks, LEFT_EYE, aspect);
  const right = measureEye(landmarks, RIGHT_EYE, aspect);
  const head = measureHead(landmarks, aspect);

  if (!left || !right || !head) return null;

  const blink =
    left.openRatio < BLINK_RATIO || right.openRatio < BLINK_RATIO;

  return {
    eyeH: (left.horizontal + right.horizontal) / 2,
    eyeV: (left.vertical + right.vertical) / 2,
    yaw: head.yaw,
    pitch: head.pitch,
    openRatio: Math.min(left.openRatio, right.openRatio),
    blink,
  };
}

// -------------------------
// Public API
// -------------------------

export function resetHeadPoseBaseline() {
  calibrationStartAt = performance.now() + CALIBRATION_SETTLE_MS;
  baseline = null;
  history = [];
  stableDirection = "CENTER";
  candidateDirection = "CENTER";
  candidateFrames = 0;
  lastResult = null;
}

function emptyResult(direction, extra = {}) {
  return {
    direction,
    horizontal: 0,
    vertical: 0,
    calibrated: false,
    calibrationProgress: 0,
    debug: null,
    ...extra,
  };
}

/*
 * landmarks : result.faceLandmarks[0]
 * options   : { aspect } -> video.videoWidth / video.videoHeight
 */
export function calculateHeadPose(landmarks, options = {}) {
  const aspect = options.aspect > 0 ? options.aspect : 16 / 9;
  const frame = measureFrame(landmarks, aspect);

  if (!frame) {
    return emptyResult("UNKNOWN");
  }

  // -------------------------
  // CALIBRATION
  // -------------------------

  if (!baseline) {
    baseline = { samples: [], ready: false };
  }

  if (!baseline.ready) {
    // Settling period: let the student get comfortable before sampling.
    if (performance.now() < calibrationStartAt) {
      return emptyResult("CALIBRATING", { calibrationProgress: 0 });
    }

    if (!frame.blink) {
      baseline.samples.push(frame);
    }

    if (baseline.samples.length >= CALIBRATION_FRAMES) {
      baseline.eyeH = median(baseline.samples.map((s) => s.eyeH));
      baseline.eyeV = median(baseline.samples.map((s) => s.eyeV));
      baseline.yaw = median(baseline.samples.map((s) => s.yaw));
      baseline.pitch = median(baseline.samples.map((s) => s.pitch));
      baseline.ready = true;
      baseline.samples = [];

      console.log("Gaze calibration complete", {
        eyeH: baseline.eyeH,
        eyeV: baseline.eyeV,
        yaw: baseline.yaw,
        pitch: baseline.pitch,
      });
    } else {
      return emptyResult("CALIBRATING", {
        calibrationProgress: baseline.samples.length / CALIBRATION_FRAMES,
      });
    }
  }

  // -------------------------
  // BLINK: keep the previous answer
  // -------------------------

  if (frame.blink) {
    const held = lastResult || emptyResult("CENTER", { calibrated: true });

    // Keep the previous direction, but flag this frame as a blink for the debug panel.
    return {
      ...held,
      debug: held.debug
        ? { ...held.debug, blink: true, openRatio: frame.openRatio }
        : held.debug,
    };  }

  // -------------------------
  // RELATIVE VALUES + SMOOTHING
  // -------------------------

  history.push({
    eyeH: frame.eyeH - baseline.eyeH,
    eyeV: frame.eyeV - baseline.eyeV,
    yaw: frame.yaw - baseline.yaw,
    pitch: frame.pitch - baseline.pitch,
  });

  if (history.length > SMOOTHING_FRAMES) {
    history.shift();
  }

  const eyeH = median(history.map((h) => h.eyeH));
  const eyeV = median(history.map((h) => h.eyeV));
  const yaw = median(history.map((h) => h.yaw));
  const pitch = median(history.map((h) => h.pitch));

  // -------------------------
  // FUSION (units of "threshold")
  // -------------------------

  const yawShare = deadZone(yaw, HEAD_YAW_DEADZONE) / HEAD_YAW_THRESHOLD;

  const scoreH = eyeH / EYE_H_THRESHOLD + yawShare;
    const pitchShare = clamp(
    pitch / HEAD_PITCH_THRESHOLD,
    -HEAD_PITCH_MAX_SHARE,
    HEAD_PITCH_MAX_SHARE
  );

  const scoreV = eyeV / EYE_V_THRESHOLD + pitchShare;
  const limit = stableDirection === "CENTER" ? ENTER_SCORE : STAY_SCORE;

  const absH = Math.abs(scoreH);
  const absV = Math.abs(scoreV);

  let rawDirection = "CENTER";

  if (Math.max(absH, absV) > limit) {
    if (absH >= absV) {
rawDirection = scoreH > 0 ? "LEFT" : "RIGHT"; // positive = the student's own LEFT (measured)    } else {
      rawDirection = scoreV > 0 ? "DOWN" : "UP";
    }
  }

  // -------------------------
  // DEBOUNCE
  // -------------------------

  if (rawDirection === stableDirection) {
    candidateDirection = stableDirection;
    candidateFrames = 0;
  } else {
    if (rawDirection === candidateDirection) {
      candidateFrames += 1;
    } else {
      candidateDirection = rawDirection;
      candidateFrames = 1;
    }

    const needed = rawDirection === "CENTER" ? EXIT_FRAMES : ENTER_FRAMES;

    if (candidateFrames >= needed) {
      stableDirection = rawDirection;
      candidateFrames = 0;
    }
  }

  lastResult = {
    direction: stableDirection,
    horizontal: clamp(scoreH, -3, 3),
    vertical: clamp(scoreV, -3, 3),
    calibrated: true,
    calibrationProgress: 1,
    // Handy for tuning thresholds while you test.
    debug: {
      eyeH,
      eyeV,
      yaw,
      pitch,
      scoreH,
      scoreV,
      openRatio: frame.openRatio,
      blink: false,
    },  };

  return lastResult;
}