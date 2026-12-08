import type { Texture } from "three";
import {
  abs,
  color,
  exp,
  Fn,
  float,
  floor,
  fract,
  hash,
  length,
  max,
  min,
  mix,
  mx_fractal_noise_float,
  normalize,
  normalMap,
  smoothstep,
  step,
  texture,
  uv,
  vec2,
  vec3,
} from "three/tsl";
import type { Node } from "three/webgpu";

export type DamaskWallStyle = {
  // 地の色と、柄の色
  ground: string;
  pattern: string;
  // 粗さ（地は艶消し、柄はサテン調に光らせる）
  groundRoughness: number;
  patternRoughness: number;
  // 柄の盛り上がりの強さ（法線マップの倍率）
  bump: number;
};

export type DamaskWallTextures = {
  // R = 柄の形、G = 刷りの濃淡（tools/wallpaper/make_damask_tile.py）
  tile: Texture;
  // 柄の丸い盛り上がりの法線
  normal: Texture;
  // 紙の繊維の細かい凹凸と粗さ（ambientCG Paper001、CC0）
  paperNormal: Texture;
  paperRoughness: Texture;
};

export type DamaskWallLayout = {
  // 壁の大きさ（cm）
  sizeCm: { width: number; height: number };
  // 柄の 1 周期（cm）。ロールの幅も同じにする（柄合わせで貼るため）
  periodCm: { x: number; y: number };
  // 紙の質感の 1 周期（cm）
  paperPeriodCm: number;
  // 台座の長方形（壁の中心を原点とした cm）。その周りに接している部分の暗がりを作る
  panel: { width: number; height: number };
  // 台座が壁に落とす影: 台座の長方形を光の向きにずらしたもの（cm）。softness は縁のぼかしの幅
  panelShadow: {
    offsetX: number;
    offsetY: number;
    softness: number;
    strength: number;
  };
};

// 接線空間の法線（-1〜1）を 2 つ重ねる（ホワイトアウト合成）
const blendNormals = (a: Node<"vec3">, b: Node<"vec3">) =>
  normalize(vec3(a.xy.add(b.xy), a.z.mul(b.z)));

// ダマスク柄の壁紙。紙に木版で刷った壁紙（1880 年の見本の柄）として、
// 色だけでなく、粗さ・凹凸・むら・継ぎ目・接している部分の暗がりを持たせる
export function damaskWallNodes(
  textures: DamaskWallTextures,
  layout: DamaskWallLayout,
  style: DamaskWallStyle,
) {
  // 壁の上の位置（cm、壁の中心が原点）
  const cm = uv().sub(0.5).mul(vec2(layout.sizeCm.width, layout.sizeCm.height));

  // ロール（縦長の紙）ごとの違い: 柄合わせのわずかな上下のずれと、明るさの差
  const roll = floor(cm.x.div(layout.periodCm.x));
  const rollShift = hash(roll).sub(0.5).mul(0.35); // cm
  const rollTone = hash(roll.add(17.3)).sub(0.5).mul(0.05);
  const patternUv = vec2(
    cm.x.div(layout.periodCm.x),
    cm.y.add(rollShift).div(layout.periodCm.y),
  );

  const tile = texture(textures.tile, patternUv);
  const coverage = tile.r;
  const density = tile.g;

  // 継ぎ目: ロールの端からの距離（cm）。紙の端は細く暗い線になり、わずかに浮く
  const rollPosition = fract(cm.x.div(layout.periodCm.x));
  const edgeDistance = min(rollPosition, rollPosition.oneMinus()).mul(
    layout.periodCm.x,
  );
  const seam = float(1).sub(smoothstep(0.0, 0.12, edgeDistance));

  // 大きな範囲のむら（紙の焼け、照り返しの差）と、壁のうねり
  const mottle = mx_fractal_noise_float(vec3(cm.mul(0.012), 3.1)).mul(0.06);
  const wave = vec2(
    mx_fractal_noise_float(vec3(cm.mul(0.008), 7.7)),
    mx_fractal_noise_float(vec3(cm.mul(0.008), 1.9)),
  ).mul(0.018);

  // 台座の周りの壁にできる、光の回り込みにくい暗がり（台座の長方形からの距離で作る）
  const outside = max(
    abs(cm).sub(vec2(layout.panel.width / 2, layout.panel.height / 2)),
    vec2(0, 0),
  );
  const panelDistance = length(outside);
  // 光は左上から当たるので、暗がりは下と右に寄せ、上と左はごく弱くする。幅は台座の厚み程度
  const shadowSide = max(step(0, cm.x), step(cm.y, 0));
  const contact = float(1).sub(
    exp(panelDistance.div(-2.5)).mul(mix(float(0.1), float(0.35), shadowSide)),
  );

  // 台座が壁に落とす影。影の描画（シャドウマップ）だと幅一定の硬い帯になるので、
  // 台座の長方形を光の向きにずらした形を、縁をぼかして計算する。台座から離れる角ほど薄くなる
  const shadowCenter = vec2(
    layout.panelShadow.offsetX,
    layout.panelShadow.offsetY,
  );
  const shadowHalf = vec2(layout.panel.width / 2, layout.panel.height / 2);
  const shadowOutside = abs(cm.sub(shadowCenter)).sub(shadowHalf);
  const panelShadow = float(1)
    .sub(
      smoothstep(
        float(-layout.panelShadow.softness),
        float(layout.panelShadow.softness),
        shadowOutside.x,
      ),
    )
    .mul(
      float(1).sub(
        smoothstep(
          float(-layout.panelShadow.softness),
          float(layout.panelShadow.softness),
          shadowOutside.y,
        ),
      ),
    );
  const shadowFactor = float(1).sub(
    panelShadow.mul(layout.panelShadow.strength),
  );

  const colorNode = Fn(() => {
    // 刷りの濃い所ほど柄の色がしっかり乗る。かすれた所は地の色が透ける
    const ink = coverage.mul(mix(float(0.55), float(1), density));
    const base = mix(color(style.ground), color(style.pattern), ink);
    const tone = float(1).add(mottle).add(rollTone).sub(seam.mul(0.25));
    return base.mul(tone).mul(contact).mul(shadowFactor);
  })();

  const paperRough = texture(
    textures.paperRoughness,
    cm.div(layout.paperPeriodCm),
  ).r;
  // 柄（刷り）はサテン調。濃く刷れた所ほど艶がある。地は艶消しの紙
  const roughnessNode = mix(
    float(style.groundRoughness),
    mix(
      float(style.patternRoughness + 0.12),
      float(style.patternRoughness),
      density,
    ),
    coverage,
  )
    .add(paperRough.sub(0.5).mul(0.15))
    // 艶の大きなむら（紙の張りの差、刷りの厚みの差）。ウォールウォッシャーの光が帯状に揺らいで見える
    .add(
      mx_fractal_noise_float(vec3(cm.mul(0.006), 9.2))
        .mul(0.16)
        .mul(coverage),
    );

  const tangentNormal = Fn(() => {
    const patternNormal = texture(textures.normal, patternUv).xyz.mul(2).sub(1);
    const scaledPattern = normalize(
      vec3(patternNormal.xy.mul(style.bump), patternNormal.z),
    );
    const paper = texture(textures.paperNormal, cm.div(layout.paperPeriodCm))
      .xyz.mul(2)
      .sub(1);
    const paperSoft = normalize(vec3(paper.xy.mul(0.6), paper.z));
    // 継ぎ目では紙の端がわずかに浮く（横向きの傾き）
    const seamTilt = vec3(seam.mul(0.25), 0, 1);
    const waviness = normalize(vec3(wave, 1));
    const combined = blendNormals(
      blendNormals(blendNormals(scaledPattern, paperSoft), waviness),
      normalize(seamTilt),
    );
    // 接線空間の法線を 0〜1 にして渡す（normalMap で視点空間に変換する）
    return combined.mul(0.5).add(0.5);
  })();
  // 接線空間の法線を、視点空間の法線に変換する
  const normalNode = normalMap(tangentNormal);

  return { colorNode, roughnessNode, normalNode };
}
