import { diag } from "@/lib/diag";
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
  // 顔の向きの目安: 鼻の先、顔の左右の端（頬）、額と顎
  noseTip: 1,
  faceRight: 234, // 画像の左側（本人の右）
  faceLeft: 454,
  forehead: 10,
  chin: 152,
  // 目頭・目尻（虹彩が目の中のどこにあるかを見る）
  rightEyeOuter: 33,
  rightEyeInner: 133,
  leftEyeInner: 362,
  leftEyeOuter: 263,
} as const;

// 画面を見ているかの判定（段階 6）。顔の向きと、目の中の虹彩の位置から視線の向きを大まかに出す。
// 係数は見積もり（判断ポイントで、実際にカメラの前で確かめて直す）
// 鼻の先の横のずれ（顔の半分の幅に対する比）を角度にする係数。鼻の高さは顔の半分の幅のおよそ 0.6 倍
const NOSE_DEPTH_RATIO = 0.6;
// 虹彩が目の端まで寄ったときの、眼球の回転（度）
const EYE_ROTATION_DEG = 35;
// 画面の四角の外側に足す余白（画面の大きさに対する割合）。端の近くを見ている人も「見ている」に入れる
const SCREEN_MARGIN = 0.35;
// 見ている・見ていないが切り替わるまでに、続けてその判定が出ている時間（ms）
const LOOKING_HOLD_MS = 300;

export type TrackedViewer = {
  position: Vec3;
  parts: { leftEye: Vec3; rightEye: Vec3; mouth: Vec3 };
  // 画面を見ているか（大まかな判定。切り替わりにためらいを入れてある）
  looking: boolean;
  // 確認用: 視線が画面の面に当たる点（画面の中心を原点、cm）
  gazeHit: { x: number; y: number } | null;
};

// カメラの位置（画面の中心を原点、cm）。PC とスマホの縦持ちは画面の上端の中央、スマホの横持ちは左右の端
export function cameraPositionCm(cmPerCssPx: number): { x: number; y: number } {
  const halfW = (window.innerWidth * cmPerCssPx) / 2;
  const halfH = (window.innerHeight * cmPerCssPx) / 2;
  if (!window.matchMedia("(pointer: coarse)").matches)
    return { x: 0, y: halfH };
  const angle = screen.orientation?.angle ?? 0;
  // 端末を左へ倒した横持ち（90 度）では、上端にあったカメラが左の端に来る
  if (angle === 90) return { x: -halfW, y: 0 };
  if (angle === 270) return { x: halfW, y: 0 };
  return { x: 0, y: halfH };
}

// fresh: 推論の新しい結果か（false は、結果と結果の間を予測で埋めた値）
type Listener = (viewer: TrackedViewer | null, fresh: boolean) => void;

// 結果と結果の間の予測（2026-12-10）。推論は描画と GPU・CPU を分け合うので 1 回 40〜70ms かかり、更新は 1 秒に 12〜20 回。
// そのままだと目標が階段状に、遅れて動く。最後の結果の位置から、動いていた向きと速さで、
// 結果が届くまでの遅れの分も含めて毎フレーム先へ延ばす
// 先へ延ばす時間の上限（秒）と、延ばす量の上限（cm）
const PREDICT_MAX_S = 0.15;
const PREDICT_MAX_CM = 8;
// 速さの見積もりのならし（新しい値の割合）
const VELOCITY_SMOOTHING = 0.5;

// ランドマークの点（推論の結果。画像の幅・高さに対する 0〜1）
type Point = { x: number; y: number };

// 推論の回数（1 秒あたり）。スマホ（指で操作する端末）は 15 回から、ほかは 30 回から始める。
// 描画が間に合っていなければ 15 回に下げる（2026-12-10 のユーザーの判断: 端末に応じて切り替える。
// 端末の種類だけでは古い PC・新しいスマホを見分けられないので、実際のフレームの時間で決め、端末の種類は始めの値にする）
const RATE_HIGH = 30;
const RATE_LOW = 15;
// フレームの時間（ならした値）がこれを超えた状態が続いたら下げる（ms）
const SLOW_FRAME_MS = 20;
const SLOW_HOLD_MS = 2000;
// 下げた後、上げ直しを試すまでの時間（ms）。行ったり来たりしないように長くとる
const RETRY_AFTER_MS = 30000;
const FAST_FRAME_MS = 17.5;
const FAST_HOLD_MS = 5000;

// 確認用（?debug の表示）: 推論の場所、回数、1 回の時間
export const trackerStats = {
  delegate: "" as "" | "GPU" | "CPU",
  rate: 0,
  inferMs: 0,
  // 映像のコマを取ってから結果が戻るまで（ms）と、1 秒あたりの更新の回数
  latencyMs: 0,
  updatesPerSec: 0,
};
let updateCount = 0;
let updateCountSince = 0;

export class FaceTracker {
  private worker: Worker | null = null;
  private stream: MediaStream | null = null;
  private running = false;
  private busy = false;
  private latest: {
    viewer: TrackedViewer;
    at: number;
    velocity: Vec3;
  } | null = null;
  private sentAt = 0;
  private startedAt = 0;
  private lastSourceTime = -1;
  private nextSendAt = 0;
  private rate = RATE_HIGH;
  private pace = {
    emaMs: 16.7,
    lastAt: 0,
    slowSince: 0,
    fastSince: 0,
    loweredAt: 0,
  };
  private frameSize = { width: 640, height: 480 };
  private looking = { value: true, candidate: true, since: 0 };
  private filters = {
    // beta: 速く動いたときにノイズ除去を弱めて追う強さ。更新が 1 秒に十数回になったので、30 回のときの 0.02 から上げた
    x: new OneEuroFilter(1, 0.05),
    y: new OneEuroFilter(1, 0.05),
    z: new OneEuroFilter(0.5, 0.01),
  };

  constructor(
    private video: HTMLVideoElement,
    private getAssumptions: () => DisplayAssumptions,
    private onResult: Listener,
    // 確認用: カメラの代わりに使う画像（?fakecam）。カメラの許可なしで推論と負荷を確かめる
    private fakeSource: HTMLCanvasElement | null = null,
  ) {}

  private firstResultLogged = false;

  async start() {
    this.rate = window.matchMedia("(pointer: coarse)").matches
      ? RATE_LOW
      : RATE_HIGH;
    trackerStats.rate = this.rate;
    diag("推論: Worker を作る");
    const worker = new Worker(new URL("./faceWorker.ts", import.meta.url), {
      type: "module",
    });
    this.worker = worker;
    await new Promise<void>((resolve, reject) => {
      worker.onmessage = (event) => {
        const data = event.data;
        if (data.type === "ready") {
          trackerStats.delegate = data.delegate;
          resolve();
        } else if (data.type === "failed") reject(new Error(data.message));
      };
      worker.onerror = (event) => reject(new Error(event.message));
      worker.postMessage({
        type: "init",
        wasmBase: WASM_BASE,
        modelPath: new URL(MODEL_PATH, window.location.href).toString(),
        // 推論は CPU で動かす（2026-12-10 の計測: GPU だと展示室の描画と取り合い、1 回 46〜150ms。CPU は 38〜74ms）。
        // 比べるときは ?trackgpu
        delegate: new URLSearchParams(window.location.search).has("trackgpu")
          ? "GPU"
          : "CPU",
      });
    });
    diag(`推論: Worker の準備完了（${trackerStats.delegate}）`);
    worker.onmessage = (event) => this.receive(event.data);

    if (!this.fakeSource) {
      diag("カメラ: 許可を求める（getUserMedia）");
      this.stream = await navigator.mediaDevices.getUserMedia({
        video: {
          facingMode: "user",
          width: { ideal: 640 },
          height: { ideal: 480 },
        },
        audio: false,
      });
      diag("カメラ: 許可された");
      this.video.srcObject = this.stream;
      this.video.muted = true;
      this.video.playsInline = true;
      await this.video.play();
      diag("カメラ: 映像の再生を始めた");
    }

    this.running = true;
    this.startedAt = performance.now();
    requestAnimationFrame(this.loop);
  }

  stop() {
    this.running = false;
    for (const track of this.stream?.getTracks() ?? []) track.stop();
    this.worker?.terminate();
    this.worker = null;
    trackerStats.delegate = "";
  }

  private loop = (now: number) => {
    if (!this.running) return;
    this.adjustRate(now);
    this.predict();
    void this.send(now);
    requestAnimationFrame(this.loop);
  };

  // 描画が間に合っているかを見て、推論の回数を切り替える
  private adjustRate(now: number) {
    const p = this.pace;
    if (p.lastAt > 0) {
      const ms = Math.min(now - p.lastAt, 100);
      p.emaMs += (ms - p.emaMs) * 0.1;
    }
    p.lastAt = now;
    // 始めの 3 秒は、モデルの準備などでフレームが乱れるので判断しない
    if (document.hidden || now - this.startedAt < 3000) return;
    if (this.rate === RATE_HIGH) {
      if (p.emaMs > SLOW_FRAME_MS) {
        p.slowSince ||= now;
        if (now - p.slowSince > SLOW_HOLD_MS) {
          this.rate = RATE_LOW;
          p.loweredAt = now;
          p.fastSince = 0;
        }
      } else p.slowSince = 0;
    } else if (p.loweredAt > 0 && now - p.loweredAt > RETRY_AFTER_MS) {
      if (p.emaMs < FAST_FRAME_MS) {
        p.fastSince ||= now;
        if (now - p.fastSince > FAST_HOLD_MS) {
          this.rate = RATE_HIGH;
          p.slowSince = 0;
        }
      } else p.fastSince = 0;
    }
    trackerStats.rate = this.rate;
  }

  // 新しい映像のコマを Worker へ送る。前の推論が終わるまでは送らない（溜めない）
  private async send(now: number) {
    if (!this.worker || this.busy || now < this.nextSendAt) return;
    const source = this.fakeSource ?? this.video;
    if (!this.fakeSource) {
      if (this.video.readyState < 2) return;
      // 同じ映像のコマを 2 回解析しない
      if (this.video.currentTime === this.lastSourceTime) return;
      this.lastSourceTime = this.video.currentTime;
    }
    this.busy = true;
    this.sentAt = performance.now();
    this.nextSendAt = now + 1000 / this.rate;
    try {
      const bitmap = await createImageBitmap(source);
      this.worker?.postMessage(
        { type: "frame", bitmap, timeMs: performance.now() },
        [bitmap],
      );
      if (!this.worker) bitmap.close();
    } catch {
      this.busy = false;
    }
  }

  private receive(data: {
    type: string;
    points: Float32Array | null;
    width: number;
    height: number;
    inferMs: number;
  }) {
    if (data.type !== "result") return;
    this.busy = false;
    if (!this.firstResultLogged) {
      this.firstResultLogged = true;
      diag(
        `推論: 最初の結果（顔 ${data.points ? "あり" : "無し"}、${Math.round(data.inferMs)}ms）`,
      );
    }
    const t = performance.now();
    trackerStats.inferMs += (data.inferMs - trackerStats.inferMs) * 0.2;
    trackerStats.latencyMs += (t - this.sentAt - trackerStats.latencyMs) * 0.2;
    updateCount += 1;
    if (t - updateCountSince > 1000) {
      trackerStats.updatesPerSec =
        (updateCount * 1000) / (t - updateCountSince);
      updateCount = 0;
      updateCountSince = t;
    }
    if (!this.running) return;
    if (!data.points) {
      this.latest = null;
      this.onResult(null, true);
      return;
    }
    this.frameSize = { width: data.width, height: data.height };
    const lm: Point[] = [];
    for (let i = 0; i < data.points.length; i += 2)
      lm.push({ x: data.points[i], y: data.points[i + 1] });
    const at = performance.now();
    const viewer = this.toViewer(lm, at / 1000);
    const previous = this.latest;
    let velocity: Vec3 = { x: 0, y: 0, z: 0 };
    if (previous) {
      const dt = Math.max((at - previous.at) / 1000, 0.01);
      const k = VELOCITY_SMOOTHING;
      const v = (a: number, b: number, old: number) =>
        old + ((a - b) / dt - old) * k;
      velocity = {
        x: v(
          viewer.position.x,
          previous.viewer.position.x,
          previous.velocity.x,
        ),
        y: v(
          viewer.position.y,
          previous.viewer.position.y,
          previous.velocity.y,
        ),
        z: v(
          viewer.position.z,
          previous.viewer.position.z,
          previous.velocity.z,
        ),
      };
    }
    this.latest = { viewer, at, velocity };
    this.onResult(viewer, true);
  }

  // 最後の結果から、今の位置を予測して渡す（毎フレーム）
  private predict() {
    const latest = this.latest;
    if (!latest) return;
    const now = performance.now();
    const ahead = Math.min(
      (now - latest.at) / 1000 + trackerStats.latencyMs / 1000,
      PREDICT_MAX_S,
    );
    const clampCm = (value: number) =>
      Math.max(-PREDICT_MAX_CM, Math.min(PREDICT_MAX_CM, value));
    const d = {
      x: clampCm(latest.velocity.x * ahead),
      y: clampCm(latest.velocity.y * ahead),
      z: clampCm(latest.velocity.z * ahead),
    };
    const move = (p: Vec3): Vec3 => ({
      x: p.x + d.x,
      y: p.y + d.y,
      z: p.z + d.z,
    });
    const { viewer } = latest;
    this.onResult(
      {
        ...viewer,
        position: move(viewer.position),
        parts: {
          leftEye: move(viewer.parts.leftEye),
          rightEye: move(viewer.parts.rightEye),
          mouth: move(viewer.parts.mouth),
        },
      },
      false,
    );
  }

  // 画像上のランドマークを、画面の中心を原点とした実寸（cm）の位置に変える
  private toViewer(lm: Point[], timeSec: number): TrackedViewer {
    const { width, height } = this.frameSize;
    const { cmPerCssPx, cameraHFovDeg } = this.getAssumptions();

    // 焦点距離（px）: 画像の長い辺の半分が、画角の半分に当たる（スマホの縦持ちでは映像も縦長になる）
    const focalPx =
      Math.max(width, height) /
      2 /
      Math.tan((cameraHFovDeg * Math.PI) / 180 / 2);

    const px = (p: Point) => ({ x: p.x * width, y: p.y * height });
    const dist = (a: Point, b: Point) => {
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

    const camera = cameraPositionCm(cmPerCssPx);

    // 画像は鏡像ではないので、見ている人が自分の右へ動くと、画像の上では左へ動く
    const toWorld = (p: Point, z: number): Vec3 => {
      const q = px(p);
      return {
        x: -((q.x - width / 2) / focalPx) * z + camera.x,
        y: -((q.y - height / 2) / focalPx) * z + camera.y,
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

    const { looking, gazeHit } = this.judgeLooking(
      lm,
      position,
      camera,
      cmPerCssPx,
      timeSec * 1000,
    );

    return {
      position,
      looking,
      gazeHit,
      parts: {
        leftEye: shift(leftEye),
        rightEye: shift(rightEye),
        mouth: shift(mouth),
      },
    };
  }

  // 視線の向き（カメラへ向かう向きからの左右・上下の角度）を、顔の向きと虹彩の位置から出し、
  // 画面の面に当たる点が画面の四角（余白つき）に入るかで判定する。
  // 画像は鏡像ではないので、本人の右は画像の左（x が小さい）。右・上を正の角度にそろえる
  private judgeLooking(
    lm: Point[],
    eye: Vec3,
    camera: { x: number; y: number },
    cmPerCssPx: number,
    nowMs: number,
  ) {
    const clampUnit = (v: number) => Math.max(-1, Math.min(1, v));
    const halfFace = Math.max(
      Math.abs(lm[LM.faceLeft].x - lm[LM.faceRight].x) / 2,
      1e-4,
    );
    const faceMidX = (lm[LM.faceLeft].x + lm[LM.faceRight].x) / 2;
    const halfHeight = Math.max(
      Math.abs(lm[LM.chin].y - lm[LM.forehead].y) / 2,
      1e-4,
    );
    const faceMidY = (lm[LM.chin].y + lm[LM.forehead].y) / 2;
    const headYaw = Math.asin(
      clampUnit(-(lm[LM.noseTip].x - faceMidX) / halfFace / NOSE_DEPTH_RATIO),
    );
    const headPitch = Math.asin(
      clampUnit(-(lm[LM.noseTip].y - faceMidY) / halfHeight / NOSE_DEPTH_RATIO),
    );
    // 目の中の虹彩の横の位置（-1〜1）。両目の平均
    const irisIn = (center: number, a: number, b: number) => {
      const mid = (lm[a].x + lm[b].x) / 2;
      const half = Math.max(Math.abs(lm[a].x - lm[b].x) / 2, 1e-4);
      return clampUnit(-(lm[center].x - mid) / half);
    };
    const eyeYaw =
      ((irisIn(LM.rightIrisCenter, LM.rightEyeOuter, LM.rightEyeInner) +
        irisIn(LM.leftIrisCenter, LM.leftEyeInner, LM.leftEyeOuter)) /
        2) *
      ((EYE_ROTATION_DEG * Math.PI) / 180);

    // カメラへ向かう向きを基準に、角度を足した向きの線が、画面の面（z = 0）に当たる点
    const baseYaw = Math.atan2(camera.x - eye.x, eye.z);
    const basePitch = Math.atan2(camera.y - eye.y, eye.z);
    const yaw = baseYaw + headYaw + eyeYaw;
    const pitch = basePitch + headPitch;
    let gazeHit: { x: number; y: number } | null = null;
    let wanted = false;
    if (Math.abs(yaw) < 1.4 && Math.abs(pitch) < 1.4) {
      gazeHit = {
        x: eye.x + Math.tan(yaw) * eye.z,
        y: eye.y + Math.tan(pitch) * eye.z,
      };
      const margin = 1 + SCREEN_MARGIN;
      const halfW = ((window.innerWidth * cmPerCssPx) / 2) * margin;
      const halfH = ((window.innerHeight * cmPerCssPx) / 2) * margin;
      wanted = Math.abs(gazeHit.x) < halfW && Math.abs(gazeHit.y) < halfH;
    }
    // ためらい: 同じ判定がしばらく続いたら切り替える
    const l = this.looking;
    if (wanted !== l.candidate) {
      l.candidate = wanted;
      l.since = nowMs;
    } else if (wanted !== l.value && nowMs - l.since > LOOKING_HOLD_MS) {
      l.value = wanted;
    }
    return { looking: l.value, gazeHit };
  }
}
