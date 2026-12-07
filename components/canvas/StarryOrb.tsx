"use client";

import { useFrame } from "@react-three/fiber";
import { useMemo, useRef } from "react";
import type { Mesh } from "three/webgpu";
import { starryNightColor } from "@/shaders/starryNight";

// TSL のデモ用の球
export default function StarryOrb() {
  const meshRef = useRef<Mesh>(null);
  const colorNode = useMemo(() => starryNightColor(), []);

  useFrame((_, delta) => {
    if (meshRef.current) meshRef.current.rotation.y += delta * 0.15;
  });

  return (
    <mesh ref={meshRef}>
      <sphereGeometry args={[2, 128, 128]} />
      <meshBasicNodeMaterial colorNode={colorNode} />
    </mesh>
  );
}
