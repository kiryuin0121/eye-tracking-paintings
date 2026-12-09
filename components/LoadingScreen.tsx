"use client";

import { useEffect, useState } from "react";
import { useExhibitStore } from "@/stores/exhibit";
import Credits from "./Credits";

const FADE_MS = 1400;

// 読み込み中の画面。見た目はユーザーが設計するので、背景と白い文字だけにしてある。
// 準備ができたら自動で消えて展示室を見せる（2026-12-10 のユーザーの判断: 数値の表示と「入場する」ボタンは要らない。
// 読み込みが終わったのに展示室へ入れない間は体験を損なう）。操作方法は、展示室に入った直後のモーダルで選ぶ
export default function LoadingScreen() {
  const ready = useExhibitStore((state) => state.ready);
  const [gone, setGone] = useState(false);

  useEffect(() => {
    if (!ready) return;
    const timer = window.setTimeout(() => setGone(true), FADE_MS);
    return () => window.clearTimeout(timer);
  }, [ready]);

  if (gone) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-[#05070d] text-white"
      style={{
        opacity: ready ? 0 : 1,
        transition: `opacity ${FADE_MS}ms ease`,
        pointerEvents: ready ? "none" : "auto",
      }}
    >
      <p>展示室の準備をしています・・・</p>
      <Credits />
    </div>
  );
}
