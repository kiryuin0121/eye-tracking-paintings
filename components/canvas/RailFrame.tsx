"use client";

import { useGLTF } from "@react-three/drei";
import { useEffect, useMemo } from "react";
import { normalWorld } from "three/tsl";
import {
  DoubleSide,
  type Mesh,
  MeshStandardNodeMaterial,
  NoColorSpace,
  type Node,
  type Object3D,
  SRGBColorSpace,
} from "three/webgpu";
import { useDecodedTexture } from "@/lib/decodedTexture";
import { GREEN_MAN, type RailFrameMeta } from "@/lib/railFrames";
import {
  gildedMouldingNodes,
  regildedFrameNodes,
} from "@/shaders/regildedFrame";
import {
  litSurface,
  type SpotUniforms,
  spotDirection,
  spotIrradiance,
} from "@/shaders/virtualLight";

// 彫刻の 1 辺のスキャンから組み立てた額縁（tools/frames/build_rail_frame.py）。
// 長さの単位は cm、絵の面が z = 0。彫刻の帯（材質 carved）と、内側・外側の縁（材質 moulding）は金箔。
// 彫刻の帯の側面（材質 plain）は縁の下に隠れる
// 光は本物のスポットライトと、材質の中で計算する同じ光（spot。本物の灯が照らしていない分。lib/tour/stopLights.ts）の和
export default function RailFrame({
  meta,
  spot = null,
}: {
  meta: RailFrameMeta;
  spot?: SpotUniforms | null;
}) {
  const { scene } = useGLTF(meta.file);
  const [colorMap, normalMap, aoMap] = useDecodedTexture(
    [
      GREEN_MAN.textures.color,
      GREEN_MAN.textures.normal,
      GREEN_MAN.textures.ao,
    ],
    (textures) => {
      textures.forEach((texture, i) => {
        texture.flipY = false; // glTF の UV に合わせる
        texture.colorSpace = i === 0 ? SRGBColorSpace : NoColorSpace;
        texture.anisotropy = 8;
      });
    },
  );

  const materials = useMemo(() => {
    const nodes = regildedFrameNodes(
      { color: colorMap, normal: normalMap, ao: aoMap },
      GREEN_MAN.scanMedianLuminance,
    );
    // 両面を描く: スキャンの張り出しの裏には小さな穴があり、片面だと奥の暗がりが黒い線として透ける
    const carved = new MeshStandardNodeMaterial({ side: DoubleSide });
    carved.colorNode = nodes.colorNode;
    carved.metalnessNode = nodes.metalnessNode;
    carved.roughnessNode = nodes.roughnessNode;
    carved.normalNode = nodes.normalNode;
    carved.aoNode = nodes.aoNode;
    // 材質の中の光: 焼き込んだ凹凸の法線で受け、溝の奥（AO）には届きにくくする
    const virtual = (n: {
      colorNode: Node<"vec3">;
      metalnessNode: Node<"float">;
      roughnessNode: Node<"float">;
      aoNode: Node<"float">;
    }) =>
      spot
        ? litSurface({
            irradiance: spotIrradiance(spot, normalWorld).mul(n.aoNode),
            lightDir: spotDirection(spot),
            albedo: n.colorNode,
            metalness: n.metalnessNode,
            roughness: n.roughnessNode,
            normal: normalWorld,
          })
        : null;
    const carvedVirtual = virtual(nodes);
    carved.emissiveNode = carvedVirtual
      ? nodes.emissiveNode.add(carvedVirtual)
      : nodes.emissiveNode;

    // 側面と裏: 平らに削った木に金箔（くすんだ、艶の少ない金）
    const plain = new MeshStandardNodeMaterial({
      color: 0xa9803f,
      metalness: 0.85,
      roughness: 0.5,
      // 押し出して作った側面は、面の向きがそろっていないことがあるので両面を描く
      side: DoubleSide,
    });

    const mouldingNodes = gildedMouldingNodes();
    const moulding = new MeshStandardNodeMaterial();
    moulding.colorNode = mouldingNodes.colorNode;
    moulding.metalnessNode = mouldingNodes.metalnessNode;
    moulding.roughnessNode = mouldingNodes.roughnessNode;
    moulding.normalNode = mouldingNodes.normalNode;
    moulding.aoNode = mouldingNodes.aoNode;
    const mouldingVirtual = virtual(mouldingNodes);
    moulding.emissiveNode = mouldingVirtual
      ? mouldingNodes.emissiveNode.add(mouldingVirtual)
      : mouldingNodes.emissiveNode;
    return { carved, plain, moulding };
  }, [colorMap, normalMap, aoMap, spot]);
  useEffect(
    () => () => {
      materials.carved.dispose();
      materials.plain.dispose();
      materials.moulding.dispose();
    },
    [materials],
  );

  const frame = useMemo(() => {
    const clone = scene.clone(true);
    clone.traverse((object: Object3D) => {
      const mesh = object as Mesh;
      if (!mesh.isMesh) return;
      const name = (mesh.material as { name?: string }).name ?? "";
      mesh.material = name.startsWith("plain")
        ? materials.plain
        : name.startsWith("moulding")
          ? materials.moulding
          : materials.carved;
      mesh.castShadow = true;
      mesh.receiveShadow = true;
    });
    return clone;
  }, [scene, materials]);

  return <primitive object={frame} />;
}
