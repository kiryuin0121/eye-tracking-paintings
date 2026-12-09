import {
  cameraPosition,
  dot,
  float,
  max,
  mix,
  normalWorldGeometry,
  positionWorld,
  pow,
  smoothstep,
  uniform,
  vec3,
} from "three/tsl";
import type { Node } from "three/webgpu";
import { Color, Vector3 } from "three/webgpu";

// 焼き込みの光（段階 5a）。展示室の絵はそれぞれスポットライトに照らされているが、
// 本物の光源（three.js のライト）は増やすほど、すべての材質の計算が重くなる。
// そこで、ダミーの絵の光と壁の光だまりは、その光を受ける材質の中だけで計算する（自己発光として足す）。
// 計算は three.js のスポットライト（decay 2、縁は smoothstep）と同じにして、本物の光と見分けがつかないようにする

export type VirtualSpot = {
  position: [number, number, number];
  target: [number, number, number];
  // 光の円錐の半角（ラジアン）と、縁のぼかし（0〜1）
  angle: number;
  penumbra: number;
  // 光源の強さ（cd 相当。距離の 2 乗で弱まる）
  intensity: number;
  color: string;
};

// 値を後から変えられる（材質を作り直さない）スポットライト。同じ形の材質はシェーダーを共有する
export function spotUniforms(spot: VirtualSpot) {
  const direction = new Vector3(...spot.target)
    .sub(new Vector3(...spot.position))
    .normalize();
  return {
    position: uniform(new Vector3(...spot.position)),
    direction: uniform(direction),
    coneCos: uniform(Math.cos(spot.angle)),
    penumbraCos: uniform(Math.cos(spot.angle * (1 - spot.penumbra))),
    // 色 × 強さ（リニア）
    radiance: uniform(new Color(spot.color).multiplyScalar(spot.intensity)),
  };
}

export type SpotUniforms = ReturnType<typeof spotUniforms>;

// 面に届く光（放射照度、RGB）。three.js の直接光の irradiance と同じ量
export function spotIrradiance(
  spot: SpotUniforms,
  normal: Node<"vec3"> = normalWorldGeometry,
) {
  const toLight = spot.position.sub(positionWorld);
  const distanceSq = dot(toLight, toLight);
  const l = toLight.normalize();
  const cone = smoothstep(
    spot.coneCos,
    spot.penumbraCos,
    dot(l.negate(), spot.direction),
  );
  const nDotL = max(dot(normal, l), 0);
  return spot.radiance.mul(nDotL.mul(cone).div(distanceSq));
}

// 光の向き（面から光源へ）
export function spotDirection(spot: SpotUniforms) {
  return spot.position.sub(positionWorld).normalize();
}

// 鏡面反射（正規化した Blinn-Phong で GGX を近似）。粗さは three.js と同じ意味（0〜1）
export function specularLobe(
  lightDir: Node<"vec3">,
  roughness: Node<"float">,
  normal: Node<"vec3"> = normalWorldGeometry,
) {
  const viewDir = cameraPosition.sub(positionWorld).normalize();
  const half = lightDir.add(viewDir).normalize();
  const alpha = max(roughness.mul(roughness), 0.02);
  const shininess = float(2).div(alpha.mul(alpha)).sub(2);
  return pow(max(dot(normal, half), 0), shininess).mul(
    shininess.add(8).div(8 * Math.PI),
  );
}

// 光を受けた面の明るさ（自己発光として足す）。拡散は albedo / π、鏡面は金属なら色付き
export function litSurface({
  irradiance,
  lightDir,
  albedo,
  metalness = float(0),
  roughness,
  specularScale = float(1),
  normal = normalWorldGeometry,
}: {
  irradiance: Node<"vec3">;
  lightDir: Node<"vec3">;
  albedo: Node<"vec3">;
  metalness?: Node<"float">;
  roughness: Node<"float">;
  specularScale?: Node<"float">;
  normal?: Node<"vec3">;
}) {
  const diffuse = albedo.mul(metalness.oneMinus()).mul(1 / Math.PI);
  const specularColor = mix(vec3(0.04, 0.04, 0.04), albedo, metalness);
  const specular = specularColor
    .mul(specularLobe(lightDir, roughness, normal))
    .mul(specularScale);
  return diffuse.add(specular).mul(irradiance);
}

// 値を入れ替える（材質は作り直さない）。scale で強さを掛ける
export function setSpotUniforms(
  target: SpotUniforms,
  spot: VirtualSpot,
  scale = 1,
) {
  target.position.value.set(...spot.position);
  target.direction.value
    .set(...spot.target)
    .sub(target.position.value)
    .normalize();
  target.coneCos.value = Math.cos(spot.angle);
  target.penumbraCos.value = Math.cos(spot.angle * (1 - spot.penumbra));
  target.radiance.value.set(spot.color).multiplyScalar(spot.intensity * scale);
}
