/// <reference lib="webworker" />
// 顔のランドマークの推論を、描画とは別のスレッドで動かす（段階 6）。
// メインのスレッドで動かすと、推論 1 回（PC で約 40ms）の間、展示室の描画が止まり、fps が半分になっていた。
// やりとり: init（準備）→ ready / failed。frame（映像の 1 コマ。ImageBitmap を移す）→ result（478 点の x, y）
import { FaceLandmarker, FilesetResolver } from "@mediapipe/tasks-vision";

const scope = self as unknown as DedicatedWorkerGlobalScope & {
  import?: (url: string) => Promise<unknown>;
};
// MediaPipe はモジュールの Worker では importScripts が使えないので self.import で wasm の読み込み口を読む。
// バンドラーに書き換えられないように、そのままの import にする
scope.import = (url: string) => import(/* webpackIgnore: true */ url);

let landmarker: FaceLandmarker | null = null;

type InitMessage = {
  type: "init";
  delegate?: "GPU" | "CPU";
  wasmBase: string;
  modelPath: string;
};
type FrameMessage = { type: "frame"; bitmap: ImageBitmap; timeMs: number };

scope.onmessage = async (event: MessageEvent<InitMessage | FrameMessage>) => {
  const message = event.data;
  if (message.type === "init") {
    try {
      const fileset = await FilesetResolver.forVisionTasks(message.wasmBase);
      const options = (delegate: "GPU" | "CPU") => ({
        baseOptions: { modelAssetPath: message.modelPath, delegate },
        runningMode: "VIDEO" as const,
        numFaces: 1,
        canvas: new OffscreenCanvas(1, 1),
      });
      // 指定の場所で作れなければ、もう一方で作る
      const first = message.delegate ?? "CPU";
      const second = first === "GPU" ? "CPU" : "GPU";
      let delegate: "GPU" | "CPU" = first;
      try {
        landmarker = await FaceLandmarker.createFromOptions(
          fileset,
          options(first),
        );
      } catch {
        delegate = second;
        landmarker = await FaceLandmarker.createFromOptions(
          fileset,
          options(second),
        );
      }
      scope.postMessage({ type: "ready", delegate });
    } catch (error) {
      scope.postMessage({ type: "failed", message: (error as Error).message });
    }
    return;
  }

  const { bitmap, timeMs } = message;
  if (!landmarker) {
    bitmap.close();
    return;
  }
  const t0 = performance.now();
  const result = landmarker.detectForVideo(bitmap, timeMs);
  const inferMs = performance.now() - t0;
  const width = bitmap.width;
  const height = bitmap.height;
  bitmap.close();
  const face = result.faceLandmarks[0];
  if (!face) {
    scope.postMessage({ type: "result", points: null, width, height, inferMs });
    return;
  }
  const points = new Float32Array(face.length * 2);
  for (let i = 0; i < face.length; i++) {
    points[i * 2] = face[i].x;
    points[i * 2 + 1] = face[i].y;
  }
  scope.postMessage({ type: "result", points, width, height, inferMs }, [
    points.buffer,
  ]);
};
