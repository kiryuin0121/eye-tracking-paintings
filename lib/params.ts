// URL の引数で表示の状態を固定する。見た目の批評で、毎回同じ画面を撮るために使う
// 段階が進むたびに、見ている人の位置（viewer）や視線（gaze）などを足していく
export type Params = {
  // 表示する絵の id（例: ?painting=mona-lisa）
  painting: string | null;
  // WebGPU があっても WebGL2 で描く（?webgl）
  forceWebGL: boolean;
  // 描画の方式と fps を画面の隅に出す（?debug）
  debug: boolean;
  // まぶたの開き具合を固定する（?lid=0.5。1 = 開いている、0 = 閉じている）
  lid: number | null;
};

function readNumber(query: URLSearchParams, key: string): number | null {
  const raw = query.get(key);
  if (raw === null) return null;
  const value = Number(raw);
  return Number.isFinite(value) ? value : null;
}

export function readParams(): Params {
  const query = new URLSearchParams(window.location.search);
  return {
    painting: query.get("painting"),
    forceWebGL: query.has("webgl"),
    debug: query.has("debug"),
    lid: readNumber(query, "lid"),
  };
}
