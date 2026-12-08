"use client";

import { useControls } from "leva";
import { useEffect, useMemo, useRef, useState } from "react";
import { FaceTracker } from "@/lib/tracking/faceTracker";
import { defaultAssumptions } from "@/lib/tracking/units";
import { useViewerStore } from "@/stores/viewer";

// 見ている人の位置の入力。カメラ（顔のトラッキング）か、マウスの位置で代用する。
// 入口の画面は段階 6 で作り込む。いまは試作用の最小限
export default function ViewerInput({
  debug,
  hideButtons = false,
}: {
  debug: boolean;
  hideButtons?: boolean;
}) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const trackerRef = useRef<FaceTracker | null>(null);
  const source = useViewerStore((state) => state.source);
  const message = useViewerStore((state) => state.message);
  const setViewer = useViewerStore((state) => state.set);
  const [starting, setStarting] = useState(false);

  // 画面とカメラの仮定の値。端末の種類ごとの既定値から始め、操作パネルで変えられる
  const defaults = useMemo(() => defaultAssumptions(), []);
  const assumptions = useControls("仮定の値", {
    cameraHFovDeg: {
      label: "カメラ画角°",
      value: defaults.cameraHFovDeg,
      min: 40,
      max: 100,
      step: 1,
    },
    cmPerCssPx: {
      label: "cm / CSS px",
      value: defaults.cmPerCssPx,
      min: 0.01,
      max: 0.04,
      step: 0.001,
    },
  });

  useEffect(() => {
    setViewer({ assumptions });
  }, [assumptions, setViewer]);

  useEffect(() => () => trackerRef.current?.stop(), []);

  // マウスの位置を、画面の前 60cm にいる人の位置として扱う
  useEffect(() => {
    if (source !== "mouse") return;
    const onMove = (event: PointerEvent) => {
      const cm = useViewerStore.getState().assumptions?.cmPerCssPx ?? 0.025;
      const x = (event.clientX - window.innerWidth / 2) * cm;
      const y = -(event.clientY - window.innerHeight / 2) * cm;
      const position = { x, y, z: 60 };
      setViewer({
        present: true,
        position,
        parts: {
          leftEye: { ...position, x: x - 3.2 },
          rightEye: { ...position, x: x + 3.2 },
          mouth: { ...position, y: y - 7 },
        },
      });
    };
    window.addEventListener("pointermove", onMove);
    return () => window.removeEventListener("pointermove", onMove);
  }, [source, setViewer]);

  const startCamera = async () => {
    const video = videoRef.current;
    if (!video) return;
    setStarting(true);
    const tracker = new FaceTracker(
      video,
      () => useViewerStore.getState().assumptions ?? defaultAssumptions(),
      (viewer) => {
        if (!viewer) {
          setViewer({ present: false });
          return;
        }
        setViewer({
          present: true,
          position: viewer.position,
          parts: viewer.parts,
          trackedFrames: useViewerStore.getState().trackedFrames + 1,
        });
      },
    );
    try {
      await tracker.start();
      trackerRef.current = tracker;
      setViewer({ source: "camera", message: null });
    } catch (error) {
      tracker.stop();
      setViewer({
        source: "mouse",
        message: `カメラを使えなかったため、マウスで代用します（${(error as Error).message}）`,
      });
    } finally {
      setStarting(false);
    }
  };

  return (
    <>
      <video
        ref={videoRef}
        className={
          debug && source === "camera"
            ? "fixed right-2 bottom-2 w-40 -scale-x-100 rounded opacity-80"
            : "pointer-events-none fixed h-px w-px opacity-0"
        }
        muted
        playsInline
      />
      {source === "none" && !hideButtons && (
        <div className="fixed inset-x-0 bottom-10 flex justify-center gap-3">
          <button
            type="button"
            className="rounded border border-white/40 bg-black/50 px-4 py-2 text-white disabled:opacity-50"
            onClick={startCamera}
            disabled={starting}
          >
            {starting ? "カメラを準備中…" : "カメラで鑑賞する"}
          </button>
          <button
            type="button"
            className="rounded border border-white/20 bg-black/30 px-4 py-2 text-white/80"
            onClick={() => setViewer({ source: "mouse" })}
          >
            マウスで試す
          </button>
        </div>
      )}
      {message && (
        <p className="fixed inset-x-0 bottom-2 text-center text-white/70 text-xs">
          {message}
        </p>
      )}
    </>
  );
}
