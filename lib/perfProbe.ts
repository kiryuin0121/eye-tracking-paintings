// 性能の測定用: ?perf で GPU の 1 フレームの時間を測り、window.__gpuMs に溜める（components/canvas/Scene.tsx の PerfProbe）
export const PERF_ON =
  typeof window !== "undefined" &&
  new URLSearchParams(window.location.search).has("perf");
