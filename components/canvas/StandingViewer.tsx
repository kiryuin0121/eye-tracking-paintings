"use client";

import { useFrame, useThree } from "@react-three/fiber";
import { useEffect, useLayoutEffect, useRef } from "react";
import * as THREE from "three/webgpu";
import { FLOOR_Y, VIEWER_EYE_HEIGHT_CM } from "@/lib/galleryRoom";

// 美術館で絵の前に立つ人の視点。
// - 目の高さは床から一定（背伸びやかがむ動きは段階 6 の頭の位置で足す）
// - ドラッグ: その場で頭を回す（左右・上下）
// - ホイール・ピンチ: 絵に向かって前後に歩く（目の高さは変わらない）
// 絵を中心に回り込むカメラ（OrbitControls）は、人の動きではないので使わない
//
// 動きの作り（2026-12-10 に作り直し）:
// - 範囲の外へは、引っぱるほど重くなるゴムの抵抗で少しだけ動く
// - 手を離すと、直前の勢いで少し流れてから止まる（慣性）。範囲の外なら、ばねで端へ戻る
// - ばねは臨界減衰（行き過ぎて揺れ戻らない）。戻り始めはゆっくり、端に近づくほど静かに止まる
// - 操作していない量は動かさない: 頭の向きの範囲は今の距離で、下がれる距離は今の頭の向きで決める
//   （逆にすると、頭を回したまま下がったとき、頭が勝手に正面へ戻る）

export type StandingView = {
  // 鑑賞する絵の中心（部屋の座標、cm）と、壁の向き（壁の法線の y 軸まわりの角度）
  center: [number, number, number];
  yaw: number;
  // 絵の中心から、壁の左右の端（部屋の角）までの距離（cm）。
  // 横の壁（部屋の角）が画面に入らないように、頭の向きと下がれる距離を絞るのに使う
  sideRoomCm?: [number, number];
};

// 動ける範囲（cm と度）。1 枚の絵を楽しむための範囲。
// 2026-12-09 のユーザーの判定: 左右 ±60° は広すぎた。±20° でも、引きで見ると横の壁が見えて部屋の狭さが目につく
// → 左右は「横の壁（部屋の角）が画面に入らない角度」までに、距離と画面の横幅から毎フレーム絞る
const LIMITS = {
  // 目元に寄れる距離 〜 一歩半下がる
  minDistance: 100,
  maxDistance: 320,
  // 頭を回せる範囲の上限（壁の正面からの角度）
  yawDeg: 20,
  pitchUpDeg: 12,
  pitchDownDeg: 10,
};
// 部屋の角を、画面の端からこの角度だけ外に置く
const CORNER_MARGIN_DEG = 2;

// 範囲の外へ動ける最大の量（ゴムの抵抗）
const RUBBER = { yawDeg: 5, pitchDeg: 4, distanceCm: 25 };

const ROTATE_DEG_PER_PX = 0.12;
// ホイール・ピンチで歩く量: 距離に掛ける割合（掛け算なので、近くでも遠くでも 1 目盛りで同じ割合だけ動く）。
// マウスのホイール 1 目盛り（約 100px）で約 10%
const WALK_PER_PX = 0.001;
// トラックパッドのピンチ（Ctrl 付きのホイールとして届く）は 1 回の量が小さいので感度を上げる
const PINCH_GAIN = 6;
// 1 回のイベントで動く量の上限（高速のホイールで飛ばないように）
const MAX_WHEEL_PX = 150;
const WHEEL_SETTLE_MS = 160; // ホイールが止まってから、慣性・端へ戻すまでの間

// 操作感（2026-12-10、ユーザーの「もっとぬるっと、慣性が効く操作感に」を受けて、3 段を触り比べて中を選んだ）
// 操作中に指へ追いつくばねの固さ（1 秒あたり。小さいほど重く、遅れて付いてくる）
const FOLLOW_OMEGA = 8;
// 手を離したあとの勢いの減り方（1 秒あたり。小さいほど長く流れる）
const FRICTION = 2.2;
const SNAP_OMEGA = 7; // 範囲の外から端へ戻る
const FRICTION_OUTSIDE = 22; // 範囲の外では強くブレーキ
// 指の速さを、直近この秒数でならす（離す直前の小さな揺れで向きが乱れないように）
const SPEED_SMOOTH_S = 0.1;
const STOP_SPEED = { yaw: 0.02, pitch: 0.02, distance: 4 }; // これより遅ければ止まったとみなす（rad/s、cm/s）

type Axis = "yaw" | "pitch" | "distance";
const AXES: Axis[] = ["yaw", "pitch", "distance"];
type Pose = Record<Axis, number>;

function rubber(value: number, min: number, max: number, reach: number) {
  const over = value > max ? value - max : value < min ? value - min : 0;
  if (over === 0) return value;
  const eased = reach * (1 - 1 / (1 + Math.abs(over) / reach));
  return (over > 0 ? max : min) + Math.sign(over) * eased;
}

// 臨界減衰のばねを dt 秒進める（厳密解。フレームの間隔が乱れても安定）
function springStep(
  x: number,
  v: number,
  target: number,
  omega: number,
  dt: number,
) {
  const d = x - target;
  const e = Math.exp(-omega * dt);
  const k = v + omega * d;
  return { x: target + (d + k * dt) * e, v: (v - omega * k * dt) * e };
}

export default function StandingViewer({
  view,
  distanceCm,
  head,
  pinned = false,
}: {
  view: StandingView;
  // 壁（絵の面）からの距離の初期値
  distanceCm: number;
  // 頭の向きの初期値（度。左右は右が正、上下は上が正）。省略すると絵の中心を見る
  head?: { yawDeg: number; pitchDeg: number } | null;
  // 批評用（?head= ?dist=）: 操作するまでは範囲の外でも端へ戻さない
  pinned?: boolean;
}) {
  const camera = useThree((state) => state.camera) as THREE.PerspectiveCamera;
  const dom = useThree((state) => state.gl.domElement);
  const eyeY = FLOOR_Y + VIEWER_EYE_HEIGHT_CM;

  // raw: 操作そのままの値（範囲の外も含む）。target: ゴムの抵抗をかけた目標。current/velocity: 画面に出す値とその速さ
  const raw = useRef<Pose>({ yaw: 0, pitch: 0, distance: distanceCm });
  const target = useRef<Pose>({ yaw: 0, pitch: 0, distance: distanceCm });
  const current = useRef<Pose>({ yaw: 0, pitch: 0, distance: distanceCm });
  const velocity = useRef<Pose>({ yaw: 0, pitch: 0, distance: 0 });
  // 手を離したあとの慣性の速さ（raw に足す）
  const fling = useRef<Pose>({ yaw: 0, pitch: 0, distance: 0 });
  const state = useRef({ pointers: 0, wheelAt: 0, pinned });

  // 頭の向きの範囲（今の距離で決める）と、下がれる距離（今の頭の向きで決める）。ラジアンと cm。内部の yaw は左が正
  const yawRange = (distance: number): [number, number] => {
    const deg = THREE.MathUtils.degToRad;
    const halfH = Math.atan(Math.tan(deg(camera.fov) / 2) * camera.aspect);
    const margin = deg(CORNER_MARGIN_DEG);
    const [leftRoom, rightRoom] = view.sideRoomCm ?? [
      Number.POSITIVE_INFINITY,
      Number.POSITIVE_INFINITY,
    ];
    const d = Math.max(distance, LIMITS.minDistance);
    const side = (room: number) =>
      THREE.MathUtils.clamp(
        Math.atan2(room, d) - halfH - margin,
        0,
        deg(LIMITS.yawDeg),
      );
    return [-side(rightRoom), side(leftRoom)];
  };
  const distanceRange = (yaw: number): [number, number] => {
    const deg = THREE.MathUtils.degToRad;
    const halfH = Math.atan(Math.tan(deg(camera.fov) / 2) * camera.aspect);
    const margin = deg(CORNER_MARGIN_DEG);
    const [leftRoom, rightRoom] = view.sideRoomCm ?? [
      Number.POSITIVE_INFINITY,
      Number.POSITIVE_INFINITY,
    ];
    // 左を向くと左の角が、右を向くと右の角が画面の端に近づく
    const reach = (room: number, toward: number) => {
      const angle = toward + halfH + margin;
      return angle >= Math.PI / 2
        ? Number.POSITIVE_INFINITY
        : room / Math.tan(angle);
    };
    const farthest = Math.min(
      reach(leftRoom, Math.max(yaw, 0)),
      reach(rightRoom, Math.max(-yaw, 0)),
    );
    return [
      LIMITS.minDistance,
      Math.max(LIMITS.minDistance, Math.min(LIMITS.maxDistance, farthest)),
    ];
  };
  const pitchRange = (): [number, number] => [
    -THREE.MathUtils.degToRad(LIMITS.pitchDownDeg),
    THREE.MathUtils.degToRad(LIMITS.pitchUpDeg),
  ];
  // 各軸の範囲（ほかの軸は今の画面の値で決める）
  const rangeOf = (axis: Axis, pose: Pose): [number, number] =>
    axis === "yaw"
      ? yawRange(pose.distance)
      : axis === "distance"
        ? // ゴムで範囲の外へ引っぱった頭の向きでは決めない（引っぱった分で前へ進んでしまう）
          distanceRange(
            THREE.MathUtils.clamp(pose.yaw, ...yawRange(pose.distance)),
          )
        : pitchRange();
  const reachOf = (axis: Axis) =>
    axis === "yaw"
      ? THREE.MathUtils.degToRad(RUBBER.yawDeg)
      : axis === "pitch"
        ? THREE.MathUtils.degToRad(RUBBER.pitchDeg)
        : RUBBER.distanceCm;
  const fns = useRef({ rangeOf, reachOf });
  fns.current = { rangeOf, reachOf };

  useLayoutEffect(() => {
    // 絵の中心を見る向き（目の高さと絵の中心の高さの差から、少し下を見る）
    const pitch = head
      ? THREE.MathUtils.degToRad(head.pitchDeg)
      : Math.atan2(view.center[1] - eyeY, distanceCm);
    // 内部の yaw は左が正（y 軸まわりの回転の向き）
    const yaw = head ? -THREE.MathUtils.degToRad(head.yawDeg) : 0;
    const pose = { yaw, pitch, distance: distanceCm };
    raw.current = { ...pose };
    target.current = { ...pose };
    current.current = { ...pose };
    velocity.current = { yaw: 0, pitch: 0, distance: 0 };
    fling.current = { yaw: 0, pitch: 0, distance: 0 };
    state.current.pinned = pinned;
  }, [view, distanceCm, head, eyeY, pinned]);

  useEffect(() => {
    const deg = THREE.MathUtils.degToRad;
    // 操作中: 目標は raw にゴムの抵抗をかけた値
    const applyRubber = (axes: Axis[]) => {
      const { rangeOf, reachOf } = fns.current;
      for (const axis of axes) {
        const [min, max] = rangeOf(axis, current.current);
        target.current[axis] = rubber(
          raw.current[axis],
          min,
          max,
          reachOf(axis),
        );
      }
    };
    // 操作を始めたとき: いま画面に出ている値から続ける（戻る途中・流れている途中でもつかめる）
    const grab = (axes: Axis[]) => {
      for (const axis of axes) {
        raw.current[axis] = current.current[axis];
        target.current[axis] = current.current[axis];
        fling.current[axis] = 0;
      }
      state.current.pinned = false;
    };

    const pointers = new Map<number, { x: number; y: number }>();
    let pinchStart: { gap: number; distance: number } | null = null;
    // 指の速さ（rad/s）。手を離したときの慣性に使う。直近の動きに重みを置いてならす
    const dragSpeed = { yaw: 0, pitch: 0, at: 0 };
    const gap = () => {
      const [a, b] = [...pointers.values()];
      return Math.hypot(a.x - b.x, a.y - b.y);
    };

    const onDown = (event: PointerEvent) => {
      dom.setPointerCapture(event.pointerId);
      if (pointers.size === 0) {
        grab(AXES);
        dragSpeed.yaw = 0;
        dragSpeed.pitch = 0;
        dragSpeed.at = performance.now();
      }
      pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
      state.current.pointers = pointers.size;
      if (pointers.size === 2)
        pinchStart = { gap: gap(), distance: raw.current.distance };
    };
    const onMove = (event: PointerEvent) => {
      const last = pointers.get(event.pointerId);
      if (!last) return;
      const dx = event.clientX - last.x;
      const dy = event.clientY - last.y;
      pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
      if (pointers.size === 2 && pinchStart) {
        // 指を広げると近づく（比で動くので、近くでも遠くでも同じ感触）
        raw.current.distance =
          (pinchStart.distance * pinchStart.gap) / Math.max(gap(), 1);
        applyRubber(["distance"]);
      } else if (pointers.size === 1) {
        // 画面をつかんで動かす向きに景色が動く（右へドラッグ → 左を向く）
        const k = deg(ROTATE_DEG_PER_PX);
        raw.current.yaw += dx * k;
        raw.current.pitch += dy * k;
        const now = performance.now();
        const dt = Math.max((now - dragSpeed.at) / 1000, 1 / 240);
        dragSpeed.at = now;
        const blend = Math.min(1, dt / SPEED_SMOOTH_S);
        dragSpeed.yaw += ((dx * k) / dt - dragSpeed.yaw) * blend;
        dragSpeed.pitch += ((dy * k) / dt - dragSpeed.pitch) * blend;
        applyRubber(["yaw", "pitch"]);
      }
    };
    const onUp = (event: PointerEvent) => {
      pointers.delete(event.pointerId);
      state.current.pointers = pointers.size;
      if (pointers.size < 2) pinchStart = null;
      if (pointers.size === 0) {
        // 離す直前に止めていたら、慣性は付けない
        const still = performance.now() - dragSpeed.at > 80;
        fling.current.yaw = still ? 0 : dragSpeed.yaw;
        fling.current.pitch = still ? 0 : dragSpeed.pitch;
      }
    };
    const onWheel = (event: WheelEvent) => {
      event.preventDefault();
      const now = performance.now();
      if (now - state.current.wheelAt > WHEEL_SETTLE_MS && pointers.size === 0)
        grab(["distance"]);
      state.current.wheelAt = now;
      // 行・ページ単位のホイールを px にそろえる
      const unit =
        event.deltaMode === 1
          ? 16
          : event.deltaMode === 2
            ? window.innerHeight
            : 1;
      const px = THREE.MathUtils.clamp(
        event.deltaY * unit,
        -MAX_WHEEL_PX,
        MAX_WHEEL_PX,
      );
      const gain = event.ctrlKey ? PINCH_GAIN : 1;
      raw.current.distance *= Math.exp(px * WALK_PER_PX * gain);
      applyRubber(["distance"]);
    };

    dom.style.touchAction = "none";
    dom.addEventListener("pointerdown", onDown);
    dom.addEventListener("pointermove", onMove);
    dom.addEventListener("pointerup", onUp);
    dom.addEventListener("pointercancel", onUp);
    dom.addEventListener("wheel", onWheel, { passive: false });
    return () => {
      dom.removeEventListener("pointerdown", onDown);
      dom.removeEventListener("pointermove", onMove);
      dom.removeEventListener("pointerup", onUp);
      dom.removeEventListener("pointercancel", onUp);
      dom.removeEventListener("wheel", onWheel);
    };
  }, [dom]);

  const forward = useRef(new THREE.Vector3());
  useFrame((_, frameDelta) => {
    const dt = Math.min(frameDelta, 0.1);
    const s = state.current;
    const dragging = s.pointers > 0;
    const wheeling = performance.now() - s.wheelAt <= WHEEL_SETTLE_MS;

    for (const axis of AXES) {
      const holding =
        axis === "distance" ? dragging || wheeling : s.pointers === 1;
      const [min, max] = rangeOf(axis, current.current);
      let omega = FOLLOW_OMEGA;
      if (!holding && !s.pinned) {
        const f = fling.current;
        const outside = raw.current[axis] < min || raw.current[axis] > max;
        if (Math.abs(f[axis]) > STOP_SPEED[axis]) {
          // 慣性で流れる（範囲の外では強くブレーキ）
          raw.current[axis] += f[axis] * dt;
          f[axis] *= Math.exp(-(outside ? FRICTION_OUTSIDE : FRICTION) * dt);
          target.current[axis] = rubber(
            raw.current[axis],
            min,
            max,
            reachOf(axis),
          );
        } else {
          // 止まったら、範囲の外の分をばねで端へ戻す（画面の横幅が変わって範囲が狭まったときも）
          f[axis] = 0;
          const clamped = THREE.MathUtils.clamp(target.current[axis], min, max);
          if (clamped !== target.current[axis]) {
            target.current[axis] = clamped;
            raw.current[axis] = clamped;
          }
          if (
            current.current[axis] < min - 1e-6 ||
            current.current[axis] > max + 1e-6
          )
            omega = SNAP_OMEGA;
        }
      }
      const next = springStep(
        current.current[axis],
        velocity.current[axis],
        target.current[axis],
        omega,
        dt,
      );
      current.current[axis] = next.x;
      velocity.current[axis] = next.v;
    }

    const c = current.current;
    // 壁の法線（手前向き）に沿って立つ。目の高さは一定
    const nx = Math.sin(view.yaw);
    const nz = Math.cos(view.yaw);
    camera.position.set(
      view.center[0] + nx * c.distance,
      eyeY,
      view.center[2] + nz * c.distance,
    );
    // 正面（壁を向く向き）から、頭の回転を足す
    const heading = view.yaw + Math.PI + c.yaw;
    forward.current.set(
      Math.sin(heading) * Math.cos(c.pitch),
      Math.sin(c.pitch),
      Math.cos(heading) * Math.cos(c.pitch),
    );
    camera.lookAt(camera.position.clone().add(forward.current));
  });

  return null;
}
