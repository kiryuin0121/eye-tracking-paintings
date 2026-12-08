import type { Texture } from "three";
import {
  abs,
  Fn,
  float,
  length,
  min,
  mix,
  smoothstep,
  step,
  texture,
  uniform,
  uv,
  vec2,
} from "three/tsl";
import { type Node, Vector2 } from "three/webgpu";
import type { Painting } from "@/lib/paintings";

type FloatNode = Node<"float">;

// 1 次元の伸び縮み。lo と hi は動かさず、from にあったものが to に来るようにする。
// 画面上の位置 v で、元の画像のどこを読めばよいかを返す（to の前後で別々の比率で伸縮する）
function stretch(
  v: FloatNode,
  lo: FloatNode,
  hi: FloatNode,
  from: FloatNode,
  to: FloatNode,
) {
  const before = lo.add(v.sub(lo).mul(from.sub(lo)).div(to.sub(lo).max(1)));
  const after = hi.sub(hi.sub(v).mul(hi.sub(from)).div(hi.sub(to).max(1)));
  return mix(after, before, step(v, to));
}

// 絵の表面の色。
// 1. 絵全体（縮めた画像）の上に、目元だけ元の解像度の画像を重ねる（縁は少しずつ混ぜる）
// 2. 段階 1 の試作: 目の開いた範囲の中を伸び縮みさせて虹彩を動かす（UV ずらしの一種）
//    白目も一緒に伸び縮みする粗い方法。質は段階 3・4 の虹彩レイヤーで作り直す
// 3. 段階 1 の試作: まぶた色の帯を下ろすだけの、粗いまばたき
export function createPaintingSurface(
  baseMap: Texture,
  eyeMap: Texture,
  painting: Painting,
) {
  const { rect, width: cropW, height: cropH } = painting.eyeRegion;

  const uniforms = {
    // 目ごとの虹彩のずれ（目元の画像の px、右と下が正）
    offsets: painting.eyes.map(() => uniform(new Vector2())),
    // まぶたの開き具合（1 = 開いている）
    lidOpen: uniform(1),
  };

  const colorNode = Fn(() => {
    const p = uv();
    const base = texture(baseMap, p);

    // three.js の uv は左下が原点、rect は画像の左上が原点なので、縦を反転して合わせる
    const imageY = float(1).sub(p.y);
    const local = vec2(
      p.x.sub(rect.x).div(rect.width),
      imageY.sub(rect.y).div(rect.height),
    );
    const edge = min(
      min(local.x, float(1).sub(local.x)),
      min(local.y, float(1).sub(local.y)),
    );
    const weight = smoothstep(0, 0.08, edge);

    // 目元の画像の px（左上が原点）
    const q = local.mul(vec2(cropW, cropH));

    // 目の開いた範囲（楕円）の中心からの距離。1 が楕円の縁
    const ellipseDistance = (eye: Painting["eyes"][number]) =>
      length(
        q
          .sub(vec2(eye.opening.x, eye.opening.y))
          .div(vec2(eye.opening.radiusX, eye.opening.radiusY)),
      );

    // 虹彩を動かす: 目の開いた範囲（楕円）の中で、行ごと（と列ごと）に伸び縮みさせる。
    // 目頭と目尻（楕円の端）は固定し、虹彩の中心だけを目標の位置へ動かす。
    // 端を固定するので、目の外の肌の色を目の中へ引き込まない
    const sampleX = float(q.x).toVar();
    const sampleY = float(q.y).toVar();
    painting.eyes.forEach((eye, i) => {
      const o = eye.opening;
      const offset = uniforms.offsets[i];

      // 横: この行での楕円の左右の端
      const rowY = float(q.y).sub(o.y).div(o.radiusY);
      const halfWidth = float(o.radiusX).mul(
        float(1).sub(rowY.mul(rowY)).max(0).sqrt(),
      );
      const left = float(o.x).sub(halfWidth);
      const right = float(o.x).add(halfWidth);
      const marginX = halfWidth.mul(0.15).add(1);
      const fromX = float(eye.iris.x).clamp(
        left.add(marginX),
        right.sub(marginX),
      );
      const toX = float(eye.iris.x)
        .add(offset.x)
        .clamp(left.add(marginX), right.sub(marginX));
      const insideRow = step(abs(float(q.x).sub(o.x)), halfWidth);
      sampleX.assign(
        mix(sampleX, stretch(float(q.x), left, right, fromX, toX), insideRow),
      );

      // 縦: この列での楕円の上下の端
      const columnX = float(q.x).sub(o.x).div(o.radiusX);
      const halfHeight = float(o.radiusY).mul(
        float(1).sub(columnX.mul(columnX)).max(0).sqrt(),
      );
      const top = float(o.y).sub(halfHeight);
      const bottom = float(o.y).add(halfHeight);
      const marginY = halfHeight.mul(0.15).add(1);
      const fromY = float(eye.iris.y).clamp(
        top.add(marginY),
        bottom.sub(marginY),
      );
      const toY = float(eye.iris.y)
        .add(offset.y)
        .clamp(top.add(marginY), bottom.sub(marginY));
      const insideColumn = step(abs(float(q.y).sub(o.y)), halfHeight);
      sampleY.assign(
        mix(
          sampleY,
          stretch(float(q.y), top, bottom, fromY, toY),
          insideColumn,
        ),
      );
    });
    // 目元の画像の px を、目元の画像の uv（左下が原点）に戻して読む
    const sampleUv = vec2(sampleX, sampleY).div(vec2(cropW, cropH));
    const color = texture(
      eyeMap,
      vec2(sampleUv.x, float(1).sub(sampleUv.y)).clamp(0, 1),
    ).toVar();

    // 粗いまばたき: 上まぶたの線より上を、目の上の肌の色で覆う
    for (const eye of painting.eyes) {
      const o = eye.opening;
      const inside = float(1).sub(smoothstep(0.95, 1.1, ellipseDistance(eye)));
      const lidY = float(o.y - o.radiusY * 1.15).add(
        float(1)
          .sub(uniforms.lidOpen)
          .mul(o.radiusY * 2.3),
      );
      const covered = float(1)
        .sub(smoothstep(lidY.sub(3), lidY.add(3), q.y))
        .mul(inside);
      // 目の上（まぶたの肌）の色を、同じ横位置から読む
      const skinV = 1 - (o.y - o.radiusY * 1.9) / cropH;
      const skin = texture(eyeMap, vec2(q.x.div(cropW), skinV));
      color.assign(mix(color, skin, covered));

      // まぶたの縁（まつ毛の影）。閉じかけているときだけ
      const closing = float(1).sub(step(0.999, uniforms.lidOpen));
      const lash = float(1)
        .sub(smoothstep(0, 6, abs(q.y.sub(lidY))))
        .mul(inside)
        .mul(closing);
      color.assign(mix(color, color.mul(0.45), lash.mul(0.8)));
    }

    return mix(base, color, weight);
  })();

  return { colorNode, uniforms };
}
