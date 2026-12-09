"use client";

import { useEffect, useState } from "react";
import { resolutionStats } from "./canvas/AdaptiveResolution";

// 計測の表示（?perf、段階 5c）。スマホで数値を読んでもらうため、画面の右上に大きめの文字で出す
export default function PerfHud() {
  const [text, setText] = useState("");
  useEffect(() => {
    const timer = window.setInterval(() => {
      const r = resolutionStats;
      const slowRate = r.walkFrames
        ? Math.round((r.walkSlow / r.walkFrames) * 100)
        : 0;
      setText(
        `${(1000 / Math.max(r.frameMs, 1)).toFixed(0)}fps ${r.frameMs.toFixed(1)}ms ・ DPR ${r.dpr.toFixed(2)} ・ 歩行中の遅れ ${r.walkSlow}/${r.walkFrames}（${slowRate}%）`,
      );
    }, 250);
    return () => window.clearInterval(timer);
  }, []);
  return (
    <div className="pointer-events-none fixed top-1 right-2 z-50 rounded bg-black/60 px-2 py-1 font-mono text-xs text-white">
      {text}
    </div>
  );
}
