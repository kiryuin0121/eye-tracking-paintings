// カメラの位置。絵の中心を中心とした角度（度）と距離（cm）
export type CameraOrbit = {
  azimuthDeg: number;
  elevationDeg: number;
  distanceCm: number | null;
  // カメラが見る点（cm、絵の中心が原点）。?look=x,y で指定。額縁の角などを撮るとき用
  lookAtCm: [number, number] | null;
};

// 視線の固定（?gaze=x,y）。x, y は -1〜1 で、動ける範囲の端から端。?gaze=painted は描かれた位置
export type FixedGaze = { x: number; y: number } | "painted";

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
  // 視線を固定する（?gaze=-1,0 で左の端、?gaze=painted で描かれた位置）。まばたきも止める
  gaze: FixedGaze | null;
  // 空間の案（?gallery=a）
  gallery: string | null;
  // カメラを引いて、台座と壁紙まで見せる（?wide）。参考画像との比較用
  wide: boolean;
  // カメラの位置を固定する（?cam=横の角度,縦の角度,距離。距離は省略可）
  cam: CameraOrbit | null;
  // 操作パネルとボタンを隠す（?clean）。批評用の撮影に使う
  clean: boolean;
  // 額縁の金箔のマスクを白黒で表示する（?goldMask）。確認用
  goldMask: boolean;
};

function readOrbit(query: URLSearchParams): CameraOrbit | null {
  const raw = query.get("cam");
  if (!raw) return null;
  const [az, el, dist] = raw.split(",").map(Number);
  if (!Number.isFinite(az) || !Number.isFinite(el)) return null;
  const look = (query.get("look") ?? "").split(",").map(Number);
  return {
    azimuthDeg: az,
    elevationDeg: el,
    distanceCm: Number.isFinite(dist) ? dist : null,
    lookAtCm:
      look.length === 2 && look.every(Number.isFinite)
        ? [look[0], look[1]]
        : null,
  };
}

function readGaze(query: URLSearchParams): FixedGaze | null {
  const raw = query.get("gaze");
  if (!raw) return null;
  if (raw === "painted") return "painted";
  const [x, y] = raw.split(",").map(Number);
  if (!Number.isFinite(x)) return null;
  return { x, y: Number.isFinite(y) ? y : 0 };
}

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
    gaze: readGaze(query),
    gallery: query.get("gallery"),
    wide: query.has("wide"),
    cam: readOrbit(query),
    clean: query.has("clean"),
    goldMask: query.has("goldMask"),
  };
}
