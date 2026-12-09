"use client";

import { trackerStats } from "@/lib/tracking/faceTracker";
import { useDebugStore } from "@/stores/debug";
import { useViewerStore } from "@/stores/viewer";

const EYE_LABELS = ["左の目（画像の左）", "右の目（画像の右）"];

// 確認用の表示（?debug）。描画の方式、fps、見ている人の位置（cm）、目ごとの角度と虹彩のずれ
const GAZE_STATE_LABELS: Record<string, string> = {
  observing: "観察中（顔をなぞる）",
  lookedAway: "目をそらされた（見続ける）",
  lost: "見失った（最後の所を見る）",
  rest: "安静（描かれた視線へ戻る）",
};

export default function DebugHud() {
  const { backend, fps, textures, eyes, gazeState } = useDebugStore();
  const { source, present, position, looking, gazeHit } = useViewerStore();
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
      {source === "camera" && (
        <div>
          推論 {trackerStats.delegate} / {trackerStats.rate} 回/秒 / 1 回{" "}
          {round(trackerStats.inferMs)} ms
        </div>
      )}
      <div>
        画面を{looking ? "見ている" : "見ていない"}
        {gazeHit
          ? `（視線の当たる点 x ${round(gazeHit.x)} y ${round(gazeHit.y)} cm）`
          : ""}
      </div>
      <div>絵の視線: {GAZE_STATE_LABELS[gazeState] ?? gazeState}</div>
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
