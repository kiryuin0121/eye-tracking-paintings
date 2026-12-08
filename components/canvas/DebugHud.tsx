"use client";

import { useDebugStore } from "@/stores/debug";

// 確認用の表示（?debug）。スマホ実機で描画の方式と fps を見るため
export default function DebugHud() {
  const { backend, fps, textures } = useDebugStore();

  return (
    <div className="pointer-events-none fixed top-2 left-2 rounded bg-black/60 px-2 py-1 font-mono text-white text-xs">
      {backend} / {fps} fps / textures {textures}
    </div>
  );
}
