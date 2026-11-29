// src/proctoring/phoneDetector.js

import {
  ObjectDetector,
  FilesetResolver,
} from "@mediapipe/tasks-vision";

let objectDetector = null;

let lastDetectionTime = 0;

const DETECTION_INTERVAL = 200; // ~5 FPS

export async function initializePhoneDetector() {
  const vision =
    await FilesetResolver.forVisionTasks(
      "/mediapipe/wasm"
    );

  objectDetector =
    await ObjectDetector.createFromOptions(
      vision,
      {
        baseOptions: {
          modelAssetPath:
            "https://storage.googleapis.com/mediapipe-models/object_detector/efficientdet_lite0/float32/1/efficientdet_lite0.tflite",
        },

        runningMode: "VIDEO",

        maxResults: 5,

        scoreThreshold: 0.45,
      }
    );

  return objectDetector;
}

export function detectPhone(videoElement) {
  if (!objectDetector) {
    return {
      detected: false,
      confidence: 0,
      detections: [],
    };
  }

  const now = performance.now();

  // Don't run object detection on every frame.
  if (
    now - lastDetectionTime <
    DETECTION_INTERVAL
  ) {
    return null;
  }

  lastDetectionTime = now;

  const result =
    objectDetector.detectForVideo(
      videoElement,
      now
    );

  const detections =
    result?.detections || [];

  const phoneDetections =
    detections.filter((detection) => {
      const category =
        detection.categories?.[0];

      if (!category) return false;

      const name =
        (
          category.categoryName ||
          category.displayName ||
          ""
        ).toLowerCase();

      return (
        name === "cell phone" ||
        name === "cellphone" ||
        name === "mobile phone"
      );
    });

  if (phoneDetections.length === 0) {
    return {
      detected: false,
      confidence: 0,
      detections: [],
    };
  }

  const bestPhone =
    phoneDetections.reduce(
      (best, current) => {
        const bestScore =
          best.categories?.[0]?.score || 0;

        const currentScore =
          current.categories?.[0]?.score || 0;

        return currentScore > bestScore
          ? current
          : best;
      }
    );

  const confidence =
    bestPhone.categories?.[0]?.score || 0;

  return {
    detected: true,
    confidence,
    detections: phoneDetections,
  };
}