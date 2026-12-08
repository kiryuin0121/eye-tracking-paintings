"use client";

import { useTexture } from "@react-three/drei";
import { useFrame, useThree } from "@react-three/fiber";
import { useControls } from "leva";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  NoColorSpace,
  PMREMGenerator,
  SRGBColorSpace,
  type Texture,
  Vector3,
  type WebGPURenderer,
} from "three/webgpu";
import { createVarnishEnvironmentScene } from "@/lib/galleryEnvironment";
import { type GazeMode, SpikeGaze } from "@/lib/gaze/spikeGaze";
import {
  craquelureNormalFile,
  type Painting as PaintingData,
} from "@/lib/paintings";
import { createPaintingSurface } from "@/shaders/paintingSurface";
import { varnishedPanelNodes } from "@/shaders/varnishedPanel";
import { useDebugStore } from "@/stores/debug";
import { useViewerStore, type Vec3 } from "@/stores/viewer";

function prepareColorTexture(texture: Texture) {
  texture.colorSpace = SRGBColorSpace;
  // 斜めから見たときに、筆致やひび割れがぼやけないように
  texture.anisotropy = 8;
}

// 人の眼球の半径は約 1.2cm。モナリザはほぼ等身大に描かれている
const EYEBALL_RADIUS_CM = 1.2;

const MODE_OPTIONS: Record<string, GazeMode> = {
  "(a) 動かさない": "static",
  "(b) 眼球を回す": "physical",
  "(d) 動いたときだけ反応": "reactive",
};

// 絵の板。大きさは実寸（cm）で、中心が原点
export default function Painting({
  painting,
  fixedLid = null,
  frameLip = null,
}: {
  // 額縁の内側の縁（絵の見える範囲と、縁の頂の高さ）。縁が絵に落とす影に使う
  frameLip?: {
    sightCm: { width: number; height: number };
    heightCm: number;
  } | null;
  painting: PaintingData;
  // まぶたの開き具合を固定する（?lid=）。見た目の確認用
  fixedLid?: number | null;
}) {
  const [baseMap, eyeMap] = useTexture(
    [painting.base.file, painting.eyeRegion.file],
    (textures) => {
      for (const texture of textures) prepareColorTexture(texture);
    },
  );

  const surface = useMemo(
    () => createPaintingSurface(baseMap, eyeMap, painting),
    [baseMap, eyeMap, painting],
  );

  // 絵の表面（ニスの艶、ひび割れの凹凸、板の反り）。shaders/varnishedPanel.ts
  const craquelureMap = useTexture(
    craquelureNormalFile(painting),
    (texture) => {
      texture.colorSpace = NoColorSpace;
      texture.anisotropy = 8;
    },
  );
  // ニスの層だけが映す展示室（lib/galleryEnvironment.ts）。斜めから見たときの鈍い艶になる
  const gl = useThree((state) => state.gl) as unknown as WebGPURenderer;
  const [varnishEnvironment, setVarnishEnvironment] = useState<Texture | null>(
    null,
  );
  useEffect(() => {
    const pmrem = new PMREMGenerator(gl);
    const environment = pmrem.fromScene(
      createVarnishEnvironmentScene(),
      0.02,
    ).texture;
    setVarnishEnvironment(environment);
    return () => {
      setVarnishEnvironment(null);
      environment.dispose();
      pmrem.dispose();
    };
  }, [gl]);

  const finish = useMemo(
    () =>
      varnishedPanelNodes(
        { craquelure: craquelureMap, environment: varnishEnvironment },
        painting.physicalSizeCm,
        frameLip,
      ),
    [craquelureMap, varnishEnvironment, painting.physicalSizeCm, frameLip],
  );

  const settings = useControls("視線（段階 1 の試作）", {
    mode: { label: "案", options: MODE_OPTIONS, value: "physical" },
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
    // 虹彩の中心が動ける範囲。目の開いた範囲（楕円）の中心から測る。
    // 横は目ごとの横の半径に対する割合（2 つの目は横幅が違うため）、縦は px
    rangeX: {
      label: "横の範囲",
      value: 0.55,
      min: 0,
      max: 0.9,
      step: 0.01,
    },
    rangeY: { label: "縦の範囲 px", value: 18, min: 0, max: 60, step: 1 },
  });
  const setDebug = useDebugStore((state) => state.set);
  const lastDebugWrite = useRef(0);

  const gaze = useMemo(() => new SpikeGaze(), []);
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

  useFrame(({ camera, size, clock }) => {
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

    const output = gaze.update(clock.elapsedTime, viewer, eyesOnScreen, {
      ...settings,
      mode: settings.mode as GazeMode,
      eyeRadiusPx: EYEBALL_RADIUS_CM * painting.pxPerCm,
    });

    // 上限をかける: 虹彩の中心が、目の開いた範囲の中心から ±range に収まるように
    const clamp = (
      value: number,
      center: number,
      range: number,
      rest: number,
    ) =>
      Math.min(center + range - rest, Math.max(center - range - rest, value));
    const applied = output.offsets.map((offset, i) => {
      const { iris, opening } = painting.eyes[i];
      const x = clamp(
        offset.x,
        opening.x,
        settings.rangeX * opening.radiusX,
        iris.x,
      );
      const y = clamp(offset.y, opening.y, settings.rangeY, iris.y);
      surface.uniforms.offsets[i].value.set(x, y);
      return { x, y };
    });
    surface.uniforms.lidOpen.value = fixedLid ?? output.lidOpen;

    // 確認用の表示（?debug）へ、目ごとの角度と虹彩のずれを送る（0.15 秒ごと）
    if (clock.elapsedTime - lastDebugWrite.current > 0.15) {
      lastDebugWrite.current = clock.elapsedTime;
      setDebug({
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
        emissiveNode={finish.sheenNode}
        clearcoat={1}
        clearcoatRoughnessNode={finish.clearcoatRoughnessNode}
        clearcoatNormalNode={finish.clearcoatNormalNode}
      />
    </mesh>
  );
}
