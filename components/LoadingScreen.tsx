"use client";

import { useProgress } from "@react-three/drei";
import { useEffect, useState } from "react";
import { useExhibitStore } from "@/stores/exhibit";

const FADE_MS = 1400;

// 入場の前の画面。見た目はユーザーが設計するので、背景と白い文字だけにしてある。
// 準備ができたら「入場する」を押してもらう。ブラウザは操作の後でないと音を鳴らせないので、BGM もこの操作で始まる。
// progress は素材の読み込みの割合（0〜100）。その後のシェーダーの準備が終わると ready になる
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

  return (
    <div
      className="fixed inset-0 z-50 flex flex-col items-center justify-center gap-6 bg-[#05070d] px-4 text-white"
      style={{
        backgroundImage:
          "radial-gradient(ellipse at 50% 42%, rgba(30,42,78,0.55) 0%, rgba(5,7,13,0) 62%)",
        opacity: entered ? 0 : 1,
        transition: `opacity ${FADE_MS}ms ease`,
        pointerEvents: entered ? "none" : "auto",
      }}
    >
      <h1>藝座美術館</h1>
      {ready ? (
        <button type="button" onClick={enter} className="cursor-pointer">
          入場する
        </button>
      ) : (
        <p>読み込み中 {Math.round(progress)}%</p>
      )}
    </div>
  );
}
