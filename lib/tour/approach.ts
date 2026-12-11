// 絵に近寄る動き（StandingViewer）の計画と、時刻ごとの値。描画に依存しない計算なので、bun で検査できる。
//
// 実際の人の動きから作る（2026-12-11、批評役 2 体の指摘で作り直した）:
// 1. 歩き出し: まず体重を立ち足の側へ移す（約 0.45 秒）。重心はそのまま 1 歩目の片足立ちの中ほどまで同じ側へ動き続け、戻らない
// 2. 1 歩の中は倒立振子の形: 両足が着く所で頭が一番低く前への速さが一番速い、足が体の真下に来る所で頭が一番高く遅い。
//    頭は立ち足の側へ寄る（2 歩で 1 周期）。立った姿勢からの 1 歩目は、振り出した足が着くまで頭は沈まない
// 3. 止まり方: 最後の 1 歩の減速の中で止まりきる（前への速さは一方向に減り続ける）。最後の踵が着く所の浅い沈みから、
//    立った高さへ戻る。寄せ足を別の動きとして足すと「ほぼ止まってから、もう一度前へ出る」形になった
// 4. 身を乗り出すのは、止まって姿勢が落ち着いてからの別の動き（間を置いて、ゆっくり）。目はほとんど下がらない
//    （股関節から体を倒すと、前へ 5cm で目は約 0.2cm 下がる。2cm 下げると、かがむ動きになり見上げる角度も増えた）
// 5. 毎回同じ形にしない: 最初に体重を移す側、1 歩の時間、揺れの大きさ、乗り出す前の間・量・時間に揺らぎ
//
// 揺れは、見る先に視線を留めるので画面ではほとんど見えない（額縁の縁と壁がわずかに動く）。歩いている手がかりは主に前への速さの脈。

// 体重を立ち足へ移す時間（秒）と、そのときの横の寄り（1 歩目の左右の揺れに対する割合）
const WEIGHT_SHIFT_S = 0.45;
const WEIGHT_SHIFT_SWAY = 0.6;
// 歩幅の目安（cm）、1 歩の時間（秒）と揺らぎ（割合）、歩数の上限
const STEP_CM = 30;
const STEP_S = 0.68;
const STEP_JITTER = 0.04;
const MAX_STEPS = 4;
// 歩幅の下限（cm）。これより細かい歩に分けるなら、1 歩をゆっくり踏み出す（30cm ほど寄る人は 1 歩で寄る）
const MIN_STEP_CM = 24;
// 前への速さの最大（cm/s）。超えるなら歩数を増やし、それでも超えるなら歩く時間を延ばす。歩く TourCamera は 80cm/s
const PEAK_SPEED = 72;
// 速さの上がり・下がりにかける長さ（歩数）。1 歩の中の前への速さの上下（割合。遅く歩くほど位置と速さのエネルギーの交換は小さい）
const RAMP_STEPS = 0.6;
const STEP_SURGE = 0.13;
// 頭の上下（cm。両足が着く所で沈む）、最後の踵が着く所の沈みの割合、そこから立った高さへ戻る時間（秒）
const BOB_CM = 1.2;
const FINAL_BOB = 0.5;
const SETTLE_S = 0.3;
// 頭の左右（cm、立ち足の側へ）と傾き（度）。遅く歩くと、左右の振れは上下より大きい
const SWAY_CM = 2;
const ROLL_DEG = 0.3;
// 最後の歩の左右の振れの割合（止まる人は最後の 1 歩で横の振れが小さい。止まる直前に横へ寄って止まらないように）
const FINAL_SWAY = 0.6;
// 揺れの大きさの揺らぎ（割合）
const AMP_JITTER = 0.15;
// 身を乗り出す: 頭の高さが戻って止まりきってからの間（秒。2 つの動きを別の動きに見せるため 0.6 秒以上）、時間（秒）、前へ（cm）、目が下がる量（cm）
const LEAN_PAUSE_S: [number, number] = [0.6, 1.2];
const LEAN_S: [number, number] = [0.8, 1.2];
const LEAN_FORWARD_CM: [number, number] = [3, 5];
const LEAN_DOWN_CM = 0.3;
// 歩く部分の進み方の表の細かさ
const SAMPLES = 256;

const clamp01 = (x: number) => Math.min(1, Math.max(0, x));
export const smooth01 = (x: number) => {
  const t = clamp01(x);
  return t * t * (3 - 2 * t);
};
// 最小ジャークの形（0〜1）
export const minJerk = (x: number) => {
  const t = clamp01(x);
  return t * t * t * (10 - 15 * t + 6 * t * t);
};

export type ApproachPlan = {
  // 歩いて寄る距離（cm）
  distance: number;
  steps: number;
  // 踏み出してからの各歩の始まりの時刻（秒）。長さ steps + 1（最後は歩き終わり）
  stepStart: number[];
  walkS: number;
  ramp: number;
  surge: number;
  // 歩き終わりまでの時間を SAMPLES 等分した時刻での、進んだ割合
  progress: Float64Array;
  // 前への速さの最大（cm/s）
  peakSpeed: number;
  // 最初に体重を移す側（右が正）
  stance: 1 | -1;
  // 各歩の左右の揺れ（cm）、各歩の始まり（両足が着く所）の頭の沈み（cm、長さ steps + 1）
  swayAmp: number[];
  dip: number[];
  leanStart: number;
  leanS: number;
  leanForwardCm: number;
  leanDownCm: number;
  // 全体の時間（秒、体重を移し始めてから乗り出し終わるまで）
  endS: number;
};

export type ApproachSample = {
  // 寄る距離のうち進んだ割合（0〜1）
  forward: number;
  // 横（cm、右が正）・上下（cm）・傾き（度）の揺れ
  sway: number;
  bob: number;
  roll: number;
  // 身を乗り出した割合（0〜1）
  lean: number;
  done: boolean;
};

const between = (rand: () => number, [a, b]: [number, number]) =>
  a + (b - a) * rand();
const jitter = (rand: () => number, amount: number) =>
  1 + (rand() * 2 - 1) * amount;

// 1 歩の中の位置（その歩の番号と、歩の中の割合 0〜1）
function stepAt(plan: ApproachPlan, tw: number) {
  const s = plan.stepStart;
  let k = 0;
  while (k < plan.steps - 1 && tw >= s[k + 1]) k++;
  return { k, phase: clamp01((tw - s[k]) / (s[k + 1] - s[k])) };
}

// 前への速さの形（大きさは後で合わせる）
function speedShape(plan: ApproachPlan, tw: number) {
  const u = tw / plan.walkS;
  const envelope = smooth01(u / plan.ramp) * smooth01((1 - u) / plan.ramp);
  const { phase } = stepAt(plan, tw);
  // 1 歩の中の上下は、速さの上がり・下がりの所では弱める（止まり際の減速を一方向に保つ）
  return envelope * (1 + plan.surge * envelope * Math.cos(2 * Math.PI * phase));
}

function buildProgress(plan: ApproachPlan) {
  const p = plan.progress;
  p[0] = 0;
  let peak = 0;
  for (let i = 1; i <= SAMPLES; i++) {
    const v = speedShape(plan, ((i - 0.5) / SAMPLES) * plan.walkS);
    p[i] = p[i - 1] + v;
    peak = Math.max(peak, v);
  }
  const total = p[SAMPLES];
  for (let i = 1; i <= SAMPLES; i++) p[i] /= total;
  plan.peakSpeed = (plan.distance * peak * SAMPLES) / (total * plan.walkS);
}

export function planApproach(
  distance: number,
  rand: () => number = Math.random,
): ApproachPlan {
  const stance: 1 | -1 = rand() < 0.5 ? 1 : -1;
  const durations = Array.from(
    { length: MAX_STEPS },
    () => STEP_S * jitter(rand, STEP_JITTER),
  );
  const swayAmp = Array.from(
    { length: MAX_STEPS },
    () => SWAY_CM * jitter(rand, AMP_JITTER),
  );
  const dipAmp = Array.from(
    { length: MAX_STEPS + 1 },
    () => BOB_CM * jitter(rand, AMP_JITTER),
  );
  const pause = between(rand, LEAN_PAUSE_S);
  const leanS = between(rand, LEAN_S);
  const leanForwardCm = between(rand, LEAN_FORWARD_CM);

  const plan: ApproachPlan = {
    distance,
    steps: 1,
    stepStart: [],
    walkS: 1,
    ramp: 0.5,
    surge: 0,
    progress: new Float64Array(SAMPLES + 1),
    peakSpeed: 0,
    stance,
    swayAmp: [],
    dip: [],
    leanStart: 0,
    leanS,
    leanForwardCm,
    leanDownCm: LEAN_DOWN_CM,
    endS: 0,
  };
  const setSteps = (n: number, stretch: number) => {
    plan.steps = n;
    plan.stepStart = [0];
    for (let k = 0; k < n; k++)
      plan.stepStart.push(plan.stepStart[k] + durations[k] * stretch);
    plan.walkS = plan.stepStart[n];
    plan.ramp = Math.min(0.5, RAMP_STEPS / n);
    // 1 歩だけのときは、1 歩の中の上下を使わない（速さは足が着くまで上がり続けてから下がる）
    plan.surge = n > 1 ? STEP_SURGE : 0;
    buildProgress(plan);
  };
  // 歩数: 歩幅の目安から始め、速さの最大を超えるなら増やす
  let n = Math.min(MAX_STEPS, Math.max(1, Math.round(distance / STEP_CM)));
  setSteps(n, 1);
  while (
    plan.peakSpeed > PEAK_SPEED &&
    n < MAX_STEPS &&
    distance / (n + 1) >= MIN_STEP_CM
  )
    setSteps(++n, 1);
  if (plan.peakSpeed > PEAK_SPEED) setSteps(n, plan.peakSpeed / PEAK_SPEED);

  plan.swayAmp = swayAmp.slice(0, n);
  plan.swayAmp[n - 1] *= FINAL_SWAY;
  // 立った姿勢からの踏み出しは沈まない。最後の踵が着く所は浅く沈む
  // 頭の沈みは歩幅の 2 乗に比例する（倒立振子: 沈み ≈ 歩幅² ÷ (8 × 脚の長さ)。歩幅 30cm・脚 90cm で約 1.25cm）
  const dipScale = Math.min(1, (distance / n / STEP_CM) ** 2);
  plan.dip = dipAmp.slice(0, n + 1).map((d) => d * dipScale);
  plan.dip[0] = 0;
  plan.dip[n] *= FINAL_BOB;
  plan.leanStart = WEIGHT_SHIFT_S + plan.walkS + SETTLE_S + pause;
  plan.endS = plan.leanStart + leanS;
  return plan;
}

export function sampleApproach(plan: ApproachPlan, t: number): ApproachSample {
  const tw = t - WEIGHT_SHIFT_S;
  const u = clamp01(tw / plan.walkS);
  const f = u * SAMPLES;
  const i = Math.min(SAMPLES - 1, Math.floor(f));
  const p = plan.progress;
  const forward = p[i] + (p[i + 1] - p[i]) * (f - i);

  let sway = 0;
  let bob = 0;
  const shift = plan.stance * plan.swayAmp[0] * WEIGHT_SHIFT_SWAY;
  if (tw < 0) {
    // 体重を立ち足へ移す
    // 終わりで止まらず、1 歩目の寄りの速さへそのままつなぐ
    sway = shift * (1 - Math.cos((Math.PI / 2) * clamp01(t / WEIGHT_SHIFT_S)));
  } else if (tw < plan.walkS) {
    const { k, phase } = stepAt(plan, tw);
    // 立ち足の側へ寄る（足が体の真下に来る所で一番寄る）。1 歩目の前半は、体重を移した所から一方向に寄り続ける
    const side = k % 2 === 0 ? plan.stance : -plan.stance;
    const a = plan.swayAmp[k];
    // 最後の歩の後半は、横の速さも 0 で終わる形（重心を両足の間へ減速しながら戻す）。前半と値・傾きがつながる
    const s =
      k === plan.steps - 1 && phase > 0.5
        ? Math.cos(Math.PI * (phase - 0.5)) ** 2
        : Math.sin(Math.PI * phase);
    sway =
      k === 0 && phase < 0.5 ? shift + (side * a - shift) * s : side * a * s;
    // 両足が着く所で沈む（歩の始まりと終わり。その所ごとの深さで、歩の境目で途切れない）
    const c2 = Math.cos(Math.PI * phase) ** 2;
    bob = -(phase < 0.5 ? plan.dip[k] : plan.dip[k + 1]) * c2;
  } else {
    // 最後の踵が着いた後、立った高さへ戻る
    bob = -plan.dip[plan.steps] * (1 - smooth01((tw - plan.walkS) / SETTLE_S));
  }
  const lean = minJerk((t - plan.leanStart) / plan.leanS);
  return {
    forward,
    sway,
    bob,
    roll: (ROLL_DEG * sway) / SWAY_CM,
    lean,
    done: t >= plan.endS,
  };
}
