"use client";

import { useTexture } from "@react-three/drei";
import { useEffect, useMemo } from "react";
import {
  DoubleSide,
  MeshStandardNodeMaterial,
  SRGBColorSpace,
} from "three/webgpu";
import type { Hanging } from "@/lib/galleryRoom";
import {
  buildFrameGeometry,
  FRAME_OVERLAP_CM,
  frameOuterSize,
  MOULDINGS,
  mouldingRebateZ,
} from "@/lib/moulding";
import type { RailFrameMeta } from "@/lib/railFrames";
import { hungCanvasNodes, hungFrameNodes } from "@/shaders/hungPicture";
import type { SpotUniforms } from "@/shaders/virtualLight";
import RailFrame from "./RailFrame";

// 展示室に掛けた、目の動かない絵（ダミーと、目が動く前の作品の枠）。額縁は断面を一周させた軽い形。
// 置く位置は親（壁の座標系、額縁の裏が z = 0）で決める。光は焼き込みのスポットライトから受ける
export default function HungPicture({
  hanging,
  spot,
  castShadow = false,
  rail = null,
}: {
  hanging: Hanging;
  spot: SpotUniforms;
  castShadow?: boolean;
  // 彫刻の額縁（目が動く作品の枠）。あれば断面の額縁の代わりに使う
  rail?: RailFrameMeta | null;
}) {
  if (!hanging.image || !hanging.frame) {
    throw new Error(`${hanging.id} は画像と額縁がありません`);
  }
  const style = MOULDINGS[hanging.frame];
  // 絵が額縁の見える縁の下に入り込む幅
  const overlap = rail
    ? (hanging.sizeCm.width - rail.sightCm.width) / 2
    : FRAME_OVERLAP_CM;
  const map = useTexture(hanging.image, (texture) => {
    texture.colorSpace = SRGBColorSpace;
    texture.anisotropy = 4;
  });

  const geometry = useMemo(
    () => buildFrameGeometry(frameOuterSize(hanging.sizeCm, style), style),
    [hanging.sizeCm, style],
  );
  useEffect(() => () => geometry.dispose(), [geometry]);

  const materials = useMemo(() => {
    const frameNodes = hungFrameNodes(style, spot);
    const frame = new MeshStandardNodeMaterial({ side: DoubleSide });
    frame.colorNode = frameNodes.colorNode;
    frame.metalnessNode = frameNodes.metalnessNode;
    frame.roughnessNode = frameNodes.roughnessNode;
    if (frameNodes.normalNode) frame.normalNode = frameNodes.normalNode;
    if (frameNodes.aoNode) frame.aoNode = frameNodes.aoNode;
    frame.emissiveNode = frameNodes.emissiveNode;

    const canvasNodes = hungCanvasNodes(map, hanging.sizeCm, overlap, spot);
    const canvas = new MeshStandardNodeMaterial();
    canvas.colorNode = canvasNodes.colorNode;
    canvas.roughnessNode = canvasNodes.roughnessNode;
    canvas.emissiveNode = canvasNodes.emissiveNode;
    return { frame, canvas };
  }, [style, spot, map, hanging.sizeCm, overlap]);
  useEffect(
    () => () => {
      materials.frame.dispose();
      materials.canvas.dispose();
    },
    [materials],
  );

  // 絵は額縁の見える縁の少し奥（額縁の裏から、断面の最後の点の高さ）
  const canvasZ = mouldingRebateZ(style) - 0.15;

  if (rail) {
    // 彫刻の額縁の座標は絵の面が z = 0。額縁の裏が親の原点に来るようにずらす
    return (
      <group position={[0, 0, -rail.backZ]}>
        <RailFrame meta={rail} spot={spot} />
        <mesh material={materials.canvas} receiveShadow={castShadow}>
          <planeGeometry args={[hanging.sizeCm.width, hanging.sizeCm.height]} />
        </mesh>
      </group>
    );
  }

  return (
    <group>
      <mesh
        geometry={geometry}
        material={materials.frame}
        castShadow={castShadow}
        receiveShadow={castShadow}
      />
      <mesh
        position={[0, 0, canvasZ]}
        material={materials.canvas}
        receiveShadow={castShadow}
      >
        <planeGeometry args={[hanging.sizeCm.width, hanging.sizeCm.height]} />
      </mesh>
    </group>
  );
}
