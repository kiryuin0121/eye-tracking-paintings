import pearlEarring from "@/data/paintings/girl-with-a-pearl-earring.json";
import kiritan from "@/data/paintings/kiritan.json";
import monaLisa from "@/data/paintings/mona-lisa.json";

// 画像の左上を原点とした 0〜1 の範囲
export type NormalizedRect = {
  x: number;
  y: number;
  width: number;
  height: number;
};

// 目の位置。目元の画像の左上を原点とした px
export type EyeGeometry = {
  // imageLeft は画像の左側に写る目（描かれた人物の右目）
  side: "imageLeft" | "imageRight";
  iris: { x: number; y: number; radius: number };
  // 目の開いた範囲（楕円）
  opening: { x: number; y: number; radiusX: number; radiusY: number };
  // まぶたの線（3 次ベジェ）。corners は目尻と目頭で、3 本の線が共有する。
  // upper / lower は開いた状態の上下のまぶた、closed は閉じきったときの上まぶた。各 2 つの制御点
  lids?: {
    corners: Point[];
    upper: Point[];
    lower: Point[];
    closed: Point[];
  };
  // 動く虹彩の層（tools/paintings/eye_layers.py）。x, y は目元の画像での左上の位置、size は一辺の px。
  // 画像は虹彩・ハイライトをまとめた 1 枚（eyeLayers.atlas）で、atlas はその中の左上の位置 px。
  // shape は層の中での虹彩の中心と半径 [x, y, 半径]。あれば、層の不透明度は描かれた位置の形（元の絵から逆算）で、
  // 動くにつれて丸い形へ移す（eyeLayers.irisShapeBlendPx）
  irisLayer?: {
    x: number;
    y: number;
    size: number;
    atlas: number[];
    shape?: number[];
  };
  // 瞳のハイライト（角膜に映った光）の層。虹彩のずれの eyeLayers.highlightFollow 倍だけ動く
  highlightLayer?: { x: number; y: number; size: number; atlas: number[] };
  // 描かれた位置の補正の比（元の絵 ÷ 合成）。虹彩の層と同じ位置・大きさ
  correctionLayer?: { x: number; y: number; size: number; atlas: number[] };
  // 虹彩の中心を置いても形が崩れない横の範囲（目元の画像の px）。段階 4 で可動範囲を決める目安
  safeRange?: { minX: number; maxX: number };
};

// [x, y]。JSON から読むので配列の型にしておく
type Point = number[];

// 目元を動かすための層（段階 3。tools/paintings/eye_layers.py）
// 色 = なめらかな成分 L × 細かい成分の比 R。動くのは L だけで、R は表面に固定する（ひびは虹彩と一緒に滑らない）
// 合成の順: 下地 under × ratio → 虹彩（自分の粒を持つ RGBA）→ まぶた（low を下ろす。× lidRatio）→ × strong
// 比の画像は 0〜2 を 0〜1 に詰めて保存してある（読んだら 2 倍する）
export type EyeLayers = {
  under: string;
  ratio: string;
  // 白い傷と線状のひび。どの層の上でも元の位置に掛かる
  strong: string;
  // 閉じたまぶたが覆う所の比（頬のひびの網を写したもの）
  lidRatio: string;
  // まぶたを下ろすときに読む、元のなめらかな成分
  low: string;
  lidBandPx: number;
  lidSkinPx: number;
  lidEdgeInsetPx: number;
  lidEdgeSoftPx: number;
  // 閉じるときに伸ばす肌を、閉じる線に向かって暗くする割合
  lidRoundShade: number;
  // 白い傷（元の色のまま上に重ねる RGBA）
  scratch: string;
  visibleSoftTopPx: number;
  visibleSoftBottomPx: number;
  // ハイライトが虹彩のずれの何倍動くか（角膜の丸みの中心が眼球の回る中心に近いので 1 より小さい）
  highlightFollow?: number;
  // 丸い虹彩の不透明度の縁の幅 px と、描かれた形から丸い形へ移し終えるずれ px（tools/paintings/eye_layers.py）
  irisEdgePx?: number;
  irisShapeBlendPx?: number;
  // 描かれた位置の補正を、まぶたを閉じ始めたら消す速さ
  correctionLidFade?: number;
  // 閉じきったまぶたの画像と、そこへ移す量（0 = 使わない。モナリザ）
  lidClosed?: string;
  lidClosedAmount?: number;
  // 閉じた目の画像が、まぶたのひびと粒まで持っているか（1 = 持つ。kiritan）。持つときは、閉じた所でだけ
  // 表面に固定した細かい成分（lidRatio・strong）を効かせない。元の上まぶたのまつ毛の線が、閉じた目の縁取りとして残らないように
  lidClosedDetail?: number;
  // まぶたを、開いた線と閉じた線の間の補間で下ろす割合（1 = 補間。kiritan）。既定の下ろし方（列ごとに開きの平方根で下ろす）は、
  // 目頭・目尻の角が急な目で、閉じる途中の縁の両端が鉤の形に反る
  lidCloseByLerp?: number;
  // 上まぶたの影とまつげを固定の層（strong の G）として掛ける（1 = 掛ける。kiritan・耳飾りの少女）
  lidShadeLayer?: number;
  // 目の開いた範囲の縁の幅を、まぶたの線に直角な向きで測る（1 のとき）。目の端の急な線で縁が硬くならないように
  visibleSlopeAware?: number;
  // まぶたの上のひびを、下の暗さで弱める割合（既定 1）
  lidRatioDamp?: number;
  // 両目の虹彩とハイライトの層をまとめた 1 枚の画像（シェーダーが読めるテクスチャは 16 枚までなので）
  atlas: { file: string; width: number; height: number };
};

// 1 枚の絵の設定。tools/paintings/prepare.py が data/paintings/<id>.json に書き出す
export type Painting = {
  id: string;
  title: string;
  artist: string;
  source: { url: string; license: string };
  physicalSizeCm: { width: number; height: number };
  // 元画像（と目元の画像）の 1cm あたりの px
  pxPerCm: number;
  // 虹彩を見る人の方へ動かす倍率 k（絵ごと。無ければ段階 1 で決めた 2.5。?gazeK= で上書き）
  gazeK?: number;
  // 顔が横を向いた絵で、奥の目の横の動きを、目の開きの横幅の比で縮める（耳飾りの少女。2026-12-11 のユーザーの指摘
  // 「顔面の角度的に右目が動きすぎると違和感」）。奥の目は開きが縮んで見えるので、同じ px 動かすと動きすぎて見える
  gazeForeshorten?: boolean;
  // 視線の基準（見ている人が正面にいるとき・安静時の虹彩の位置）の、描かれた位置からの両目に共通のずれ px。
  // 無ければ描かれた位置（描かれた人がこちらを見ている絵）。kiritan は描かれた視線が横を向いているので、
  // 顔の向きから求めた「まっすぐこちらを見る位置」へのずれを置く。両目を同じ量動かし、描かれた両目の関係を保つ
  restOffsetPx?: { x: number; y: number };
  // 眼球の半径 px（目元の画像の座標）。描かれた目の大きさ（目の開きの幅 × 0.41。人の目は開きの幅 約 29mm・眼球の半径 12mm）から決める。
  // 無ければ 1.2cm × pxPerCm（等身大とみなす）
  eyeballRadiusPx?: number;
  eyes: EyeGeometry[];
  base: { file: string; width: number; height: number };
  eyeRegion: {
    file: string;
    width: number;
    height: number;
    rect: NormalizedRect;
  };
  eyeLayers?: EyeLayers;
};

// 目が動く絵
export const paintings: Painting[] = [
  monaLisa as Painting,
  pearlEarring as Painting,
  kiritan as Painting,
];

export function findPainting(id: string | null): Painting {
  return paintings.find((p) => p.id === id) ?? paintings[0];
}

// ひび割れの凹凸の法線マップ（tools/paintings/make_craquelure_normal.py が書き出す）
export function craquelureNormalFile(painting: Painting): string {
  return `/paintings/${painting.id}/craquelure-normal.webp`;
}
