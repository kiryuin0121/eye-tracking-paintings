"use client";

import { type ReactNode, Suspense, useEffect, useMemo } from "react";
import {
  DoubleSide,
  MeshStandardNodeMaterial,
  SRGBColorSpace,
  Texture,
} from "three/webgpu";
import { useDecodedTexture } from "@/lib/decodedTexture";
import type { Hanging } from "@/lib/galleryRoom";
import {
  buildFrameGeometry,
  FRAME_OVERLAP_CM,
  frameOuterSize,
  MOULDINGS,
  mouldingRebateZ,
} from "@/lib/moulding";
import type { RailFrameMeta } from "@/lib/railFrames";
import { hungCanvasNodes, hungFrameNodes } from "@/shaders/hungPicture";
import type { SpotUniforms } from "@/shaders/virtualLight";
import { useExhibitStore } from "@/stores/exhibit";
import RailFrame from "./RailFrame";

// 展示室に掛けた、目の動かない絵（ダミーと、目が動く前の作品の枠）。額縁は断面を一周させた軽い形。
// 置く位置は親（壁の座標系、額縁の裏が z = 0）で決める。光は焼き込みのスポットライトから受ける
export default function HungPicture({
  hanging,
  spot,
  castShadow = false,
  rail = null,
  deferImage = false,
}: {
  hanging: Hanging;
  spot: SpotUniforms;
  castShadow?: boolean;
  // 彫刻の額縁（目が動く作品の枠）。あれば断面の額縁の代わりに使う
  rail?: RailFrameMeta | null;
  // 絵の画像を展示室が出てから読む（初めの位置から見えない絵。段階 8）
  deferImage?: boolean;
}) {
  if (!hanging.image || !hanging.frame) {
    throw new Error(`${hanging.id} は画像と額縁がありません`);
  }
  const style = MOULDINGS[hanging.frame];
  // 絵が額縁の見える縁の下に入り込む幅
  const overlap = rail
    ? (hanging.sizeCm.width - rail.sightCm.width) / 2
    : FRAME_OVERLAP_CM;
  const image = hanging.image;
  // 材質は仮の画像で作り、届いた画像に差し替える。差し替えではシェーダーが作り直されないので、
  // 後から読む絵も、読み込み画面の裏のコンパイルに含まれる
  const placeholder = useMemo(() => placeholderImage(), []);

  const geometry = useMemo(
    () => buildFrameGeometry(frameOuterSize(hanging.sizeCm, style), style),
    [hanging.sizeCm, style],
  );
  useEffect(() => () => geometry.dispose(), [geometry]);

  const materials = useMemo(() => {
    const frameNodes = hungFrameNodes(style, spot);
    const frame = new MeshStandardNodeMaterial({ side: DoubleSide });
    frame.colorNode = frameNodes.colorNode;
    frame.metalnessNode = frameNodes.metalnessNode;
    frame.roughnessNode = frameNodes.roughnessNode;
    if (frameNodes.normalNode) frame.normalNode = frameNodes.normalNode;
    if (frameNodes.aoNode) frame.aoNode = frameNodes.aoNode;
    frame.emissiveNode = frameNodes.emissiveNode;

    const canvasNodes = hungCanvasNodes(
      placeholder,
      hanging.sizeCm,
      overlap,
      spot,
    );
    const canvas = new MeshStandardNodeMaterial();
    canvas.colorNode = canvasNodes.colorNode;
    canvas.roughnessNode = canvasNodes.roughnessNode;
    canvas.emissiveNode = canvasNodes.emissiveNode;
    return { frame, canvas, mapNode: canvasNodes.mapNode };
  }, [style, spot, placeholder, hanging.sizeCm, overlap]);
  useEffect(() => () => placeholder.dispose(), [placeholder]);
  const setMap = (map: Texture) => {
    materials.mapNode.value = map;
  };
  const loader = (
    <ImageLoader url={image} node={materials.mapNode} onLoad={setMap} />
  );
  // 初めの位置から見える絵は、展示室が出る前に読む（読み込みの待ちに含める）
  const imageLoader = deferImage ? <AfterReady>{loader}</AfterReady> : loader;
  useEffect(
    () => () => {
      materials.frame.dispose();
      materials.canvas.dispose();
    },
    [materials],
  );

  // 絵は額縁の見える縁の少し奥（額縁の裏から、断面の最後の点の高さ）
  const canvasZ = mouldingRebateZ(style) - 0.15;

  if (rail) {
    // 彫刻の額縁の座標は絵の面が z = 0。額縁の裏が親の原点に来るようにずらす
    return (
      <group position={[0, 0, -rail.backZ]}>
        {imageLoader}
        <AfterReady>
          <RailFrame meta={rail} spot={spot} />
        </AfterReady>
        <mesh material={materials.canvas} receiveShadow={castShadow}>
          <planeGeometry args={[hanging.sizeCm.width, hanging.sizeCm.height]} />
        </mesh>
      </group>
    );
  }

  return (
    <group>
      {imageLoader}
      <mesh
        geometry={geometry}
        material={materials.frame}
        castShadow={castShadow}
        receiveShadow={castShadow}
      />
      <mesh
        position={[0, 0, canvasZ]}
        material={materials.canvas}
        receiveShadow={castShadow}
      >
        <planeGeometry args={[hanging.sizeCm.width, hanging.sizeCm.height]} />
      </mesh>
    </group>
  );
}

// 展示室が出てから読む物（段階 8）。鑑賞中でない作品の彫刻の額縁（形の glb が 1 つ約 1.2MB）と、
// 初めの位置から見えない絵の画像。歩いて着くまでに読み終わる。彫刻の額縁の質感の画像はモナリザの額縁と共通
function AfterReady({ children }: { children: ReactNode }) {
  const ready = useExhibitStore((state) => state.ready);
  if (!ready) return null;
  return <Suspense fallback={null}>{children}</Suspense>;
}

// 絵の画像を読み、材質のテクスチャを差し替える（描く物は無い）
function ImageLoader({
  url,
  node,
  onLoad,
}: {
  url: string;
  node: { value: Texture };
  onLoad: (map: Texture) => void;
}) {
  const map = useDecodedTexture(url, (texture) => {
    texture.colorSpace = SRGBColorSpace;
    texture.anisotropy = 4;
  });
  useEffect(() => {
    if (node.value !== map) onLoad(map);
  }, [map, node, onLoad]);
  return null;
}

// 届くまでの仮の画像: 暗い 1 画素（読み込んだ画像と同じ設定にして、シェーダーを同じにする）
function placeholderImage() {
  const canvas = document.createElement("canvas");
  canvas.width = 1;
  canvas.height = 1;
  const context = canvas.getContext("2d");
  if (context) {
    context.fillStyle = "#1a1612";
    context.fillRect(0, 0, 1, 1);
  }
  const texture = new Texture(canvas);
  texture.colorSpace = SRGBColorSpace;
  texture.anisotropy = 4;
  texture.needsUpdate = true;
  return texture;
}
