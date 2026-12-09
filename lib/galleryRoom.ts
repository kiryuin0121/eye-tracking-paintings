// 展示室（段階 5a）。実際の美術館の 1 室のように、4 面の壁に絵が掛かっている。
// 目が動く作品（止まって鑑賞する枠）は、目玉として左右に広い余白を取る。他はダミーの絵（パブリックドメインの名画）。
// 長さは cm。モナリザの絵の面の中心が原点（段階 4 までの座標をそのまま使う）。y が上、+z が部屋の手前
//
//   上から見た図（+z が下）
//          奥の壁（z = BACK_WALL_Z）
//     [カスティリオーネ] [モナリザ] [キルトの袖]
//   左の壁                               右の壁
//   [シャポー]                           [牛乳を注ぐ女]
//   [kiritan の枠]                       [耳飾りの少女]
//   [自画像]                             [天秤を持つ女]
//     [インファンタ][アルノルフィーニ] 入口 [笑う騎士][絵画芸術]
//          手前の壁（入口）

export type WallId = "back" | "right" | "front" | "left";

export type Wall = {
  id: WallId;
  // 壁の面の中心（cm）
  center: [number, number, number];
  // 部屋の内側を向く法線（水平）
  normal: [number, number, number];
  // 壁の長さ（左右）と高さ（cm）
  length: number;
  height: number;
};

export type FrameStyle = "gilt" | "giltNarrow" | "ebony" | "walnut";

export type Hanging = {
  id: string;
  wall: WallId;
  // 壁の中心から、部屋の中から見て右への距離（cm）
  along: number;
  // 絵の中心の床からの高さ（cm）
  centerHeight: number;
  // stop: 止まって鑑賞する枠（目が動く作品か、その予定の枠）。dummy: 通り過ぎる絵
  kind: "stop" | "dummy";
  title: string;
  artist: string;
  // 絵の実寸（cm）
  sizeCm: { width: number; height: number };
  // 目の動かない画像（public/paintings/gallery/）。目が動く作品（モナリザ）は null
  image: string | null;
  frame: FrameStyle | null;
};

// 部屋の寸法（cm）。小さめの長方形の展示室
export const ROOM = { width: 1000, depth: 700, height: 450 };
// 絵を掛ける高さと、壁の上端の仕上げ（2026-12-09、批評役 2 体が案を撮り比べて合意した値）。
// 天井 4.5m の部屋で一般的な基準（中心 150〜155cm）だと、絵の上に 2m 以上の空白が残り、絵が低く見えた。
// 高さの数値を上げるより、床から 380cm の廻り縁と、その上の柄の無いフリーズで壁の見かけの高さを区切るほうが効く
// （天井際のコーニスの案は、断面が読めず暗い帯にしか見えなかった）
const STOP_CENTER_CM = 165;
const SMALL_CENTER_CM = 168;
// 大きな絵（高さ 100cm 前後以上）は、下端をそろえて高く掛ける（高い天井の宮殿の展示室の掛け方）
const LARGE_BOTTOM_CM = 120;
// 壁付けのブラケットの笠の中心の高さ（床から）。電気工事で部屋の中は同じ高さにそろえる。
// 初期の鑑賞位置の画面の上端（約 269cm）に、笠も下向きの光も入らない高さ
export const SCONCE_HEIGHT_CM = 305;
// 廻り縁の下端の高さ（床から）と、その上のフリーズの色
export const PICTURE_RAIL_CM = 380;
export const FRIEZE_COLOR = "#1c2438";

// 通り過ぎる絵（ダミー）の中心の高さ。height は絵の実寸の高さ。大きな絵は下端をそろえて高く
function dummyCenterHeight(height: number) {
  return Math.max(SMALL_CENTER_CM, LARGE_BOTTOM_CM + height / 2);
}

// モナリザ（原点）の中心の床からの高さ
export const EYE_LINE_CM = STOP_CENTER_CM;
export const FLOOR_Y = -EYE_LINE_CM;
// 立って鑑賞する人の目の高さ（床から、cm）。成人の立った目の高さの平均に近い値
export const VIEWER_EYE_HEIGHT_CM = 160;
// 奥の壁の面の z。モナリザの額縁の裏（-2.55）→ 掛ける隙間 1.5 → 台座の厚み 5 の奥（components/canvas/Gallery.tsx）
export const BACK_WALL_Z = -9.05;
// 入口（手前の壁の中央）
export const DOORWAY = { width: 150, height: 270 };

const wallCenterY = FLOOR_Y + ROOM.height / 2;
const frontZ = BACK_WALL_Z + ROOM.depth;
const midZ = BACK_WALL_Z + ROOM.depth / 2;

export const WALLS: Wall[] = [
  {
    id: "back",
    center: [0, wallCenterY, BACK_WALL_Z],
    normal: [0, 0, 1],
    length: ROOM.width,
    height: ROOM.height,
  },
  {
    id: "right",
    center: [ROOM.width / 2, wallCenterY, midZ],
    normal: [-1, 0, 0],
    length: ROOM.depth,
    height: ROOM.height,
  },
  {
    id: "front",
    center: [0, wallCenterY, frontZ],
    normal: [0, 0, -1],
    length: ROOM.width,
    height: ROOM.height,
  },
  {
    id: "left",
    center: [-ROOM.width / 2, wallCenterY, midZ],
    normal: [1, 0, 0],
    length: ROOM.depth,
    height: ROOM.height,
  },
];

export function findWall(id: WallId): Wall {
  const wall = WALLS.find((w) => w.id === id);
  if (!wall) throw new Error(`壁 ${id} がありません`);
  return wall;
}

// 壁の向き（y 軸まわりの回転、ラジアン）。PlaneGeometry の表（+z）を法線へ向ける
export function wallYaw(wall: Wall): number {
  return Math.atan2(wall.normal[0], wall.normal[2]);
}

const dummy = (
  id: string,
  wall: WallId,
  along: number,
  title: string,
  artist: string,
  width: number,
  height: number,
  frame: FrameStyle,
): Hanging => ({
  id,
  wall,
  along,
  centerHeight: dummyCenterHeight(height),
  kind: "dummy",
  title,
  artist,
  sizeCm: { width, height },
  image: `/paintings/gallery/${id}.webp`,
  frame,
});

export const HANGINGS: Hanging[] = [
  {
    id: "mona-lisa",
    wall: "back",
    along: 0,
    centerHeight: EYE_LINE_CM,
    kind: "stop",
    title: "モナ・リザ",
    artist: "レオナルド・ダ・ヴィンチ",
    sizeCm: { width: 53, height: 77 },
    image: null,
    frame: null,
  },
  dummy(
    "castiglione",
    "back",
    -310,
    "バルダッサーレ・カスティリオーネの肖像",
    "ラファエロ",
    67,
    82,
    "gilt",
  ),
  dummy(
    "quilted-sleeve",
    "back",
    310,
    "キルトの袖の男の肖像",
    "ティツィアーノ",
    66,
    81,
    "gilt",
  ),
  dummy(
    "milkmaid",
    "right",
    -230,
    "牛乳を注ぐ女",
    "フェルメール",
    41,
    45.5,
    "ebony",
  ),
  {
    id: "girl-with-a-pearl-earring",
    wall: "right",
    along: 0,
    centerHeight: EYE_LINE_CM,
    kind: "stop",
    title: "真珠の耳飾りの少女",
    artist: "フェルメール",
    sizeCm: { width: 39, height: 44.5 },
    // 目が動くのは段階 9 から。それまでは目の動かない画像
    image: "/paintings/gallery/girl-with-a-pearl-earring.webp",
    frame: "giltNarrow",
  },
  dummy(
    "woman-holding-a-balance",
    "right",
    230,
    "天秤を持つ女",
    "フェルメール",
    35.5,
    39.7,
    "ebony",
  ),
  dummy(
    "laughing-cavalier",
    "front",
    -200,
    "笑う騎士",
    "フランス・ハルス",
    67.3,
    83,
    "gilt",
  ),
  dummy(
    "art-of-painting",
    "front",
    -370,
    "絵画芸術",
    "フェルメール",
    100,
    120,
    "ebony",
  ),
  dummy(
    "arnolfini",
    "front",
    200,
    "アルノルフィーニ夫妻の肖像",
    "ヤン・ファン・エイク",
    60,
    82.2,
    "walnut",
  ),
  dummy(
    "infanta-margarita",
    "front",
    370,
    "青いドレスのマルガリータ王女",
    "ベラスケス",
    107,
    127,
    "gilt",
  ),
  dummy(
    "rembrandt-self-portrait",
    "left",
    -230,
    "自画像",
    "レンブラント",
    66,
    84.5,
    "gilt",
  ),
  {
    id: "kiritan",
    wall: "left",
    along: 0,
    centerHeight: EYE_LINE_CM,
    kind: "stop",
    // kiritan の画像が届くまでの仮の絵
    title: "白貂を抱く貴婦人（kiritan の枠の仮の絵）",
    artist: "レオナルド・ダ・ヴィンチ",
    sizeCm: { width: 39, height: 54 },
    image: "/paintings/gallery/lady-with-an-ermine.webp",
    frame: "giltNarrow",
  },
  dummy(
    "chapeau-de-paille",
    "left",
    230,
    "麦わら帽子",
    "ルーベンス",
    54.6,
    79,
    "walnut",
  ),
];

// 止まって鑑賞する順（壁沿いに一周する順）
export const STOP_ORDER = ["mona-lisa", "girl-with-a-pearl-earring", "kiritan"];

export function findHanging(id: string | null): Hanging | null {
  return HANGINGS.find((h) => h.id === id) ?? null;
}

// 部屋の中から壁を見たときの右向き（= 見る向き × 上 = -法線 × 上）。PlaneGeometry の +x を wallYaw で回した向きと同じ
export function wallRight(wall: Wall): [number, number, number] {
  return [wall.normal[2], 0, -wall.normal[0]];
}

// 掛けた絵の、壁の面の上の中心（cm）と向き
export function hangingPlacement(
  hanging: Hanging,
  wall: Wall = findWall(hanging.wall),
) {
  const yaw = wallYaw(wall);
  const right = wallRight(wall);
  const y = FLOOR_Y + hanging.centerHeight;
  const position: [number, number, number] = [
    wall.center[0] + right[0] * hanging.along,
    y,
    wall.center[2] + right[2] * hanging.along,
  ];
  return { wall, yaw, position, normal: wall.normal };
}

// 天井の高さ（y）。スポットライトは天井のレールに付ける
export const CEILING_Y = FLOOR_Y + ROOM.height;
// スポットライトの向き: 絵の中心の少し下を、左上の手前から照らす（段階 2 で決めた角度）。
// 額縁の上端から 120cm 上・絵から 130cm 手前・左へ 40cm の点を通る向きのまま、天井のレールまで延ばす
const SPOT_LEFT_CM = 40;
const SPOT_ABOVE_FRAME_CM = 120;
const SPOT_OUT_CM = 130;
// 器具の光の出る所は、天井から少し下
const SPOT_BELOW_CEILING_CM = 12;

type Vec3 = [number, number, number];

// 壁の座標（右・上・手前、cm）から部屋の座標へ
export function wallToWorld(
  wall: Wall,
  origin: Vec3,
  [right, up, out]: [number, number, number],
): Vec3 {
  const r = wallRight(wall);
  return [
    origin[0] + r[0] * right + wall.normal[0] * out,
    origin[1] + up,
    origin[2] + r[2] * right + wall.normal[2] * out,
  ];
}

// 掛けた絵を照らすスポットライトの位置と狙う点（部屋の座標）。
// frameCenter は額縁の面の中心（部屋の座標）、frameOuter は額縁の外形
export function hangingSpotGeometry(
  wall: Wall,
  frameCenter: Vec3,
  frameOuter: { width: number; height: number },
  spread: number,
) {
  const targetUp = -frameOuter.height * 0.08;
  const target = wallToWorld(wall, frameCenter, [0, targetUp, 0]);
  const rise = frameOuter.height / 2 + SPOT_ABOVE_FRAME_CM - targetUp;
  const scale =
    (CEILING_Y - SPOT_BELOW_CEILING_CM - (frameCenter[1] + targetUp)) / rise;
  const position = wallToWorld(wall, target, [
    -SPOT_LEFT_CM * scale,
    rise * scale,
    SPOT_OUT_CM * scale,
  ]);
  const distance = Math.hypot(
    position[0] - target[0],
    position[1] - target[1],
    position[2] - target[2],
  );
  // 光の広がり: 額縁の半対角線 × spread の円を照らす
  const radius = (Math.hypot(frameOuter.width, frameOuter.height) / 2) * spread;
  // 光が額縁の縁をかすめて壁に落とす影の向き（壁の上の cm / 手前へ 1cm あたり）
  const lean = {
    x: (SPOT_LEFT_CM * scale) / (SPOT_OUT_CM * scale),
    y: -rise / SPOT_OUT_CM,
  };
  return {
    position,
    target,
    distance,
    angle: Math.atan(radius / distance),
    lean,
  };
}
