import {
  color,
  cos,
  cross,
  dot,
  exp,
  Fn,
  length,
  mix,
  mx_fractal_noise_float,
  mx_noise_float,
  normalize,
  positionLocal,
  sin,
  smoothstep,
  time,
  vec3,
} from "three/tsl";
import type { Node } from "three/webgpu";

// 渦の中心（球の表面上の方向）と、巻く向き・強さ（ラジアン）
const VORTICES = [
  { center: [0.1, 0.25, 1], twist: 5 },
  { center: [0.9, -0.35, 0.3], twist: -4 },
  { center: [-0.85, -0.2, 0.4], twist: 4 },
  { center: [0.35, -0.8, -0.5], twist: 4 },
  { center: [-0.4, 0.5, -0.75], twist: -5 },
] as const;

// 星の中心
const STARS = [
  [-0.65, 0.55, 0.55],
  [0.7, 0.55, 0.45],
  [0.8, 0.1, -0.6],
  [-0.7, -0.55, -0.45],
] as const;

const direction = ([x, y, z]: readonly [number, number, number]) =>
  normalize(vec3(x, y, z));

// ゴッホ「星月夜」風の模様。3D 座標から計算するので UV の継ぎ目が出ない
export const starryNightColor = Fn(() => {
  const t = time.mul(0.15);
  const surface = normalize(positionLocal);

  // 中心に近いほど大きく回転させて、渦を作る
  let p: Node<"vec3"> = surface;
  for (const { center, twist } of VORTICES) {
    const axis = direction(center);
    const d = length(surface.sub(axis));
    const angle = exp(d.mul(d).mul(-4)).mul(twist);
    p = p
      .mul(cos(angle))
      .add(cross(axis, p).mul(sin(angle)))
      .add(axis.mul(dot(axis, p)).mul(cos(angle).oneMinus()));
  }

  // ノイズで少しゆがめて、手描きの揺らぎを足す
  const q = p.add(
    vec3(
      mx_noise_float(p.mul(2.2).add(vec3(0, 0, t))),
      mx_noise_float(p.mul(2.2).add(vec3(5.2, 1.3, t))),
      mx_noise_float(p.mul(2.2).add(vec3(1.7, 9.2, t.negate()))),
    ).mul(0.18),
  );

  // 横に流れる太い帯と、帯に沿った短い筆の跡
  const flow = mx_fractal_noise_float(q.mul(1.8).add(vec3(t.mul(0.5), 0, 0)));
  const band = sin(q.y.mul(17).add(flow.mul(4)).add(time.mul(0.6)))
    .mul(0.5)
    .add(0.5);
  const dab = mx_noise_float(q.mul(vec3(9, 34, 9)).add(vec3(t.mul(4), 0, 0)));

  const night = mix(
    color("#0a1845"),
    color("#2456ad"),
    smoothstep(0.2, 0.75, band.add(dab.mul(0.35))),
  );
  let paint: Node<"vec3"> = mix(
    night,
    color("#86bfda"),
    smoothstep(0.7, 1, band.add(dab.mul(0.45))),
  );

  // 星: 明るい芯と、そこから広がる輪
  for (const center of STARS) {
    const d = length(surface.sub(direction(center))).add(dab.mul(0.025));
    const halo = exp(d.mul(d).mul(-28));
    const ring = sin(d.mul(48).sub(time.mul(1.5)))
      .mul(0.5)
      .add(0.5);
    const gold = mix(color("#c8a43a"), color("#fbe27a"), ring);
    paint = mix(
      paint,
      gold,
      smoothstep(0.06, 0.6, halo.mul(ring.mul(0.6).add(0.6))),
    );
    paint = mix(paint, color("#fff6c4"), smoothstep(0.75, 0.95, halo));
  }

  return paint;
});
