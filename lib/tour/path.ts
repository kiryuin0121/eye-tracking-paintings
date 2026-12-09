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
  const curve = new CatmullRomCurve3(points, true, "centripetal");

  // 弧長の表（曲線の媒介変数 t と、そこまでの長さ）
  const lengths = new Float64Array(SAMPLES + 1);
  const scratch = new Vector3();
  const last = curve.getPoint(0, new Vector3());
  for (let i = 1; i <= SAMPLES; i++) {
    curve.getPoint(i / SAMPLES, scratch);
    lengths[i] = lengths[i - 1] + scratch.distanceTo(last);
    last.copy(scratch);
  }
  const length = lengths[SAMPLES];
  const tAt = (s: number) => {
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
  };
  // 制御点 i を通る媒介変数は i / 点の数
  const sOfPoint = (i: number) =>
    lengths[Math.round((i / points.length) * SAMPLES)];
  const stopS = stopIndex.map(sOfPoint);

  return {
    length,
    stopS,
    pointAt: (s, out = new Vector3()) => curve.getPoint(tAt(s), out),
    tangentAt: (s, out = new Vector3()) =>
      curve.getTangent(tAt(s), out).setY(0).normalize(),
    perimeterAt(s) {
      // s を含む、作品と作品の間（一周の継ぎ目もまたぐ）
      const n = stopS.length;
      const turns = Math.floor((s - stopS[0]) / length);
      const local = s - turns * length;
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
