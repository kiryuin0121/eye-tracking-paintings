import { color } from "three/tsl";
import {
  BackSide,
  BoxGeometry,
  CircleGeometry,
  Mesh,
  MeshBasicNodeMaterial,
  PlaneGeometry,
  Scene,
} from "three/webgpu";

// 映り込み用の「暗い展示室」。PMREM に変えて scene.environment に使う。
// 額縁の金やニスの光沢に映るのは、絵の前（見ている人の側）の空間なので、
// 暗い部屋に、天井の照明器具（小さく強い光）と、照らされた床や向かいの壁（弱く広い光）を置く。
// 汎用の RoomEnvironment（明るい灰色の箱の部屋）だと、暗い美術館と関係の無い映り込みになる
export function createGalleryEnvironmentScene(): Scene {
  const scene = new Scene();
  const emissive = (hex: string, strength: number) => {
    const material = new MeshBasicNodeMaterial();
    material.colorNode = color(hex).mul(strength);
    return material;
  };

  // 部屋（内側から見る箱）。暗い灰みの紺
  const room = new Mesh(
    new BoxGeometry(12, 5, 12),
    (() => {
      // わずかに暖かい暗さ（冷たい灰だと、影になった金がオリーブ色にくすむ）
      const material = emissive("#14110e", 1);
      material.side = BackSide;
      return material;
    })(),
  );
  room.position.y = 1;
  scene.add(room);

  // 天井の照明器具（ライティングダクトに並ぶスポット）。金の稜線に小さな強い光の点として映る
  const fixturePositions: [number, number, number][] = [
    [0, 3.4, 1.3],
    [-1.6, 3.4, 1.6],
    [1.6, 3.4, 1.6],
    [-3.2, 3.4, 2.2],
    [3.2, 3.4, 2.2],
  ];
  for (const [x, y, z] of fixturePositions) {
    const fixture = new Mesh(
      new CircleGeometry(0.1, 24),
      emissive("#ffe3bf", 90),
    );
    fixture.position.set(x, y, z);
    fixture.lookAt(0, 0, 0);
    scene.add(fixture);
  }

  // 照らされた床（見ている人の足元に落ちた光の溜まり）。金の下向きの面にやわらかい明るさとして映る
  const floorPool = new Mesh(new PlaneGeometry(3, 2), emissive("#3a3128", 2.2));
  floorPool.rotation.x = -Math.PI / 2;
  floorPool.position.set(0, -1.4, 1.8);
  scene.add(floorPool);

  // 向かいの壁にこぼれた光（ほかの展示を照らす光）
  const oppositeWall = new Mesh(
    new PlaneGeometry(4, 2),
    emissive("#262422", 1),
  );
  oppositeWall.position.set(0, 0.6, 5.9);
  oppositeWall.rotation.y = Math.PI;
  scene.add(oppositeWall);

  return scene;
}

// ニスの層だけが映す展示室（絵の材質が PMREM にして、反射の方向で読む。shaders/varnishedPanel.ts）。
// 目の高さから斜めに絵を見ると、ニスに映るのは背後の向かいの壁とそこに掛かった照らされた展示で、
// これが、絵の面をやわらかく流れる鈍い艶になる。部屋全体の環境（上）をここまで明るくすると、
// 壁紙や台座、金まで明るく平板になるので、ニスの層だけに分けてある
export function createVarnishEnvironmentScene(): Scene {
  const scene = new Scene();
  const emissive = (hex: string, strength: number) => {
    const material = new MeshBasicNodeMaterial();
    material.colorNode = color(hex).mul(strength);
    return material;
  };

  const room = new Mesh(new BoxGeometry(12, 5, 12), emissive("#14110e", 1));
  (room.material as MeshBasicNodeMaterial).side = BackSide;
  room.position.y = 1;
  scene.add(room);

  // 向かいの壁は暗いまま（明るい面を広く置くと、映り込みが平均されて一様な霞になる）。
  // 映るのは、スポットで照らされた展示と、その周りの壁の光だまりだけにする
  const wall = new Mesh(new PlaneGeometry(12, 3.2), emissive("#1e1a16", 1));
  wall.position.set(0, 0.6, 5.9);
  wall.rotation.y = Math.PI;
  scene.add(wall);

  // 向かいの壁に掛かった、スポットで照らされた展示（小さな明るい矩形）。
  // 美術館は、鑑賞の角度（正面から左右 30 度程度）で照り返しが絵にかからないように配置する。
  // ここでは、反射の先が展示に当たるのは約 35〜45 度から見たときだけにする（それより浅い角度の先は暗い）。
  // 高さは仰角 約 8〜15 度: 目の高さから見たとき、照り返しが顔ではなく、絵の上の空に落ちる
  for (const x of [-5.2, 5.2]) {
    // 光だまり（展示の周りの、スポットに照らされた壁）
    const pool = new Mesh(
      new CircleGeometry(0.9, 32),
      emissive("#3a3128", 1.5),
    );
    pool.position.set(x, 1.8, 5.9);
    pool.rotation.y = Math.PI;
    scene.add(pool);
    // 照らされた展示
    const panel = new Mesh(
      new PlaneGeometry(0.8, 1.0),
      emissive("#b89868", 10),
    );
    panel.position.set(x, 1.75, 5.88);
    panel.rotation.y = Math.PI;
    scene.add(panel);
  }

  // 照らされた床
  const floor = new Mesh(new PlaneGeometry(12, 6), emissive("#3a3128", 0.6));
  floor.rotation.x = -Math.PI / 2;
  floor.position.set(0, -1.4, 3);
  scene.add(floor);
  return scene;
}
