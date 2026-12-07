import {
  color,
  Fn,
  mix,
  mx_fractal_noise_float,
  mx_noise_float,
  positionLocal,
  sin,
  smoothstep,
  time,
  vec3,
} from "three/tsl";

// ゴッホ「星月夜」風のマーブル模様。3D 座標から計算するので UV の継ぎ目が出ない
export const starryNightColor = Fn(() => {
  const t = time.mul(0.12);
  const p = positionLocal.mul(1.1);

  // 座標をノイズで 2 段階にゆがめて、渦を巻く流れを作る
  const q = p.add(
    vec3(
      mx_fractal_noise_float(p.add(vec3(0, 0, t))),
      mx_fractal_noise_float(p.add(vec3(5.2, 1.3, t))),
      mx_fractal_noise_float(p.add(vec3(1.7, 9.2, t.negate()))),
    ).mul(0.9),
  );
  const r = p.add(
    vec3(
      mx_noise_float(q.mul(1.6).add(vec3(8.3, 2.8, t))),
      mx_noise_float(q.mul(1.6).add(vec3(2.1, 6.4, t.negate()))),
      mx_noise_float(q.mul(1.6).add(vec3(4.7, 0.9, t))),
    ).mul(0.7),
  );
  const flow = mx_fractal_noise_float(r);

  // 筆の筋。細かいノイズで縁を少し乱す
  const grain = mx_noise_float(r.mul(14)).mul(1.2);
  const stroke = sin(flow.mul(28).add(grain)).mul(0.5).add(0.5);

  const night = mix(
    color("#08133d"),
    color("#2457b3"),
    smoothstep(-0.35, 0.35, flow),
  );
  const sky = mix(night, color("#7ec0dc"), smoothstep(0.6, 0.95, stroke));

  const light = smoothstep(
    0.2,
    0.5,
    mx_noise_float(q.mul(1.4).add(vec3(3, 7, t))),
  );
  const gold = mix(color("#d99a1e"), color("#fbe680"), stroke);

  return mix(sky, gold, light.mul(smoothstep(0.2, 0.7, stroke)));
});
