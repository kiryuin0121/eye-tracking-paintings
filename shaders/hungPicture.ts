import type { Texture } from "three";
import {
  abs,
  color,
  float,
  max,
  mix,
  mx_fractal_noise_float,
  mx_noise_float,
  smoothstep,
  texture,
  uniform,
  uv,
  vec3,
  vertexColor,
} from "three/tsl";
import { type Node, Vector2 } from "three/webgpu";
import type { MouldingStyle } from "@/lib/moulding";
import { gildedMouldingNodes } from "./regildedFrame";
import {
  litSurface,
  type SpotUniforms,
  spotDirection,
  spotIrradiance,
} from "./virtualLight";

// 展示室に掛けた、目の動かない絵と額縁（段階 5a）。
// 光は焼き込みのスポットライト（shaders/virtualLight.ts）から受ける。本物の光源は増やさない

type SurfaceNodes = {
  colorNode: Node<"vec3">;
  metalnessNode: Node<"float">;
  roughnessNode: Node<"float">;
  normalNode?: Node<"vec3">;
  aoNode?: Node<"float">;
  emissiveNode?: Node<"vec3">;
};

// 黒檀（梨材に黒の塗り）と胡桃の木地。頂点の色の R = 凹み、G = 磨き（lib/moulding.ts）
function woodNodes(kind: "ebony" | "walnut"): SurfaceNodes {
  const painted = vertexColor();
  const cavity = painted.r;
  const polish = painted.g;
  // UV: u = 長さ / 10cm、v = 断面に沿った長さ / 10cm。木目は長さの方向に流れる
  const along = uv().mul(10);
  const grain = mx_fractal_noise_float(
    vec3(along.x.mul(0.04), along.y.mul(2.2), kind === "ebony" ? 3.3 : 8.1),
  );
  const fine = mx_noise_float(vec3(along.x.mul(0.6), along.y.mul(14), 5.7));
  if (kind === "ebony") {
    // 塗りの黒。木目はほぼ見えず、艶のむらにだけ出る。凹みは埃でわずかに灰色に
    const base = color("#0b0908").mul(float(1).add(grain.mul(0.25)));
    return {
      colorNode: mix(base, color("#1a1612"), cavity.mul(0.5)),
      metalnessNode: float(0),
      roughnessNode: mix(float(0.42), float(0.24), polish)
        .add(grain.mul(0.08))
        .add(cavity.mul(0.25)),
    };
  }
  const streak = smoothstep(-0.2, 0.6, grain);
  const base = mix(color("#2a170c"), color("#4a2c17"), streak).mul(
    float(1).add(fine.mul(0.08)),
  );
  return {
    colorNode: base.mul(float(1).sub(cavity.mul(0.45))),
    metalnessNode: float(0),
    roughnessNode: mix(float(0.55), float(0.35), polish)
      .add(abs(fine).mul(0.1))
      .add(cavity.mul(0.2)),
  };
}

export function hungFrameNodes(style: MouldingStyle, spot: SpotUniforms) {
  const surface: SurfaceNodes =
    style.finish === "gilt" ? gildedMouldingNodes() : woodNodes(style.finish);
  const cavity = vertexColor().r;
  // 溝の奥には光が届きにくい（本物の光なら影になる所）
  const reach = max(float(1).sub(cavity.mul(0.45)), 0.35);
  const lit = litSurface({
    irradiance: spotIrradiance(spot).mul(reach),
    lightDir: spotDirection(spot),
    albedo: surface.colorNode,
    metalness: surface.metalnessNode,
    roughness: surface.roughnessNode,
  });
  return {
    ...surface,
    emissiveNode: surface.emissiveNode ? surface.emissiveNode.add(lit) : lit,
  };
}

// 絵の面。ニスの弱い艶と、額縁の内側の縁が絵に落とす影（上は太く、左右は細く、下はごく弱い）
export function hungCanvasNodes(
  map: Texture,
  sizeCm: { width: number; height: number },
  overlapCm: number,
  spot: SpotUniforms,
) {
  // 画像は後から差し替えられる（mapNode.value）。展示室が出た後に読む絵は、仮の画像で始める（段階 8）
  const mapNode = texture(map);
  const albedo = mapNode.rgb;
  // 絵ごとの値（大きさ、額縁の縁の重なり）は uniform で渡す。数値をシェーダーに書き込むと、
  // 絵ごとに別のシェーダーになり、読み込みのコンパイルが絵の枚数だけ増える（段階 8）
  const size = uniform(new Vector2(sizeCm.width, sizeCm.height));
  const overlap = uniform(overlapCm);
  const cm = uv().sub(0.5).mul(size);
  const inner = size.mul(0.5).sub(overlap);
  const fromTop = inner.y.sub(cm.y);
  const fromBottom = cm.y.add(inner.y);
  const fromSide = inner.x.sub(abs(cm.x));
  const lipShade = float(1)
    .sub(
      float(1)
        .sub(smoothstep(0, 1.8, fromTop))
        .mul(0.75),
    )
    .mul(
      float(1).sub(
        float(1)
          .sub(smoothstep(0, 0.5, fromSide))
          .mul(0.5),
      ),
    )
    .mul(
      float(1).sub(
        float(1)
          .sub(smoothstep(0, 0.3, fromBottom))
          .mul(0.25),
      ),
    );
  // ニスの粗さのむら（塗りの厚みの差）
  const roughness = float(0.42).add(
    mx_noise_float(vec3(cm.mul(0.15), 2.7)).mul(0.08),
  );
  const lit = litSurface({
    irradiance: spotIrradiance(spot).mul(lipShade),
    lightDir: spotDirection(spot),
    albedo,
    roughness,
    specularScale: float(0.6),
  });
  return {
    // 本物のスポットで照らす絵（目が動く作品の枠）でも、額縁の内側の縁の影は細く、
    // 影の描画では解像度が足りないので、色にも弱く掛ける
    colorNode: albedo.mul(mix(float(1), lipShade, 0.7)),
    roughnessNode: roughness,
    emissiveNode: lit,
    mapNode,
  };
}
