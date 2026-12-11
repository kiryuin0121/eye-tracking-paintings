"use client";

import { diag } from "@/lib/diag";
import {
  startCameraInput,
  startPointerInput,
} from "@/lib/tracking/inputController";
import { useExhibitStore } from "@/stores/exhibit";

// 展示室に入った直後に、操作方法を選ぶ（段階 6）。見た目は仮（後でユーザーが作る）。
// 選んだ瞬間（ユーザーの操作の中）に、BGM の再生と、カメラの許可を求める
export default function EntryModal() {
  const ready = useExhibitStore((state) => state.ready);
  const entered = useExhibitStore((state) => state.entered);
  const enter = useExhibitStore((state) => state.enter);
  if (!ready || entered) return null;
  const touch =
    typeof window !== "undefined" &&
    window.matchMedia("(pointer: coarse)").matches;

  return (
    <div className="fixed inset-0 z-40 flex items-center justify-center bg-black/60 px-4">
      <div className="flex max-h-[90dvh] w-full max-w-sm flex-col gap-4 overflow-y-auto bg-[#10131c] p-6 text-white">
        <p className="text-sm">鑑賞のしかたを選んでください</p>
        <button
          type="button"
          className="cursor-pointer border border-white/50 px-4 py-3 text-left"
          onClick={() => {
            diag("モーダル: カメラで鑑賞する");
            enter();
            void startCameraInput();
          }}
        >
          カメラで鑑賞する
          <span className="mt-1 block text-white/60 text-xs">
            顔の位置を、絵の視線が追います。映像は端末の外に送られません
          </span>
        </button>
        <button
          type="button"
          className="cursor-pointer border border-white/50 px-4 py-3 text-left"
          onClick={() => {
            diag("モーダル: マウス・タッチで鑑賞する");
            enter();
            startPointerInput();
          }}
        >
          {touch ? "タッチで鑑賞する" : "マウスで鑑賞する"}
          <span className="mt-1 block text-white/60 text-xs">
            {touch
              ? "カメラを使わずに鑑賞します"
              : "マウスの位置を、絵の視線が追います"}
          </span>
        </button>
      </div>
    </div>
  );
}
