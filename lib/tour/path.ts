import { CatmullRomCurve3, Vector3 } from "three/webgpu";
import { PERIMETER, perimeterPoint, type TourStop } from "./stops";

// 展示室を一周する歩く道筋（段階 5b）。
// 床の上の 1 本の閉じた曲線で、各作品の鑑賞位置を通る。作品の前後は「一歩下がりながら横へ」の点、
// 部屋の角は丸く曲がる点を置く。歩く = 曲線の上の位置（弧長 s、cm）を進めること

// 作品の前後の点: 鑑賞位置から横へ、少し下がった所
const STEP_ASIDE_CM = 90;
const STEP_BACK_CM = 45;
// 作品の無い壁と、部屋の角で、壁から離れて歩く距離
const WALL_CLEARANCE_CM = 250;
const CORNER_CLEARANCE_CM = 230;
// 弧長の表の細かさ
const SAMPLES = 4000;
// 道筋をならす（2026-12-11）。部屋の角の点と、作品の脇の点が近いと、曲線が角で折れていた（曲がりの半径 10cm 前後）。
// 人は角を、ある程度の半径で回る。細かく打った点の列を、隣の点の平均へ寄せる操作を繰り返してならす。
// 作品の鑑賞位置の近く（PIN_CM まで）は動かさず、そこから PIN_RAMP_CM かけて、ならす強さを上げる
// （急に切り替えると、その境目で折れる）
const SMOOTH_STEP_CM = 5;
const SMOOTH_ITERATIONS = 600;
const PIN_CM = 25;
const PIN_RAMP_CM = 140;

export type TourPath = {
  length: number;
  // 各作品の鑑賞位置の弧長（stops と同じ順。周長の順に増える）
  stopS: number[];
  // 弧長 s の点（床の上の x、z）。s は一周の長さを超えてもよい（一周ごとに繰り返す）
  pointAt(s: number, out?: Vector3): Vector3;
  // 弧長 s の進む向き（床の上の単位ベクトル）
  tangentAt(s: number, out?: Vector3): Vector3;
  // 歩く位置（弧長）から、壁に沿った周長の座標へ（作品の位置どうしを線形につなぐ）
  perimeterAt(s: number): number;
};

// 壁から法線の向きに d だけ離れた点（床の上）
function inward(p: number, d: number): Vector3 {
  const { x, z, normal } = perimeterPoint(p);
  return new Vector3(x + normal[0] * d, 0, z + normal[1] * d);
}

export function buildTourPath(stops: TourStop[]): TourPath {
  // 周長の順に、作品の点と部屋の角の点を並べる
  type Key = { p: number; points: Vector3[]; stop?: number };
  const keys: Key[] = [];
  stops.forEach((stop, i) => {
    const d = stop.viewingDistance;
    keys.push({
      p: stop.perimeter,
      stop: i,
      points: [
        inward(stop.perimeter - STEP_ASIDE_CM, d + STEP_BACK_CM),
        // 鑑賞位置は、立つ人の視点（StandingViewer）の初期の位置とちょうど同じ点
        new Vector3(
          stop.frame.center[0] + Math.sin(stop.frame.yaw) * d,
          0,
          stop.frame.center[2] + Math.cos(stop.frame.yaw) * d,
        ),
        inward(stop.perimeter + STEP_ASIDE_CM, d + STEP_BACK_CM),
      ],
    });
  });
  for (const { wall, start } of PERIMETER.walls) {
    // 部屋の角（この壁の左端）: 前の壁と、この壁の法線の両方の向きに離れた点
    const corner = perimeterPoint(start);
    const prev = perimeterPoint(start - 1);
    keys.push({
      p: start,
      points: [
        new Vector3(
          corner.x + (corner.normal[0] + prev.normal[0]) * CORNER_CLEARANCE_CM,
          0,
          corner.z + (corner.normal[1] + prev.normal[1]) * CORNER_CLEARANCE_CM,
        ),
      ],
    });
    // 作品の無い壁は、中ほどにも点を置く（入口の前を、壁から離れて通る）
    const hasStop = stops.some(
      (s) => s.perimeter > start && s.perimeter < start + wall.length,
    );
    if (!hasStop)
      keys.push({
        p: start + wall.length / 2,
        points: [inward(start + wall.length / 2, WALL_CLEARANCE_CM)],
      });
  }
  keys.sort((a, b) => a.p - b.p);

  const points: Vector3[] = [];
  const stopIndex: number[] = [];
  for (const key of keys) {
    if (key.stop != null) stopIndex[key.stop] = points.length + 1;
    points.push(...key.points);
  }
  const rough = new CatmullRomCurve3(points, true, "centripetal");
  const roughLengths = arcLengths(rough);
  const roughLength = roughLengths[SAMPLES];
  const roughStopS = stopIndex.map(
    (i) => roughLengths[Math.round((i / points.length) * SAMPLES)],
  );

  // 細かい点の列にして、作品の前後を固定したままならす
  const count = Math.round(roughLength / SMOOTH_STEP_CM);
  const dense: Vector3[] = [];
  const strength: number[] = [];
  const stopSample: number[] = roughStopS.map((s) =>
    Math.round((s / roughLength) * count),
  );
  for (let i = 0; i < count; i++) {
    const s = (i / count) * roughLength;
    dense.push(rough.getPoint(tOf(roughLengths, s), new Vector3()));
    const nearest = Math.min(
      ...roughStopS.map((stopAt) => {
        const d = Math.abs(s - stopAt);
        return Math.min(d, roughLength - d);
      }),
    );
    const t = Math.min(1, Math.max(0, (nearest - PIN_CM) / PIN_RAMP_CM));
    strength.push(t * t * (3 - 2 * t));
  }
  // 作品の鑑賞位置の点は、元の点にちょうど合わせる
  stopIndex.forEach((pointIndex, stop) => {
    dense[stopSample[stop] % count].copy(points[pointIndex]);
  });
  const next = dense.map((p) => p.clone());
  for (let iteration = 0; iteration < SMOOTH_ITERATIONS; iteration++) {
    for (let i = 0; i < count; i++) {
      const a = dense[(i - 1 + count) % count];
      const b = dense[(i + 1) % count];
      const k = strength[i];
      next[i].set(
        dense[i].x + ((a.x + b.x) / 2 - dense[i].x) * k,
        0,
        dense[i].z + ((a.z + b.z) / 2 - dense[i].z) * k,
      );
    }
    for (let i = 0; i < count; i++) dense[i].copy(next[i]);
  }
  const curve = new CatmullRomCurve3(dense, true, "centripetal");

  // 弧長の表（曲線の媒介変数 t と、そこまでの長さ）
  const lengths = arcLengths(curve);
  const length = lengths[SAMPLES];
  const tAt = (s: number) => tOf(lengths, s);
  // 点 i を通る媒介変数は i / 点の数。作品の鑑賞位置は、ならした点の列の固定した点
  const stopS = stopSample.map(
    (i) => lengths[Math.round(((i % count) / count) * SAMPLES)],
  );

  return {
    length,
    stopS,
    pointAt: (s, out = new Vector3()) => curve.getPoint(tAt(s), out),
    tangentAt: (s, out = new Vector3()) =>
      curve.getTangent(tAt(s), out).setY(0).normalize(),
    perimeterAt(s) {
      // s を含む、作品と作品の間（一周の継ぎ目もまたぐ）
      // 一周を引き戻した位置は、必ず stopS[0] 以上・一周先の stopS[0] 未満にする。
      // floor((s − stopS[0]) / 一周) で周回数を出してから引くと、一周先のモナリザ（stopS[0] + 一周）で
      // 浮動小数の誤差により stopS[0] をわずかに下回り、kiritan → モナリザの区間として外挿されて、
      // 見る先が約 2m ずれていた（2026-12-11、kiritan → モナリザで頭が左の壁へ回り、着いて正面へ跳んだ）
      const n = stopS.length;
      const local = ((((s - stopS[0]) % length) + length) % length) + stopS[0];
      const turns = Math.round((s - local) / length);
      let k = n - 1;
      for (let i = 0; i < n; i++) if (stopS[i] <= local) k = i;
      const s0 = stopS[k];
      const s1 = k + 1 < n ? stopS[k + 1] : stopS[0] + length;
      const p0 = stops[k].perimeter;
      const p1 =
        k + 1 < n
          ? stops[k + 1].perimeter
          : stops[0].perimeter + PERIMETER.length;
      return (
        p0 + ((local - s0) / (s1 - s0)) * (p1 - p0) + turns * PERIMETER.length
      );
    },
  };
}

// 曲線の弧長の表（媒介変数 i / SAMPLES までの長さ）
function arcLengths(curve: CatmullRomCurve3): Float64Array {
  const lengths = new Float64Array(SAMPLES + 1);
  const scratch = new Vector3();
  const last = curve.getPoint(0, new Vector3());
  for (let i = 1; i <= SAMPLES; i++) {
    curve.getPoint(i / SAMPLES, scratch);
    lengths[i] = lengths[i - 1] + scratch.distanceTo(last);
    last.copy(scratch);
  }
  return lengths;
}

// 弧長 s（一周を超えてもよい）の媒介変数
function tOf(lengths: Float64Array, s: number): number {
  const length = lengths[SAMPLES];
  const q = ((s % length) + length) % length;
  let lo = 0;
  let hi = SAMPLES;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (lengths[mid] <= q) lo = mid;
    else hi = mid;
  }
  const span = lengths[hi] - lengths[lo] || 1;
  return (lo + (q - lengths[lo]) / span) / SAMPLES;
}
