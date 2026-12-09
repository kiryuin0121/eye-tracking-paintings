import {
  DataTexture,
  DataUtils,
  HalfFloatType,
  LinearFilter,
  LinearMipmapLinearFilter,
  RepeatWrapping,
  RGBAFormat,
} from "three";
import { texture, vec2 } from "three/tsl";
import type { Node } from "three/webgpu";

// 読み込み時に 1 回だけ計算しておく、繰り返すノイズのテクスチャ（2026-12-10、性能の改善）。
// 材質の中で 3 次元のパーリンノイズ（mx_noise_float）を毎画素計算すると重い
// （壁紙の 4 回の多重ノイズだけで、1 フレームの GPU の時間の 2 割、約 4.8ms かかっていた）。
// 同じ性質のノイズ（MaterialX の 2 次元パーリン、振幅の縮め方も同じ）をテクスチャから読む。
//
// チャンネル: R・G = 独立した 2 つのノイズ、B・A = それぞれの 3 オクターブの多重ノイズ
// （mx_fractal_noise_float の既定: 周波数 2 倍ずつ、振幅 0.5 倍ずつ）。値は -1〜1 付近
// 座標の 1 単位が格子 1 つ。PERIOD 単位で継ぎ目なく繰り返す

const SIZE = 256;
const PERIOD = 16; // 格子の数（1 格子 = 16 テクセル）

// 格子点の乱数（周期 PERIOD で繰り返す）
function latticeHash(x: number, y: number, seed: number) {
  const xi = ((x % PERIOD) + PERIOD) % PERIOD;
  const yi = ((y % PERIOD) + PERIOD) % PERIOD;
  let h = (xi * 374761393 + yi * 668265263 + seed * 2246822519) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return (h ^ (h >>> 16)) >>> 0;
}

// MaterialX の 2 次元の勾配（8 方向）
function gradient(h: number, x: number, y: number) {
  const k = h & 7;
  const u = k < 4 ? x : y;
  const v = 2 * (k < 4 ? y : x);
  return (k & 1 ? -u : u) + (k & 2 ? -v : v);
}

const fade = (t: number) => t * t * t * (t * (t * 6 - 15) + 10);

// MaterialX の 2 次元パーリンノイズ（mx_perlin_noise_float の 2 次元版、振幅の倍率 0.6616）
function perlin(x: number, y: number, seed: number) {
  const x0 = Math.floor(x);
  const y0 = Math.floor(y);
  const fx = x - x0;
  const fy = y - y0;
  const u = fade(fx);
  const v = fade(fy);
  const n00 = gradient(latticeHash(x0, y0, seed), fx, fy);
  const n10 = gradient(latticeHash(x0 + 1, y0, seed), fx - 1, fy);
  const n01 = gradient(latticeHash(x0, y0 + 1, seed), fx, fy - 1);
  const n11 = gradient(latticeHash(x0 + 1, y0 + 1, seed), fx - 1, fy - 1);
  const a = n00 + (n10 - n00) * u;
  const b = n01 + (n11 - n01) * u;
  return 0.6616 * (a + (b - a) * v);
}

function fractal(x: number, y: number, seed: number) {
  let sum = 0;
  let amplitude = 1;
  let frequency = 1;
  for (let i = 0; i < 3; i++) {
    sum += perlin(x * frequency, y * frequency, seed) * amplitude;
    amplitude *= 0.5;
    frequency *= 2;
  }
  return sum;
}

let cached: DataTexture | null = null;

function noiseTexture() {
  if (cached) return cached;
  const data = new Uint16Array(SIZE * SIZE * 4);
  const scale = PERIOD / SIZE;
  for (let j = 0; j < SIZE; j++) {
    for (let i = 0; i < SIZE; i++) {
      // テクセルの中心で計算する（線形補間で読んだ値が格子の位置とずれないように）
      const x = (i + 0.5) * scale;
      const y = (j + 0.5) * scale;
      const o = (j * SIZE + i) * 4;
      data[o] = DataUtils.toHalfFloat(perlin(x, y, 1));
      data[o + 1] = DataUtils.toHalfFloat(perlin(x, y, 2));
      data[o + 2] = DataUtils.toHalfFloat(fractal(x, y, 1));
      data[o + 3] = DataUtils.toHalfFloat(fractal(x, y, 2));
    }
  }
  const tex = new DataTexture(data, SIZE, SIZE, RGBAFormat, HalfFloatType);
  tex.wrapS = RepeatWrapping;
  tex.wrapT = RepeatWrapping;
  tex.magFilter = LinearFilter;
  // 遠くで細かいノイズがちらつかないように、縮小はミップマップで均す
  tex.minFilter = LinearMipmapLinearFilter;
  tex.generateMipmaps = true;
  tex.needsUpdate = true;
  cached = tex;
  return tex;
}

// ノイズを読む。p は格子の単位の座標（mx_noise_float に渡していた値と同じ尺度）。
// 戻り値: x・y = 独立した 2 つのノイズ、z・w = それぞれの多重ノイズ
export function noise4(p: Node<"vec2">) {
  return texture(noiseTexture(), p.div(PERIOD));
}

// 3 次元の位置を 2 次元のノイズの座標にする（彫刻の額縁のように、奥行きのある物の面でも伸びない向きへ投影）
export function project3(p: Node<"vec3">) {
  return p.xy.add(vec2(p.z.mul(0.62), p.z.mul(0.41)));
}
