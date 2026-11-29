import { useCallback, useEffect, useRef, useState } from "react";
import "./index.css";

import {
  initializeFaceDetector,
  detectFaces,
} from "./proctoring/faceDetector";

import {
  calculateHeadPose,
  resetHeadPoseBaseline,
} from "./proctoring/headPose";

import {
  initializePhoneDetector,
  detectPhone,
} from "./proctoring/phoneDetector";

import {
  createEvent,
  createRiskEngine,
  describeConfidence,
} from "./proctoring/riskEngine";

import { createEvidenceRecord } from "./proctoring/evidenceCapture";

import { PROCTORING_CONFIG } from "./proctoring/proctoringConfig";

import GazeRecorder from "./GazeRecorder";

// -------------------------
// Tuning lives in src/proctoring/proctoringConfig.js
// -------------------------

const {
  loop: LOOP,
  face: FACE,
  offScreen: OFF_SCREEN,
  phone: PHONE,
  evidence: EVIDENCE,
  storage: STORAGE,
} = PROCTORING_CONFIG;

const clamp = (value, min, max) => Math.max(min, Math.min(max, value));
const round1 = (value) => Number(value.toFixed(1));
const round2 = (value) => Number(value.toFixed(2));

// Temporary prototype storage. Replaced by the backend API in Phase 2.
function writeStorage(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
    return true;
  } catch (storageError) {
    console.error(`Unable to save ${key}:`, storageError);
    return false;
  }
}

function newOffScreenStats() {
  return { away: 0, total: 0, directions: {} };
}

function App() {
  const videoRef = useRef(null);
  const streamRef = useRef(null);
  const timerRef = useRef(null);

  // One risk engine for the whole session.
  const riskEngineRef = useRef(null);
  if (riskEngineRef.current === null) {
    riskEngineRef.current = createRiskEngine();
  }

  // Per-frame tracking (refs so the loop never reads stale state)
  const offScreenStartRef = useRef(null);
  const centerSinceRef = useRef(null);
  const eventLoggedRef = useRef(false);
  const offScreenEventsRef = useRef(0);
  const offScreenStatsRef = useRef(newOffScreenStats());
  const noFaceSinceRef = useRef(null);
  const noFaceEventLoggedRef = useRef(false);
  const multiSinceRef = useRef(null);
  const multiEventLoggedRef = useRef(false);
  const lastFrameRef = useRef(performance.now());
  const debugRef = useRef(null); // latest gaze readings, used by the dev recorder

  // Phone tracking
  const phoneReadyRef = useRef(false);
  const lastPhoneCheckRef = useRef(0);
  const phoneSinceRef = useRef(null);
  const phoneLastSeenRef = useRef(0);
  const phoneEventLoggedRef = useRef(false);
  const phoneScoresRef = useRef({ sum: 0, count: 0 });

  const [cameraStatus, setCameraStatus] = useState("Starting camera...");
  const [faceStatus, setFaceStatus] = useState("Starting AI...");
  const [personCount, setPersonCount] = useState(0);
  const [phoneStatus, setPhoneStatus] = useState("Starting AI...");
  const [phoneConfidence, setPhoneConfidence] = useState(0);
  const [headDirection, setHeadDirection] = useState("CENTER");
  const [calibration, setCalibration] = useState(0);
  const [offScreenTime, setOffScreenTime] = useState(0);
  const [offScreenEvents, setOffScreenEvents] = useState(0);
  const [riskScore, setRiskScore] = useState(0);
  const [riskLevel, setRiskLevel] = useState("LOW");
  const [peakRisk, setPeakRisk] = useState(0);
  const [peakRiskLevel, setPeakRiskLevel] = useState("LOW");
  const [events, setEvents] = useState([]);
  const [evidence, setEvidence] = useState([]);
  const [debug, setDebug] = useState(null);
  const [error, setError] = useState("");

  // Prototype session identity. Later these values will come from the college
  // exam system/API instead of being hard-coded.
  const [studentId] = useState("STUDENT-001");
  const [examId] = useState("EXAM-2026-001");
  const [sessionId] = useState("SESSION-001");

  // Set ONCE when the page loads. It must not change on later state updates.
  const [startedAt] = useState(() => new Date().toISOString());

  // -------------------------
  // Recalibrate (look at the centre of the screen first)
  // Development helper only: see the button below.
  // -------------------------

  const recalibrate = useCallback(() => {
    resetHeadPoseBaseline();

    offScreenStartRef.current = null;
    centerSinceRef.current = null;
    eventLoggedRef.current = false;
    offScreenStatsRef.current = newOffScreenStats();

    setCalibration(0);
    setOffScreenTime(0);
    setHeadDirection("CALIBRATING");
  }, []);

  // -------------------------
  // RISK + EVENT + EVIDENCE
  // -------------------------

  const applyRisk = useCallback((snapshot) => {
    setRiskScore(snapshot.score);
    setRiskLevel(snapshot.level);
    setPeakRisk(snapshot.peak);
    setPeakRiskLevel(snapshot.peakLevel);
  }, []);

  /**
   * Create one event, add it to the risk score, and capture a snapshot that is
   * linked to THAT event through eventId.
   */
  const logEvent = useCallback(
    (type, confidence = 1, metadata = {}) => {
      const event = createEvent(type, confidence, metadata);

      const { event: scoredEvent, snapshot } =
        riskEngineRef.current.registerEvent(event, Date.now());

      setEvents((previous) => [...previous, scoredEvent]);
      applyRisk(snapshot);

      const record = createEvidenceRecord({
        videoElement: videoRef.current,
        eventId: scoredEvent.id,
        eventType: scoredEvent.type,
        confidence: scoredEvent.confidence,
        riskScore: snapshot.score,
        metadata: scoredEvent.metadata,
      });

      if (record) {
        setEvidence((previous) =>
          [record, ...previous].slice(0, EVIDENCE.maxRecords)
        );
      }

      return scoredEvent;
    },
    [applyRisk]
  );

  // -------------------------
  // FACULTY DASHBOARD SYNC (temporary localStorage bridge)
  //
  // Two keys: the small session data is saved often, the heavy evidence
  // (images) only when it actually changes.
  // -------------------------

  useEffect(() => {
    writeStorage(STORAGE.sessionKey, {
      studentId,
      examId,
      sessionId,
      studentName: "Student Demo",
      examName: "Online Examination",
      startedAt,
      cameraStatus,
      personCount,
      riskScore,
      riskLevel,
      peakRiskScore: peakRisk,
      peakRiskLevel,
      events,
      updatedAt: new Date().toISOString(),
    });
  }, [
    studentId,
    examId,
    sessionId,
    startedAt,
    cameraStatus,
    personCount,
    riskScore,
    riskLevel,
    peakRisk,
    peakRiskLevel,
    events,
  ]);

  useEffect(() => {
    if (writeStorage(STORAGE.evidenceKey, evidence)) return;

    // Storage quota exceeded: keep only the newest records so the dashboard
    // keeps working instead of silently freezing.
    const trimmed = evidence.slice(0, STORAGE.fallbackEvidenceRecords);

    if (!writeStorage(STORAGE.evidenceKey, trimmed)) {
      try {
        localStorage.removeItem(STORAGE.evidenceKey);
      } catch (removeError) {
        console.error("Unable to clear evidence storage:", removeError);
      }
    }
  }, [evidence]);

  useEffect(() => {
    let mounted = true;

    function clearOffScreen() {
      offScreenStartRef.current = null;
      centerSinceRef.current = null;
      eventLoggedRef.current = false;
      offScreenStatsRef.current = newOffScreenStats();
      setOffScreenTime(0);
    }

    // A head turned far to the side makes the face (or its iris landmarks) drop
    // in and out of detection. Those frames must not restart an off-screen
    // episode that is already running, so they count as "away" instead.
    // Returns true when an episode was running.
    function holdOffScreen() {
      if (!offScreenStartRef.current) return false;

      centerSinceRef.current = null;

      const stats = offScreenStatsRef.current;

      stats.total += 1;
      stats.away += 1;

      return true;
    }

    // -------------------------
    // CAMERA + AI START
    // -------------------------

    async function startProctoring() {
      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          video: {
            width: { ideal: 1280 },
            height: { ideal: 720 },
            facingMode: "user",
          },
          audio: false,
        });

        // Component unmounted while waiting: release the camera.
        if (!mounted) {
          stream.getTracks().forEach((track) => track.stop());
          return;
        }

        streamRef.current = stream;

        if (videoRef.current) {
          videoRef.current.srcObject = stream;
          await videoRef.current.play();
        }

        setCameraStatus("Connected");

        // -------------------------
        // FACE DETECTOR
        // Own try/catch so an AI failure is not reported as a camera failure.
        // -------------------------

        try {
          await initializeFaceDetector();
        } catch (faceErr) {
          console.error("Face detector failed to start:", faceErr);

          if (!mounted) return;

          setFaceStatus("AI unavailable");
          setError(
            `Face detector failed to load: ${faceErr?.message || faceErr}`
          );
          return;
        }

        if (!mounted) return;

        setFaceStatus("AI Ready");

        resetHeadPoseBaseline();

        // -------------------------
        // PHONE DETECTOR
        // Own try/catch: if the phone model fails to load, face and
        // gaze proctoring must still run.
        // -------------------------

        try {
          await initializePhoneDetector();

          if (!mounted) return;

          phoneReadyRef.current = true;
          setPhoneStatus("Not detected");
        } catch (phoneErr) {
          console.error("Phone detector failed to start:", phoneErr);
          setPhoneStatus("Unavailable");
        }

        if (!mounted) return;

        lastFrameRef.current = performance.now();

        detectLoop();
      } catch (err) {
        console.error(err);

        setCameraStatus("Camera unavailable");
        setFaceStatus("AI unavailable");

        setError(
          err?.message || "Unable to start camera or AI proctoring."
        );
      }
    }

    // -------------------------
    // PHONE DETECTION (throttled + debounced)
    // -------------------------

    function runPhoneDetection(video, nowMs) {
      if (!phoneReadyRef.current) return;

      if (nowMs - lastPhoneCheckRef.current < PHONE.checkIntervalMs) return;
      lastPhoneCheckRef.current = nowMs;

      const phoneResult = detectPhone(video);

      if (!phoneResult) return;

      if (phoneResult.detected) {
        phoneLastSeenRef.current = nowMs;

        if (!phoneSinceRef.current) {
          phoneSinceRef.current = nowMs;
          phoneScoresRef.current = { sum: 0, count: 0 };
        }

        const confidence = phoneResult.confidence || 0;

        phoneScoresRef.current.sum += confidence;
        phoneScoresRef.current.count += 1;

        setPhoneStatus("Detected");
        setPhoneConfidence(Math.round(confidence * 100));
      } else if (phoneSinceRef.current) {
        // Detectors flicker. Only clear after the phone has been gone a while.
        if (nowMs - phoneLastSeenRef.current >= PHONE.clearMs) {
          phoneSinceRef.current = null;
          phoneEventLoggedRef.current = false;
          phoneScoresRef.current = { sum: 0, count: 0 };

          setPhoneStatus("Not detected");
          setPhoneConfidence(0);
        }
      } else {
        setPhoneStatus("Not detected");
        setPhoneConfidence(0);
      }
    }

    // -------------------------
    // ONE FRAME
    // -------------------------

    function processFrame(result, video) {
      const nowMs = Date.now();
      const frameNow = performance.now();
      const dt = Math.min((frameNow - lastFrameRef.current) / 1000, 0.5);
      lastFrameRef.current = frameNow;

      // Conditions that are STILL going on in this frame. The risk engine uses
      // this to keep adding risk (duration) and to pause decay.
      const activeConditions = [];

      // Cleared every frame; set again below only when one face is analysed.
      debugRef.current = null;

      const count = result.faceLandmarks?.length || 0;
      setPersonCount(count);

      // Episode bookkeeping that depends only on the face count.
      if (count > 0) {
        noFaceSinceRef.current = null;
        noFaceEventLoggedRef.current = false;
      }

      if (count <= 1) {
        multiSinceRef.current = null;
        multiEventLoggedRef.current = false;
      }

      // -------------------------
      // NO FACE
      // -------------------------

      if (count === 0) {
        setFaceStatus("Face not detected");
        setHeadDirection("UNKNOWN");
        setDebug(null);

        if (!noFaceSinceRef.current) noFaceSinceRef.current = nowMs;

        const missingMs = nowMs - noFaceSinceRef.current;

        // Brief face loss keeps a running off-screen episode alive. After the
        // grace period the absence is reported as FACE_MISSING instead.
        if (missingMs >= FACE.missingGraceMs || !holdOffScreen()) {
          clearOffScreen();
        } else if (eventLoggedRef.current) {
          activeConditions.push("SUSTAINED_OFF_SCREEN");
        }

        if (missingMs >= FACE.missingGraceMs && !noFaceEventLoggedRef.current) {
          noFaceEventLoggedRef.current = true;

          logEvent("FACE_MISSING", 1, {
            duration: round1(missingMs / 1000),
            confidenceSource: "rule",
          });
        }

        if (noFaceEventLoggedRef.current) {
          activeConditions.push("FACE_MISSING");
        }
      }

      // -------------------------
      // MULTIPLE FACES (must persist, one noisy frame is not enough)
      // -------------------------

      else if (count > 1) {
        setFaceStatus("Multiple faces detected");
        setHeadDirection("UNKNOWN");
        setDebug(null);
        clearOffScreen();

        if (!multiSinceRef.current) multiSinceRef.current = nowMs;

        const multiMs = nowMs - multiSinceRef.current;

        if (multiMs >= FACE.multipleConfirmMs && !multiEventLoggedRef.current) {
          multiEventLoggedRef.current = true;

          logEvent("MULTIPLE_FACES", 1, {
            personCount: count,
            duration: round1(multiMs / 1000),
            confidenceSource: "rule",
          });
        }

        if (multiEventLoggedRef.current) {
          activeConditions.push("MULTIPLE_FACES");
        }
      }

      // -------------------------
      // ONE FACE
      // -------------------------

      else {
        setFaceStatus("Face detected");

        const pose = calculateHeadPose(result.faceLandmarks[0], {
          aspect: video.videoWidth / video.videoHeight,
        });

        const direction = pose.direction;

        setHeadDirection(direction);
        setCalibration(Math.round((pose.calibrationProgress || 0) * 100));
        setDebug(pose.debug);
        debugRef.current = pose.debug;

        if (direction === "CALIBRATING") {
          // Don't judge the student while we have no reliable reading.
          clearOffScreen();
        } else if (direction === "UNKNOWN") {
          // Landmarks unusable (typical when the head is turned far away).
          // Keep a running off-screen episode alive and count it as "away".
          if (!holdOffScreen()) clearOffScreen();
        } else if (direction === "CENTER") {
          // Looking at the screen. Only reset the timer after a short
          // grace period so a quick glance back doesn't erase an episode.
          if (offScreenStartRef.current) {
            if (!centerSinceRef.current) centerSinceRef.current = nowMs;

            if (nowMs - centerSinceRef.current >= OFF_SCREEN.returnGraceMs) {
              clearOffScreen();
            }
          }
        } else {
          // LEFT / RIGHT / UP / DOWN
          centerSinceRef.current = null;

          if (!offScreenStartRef.current) {
            offScreenStartRef.current = nowMs;
            eventLoggedRef.current = false;
            offScreenStatsRef.current = newOffScreenStats();
          }
        }

        // -------------------------
        // OFF-SCREEN EPISODE
        // -------------------------

        if (offScreenStartRef.current) {
          // Track how consistently the student was looking away during the
          // episode. This becomes the event's confidence.
          if (direction !== "CALIBRATING" && direction !== "UNKNOWN") {
            const stats = offScreenStatsRef.current;

            stats.total += 1;

            if (direction !== "CENTER") {
              stats.away += 1;
              stats.directions[direction] =
                (stats.directions[direction] || 0) + 1;
            }
          }
        }

        if (offScreenStartRef.current) {
          const elapsed = (nowMs - offScreenStartRef.current) / 1000;

          setOffScreenTime(round1(elapsed));

          if (
            elapsed >= OFF_SCREEN.eventSeconds &&
            !eventLoggedRef.current
          ) {
            eventLoggedRef.current = true;
            offScreenEventsRef.current += 1;

            setOffScreenEvents(offScreenEventsRef.current);

            const stats = offScreenStatsRef.current;

            const agreement =
              stats.total > 0 ? clamp(stats.away / stats.total, 0, 1) : 1;

            const dominantDirection =
              Object.entries(stats.directions).sort(
                (a, b) => b[1] - a[1]
              )[0]?.[0] || direction;

            logEvent("SUSTAINED_OFF_SCREEN", round2(agreement), {
              direction: dominantDirection,
              duration: round1(elapsed),
              confidenceSource: "frame_ratio",
            });
          }

          if (eventLoggedRef.current) {
            activeConditions.push("SUSTAINED_OFF_SCREEN");
          }
        }
      }

      // -------------------------
      // PHONE
      // A phone is only reported if it is VISIBLE for a while. A phone outside
      // the camera frame cannot be detected.
      // -------------------------

      const phoneConfirmed =
        phoneSinceRef.current &&
        nowMs - phoneSinceRef.current >= PHONE.confirmMs;

      if (phoneConfirmed) {
        if (!phoneEventLoggedRef.current) {
          phoneEventLoggedRef.current = true;

          const { sum, count: samples } = phoneScoresRef.current;
          const meanScore = samples > 0 ? sum / samples : 0;

          logEvent("PHONE_VISIBLE", round2(meanScore), {
            source: "camera",
            phoneConfidence: round2(meanScore),
            confidenceSource: "model",
          });
        }

        activeConditions.push("PHONE_VISIBLE");
      }

      // -------------------------
      // RISK (time based, not frame based)
      // -------------------------

      applyRisk(riskEngineRef.current.tick(dt, activeConditions));
    }

    // -------------------------
    // DETECTION LOOP
    // -------------------------

    function detectLoop() {
      if (!mounted) return;

      const video = videoRef.current;

      try {
        if (video && video.readyState >= 2 && video.videoWidth > 0) {
          const result = detectFaces(video);

          // Phone check runs even when no face is visible.
          try {
            runPhoneDetection(video, Date.now());
          } catch (phoneErr) {
            console.error("Phone detection error:", phoneErr);
          }

          if (result) {
            processFrame(result, video);
          }
        }
      } catch (err) {
        // One bad frame must never stop the whole proctoring loop.
        console.error("Detection error:", err);
      }

      timerRef.current = setTimeout(detectLoop, LOOP.detectIntervalMs);
    }

    startProctoring();

    // -------------------------
    // CLEANUP
    // -------------------------

    return () => {
      mounted = false;

      if (timerRef.current) {
        clearTimeout(timerRef.current);
      }

      if (streamRef.current) {
        streamRef.current.getTracks().forEach((track) => track.stop());
      }
    };
    // logEvent and applyRisk are stable (they only use refs and state setters).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const calibrating = headDirection === "CALIBRATING";

  const offScreenWarning =
    offScreenTime >= OFF_SCREEN.warningSeconds &&
    offScreenTime < OFF_SCREEN.eventSeconds;

  return (
    <div className="app">
      {/* HEADER */}

      <header className="header">
        <div>
          <h1>AI Video Invigilation</h1>
          <p>Development Prototype</p>
        </div>

        <div className="system-status">
          <span
            className={`status-dot ${
              cameraStatus === "Connected" ? "online" : ""
            }`}
          />
          Camera: {cameraStatus}
        </div>
      </header>

      {/* DASHBOARD */}

      <main className="dashboard">
        {/* CAMERA */}

        <section className="camera-card">
          <div className="camera-header">
            <h2>Live Camera</h2>
            <span className="live-badge">LIVE</span>
          </div>

          <div className="video-container">
            <video ref={videoRef} autoPlay muted playsInline />

            {cameraStatus !== "Connected" && (
              <div className="camera-overlay">{cameraStatus}</div>
            )}

            {calibrating && cameraStatus === "Connected" && (
              <div className="camera-overlay">
                Look at the centre of the screen and stay still...{" "}
                {calibration}%
              </div>
            )}
          </div>

          {error && <div className="error-message">{error}</div>}
        </section>

        {/* STATUS */}

        <aside className="status-card">
          <h2>Proctoring Status</h2>

          <div className="status-item">
            <span>Camera</span>
            <strong>{cameraStatus}</strong>
          </div>

          <div className="status-item">
            <span>Face</span>
            <strong>{faceStatus}</strong>
          </div>

          <div className="status-item">
            <span>Persons</span>
            <strong>{personCount}</strong>
          </div>

          <div className="status-item">
            <span>Eye Gaze</span>
            <strong>
              {calibrating
                ? `CALIBRATING ${calibration}%`
                : headDirection}
            </strong>
          </div>

          <div className="status-item">
            <span>Off-screen Time</span>
            <strong>
              {offScreenTime}s{offScreenWarning ? " (warning)" : ""}
            </strong>
          </div>

          <div className="status-item">
            <span>Off-screen Events</span>
            <strong>{offScreenEvents}</strong>
          </div>

          <div className="status-item">
            <span>Phone</span>
            <strong>
              {phoneStatus}
              {phoneStatus === "Detected" && ` (${phoneConfidence}%)`}
            </strong>
          </div>

          {/* Raw numbers: use these to tune thresholds in headPose.js.
              Remove this block for production. */}
          {debug && (
            <>
              <div className="status-item">
                <span>Gaze H / V</span>
                <strong>
                  {debug.scoreH.toFixed(2)} / {debug.scoreV.toFixed(2)}
                </strong>
              </div>

              <div className="status-item">
                <span>Eye H / V</span>
                <strong>
                  {debug.eyeH.toFixed(3)} / {debug.eyeV.toFixed(3)}
                </strong>
              </div>

              <div className="status-item">
                <span>Head yaw / pitch</span>
                <strong>
                  {debug.yaw.toFixed(3)} / {debug.pitch.toFixed(3)}
                </strong>
              </div>
            </>
          )}

          {/* Development only. In a real exam a student must not be able to
              reset the gaze baseline, because recalibrating while looking
              away would hide the behaviour. Hidden in production builds. */}
          {import.meta.env.DEV && (
            <button
              type="button"
              onClick={recalibrate}
              style={{
                width: "100%",
                marginTop: 12,
                padding: "10px 12px",
                borderRadius: 8,
                border: "1px solid rgba(128,128,128,0.4)",
                background: "transparent",
                color: "inherit",
                cursor: "pointer",
                font: "inherit",
              }}
            >
              Recalibrate
            </button>
          )}

          {import.meta.env.DEV && (
            <GazeRecorder getSample={() => debugRef.current} />
          )}

          <div className="status-item">
            <span>Risk Level</span>
            <strong>{riskLevel}</strong>
          </div>

          <div className="status-item">
            <span>Peak Risk</span>
            <strong>
              {peakRisk} ({peakRiskLevel})
            </strong>
          </div>

          <div className="status-item">
            <span>Events</span>
            <strong>{events.length}</strong>
          </div>

          <div className="risk-box">
            <span>Risk Score</span>
            <strong>{riskScore} / 100</strong>
          </div>
        </aside>

        {/* EVIDENCE */}
        <section className="evidence-card">
          <div className="camera-header">
            <h2>Evidence & Events</h2>
            <span>{evidence.length}</span>
          </div>

          {evidence.length === 0 ? (
            <div className="evidence-empty">
              No evidence captured yet.
            </div>
          ) : (
            <div className="evidence-list">
              {evidence.map((item) => (
                <article className="evidence-item" key={item.id}>
                  <img
                    src={item.image}
                    alt={`${item.eventType} evidence`}
                    className="evidence-image"
                  />

                  <div className="evidence-details">
                    <strong>{item.eventType}</strong>

                    <span>
                      {new Date(item.timestamp).toLocaleTimeString()}
                    </span>

                    <span>{describeConfidence(item)}</span>

                    <span>
                      Risk: {Math.round(item.riskScore)} / 100
                    </span>

                    {item.metadata?.direction && (
                      <span>
                        Direction: {item.metadata.direction}
                      </span>
                    )}

                    {item.metadata?.duration !== undefined && (
                      <span>
                        Duration: {item.metadata.duration}s
                      </span>
                    )}

                    {item.metadata?.personCount !== undefined && (
                      <span>
                        Persons: {item.metadata.personCount}
                      </span>
                    )}
                  </div>
                </article>
              ))}
            </div>
          )}
        </section>
      </main>
    </div>
  );
}

export default App;