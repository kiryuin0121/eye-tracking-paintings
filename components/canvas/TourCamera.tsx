"use client";

import { useFrame, useThree } from "@react-three/fiber";
import { useLayoutEffect, useMemo, useRef } from "react";
import * as THREE from "three/webgpu";
import { diag } from "@/lib/diag";
import { FLOOR_Y, VIEWER_EYE_HEIGHT_CM } from "@/lib/galleryRoom";
import { buildDeparture, type Departure } from "@/lib/tour/departure";
import { buildTourPath } from "@/lib/tour/path";
import { tourRuntime, useTourStore } from "@/lib/tour/runtime";
import { PERIMETER, perimeterPoint, type TourStop } from "@/lib/tour/stops";
import StandingViewer from "./StandingViewer";

// 展示室を見て回る視点（段階 5b）。
// 止まっている間は「立つ人の視点」（StandingViewer）。次へ・戻るで、壁に沿った道筋を歩いて次の作品へ向かう。
// - 加速・減速のある歩き。止まる位置にぴったり止まる
// - 視線が体より先に次の作品へ向く（壁に沿った「見る点」を体より先に進める）。通り過ぎる絵に目をやりながら歩く
// - 毎回の揺らぎ（道筋の横のずれ、速さ、視線の先行）と、気づかない程度の揺れ
// - 移動中にもう一度「次へ」で止まらずその先へ。逆向きなら、その場で振り返って戻る

// 歩く速さ（cm/s）と、加速・減速の強さ（cm/s²）
const WALK_SPEED = 80;
const ACCEL = 45;
const DECEL = 35;
// 加速の変わり方をならす（1 秒あたり。急に踏み出さない）
const ACCEL_SMOOTH = 5;
// 毎回の揺らぎ: 速さ ±8%、道筋の横のずれ ±25cm、視線の先行 ±15%
const SPEED_JITTER = 0.08;
const LATERAL_CM = 25;
const LEAD_JITTER = 0.15;
// 見る点を、体の位置より先に進める長さ（壁に沿った周長の cm）。歩く速さに合わせて伸ばす
// （止まっている所から急に先を見ない。歩き出してから、次の作品の方へ目が先に向いていく）
const LOOK_LEAD_CM = 150;
const LOOK_LEAD_AT_REST = 0.25;
// 歩いている間、進む向きを視線に混ぜる割合（最大）
const HEADING_MIX = 0.3;
// 頭を回す速さ（臨界減衰のばね、1 秒あたり）
const HEAD_OMEGA = 3.2;
// 歩き出すとき、立っていた所（頭を回した・寄った・下がった所）から道筋へ合流するまでの距離（道筋の上の cm）。
// 時間で溶かすと、下がった位置から歩き出したとき、最初に絵へまっすぐ寄る動きになった（2026-12-10 のユーザーの指摘）。
// 距離で合流すると、立っていた所から斜めに次の作品へ向かう道筋になる。道筋から離れているほど長い距離で合流する。
// 合流は、立っていた所から道筋の先の点への曲線を一定の速さで歩く（lib/tour/departure.ts）。
// 途中で逆向きに戻るときだけ、残ったずれを歩いた距離で溶かす
const DEPART_BLEND_MIN_CM = 160;
const DEPART_BLEND_PER_OFFSET = 3;
// 合流する所は、次の作品までの残りのこの割合より手前
const DEPART_JOIN_MAX_FRACTION = 0.6;
// 揺れ: 上下（cm）と左右の傾き（度）、歩調（1 秒あたりの歩数）
const BOB_CM = 0.5;
const ROLL_DEG = 0.3;
const STEPS_PER_S = 1.8;
// 目が動き出す、次の作品までの残りの距離（cm）
const AWAKE_WITHIN_CM = 300;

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

const smoothstep = (e0: number, e1: number, x: number) => {
  const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0)));
  return t * t * (3 - 2 * t);
};

// 角度の差を -π〜π に
const wrapAngle = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));

export default function TourCamera({
  stops,
  initialStop,
  distanceCm,
  head,
  pinned,
}: {
  stops: TourStop[];
  initialStop: number;
  // 最初の作品でだけ使う、批評用の初期の距離と頭の向き（?dist= ?head=）
  distanceCm: number | null;
  head: { yawDeg: number; pitchDeg: number } | null;
  pinned: boolean;
}) {
  const camera = useThree((state) => state.camera) as THREE.PerspectiveCamera;
  const eyeY = FLOOR_Y + VIEWER_EYE_HEIGHT_CM;
  const path = useMemo(() => buildTourPath(stops), [stops]);
  const stopId = useTourStore((state) => state.stopId);
  const walking = useTourStore((state) => state.walking);
  const setUi = useTourStore((state) => state.set);
  const firstStop = useRef(true);

  const walk = useRef({
    s: 0,
    v: 0,
    a: 0,
    target: 0,
    speed: WALK_SPEED,
    lead: LOOK_LEAD_CM,
    // 作品と作品の間ごとの、道筋の横のずれ（cm）
    lateral: stops.map(() => 0),
    // 頭の向き（y 軸まわりと上下、ラジアン）とその速さ
    yaw: 0,
    pitch: 0,
    yawV: 0,
    pitchV: 0,
    // 歩き出したときの、道筋からのずれ
    departOffset: new THREE.Vector3(),
    departS: 0,
    departSpan: DEPART_BLEND_MIN_CM,
    // 止まっていた所から道筋へ合流する曲線（合流したら null）
    departure: null as Departure | null,
    // 歩き出したときの、目の高さからのずれ（近寄って身を乗り出した分。合流するまでに戻す）
    departY: 0,
    // 今のフレームで、ずれを残している割合
    blend: 0,
    time: 0,
    phase: 0,
  });

  useLayoutEffect(() => {
    tourRuntime.stopS = path.stopS;
    tourRuntime.length = path.length;
    tourRuntime.stopIds = stops.map((s) => s.id);
    tourRuntime.s = path.stopS[initialStop];
    tourRuntime.walking = false;
    tourRuntime.approaching = initialStop;
    tourRuntime.focus.set(...stops[initialStop].frame.center);
    walk.current.s = path.stopS[initialStop];
    walk.current.target = walk.current.s;
    setUi({ stopId: stops[initialStop].id, walking: false });
  }, [path, stops, initialStop, setUi]);

  // 弧長 s から見て、向き direction にある次の作品の位置（一周を超える分も含めた弧長）と、その作品の番号
  const nextStop = (s: number, direction: 1 | -1) => {
    const { stopS, length } = path;
    let best = { s: direction > 0 ? Infinity : -Infinity, index: 0 };
    const turns = Math.floor((s - stopS[0]) / length);
    for (let t = turns - 1; t <= turns + 2; t++)
      stopS.forEach((base, index) => {
        const at = base + t * length;
        if (
          direction > 0
            ? at > s + 0.5 && at < best.s
            : at < s - 0.5 && at > best.s
        )
          best = { s: at, index };
      });
    return best;
  };
  const stopIndexAt = (s: number) => {
    const { stopS, length } = path;
    const q = ((((s - stopS[0]) % length) + length) % length) + stopS[0];
    return stopS.findIndex((x) => Math.abs(x - q) < 1);
  };

  const scratch = useRef({
    point: new THREE.Vector3(),
    tangent: new THREE.Vector3(),
    look: new THREE.Vector3(),
    wall: new THREE.Vector3(),
    dir: new THREE.Vector3(),
  });

  // 見る点: 壁に沿った周長の座標 p の、絵の高さの点。作品の近くでは作品の中心へ寄せる
  const lookPointAt = (p: number, out: THREE.Vector3) => {
    const { x, z, normal } = perimeterPoint(p);
    out.set(x + normal[0], 0, z + normal[1]);
    for (const stop of stops) {
      // 周長の上の、作品までの距離（一周の継ぎ目をまたぐ）
      const d =
        (((p - stop.perimeter) % PERIMETER.length) + PERIMETER.length) %
        PERIMETER.length;
      const gap = Math.min(d, PERIMETER.length - d);
      const w = 1 - smoothstep(0, 120, gap);
      if (w > 0) {
        const c = stop.frame.center;
        const wall = perimeterPoint(stop.perimeter);
        out.x += (c[0] - (wall.x + wall.normal[0])) * w;
        out.y += c[1] * w;
        out.z += (c[2] - (wall.z + wall.normal[1])) * w;
      }
    }
    return out;
  };

  const depart = (target: number) => {
    const w = walk.current;
    const from = stopIndexAt(w.s);
    // 止まっていた所から歩き出すときだけ、揺らぎを選び直す
    if (!tourRuntime.walking && from >= 0) {
      const jitter = () => Math.random() * 2 - 1;
      w.speed = WALK_SPEED * (1 + jitter() * SPEED_JITTER);
      w.lead = LOOK_LEAD_CM * (1 + jitter() * LEAD_JITTER);
      const leg =
        target > w.s ? from : (from - 1 + stops.length) % stops.length;
      w.lateral[leg] = jitter() * LATERAL_CM;
      // 今の頭の向きと、道筋からのずれから始める
      const forward = camera.getWorldDirection(scratch.current.dir);
      w.yaw = Math.atan2(forward.x, forward.z);
      w.pitch = Math.asin(THREE.MathUtils.clamp(forward.y, -1, 1));
      w.yawV = 0;
      w.pitchV = 0;
      path.pointAt(w.s, scratch.current.point);
      const away = Math.hypot(
        camera.position.x - scratch.current.point.x,
        camera.position.z - scratch.current.point.z,
      );
      const span = Math.min(
        Math.max(DEPART_BLEND_MIN_CM, away * DEPART_BLEND_PER_OFFSET),
        Math.abs(target - w.s) * DEPART_JOIN_MAX_FRACTION,
      );
      w.departure = buildDeparture(
        path,
        new THREE.Vector3(camera.position.x, 0, camera.position.z),
        w.s,
        w.s + Math.sign(target - w.s) * span,
      );
      w.departOffset.set(0, 0, 0);
      w.departS = w.s;
      w.departSpan = 1;
      w.departY = camera.position.y - eyeY;
    } else if (
      w.departure &&
      Math.sign(target - w.s) !== Math.sign(w.departure.sJ - w.departure.s0)
    ) {
      // 合流の途中で逆向きに戻る: 今の位置の道筋からのずれを、歩いた距離で溶かす
      const dep = w.departure;
      w.departY *= 1 - smoothstep(0, 1, (w.s - dep.s0) / (dep.sJ - dep.s0));
      path.pointAt(w.s, scratch.current.point);
      w.departOffset.set(
        camera.position.x - scratch.current.point.x,
        0,
        camera.position.z - scratch.current.point.z,
      );
      w.departure = null;
      w.departS = w.s;
      w.departSpan = Math.max(
        DEPART_BLEND_MIN_CM,
        w.departOffset.length() * DEPART_BLEND_PER_OFFSET,
      );
    } else if (!w.departure) {
      // 歩いている途中で目標が変わった: 残っているずれを、今の位置から溶かし直す
      w.departOffset.multiplyScalar(w.blend);
      w.departY *= w.blend;
      w.departS = w.s;
    }
    // 着くまでに溶かしきる（着いたら立つ人の視点の初期の位置にちょうど一致させる）
    w.departSpan = Math.max(1, Math.min(w.departSpan, Math.abs(target - w.s)));
    w.target = target;
    tourRuntime.walking = true;
    setUi({ walking: true });
  };

  useFrame((_, frameDelta) => {
    const dt = Math.min(frameDelta, 0.1);
    const w = walk.current;
    w.time += dt;

    // 次へ・戻るの依頼
    const { requests } = useTourStore.getState();
    if (requests.length > 0) {
      diag(`次へ・戻るの要求を処理 ${requests.join(",")}`);
      useTourStore.setState({ requests: [] });
      for (const direction of requests) {
        const moving = tourRuntime.walking ? Math.sign(w.target - w.s) : 0;
        if (moving === 0 || moving === direction) {
          // 止まっているなら次の作品へ。同じ向きに歩いているなら、目標をさらに先の作品へ
          const from = moving === 0 ? w.s : w.target;
          depart(nextStop(from, direction as 1 | -1).s);
        } else {
          // 逆向き: いま歩いている区間の、後ろの作品へ戻る
          depart(nextStop(w.s, direction as 1 | -1).s);
        }
      }
    }

    if (!tourRuntime.walking) {
      tourRuntime.s = w.s;
      return;
    }

    // 歩く: 残りの距離から、減速して止まれる速さを上限にする
    const remaining = w.target - w.s;
    const direction = Math.sign(remaining);
    const desired =
      direction * Math.min(w.speed, Math.sqrt(2 * DECEL * Math.abs(remaining)));
    const command = THREE.MathUtils.clamp((desired - w.v) * 4, -ACCEL, ACCEL);
    w.a += (command - w.a) * (1 - Math.exp(-ACCEL_SMOOTH * dt));
    w.v += w.a * dt;
    // 合流の曲線の上は、曲線の長さで一定の速さに歩く（道筋の弧長の進みに直す）
    const dep = w.departure;
    const joinScale = dep ? Math.abs(dep.sJ - dep.s0) / dep.length : 1;
    w.s += w.v * dt * joinScale;
    // 行き過ぎたら、ちょうど止まる
    if (Math.sign(w.target - w.s) !== direction) {
      w.s = w.target;
      w.v = 0;
      w.a = 0;
    }
    tourRuntime.s = w.s;

    // 体の位置: 道筋 ＋ 区間ごとの横のずれ（両端で 0）＋ 歩き出しのずれ（溶かす）
    const { point, tangent, look, dir } = scratch.current;
    path.pointAt(w.s, point);
    path.tangentAt(w.s, tangent);
    const { stopS, length } = path;
    const local = ((((w.s - stopS[0]) % length) + length) % length) + stopS[0];
    let leg = stops.length - 1;
    for (let i = 0; i < stops.length; i++) if (stopS[i] <= local) leg = i;
    const legEnd = leg + 1 < stops.length ? stopS[leg + 1] : stopS[0] + length;
    const legFrac = (local - stopS[leg]) / (legEnd - stopS[leg]);
    const lateral = w.lateral[leg] * Math.sin(Math.PI * legFrac);
    // 合流の曲線の上: 曲線の点と向き（横のずれは作品の所で 0 なので、歩き出した所はちょうど立っていた所）
    // 目の高さのずれを戻す割合（合流の曲線の上は曲線の進みで、それ以外は道筋からのずれと同じ割合で）
    let keepY = 0;
    if (dep) {
      const u = (w.s - dep.s0) / (dep.sJ - dep.s0);
      keepY = 1 - smoothstep(0, 1, u);
      if (u >= 1 || u < 0) w.departure = null;
      else dep.at(w.s, point, tangent);
    }
    point.x += tangent.z * lateral;
    point.z -= tangent.x * lateral;
    const blend = 1 - smoothstep(0, w.departSpan, Math.abs(w.s - w.departS));
    w.blend = blend;
    if (!dep) keepY = blend;
    point.addScaledVector(w.departOffset, blend);

    // 揺れ（歩く速さに比例）
    const pace = Math.min(1, Math.abs(w.v) / WALK_SPEED);
    w.phase += Math.PI * 2 * STEPS_PER_S * pace * dt;
    camera.position.set(
      point.x,
      eyeY + Math.sin(w.phase) * BOB_CM * pace + w.departY * keepY,
      point.z,
    );

    // 見る点: 体より先に進める（目標の作品の先へは行かない）
    const here = path.perimeterAt(w.s);
    const goal = path.perimeterAt(w.target);
    const lead = w.lead * (LOOK_LEAD_AT_REST + (1 - LOOK_LEAD_AT_REST) * pace);
    const lookP =
      direction >= 0
        ? Math.min(here + lead, goal)
        : Math.max(here - lead, goal);
    lookPointAt(lookP, look);
    tourRuntime.focus.copy(look);
    dir.copy(look).sub(camera.position).normalize();
    // 歩いている間は、進む向きも少し混ぜる
    const headingMix =
      HEADING_MIX * pace * smoothstep(0, 200, Math.abs(w.target - w.s));
    if (headingMix > 0 && Math.abs(w.v) > 1) {
      const sign = Math.sign(w.v);
      dir.x += (tangent.x * sign - dir.x) * headingMix;
      dir.z += (tangent.z * sign - dir.z) * headingMix;
      dir.y *= 1 - headingMix;
      dir.normalize();
    }
    const wantYaw = Math.atan2(dir.x, dir.z);
    const wantPitch = Math.asin(THREE.MathUtils.clamp(dir.y, -1, 1));
    const yawNext = springStep(
      0,
      w.yawV,
      wrapAngle(wantYaw - w.yaw),
      HEAD_OMEGA,
      dt,
    );
    w.yaw = wrapAngle(w.yaw + yawNext.x);
    w.yawV = yawNext.v;
    const pitchNext = springStep(w.pitch, w.pitchV, wantPitch, HEAD_OMEGA, dt);
    w.pitch = pitchNext.x;
    w.pitchV = pitchNext.v;
    look.set(
      Math.sin(w.yaw) * Math.cos(w.pitch),
      Math.sin(w.pitch),
      Math.cos(w.yaw) * Math.cos(w.pitch),
    );
    camera.lookAt(look.add(camera.position));
    camera.rotateZ(
      THREE.MathUtils.degToRad(ROLL_DEG) * Math.sin(w.phase / 2) * pace,
    );

    // 次に着く作品と、目が動き出すか
    const ahead2 = nextStop(w.s - direction * 0.6, (direction || 1) as 1 | -1);
    tourRuntime.approaching =
      Math.abs(ahead2.s - w.s) < AWAKE_WITHIN_CM ? ahead2.index : -1;

    // 着いた: 止まって、頭の向きが落ち着いたら、立つ人の視点に渡す
    const settled =
      w.s === w.target &&
      Math.abs(wrapAngle(wantYaw - w.yaw)) < 0.003 &&
      Math.abs(wantPitch - w.pitch) < 0.003 &&
      Math.abs(w.yawV) + Math.abs(w.pitchV) < 0.01;
    if (settled) {
      const index = stopIndexAt(w.s);
      diag(`着いた ${stops[index].id}`);
      tourRuntime.walking = false;
      tourRuntime.approaching = index;
      tourRuntime.focus.set(...stops[index].frame.center);
      firstStop.current = false;
      setUi({ stopId: stops[index].id, walking: false });
    }
  });

  const current = stops.find((s) => s.id === stopId);
  if (walking || !current) return null;
  const useInitial = firstStop.current;
  return (
    <StandingViewer
      key={current.id}
      view={current.frame}
      distanceCm={(useInitial ? distanceCm : null) ?? current.viewingDistance}
      head={useInitial ? head : null}
      pinned={useInitial && pinned}
      // 批評用に距離・向きを固定したときは近寄らない
      approachCm={useInitial && pinned ? null : current.closeDistance}
    />
  );
}
