"use client";

import { useThree } from "@react-three/fiber";
import {
  type ReactNode,
  Suspense,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  DoubleSide,
  type Group,
  MeshStandardNodeMaterial,
  type Object3D,
  SRGBColorSpace,
  Texture,
  type WebGPURenderer,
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
import type { Painting as PaintingData } from "@/lib/paintings";
import { type FixedGaze, readParams } from "@/lib/params";
import type { RailFrameMeta } from "@/lib/railFrames";
import { hungCanvasNodes, hungFrameNodes } from "@/shaders/hungPicture";
import type { SpotUniforms } from "@/shaders/virtualLight";
import { eyesLoadAfter, useExhibitStore } from "@/stores/exhibit";
import Painting, { StillPainting } from "./Painting";
import RailFrame from "./RailFrame";

// 展示室に掛けた、目の動かない絵（ダミーと、目が動く前の作品の枠）。額縁は断面を一周させた軽い形。
// 置く位置は親（壁の座標系、額縁の裏が z = 0）で決める。光は焼き込みのスポットライトから受ける
export default function HungPicture({
  hanging,
  spot,
  castShadow = false,
  rail = null,
  deferImage = false,
  eyePainting = null,
}: {
  // 目が動く絵（段階 9）。展示室が出てから目元の層を読み、届くまでは止まった画像を見せる
  eyePainting?: PaintingData | null;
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
  // 目が動く絵に入れ替わったら、止まった画像の板は描かない
  const [eyeShown, setEyeShown] = useState(false);
  // 額縁の内側の縁（同じ物を渡し続ける。変わると絵の材質が作り直され、コンパイルし直しになる）
  const frameLip = useMemo(
    () => (rail ? { sightCm: rail.sightCm, heightCm: rail.lipHeightCm } : null),
    [rail],
  );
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
        {eyePainting && (
          <AfterReady>
            <EyePaintingSlot
              painting={eyePainting}
              spot={spot}
              frameLip={frameLip as NonNullable<typeof frameLip>}
              stopId={hanging.id}
              onShown={() => setEyeShown(true)}
            />
          </AfterReady>
        )}
        <mesh
          material={materials.canvas}
          receiveShadow={castShadow}
          visible={!eyeShown}
        >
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
export function AfterReady({ children }: { children: ReactNode }) {
  const ready = useExhibitStore((state) => state.ready);
  if (!ready) return null;
  return <Suspense fallback={null}>{children}</Suspense>;
}

// 鑑賞を始める作品（モナリザ。Scene が置く）の絵（2026-12-11）。展示室はまず目の動かない同じ見た目の絵で出し、
// 目元の層といちばん重い目元のシェーダーは、展示室が出てから裏で読んでコンパイルし、終わったら入れ替える。
// 最初に読む量が約 3.9MB 減り、コンパイルの待ちも短くなる。操作方法を選ぶモーダルの間に入れ替えが終わる見込み。
// 見た目の確認用に視線・まぶたを固定したとき（?gaze= ?lid=）は、撮影が入れ替わりを待たないように最初から目が動く絵
export function DeferredEyePainting({
  painting,
  spot,
  frameLip,
  stopId,
  eager,
  fixedLid,
  fixedGaze,
}: {
  painting: PaintingData;
  spot: SpotUniforms | null;
  frameLip: EyePaintingSlotProps["frameLip"] | null;
  stopId: string;
  eager: boolean;
  fixedLid: number | null;
  fixedGaze: FixedGaze | null;
}) {
  const [shown, setShown] = useState(false);
  useEffect(() => {
    if (eager) useExhibitStore.getState().markEyesShown(painting.id);
  }, [eager, painting.id]);
  if (eager)
    return (
      <Painting
        painting={painting}
        fixedLid={fixedLid}
        fixedGaze={fixedGaze}
        spot={spot}
        stopId={stopId}
        frameLip={frameLip}
      />
    );
  return (
    <>
      <StillPainting
        painting={painting}
        spot={spot}
        frameLip={frameLip}
        visible={!shown}
      />
      {frameLip && (
        <AfterReady>
          <EyePaintingSlot
            painting={painting}
            spot={spot}
            frameLip={frameLip}
            stopId={stopId}
            onShown={() => setShown(true)}
          />
        </AfterReady>
      )}
    </>
  );
}

// 後から読んだ物を、通常の描画に映さないまま置いておくレイヤー
const HIDDEN_LAYER = 7;

// 目が動く絵（段階 9）。目元の層は展示室が出てから読む（AfterReady の中に置く）。
// 届いたら、通常の描画に映らないレイヤーのまま裏でシェーダーをコンパイルし、終わってから止まった画像と入れ替える。
// そのまま出すと、初めて画面に入った瞬間に、いちばん重い目元のシェーダーのコンパイルで止まる
// 読み込みとコンパイルは作品ごとに 1 枚ずつ（EYE_LOAD_ORDER の前の作品が入れ替わってから）。
// 展示室が出た直後に全部を一度に走らせると、入場直後が 1 秒 10 フレームほどになっていた
export function EyePaintingSlot(props: EyePaintingSlotProps) {
  const after = eyesLoadAfter(props.painting.id);
  const waiting = useExhibitStore(
    (state) => after !== null && !state.eyesShown.includes(after),
  );
  if (waiting) return null;
  return (
    <Suspense fallback={null}>
      <EyePaintingLoader {...props} />
    </Suspense>
  );
}

type EyePaintingSlotProps = {
  painting: PaintingData;
  spot: SpotUniforms | null;
  frameLip: { sightCm: { width: number; height: number }; heightCm: number };
  stopId: string;
  onShown: () => void;
};

function EyePaintingLoader({
  painting,
  spot,
  frameLip,
  stopId,
  onShown,
}: EyePaintingSlotProps) {
  const group = useRef<Group>(null);
  const gl = useThree((state) => state.gl) as unknown as WebGPURenderer;
  const scene = useThree((state) => state.scene);
  const camera = useThree((state) => state.camera);
  const params = useMemo(() => readParams(), []);
  const onShownRef = useRef(onShown);
  onShownRef.current = onShown;
  const paintingId = painting.id;

  // 描画の前に隠す（useEffect だと、隠す前の 1 フレームで描かれて同期のコンパイルが起きる）
  useLayoutEffect(() => {
    const root = group.current;
    if (!root) return;
    const objects: Object3D[] = [];
    root.traverse((object) => {
      objects.push(object);
      object.layers.set(HIDDEN_LAYER);
    });
    const culled = objects.filter((object) => object.frustumCulled);
    for (const object of culled) object.frustumCulled = false;
    // 全部のレイヤーを見る複製のカメラでコンパイルする（GPU のパイプラインはシェーダーの中身で共有される）
    const compileCamera = camera.clone();
    compileCamera.layers.enableAll();
    let cancelled = false;
    gl.compileAsync(root, compileCamera, scene)
      .catch(() => {
        // 前倒しに失敗しても、描画のときにコンパイルされる
      })
      .finally(() => {
        if (cancelled) return;
        for (const object of culled) object.frustumCulled = true;
        for (const object of objects) object.layers.set(0);
        onShownRef.current();
        useExhibitStore.getState().markEyesShown(paintingId);
      });
    return () => {
      cancelled = true;
    };
  }, [gl, scene, camera, paintingId]);

  return (
    <group ref={group}>
      <Painting
        painting={painting}
        spot={spot}
        stopId={stopId}
        fixedLid={params.lid}
        fixedGaze={params.gaze}
        frameLip={frameLip}
      />
    </group>
  );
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
