// src/proctoring/evidenceCapture.js

import { PROCTORING_CONFIG } from "./proctoringConfig";

/**
 * Capture the current webcam frame as a downscaled JPEG data URL.
 *
 * Frames are scaled down (never up) to fit inside maxWidth x maxHeight while
 * keeping the aspect ratio, so evidence stays small enough for localStorage now
 * and for a cheap upload later.
 */
export function captureEvidenceFrame(videoElement, options = {}) {
  const { maxWidth, maxHeight, jpegQuality } = {
    ...PROCTORING_CONFIG.evidence,
    ...options,
  };

  if (!videoElement) {
    return null;
  }

  const sourceWidth = videoElement.videoWidth;
  const sourceHeight = videoElement.videoHeight;

  if (videoElement.readyState < 2 || sourceWidth <= 0 || sourceHeight <= 0) {
    return null;
  }

  const scale = Math.min(1, maxWidth / sourceWidth, maxHeight / sourceHeight);

  const width = Math.max(1, Math.round(sourceWidth * scale));
  const height = Math.max(1, Math.round(sourceHeight * scale));

  const canvas = document.createElement("canvas");

  canvas.width = width;
  canvas.height = height;

  const context = canvas.getContext("2d");

  if (!context) {
    return null;
  }

  context.drawImage(videoElement, 0, 0, width, height);

  return canvas.toDataURL("image/jpeg", jpegQuality);
}

/**
 * Create a complete evidence record linked to ONE event through eventId.
 */
export function createEvidenceRecord({
  videoElement,
  eventId,
  eventType,
  confidence = 1,
  riskScore = 0,
  metadata = {},
}) {
  const image = captureEvidenceFrame(videoElement);

  if (!image) {
    return null;
  }

  return {
    id: eventId ? `EVD-${eventId}` : `${eventType}-${Date.now()}`,
    eventId: eventId || null,
    eventType,
    confidence,
    riskScore,
    timestamp: new Date().toISOString(),
    image,
    metadata,
  };
}