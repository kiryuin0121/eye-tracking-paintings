"use client";

import { useDebugStore } from "@/stores/debug";
import { useViewerStore } from "@/stores/viewer";

const EYE_LABELS = ["左の目（画像の左）", "右の目（画像の右）"];

// 確認用の表示（?debug）。描画の方式、fps、見ている人の位置（cm）、目ごとの角度と虹彩のずれ
export default function DebugHud() {
  const { backend, fps, textures, eyes } = useDebugStore();
  const { source, present, position } = useViewerStore();
  const round = (value: number) => value.toFixed(1);

  return (
    <div className="pointer-events-none fixed top-2 left-2 rounded bg-black/60 px-2 py-1 font-mono text-white text-xs leading-5">
      <div>
        {backend} / {fps} fps / textures {textures}
      </div>
      <div>
        {source} {present ? "●" : "○"} x {round(position.x)} y{" "}
        {round(position.y)} z {round(position.z)} cm
      </div>
      {eyes.map((eye, i) => (
        <div key={EYE_LABELS[i]}>
          {EYE_LABELS[i]}: 角度 横 {round(eye.yawDeg)}° 縦 {round(eye.pitchDeg)}
          ° / ずれ {round(eye.wantedX)} → {round(eye.appliedX)} px
          {Math.abs(eye.wantedX - eye.appliedX) > 0.5 ? "（上限）" : ""}
        </div>
      ))}
    </div>
  );
}
