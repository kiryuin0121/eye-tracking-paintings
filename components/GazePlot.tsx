"use client";

import { useViewerStore } from "@/stores/viewer";

// 確認用（?debug）: カメラで取れた値を画面の上に点で描く。
// - 視線の点（塗りつぶし）: 見ている人の視線が画面の面に当たる点。画面を見ている判定なら緑、見ていない判定なら赤
// - 頭の点（輪）: 見ている人の両目の中点を、画面の面へまっすぐ写した位置。画面の外なら端に寄せて描く
// 長さ（cm）を画面の px にするのは、仮定の値（cm / CSS px）を使う
export default function GazePlot() {
  const { source, present, position, gazeHit, looking, assumptions } =
    useViewerStore();
  if (source === "none" || !present) return null;
  const cm = assumptions?.cmPerCssPx ?? 0.025;
  const toPx = (p: { x: number; y: number }) => {
    const x = window.innerWidth / 2 + p.x / cm;
    const y = window.innerHeight / 2 - p.y / cm;
    return {
      x: Math.min(Math.max(x, 0), window.innerWidth),
      y: Math.min(Math.max(y, 0), window.innerHeight),
    };
  };
  const head = toPx(position);
  const gaze = gazeHit ? toPx(gazeHit) : null;
  const color = looking ? "#3ddc84" : "#ff4d4d";

  return (
    <div className="pointer-events-none fixed inset-0 z-50 font-mono text-[10px]">
      <div
        className="absolute h-6 w-6 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-white"
        style={{ left: head.x, top: head.y }}
      />
      <span
        className="absolute text-white"
        style={{ left: head.x + 14, top: head.y - 6 }}
      >
        頭 z {position.z.toFixed(0)}cm
      </span>
      {gaze && (
        <>
          <div
            className="absolute h-3 w-3 -translate-x-1/2 -translate-y-1/2 rounded-full"
            style={{ left: gaze.x, top: gaze.y, background: color }}
          />
          <span
            className="absolute"
            style={{ left: gaze.x + 10, top: gaze.y + 4, color }}
          >
            視線（{looking ? "見ている" : "見ていない"}）
          </span>
        </>
      )}
    </div>
  );
}
