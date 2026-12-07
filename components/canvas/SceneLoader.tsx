"use client";

import dynamic from "next/dynamic";

// ssr: false は Client Component の中でしか使えない
const Scene = dynamic(() => import("./Scene"), { ssr: false });

export default function SceneLoader() {
  return <Scene />;
}
