import type { Texture } from "three";
import {
  cameraPosition,
  Fn,
  float,
  mix,
  modelWorldMatrix,
  mx_fractal_noise_float,
  mx_noise_float,
  normalize,
  normalMap,
  pmremTexture,
  positionWorld,
  smoothstep,
  texture,
  uv,
  vec2,
  vec3,
} from "three/tsl";
import type { Node } from "three/webgpu";

// 油絵（板絵）の表面。
// - 絵の具の層: 艶の少ない粗い面。ひび割れ（クラクリュール）の凹凸を持つ
// - ニスの層（クリアコート）: 透明な艶の層。厚みの差や補彩で、艶に大きなむらがある
// - 板のわずかな反り: ゆるい法線のうねり。見る角度で、艶が面全体をやわらかく流れる
// ひび割れの凹凸は絵に固定した UV で読むので、虹彩を動かしても一緒には滑らない。
// 絵の具の盛り上がり（インパスト）は足さない（レオナルドの薄塗りの重ねには合わず、油絵風フィルターの安っぽさになる）
// ニスの映り込みの強さ（部屋の照明の明るさに対する比）
const VARNISH_SHEEN = 1.6;

export function varnishedPanelNodes(
  maps: { craquelure: Texture; environment?: Texture | null },
  sizeCm: { width: number; height: number },
  frameLip: {
    sightCm: { width: number; height: number };
    heightCm: number;
  } | null = null,
) {
  const cm = uv().mul(vec2(sizeCm.width, sizeCm.height));

  // 額縁の内側の縁が絵に落とす影。絵は縁の頂より奥にあり、光は天井から急な角度で来るので、
  // 上の縁の下に幅のあるやわらかい影の帯ができ、左右は細く、下はほとんど無い。
  // 影の地図（シャドウマップ）では、この距離の 1〜2cm の影は解像度が足りずに細い線になるので、計算で足す
  const lipShade = (() => {
    if (!frameLip) return float(1);
    const insetX = (sizeCm.width - frameLip.sightCm.width) / 2;
    const insetY = (sizeCm.height - frameLip.sightCm.height) / 2;
    const h = frameLip.heightCm;
    // 見える範囲の縁からの距離（cm）
    const fromTop = float(sizeCm.height - insetY).sub(cm.y);
    const fromBottom = cm.y.sub(insetY);
    const fromLeft = cm.x.sub(insetX);
    const fromRight = float(sizeCm.width - insetX).sub(cm.x);
    const band = (distance: Node<"float">, width: number, strength: number) =>
      float(1).sub(
        float(1)
          .sub(smoothstep(0, width, distance))
          .mul(strength),
      );
    return band(fromTop, h * 1.4, 0.55)
      .mul(band(fromLeft, h * 0.55, 0.35))
      .mul(band(fromRight, h * 0.45, 0.3))
      .mul(band(fromBottom, h * 0.25, 0.2));
  })();

  const cracks = texture(maps.craquelure, uv()).xyz.mul(2).sub(1);
  // 板の反り: 数十 cm の周期のごくゆるいうねり
  const warp = vec2(
    mx_fractal_noise_float(vec3(cm.mul(0.02), 2.3)),
    mx_fractal_noise_float(vec3(cm.mul(0.02), 8.1)),
  ).mul(0.025);
  const tangentNormal = Fn(() => {
    const combined = normalize(vec3(cracks.xy.add(warp), cracks.z));
    return combined.mul(0.5).add(0.5);
  })();
  const normalNode = normalMap(tangentNormal);

  // ニスの艶のむら（厚みの差、補彩の部分の鈍い艶）
  const varnishVariation = mx_fractal_noise_float(vec3(cm.mul(0.05), 4.4));
  const clearcoatRoughnessNode = float(0.16)
    .add(varnishVariation.mul(0.12))
    .clamp(0.06, 0.4);

  // 斜めから見たときのニスの鈍い艶: 背後の展示室（向かいの壁と照らされた展示）の映り込み。
  // 部屋全体の環境は暗いので、ニスの層だけがこの明るい環境を映す（lib/galleryEnvironment.ts）。
  // 強さはフレネル（正面ではほぼ消え、斜めになるほど強い）と、ニスの厚みのむらで決まる。
  // 縁の影の中では、映り込みも縁にさえぎられて弱まる
  const sheenNode = (() => {
    if (!maps.environment) return vec3(0);
    // 照り返しの向きは、ひび割れで区切られた小片ごとにわずかに傾いている（絵の具の層の反りと縮み）。
    // ひびの凹凸そのもの（0.1mm 未満）では反射はほとんど乱れないので、照り返しの計算でだけ傾きを強める。
    // これで照り返しが面全体の霞にならず、ひびで砕けたきらめきの集まりになる
    const plateTilt = vec2(
      mx_noise_float(vec3(cm.mul(0.6), 3.3)),
      mx_noise_float(vec3(cm.mul(0.6), 7.7)),
    ).mul(0.012);
    const sheenTangent = normalize(
      vec3(cracks.xy.mul(1.5).add(warp.mul(2)).add(plateTilt), cracks.z),
    );
    // 材質の法線（normalNode）をここで読むと再帰になるので、板の向きから直接組み立てる。
    // 絵の板は平らで、UV の u が板の x、v が y に沿っている
    const sheenNormal = sheenTangent
      .transformDirection(modelWorldMatrix)
      .normalize();
    const incident = positionWorld.sub(cameraPosition).normalize();
    const reflection = incident.reflect(sheenNormal);
    const facing = sheenNormal.dot(incident.negate()).clamp(0, 1);
    const fresnel = float(0.04)
      .add(float(0.96).mul(float(1).sub(facing).pow(5)))
      // 浅い角度でも絵を白く覆わない（ガラス越しのように見える）よう上限を設ける
      .min(0.05);
    // 照らされた展示の矩形の縁がぼんやり分かる程度のぼけ（粗い所だけ鈍くする）
    const roughness = clearcoatRoughnessNode.mul(0.8).clamp(0.08, 0.24);
    const mirrored = pmremTexture(maps.environment, reflection, roughness);
    // 色は控えめに中立へ寄せる（暖かい白が乗ると、絵が色あせて見える）
    const neutral = mix(
      mirrored,
      vec3(mirrored.dot(vec3(0.3, 0.59, 0.11))),
      0.5,
    );
    // ひびの線の上ではニスが途切れて、照り返しが消える
    const onCrack = smoothstep(0.06, 0.3, cracks.xy.length());
    // ニスの厚みのむら（数十 cm 周期）
    const thickness = mx_fractal_noise_float(vec3(cm.mul(0.025), 6.6));
    const unevenness = float(0.6)
      .add(varnishVariation.mul(0.9))
      .add(thickness.mul(0.8))
      .clamp(0.15, 1.5);
    return neutral
      .mul(fresnel)
      .mul(unevenness)
      .mul(float(1).sub(onCrack.mul(0.85)))
      .mul(lipShade.mul(lipShade))
      .mul(VARNISH_SHEEN);
  })();

  return {
    lipShade,
    sheenNode,
    normalNode,
    clearcoatNormalNode: normalNode,
    roughnessNode: float(0.62),
    clearcoatRoughnessNode,
  };
}
