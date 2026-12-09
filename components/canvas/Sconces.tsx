"use client";

import { useGLTF } from "@react-three/drei";
import { useMemo } from "react";
import {
  abs,
  color,
  float,
  positionLocal,
  smoothstep,
  texture,
  vec3,
} from "three/tsl";
import {
  Color,
  type Material,
  type Mesh,
  type MeshStandardMaterial,
  MeshStandardNodeMaterial,
  type Object3D,
} from "three/webgpu";
import { ROOM, wallToWorld, wallYaw } from "@/lib/galleryRoom";
import { type PlacedSconce, SCONCE_LIGHT_COLOR } from "@/lib/sconces";

// 壁付けの 2 灯のブラケット（Poly Haven Chandelier 01 の腕から組み立てたもの。tools/lighting/build_sconce.py）。
// 布の笠が内側の電球で暖かく透けて光る。壁に広がる光の扇は、壁紙のシェーダーに焼き込む（lib/sconces.ts）
const URL = "/models/sconce/sconce.glb";
// 笠の透けた光の明るさ
// 批評役 2 体の合意: 笠は額縁の金のハイライトを超えない程度に控え、明るさに縦の階調をつける
const SHADE_GLOW = 0.85;
// 笠の高さの半分（m、模型の単位）。中心（電球の高さ）が明るく、上下の縁は 0.45 倍
const SHADE_HALF_HEIGHT_M = 0.058;

export default function Sconces({ sconces }: { sconces: PlacedSconce[] }) {
  const { scene } = useGLTF(URL);
  const template = useMemo(() => {
    const root = scene.clone(true);
    root.traverse((o: Object3D) => {
      const mesh = o as Mesh;
      if (!mesh.isMesh) return;
      const mats = (
        Array.isArray(mesh.material) ? mesh.material : [mesh.material]
      ) as Material[];
      for (const m of mats) {
        const std = m as MeshStandardMaterial;
        if (std.name === "shade") {
          // 布の笠: 内側の電球の光が布を透ける。布の織り（色の画像）をそのまま光の濃淡に使い、
          // 電球の高さで明るく、上下の縁（布の折り返し）で暗くなる
          const shade = new MeshStandardNodeMaterial();
          shade.map = std.map;
          shade.normalMap = std.normalMap;
          shade.roughness = 0.9;
          shade.side = std.side;
          const edge = smoothstep(
            SHADE_HALF_HEIGHT_M * 0.3,
            SHADE_HALF_HEIGHT_M,
            abs(positionLocal.y),
          );
          const gradient = float(1.3).sub(edge.mul(0.85));
          const fabric = std.map ? texture(std.map).rgb : vec3(1, 1, 1);
          shade.emissiveNode = fabric
            .mul(color(SCONCE_LIGHT_COLOR))
            .mul(gradient)
            .mul(SHADE_GLOW);
          mesh.material = shade;
        } else if (std.name.startsWith("lamps")) {
          // 笠の中の電球（ほとんど見えない）
          std.emissive = new Color(SCONCE_LIGHT_COLOR);
          std.emissiveIntensity = 3;
        } else {
          // 真鍮はくすませ、艶を少し落とす（額縁の金より控えめに）。
          // 暗い部屋で黒い線に沈まないよう、色を少し持ち上げる（批評役の指摘）
          std.roughness = Math.max(std.roughness, 0.45);
          std.color = new Color(1.35, 1.25, 1.1);
        }
      }
    });
    return root;
  }, [scene]);

  return (
    <>
      {sconces.map((s) => {
        const position = wallToWorld(s.wall, s.wall.center, [
          s.along,
          s.height - ROOM.height / 2,
          0,
        ]);
        return (
          <primitive
            key={`${s.wall.id}-${Math.round(s.along)}`}
            object={template.clone(true)}
            position={position}
            rotation={[0, wallYaw(s.wall), 0]}
            scale={100}
          />
        );
      })}
    </>
  );
}

useGLTF.preload(URL);
