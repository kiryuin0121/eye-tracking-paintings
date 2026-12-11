import { diag } from "@/lib/diag";
import { useViewerStore } from "@/stores/viewer";
import { FaceTracker } from "./faceTracker";
import { defaultAssumptions } from "./units";

// 見ている人の入力の切り替え（段階 6）。入口のモーダルと、画面の左下の切り替えボタンから呼ぶ。
// カメラの許可は、ボタンを押した瞬間（ユーザーの操作の中）でしか求められないので、
// どちらの関数もクリックの処理の中から直接呼ぶこと

let video: HTMLVideoElement | null = null;
let tracker: FaceTracker | null = null;

// 映像を受ける video 要素（ViewerInput が置く）
export function registerVideo(element: HTMLVideoElement | null) {
  video = element;
}

function stopCamera() {
  tracker?.stop();
  tracker = null;
}

// マウス（PC）・タッチ（スマホ）で鑑賞する
export function startPointerInput() {
  stopCamera();
  useViewerStore
    .getState()
    .set({ source: "mouse", present: false, message: null });
}

// 確認用（?fakecam）: カメラの代わりに、モナリザの顔のまわりを切り出した画像を推論にかける。
// カメラの許可なしで、推論と描画の負荷を確かめるために使う
async function fakeCameraSource(): Promise<HTMLCanvasElement | null> {
  if (!new URLSearchParams(window.location.search).has("fakecam")) return null;
  const image = new Image();
  image.src = "/paintings/mona-lisa/base.webp";
  await image.decode();
  const canvas = document.createElement("canvas");
  canvas.width = 640;
  canvas.height = 480;
  const w = image.width;
  const h = image.height;
  const context = canvas.getContext("2d");
  // 顔が 4 秒かけて左右に行き来する（予測と追従を確かめるため）
  const draw = (now: number) => {
    const shift = Math.sin((now / 4000) * Math.PI * 2) * w * 0.08;
    context?.drawImage(
      image,
      w * 0.2 + shift,
      h * 0.08,
      w * 0.6,
      w * 0.45,
      0,
      0,
      640,
      480,
    );
    requestAnimationFrame(draw);
  };
  requestAnimationFrame(draw);
  return canvas;
}

// カメラで鑑賞する。使えなければマウス・タッチに切り替える
export async function startCameraInput() {
  const set = useViewerStore.getState().set;
  diag(
    `カメラの開始: video ${video ? "あり" : "無し"}、tracker ${tracker ? "動作中" : "無し"}`,
  );
  if (!video) return;
  if (tracker) return;
  set({ starting: true, message: null });
  const next = new FaceTracker(
    video,
    () => useViewerStore.getState().assumptions ?? defaultAssumptions(),
    (viewer, fresh) => {
      if (!viewer) {
        set({ present: false });
        return;
      }
      // 予測で埋めた値（fresh = false）は位置だけを更新する
      if (!fresh) {
        set({ position: viewer.position, parts: viewer.parts });
        return;
      }
      set({
        present: true,
        lastSeenAt: performance.now(),
        position: viewer.position,
        parts: viewer.parts,
        looking: viewer.looking,
        gazeHit: viewer.gazeHit,
        trackedFrames: useViewerStore.getState().trackedFrames + 1,
      });
    },
    await fakeCameraSource(),
  );
  try {
    await next.start();
    tracker = next;
    set({ source: "camera", starting: false });
    diag("カメラの開始: 完了");
  } catch (error) {
    diag(`カメラの開始: 失敗 ${(error as Error).message}`);
    next.stop();
    set({
      source: "mouse",
      starting: false,
      message: `カメラを使えなかったため、${
        window.matchMedia("(pointer: coarse)").matches ? "タッチ" : "マウス"
      }で鑑賞します（${(error as Error).message}）`,
    });
  }
}
