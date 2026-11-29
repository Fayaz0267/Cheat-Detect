import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { getRiskLevel, describeConfidence } from "./proctoring/riskEngine";
import { PROCTORING_CONFIG } from "./proctoring/proctoringConfig";

const { sessionKey: SESSION_KEY, evidenceKey: EVIDENCE_KEY } =
  PROCTORING_CONFIG.storage;

const EVENT_CONFIG = {
  PHONE_VISIBLE: {
    label: "Visible Secondary Device",
    severity: "HIGH",
    description:
      "A phone-like device was visible in the camera frame. It may not belong to the student or be in use.",
  },
  SUSTAINED_OFF_SCREEN: {
    label: "Off-Screen Gaze",
    severity: "MEDIUM",
    description:
      "Repeated off-screen gaze was detected for an extended duration.",
  },
  MULTIPLE_FACES: {
    label: "Multiple Faces",
    severity: "CRITICAL",
    description: "More than one person was detected in the camera frame.",
  },
  FACE_MISSING: {
    label: "Face Missing",
    severity: "HIGH",
    description:
      "The student's face was not detected for the configured grace period.",
  },
};

function readRaw() {
  try {
    return {
      session: localStorage.getItem(SESSION_KEY),
      evidence: localStorage.getItem(EVIDENCE_KEY),
    };
  } catch (error) {
    console.error("Unable to read proctoring storage:", error);
    return { session: null, evidence: null };
  }
}

function parseJSON(text, fallback) {
  if (!text) return fallback;

  try {
    return JSON.parse(text);
  } catch (error) {
    console.error("Unable to parse proctoring data:", error);
    return fallback;
  }
}

function parseSession(raw) {
  const session = parseJSON(raw.session, null);

  if (!session) return null;

  const evidence = parseJSON(raw.evidence, []);

  return { ...session, evidence: Array.isArray(evidence) ? evidence : [] };
}

function buildReviewEvents(session) {
  if (!session?.events?.length) return [];

  // Evidence is matched to its event by eventId ONLY. Matching by event type
  // would show the wrong snapshot when the same event type happens twice.
  const evidenceByEventId = new Map(
    (session.evidence || [])
      .filter((item) => item.eventId)
      .map((item) => [item.eventId, item])
  );

  return session.events.map((event, index) => {
    const config =
      EVENT_CONFIG[event.type] || {
        label: event.type,
        severity: "MEDIUM",
        description: "An AI proctoring event was detected.",
      };

    const evidence = evidenceByEventId.get(event.id) || null;

    return {
      id: event.id || `${event.type}-${index}`,
      type: event.type,
      label: config.label,
      severity: config.severity,
      confidence: event.confidence ?? 1,
      confidenceText: describeConfidence(event),
      risk: event.risk ?? 0,
      repeatCount: event.repeatCount ?? 0,
      time: event.timestamp
        ? new Date(event.timestamp).toLocaleTimeString()
        : "Unknown",
      description: config.description,
      metadata: event.metadata || {},
      image: evidence?.image || null,
      evidence,
    };
  });
}

function severityClass(severity) {
  return severity.toLowerCase();
}

export default function FacultyDashboard() {
  const rawRef = useRef({ session: null, evidence: null });

  const [session, setSession] = useState(() => parseSession(readRaw()));
  const [filter, setFilter] = useState("ALL");
  const [reviewStatus, setReviewStatus] = useState("Pending Review");

  const events = useMemo(() => buildReviewEvents(session), [session]);

  // Only parse and re-render when the stored data really changed.
  const refreshSession = useCallback(() => {
    const raw = readRaw();

    if (
      raw.session === rawRef.current.session &&
      raw.evidence === rawRef.current.evidence
    ) {
      return;
    }

    rawRef.current = raw;
    setSession(parseSession(raw));
  }, []);

  useEffect(() => {
    refreshSession();

    const interval = window.setInterval(refreshSession, 1000);
    window.addEventListener("storage", refreshSession);

    return () => {
      window.clearInterval(interval);
      window.removeEventListener("storage", refreshSession);
    };
  }, [refreshSession]);

  const filteredEvents = useMemo(() => {
    if (filter === "ALL") return events;
    return events.filter((event) => event.severity === filter);
  }, [events, filter]);

  const calculatedRisk = Math.min(
    100,
    Math.round(events.reduce((total, event) => total + event.risk, 0))
  );

  // For review, the PEAK matters: the live score decays back to normal.
  const peakRisk = Math.round(session?.peakRiskScore ?? calculatedRisk);
  const peakLevel = session?.peakRiskLevel ?? getRiskLevel(peakRisk);

  const currentRisk = Math.round(session?.riskScore ?? 0);
  const currentLevel = session?.riskLevel ?? getRiskLevel(currentRisk);

  const markReviewed = () => {
    setReviewStatus("Reviewed");
  };

  // Prototype/testing helper only. A real dashboard must NOT let faculty delete
  // evidence; it should record a review decision per event instead.
  const clearEvents = () => {
    try {
      const current = parseJSON(localStorage.getItem(SESSION_KEY), {});

      localStorage.setItem(
        SESSION_KEY,
        JSON.stringify({
          ...current,
          events: [],
          riskScore: 0,
          riskLevel: "LOW",
          peakRiskScore: 0,
          peakRiskLevel: "LOW",
          updatedAt: new Date().toISOString(),
        })
      );

      localStorage.setItem(EVIDENCE_KEY, JSON.stringify([]));
    } catch (error) {
      console.error("Unable to clear proctoring session:", error);
    }

    refreshSession();
    setReviewStatus("Reviewed");
  };

  return (
    <main className="faculty-dashboard">
      <header className="dashboard-header">
        <div>
          <p className="dashboard-eyebrow">AI VIDEO INVIGILATION</p>
          <h1>Faculty Review Dashboard</h1>
          <p className="dashboard-subtitle">
            Review AI-detected events and supporting evidence before making a
            final decision.
          </p>
        </div>

        <div className="review-status">
          <span className="status-dot" />
          {reviewStatus}
        </div>
      </header>

      <section className="student-card">
        <div className="student-info">
          <div className="student-avatar">S</div>
          <div>
            <span className="label">Student</span>
            <h2>{session?.studentName || session?.studentId || "No active session"}</h2>
            <p>
              Exam ID: {session?.examId || "—"} · Session:{" "}
              {session?.sessionId || "—"}
            </p>
          </div>
        </div>

        <div className="exam-info">
          <span className="label">Exam</span>
          <strong>{session?.examName || "Online Examination"}</strong>
          <span>
            {session?.startedAt
              ? `Started ${new Date(session.startedAt).toLocaleTimeString()}`
              : "No active session"}
          </span>
        </div>
      </section>

      <section className="metrics-grid">
        <article className={`metric-card risk-${peakLevel.toLowerCase()}`}>
          <span className="metric-label">Peak Risk</span>
          <strong>{peakRisk}</strong>
          <span>/ 100 · {peakLevel}</span>
          <span>
            Now: {currentRisk} · {currentLevel}
          </span>
        </article>

        <article className="metric-card">
          <span className="metric-label">Events Detected</span>
          <strong>{events.length}</strong>
          <span>AI-generated events</span>
        </article>

        <article className="metric-card">
          <span className="metric-label">High / Critical</span>
          <strong>
            {events.filter(
              (event) =>
                event.severity === "HIGH" || event.severity === "CRITICAL"
            ).length}
          </strong>
          <span>Require attention</span>
        </article>

        <article className="metric-card">
          <span className="metric-label">Session Status</span>
          <strong>
            {session?.cameraStatus === "Connected" ? "Active" : "Check"}
          </strong>
          <span>
            Camera: {session?.cameraStatus || "No session"}
          </span>
        </article>
      </section>

      <section className="review-grid">
        <div className="events-panel">
          <div className="panel-header">
            <div>
              <h2>Evidence & Event Timeline</h2>
              <p>AI detections recorded during the exam session.</p>
            </div>

            <div className="filter-buttons">
              {["ALL", "CRITICAL", "HIGH", "MEDIUM"].map((item) => (
                <button
                  key={item}
                  className={filter === item ? "active" : ""}
                  onClick={() => setFilter(item)}
                >
                  {item}
                </button>
              ))}
            </div>
          </div>

          <div className="event-list">
            {filteredEvents.length === 0 ? (
              <div className="empty-events">
                <strong>
                  {session
                    ? "No events to review"
                    : "No active proctoring session"}
                </strong>
                <span>
                  {session
                    ? "No matching AI detections were found."
                    : "Open the student proctoring screen first to create a session."}
                </span>
              </div>
            ) : (
              filteredEvents.map((event) => (
                <article className="event-row" key={event.id}>
                  <div className={`event-severity ${severityClass(event.severity)}`}>
                    {event.severity}
                  </div>

                  <div className="event-main">
                    <div className="event-title">
                      <h3>{event.label}</h3>
                      <time>{event.time}</time>
                    </div>

                    <p>{event.description}</p>

                    <div className="event-meta">
                      <span>{event.confidenceText}</span>
                      <span>Risk +{event.risk}</span>
                      <span>{event.type}</span>
                      {event.repeatCount > 0 && (
                        <span>Repeat #{event.repeatCount + 1}</span>
                      )}
                      {event.metadata?.direction && (
                        <span>Direction: {event.metadata.direction}</span>
                      )}
                      {event.metadata?.duration !== undefined && (
                        <span>Duration: {event.metadata.duration}s</span>
                      )}
                      {event.metadata?.personCount !== undefined && (
                        <span>Persons: {event.metadata.personCount}</span>
                      )}
                    </div>
                  </div>

                  {event.image ? (
                    <img
                      src={event.image}
                      alt={`${event.label} evidence`}
                      className="evidence-preview"
                    />
                  ) : (
                    <div className="evidence-placeholder">
                      Evidence
                      <small>No snapshot</small>
                    </div>
                  )}
                </article>
              ))
            )}
          </div>
        </div>

        <aside className="decision-panel">
          <h2>Faculty Decision</h2>
          <p>
            AI results are indicators for review, not an automatic cheating
            verdict.
          </p>

          <div className="decision-box">
            <span>Current assessment</span>
            <strong>{reviewStatus}</strong>
          </div>

          <button className="primary-action" onClick={markReviewed}>
            Mark as Reviewed
          </button>

          <button className="secondary-action" onClick={clearEvents}>
            Clear Session Events
          </button>

          <div className="review-note">
            <strong>Important</strong>
            <span>
              Review the evidence and exam context before confirming any
              suspicious behavior.
            </span>
          </div>
        </aside>
      </section>
    </main>
  );
}