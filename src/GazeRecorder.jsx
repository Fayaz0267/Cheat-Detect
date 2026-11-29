// src/GazeRecorder.jsx
//
// DEVELOPMENT ONLY. Records ~3 seconds of gaze readings while you look at one
// spot, then shows the median and range of each value. Use it to set thresholds
// from real measurements instead of single screenshots.
// Remove it (and its lines in App.jsx) before college integration.
//
// Every button says exactly where to look, so nothing has to be typed.
// "Left" and "right" always mean YOUR left and right, as you face the screen.

import { useEffect, useRef, useState } from "react";

const POSITIONS = [
  {
    label: "CENTER",
    hint: "look at the centre of the screen, head still",
  },
  {
    label: "LEFT edge",
    hint: "eyes only, head still: look at the very left edge of your screen (your left)",
  },
  {
    label: "LEFT beyond",
    hint: "eyes only, head still: look at the wall just past the left edge of your screen",
  },
  {
    label: "RIGHT edge",
    hint: "eyes only, head still: look at the very right edge of your screen (your right)",
  },
  {
    label: "RIGHT beyond",
    hint: "eyes only, head still: look at the wall just past the right edge of your screen",
  },
  {
    label: "UP",
    hint: "eyes only, head still: look at the top edge of your screen",
  },
  {
    label: "DOWN",
    hint: "eyes only, head still: look down at your keyboard or desk",
  },
  {
    label: "HEAD LEFT small",
    hint: "turn your head a little to your left, like glancing at a neighbour, without turning your body",
  },
  {
    label: "HEAD RIGHT small",
    hint: "turn your head a little to your right, like glancing at a neighbour, without turning your body",
  },
];

const COUNTDOWN_SECONDS = 3;
const RECORD_MS = 3000;
const SAMPLE_MS = 66;
const MIN_SAMPLES = 15;
const FIELDS = ["eyeH", "eyeV", "yaw", "pitch", "scoreH", "scoreV", "openRatio"];

function median(values) {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2
    ? sorted[mid]
    : (sorted[mid - 1] + sorted[mid]) / 2;
}

function summarize(samples) {
  const summary = { n: samples.length };

  for (const field of FIELDS) {
    const values = samples
      .map((sample) => sample[field])
      .filter((value) => typeof value === "number");

    summary[field] = values.length
      ? {
          med: median(values),
          min: Math.min(...values),
          max: Math.max(...values),
        }
      : null;
  }

  summary.blinkPct = Math.round(
    (100 * samples.filter((sample) => sample.blink).length) / samples.length
  );

  return summary;
}

function formatRow(row) {
  if (row.failed) {
    return `${row.label}: not enough samples (n=${row.n}). Face lost or still calibrating.`;
  }

  const lines = [`${row.label}  n=${row.n}  blink-held=${row.blinkPct}%`];

  for (const field of FIELDS) {
    const stat = row[field];

    if (!stat) continue;

    lines.push(
      `  ${field.padEnd(9)} ${stat.med.toFixed(3)}  [${stat.min.toFixed(3)} .. ${stat.max.toFixed(3)}]`
    );
  }

  return lines.join("\n");
}

const buttonStyle = {
  padding: "6px 8px",
  borderRadius: 6,
  border: "1px solid rgba(128,128,128,0.4)",
  background: "transparent",
  color: "inherit",
  cursor: "pointer",
  font: "inherit",
};

export default function GazeRecorder({ getSample }) {
  const [phase, setPhase] = useState("idle"); // idle | countdown | recording
  const [seconds, setSeconds] = useState(0);
  const [active, setActive] = useState(null);
  const [rows, setRows] = useState([]);
  const [copied, setCopied] = useState(false);

  const timersRef = useRef([]);

  useEffect(() => {
    return () => {
      timersRef.current.forEach((id) => {
        clearTimeout(id);
        clearInterval(id);
      });
    };
  }, []);

  function startRecording(label) {
    setPhase("recording");

    const samples = [];

    const sampler = setInterval(() => {
      const sample = getSample();

      if (sample) samples.push({ ...sample });
    }, SAMPLE_MS);

    const finish = setTimeout(() => {
      clearInterval(sampler);
      setPhase("idle");

      if (samples.length < MIN_SAMPLES) {
        setRows((previous) => [
          ...previous,
          { label, failed: true, n: samples.length },
        ]);
        return;
      }

      setRows((previous) => [...previous, { label, ...summarize(samples) }]);
    }, RECORD_MS);

    timersRef.current.push(sampler, finish);
  }

  function record(item) {
    if (phase !== "idle") return;

    setActive(item);
    setPhase("countdown");
    setSeconds(COUNTDOWN_SECONDS);
    setCopied(false);

    let remaining = COUNTDOWN_SECONDS;

    const countdown = setInterval(() => {
      remaining -= 1;

      if (remaining > 0) {
        setSeconds(remaining);
        return;
      }

      clearInterval(countdown);
      startRecording(item.label);
    }, 1000);

    timersRef.current.push(countdown);
  }

  const resultText = rows.map(formatRow).join("\n\n");

  async function copyResults() {
    try {
      await navigator.clipboard.writeText(resultText);
      setCopied(true);
    } catch (copyError) {
      console.error("Copy failed:", copyError);
    }
  }

  return (
    <div
      style={{
        marginTop: 12,
        padding: 10,
        border: "1px dashed rgba(128,128,128,0.5)",
        borderRadius: 8,
        fontSize: 12,
      }}
    >
      <strong>Gaze recorder (dev only)</strong>

      <p style={{ margin: "6px 0", opacity: 0.75 }}>
        Press Recalibrate first and wait for the overlay to clear. Then click a
        button, return to your normal exam posture, and do what the message says
        before the countdown ends. Do not recalibrate again during a set.
      </p>

      <div
        style={{
          display: "grid",
          gridTemplateColumns: "1fr 1fr",
          gap: 6,
        }}
      >
        {POSITIONS.map((item) => (
          <button
            key={item.label}
            type="button"
            style={buttonStyle}
            disabled={phase !== "idle"}
            onClick={() => record(item)}
          >
            {item.label}
          </button>
        ))}
      </div>

      {phase === "countdown" && active && (
        <p style={{ margin: "8px 0 0" }}>
          <strong>{active.label}</strong> in {seconds}: {active.hint}
        </p>
      )}

      {phase === "recording" && active && (
        <p style={{ margin: "8px 0 0" }}>
          Recording <strong>{active.label}</strong>. Keep doing it...
        </p>
      )}

      {rows.length > 0 && (
        <>
          <pre
            style={{
              margin: "8px 0",
              maxHeight: 260,
              overflow: "auto",
              whiteSpace: "pre-wrap",
              fontSize: 11,
            }}
          >
            {resultText}
          </pre>

          <div style={{ display: "flex", gap: 6 }}>
            <button type="button" style={buttonStyle} onClick={copyResults}>
              {copied ? "Copied" : "Copy results"}
            </button>

            <button
              type="button"
              style={buttonStyle}
              onClick={() => {
                setRows([]);
                setCopied(false);
              }}
            >
              Clear
            </button>
          </div>
        </>
      )}
    </div>
  );
}