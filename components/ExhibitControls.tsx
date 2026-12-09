"use client";

import {
  startCameraInput,
  startPointerInput,
} from "@/lib/tracking/inputController";
import { useExhibitStore } from "@/stores/exhibit";
import { useViewerStore } from "@/stores/viewer";
import BgmPlayer from "./BgmPlayer";

// 画面の左下: 音楽のオン・オフと、操作方法の切り替え（段階 6。見た目は仮）
export default function ExhibitControls({ hidden }: { hidden: boolean }) {
  const entered = useExhibitStore((state) => state.entered);
  const source = useViewerStore((state) => state.source);
  const starting = useViewerStore((state) => state.starting);
  const touch =
    typeof window !== "undefined" &&
    window.matchMedia("(pointer: coarse)").matches;
  const pointerLabel = touch ? "タッチ" : "マウス";

  return (
    // スマホ: 文字を 12px・押せる高さを 44px にする。画面の下の端（ホームバー）を避ける
    <div
      className="fixed z-30 flex items-center gap-4 lg:gap-3"
      style={{
        left: "calc(env(safe-area-inset-left) + 0.5rem)",
        bottom: "calc(env(safe-area-inset-bottom) + 0.25rem)",
      }}
    >
      <BgmPlayer hideButton={hidden} />
      {entered && !hidden && (
        <button
          type="button"
          disabled={starting}
          onClick={() =>
            source === "camera" ? startPointerInput() : void startCameraInput()
          }
          aria-label="操作方法を切り替える"
          className="min-h-11 px-1 text-left text-white/50 text-xs hover:text-white/75 disabled:opacity-50 lg:min-h-0 lg:text-[10px] lg:text-white/40 lg:tracking-[0.2em]"
        >
          {starting
            ? "◉ カメラを準備中…"
            : source === "camera"
              ? `◉ カメラ（${pointerLabel}に切り替え）`
              : `◉ ${pointerLabel}（カメラに切り替え）`}
        </button>
      )}
    </div>
  );
}
