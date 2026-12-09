"use client";

import { useFrame, useThree } from "@react-three/fiber";
import { useEffect, useRef } from "react";
import { PERF_ON } from "@/lib/perfProbe";
import { tourRuntime } from "@/lib/tour/runtime";

// 歩いている間だけ、間に合わないときに描く細かさ（DPR）を下げる（段階 5c）。
// 速い端末では下げない（2026-12-10 のユーザーの判断: 遅いときだけ下げる）。止まったら少しずつ戻す。
// 止まっている間（絵を鑑賞している間）は下げない。主役の絵の細かさを保つ

// 下げる判断: 直近のフレームの時間（ならした値）がこれを超えたら（約 50fps を下回ったら）。
// ?perf のときは ?slowms= で変えられる（速い PC で、下げる動きを確かめる用）
const SLOW_MS =
  (PERF_ON &&
    Number(new URLSearchParams(window.location.search).get("slowms"))) ||
  20;
// 一度に下げる量と、下限
const STEP_DOWN = 0.15;
const MIN_DPR = 0.75;
// 下げた後、次に判断するまでの間（秒）。描画先を作り直した直後のフレームの乱れを見ないように
const COOLDOWN_S = 0.6;
// 止まってから戻し始めるまで（秒）と、戻す量・間隔（少しずつ戻して、切り替わりを目立たせない）
const RESTORE_DELAY_S = 0.3;
const STEP_UP = 0.05;
const STEP_UP_EVERY_S = 0.15;

// 計測の表示（?perf）が読む値
export const resolutionStats = {
  dpr: 0,
  frameMs: 0,
  // 最後に歩いた間の、間に合わなかったフレーム（25ms 超）の数と全体の数
  walkFrames: 0,
  walkSlow: 0,
};

export default function AdaptiveResolution({ maxDpr }: { maxDpr: number }) {
  const setDpr = useThree((state) => state.setDpr);
  const state = useRef({
    dpr: maxDpr,
    ema: 16.7,
    cooldown: 0,
    stoppedFor: 0,
    stepTimer: 0,
    wasWalking: false,
  });

  useEffect(() => {
    state.current.dpr = maxDpr;
    setDpr(maxDpr);
  }, [maxDpr, setDpr]);

  useFrame((_, delta) => {
    const s = state.current;
    const ms = delta * 1000;
    // 裏に回ったタブなどの大きな間隔は無視する
    if (ms < 250) s.ema += (ms - s.ema) * 0.1;
    s.cooldown = Math.max(0, s.cooldown - delta);
    resolutionStats.frameMs = s.ema;
    resolutionStats.dpr = s.dpr;

    const walking = tourRuntime.walking;
    if (walking && !s.wasWalking) {
      resolutionStats.walkFrames = 0;
      resolutionStats.walkSlow = 0;
    }
    s.wasWalking = walking;

    if (walking) {
      s.stoppedFor = 0;
      resolutionStats.walkFrames += 1;
      if (ms > 25) resolutionStats.walkSlow += 1;
      if (s.cooldown === 0 && s.ema > SLOW_MS && s.dpr > MIN_DPR) {
        s.dpr = Math.max(MIN_DPR, s.dpr - STEP_DOWN);
        setDpr(s.dpr);
        s.cooldown = COOLDOWN_S;
        s.ema = 16.7;
      }
      return;
    }

    s.stoppedFor += delta;
    if (s.dpr < maxDpr && s.stoppedFor > RESTORE_DELAY_S) {
      s.stepTimer += delta;
      if (s.stepTimer >= STEP_UP_EVERY_S) {
        s.stepTimer = 0;
        s.dpr = Math.min(maxDpr, s.dpr + STEP_UP);
        setDpr(s.dpr);
      }
    }
  });

  return null;
}
