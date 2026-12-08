import {
  FaceLandmarker,
  FilesetResolver,
  type NormalizedLandmark,
} from "@mediapipe/tasks-vision";
import type { Vec3 } from "@/stores/viewer";
import { OneEuroFilter } from "./oneEuroFilter";
import { type DisplayAssumptions, IRIS_DIAMETER_CM } from "./units";

// MediaPipe の本体（wasm、15MB）は CDN から読む。package.json の版と合わせる
const WASM_BASE =
  "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@1.3.0/wasm";
const MODEL_PATH = "/models/face_landmarker.task";

// 顔のランドマークの番号（478 点。468〜477 が虹彩）
const LM = {
  rightIrisCenter: 468, // 画像の左側に写る目（本人の右目）
  rightIrisEdgeA: 469,
  rightIrisEdgeB: 471,
  leftIrisCenter: 473,
  leftIrisEdgeA: 474,
  leftIrisEdgeB: 476,
  mouthUpper: 13,
  mouthLower: 14,
} as const;

export type TrackedViewer = {
  position: Vec3;
  parts: { leftEye: Vec3; rightEye: Vec3; mouth: Vec3 };
};

type Listener = (viewer: TrackedViewer | null) => void;

export class FaceTracker {
  private landmarker: FaceLandmarker | null = null;
  private stream: MediaStream | null = null;
  private running = false;
  private lastVideoTime = -1;
  private filters = {
    x: new OneEuroFilter(1, 0.02),
    y: new OneEuroFilter(1, 0.02),
    z: new OneEuroFilter(0.5, 0.01),
  };

  constructor(
    private video: HTMLVideoElement,
    private getAssumptions: () => DisplayAssumptions,
    private onResult: Listener,
  ) {}

  async start() {
    const fileset = await FilesetResolver.forVisionTasks(WASM_BASE);
    const options = (delegate: "GPU" | "CPU") => ({
      baseOptions: { modelAssetPath: MODEL_PATH, delegate },
      runningMode: "VIDEO" as const,
      numFaces: 1,
    });
    try {
      this.landmarker = await FaceLandmarker.createFromOptions(
        fileset,
        options("GPU"),
      );
    } catch {
      // GPU が使えない環境では CPU で動かす
      this.landmarker = await FaceLandmarker.createFromOptions(
        fileset,
        options("CPU"),
      );
    }

    this.stream = await navigator.mediaDevices.getUserMedia({
      video: {
        facingMode: "user",
        width: { ideal: 640 },
        height: { ideal: 480 },
      },
      audio: false,
    });
    this.video.srcObject = this.stream;
    this.video.muted = true;
    this.video.playsInline = true;
    await this.video.play();

    this.running = true;
    this.loop();
  }

  stop() {
    this.running = false;
    for (const track of this.stream?.getTracks() ?? []) track.stop();
    this.landmarker?.close();
    this.landmarker = null;
  }

  private loop = () => {
    if (!this.running) return;
    this.detect();
    requestAnimationFrame(this.loop);
  };

  private detect() {
    const video = this.video;
    if (!this.landmarker || video.readyState < 2) return;
    // 同じ映像のフレームを 2 回解析しない
    if (video.currentTime === this.lastVideoTime) return;
    this.lastVideoTime = video.currentTime;

    const now = performance.now();
    const result = this.landmarker.detectForVideo(video, now);
    const landmarks = result.faceLandmarks[0];
    if (!landmarks) {
      this.onResult(null);
      return;
    }
    this.onResult(this.toViewer(landmarks, now / 1000));
  }

  // 画像上のランドマークを、画面の中心を原点とした実寸（cm）の位置に変える
  private toViewer(lm: NormalizedLandmark[], timeSec: number): TrackedViewer {
    const width = this.video.videoWidth;
    const height = this.video.videoHeight;
    const { cmPerCssPx, cameraHFovDeg } = this.getAssumptions();

    // 焦点距離（px）: 画像の幅の半分が、画角の半分に当たる
    const focalPx = width / 2 / Math.tan((cameraHFovDeg * Math.PI) / 180 / 2);

    const px = (p: NormalizedLandmark) => ({ x: p.x * width, y: p.y * height });
    const dist = (a: NormalizedLandmark, b: NormalizedLandmark) => {
      const pa = px(a);
      const pb = px(b);
      return Math.hypot(pa.x - pb.x, pa.y - pb.y);
    };

    // 虹彩の直径（px）から距離を出す。左右の平均で安定させる
    const irisPx =
      (dist(lm[LM.rightIrisEdgeA], lm[LM.rightIrisEdgeB]) +
        dist(lm[LM.leftIrisEdgeA], lm[LM.leftIrisEdgeB])) /
      2;
    const distanceCm = (focalPx * IRIS_DIAMETER_CM) / Math.max(irisPx, 1);

    // カメラは画面上端の中央にあると仮定する（スマホの横持ちは段階 6 で扱う）
    const cameraY = (window.innerHeight * cmPerCssPx) / 2;

    // 画像は鏡像ではないので、見ている人が自分の右へ動くと、画像の上では左へ動く
    const toWorld = (p: NormalizedLandmark, z: number): Vec3 => {
      const q = px(p);
      return {
        x: -((q.x - width / 2) / focalPx) * z,
        y: -((q.y - height / 2) / focalPx) * z + cameraY,
        z,
      };
    };

    const rightEye = toWorld(lm[LM.rightIrisCenter], distanceCm);
    const leftEye = toWorld(lm[LM.leftIrisCenter], distanceCm);
    const mouthUpper = toWorld(lm[LM.mouthUpper], distanceCm);
    const mouthLower = toWorld(lm[LM.mouthLower], distanceCm);
    const mouth = {
      x: (mouthUpper.x + mouthLower.x) / 2,
      y: (mouthUpper.y + mouthLower.y) / 2,
      z: distanceCm,
    };

    const raw = {
      x: (rightEye.x + leftEye.x) / 2,
      y: (rightEye.y + leftEye.y) / 2,
      z: distanceCm,
    };
    const position = {
      x: this.filters.x.filter(raw.x, timeSec),
      y: this.filters.y.filter(raw.y, timeSec),
      z: this.filters.z.filter(raw.z, timeSec),
    };
    // 顔の各部は、フィルターをかけた中点からの相対位置で動かす（ノイズを増やさないため）
    const shift = (p: Vec3): Vec3 => ({
      x: position.x + (p.x - raw.x),
      y: position.y + (p.y - raw.y),
      z: position.z,
    });

    return {
      position,
      parts: {
        leftEye: shift(leftEye),
        rightEye: shift(rightEye),
        mouth: shift(mouth),
      },
    };
  }
}
