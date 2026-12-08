"use client";

import { useTexture } from "@react-three/drei";
import { useMemo } from "react";
import { SRGBColorSpace, type Texture } from "three/webgpu";
import type { Painting as PaintingData } from "@/lib/paintings";
import { paintingSurfaceColor } from "@/shaders/paintingSurface";

function prepareColorTexture(texture: Texture) {
  texture.colorSpace = SRGBColorSpace;
  // 斜めから見たときに、筆致やひび割れがぼやけないように
  texture.anisotropy = 8;
}

// 絵の板。大きさは実寸（cm）で、中心が原点
export default function Painting({ painting }: { painting: PaintingData }) {
  const [baseMap, eyeMap] = useTexture(
    [painting.base.file, painting.eyeRegion.file],
    (textures) => {
      for (const texture of textures) prepareColorTexture(texture);
    },
  );

  const colorNode = useMemo(
    () => paintingSurfaceColor(baseMap, eyeMap, painting.eyeRegion.rect),
    [baseMap, eyeMap, painting.eyeRegion.rect],
  );

  const { width, height } = painting.physicalSizeCm;

  return (
    <mesh>
      <planeGeometry args={[width, height]} />
      <meshBasicNodeMaterial colorNode={colorNode} />
    </mesh>
  );
}
