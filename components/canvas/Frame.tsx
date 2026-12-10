"use client";

import { useGLTF } from "@react-three/drei";
import { useEffect, useMemo } from "react";
import { normalMap, vec2, vec3 } from "three/tsl";
import {
  type BufferGeometry,
  type Mesh,
  type MeshStandardMaterial,
  MeshStandardNodeMaterial,
  NoColorSpace,
} from "three/webgpu";
import { useDecodedTexture } from "@/lib/decodedTexture";
import {
  FANCY_FRAME_02,
  type FrameFit,
  stretchCoordinate,
} from "@/lib/frameFit";
import { gildedFrameNodes } from "@/shaders/gildedFrame";

const AO_URL =
  "/models/fancy-frame-02/textures/fancy_picture_frame_02_ao_2k.png";

// 額縁。絵の面（canvas）が z = 0、絵の中心が原点に来るように置く
export default function Frame({
  fit,
  showGoldMask = false,
}: {
  fit: FrameFit;
  // 金箔のマスクを白黒で表示する（?goldMask）。確認用
  showGoldMask?: boolean;
}) {
  const { scene } = useGLTF(FANCY_FRAME_02.url);
  const aoMap = useDecodedTexture(AO_URL, (texture) => {
    texture.colorSpace = NoColorSpace;
    texture.flipY = false; // glTF の UV に合わせる
  });

  const source = useMemo(() => {
    let found: Mesh | null = null;
    scene.traverse((object) => {
      if ((object as Mesh).isMesh && !found) found = object as Mesh;
    });
    if (!found) throw new Error("額縁のモデルにメッシュが見つからない");
    return found as Mesh;
  }, [scene]);

  const geometry = useMemo(() => {
    // 絵ごとに伸ばし方が違うので、形は複製してから頂点を動かす
    const geometry = (source.geometry as BufferGeometry).clone();
    const position = geometry.attributes.position;
    for (let i = 0; i < position.count; i++) {
      position.setX(
        i,
        stretchCoordinate(position.getX(i), FANCY_FRAME_02.plainX, fit.extraX),
      );
      position.setY(
        i,
        stretchCoordinate(
          position.getY(i) - FANCY_FRAME_02.canvas.centerY,
          FANCY_FRAME_02.plainY,
          fit.extraY,
        ),
      );
    }
    position.needsUpdate = true;
    geometry.computeBoundingBox();
    geometry.computeBoundingSphere();
    return geometry;
  }, [source, fit.extraX, fit.extraY]);
  useEffect(() => () => geometry.dispose(), [geometry]);

  // 金箔の素材（shaders/gildedFrame.ts）。スキャンの色・法線・粗さに、焼き込んだ暗がりを足す
  const material = useMemo(() => {
    const scan = source.material as MeshStandardMaterial;
    if (!scan.map || !scan.roughnessMap || !scan.normalMap) {
      throw new Error("額縁のスキャンの質感が見つからない");
    }
    const nodes = gildedFrameNodes({
      color: scan.map,
      roughness: scan.roughnessMap,
      normal: scan.normalMap,
      ao: aoMap,
    });
    const material = new MeshStandardNodeMaterial();
    // 法線は、平らな面の砂粒の凹凸を弱めたもの（shaders/gildedFrame.ts）。向きの倍率はスキャンのまま
    material.normalNode = normalMap(
      nodes.normalEncoded,
      vec2(scan.normalScale.x, scan.normalScale.y),
    );
    if (showGoldMask) {
      material.colorNode = vec3(nodes.goldMask);
      material.metalness = 0;
      material.roughness = 1;
      return material;
    }
    material.colorNode = nodes.colorNode;
    material.roughnessNode = nodes.roughnessNode;
    material.metalnessNode = nodes.metalnessNode;
    material.aoNode = nodes.aoNode;
    return material;
  }, [source, aoMap, showGoldMask]);
  useEffect(() => () => material.dispose(), [material]);

  return (
    <mesh
      geometry={geometry}
      material={material}
      scale={fit.scale}
      position={[0, 0, -FANCY_FRAME_02.canvas.z * fit.scale]}
      castShadow
      receiveShadow
    />
  );
}

// 先読みはしない。彫刻の額縁（Green Man）の無い絵でだけ使うので、要るときに読む（段階 8: 起動時の約 4.7MB の無駄）
