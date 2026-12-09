import type { Texture } from "three";
import {
  float,
  floor,
  fract,
  fwidth,
  length,
  max,
  min,
  mix,
  mx_cell_noise_float,
  normalMap,
  positionLocal,
  smoothstep,
  texture,
  uv,
  vec2,
  vec3,
  vertexColor,
} from "three/tsl";
import type { Node } from "three/webgpu";
import { noise4, project3 } from "./noiseTexture";

// 彫刻の額縁（Green Man のスキャンから組み立てたもの）に、金箔を貼り直した素材。
// スキャン元は焦げ茶の木地なので、色の画像から金箔の範囲を見分ける方法は使わず、
// 彫刻の面は全体を金箔とし、スキャンと焼き込みの情報を「古さ」に使う。
//
// 本物の金箔の額縁で、場所ごとに違って見える 3 つの状態を作り分ける:
// - 凸の頂（稜線の頂上）: 布で磨かれて光る。ところどころ箔がすり減り、赤茶の下地（ボーラス）がのぞく
// - 彫刻の面と斜面: 艶消しの金箔（映り込みではなく、ぼんやりした明るさとして光を返す）
// - 深い地と溝: 汚れが溜まった暗い焦げ茶のつや消し。ただし黒にはしない
//   （金どうしの相互反射で、暗くても茶から橙に見える）
// 加えて、金箔は約 8.5cm 角の薄い箔を貼り重ねたもの。継ぎ目は映り込みの中でだけ気づく程度にする。
// 細かな凹凸（下地の研ぎむら、彫り直しの刃跡、石膏の粒）で広い艶を砕くことが、金属の板ではなく箔に見せる要になる

// 金の反射色（リニア）。黄色の金。赤みは溝の際と摩耗の所だけに局所に置く
const GOLD = vec3(1.0, 0.67, 0.28);
const GRIME = vec3(0.12, 0.06, 0.028);
const BOLE = vec3(0.26, 0.075, 0.035);

// 金箔の 1 枚ごとのむらと、細かな凹凸（額縁のローカル座標、cm）
function gildingSurface() {
  const p = positionLocal;
  const leafSize = 8.5;
  // 箔はレンガのように 1 列ずつ半枚ずらして貼る（継ぎ目が一直線に全体を横切らないように）
  const row = floor(p.y.div(leafSize));
  const shifted = vec2(p.x.div(leafSize).add(row.mul(0.5)), p.y.div(leafSize));
  const cell = floor(shifted);
  const local = fract(shifted);
  // 箔の番号を大きくずらしてから乱数にする（番号に 0 を含むと乱数が偏り、辺の中央の箔だけ明るくなった）
  const seed = cell.add(vec2(131.5, 257.5));
  const leafRandom = mx_cell_noise_float(vec3(seed, 11.5));
  const leafRandom2 = mx_cell_noise_float(vec3(seed, 47.5));
  // 継ぎ目（箔が少し重なる、幅 1mm ほど）
  const edge = min(
    min(local.x, float(1).sub(local.x)),
    min(local.y, float(1).sub(local.y)),
  ).mul(leafSize);
  // 重なりの幅は場所ごとにばらつく（0.3〜1.2mm）
  // ノイズは前もって計算したテクスチャから読む（shaders/noiseTexture.ts）。2 つ組のノイズは 1 回で読む
  const q = project3(p);
  const overlap = noise4(q.mul(0.8)).x.mul(0.045).add(0.075);
  const seam = float(1).sub(smoothstep(0.0, overlap, edge));
  // 画面の 1 画素に当たる大きさ（cm）。周期がそれより細かい凹凸は、ちらつくだけなので弱める
  const footprint = length(fwidth(p));
  const mid = float(1).sub(smoothstep(0.05, 0.15, footprint));
  const grain = float(1).sub(smoothstep(0.008, 0.025, footprint));
  // 細かな凹凸: 彫り直しの刃跡と研ぎむら（数 mm）と、方向の無い石膏の粒（しわは金紙に見えるので避ける）
  const fine = noise4(q.mul(1.6).add(vec2(9.7, 3.3)))
    .xy.mul(0.03)
    .add(noise4(q.mul(5.0).add(vec2(17.3, 6.1))).xy.mul(mid.mul(0.02)))
    .add(noise4(q.mul(42.0).add(vec2(5.1, 11.9))).xy.mul(grain.mul(0.05)));
  // 箔 1 枚ごとのわずかな傾き
  const tilt = vec2(leafRandom, leafRandom2).sub(0.5).mul(0.03);
  return {
    // 明るさのむら（1 枚ごと ±2%。継ぎ目はほぼ明るさを変えず、艶の違いとして出す）
    tone: float(0.98).add(leafRandom.mul(0.04)).add(seam.mul(0.01)),
    // 粗さのむら（1 枚ごと ±0.04、継ぎ目は少し粗い）
    roughness: leafRandom2.sub(0.5).mul(0.08).add(seam.mul(0.06)),
    microNormal: fine.add(tilt),
    // 摩耗の場所（磨かれる頂のうち、どこまで下地がのぞくか）の大きなむら
    wearPatches: smoothstep(
      0.35,
      0.7,
      noise4(q.mul(0.45).add(vec2(3.1, 3.1))).y,
    ),
  };
}

function finish(params: {
  tone: Node<"float">;
  polish: Node<"float">;
  cavity: Node<"float">;
  roughnessJitter: Node<"float">;
  wearPatches: Node<"float">;
}) {
  const { tone, polish, cavity, roughnessJitter, wearPatches } = params;
  // 金: 頂ほど明るく、溝の際ほど橙から赤茶へ（凹んだ金属どうしの相互反射）
  const gold = GOLD.mul(tone.mul(0.58))
    .mul(mix(float(0.9), float(1.2), polish))
    .mul(mix(vec3(1, 1, 1), vec3(0.62, 0.36, 0.16), cavity.mul(0.85)));
  // 深い地と溝の汚れ: 暗い焦げ茶のつや消し（黒い線にならないよう、なだらかに半分まで）
  const grime = smoothstep(0.45, 0.95, cavity).mul(0.55);
  // 磨かれる頂のうち、摩耗のむらの強いところで箔がすり減って下地がのぞく
  const bole = polish.mul(wearPatches).mul(0.75);
  const colorNode = mix(mix(gold, GRIME, grime), BOLE, bole);
  const metalnessNode = float(1)
    .mul(float(1).sub(grime))
    .mul(float(1).sub(bole));
  // 粗さ: 彫刻の面と斜面は艶消しの箔（0.66）、頂は磨かれて 0.3、地はざらざら
  const roughnessNode = mix(float(0.66), float(0.3), polish)
    .add(cavity.mul(0.3))
    .add(roughnessJitter)
    .add(bole.mul(0.2))
    .clamp(0.12, 0.95);
  // 金どうしの相互反射の近似: 張り出した彫刻の裏や細い溝は、光にも視線にも背を向けるので、
  // 拡散反射の無い金属ではそのままだと真っ黒に抜ける（黒い墨線に見える）。
  // 実物では周りの金に照らされて暗い橙になるので、暗い金色をごく弱く足す
  const emissiveNode = GOLD.mul(0.022).mul(cavity.mul(0.8).add(0.4));
  return { colorNode, metalnessNode, roughnessNode, emissiveNode };
}

// 彫刻の帯（材質 carved）。焼き込んだ色・法線・AO を使う（UV は正面からの投影）
export function regildedFrameNodes(
  maps: { color: Texture; normal: Texture; ao: Texture },
  scanMedianLuminance: number,
) {
  const surface = gildingSurface();

  const scan = texture(maps.color, uv()).level(float(1.5));
  const scanLuminance = scan.r
    .mul(0.3)
    .add(scan.g.mul(0.59))
    .add(scan.b.mul(0.11));
  // スキャンの明るさのむら → 金箔のくすみ・摩耗のむら
  const wear = scanLuminance.div(scanMedianLuminance).clamp(0.7, 1.25);

  const ao = texture(maps.ao, uv()).r;
  const cavity = float(1).sub(ao);

  // 凸の頂: 法線の「発散」（左右で法線が外へ開いていく所 = 盛り上がりの頂上）。
  // 法線の傾きの大きさで決めると斜面まで全部が「頂」になってしまうので、傾きの変化で見る。
  // 磨きは曲率の高い小さな頂だけ（広い丸みまで磨くと、丸いスキャンの形に光の筋が伸びて濡れた蝋に見える）。
  // （前もって画像にする案は、別のテクスチャを読む分かえって重かった。同じ法線の画像の近い所を読むのは安い）
  const normalAt = (du: number, dv: number) =>
    texture(maps.normal, uv().add(vec2(du, dv)))
      .xyz.mul(2)
      .sub(1);
  const divergence = normalAt(2.5 / 4096, 0)
    .x.sub(normalAt(-2.5 / 4096, 0).x)
    .add(normalAt(0, 2.5 / 1024).y.sub(normalAt(0, -2.5 / 1024).y));
  const polish = smoothstep(0.16, 0.55, divergence).mul(
    smoothstep(0.85, 0.97, ao),
  );

  const { colorNode, metalnessNode, roughnessNode, emissiveNode } = finish({
    tone: surface.tone.mul(wear),
    polish,
    cavity,
    roughnessJitter: surface.roughness.add(
      scanLuminance.div(scanMedianLuminance).sub(1).abs().mul(0.08),
    ),
    wearPatches: surface.wearPatches,
  });

  // 焼き込んだ法線を少し強め（間引いた形との差で縁が丸まる分を補う）、細かな凹凸を重ねる
  const baked = texture(maps.normal, uv()).xyz.mul(2).sub(1);
  // 細かな凹凸は頂では弱める（磨かれてなめらか）
  // 傾きには上限を設ける（張り出しの裏で法線が裏返り、真っ黒な線になるのを防ぐ）
  const tilt = baked.xy
    .mul(1.15)
    .add(surface.microNormal.mul(mix(float(1), float(0.35), polish)));
  const tiltLength = max(tilt.length(), 0.0001);
  const clampedTilt = tilt.mul(min(tiltLength, 0.85).div(tiltLength));
  const tangentNormal = vec3(
    clampedTilt,
    float(1).sub(clampedTilt.dot(clampedTilt)).max(0).sqrt(),
  );

  return {
    // 光の弱い所の金がカーキ色に寄らないよう、わずかに赤い側へ（見切りほどは寄せない）
    colorNode: colorNode.mul(vec3(1.0, 0.95, 0.88)),
    metalnessNode,
    roughnessNode,
    normalNode: normalMap(tangentNormal.mul(0.5).add(0.5)),
    emissiveNode,
    // AO は間接光だけに掛かる。溝が黒く抜けないよう、下限を持たせる
    aoNode: ao.mul(0.65).add(0.35),
  };
}

// 内側と外側の縁（材質 moulding）。断面の形を一周させたもので、
// 頂点の色に R = 凹みの暗さ、G = 磨き（断面の頂上ほど強い）を持つ
export function gildedMouldingNodes() {
  const surface = gildingSurface();
  const painted = vertexColor();
  const cavity = painted.r;
  const polish = painted.g;
  const p = positionLocal;
  // 摩耗は稜に沿って長さの方向に細長く出る（UV: u = 長さ / 10cm、v = 断面に沿った長さ / 10cm）
  const along = uv().mul(10);
  const streakWear = smoothstep(
    0.3,
    0.65,
    noise4(vec2(along.x.mul(0.35), along.y.mul(6)).add(vec2(1.7, 0.4))).x,
  );
  // 手で削った縁のわずかなうねり（長さ方向に数十 cm の周期で、断面の向きがわずかに揺れる）
  const undulation = noise4(project3(p).mul(0.12).add(vec2(2.2, 8.8))).xy.mul(
    0.035,
  );
  // 長さの方向の、ゆるい明るさのむら（数十 cm 周期。手で貼った箔と、くすみの差）
  const lengthTone = float(0.92).add(
    noise4(vec2(along.x.mul(0.08), along.y.mul(0.3)).add(vec2(4.2, 7.3))).y.mul(
      0.12,
    ),
  );
  const { colorNode, metalnessNode, roughnessNode, emissiveNode } = finish({
    tone: surface.tone.mul(lengthTone),
    polish,
    cavity,
    // 箔の継ぎ目の艶の差は、平らな縁では等間隔の節に見えるので半分に
    roughnessJitter: surface.roughness.mul(0.5),
    wearPatches: streakWear,
  });
  return {
    // 平らな縁は溝の赤茶が無いぶん、黄色い金の鏡面がそのまま出て、彫刻の帯より冷たく見える。
    // 帯の見た目の平均に合わせて、わずかに赤い側へ寄せる
    colorNode: colorNode.mul(vec3(1.0, 0.92, 0.82)),
    metalnessNode,
    roughnessNode,
    normalNode: normalMap(
      vec3(surface.microNormal.mul(0.8).add(undulation), 1)
        .normalize()
        .mul(0.5)
        .add(0.5),
    ),
    aoNode: max(float(1).sub(cavity.mul(0.6)), 0.2),
    emissiveNode,
  };
}
