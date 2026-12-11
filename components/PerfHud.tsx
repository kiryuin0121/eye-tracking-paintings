"use client";

import { useEffect, useState } from "react";
import { resolutionStats } from "./canvas/AdaptiveResolution";

// 読み込みの内訳（段階 8）。ReadyProbe の印（素材がそろった / コンパイルが終わった / 準備ができた）の秒と、
// 読んだ量（展開後の MB と、実際に回線で届いた MB）、描画のパイプラインの数
function loadSummary() {
  const at = (name: string) =>
    performance.getEntriesByName(`ready:${name}`)[0]?.startTime;
  const stable = at("stable");
  if (stable === undefined) return "読み込み中";
  const sec = (ms: number | undefined) =>
    ms === undefined ? "-" : (ms / 1000).toFixed(1);
  const resources = performance
    .getEntriesByType("resource")
    .filter((r) => r.startTime < stable) as PerformanceResourceTiming[];
  const mb = (bytes: number) => (bytes / 1024 / 1024).toFixed(1);
  const decoded = resources.reduce((sum, r) => sum + r.decodedBodySize, 0);
  const transfer = resources.reduce((sum, r) => sum + r.transferSize, 0);
  const pipelines = (
    window as unknown as {
      __gl?: { _pipelines?: { caches?: Map<unknown, unknown> } };
    }
  ).__gl?._pipelines?.caches?.size;
  return `素材 ${sec(at("assets"))}s ・ コンパイル ${sec(at("compiled"))}s ・ 準備 ${sec(stable)}s ・ ${mb(decoded)}MB（回線 ${mb(transfer)}MB）・ シェーダー ${pipelines ?? "-"}`;
}

// 計測の表示（?perf、段階 5c）。スマホで数値を読んでもらうため、画面の右上に大きめの文字で出す
export default function PerfHud() {
  const [text, setText] = useState("");
  const [load, setLoad] = useState("");
  useEffect(() => {
    const timer = window.setInterval(() => {
      const r = resolutionStats;
      const slowRate = r.walkFrames
        ? Math.round((r.walkSlow / r.walkFrames) * 100)
        : 0;
      setLoad(loadSummary());
      setText(
        `${(1000 / Math.max(r.frameMs, 1)).toFixed(0)}fps ${r.frameMs.toFixed(1)}ms ・ DPR ${r.dpr.toFixed(2)} ・ 歩行中の遅れ ${r.walkSlow}/${r.walkFrames}（${slowRate}%）`,
      );
    }, 250);
    return () => window.clearInterval(timer);
  }, []);
  return (
    <div className="pointer-events-none fixed top-14 right-2 z-50 rounded lg:top-1 bg-black/60 px-2 py-1 font-mono text-xs text-white">
      <div>{text}</div>
      <div>{load}</div>
    </div>
  );
}
