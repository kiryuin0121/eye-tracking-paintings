import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";
import {
  BufferGeometry,
  Float32BufferAttribute,
  ShapeUtils,
  Vector2,
} from "three/webgpu";
import type { FrameStyle } from "@/lib/galleryRoom";

// 額縁の断面（モールディング）。外の縁から内側への距離 w と、額縁の裏からの高さ z（cm）。
// cavity は凹み（溝に溜まる汚れと暗がり）、polish は磨き（稜の金の照り）。どちらも 0〜1。
// 金の額縁の材質（shaders/regildedFrame.ts の gildedMouldingNodes）が頂点の色（R = cavity、G = polish）として読む
export type ProfilePoint = [
  w: number,
  z: number,
  cavity: number,
  polish: number,
];

export type MouldingStyle = {
  // 断面の点（外の縁 → 絵の見える縁）。最後の点が絵の見える縁の内側
  profile: ProfilePoint[];
  // 金箔か、塗り・木地か
  finish: "gilt" | "ebony" | "walnut";
};

// 断面の点は少ないので、なめらかな曲線にしてから使う（Catmull-Rom）。角を立てたい所は同じ点を 2 つ置く
const SUBDIVISIONS = 4;

// 額縁の 4 種類。実際の美術館のように、絵ごとに額縁が違う（17 世紀オランダの黒檀の波縁、イタリアの金の額縁など）
export const MOULDINGS: Record<FrameStyle, MouldingStyle> = {
  // 幅 10cm の金の額縁。外の玉縁 → 凹み → 大きな反曲の膨らみ → 内の玉縁 → 見える縁へ落ちる
  gilt: {
    finish: "gilt",
    profile: [
      [0, 0, 0.7, 0],
      [0, 3.8, 0.4, 0.1],
      [0.3, 4.8, 0.1, 0.6],
      [0.9, 5.1, 0, 0.9],
      [1.5, 4.6, 0.2, 0.3],
      [2.2, 3.5, 0.7, 0],
      [3.3, 3.3, 0.8, 0],
      [4.4, 4.2, 0.4, 0.2],
      [5.5, 5.5, 0.05, 0.7],
      [6.5, 5.8, 0, 1],
      [7.4, 5.1, 0.2, 0.4],
      [8.1, 3.8, 0.6, 0],
      [8.7, 3.4, 0.7, 0],
      [9.1, 3.8, 0.3, 0.6],
      [9.4, 3.9, 0.2, 0.8],
      [9.7, 3.4, 0.5, 0.2],
      [10, 2.2, 0.9, 0],
      [10, 1.0, 1, 0],
    ],
  },
  // 幅 6cm の細い金の額縁
  giltNarrow: {
    finish: "gilt",
    profile: [
      [0, 0, 0.7, 0],
      [0, 3.0, 0.4, 0.1],
      [0.4, 3.8, 0.05, 0.8],
      [1.0, 3.6, 0.2, 0.4],
      [1.7, 2.8, 0.7, 0],
      [2.6, 3.0, 0.5, 0.1],
      [3.6, 4.0, 0.05, 0.8],
      [4.4, 3.8, 0.2, 0.5],
      [5.1, 2.9, 0.6, 0],
      [5.5, 3.1, 0.3, 0.6],
      [5.8, 2.7, 0.5, 0.1],
      [6, 1.8, 0.9, 0],
      [6, 0.9, 1, 0],
    ],
  },
  // 黒檀の額縁（17 世紀オランダ）。平らな面と段で、艶のある黒
  ebony: {
    finish: "ebony",
    profile: [
      [0, 0, 0.5, 0],
      [0, 3.2, 0.3, 0],
      [0.3, 3.7, 0, 0.5],
      [0.8, 3.8, 0, 0.3],
      [1.0, 3.4, 0.4, 0],
      [1.4, 3.4, 0.4, 0],
      [2.2, 4.4, 0, 0.6],
      [3.8, 4.7, 0, 0.4],
      [5.2, 4.3, 0.1, 0.3],
      [6.0, 3.3, 0.5, 0],
      [6.5, 3.1, 0.6, 0],
      [6.8, 2.6, 0.7, 0],
      [7, 1.6, 0.9, 0],
      [7, 0.9, 1, 0],
    ],
  },
  // 胡桃の木地の額縁。丸い膨らみと凹み
  walnut: {
    finish: "walnut",
    profile: [
      [0, 0, 0.5, 0],
      [0, 3.6, 0.3, 0],
      [0.5, 4.6, 0, 0.5],
      [1.6, 4.9, 0, 0.6],
      [2.8, 4.3, 0.2, 0.2],
      [3.6, 3.2, 0.6, 0],
      [4.6, 3.0, 0.7, 0],
      [5.6, 3.6, 0.3, 0.2],
      [6.6, 4.0, 0.1, 0.4],
      [7.4, 3.4, 0.4, 0.1],
      [7.8, 2.4, 0.7, 0],
      [8, 1.4, 0.9, 0],
      [8, 0.9, 1, 0],
    ],
  },
};

// 絵が額縁の見える縁の下に入り込む幅（cm）
export const FRAME_OVERLAP_CM = 0.8;

export function mouldingWidth(style: MouldingStyle): number {
  return style.profile[style.profile.length - 1][0];
}

// 絵の面の z（額縁の裏から）。断面の最後の点の高さ
export function mouldingRebateZ(style: MouldingStyle): number {
  return style.profile[style.profile.length - 1][1];
}

export function mouldingHeight(style: MouldingStyle): number {
  return Math.max(...style.profile.map((p) => p[1]));
}

// 絵の大きさから、額縁の外形（cm）を求める
export function frameOuterSize(
  paintingCm: { width: number; height: number },
  style: MouldingStyle,
) {
  const width = mouldingWidth(style);
  return {
    width: paintingCm.width - FRAME_OVERLAP_CM * 2 + width * 2,
    height: paintingCm.height - FRAME_OVERLAP_CM * 2 + width * 2,
  };
}

function catmullRom(points: ProfilePoint[]): ProfilePoint[] {
  const out: ProfilePoint[] = [];
  for (let i = 0; i < points.length - 1; i++) {
    const p0 = points[Math.max(0, i - 1)];
    const p1 = points[i];
    const p2 = points[i + 1];
    const p3 = points[Math.min(points.length - 1, i + 2)];
    for (let s = 0; s < SUBDIVISIONS; s++) {
      const t = s / SUBDIVISIONS;
      const t2 = t * t;
      const t3 = t2 * t;
      const value = (k: number) =>
        0.5 *
        (2 * p1[k] +
          (-p0[k] + p2[k]) * t +
          (2 * p0[k] - 5 * p1[k] + 4 * p2[k] - p3[k]) * t2 +
          (-p0[k] + 3 * p1[k] - 3 * p2[k] + p3[k]) * t3);
      // 外の縁と見える縁は垂直な面なので、w は補間で外へはみ出さないように丸める
      out.push([
        Math.min(Math.max(value(0), p1[0] - 0.01), p2[0] + 0.01),
        value(1),
        Math.min(1, Math.max(0, value(2))),
        Math.min(1, Math.max(0, value(3))),
      ]);
    }
  }
  out.push(points[points.length - 1]);
  return out;
}

// 断面を、長方形の周りに一周させた額縁（4 辺は 45 度の留め継ぎ）。
// 内側へ w の点は、外形から w だけ小さい長方形の上にあるので、どの辺も角でぴったり合う。
// 辺ごとに別の形にして法線を求める（留め継ぎの角を立てる）。額縁の裏が z = 0、+z が手前
export function buildFrameGeometry(
  outer: { width: number; height: number },
  style: MouldingStyle,
): BufferGeometry {
  const profile = catmullRom(style.profile);
  // 断面に沿った長さ（UV の v）
  const along: number[] = [0];
  for (let i = 1; i < profile.length; i++) {
    along.push(
      along[i - 1] +
        Math.hypot(
          profile[i][0] - profile[i - 1][0],
          profile[i][1] - profile[i - 1][1],
        ),
    );
  }

  const sides: BufferGeometry[] = [];
  // 辺ごとの、始まりの角と終わりの角（外形の中心を原点、内側へ w だけ寄せた長方形の上）
  const corners = (w: number) => {
    const hx = outer.width / 2 - w;
    const hy = outer.height / 2 - w;
    return [
      [
        [-hx, hy],
        [hx, hy],
      ],
      [
        [hx, hy],
        [hx, -hy],
      ],
      [
        [hx, -hy],
        [-hx, -hy],
      ],
      [
        [-hx, -hy],
        [-hx, hy],
      ],
    ];
  };

  for (let side = 0; side < 4; side++) {
    const positions: number[] = [];
    const uvs: number[] = [];
    const colors: number[] = [];
    const indices: number[] = [];
    // 辺の中心から測った長さ（UV の u）。辺ごとに少しずらして、木目や摩耗の模様が辺どうしで同じにならないように
    const sideOffset = side * 37.3;
    profile.forEach(([w, z, cavity, polish], i) => {
      const [start, end] = corners(w)[side];
      for (const [x, y] of [start, end]) {
        positions.push(x, y, z);
        const length = side % 2 === 0 ? x : y;
        uvs.push((length + sideOffset) / 10, along[i] / 10);
        colors.push(cavity, polish, 0);
      }
    });
    for (let i = 0; i < profile.length - 1; i++) {
      const a = i * 2;
      const b = a + 1;
      const c = a + 3;
      const d = a + 2;
      // 表（手前）を向く巻き順
      indices.push(a, c, b, a, d, c);
    }
    const geometry = new BufferGeometry();
    geometry.setAttribute("position", new Float32BufferAttribute(positions, 3));
    geometry.setAttribute("uv", new Float32BufferAttribute(uvs, 2));
    geometry.setAttribute("color", new Float32BufferAttribute(colors, 3));
    geometry.setIndex(indices);
    geometry.computeVertexNormals();
    sides.push(geometry);
  }
  const merged = mergeGeometries(sides, false);
  for (const geometry of sides) geometry.dispose();
  if (!merged) throw new Error("額縁の形を作れませんでした");
  return merged;
}

// 断面を、まっすぐな長さに沿って押し出した形（巾木、入口の枠など）。
// 断面は [奥行き（手前へ）, 高さ] で、壁の面（奥行き 0）の上の点から始まり、壁の面の上の点で終わる。
// x が長さの方向、y が上、z が手前。caps で両端の切り口をふさぐ（端が見える部材）
export function buildProfileRun(
  length: number,
  profile: [depth: number, height: number][],
  caps = false,
): BufferGeometry {
  const positions: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];
  let v = 0;
  profile.forEach(([depth, height], i) => {
    if (i > 0) {
      v += Math.hypot(depth - profile[i - 1][0], height - profile[i - 1][1]);
    }
    positions.push(-length / 2, height, depth, length / 2, height, depth);
    uvs.push(0, v / 10, length / 10, v / 10);
  });
  for (let i = 0; i < profile.length - 1; i++) {
    const a = i * 2;
    indices.push(a, a + 1, a + 3, a, a + 3, a + 2);
  }
  const geometry = new BufferGeometry();
  geometry.setAttribute("position", new Float32BufferAttribute(positions, 3));
  geometry.setAttribute("uv", new Float32BufferAttribute(uvs, 2));
  geometry.setIndex(indices);
  geometry.computeVertexNormals();
  if (!caps) return geometry;

  // 切り口: 断面の多角形（壁の面で閉じる）を三角形に分けて、両端に置く
  const contour = profile.map(([depth, height]) => new Vector2(depth, height));
  const triangles = ShapeUtils.triangulateShape(contour, []);
  const capGeometries = [-1, 1].map((side) => {
    const capPositions: number[] = [];
    const capNormals: number[] = [];
    const capUvs: number[] = [];
    for (const point of contour) {
      capPositions.push((side * length) / 2, point.y, point.x);
      capNormals.push(side, 0, 0);
      capUvs.push(point.x / 10, point.y / 10);
    }
    const capIndices: number[] = [];
    for (const [a, b, c] of triangles) {
      // 外を向く巻き順（+x の端と -x の端で逆）
      if (side > 0) capIndices.push(a, c, b);
      else capIndices.push(a, b, c);
    }
    const cap = new BufferGeometry();
    cap.setAttribute("position", new Float32BufferAttribute(capPositions, 3));
    cap.setAttribute("normal", new Float32BufferAttribute(capNormals, 3));
    cap.setAttribute("uv", new Float32BufferAttribute(capUvs, 2));
    cap.setIndex(capIndices);
    return cap;
  });
  const merged = mergeGeometries([geometry, ...capGeometries], false);
  for (const part of [geometry, ...capGeometries]) part.dispose();
  if (!merged) throw new Error("部材の形を作れませんでした");
  return merged;
}
