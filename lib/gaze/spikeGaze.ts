import type { Vec3 } from "@/stores/viewer";

// 段階 1 の試作用の視線の動き。4 つの案の違いは「どこを見るか（目標）」だけで、
// 目標への移り方（サッカード）とまばたきは共通にする。動き方の違いで判定がぶれないように
//
// 案:
//   static    (a) 動かさない（モナリザ効果だけ）
//   physical  (b) 眼球を回す。虹彩のずれ = 眼球の半径 × sin(角度) × 倍率 k（k = 1 が物理的に正しい量）
//             （当初の (c)「(b) を倍率で弱める」は、(b) に倍率をかけるのと同じなので (b) にまとめた）
//   reactive  (d) ふだんは正面。見ている人が動いたときだけ、遅れて見て、しばらくして戻る
export type GazeMode = "static" | "physical" | "reactive";

export type GazeSettings = {
  mode: GazeMode;
  // 虹彩のずれの倍率（1 = 物理的に正しい量）
  k: number;
  // 見ている人の左目・右目・口の間をなぞる
  faceScan: boolean;
  blink: boolean;
  // 眼球の半径（目元の画像の px）。虹彩のずれ = 半径 × sin(角度)
  eyeRadiusPx: number;
};

export type EyeOutput = {
  // 目ごとの虹彩のずれ（目元の画像の px、右と下が正）。上限はかけていない（目の形を知る側でかける）
  offsets: { x: number; y: number; yawDeg: number; pitchDeg: number }[];
  // まぶたの開き具合（1 = 開いている、0 = 閉じている）
  lidOpen: number;
};

type ViewerInput = {
  present: boolean;
  position: Vec3;
  parts: { leftEye: Vec3; rightEye: Vec3; mouth: Vec3 };
};

// 出発点の値（計画の「視線の動きの仕様」）
const SACCADE_LATENCY = 0.2; // 秒。目標が変わってから動き出すまで
const SACCADE_THRESHOLD_DEG = 0.7; // これより小さいずれでは動かない
const LOST_HOLD = 1.5; // 秒。顔を見失っても、最後の位置を見続ける時間
const REACT_MOVE_CM = 5; // (d) で「動いた」とみなす距離
const REACT_HOLD = 1.2; // 秒。(d) で見ている時間
const BLINK_MEAN_INTERVAL = 3.5; // 秒（1 分に約 17 回）
const BLINK_CLOSE = 0.1;
const BLINK_HOLD = 0.04;
const BLINK_OPEN = 0.2;

const sub = (a: Vec3, b: Vec3): Vec3 => ({
  x: a.x - b.x,
  y: a.y - b.y,
  z: a.z - b.z,
});
const lerp = (a: Vec3, b: Vec3, t: number): Vec3 => ({
  x: a.x + (b.x - a.x) * t,
  y: a.y + (b.y - a.y) * t,
  z: a.z + (b.z - a.z) * t,
});
const angleDeg = (a: Vec3, b: Vec3) => {
  const dot = a.x * b.x + a.y * b.y + a.z * b.z;
  const len = Math.hypot(a.x, a.y, a.z) * Math.hypot(b.x, b.y, b.z);
  return (Math.acos(Math.min(1, Math.max(-1, dot / len))) * 180) / Math.PI;
};
// 最小ジャーク軌道。速度が釣鐘形になり、サッカードの速度の形に近い
const minimumJerk = (t: number) => t * t * t * (10 - 15 * t + 6 * t * t);

export class SpikeGaze {
  // いま見ている点（3D、cm）
  private gazePoint: Vec3 | null = null;
  private saccade: {
    from: Vec3;
    to: Vec3;
    start: number;
    duration: number;
  } | null = null;
  private pendingSince: number | null = null;

  private lastSeen = { time: -Infinity, target: null as Vec3 | null };
  private scan = {
    part: "center" as "left" | "right" | "mouth" | "center",
    next: 0,
  };
  private react = { anchor: null as Vec3 | null, until: -Infinity };
  private blink = { next: 2, start: -Infinity };

  update(
    now: number,
    viewer: ViewerInput,
    eyes: Vec3[],
    settings: GazeSettings,
  ): EyeOutput {
    const mid = {
      x: (eyes[0].x + eyes[1].x) / 2,
      y: (eyes[0].y + eyes[1].y) / 2,
      z: 0,
    };
    // 正面（絵の前 60cm の点）
    const rest = { x: mid.x, y: mid.y, z: 60 };

    const desired = this.desiredTarget(now, viewer, rest, settings);
    this.moveGaze(now, mid, desired ?? rest);

    const gazePoint = this.gazePoint ?? rest;
    const k = settings.k;
    const offsets = eyes.map((eye) => {
      const dir = sub(gazePoint, eye);
      const yaw = Math.atan2(dir.x, dir.z);
      const pitch = Math.atan2(dir.y, dir.z);
      return {
        x: settings.eyeRadiusPx * Math.sin(yaw) * k,
        y: -settings.eyeRadiusPx * Math.sin(pitch) * k,
        // 確認用: 絵の目から見た、見ている点の角度（度。右と上が正）
        yawDeg: (yaw * 180) / Math.PI,
        pitchDeg: (pitch * 180) / Math.PI,
      };
    });

    return { offsets, lidOpen: this.updateBlink(now, settings.blink) };
  }

  private desiredTarget(
    now: number,
    viewer: ViewerInput,
    rest: Vec3,
    settings: GazeSettings,
  ): Vec3 | null {
    if (settings.mode === "static") return rest;

    let target: Vec3 | null = null;
    if (viewer.present) {
      target = this.scanTarget(now, viewer, settings.faceScan);
      this.lastSeen = { time: now, target };
    } else if (now - this.lastSeen.time < LOST_HOLD) {
      target = this.lastSeen.target;
    }
    if (!target) return rest;

    if (settings.mode === "reactive") {
      const anchor = this.react.anchor;
      if (
        !anchor ||
        Math.hypot(
          viewer.position.x - anchor.x,
          viewer.position.y - anchor.y,
          viewer.position.z - anchor.z,
        ) > REACT_MOVE_CM
      ) {
        this.react = { anchor: viewer.position, until: now + REACT_HOLD };
      }
      return now < this.react.until ? target : rest;
    }
    return target;
  }

  // 顔をなぞる動き: 左目・右目・口の間を、0.4〜1.2 秒ごとに移る。両目のほうを長く見る
  private scanTarget(now: number, viewer: ViewerInput, enabled: boolean): Vec3 {
    if (!enabled) return viewer.position;
    if (now >= this.scan.next || this.scan.part === "center") {
      const r = Math.random();
      this.scan.part = r < 0.4 ? "left" : r < 0.8 ? "right" : "mouth";
      this.scan.next = now + 0.4 + Math.random() * 0.8;
    }
    if (this.scan.part === "left") return viewer.parts.leftEye;
    if (this.scan.part === "right") return viewer.parts.rightEye;
    return viewer.parts.mouth;
  }

  // 目標が十分にずれたら、遅れて動き出し、一気に移る（サッカード）。それ以外はとどまる
  private moveGaze(now: number, mid: Vec3, desired: Vec3) {
    if (!this.gazePoint) {
      this.gazePoint = desired;
      return;
    }

    if (this.saccade) {
      const t = (now - this.saccade.start) / this.saccade.duration;
      if (t >= 1) {
        this.gazePoint = this.saccade.to;
        this.saccade = null;
      } else {
        this.gazePoint = lerp(
          this.saccade.from,
          this.saccade.to,
          minimumJerk(t),
        );
        return;
      }
    }

    const error = angleDeg(sub(this.gazePoint, mid), sub(desired, mid));
    if (error < SACCADE_THRESHOLD_DEG) {
      this.pendingSince = null;
      return;
    }
    this.pendingSince ??= now;
    if (now - this.pendingSince < SACCADE_LATENCY) return;

    // 所要時間 ≈ 20ms + 2ms × 角度（度）
    this.saccade = {
      from: this.gazePoint,
      to: desired,
      start: now,
      duration: 0.02 + 0.002 * error,
    };
    this.pendingSince = null;
  }

  private updateBlink(now: number, enabled: boolean): number {
    if (!enabled) return 1;
    if (now >= this.blink.next) {
      this.blink.start = now;
      // 間隔は指数分布（ランダムに起きる出来事の間隔の形）。短すぎる間隔は避ける
      this.blink.next =
        now + Math.max(1.2, -Math.log(1 - Math.random()) * BLINK_MEAN_INTERVAL);
    }
    const t = now - this.blink.start;
    if (t < BLINK_CLOSE) return 1 - t / BLINK_CLOSE;
    if (t < BLINK_CLOSE + BLINK_HOLD) return 0;
    if (t < BLINK_CLOSE + BLINK_HOLD + BLINK_OPEN)
      return (t - BLINK_CLOSE - BLINK_HOLD) / BLINK_OPEN;
    return 1;
  }
}
