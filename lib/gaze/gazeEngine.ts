import type { Vec3 } from "@/stores/viewer";

// 絵の視線の動き（段階 7）。計画の「視線の動きの仕様」を、状態ごとの振る舞いとして作る。
// 段階 1 の試作（SpikeGaze: 目標へ 1 回のサッカードと、ランダムなまばたきだけ）を置き換える。
//
// 角度は「絵の両目の中点から見た向き」（度。右・上が正）で扱う。距離（輻輳）は別にゆっくり動かす。
// 出力は目ごとの虹彩のずれ（px）とまぶたの開き。上限（形が崩れない範囲）は Painting 側でかける。
//
// 状態:
//   observing   見ている人がこちらを見ている → 顔（左目・右目・口）をなぞりながら観察する。まばたきは少なめ
//   lookedAway  見ている人が目をそらした → そのまま見続ける（なぞる間隔を長くし、目に留まる）
//   lost        顔を見失った直後 → 最後に見えた所をしばらく見続ける
//   rest        見失ってしばらくたった → ゆっくり描かれた視線へ戻る。安静時の頻度でまばたき

export type GazeState = "observing" | "lookedAway" | "lost" | "rest";

// 動きの値（出発点は文献の値。leva で変えられる）
export type GazeTuning = {
  // サッカードが始まるまでの遅れ（秒）。1 回ごとに ±25% 揺らす
  saccadeLatency: number;
  // 追従（スムーズパースート）で追える速さの上限（度/秒）と、目標の速さに対する割合
  pursuitMaxDegPerSec: number;
  pursuitGain: number;
  // 固視中の微小な動き: マイクロサッカードの回数（1 秒あたり）と大きさ（度）、漂いの大きさ（度）
  microsaccadeRate: number;
  microsaccadeDeg: number;
  driftDeg: number;
  // まばたきの回数（1 分あたり）。観察している間は減らす
  blinkPerMinObserving: number;
  blinkPerMinRest: number;
  // 輻輳（左右の目の寄り）が追いつく時間（秒）。サッカードより遅い
  vergenceTime: number;
};

export const DEFAULT_TUNING: GazeTuning = {
  saccadeLatency: 0.2,
  pursuitMaxDegPerSec: 30,
  pursuitGain: 0.9,
  microsaccadeRate: 1.5,
  microsaccadeDeg: 0.4,
  driftDeg: 0.12,
  blinkPerMinObserving: 9,
  blinkPerMinRest: 17,
  vergenceTime: 0.35,
};

export type GazeSettings = {
  // 虹彩のずれの倍率（段階 1 の判定で 2.5）
  k: number;
  faceScan: boolean;
  blink: boolean;
  // 眼球の半径（目元の画像の px）。虹彩のずれ = 半径 × sin(角度) × k
  eyeRadiusPx: number;
  tuning: GazeTuning;
};

export type EyeOutput = {
  offsets: { x: number; y: number; yawDeg: number; pitchDeg: number }[];
  lidOpen: number;
  state: GazeState;
};

type ViewerInput = {
  present: boolean;
  looking: boolean;
  position: Vec3;
  parts: { leftEye: Vec3; rightEye: Vec3; mouth: Vec3 };
};

type Angles = { yaw: number; pitch: number };

// 仕様の固定の値
const SACCADE_THRESHOLD_DEG = 0.7; // 止まった目標へのずれがこれを超えたらサッカード
const CATCH_UP_THRESHOLD_DEG = 2; // 追従中、遅れがこれを超えたら追いつくサッカード
const CATCH_UP_LATENCY = 0.1; // 追いつくサッカード・修正サッカードの遅れ（秒）
const MOVING_DEG_PER_SEC = 1.5; // 目標がこれより速く動いていたら追従する
const UNDERSHOOT_MIN_DEG = 5; // これより大きいサッカードは、ときどき手前で止まる
const UNDERSHOOT_CHANCE = 0.3;
const UNDERSHOOT_RATIO = 0.9;
const GLISSADE_S = 0.06; // サッカードの終わりの揺れ戻しの長さ
const GLISSADE_RATIO = 0.05; // 揺れ戻しの大きさ（サッカードの大きさに対する割合）
const BLINK_SACCADE_MIN_DEG = 8; // 大きなサッカードにはまばたきが伴いやすい
const BLINK_SACCADE_CHANCE = 0.25;
const LOST_HOLD = 1.5; // 秒。見失っても最後の所を見続ける時間
const REST_RETURN_DEG_PER_SEC = 6; // 描かれた視線へ戻る速さ
const DRIFT_TIME = 0.5; // 漂いが中心へ戻る時間（秒）
const MICROSACCADE_S = 0.025;
const BLINK_CLOSE = 0.1;
const BLINK_HOLD = 0.04;
const BLINK_OPEN = 0.2;
const BLINK_MIN_INTERVAL = 1.2;

const DEG = Math.PI / 180;
const minimumJerk = (t: number) => t * t * t * (10 - 15 * t + 6 * t * t);
const gauss = () => {
  const u = 1 - Math.random();
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * Math.random());
};
const length = (a: Angles) => Math.hypot(a.yaw, a.pitch);

export class GazeEngine {
  private gaze: Angles | null = null;
  private distance = 60;
  private last = 0;
  private state: GazeState = "rest";

  private saccade: {
    from: Angles;
    to: Angles;
    start: number;
    duration: number;
  } | null = null;
  private glissade = { until: -Infinity, dir: { yaw: 0, pitch: 0 }, amp: 0 };
  private pending: { since: number; latency: number } | null = null;

  // 目標の速さ（度/秒）の見積もり
  private target = {
    prev: null as Angles | null,
    velocity: { yaw: 0, pitch: 0 },
  };

  // 固視中の微小な動き（漂い＋マイクロサッカード）の、視線へのずれ
  private noise = { yaw: 0, pitch: 0 };
  private micro: { from: Angles; to: Angles; start: number } | null = null;

  private lastSeen = { time: -Infinity, target: null as Vec3 | null };
  private scan = {
    part: "center" as "left" | "right" | "mouth" | "center",
    next: 0,
  };
  private blink = { next: 2, start: -Infinity };

  update(
    now: number,
    viewer: ViewerInput,
    eyes: Vec3[],
    settings: GazeSettings,
  ): EyeOutput {
    const dt = Math.min(Math.max(now - this.last, 0), 0.1);
    this.last = now;
    const tuning = settings.tuning;
    const mid = {
      x: (eyes[0].x + eyes[1].x) / 2,
      y: (eyes[0].y + eyes[1].y) / 2,
    };

    // 状態と、見たい点
    let targetPoint: Vec3 | null = null;
    if (viewer.present) {
      this.state = viewer.looking ? "observing" : "lookedAway";
      targetPoint = this.scanTarget(now, viewer, settings.faceScan);
      this.lastSeen = { time: now, target: targetPoint };
    } else if (now - this.lastSeen.time < LOST_HOLD && this.lastSeen.target) {
      this.state = "lost";
      targetPoint = this.lastSeen.target;
    } else {
      this.state = "rest";
    }

    const desired: Angles = targetPoint
      ? {
          yaw: Math.atan2(targetPoint.x - mid.x, targetPoint.z) / DEG,
          pitch: Math.atan2(targetPoint.y - mid.y, targetPoint.z) / DEG,
        }
      : { yaw: 0, pitch: 0 };
    const desiredDistance = targetPoint?.z ?? 60;

    this.moveGaze(now, dt, desired, tuning);
    this.updateNoise(now, dt, tuning);

    // 輻輳: 見る点の距離はゆっくり追う
    this.distance +=
      (desiredDistance - this.distance) *
      (1 - Math.exp(-dt / Math.max(tuning.vergenceTime, 0.01)));

    const gaze = this.gaze ?? desired;
    const glissade = this.glissadeOffset(now);
    const yaw = (gaze.yaw + this.noise.yaw + glissade.yaw) * DEG;
    const pitch = (gaze.pitch + this.noise.pitch + glissade.pitch) * DEG;
    const point = {
      x: mid.x + Math.tan(yaw) * this.distance,
      y: mid.y + Math.tan(pitch) * this.distance,
      z: this.distance,
    };

    const offsets = eyes.map((eye) => {
      const eyeYaw = Math.atan2(point.x - eye.x, point.z);
      const eyePitch = Math.atan2(point.y - eye.y, point.z);
      return {
        x: settings.eyeRadiusPx * Math.sin(eyeYaw) * settings.k,
        y: -settings.eyeRadiusPx * Math.sin(eyePitch) * settings.k,
        yawDeg: eyeYaw / DEG,
        pitchDeg: eyePitch / DEG,
      };
    });

    return {
      offsets,
      lidOpen: this.updateBlink(now, settings.blink, tuning),
      state: this.state,
    };
  }

  // 顔をなぞる動き: 左目・右目・口の間を小さなサッカードで行き来する。両目を長く見る。
  // 目をそらされている間は、間隔を長くして目に留まる（「まだ見ている」）
  private scanTarget(now: number, viewer: ViewerInput, enabled: boolean): Vec3 {
    if (!enabled) return viewer.position;
    if (now >= this.scan.next || this.scan.part === "center") {
      const away = this.state === "lookedAway";
      const r = Math.random();
      const mouthChance = away ? 0.08 : 0.2;
      this.scan.part =
        r < mouthChance
          ? "mouth"
          : r < (1 + mouthChance) / 2
            ? "left"
            : "right";
      const [base, spread] =
        this.scan.part === "mouth"
          ? [0.3, 0.4]
          : away
            ? [1.2, 1.5]
            : [0.5, 0.9];
      this.scan.next = now + base + Math.random() * spread;
    }
    if (this.scan.part === "left") return viewer.parts.leftEye;
    if (this.scan.part === "right") return viewer.parts.rightEye;
    return viewer.parts.mouth;
  }

  private moveGaze(
    now: number,
    dt: number,
    desired: Angles,
    tuning: GazeTuning,
  ) {
    // 目標の速さ（追従するかどうかの判断と、追従の速さに使う）
    const t = this.target;
    if (t.prev && dt > 0) {
      const k = 1 - Math.exp(-dt / 0.1);
      t.velocity.yaw += ((desired.yaw - t.prev.yaw) / dt - t.velocity.yaw) * k;
      t.velocity.pitch +=
        ((desired.pitch - t.prev.pitch) / dt - t.velocity.pitch) * k;
    }
    t.prev = { ...desired };

    if (!this.gaze) {
      this.gaze = { ...desired };
      return;
    }

    // サッカードの最中
    if (this.saccade) {
      const s = this.saccade;
      const p = (now - s.start) / s.duration;
      if (p < 1) {
        const m = minimumJerk(p);
        this.gaze = {
          yaw: s.from.yaw + (s.to.yaw - s.from.yaw) * m,
          pitch: s.from.pitch + (s.to.pitch - s.from.pitch) * m,
        };
        return;
      }
      this.gaze = { ...s.to };
      this.saccade = null;
    }

    // 見失ってしばらくたったら、サッカードではなくゆっくり描かれた視線へ戻る
    if (this.state === "rest") {
      this.pending = null;
      const error = {
        yaw: desired.yaw - this.gaze.yaw,
        pitch: desired.pitch - this.gaze.pitch,
      };
      const e = length(error);
      if (e > 1e-3) {
        const step = Math.min(e, REST_RETURN_DEG_PER_SEC * dt) / e;
        this.gaze.yaw += error.yaw * step;
        this.gaze.pitch += error.pitch * step;
      }
      return;
    }

    const error = {
      yaw: desired.yaw - this.gaze.yaw,
      pitch: desired.pitch - this.gaze.pitch,
    };
    const e = length(error);
    const speed = length(t.velocity);
    const moving = speed > MOVING_DEG_PER_SEC;

    // 追従: 目標が動いている間は、少し遅れてなめらかに追う（速さに上限）
    if (moving) {
      let vy = t.velocity.yaw * tuning.pursuitGain;
      let vp = t.velocity.pitch * tuning.pursuitGain;
      const v = Math.hypot(vy, vp);
      if (v > tuning.pursuitMaxDegPerSec) {
        vy *= tuning.pursuitMaxDegPerSec / v;
        vp *= tuning.pursuitMaxDegPerSec / v;
      }
      this.gaze.yaw += vy * dt;
      this.gaze.pitch += vp * dt;
    }

    // サッカード: ずれが十分に大きくなったら、遅れて一気に移る。
    // 追従中は遅れが溜まったときだけ（追いつくサッカード）、遅れも短い
    const threshold = moving ? CATCH_UP_THRESHOLD_DEG : SACCADE_THRESHOLD_DEG;
    if (e < threshold) {
      this.pending = null;
      return;
    }
    if (!this.pending) {
      const corrective = this.glissade.until > now - 0.3;
      const latency =
        moving || corrective
          ? CATCH_UP_LATENCY
          : tuning.saccadeLatency * (0.75 + Math.random() * 0.5);
      this.pending = { since: now, latency };
    }
    if (now - this.pending.since < this.pending.latency) return;
    this.pending = null;

    // 動いている目標には、着く頃の位置を狙う
    const duration = 0.02 + 0.002 * e;
    const aim = {
      yaw: desired.yaw + (moving ? t.velocity.yaw * duration : 0),
      pitch: desired.pitch + (moving ? t.velocity.pitch * duration : 0),
    };
    // 大きなサッカードは、ときどき少し手前で止まる（後で小さな修正サッカードが出る）
    const ratio =
      e > UNDERSHOOT_MIN_DEG && Math.random() < UNDERSHOOT_CHANCE
        ? UNDERSHOOT_RATIO
        : 1;
    const to = {
      yaw: this.gaze.yaw + (aim.yaw - this.gaze.yaw) * ratio,
      pitch: this.gaze.pitch + (aim.pitch - this.gaze.pitch) * ratio,
    };
    this.saccade = { from: { ...this.gaze }, to, start: now, duration };
    // 止まる瞬間の揺れ戻し
    this.glissade = {
      until: now + duration + GLISSADE_S,
      dir: { yaw: error.yaw / e, pitch: error.pitch / e },
      amp: e * GLISSADE_RATIO,
    };
    // 大きなサッカードにはまばたきが伴いやすい
    if (e > BLINK_SACCADE_MIN_DEG && Math.random() < BLINK_SACCADE_CHANCE)
      this.startBlink(now);
  }

  // サッカードの終わりに、行き過ぎてから戻る小さな揺れ
  private glissadeOffset(now: number): Angles {
    const g = this.glissade;
    const start = g.until - GLISSADE_S;
    if (now < start || now > g.until) return { yaw: 0, pitch: 0 };
    const p = (now - start) / GLISSADE_S;
    const wobble = g.amp * Math.sin(p * Math.PI) * (1 - p);
    return { yaw: g.dir.yaw * wobble, pitch: g.dir.pitch * wobble };
  }

  // 固視中の微小な動き: ゆっくりした漂い（中心へ戻る酔歩）と、ときどきのマイクロサッカード（漂いを打ち消す向き）
  private updateNoise(now: number, dt: number, tuning: GazeTuning) {
    const n = this.noise;
    if (this.micro) {
      const p = (now - this.micro.start) / MICROSACCADE_S;
      if (p < 1) {
        const m = minimumJerk(p);
        n.yaw =
          this.micro.from.yaw + (this.micro.to.yaw - this.micro.from.yaw) * m;
        n.pitch =
          this.micro.from.pitch +
          (this.micro.to.pitch - this.micro.from.pitch) * m;
        return;
      }
      n.yaw = this.micro.to.yaw;
      n.pitch = this.micro.to.pitch;
      this.micro = null;
    }
    // サッカードの最中・見失って戻る間は動かさない
    if (this.saccade || this.state === "rest") return;

    // 漂い（Ornstein-Uhlenbeck 過程。大きさの標準偏差が driftDeg になるように）
    const sigma = tuning.driftDeg * Math.sqrt(2 / DRIFT_TIME);
    n.yaw += (-n.yaw / DRIFT_TIME) * dt + sigma * Math.sqrt(dt) * gauss();
    n.pitch += (-n.pitch / DRIFT_TIME) * dt + sigma * Math.sqrt(dt) * gauss();

    // マイクロサッカード
    if (Math.random() < tuning.microsaccadeRate * dt) {
      const angle = Math.random() * Math.PI * 2;
      const amp = tuning.microsaccadeDeg * (0.5 + Math.random() * 0.5);
      this.micro = {
        from: { ...n },
        to: {
          yaw: n.yaw * 0.3 + Math.cos(angle) * amp * 0.5,
          pitch: n.pitch * 0.3 + Math.sin(angle) * amp * 0.5,
        },
        start: now,
      };
    }
  }

  private startBlink(now: number) {
    if (now - this.blink.start < BLINK_MIN_INTERVAL) return;
    this.blink.start = now;
  }

  private updateBlink(
    now: number,
    enabled: boolean,
    tuning: GazeTuning,
  ): number {
    if (!enabled) return 1;
    if (now >= this.blink.next) {
      this.startBlink(now);
      const perMin =
        this.state === "observing"
          ? tuning.blinkPerMinObserving
          : this.state === "lookedAway"
            ? (tuning.blinkPerMinObserving + tuning.blinkPerMinRest) / 2
            : tuning.blinkPerMinRest;
      const mean = 60 / Math.max(perMin, 1);
      // 間隔は指数分布（ランダムに起きる出来事の間隔の形）。短すぎる間隔は避ける
      this.blink.next =
        now + Math.max(BLINK_MIN_INTERVAL, -Math.log(1 - Math.random()) * mean);
    }
    const t = now - this.blink.start;
    if (t < BLINK_CLOSE) return 1 - t / BLINK_CLOSE;
    if (t < BLINK_CLOSE + BLINK_HOLD) return 0;
    if (t < BLINK_CLOSE + BLINK_HOLD + BLINK_OPEN)
      return (t - BLINK_CLOSE - BLINK_HOLD) / BLINK_OPEN;
    return 1;
  }
}
