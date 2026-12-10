import type { Texture } from "three";
import {
  abs,
  color,
  cross,
  dot,
  exp,
  Fn,
  float,
  floor,
  fract,
  hash,
  If,
  length,
  max,
  min,
  mix,
  normalize,
  normalMap,
  normalWorldGeometry,
  positionLocal,
  positionWorld,
  smoothstep,
  step,
  texture,
  uniform,
  vec2,
  vec3,
} from "three/tsl";
import { Color, type Node, Vector2 } from "three/webgpu";
import { noise4 } from "./noiseTexture";
import {
  litSurface,
  type SpotUniforms,
  spotDirection,
  spotIrradiance,
  spotUniforms,
} from "./virtualLight";

export type DamaskWallStyle = {
  // 地の色と、柄の色
  ground: string;
  pattern: string;
  // 粗さ（地は艶消し、柄はサテン調に光らせる）
  groundRoughness: number;
  patternRoughness: number;
  // 柄の盛り上がりの強さ（法線マップの倍率）
  bump: number;
  // 柄の形のマスクを反転する。元の版木の見本は、紙の 7 割を刷っていて、刷り残した細い地が模様に見える。
  // 反転すると、刷った「花の形」の側が艶のある明るい柄、周りが艶消しの暗い地になる（参考画像の見え方）
  invertMotif?: boolean;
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

// 壁の上の長方形（壁の中心を原点とした cm）
export type WallRect = {
  center: [number, number];
  width: number;
  height: number;
};

// 長方形の物（台座、額縁）が光をさえぎって壁に落とす影: 長方形を光の向きにずらしたもの（cm）。
// softness は縁のぼかしの幅、strength は影の濃さ（0〜1）
export type RectShadow = {
  offsetX: number;
  offsetY: number;
  softness: number;
  strength: number;
};

export type DamaskWallLayout = {
  // 壁の大きさ（cm）。部屋の角（壁どうし、床、天井と接する所）の、光の回り込みにくい暗がりに使う
  bounds: { width: number; height: number };
  // 柄の 1 周期（cm）。ロールの幅も同じにする（柄合わせで貼るため）
  periodCm: { x: number; y: number };
  // 紙の質感の 1 周期（cm）
  paperPeriodCm: number;
  // 目が動く作品の台座。周りに接している部分の暗がりと、壁に落とす影を作る（本物のスポットライトの影の代わり）
  panels: (WallRect & { shadow: RectShadow })[];
  // 焼き込みの光だまり: ダミーの絵を照らすスポットライト（shaders/virtualLight.ts）と、
  // その光を額縁がさえぎって壁に落とす影
  pools: { spot: SpotUniforms; frame: WallRect; shadow: RectShadow }[];
  // 廻り縁より上のフリーズ: 柄の無い艶消しの面（壁の中心からの高さ、cm）。無ければ null
  frieze: { fromY: number; color: string } | null;
  // 天井際から壁をなでる光（ウォールウォッシャー）。壁の上端からの高さ方向の明るさの勾配と、柄の艶
  wash: {
    // 壁の上端（cm、壁の中心から）と、光源の壁からの距離（cm）
    topY: number;
    distance: number;
    // 目の高さ（cm、壁の中心から）と、そこでの明るさ（放射照度）
    eyeY: number;
    irradiance: number;
    // 上から下への弱まり方（1 = 線状の光源、1.5 = 点の光源）
    falloff: number;
    // 器具の間隔（cm）。天井際に扇形の明暗ができる
    spacing: number;
    color: string;
  };
};

// 長方形の内側で 1、外側で 0（縁を softness の幅でぼかす）
function softRect(
  cm: Node<"vec2">,
  center: Node<"vec2">,
  half: Node<"vec2">,
  softness: Node<"float">,
) {
  const outside = abs(cm.sub(center)).sub(half);
  return float(1)
    .sub(smoothstep(softness.negate(), softness, outside.x))
    .mul(float(1).sub(smoothstep(softness.negate(), softness, outside.y)));
}

// 壁ごとの値を uniform にし、灯と台座の数を枠の数にそろえる（段階 8）。
// 数値をシェーダーに書き込むと、壁ごと（灯の数・位置ごと）に別のシェーダーになり、
// 読み込みのコンパイルが壁の数だけ増えていた。枠が余った分は、光が届かない・影が無い値にして飛ばす
export const WALL_POOL_SLOTS = 13;
export const WALL_PANEL_SLOTS = 1;
const FAR = 1e5;

function uniformRect(rect: WallRect, shadow: RectShadow) {
  return {
    center: uniform(new Vector2(...rect.center)),
    half: uniform(new Vector2(rect.width / 2, rect.height / 2)),
    shadowOffset: uniform(new Vector2(shadow.offsetX, shadow.offsetY)),
    softness: uniform(shadow.softness),
    strength: uniform(shadow.strength),
  };
}

const EMPTY_RECT: WallRect = { center: [FAR, FAR], width: 0, height: 0 };
const NO_SHADOW: RectShadow = {
  offsetX: 0,
  offsetY: 0,
  softness: 1,
  strength: 0,
};

function uniformLayout(layout: DamaskWallLayout) {
  if (layout.pools.length > WALL_POOL_SLOTS)
    throw new Error(`壁の灯が枠（${WALL_POOL_SLOTS}）を超えています`);
  if (layout.panels.length > WALL_PANEL_SLOTS)
    throw new Error(`壁の台座が枠（${WALL_PANEL_SLOTS}）を超えています`);
  const pools = Array.from({ length: WALL_POOL_SLOTS }, (_, i) => {
    const pool = layout.pools[i];
    if (pool)
      return { spot: pool.spot, ...uniformRect(pool.frame, pool.shadow) };
    // 使わない枠: 円錐の判定（cos が 2 を超えることは無い）で必ず飛ばす
    const spot = spotUniforms({
      position: [0, 0, 0],
      target: [0, 0, -1],
      angle: 0.1,
      penumbra: 0,
      intensity: 0,
      color: "#000000",
    });
    spot.coneCos.value = 2;
    return { spot, ...uniformRect(EMPTY_RECT, NO_SHADOW) };
  });
  const panels = Array.from({ length: WALL_PANEL_SLOTS }, (_, i) => {
    const panel = layout.panels[i];
    return panel
      ? uniformRect(panel, panel.shadow)
      : uniformRect(EMPTY_RECT, NO_SHADOW);
  });
  const wash = layout.wash;
  const eyeRise = wash.topY - wash.eyeY;
  const eyeDistanceSq = eyeRise ** 2 + wash.distance ** 2;
  return {
    period: uniform(new Vector2(layout.periodCm.x, layout.periodCm.y)),
    paperPeriod: uniform(layout.paperPeriodCm),
    halfBounds: uniform(
      new Vector2(layout.bounds.width / 2, layout.bounds.height / 2),
    ),
    // フリーズが無い壁は、境目をはるか上に置く
    friezeFromY: uniform(layout.frieze ? layout.frieze.fromY : FAR),
    friezeColor: uniform(new Color(layout.frieze?.color ?? "#000000")),
    wash: {
      topY: uniform(wash.topY),
      distance: uniform(wash.distance),
      eyeDistanceSq: uniform(eyeDistanceSq),
      eyeCos: uniform(wash.distance / Math.sqrt(eyeDistanceSq)),
      falloff: uniform(wash.falloff),
      spacing: uniform(wash.spacing),
      irradiance: uniform(wash.irradiance),
      color: uniform(new Color(wash.color)),
    },
    pools,
    panels,
  };
}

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
  // 壁の上の位置（cm、壁の中心が原点）。壁は xy 平面の形（平面、または入口の穴のある形）
  const cm = positionLocal.xy;
  const u = uniformLayout(layout);

  // ロール（縦長の紙）ごとの違い: 柄合わせのわずかな上下のずれと、明るさの差
  const roll = floor(cm.x.div(u.period.x));
  const rollShift = hash(roll).sub(0.5).mul(0.35); // cm
  const rollTone = hash(roll.add(17.3)).sub(0.5).mul(0.05);
  const patternUv = vec2(
    cm.x.div(u.period.x),
    cm.y.add(rollShift).div(u.period.y),
  );

  const tile = texture(textures.tile, patternUv);
  // フリーズの範囲（1）では柄を刷らない
  const plain: Node<"float"> = step(u.friezeFromY, cm.y);
  const coverage = (style.invertMotif ? tile.r.oneMinus() : tile.r).mul(
    plain.oneMinus(),
  );
  const density = tile.g;

  // 継ぎ目: ロールの端からの距離（cm）。紙の端は細く暗い線になり、わずかに浮く
  const rollPosition = fract(cm.x.div(u.period.x));
  const edgeDistance = min(rollPosition, rollPosition.oneMinus()).mul(
    u.period.x,
  );
  const seam = float(1).sub(smoothstep(0.0, 0.12, edgeDistance));

  // 大きな範囲のむら（紙の焼け、照り返しの差）と、壁のうねり
  // ノイズは前もって計算したテクスチャから読む（shaders/noiseTexture.ts）
  const mottle = noise4(cm.mul(0.012).add(vec2(3.1, 5.7))).z.mul(0.06);
  const wave = noise4(cm.mul(0.008).add(vec2(7.7, 1.9))).zw.mul(0.018);

  // 部屋の角の暗がり: 隣の壁・床・天井からの距離（cm）
  const toSide = u.halfBounds.x.sub(abs(cm.x));
  const toFloor = cm.y.add(u.halfBounds.y);
  const toCeiling = u.halfBounds.y.sub(cm.y);
  const cornerShade = float(1)
    .sub(exp(toSide.div(-35)).mul(0.32))
    .mul(float(1).sub(exp(toFloor.div(-25)).mul(0.25)))
    .mul(float(1).sub(exp(toCeiling.div(-40)).mul(0.3)))
    // 天井から 1m 下までを、なだらかに 0.7 倍まで沈める（絵の上の壁が、天井まで続く空白に見えないように）
    // フリーズの中は色で暗さを出しているので 0.85 倍まで（二重に暗くすると茶色い穴に見えた）
    .mul(
      mix(
        mix(float(0.7), float(0.85), plain),
        float(1),
        smoothstep(float(0), float(100), toCeiling),
      ),
    )
    // 廻り縁が真下の壁に落とす、幅 3cm ほどのやわらかい影
    .mul(
      float(1).sub(
        exp(max(u.friezeFromY.sub(8).sub(cm.y), float(0)).div(-1.5))
          .mul(step(cm.y, u.friezeFromY.sub(8)))
          .mul(0.35),
      ),
    );

  // 台座ごとに: 周りの壁にできる、光の回り込みにくい暗がりと、台座が壁に落とす影
  let shading: Node<"float"> = cornerShade;
  for (const panel of u.panels) {
    const center = panel.center;
    const half = panel.half;
    const local = cm.sub(center);
    const outside = max(abs(local).sub(half), vec2(0, 0));
    // 光は左上から当たるので、暗がりは下と右に寄せ、上と左はごく弱くする。幅は台座の厚み程度
    const shadowSide = max(step(0, local.x), step(local.y, 0));
    const contact = float(1).sub(
      exp(length(outside).div(-2.5)).mul(
        mix(float(0.1), float(0.35), shadowSide),
      ),
    );
    // 影の描画（シャドウマップ）だと幅一定の硬い帯になるので、
    // 台座の長方形を光の向きにずらした形を、縁をぼかして計算する
    const cast = softRect(
      cm,
      center.add(panel.shadowOffset),
      half,
      panel.softness,
    );
    shading = shading.mul(contact).mul(float(1).sub(cast.mul(panel.strength)));
  }

  const colorNode = Fn(() => {
    // 刷りの濃い所ほど柄の色がしっかり乗る。かすれた所は地の色が透ける
    const ink = coverage.mul(mix(float(0.55), float(1), density));
    const paper = mix(color(style.ground), color(style.pattern), ink);
    const base = mix(paper, u.friezeColor, plain);
    const tone = float(1).add(mottle).add(rollTone).sub(seam.mul(0.25));
    return base.mul(tone).mul(shading);
  })();

  const paperRough = texture(textures.paperRoughness, cm.div(u.paperPeriod)).r;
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
      noise4(cm.mul(0.006).add(vec2(9.2, 2.4)))
        .w.mul(0.16)
        .mul(coverage),
    );

  const tangentNormal = Fn(() => {
    const patternNormal = texture(textures.normal, patternUv).xyz.mul(2).sub(1);
    const scaledPattern = normalize(
      vec3(
        patternNormal.xy
          .mul(style.invertMotif ? -style.bump : style.bump)
          .mul(plain.oneMinus()),
        patternNormal.z,
      ),
    );
    const paper = texture(textures.paperNormal, cm.div(u.paperPeriod))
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

  // 焼き込みの光（自己発光として足す）。艶は柄の凹凸の向きで返す
  const wallNormal = normalWorldGeometry;
  const up = vec3(0, 1, 0);
  const bumped = tangentNormal.mul(2).sub(1);
  const bumpedWorld = cross(up, wallNormal)
    .mul(bumped.x)
    .add(up.mul(bumped.y))
    .add(wallNormal.mul(bumped.z))
    .normalize();

  const emissiveNode = Fn(() => {
    // 下の光だまりの分岐の中でテクスチャを読まないよう、色・粗さ・法線を先に変数にする
    // （分岐の中のテクスチャの読み込みは、WGSL では許されない）
    const albedo = colorNode.toVar();
    const roughness = roughnessNode.toVar();
    const normal = bumpedWorld.toVar();
    // ウォールウォッシャー: 天井際に壁と平行に並んだ光。壁の位置ごとに、真上の手前から当たる
    const rise = u.wash.topY.sub(cm.y);
    const washDir = up.mul(rise).add(wallNormal.mul(u.wash.distance));
    // 線状の光源は距離の 2 乗ではなく、ほぼ距離に反比例して弱まる。目の高さで irradiance になるように
    const washFalloff = u.wash.eyeDistanceSq
      .div(dot(washDir, washDir))
      .pow(u.wash.falloff);
    const washCos = washDir.normalize().dot(wallNormal);
    const eyeCos = u.wash.eyeCos;
    // 器具ごとの扇形（スカロップ）: 器具の間隔で、天井際ほど明暗がはっきりし、下へ行くほど均される
    const spacing = u.wash.spacing;
    const phase = cm.x.div(spacing).fract().sub(0.5).abs().mul(2); // 器具の真下で 0、間で 1
    // フリーズの上では器具の明暗の差を 0.3 倍に（縦の筋が板張りの縞に見えた）
    const scallopDepth = float(0.8)
      .mul(smoothstep(float(180), float(0), rise))
      .mul(mix(float(1), float(0.3), plain));
    const scallop = float(1).sub(phase.mul(phase).mul(scallopDepth));
    const washIrradiance = u.wash.color.mul(
      washFalloff
        .mul(washCos.div(eyeCos))
        .mul(scallop)
        // フリーズの明るさは壁紙の上部の 0.7〜0.8 倍に（批評役 2 体の合意）
        .mul(mix(float(1), float(0.75), plain))
        .mul(u.wash.irradiance),
    );
    // ウォールウォッシャーの艶は弱める（天井際で白いかすみになる）。柄の艶はスポットの光で見せる
    const light = litSurface({
      irradiance: washIrradiance,
      lightDir: washDir.normalize(),
      albedo,
      roughness,
      normal,
      specularScale: float(0.35),
    }).toVar();
    // ダミーの絵を照らすスポットライトの光だまり。額縁がさえぎった所は影になる
    // 光の円錐の外（壁の大部分）では、光と艶の計算を飛ばす（2026-12-10、性能の改善）
    for (const pool of u.pools) {
      const fromLight = positionWorld.sub(pool.spot.position).normalize();
      If(
        dot(fromLight, pool.spot.direction).greaterThan(pool.spot.coneCos),
        () => {
          const cast = softRect(
            cm,
            pool.center.add(pool.shadowOffset),
            pool.half,
            pool.softness,
          );
          light.addAssign(
            litSurface({
              irradiance: spotIrradiance(pool.spot, wallNormal).mul(
                float(1).sub(cast.mul(pool.strength)),
              ),
              lightDir: spotDirection(pool.spot),
              albedo,
              roughness,
              normal,
            }),
          );
        },
      );
    }
    return light;
  })();

  return { colorNode, roughnessNode, normalNode, emissiveNode };
}
