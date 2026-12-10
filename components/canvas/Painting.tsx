"use client";

import { useFrame, useThree } from "@react-three/fiber";
import { useControls } from "leva";
import { useEffect, useMemo, useRef } from "react";
import { normalWorld } from "three/tsl";
import {
  NoColorSpace,
  PMREMGenerator,
  SRGBColorSpace,
  type Texture,
  Vector3,
  type WebGPURenderer,
} from "three/webgpu";
import { useDecodedTexture } from "@/lib/decodedTexture";
import { createLidProfileTexture, maxLidDrop } from "@/lib/eyeLids";
import { createVarnishEnvironmentScene } from "@/lib/galleryEnvironment";
import { DEFAULT_TUNING, GazeEngine } from "@/lib/gaze/gazeEngine";
import {
  craquelureNormalFile,
  type Painting as PaintingData,
} from "@/lib/paintings";
import type { FixedGaze } from "@/lib/params";
import { tourRuntime } from "@/lib/tour/runtime";
import { createEyePainting } from "@/shaders/eyePainting";
import { varnishedPanelNodes } from "@/shaders/varnishedPanel";
import {
  litSurface,
  type SpotUniforms,
  spotDirection,
  spotIrradiance,
} from "@/shaders/virtualLight";
import { useDebugStore } from "@/stores/debug";
import { useViewerStore, type Vec3 } from "@/stores/viewer";

function prepareColorTexture(texture: Texture) {
  texture.colorSpace = SRGBColorSpace;
  // 斜めから見たときに、筆致やひび割れがぼやけないように
  texture.anisotropy = 8;
}

// 目元の層は、元の画像と同じ sRGB の値のまま合成するので、色空間の変換をしない
function prepareLayerTexture(texture: Texture) {
  texture.colorSpace = NoColorSpace;
  texture.anisotropy = 8;
}

// 人の眼球の半径は約 1.2cm。モナリザはほぼ等身大に描かれている
const EYEBALL_RADIUS_CM = 1.2;

// 虹彩の中心が動ける横の範囲（目元の画像の px）。
// 段階 3 で求めた「形が崩れない範囲」を、目の開いた範囲の中心から scale 倍に広げる（縮める）
function horizontalRange(eye: PaintingData["eyes"][number], scale: number) {
  const center = eye.opening.x;
  const safe = eye.safeRange ?? {
    minX: center - eye.opening.radiusX * 0.55,
    maxX: center + eye.opening.radiusX * 0.55,
  };
  return {
    minX: center + (safe.minX - center) * scale,
    maxX: center + (safe.maxX - center) * scale,
  };
}

// 絵の板。大きさは実寸（cm）で、中心が原点
export default function Painting({
  painting,
  fixedLid = null,
  fixedGaze = null,
  frameLip = null,
  spot = null,
  stopId = null,
}: {
  // 材質の中で計算するスポットライト（本物の灯が照らしていない分。lib/tour/stopLights.ts）
  spot?: SpotUniforms | null;
  // 見て回る順の中での、この作品の id。鑑賞中と近づき中だけ目が見ている人を追う
  stopId?: string | null;
  // 額縁の内側の縁（絵の見える範囲と、縁の頂の高さ）。縁が絵に落とす影に使う
  frameLip?: {
    sightCm: { width: number; height: number };
    heightCm: number;
  } | null;
  painting: PaintingData;
  // まぶたの開き具合を固定する（?lid=）。見た目の確認用
  fixedLid?: number | null;
  // 視線を固定する（?gaze=）。見た目の確認用
  fixedGaze?: FixedGaze | null;
}) {
  const layerFiles = painting.eyeLayers;
  if (!layerFiles) throw new Error(`${painting.id} に目元の層がありません`);
  const baseMap = useDecodedTexture(painting.base.file, prepareColorTexture);
  // 目元の層（tools/paintings/eye_layers.py）
  const layerMaps = useDecodedTexture(
    {
      under: layerFiles.under,
      ratio: layerFiles.ratio,
      strong: layerFiles.strong,
      scratch: layerFiles.scratch,
      lidRatio: layerFiles.lidRatio,
      low: layerFiles.low,
      ...Object.fromEntries(
        painting.eyes.map((eye, i) => [`iris${i}`, eye.irisLayer?.file ?? ""]),
      ),
    },
    (textures) => {
      for (const texture of Array.isArray(textures) ? textures : [textures])
        prepareLayerTexture(texture);
    },
  ) as Record<string, Texture>;
  const lidProfile = useMemo(
    () => createLidProfileTexture(painting),
    [painting],
  );
  useEffect(() => () => lidProfile.dispose(), [lidProfile]);
  // 目ごとの、閉じきるまでに上まぶたを下ろす量 px
  const maxDrops = useMemo(
    () => painting.eyes.map((eye) => maxLidDrop(eye, painting.eyeRegion.width)),
    [painting],
  );

  const surface = useMemo(
    () =>
      createEyePainting(
        baseMap,
        {
          under: layerMaps.under,
          ratio: layerMaps.ratio,
          strong: layerMaps.strong,
          scratch: layerMaps.scratch,
          lidRatio: layerMaps.lidRatio,
          low: layerMaps.low,
          iris: painting.eyes.map((_, i) => layerMaps[`iris${i}`]),
          lidProfile,
        },
        painting,
      ),
    [baseMap, layerMaps, lidProfile, painting],
  );

  // 絵の表面（ニスの艶、ひび割れの凹凸、板の反り）。shaders/varnishedPanel.ts
  const craquelureMap = useDecodedTexture(
    craquelureNormalFile(painting),
    (texture) => {
      texture.colorSpace = NoColorSpace;
      texture.anisotropy = 8;
    },
  );
  // ニスの層だけが映す展示室（lib/galleryEnvironment.ts）。斜めから見たときの鈍い艶になる
  const gl = useThree((state) => state.gl) as unknown as WebGPURenderer;
  // 描画の最初から用意しておく（段階 8）。以前は描いた後に作って材質を作り直していたので、
  // 読み込み画面の裏の前倒しのコンパイル（ReadyProbe）が捨てられる材質に使われ、
  // 本物の材質（目元を含むいちばん重いシェーダー）が展示室を出した後にコンパイルされて止まっていた
  const varnish = useMemo(() => {
    const pmrem = new PMREMGenerator(gl);
    const texture = pmrem.fromScene(
      createVarnishEnvironmentScene(),
      0.02,
    ).texture;
    return { pmrem, texture };
  }, [gl]);
  useEffect(
    () => () => {
      varnish.texture.dispose();
      varnish.pmrem.dispose();
    },
    [varnish],
  );
  const varnishEnvironment: Texture | null = varnish.texture;

  const finish = useMemo(
    () =>
      varnishedPanelNodes(
        { craquelure: craquelureMap, environment: varnishEnvironment },
        painting.physicalSizeCm,
        frameLip,
      ),
    [craquelureMap, varnishEnvironment, painting.physicalSizeCm, frameLip],
  );

  const settings = useControls("視線（段階 4）", {
    k: {
      label: "倍率 k",
      // 段階 1 の判定: 物理的に正しい量（1）では「追ってこない」と感じ、2.5 で合格（2026-12-08）
      value: 2.5,
      min: 0,
      max: 3,
      step: 0.05,
    },
    faceScan: { label: "顔をなぞる", value: true },
    blink: { label: "まばたき", value: true },
    // 虹彩の中心が動ける横の範囲。段階 3 で求めた「形が崩れない範囲」（目の開いた範囲の中心から左右）に掛ける倍率
    rangeScale: {
      label: "横の範囲（倍率）",
      // 端では虹彩が目頭・目尻で角ばるので、少し手前で止める（段階 4 の批評）
      value: 0.85,
      min: 0,
      max: 2,
      step: 0.05,
    },
    // 縦は、目の開いた範囲の中心から上下の px
    rangeY: { label: "縦の範囲 px", value: 18, min: 0, max: 60, step: 1 },
    // いちばん下を見たとき、上まぶたが下りる量 px（弧の形のまま下ろす）
    lidLink: {
      label: "まぶたの連動 px",
      value: 8,
      min: 0,
      max: 30,
      step: 1,
    },
    lidShadow: {
      label: "まぶたの影",
      // 下りたまぶたの縁のすぐ下に、細くやわらかい影（段階 4 の批評）
      value: 0.15,
      min: 0,
      max: 0.6,
      step: 0.05,
    },
  });
  // 視線の動き（段階 7）。出発点は計画の「視線の動きの仕様」の文献の値
  const tuning = useControls("視線の動き（段階 7）", {
    saccadeLatency: {
      label: "サッカードの遅れ 秒",
      value: DEFAULT_TUNING.saccadeLatency,
      min: 0.05,
      max: 0.5,
      step: 0.01,
    },
    pursuitMaxDegPerSec: {
      label: "追従の上限 度/秒",
      value: DEFAULT_TUNING.pursuitMaxDegPerSec,
      min: 5,
      max: 60,
      step: 1,
    },
    pursuitGain: {
      label: "追従の割合",
      value: DEFAULT_TUNING.pursuitGain,
      min: 0,
      max: 1.2,
      step: 0.05,
    },
    microsaccadeRate: {
      label: "マイクロサッカード 回/秒",
      value: DEFAULT_TUNING.microsaccadeRate,
      min: 0,
      max: 4,
      step: 0.1,
    },
    microsaccadeDeg: {
      label: "マイクロサッカード 度",
      value: DEFAULT_TUNING.microsaccadeDeg,
      min: 0,
      max: 1.5,
      step: 0.05,
    },
    driftDeg: {
      label: "漂い 度",
      value: DEFAULT_TUNING.driftDeg,
      min: 0,
      max: 0.6,
      step: 0.01,
    },
    blinkPerMinObserving: {
      label: "まばたき 観察中 回/分",
      value: DEFAULT_TUNING.blinkPerMinObserving,
      min: 0,
      max: 30,
      step: 1,
    },
    blinkPerMinRest: {
      label: "まばたき 安静時 回/分",
      value: DEFAULT_TUNING.blinkPerMinRest,
      min: 0,
      max: 30,
      step: 1,
    },
    vergenceTime: {
      label: "輻輳の遅れ 秒",
      value: DEFAULT_TUNING.vergenceTime,
      min: 0.05,
      max: 1.5,
      step: 0.05,
    },
  });
  const setDebug = useDebugStore((state) => state.set);
  const lastDebugWrite = useRef(0);

  const gaze = useMemo(() => new GazeEngine(), []);
  const scratch = useRef(new Vector3());

  // 絵の上の目の位置（絵の中心を原点とした cm）
  const eyesOnPainting = useMemo(() => {
    const { rect, width: cropW, height: cropH } = painting.eyeRegion;
    const { width, height } = painting.physicalSizeCm;
    return painting.eyes.map((eye) => {
      const u = rect.x + (eye.iris.x / cropW) * rect.width;
      const v = rect.y + (eye.iris.y / cropH) * rect.height;
      return new Vector3((u - 0.5) * width, (0.5 - v) * height, 0);
    });
  }, [painting]);

  // 目が見ている人を追っているか（段階 5b）。鑑賞中と近づき中だけ追い、離れて視界から外れたら描かれた位置へ戻す。
  // weight は追う量（追い始めは短い時間で寄せる。視線の本当の動きは段階 7）
  const awake = useRef({ on: true, weight: 1 });

  useFrame(({ camera, size, clock }, delta) => {
    const viewer = useViewerStore.getState();
    const cmPerCssPx = viewer.assumptions?.cmPerCssPx ?? 0.025;

    // 絵の目が、実際の画面のどこに映っているか（画面の中心を原点とした cm）
    const eyesOnScreen: Vec3[] = eyesOnPainting.map((eye) => {
      const ndc = scratch.current.copy(eye).project(camera);
      return {
        x: ((ndc.x * size.width) / 2) * cmPerCssPx,
        y: ((ndc.y * size.height) / 2) * cmPerCssPx,
        z: 0,
      };
    });

    if (stopId && tourRuntime.stopIds.length > 0) {
      const index = tourRuntime.stopIds.indexOf(stopId);
      const ndc = scratch.current.copy(eyesOnPainting[0]).project(camera);
      const inView =
        ndc.z < 1 && Math.abs(ndc.x) < 1.05 && Math.abs(ndc.y) < 1.05;
      if (tourRuntime.approaching === index) awake.current.on = true;
      else if (!inView) awake.current.on = false;
    }
    const a = awake.current;
    a.weight = a.on ? Math.min(1, a.weight + Math.min(delta, 0.1) / 0.25) : 0;

    const output = gaze.update(clock.elapsedTime, viewer, eyesOnScreen, {
      k: settings.k,
      faceScan: settings.faceScan,
      blink: settings.blink,
      eyeRadiusPx: EYEBALL_RADIUS_CM * painting.pxPerCm,
      tuning,
    });

    // 上限をかける: 虹彩の中心が、動ける範囲に収まるように（ずれは描かれた位置から測る）
    const applied = output.offsets.map((offset, i) => {
      const { iris, opening } = painting.eyes[i];
      const range = horizontalRange(painting.eyes[i], settings.rangeScale);
      let targetX = iris.x + offset.x * a.weight;
      let targetY = iris.y + offset.y * a.weight;
      if (fixedGaze === "painted") {
        targetX = iris.x;
        targetY = iris.y;
      } else if (fixedGaze) {
        // -1〜1 を、範囲の端から端に読み替える
        targetX =
          opening.x +
          fixedGaze.x *
            (fixedGaze.x < 0 ? opening.x - range.minX : range.maxX - opening.x);
        targetY = opening.y + fixedGaze.y * settings.rangeY;
      }
      targetX = Math.min(range.maxX, Math.max(range.minX, targetX));
      targetY = Math.min(
        opening.y + settings.rangeY,
        Math.max(opening.y - settings.rangeY, targetY),
      );
      const x = targetX - iris.x;
      const y = targetY - iris.y;
      surface.uniforms.offsets[i].value.set(x, y);
      // 下を見ると、上まぶたも下りる
      const down =
        settings.rangeY > 0
          ? Math.min(1, Math.max(0, (targetY - opening.y) / settings.rangeY))
          : 0;
      const blinkOpen = fixedLid ?? (fixedGaze ? 1 : output.lidOpen);
      surface.uniforms.lidDrop[i].value =
        (1 - blinkOpen) * maxDrops[i] + settings.lidLink * down;
      return { x, y };
    });
    surface.uniforms.lidShadow.value = settings.lidShadow;

    // 確認用の表示（?debug）へ、目ごとの角度と虹彩のずれを送る（0.15 秒ごと）
    if (clock.elapsedTime - lastDebugWrite.current > 0.15) {
      lastDebugWrite.current = clock.elapsedTime;
      setDebug({
        gazeState: output.state,
        eyes: output.offsets.map((offset, i) => ({
          yawDeg: offset.yawDeg,
          pitchDeg: offset.pitchDeg,
          wantedX: offset.x,
          appliedX: applied[i].x,
        })),
      });
    }
  });

  const { width, height } = painting.physicalSizeCm;
  // ニスの照り返しと、材質の中のスポットライト（拡散だけ。ニスの艶は本物の灯のときだけ）
  const emissive = useMemo(
    () =>
      spot
        ? finish.sheenNode.add(
            litSurface({
              irradiance: spotIrradiance(spot, normalWorld),
              lightDir: spotDirection(spot),
              albedo: surface.colorNode.mul(finish.lipShade),
              roughness: finish.roughnessNode,
              normal: normalWorld,
            }),
          )
        : finish.sheenNode,
    [spot, finish, surface],
  );

  return (
    // 光を受ける絵。絵の具の層の上に、透明なニスの層（クリアコート）を重ねる
    <mesh receiveShadow>
      <planeGeometry args={[width, height]} />
      <meshPhysicalNodeMaterial
        // ニスの環境は後から届く。ノードを差し替えても材質は作り直されないので、届いたら材質ごと作り直す
        key={varnishEnvironment?.uuid ?? "no-varnish-environment"}
        colorNode={surface.colorNode.mul(finish.lipShade)}
        normalNode={finish.normalNode}
        roughnessNode={finish.roughnessNode}
        emissiveNode={emissive}
        clearcoat={1}
        clearcoatRoughnessNode={finish.clearcoatRoughnessNode}
        clearcoatNormalNode={finish.clearcoatNormalNode}
      />
    </mesh>
  );
}
