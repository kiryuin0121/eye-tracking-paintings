"use client";

import { useProgress } from "@react-three/drei";
import { useEffect, useState } from "react";
import { useExhibitStore } from "@/stores/exhibit";

const FADE_MS = 1400;

// 入場の前の画面。素材の読み込み（前半）と、シェーダーの準備（後半）の進み具合を細い線で示す。
// 準備ができたら「入場する」を押してもらう。ブラウザは操作の後でないと音を鳴らせないので、BGM もこの操作で始まる
export default function LoadingScreen() {
  const { progress } = useProgress();
  const ready = useExhibitStore((state) => state.ready);
  const entered = useExhibitStore((state) => state.entered);
  const enter = useExhibitStore((state) => state.enter);
  const [gone, setGone] = useState(false);

  useEffect(() => {
    if (!entered) return;
    const timer = window.setTimeout(() => setGone(true), FADE_MS);
    return () => window.clearTimeout(timer);
  }, [entered]);

  if (gone) return null;

  // 読み込みで 8 割、準備が終わって 10 割
  const shown = ready ? 100 : Math.min(progress, 100) * 0.8;

  return (
    <div
      className="fixed inset-0 z-50 flex flex-col items-center justify-center bg-[#05070d] px-4 text-[#d8c39a]"
      style={{
        backgroundImage:
          "radial-gradient(ellipse at 50% 42%, rgba(30,42,78,0.55) 0%, rgba(5,7,13,0) 62%)",
        opacity: entered ? 0 : 1,
        transition: `opacity ${FADE_MS}ms ease`,
        pointerEvents: entered ? "none" : "auto",
        fontFamily: '"Yu Mincho", "YuMincho", "Hiragino Mincho ProN", serif',
      }}
    >
      <p className="text-[11px] tracking-[0.5em] text-[#d8c39a]/60">
        GAZER&apos;S MUSEUM
      </p>
      <h1 className="mt-3 text-3xl tracking-[0.35em] text-[#e6d2a8] sm:text-4xl">
        藝座美術館
      </h1>

      <div className="mt-10 h-px w-44 bg-[#d8c39a]/15">
        <div
          className="h-px bg-[#d8c39a]/80"
          style={{ width: `${shown}%`, transition: "width 600ms ease" }}
        />
      </div>

      <div className="mt-6 flex h-16 flex-col items-center">
        {ready ? (
          <>
            <button
              type="button"
              onClick={enter}
              className="border border-[#d8c39a]/50 px-8 py-2 text-sm tracking-[0.4em] text-[#e6d2a8] transition-colors hover:border-[#d8c39a] hover:bg-[#d8c39a]/10"
            >
              入場する
            </button>
            <p className="mt-3 text-[10px] tracking-[0.2em] text-[#d8c39a]/45">
              音楽が流れます
            </p>
          </>
        ) : (
          <p className="text-[11px] tracking-[0.3em] text-[#d8c39a]/50">
            展示を準備しています
          </p>
        )}
      </div>
    </div>
  );
}
