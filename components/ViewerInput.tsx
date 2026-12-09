"use client";

import { useControls } from "leva";
import { useEffect, useMemo, useRef, useState } from "react";

// 知らせを出しておく時間（ms）
const MESSAGE_MS = 4000;

import { registerVideo } from "@/lib/tracking/inputController";
import { defaultAssumptions } from "@/lib/tracking/units";
import { useViewerStore } from "@/stores/viewer";

// 見ている人の位置の入力。カメラ（顔のトラッキング）か、マウス（PC）で代用する。スマホのタッチでは、画面の正面にいるものとする。
// 入力の切り替えは、入口のモーダルと左下のボタン（lib/tracking/inputController.ts）。
// ここは映像を受ける video 要素と、マウスからの位置の書き込み、知らせの表示を受け持つ
export default function ViewerInput({ debug }: { debug: boolean }) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const source = useViewerStore((state) => state.source);
  const message = useViewerStore((state) => state.message);
  const setViewer = useViewerStore((state) => state.set);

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

  // 知らせ（カメラを使えなかった、など）は画面の中央にしばらく出して、ゆっくり消す
  const [messageVisible, setMessageVisible] = useState(false);
  useEffect(() => {
    if (!message) return;
    setMessageVisible(true);
    const fade = window.setTimeout(() => setMessageVisible(false), MESSAGE_MS);
    const clear = window.setTimeout(
      () => setViewer({ message: null }),
      MESSAGE_MS + 800,
    );
    return () => {
      window.clearTimeout(fade);
      window.clearTimeout(clear);
    };
  }, [message, setViewer]);

  useEffect(() => {
    registerVideo(videoRef.current);
    return () => registerVideo(null);
  }, []);

  // マウス（PC）: マウスの位置を、画面の前 60cm にいる人の位置として扱う（目が追う目標だけ。視点は動かさない）。
  // スマホ: 画面の正面 60cm にいるものとする（指は頭を回す操作に使う。傾きで代用する案は 2026-12-10 にユーザーの判断で廃止）
  useEffect(() => {
    if (source !== "mouse") return;
    const write = (x: number, y: number) => {
      const position = { x, y, z: 60 };
      setViewer({
        present: true,
        looking: true,
        position,
        parts: {
          leftEye: { ...position, x: x - 3.2 },
          rightEye: { ...position, x: x + 3.2 },
          mouth: { ...position, y: y - 7 },
        },
      });
    };
    if (window.matchMedia("(pointer: coarse)").matches) {
      write(0, 0);
      return;
    }
    const onMove = (event: PointerEvent) => {
      const cm = useViewerStore.getState().assumptions?.cmPerCssPx ?? 0.025;
      write(
        (event.clientX - window.innerWidth / 2) * cm,
        -(event.clientY - window.innerHeight / 2) * cm,
      );
    };
    window.addEventListener("pointermove", onMove);
    return () => window.removeEventListener("pointermove", onMove);
  }, [source, setViewer]);

  return (
    <>
      <video
        ref={videoRef}
        className={
          debug && source === "camera"
            ? "fixed right-2 bottom-8 w-40 -scale-x-100 rounded opacity-80"
            : "pointer-events-none fixed h-px w-px opacity-0"
        }
        muted
        playsInline
      />
      {message && (
        <p
          className="pointer-events-none fixed inset-x-0 top-1/2 z-40 -translate-y-1/2 px-6 text-center text-sm text-white transition-opacity duration-700"
          style={{ opacity: messageVisible ? 1 : 0 }}
        >
          {message}
        </p>
      )}
    </>
  );
}
