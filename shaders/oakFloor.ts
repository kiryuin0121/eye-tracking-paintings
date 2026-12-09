import type { Texture } from "three";
import {
  cameraPosition,
  dot,
  exp,
  float,
  floor,
  fract,
  luminance,
  max,
  min,
  mix,
  mx_noise_float,
  normalMap,
  positionWorld,
  pow,
  select,
  sin,
  smoothstep,
  texture,
  vec2,
  vec3,
} from "three/tsl";
import type { Node } from "three/webgpu";
import {
  type SpotUniforms,
  specularLobe,
  spotDirection,
  spotIrradiance,
} from "./virtualLight";

// 茶色のオークの、幅広の板張り（段階 5a の作り直し 2、2026-12-09）。
// 石灰で拭いた灰色の楢を艶消しで作ったら「マットな板に模様を貼った作り物」になった。
// 物が本物に見える手がかりは、色の模様より艶（光源の照り返しが面の起伏で崩れる、浅い角度で光る）なので、艶は消さない。
// 床を退かせるのは、壁との印象の差（明暗・彩度）を大きくしないことと、ピントの深さのぼけで行う:
// - 色: 実物のスキャンの色（板ごとの色の差と年輪）を、彩度を落として使う。茶色は額縁の金と同じ色相の仲間で、金を支える
// - 明るさ: 中くらい（暗いと視線を吸い込み、明るいと目が下りる）
// - 艶: やわらかいがはっきりある（オイル・ワックス仕上げ）。スポットライトのこぼれが鈍く光り、奥へ向かって照りが増す
// - 板は壁と平行（奥の壁と平行に、部屋の幅の向きに流す）

export type OakTextures = {
  // 実物のスキャンの色（sRGB）
  color: Texture;
  // R: 木の明暗（平均 0.5）、G: 導管、B: 粗さ
  wood: Texture;
  normal: Texture;
};

export type OakLook = {
  // 明るさの倍率（比較画像で決める）
  level: number;
  // 彩度（スキャンの色を 1 として。比較画像で決める）
  saturation: number;
  // 艶の強さ（0 = 艶消し寄り、1 = はっきりした艶。比較画像で決める）
  gloss: number;
};

// テクスチャ 1 枚が覆う実寸（cm）と、その中の板の枚数（元のスキャンの寸法）
const PERIOD_CM = 170;
const PLANKS_PER_PERIOD = 9;

// 艶の鋭さ（粗さが小さいほど映り込みがはっきり）
function sharpnessOf(roughness: Node<"float">) {
  const k = float(1).sub(roughness).clamp(0, 1);
  return k.mul(k).mul(4);
}

// 整数の格子点ごとの乱数（0〜1）
function hash(n: Node<"float">) {
  return fract(sin(n.mul(127.1).add(311.7)).mul(43758.5453));
}

export function oakFloorNodes(
  textures: OakTextures,
  look: OakLook,
  {
    darken = 1,
    spills,
    pools = [],
    walls,
  }: {
    // 壁を照らすスポットライト（主役の光とこぼれ）。艶のある床に、壁の光だまりがぼんやり映る
    pools?: SpotUniforms[];
    // 全体の明るさの倍率（隣の部屋は暗く）
    darken?: number;
    // 床に届く、スポットライトのこぼれの光
    spills: SpotUniforms[];
    // 壁際の暗がりと、歩く所: 部屋の x と z の範囲
    walls: { minX: number; maxX: number; minZ: number; maxZ: number } | null;
  },
) {
  const world = positionWorld.xz;
  // 板は x（部屋の幅、奥の壁と平行）に流す。テクスチャの v が板の長さの向き
  const across = world.y.div(PERIOD_CM);
  const along = world.x.div(PERIOD_CM);
  // 板の列の番号（周期をまたいでも通し番号）
  const column = floor(across.mul(PLANKS_PER_PERIOD));
  // 列ごとに長さの向きへずらして読む（同じ周期が繰り返して見えないように）
  const shift = hash(column).mul(7.3);
  const p = vec2(across, along.add(shift));
  const scan = texture(textures.color, p).rgb;
  const wood = texture(textures.wood, p);

  // 板ごとの明るさ（±5%）と色味（わずかに黄 ↔ 赤）の差。実物の板は 1 枚ずつ違う
  const plankTone = hash(column.add(17)).sub(0.5).mul(0.1);
  const plankHue = hash(column.add(41)).sub(0.5).mul(0.06);
  // 部屋の大きさの、ごく弱いむら（日焼け、拭き跡）
  const macro = mx_noise_float(vec3(world.mul(0.004), 4.4)).mul(0.03);

  // 歩く所（壁から 0.6〜3.2m）の、艶がわずかに増えた所と、壁際の暗がり
  let wear: Node<"float"> = float(0);
  let edgeShade: Node<"float"> = float(1);
  if (walls) {
    const toWall = min(
      min(
        positionWorld.x.sub(walls.minX),
        float(walls.maxX).sub(positionWorld.x),
      ),
      min(
        positionWorld.z.sub(walls.minZ),
        float(walls.maxZ).sub(positionWorld.z),
      ),
    );
    wear = smoothstep(60, 140, toWall).mul(smoothstep(320, 220, toWall));
    // 巾木ぎわの 10〜20cm の暗がり（接地感）
    edgeShade = float(1).sub(exp(toWall.div(-12)).mul(0.6));
  }

  // 板の長手の継ぎ目: わずかに面取りした溝。溝の底は暗い（スキャンの継ぎ目の線に、影の深さを足す）
  const plankWidthCm = PERIOD_CM / PLANKS_PER_PERIOD;
  const g = fract(across.mul(PLANKS_PER_PERIOD));
  const toSeamCm = min(g, float(1).sub(g)).mul(plankWidthCm);
  const groove = float(1).sub(smoothstep(0.35, 0.05, toSeamCm).mul(0.45));

  // スキャンの色の彩度を落とす（明るさを保ったまま灰色へ寄せる）
  const gray = luminance(scan);
  const tinted = mix(vec3(gray, gray, gray), scan, look.saturation).mul(
    vec3(float(1).add(plankHue), 1, float(1).sub(plankHue)),
  );
  const albedo = tinted
    .mul(look.level * darken)
    .mul(float(1).add(plankTone).add(macro));

  // 艶: オイル・ワックス仕上げ。板ごとと、スキャンの粗さで艶がまだらになる。歩く所は少し艶が増す
  const baseRoughness = 0.62 - look.gloss * 0.26;
  const roughness = float(baseRoughness)
    .add(wood.b.sub(0.5).mul(0.2))
    .add(hash(column.add(73)).sub(0.5).mul(0.08))
    .sub(wear.mul(0.06))
    .clamp(0.25, 0.9);

  // スポットライトのこぼれ: 拡散の光だまりと、鈍い照り返し（フレネルで浅い角度ほど強い）
  const viewDir = cameraPosition.sub(positionWorld).normalize();
  const nDotV = max(dot(viewDir, vec3(0, 1, 0)), 0).clamp(0, 1);
  const fresnel = float(0.04).add(float(0.96).mul(pow(float(1).sub(nDotV), 5)));
  let spill: Node<"vec3"> = vec3(0, 0, 0);
  for (const s of spills) {
    const dir = spotDirection(s);
    const irradiance = spotIrradiance(s);
    const diffuse = irradiance.mul(albedo.mul(1 / Math.PI));
    const specular = irradiance
      .mul(specularLobe(dir, roughness))
      .mul(fresnel)
      .mul(look.gloss);
    spill = spill.add(diffuse).add(specular);
  }

  // 壁と天井から回り込む、部屋の柔らかい光
  const fill = albedo.mul(vec3(0.33, 0.31, 0.3));

  // 壁の光だまりの映り込み: 視線を床で折り返した向きの先にある壁の点が、スポットライトにどれだけ照らされているか。
  // 板の凹凸（法線マップ）で向きをわずかに揺らし、映り込みが板ごとに崩れるようにする
  let poolReflection: Node<"vec3"> = vec3(0, 0, 0);
  if (walls && pools.length > 0) {
    const bump = texture(textures.normal, p).xy.sub(0.5).mul(0.08);
    // 板ごとに面の向きがわずかに違う（張った板は完全な平面にならない）。映り込みが板の境で途切れる
    const tilt = hash(column.add(91)).sub(0.5).mul(0.035);
    const d = positionWorld.sub(cameraPosition).normalize();
    // 床の板は x に流れるので、テクスチャの u（板を横切る向き）は z、v は x
    const mirror = vec3(
      d.x.add(bump.y),
      d.y.negate(),
      d.z.add(bump.x).add(tilt),
    );
    // 艶のある面の映り込みは、浅い角度では縦（視線の向き）に長く伸びた筋になる。
    // 折り返した向きを上へ少しずつ起こした数本で、壁の点を平均する（粗いほど長く伸びる）
    const spread = roughness.mul(roughness).mul(1.6);
    const SAMPLES = 4;
    let irradiance: Node<"vec3"> = vec3(0, 0, 0);
    let tSum: Node<"float"> = float(0);
    for (let i = 0; i < SAMPLES; i++) {
      const r = mirror
        .add(vec3(0, spread.mul(i / (SAMPLES - 1)), 0))
        .normalize();
      const tx = select(
        r.x.greaterThan(0),
        float(walls.maxX).sub(positionWorld.x),
        float(walls.minX).sub(positionWorld.x),
      ).div(r.x);
      const tz = select(
        r.z.greaterThan(0),
        float(walls.maxZ).sub(positionWorld.z),
        float(walls.minZ).sub(positionWorld.z),
      ).div(r.z);
      const hitsX = tx.lessThan(tz);
      const t = min(tx, tz);
      tSum = tSum.add(t);
      const hit = positionWorld.add(r.mul(t));
      const wallNormal = select(
        hitsX,
        vec3(r.x.sign().negate(), 0, 0),
        vec3(0, 0, r.z.sign().negate()),
      );
      for (const s of pools) {
        const toLight = s.position.sub(hit);
        const l = toLight.normalize();
        const cone = smoothstep(
          s.coneCos,
          s.penumbraCos,
          dot(l.negate(), s.direction),
        );
        irradiance = irradiance.add(
          s.radiance.mul(
            max(dot(wallNormal, l), 0).mul(cone).div(dot(toLight, toLight)),
          ),
        );
      }
    }
    // 照らされた所の平均の反射率。スポットの芯にあるのは絵と金の額縁なので暖色（壁の青は下の弱い映り込みで扱う）。遠い壁ほどぼけて弱まる
    const t = tSum.div(SAMPLES);
    const blur = float(1).div(t.mul(roughness.mul(roughness)).mul(0.01).add(1));
    poolReflection = irradiance
      .div(SAMPLES)
      .mul(vec3(0.16, 0.12, 0.09).mul(1 / Math.PI))
      .mul(fresnel)
      .mul(sharpnessOf(roughness))
      .mul(blur)
      .mul(look.gloss * 2.4 * darken);
  }

  // 壁の映り込み: 艶のある床は、浅い角度で照らされた青い壁をぼんやり映す（奥へ向かって照りが増す）。
  // 粗さで映り込みの強さがまだらになり、板ごとに艶が違って見える
  const sharpness = sharpnessOf(roughness);
  const wallSheen = vec3(0.008, 0.01, 0.022)
    .mul(fresnel)
    .mul(sharpness)
    .mul(look.gloss * darken);

  return {
    colorNode: albedo.mul(edgeShade).mul(groove),
    roughnessNode: roughness,
    normalNode: normalMap(texture(textures.normal, p), vec2(1, 1)),
    emissiveNode: spill
      .mul(2.4)
      .add(fill)
      .add(wallSheen)
      .add(poolReflection)
      .mul(edgeShade),
  };
}
