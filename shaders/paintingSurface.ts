import type { Texture } from "three";
import { Fn, float, min, mix, smoothstep, texture, uv, vec2 } from "three/tsl";
import type { NormalizedRect } from "@/lib/paintings";

// 絵全体（縮めた画像）の上に、目元だけ元の解像度の画像を重ねる。
// 目元の画像の縁は少しずつ混ぜて、解像度の違いによる境目を見せない
export function paintingSurfaceColor(
  baseMap: Texture,
  eyeMap: Texture,
  eyeRect: NormalizedRect,
) {
  return Fn(() => {
    const p = uv();
    const base = texture(baseMap, p);

    // three.js の uv は左下が原点、eyeRect は画像の左上が原点なので、縦を反転して合わせる
    const imageY = float(1).sub(p.y);
    const local = vec2(
      p.x.sub(eyeRect.x).div(eyeRect.width),
      imageY.sub(eyeRect.y).div(eyeRect.height),
    );

    // 目元の範囲の縁からの距離（範囲の外では負になる）
    const edge = min(
      min(local.x, float(1).sub(local.x)),
      min(local.y, float(1).sub(local.y)),
    );
    const weight = smoothstep(0, 0.08, edge);

    const eyes = texture(
      eyeMap,
      vec2(local.x, float(1).sub(local.y)).clamp(0, 1),
    );
    return mix(base, eyes, weight);
  })();
}
