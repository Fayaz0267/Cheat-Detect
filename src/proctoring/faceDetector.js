import {
  FaceLandmarker,
  FilesetResolver,
} from "@mediapipe/tasks-vision";

let faceLandmarker = null;

export async function initializeFaceDetector() {
  const vision = await FilesetResolver.forVisionTasks(
    "/mediapipe/wasm"
  );

  faceLandmarker = await FaceLandmarker.createFromOptions(vision, {
    baseOptions: {
      modelAssetPath:
        "https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task",
    },

    runningMode: "VIDEO",

    numFaces: 3,

    minFaceDetectionConfidence: 0.5,
    minFacePresenceConfidence: 0.5,
    minTrackingConfidence: 0.5,

    outputFaceBlendshapes: false,
    outputFacialTransformationMatrixes: true,
  });

  return faceLandmarker;
}

export function detectFaces(videoElement) {
  if (!faceLandmarker) {
    return null;
  }

  return faceLandmarker.detectForVideo(
    videoElement,
    performance.now()
  );
}