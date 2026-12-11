"use client";

import { useFrame, useThree } from "@react-three/fiber";
import { useControls } from "leva";
import { useEffect, useMemo, useRef } from "react";
import { normalWorld, texture } from "three/tsl";
import {
  type Mesh,
  NoColorSpace,
  type Node,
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
import { type FixedGaze, readParams } from "@/lib/params";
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

// 動ける量に対する割合 ratio を、なめらかに 1 で頭打ちにするための倍率（ratio × 倍率 ≤ 1）。
// SOFT_KNEE までは そのまま、その先は端へ漸近する（端に張り付いて止まらない）
const SOFT_KNEE = 0.6;
function softLimitScale(ratio: number) {
  if (ratio <= SOFT_KNEE) return 1;
  const over = ratio - SOFT_KNEE;
  const room = 1 - SOFT_KNEE;
  const limited = SOFT_KNEE + room * (1 - Math.exp(-over / room));
  return limited / ratio;
}

type FrameLip = {
  sightCm: { width: number; height: number };
  heightCm: number;
} | null;

// 絵の表面（ニスの艶、ひび割れの凹凸、板の反り）。目が動く絵と止まった絵で共通
function usePaintingFinish(painting: PaintingData, frameLip: FrameLip) {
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

  return finish;
}

// 材質の中のスポットライト（拡散だけ。ニスの艶は本物の灯のときだけ）とニスの照り返し
function paintingEmissive(
  spot: SpotUniforms | null,
  finish: ReturnType<typeof varnishedPanelNodes>,
  colorNode: Node<"vec3">,
) {
  return spot
    ? finish.sheenNode.add(
        litSurface({
          irradiance: spotIrradiance(spot, normalWorld),
          lightDir: spotDirection(spot),
          albedo: colorNode.mul(finish.lipShade),
          roughness: finish.roughnessNode,
          normal: normalWorld,
        }),
      )
    : finish.sheenNode;
}

// 目の動かない、同じ見た目の絵（2026-12-11）。目元の層と、いちばん重い目元のシェーダーを読み込みの待ちから外すため、
// 展示室はまずこの絵で出し、目が動く絵（Painting）は裏で読んでコンパイルしてから入れ替える（HungPicture の EyePaintingSlot）。
// 目元の外は目が動く絵と同じ色（eyePainting.ts の base）、目元は描かれたままの元の絵
export function StillPainting({
  painting,
  frameLip = null,
  spot = null,
  visible = true,
}: {
  painting: PaintingData;
  frameLip?: FrameLip;
  spot?: SpotUniforms | null;
  visible?: boolean;
}) {
  const baseMap = useDecodedTexture(painting.base.file, prepareColorTexture);
  const finish = usePaintingFinish(painting, frameLip);
  const colorNode = useMemo(
    () => texture(baseMap).rgb as unknown as Node<"vec3">,
    [baseMap],
  );
  const emissive = useMemo(
    () => paintingEmissive(spot, finish, colorNode),
    [spot, finish, colorNode],
  );
  const { width, height } = painting.physicalSizeCm;
  return (
    <mesh receiveShadow visible={visible}>
      <planeGeometry args={[width, height]} />
      <meshPhysicalNodeMaterial
        colorNode={colorNode.mul(finish.lipShade)}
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
  frameLip?: FrameLip;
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
      atlas: layerFiles.atlas.file,
      // 閉じた目の画像が無い絵は low を代わりに渡す（移す量 0 で読まれない）。
      // 同じ画像を 2 回読み・展開して GPU へ送らないように、テクスチャを使い回す
      ...(layerFiles.lidClosed ? { lidClosed: layerFiles.lidClosed } : {}),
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
          atlas: layerMaps.atlas,
          lidClosed: layerMaps.lidClosed ?? layerMaps.low,
          lidProfile,
        },
        painting,
      ),
    [baseMap, layerMaps, lidProfile, painting],
  );

  const finish = usePaintingFinish(painting, frameLip);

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
  // 目ごとの横の動きの倍率（gazeForeshorten）。いちばん広く開いた目を 1 とした、目の開きの横幅の比
  const foreshorten = useMemo(() => {
    if (!painting.gazeForeshorten) return painting.eyes.map(() => 1);
    const widest = Math.max(...painting.eyes.map((e) => e.opening.radiusX));
    return painting.eyes.map((e) => e.opening.radiusX / widest);
  }, [painting]);
  // 倍率 k: ?gazeK= → 絵ごとの値 → leva（既定 2.5）の順
  const gazeK = useMemo(
    () => readParams().gazeK ?? painting.gazeK ?? null,
    [painting.gazeK],
  );
  // 正面を見るときの、両目に共通の虹彩のずれ（restOffsetPx）。目ごとに目の開いた範囲の中心へ寄せると、
  // 描かれた両目の関係（虹彩の間隔・高さの差）が崩れ、目が離れて見えたり左右の高さがずれたりする（kiritan）
  const restShift = painting.restOffsetPx ?? { x: 0, y: 0 };
  const scratch = useRef(new Vector3());
  // 絵の板。壁に掛けた作品（耳飾りの少女）は親の座標系が動いているので、目の位置は板の世界座標で写す
  const mesh = useRef<Mesh>(null);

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
    const toWorld = mesh.current?.matrixWorld;
    const cmPerCssPx = viewer.assumptions?.cmPerCssPx ?? 0.025;

    // 絵の目が、実際の画面のどこに映っているか（画面の中心を原点とした cm）
    const eyesOnScreen: Vec3[] = eyesOnPainting.map((eye) => {
      const world = scratch.current.copy(eye);
      if (toWorld) world.applyMatrix4(toWorld);
      const ndc = world.project(camera);
      return {
        x: ((ndc.x * size.width) / 2) * cmPerCssPx,
        y: ((ndc.y * size.height) / 2) * cmPerCssPx,
        z: 0,
      };
    });

    if (stopId && tourRuntime.stopIds.length > 0) {
      const index = tourRuntime.stopIds.indexOf(stopId);
      const world = scratch.current.copy(eyesOnPainting[0]);
      if (toWorld) world.applyMatrix4(toWorld);
      const ndc = world.project(camera);
      const inView =
        ndc.z < 1 && Math.abs(ndc.x) < 1.05 && Math.abs(ndc.y) < 1.05;
      if (tourRuntime.approaching === index) awake.current.on = true;
      else if (!inView) awake.current.on = false;
    }
    const a = awake.current;
    a.weight = a.on ? Math.min(1, a.weight + Math.min(delta, 0.1) / 0.25) : 0;

    const output = gaze.update(clock.elapsedTime, viewer, eyesOnScreen, {
      k: gazeK ?? settings.k,
      faceScan: settings.faceScan,
      blink: settings.blink,
      eyeRadiusPx:
        painting.eyeballRadiusPx ?? EYEBALL_RADIUS_CM * painting.pxPerCm,
      tuning,
    });

    // 上限をかける: 虹彩の中心が、動ける範囲に収まるように（ずれは描かれた位置から測る）。
    // 目ごとに別々に頭打ちにすると、両目の向きが食い違い、焦点がこちらに合っていないように見える
    // （耳飾りの少女の左の目は左へ 62px、右の目は 119px で止まる）。両目を同じ割合で弱め、端の手前でなめらかに頭打ちにする
    const wanted = output.offsets.map((offset, i) => ({
      x: offset.x * a.weight * foreshorten[i],
      y: offset.y * a.weight,
    }));
    // 視線の基準の位置（restOffsetPx）。ずれ（虹彩の層を動かす量）は、いつも描かれた位置から測る
    const restOf = (i: number) => {
      const { iris } = painting.eyes[i];
      return { x: iris.x + restShift.x, y: iris.y + restShift.y };
    };
    const shared = (axis: "x" | "y") => {
      // 目ごとの「その向きに動ける量」に対する、求めるずれの割合の最大
      let ratio = 0;
      wanted.forEach((w, i) => {
        const { opening } = painting.eyes[i];
        const rest = restOf(i);
        const v = w[axis];
        if (v === 0) return;
        let room: number;
        if (axis === "x") {
          const range = horizontalRange(painting.eyes[i], settings.rangeScale);
          room = v < 0 ? rest.x - range.minX : range.maxX - rest.x;
        } else {
          room =
            v < 0
              ? rest.y - (opening.y - settings.rangeY)
              : opening.y + settings.rangeY - rest.y;
        }
        ratio = Math.max(ratio, Math.abs(v) / Math.max(room, 1));
      });
      return softLimitScale(ratio);
    };
    const scaleX = shared("x");
    const scaleY = shared("y");
    const applied = output.offsets.map((_, i) => {
      const { iris, opening } = painting.eyes[i];
      const range = horizontalRange(painting.eyes[i], settings.rangeScale);
      const rest = restOf(i);
      let targetX = rest.x + wanted[i].x * scaleX;
      let targetY = rest.y + wanted[i].y * scaleY;
      if (fixedGaze === "painted") {
        targetX = iris.x;
        targetY = iris.y;
      } else if (fixedGaze === "rest") {
        targetX = rest.x;
        targetY = rest.y;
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
  // ニスの照り返しと、材質の中のスポットライト
  const emissive = useMemo(
    () => paintingEmissive(spot, finish, surface.colorNode),
    [spot, finish, surface],
  );

  return (
    // 光を受ける絵。絵の具の層の上に、透明なニスの層（クリアコート）を重ねる
    <mesh ref={mesh} receiveShadow>
      <planeGeometry args={[width, height]} />
      <meshPhysicalNodeMaterial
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
