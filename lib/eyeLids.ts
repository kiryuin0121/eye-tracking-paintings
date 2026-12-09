import {
  DataTexture,
  FloatType,
  NearestFilter,
  RGBAFormat,
} from "three/webgpu";
import type { EyeGeometry, Painting } from "@/lib/paintings";

// まぶたの線（3 次ベジェ）を、目元の画像の列ごとの y にした表。
// シェーダーは x からベジェの y を解けないので、前もって列ごとに計算して 1 行のテクスチャにする。
// tools/paintings/eye_layers.py の column_profile と同じ計算
//   R: 開いた上まぶた  G: 下まぶた  B: 閉じたときの上まぶた
// 目の外の列は、上まぶたを下・下まぶたを上に置いて「見える範囲なし・まぶたを動かさない」にする
export const OUTSIDE_TOP = 9999;
export const OUTSIDE_BOTTOM = -9999;

type Point = number[];

function bezier(p0: Point, p1: Point, p2: Point, p3: Point, n = 400) {
  const points: [number, number][] = [];
  for (let i = 0; i < n; i++) {
    const t = i / (n - 1);
    const a = (1 - t) ** 3;
    const b = 3 * (1 - t) ** 2 * t;
    const c = 3 * (1 - t) * t ** 2;
    const d = t ** 3;
    points.push([
      a * p0[0] + b * p1[0] + c * p2[0] + d * p3[0],
      a * p0[1] + b * p1[1] + c * p2[1] + d * p3[1],
    ]);
  }
  return points;
}

// 曲線を列ごとの y にする（曲線の x の範囲の外は null）
function columnProfile(
  lids: NonNullable<EyeGeometry["lids"]>,
  name: "upper" | "lower" | "closed",
  width: number,
) {
  const [a, b] = lids.corners;
  const [c1, c2] = lids[name];
  const curve = bezier(a, c1, c2, b).sort((p, q) => p[0] - q[0]);
  const out: (number | null)[] = new Array(width).fill(null);
  let k = 0;
  for (let x = 0; x < width; x++) {
    if (x < curve[0][0] || x > curve[curve.length - 1][0]) continue;
    while (k < curve.length - 2 && curve[k + 1][0] < x) k++;
    const [x0, y0] = curve[k];
    const [x1, y1] = curve[k + 1];
    const t = x1 > x0 ? (x - x0) / (x1 - x0) : 0;
    out[x] = y0 + (y1 - y0) * t;
  }
  return out;
}

export function createLidProfileTexture(painting: Painting) {
  const width = painting.eyeRegion.width;
  const data = new Float32Array(width * 4);
  for (let x = 0; x < width; x++) {
    data[x * 4] = OUTSIDE_TOP;
    data[x * 4 + 1] = OUTSIDE_BOTTOM;
    data[x * 4 + 2] = OUTSIDE_TOP;
    data[x * 4 + 3] = 0;
  }
  for (const eye of painting.eyes) {
    if (!eye.lids) continue;
    const upper = columnProfile(eye.lids, "upper", width);
    const lower = columnProfile(eye.lids, "lower", width);
    const closed = columnProfile(eye.lids, "closed", width);
    for (let x = 0; x < width; x++) {
      const u = upper[x];
      const l = lower[x];
      const c = closed[x];
      if (u === null || l === null || c === null) continue;
      data[x * 4] = u;
      data[x * 4 + 1] = l;
      data[x * 4 + 2] = c;
      data[x * 4 + 3] = 1;
    }
  }
  const texture = new DataTexture(data, width, 1, RGBAFormat, FloatType);
  // 補間すると、目の外の値（9999）と混ざる。1 列ずつそのまま読む
  texture.magFilter = NearestFilter;
  texture.minFilter = NearestFilter;
  texture.generateMipmaps = false;
  texture.needsUpdate = true;
  return texture;
}

// 目の左右の端（目頭と目尻の x）。この範囲の外では、その目のまぶたと虹彩を効かせない
export function eyeXRange(eye: EyeGeometry): [number, number] {
  if (!eye.lids) {
    return [
      eye.opening.x - eye.opening.radiusX,
      eye.opening.x + eye.opening.radiusX,
    ];
  }
  const [a, b] = eye.lids.corners;
  return [Math.min(a[0], b[0]), Math.max(a[0], b[0])];
}

// 上まぶたを閉じきるまでに下ろす量（px）。開いた線と閉じた線の差の最大
export function maxLidDrop(eye: EyeGeometry, width: number): number {
  if (!eye.lids) return 0;
  const upper = columnProfile(eye.lids, "upper", width);
  const closed = columnProfile(eye.lids, "closed", width);
  let drop = 0;
  for (let x = 0; x < width; x++) {
    const u = upper[x];
    const c = closed[x];
    if (u !== null && c !== null) drop = Math.max(drop, c - u);
  }
  return drop;
}
