import { Vector3 } from "three/webgpu";
import type { TourPath } from "./path";

// 歩き出しの道筋（2026-12-11）。立っていた所（頭を回した・寄った・下がった所）から、
// 一周の道筋の先の点へなめらかに合流する曲線（3 次エルミート）を、弧長で一定の速さに歩く。
// 以前は「道筋からのずれ」を歩いた距離で溶かしていた。寄った位置から歩き出すと、ずれ（最大約 1m）を溶かす分の動きが
// 歩く速さに上乗せされ、角を曲がる所で前や横へ急に速まった（最大 120cm/s。歩く速さは 80cm/s）

// 曲線の弧長の表の細かさ
const SAMPLES = 128;
// 歩き出す向き: 合流点へ向かう向きに、道筋の向きをこの割合だけ混ぜる
const PATH_DIRECTION_MIX = 0.3;

export type Departure = {
  // 一周の道筋の上の、歩き出した所と合流する所（弧長）
  s0: number;
  sJ: number;
  // この曲線の長さ（cm）
  length: number;
  // 一周の道筋の弧長 s に対応する点と、道筋の進む向き（s が増える向き）にそろえた接線
  at(s: number, point: Vector3, tangent: Vector3): void;
};

export function buildDeparture(
  path: TourPath,
  start: Vector3,
  s0: number,
  sJ: number,
): Departure {
  const sign = Math.sign(sJ - s0) || 1;
  const join = path.pointAt(sJ);
  const joinTangent = path.tangentAt(sJ).multiplyScalar(sign);
  const chord = new Vector3(join.x - start.x, 0, join.z - start.z);
  const reach = chord.length();
  const startTangent = chord
    .clone()
    .normalize()
    .multiplyScalar(1 - PATH_DIRECTION_MIX)
    .add(path.tangentAt(s0).multiplyScalar(sign * PATH_DIRECTION_MIX))
    .normalize();
  const hermite = (u: number, out: Vector3) => {
    const u2 = u * u;
    const u3 = u2 * u;
    const h00 = 2 * u3 - 3 * u2 + 1;
    const h10 = u3 - 2 * u2 + u;
    const h01 = -2 * u3 + 3 * u2;
    const h11 = u3 - u2;
    return out.set(
      h00 * start.x +
        h10 * startTangent.x * reach +
        h01 * join.x +
        h11 * joinTangent.x * reach,
      0,
      h00 * start.z +
        h10 * startTangent.z * reach +
        h01 * join.z +
        h11 * joinTangent.z * reach,
    );
  };
  const table = new Float64Array(SAMPLES + 1);
  const a = hermite(0, new Vector3());
  const b = new Vector3();
  for (let i = 1; i <= SAMPLES; i++) {
    hermite(i / SAMPLES, b);
    table[i] = table[i - 1] + a.distanceTo(b);
    a.copy(b);
  }
  const length = table[SAMPLES];
  // 曲線の上の距離 d の媒介変数
  const uAt = (d: number) => {
    const q = Math.min(Math.max(d, 0), length);
    let i = 1;
    while (i < SAMPLES && table[i] < q) i++;
    const span = table[i] - table[i - 1] || 1;
    return (i - 1 + Math.min(1, (q - table[i - 1]) / span)) / SAMPLES;
  };
  const ahead = new Vector3();
  return {
    s0,
    sJ,
    length,
    at(s, point, tangent) {
      const d = ((s - s0) / (sJ - s0)) * length;
      hermite(uAt(d), point);
      hermite(uAt(d + 1), ahead);
      if (ahead.distanceToSquared(point) < 1e-8) {
        tangent.copy(joinTangent).multiplyScalar(sign);
        return;
      }
      tangent.copy(ahead).sub(point).normalize().multiplyScalar(sign);
    },
  };
}
