"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { diag } from "@/lib/diag";
import { useTourStore } from "@/lib/tour/runtime";
import { useExhibitStore } from "@/stores/exhibit";

// 次の作品へ・前の作品へ（段階 5b）。
// - PC: 画面の左右の端の矢印と、キーボードの ← →
// - スマホ: 指を速く払うと次へ（ゆっくり動かすのは頭を回す操作。StandingViewer）
// 矢印の見た目は仮（細い白の山形）。後でユーザーが作り直す。しばらく操作しないと消える

// 払う操作とみなす速さ（px/ms）、横の移動量（px）、指を触れていた時間の上限（ms）
const FLICK_SPEED = 0.6;
const FLICK_MIN_PX = 40;
const FLICK_MAX_MS = 350;
// 矢印を消すまでの時間（ms）
const IDLE_HIDE_MS = 3000;

export default function TourControls({
  hideArrows = false,
  requireEntry = true,
}: {
  hideArrows?: boolean;
  // 入場する（ローディング画面を閉じる）までは操作を受けない（裏で歩き出さないように）
  requireEntry?: boolean;
}) {
  const entered = useExhibitStore((state) => state.entered);
  const enabled = entered || !requireEntry;
  const requestTour = useTourStore((state) => state.request);
  const request = useCallback(
    (direction: 1 | -1) => {
      diag(
        `次へ・戻るの操作 ${direction}${enabled ? "" : "（入場前なので受けない）"}`,
      );
      if (enabled) requestTour(direction);
    },
    [enabled, requestTour],
  );
  const [visible, setVisible] = useState(true);
  const idleTimer = useRef<number | undefined>(undefined);

  useEffect(() => {
    const wake = () => {
      setVisible(true);
      window.clearTimeout(idleTimer.current);
      idleTimer.current = window.setTimeout(
        () => setVisible(false),
        IDLE_HIDE_MS,
      );
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.repeat) return;
      if (event.key === "ArrowRight") request(1);
      else if (event.key === "ArrowLeft") request(-1);
    };
    // 払う操作（指だけ）。1 本指で触れて、速く横へ動かして離したとき
    const touches = new Map<number, { x: number; y: number; at: number }>();
    let multi = false;
    const onDown = (event: PointerEvent) => {
      wake();
      if (event.pointerType !== "touch") return;
      touches.set(event.pointerId, {
        x: event.clientX,
        y: event.clientY,
        at: performance.now(),
      });
      if (touches.size > 1) multi = true;
    };
    const onUp = (event: PointerEvent) => {
      const start = touches.get(event.pointerId);
      touches.delete(event.pointerId);
      if (!start || event.pointerType !== "touch") return;
      const wasMulti = multi;
      if (touches.size === 0) multi = false;
      if (wasMulti) return;
      const dx = event.clientX - start.x;
      const dy = event.clientY - start.y;
      const ms = performance.now() - start.at;
      if (
        ms < FLICK_MAX_MS &&
        Math.abs(dx) > FLICK_MIN_PX &&
        Math.abs(dx) > Math.abs(dy) * 1.5 &&
        Math.abs(dx) / Math.max(ms, 1) > FLICK_SPEED
      )
        // 左へ払う = 右へ進む（ページをめくる向き）
        request(dx < 0 ? 1 : -1);
    };
    wake();
    window.addEventListener("keydown", onKey);
    window.addEventListener("pointermove", wake);
    window.addEventListener("pointerdown", onDown);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onUp);
    return () => {
      window.clearTimeout(idleTimer.current);
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("pointermove", wake);
      window.removeEventListener("pointerdown", onDown);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
    };
  }, [request]);

  if (hideArrows) return null;
  const arrow = (direction: 1 | -1) => (
    <button
      type="button"
      aria-label={direction > 0 ? "次の作品へ" : "前の作品へ"}
      onClick={() => request(direction)}
      // 押したときに Canvas の頭を回す操作が始まらないように
      onPointerDown={(event) => event.stopPropagation()}
      className={`fixed top-1/2 z-10 -translate-y-1/2 p-4 text-4xl font-thin text-white/70 transition-opacity duration-700 hover:text-white ${
        direction > 0 ? "right-2" : "left-2"
      } ${visible ? "opacity-100" : "pointer-events-none opacity-0"}`}
    >
      {direction > 0 ? "›" : "‹"}
    </button>
  );
  return (
    <>
      {arrow(-1)}
      {arrow(1)}
    </>
  );
}
