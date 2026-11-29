// src/proctoring/proctoringConfig.js
//
// Every tunable number for the frontend proctoring prototype lives here.
//
// IMPORTANT: these are STARTING values, not tested or "correct" values.
// Change them here, re-run the test scenarios, and compare results.
//
// Not in this file yet (still inside their own files, to be moved during the
// tuning pass):
//   faceDetector.js  -> min*Confidence (currently 0.5)
//   headPose.js      -> calibration frames, smoothing, thresholds
//   phoneDetector.js -> scoreThreshold (currently 0.45) and its own 200 ms throttle

export const PROCTORING_CONFIG = {
  loop: {
    detectIntervalMs: 65, // ~15 face checks per second
  },

  face: {
    missingGraceMs: 2500, // no face for this long -> FACE_MISSING
    multipleConfirmMs: 1500, // >1 face continuously for this long -> MULTIPLE_FACES
  },

  offScreen: {
    warningSeconds: 3.5, // UI hint only, no risk change
    eventSeconds: 6, // sustained off-screen -> SUSTAINED_OFF_SCREEN event
    returnGraceMs: 1000, // a quick glance back does not reset the episode
  },

  phone: {
    checkIntervalMs: 200,
    confirmMs: 1500, // phone must stay visible this long to become an event
    clearMs: 1000, // phone must be gone this long before the episode ends
  },

  evidence: {
    maxWidth: 960,
    maxHeight: 540,
    jpegQuality: 0.7,
    maxRecords: 30,
  },

  risk: {
    // score <= lowMax -> LOW, <= mediumMax -> MEDIUM, <= highMax -> HIGH, else CRITICAL
    levels: { lowMax: 30, mediumMax: 60, highMax: 80 },

    // Live risk falls by this many points per second while NO condition is active.
    decayPerSecond: 1.5,

    // Part of every risk increase is "remembered" and never decays, so a student
    // with many separate events does not look clean once the live part drains.
    historyShare: 0.25,
    historyCap: 35,

    // Repetition: each earlier event of the same type inside the window makes the
    // next one count more, up to a cap.
    repeatWindowMs: 10 * 60 * 1000,
    repeatStep: 0.25,
    repeatMaxMultiplier: 2,

    // Per event type:
    //   base             points when the event is logged (x confidence x repetition)
    //   ongoingPerSecond extra points per second while the condition keeps going
    //   maxOngoing       ceiling on those extra points for one episode (duration cap)
    events: {
      FACE_MISSING: { base: 10, ongoingPerSecond: 0.7, maxOngoing: 25 },
      MULTIPLE_FACES: { base: 30, ongoingPerSecond: 2.0, maxOngoing: 40 },
      PHONE_VISIBLE: { base: 30, ongoingPerSecond: 1.5, maxOngoing: 35 },
      SUSTAINED_OFF_SCREEN: { base: 10, ongoingPerSecond: 0.5, maxOngoing: 15 },
      // Defined but not emitted yet (camera disconnect handling is a later step).
      CAMERA_DISCONNECTED: { base: 30, ongoingPerSecond: 1.0, maxOngoing: 30 },
    },
  },

  // Temporary prototype storage (replaced by the backend API in Phase 2).
  storage: {
    sessionKey: "ai-proctoring-session",
    evidenceKey: "ai-proctoring-evidence",
    fallbackEvidenceRecords: 10, // used if the browser storage quota is exceeded
  },
};