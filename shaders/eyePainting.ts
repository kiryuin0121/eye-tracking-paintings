import type { Texture } from "three";
import {
  exp,
  Fn,
  float,
  luminance,
  max,
  min,
  mix,
  smoothstep,
  sRGBTransferEOTF,
  step,
  texture,
  uniform,
  uv,
  vec2,
  vec3,
} from "three/tsl";
import { type Node, Vector2 } from "three/webgpu";
import { eyeXRange, maxLidDrop } from "@/lib/eyeLids";
import type { Painting } from "@/lib/paintings";

type FloatNode = Node<"float">;

// 目元の層（段階 3 の tools/paintings/eye_layers.py が書き出したもの）
export type EyeLayerTextures = {
  under: Texture;
  ratio: Texture;
  strong: Texture;
  scratch: Texture;
  lidRatio: Texture;
  low: Texture;
  // 目ごとの虹彩の層（painting.eyes と同じ順）
  iris: Texture[];
  // まぶたの線の列ごとの y（lib/eyeLids.ts）
  lidProfile: Texture;
};

const smooth01 = (x: FloatNode) => smoothstep(0, 1, x);

// なめらかな min（k の幅で角を丸める）。下ろした弧が閉じた線に当たる所を折れ線にしない
const smoothMin = (a: FloatNode, b: FloatNode, k: number) => {
  const h = max(float(k).sub(a.sub(b).abs()), 0).div(k);
  return min(a, b).sub(h.mul(h).mul(k * 0.25));
};

// 下ろした弧が閉じた線に溶け込む幅 px
const LID_MEET_PX = 8;
// 閉じきったとき、下ろした暗い帯を肌の色に寄せる割合（帯のままだと、細く濃い切り抜きの線に見える）
const LID_BAND_LIGHTEN = 0.5;
// まぶたの陰の色ごとの強さ（赤は弱く、青は強く暗くして、赤茶の陰にする）
const LID_SHADE_TINT = vec3(0.8, 1, 1.25);
// 目頭・目尻から、まぶたを下ろす量が満ちるまでの幅 px
const LID_CORNER_TAPER_PX = 36;
// 下ろした量がこの px に届くまでに、まぶたの陰影を効かせ切る
const LID_GROW_PX = 10;
// 閉じたまぶたの、しわの側のゆるい陰と、面全体を暗くする量
const LID_CREASE_SHADE = 0.08;
const LID_CLOSED_DARKEN = 0.05;

// 絵の表面の色（段階 4）。
// 絵全体（縮めた画像）の上に、目元だけ層を合成した色を重ねる。合成の順は eye_layers.py の composite と同じ:
//   下地 under × 比 ratio → 虹彩（目の開いた範囲で切り抜く）→ まぶたを下ろす（× lidRatio）→ × 暗いひび strong → 白い傷 scratch
// 層の画像は、元の画像と同じ sRGB の値のまま計算し、最後に線形の色へ直す（Python の合成と同じ数になるように）
export function createEyePainting(
  baseMap: Texture,
  layers: EyeLayerTextures,
  painting: Painting,
) {
  const { rect, width: cropW, height: cropH } = painting.eyeRegion;
  const constants = painting.eyeLayers;
  if (!constants) throw new Error(`${painting.id} に目元の層がありません`);

  const uniforms = {
    // 目ごとの虹彩のずれ（目元の画像の px、右と下が正）
    offsets: painting.eyes.map(() => uniform(new Vector2())),
    // 目ごとの上まぶたを下ろす量（px）。0 = 描かれたまま、maxDrop[i] で閉じきる
    lidDrop: painting.eyes.map(() => uniform(0)),
    // 上まぶたが虹彩に落とす影の強さ（段階 4 の判断ポイントで決める）
    lidShadow: uniform(0),
  };

  // 目元の画像の px（左上が原点）で層を読む。層の画像は上下を反転して読み込まれている
  const read = (map: Texture, x: FloatNode, y: FloatNode) =>
    texture(map, vec2(x.div(cropW), float(1).sub(y.div(cropH))));

  // 目ごとの、閉じきるまでに下ろす量（px）
  const maxDrop = painting.eyes.map((eye) => maxLidDrop(eye, cropW));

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

    const qx = local.x.mul(cropW);
    const qy = local.y.mul(cropH);

    const under = read(layers.under, qx, qy).rgb;
    const out = under.mul(read(layers.ratio, qx, qy).rgb.mul(2)).toVar();
    const lidRatio = read(layers.lidRatio, qx, qy).rgb.mul(2);

    // まぶたの線（この列の y）
    const profile = texture(layers.lidProfile, vec2(qx.div(cropW), 0.5));
    const upper = profile.r;
    const lower = profile.g;
    const closed = profile.b;

    painting.eyes.forEach((eye, i) => {
      const [x0, x1] = eyeXRange(eye);
      const inEye = step(x0 - 1, qx).mul(step(qx, x1 + 1));
      // 列ごとに下ろす量は、その列の開き（閉じた線までの距離）の平方根に比例させる。
      // 弧のまま同じ量を下ろすと、両端が先に下まぶたに当たって目頭・目尻から閉じ（鉤の形）、
      // 開きに比例させると途中で縁がまっすぐになる。平方根はその間で、弧を保ったまま両端が遅れて動く
      const gap = max(closed.sub(upper), 0);
      // 目頭・目尻の近く（描かれた角の影）は、さらに動きを弱める。右の目の目頭は影が広く、縁が肌の上へはみ出したため
      const cornerTaper = gap
        .div(Math.max(maxDrop[i], 1))
        .clamp(0, 1)
        .sqrt()
        .mul(
          smooth01(min(qx.sub(x0), float(x1).sub(qx)).div(LID_CORNER_TAPER_PX)),
        );
      const drop = uniforms.lidDrop[i].mul(cornerTaper);
      const offset = uniforms.offsets[i];
      // いまの上まぶたの線: 開いた線を弧の形のまま下ろし、閉じた線（下まぶた）に当たったら沿わせる。
      // 2 本の線の間を補間すると、途中で縁がまっすぐになる（本物の上まぶたは閉じる途中も弧を保つ）
      const topNow = smoothMin(upper.add(drop), closed, LID_MEET_PX);
      // 閉じた度合い（0〜1）。閉じるにつれて縁をぼかし、帯を少し肌の色に寄せる
      const closing = uniforms.lidDrop[i]
        .div(Math.max(maxDrop[i], 1))
        .clamp(0, 1);

      // 虹彩: 目の開いた範囲（いまの上まぶたと下まぶたの間）でだけ見える。縁はやわらかく
      const visible = smooth01(
        qy.sub(topNow).div(constants.visibleSoftTopPx).add(0.5),
      )
        .mul(
          smooth01(lower.sub(qy).div(constants.visibleSoftBottomPx).add(0.5)),
        )
        .mul(inEye);
      const layer = eye.irisLayer;
      if (layer) {
        const lx = qx.sub(layer.x).sub(offset.x);
        const ly = qy.sub(layer.y).sub(offset.y);
        const iris = texture(
          layers.iris[i],
          vec2(lx.div(layer.size), float(1).sub(ly.div(layer.size))),
        );
        const insideLayer = step(0, lx)
          .mul(step(lx, layer.size - 1))
          .mul(step(0, ly))
          .mul(step(ly, layer.size - 1));
        const alpha = iris.a.mul(insideLayer).mul(visible);
        out.assign(mix(out, iris.rgb, alpha));
      }
      // 上まぶたが眼球に落とす影（いまの線のすぐ下ほど濃い）
      const depth = max(qy.sub(topNow), 0);
      out.assign(
        out.mul(
          float(1).sub(
            uniforms.lidShadow
              .mul(exp(depth.div(-12)))
              .mul(visible)
              // 元の絵の影は下地に描かれているので、まぶたを下ろした分だけ足す
              .mul(smooth01(max(topNow.sub(upper), 0).div(LID_GROW_PX))),
          ),
        ),
      );

      // まぶたを下ろす（eye_layers.py の lower_lid）
      const yo = upper;
      const yn = topNow;
      const shift = max(yn.sub(yo), 0);
      // 下ろした量に応じて、まぶたらしい陰影（内側へ読む、丸みの陰、肌に寄せる）を効かせる。
      // 下ろしていない所では元の絵とそろうので、元の縁と下ろした縁が二重にならない
      const grow = smooth01(shift.div(LID_GROW_PX));
      const crease = yo.sub(constants.lidBandPx + constants.lidSkinPx);
      const bandTop = yn.sub(constants.lidBandPx);
      const inBand = step(bandTop, qy);
      const srcBand = qy.sub(shift).sub(grow.mul(constants.lidEdgeInsetPx));
      const span = max(bandTop.sub(crease), 1);
      const srcSkin = crease.add(
        qy.sub(crease).mul(float(constants.lidSkinPx).div(span)),
      );
      const srcY = mix(srcSkin, srcBand, inBand);
      const t = qy.sub(crease).div(span).clamp(0, 1);
      const skin = read(layers.low, qx, crease).rgb;
      const lid = mix(
        read(layers.low, qx, srcY).rgb,
        skin,
        closing.mul(LID_BAND_LIGHTEN).mul(inBand),
      )
        .mul(
          // 陰は黒でなく肌の陰の色（赤茶）へ寄せる。黄土色の肌を一様に暗くすると、オリーブ色に転ぶ
          vec3(1).sub(
            LID_SHADE_TINT.mul(
              float(constants.lidRoundShade)
                .mul(mix(t.mul(t), float(1), inBand))
                // しわの側にもゆるい陰を足して、上・中央・閉じる線の丸みを作る
                .add(
                  float(LID_CREASE_SHADE)
                    .mul(closing)
                    .mul(float(1).sub(t).pow(2)),
                )
                // 閉じた面は、周りの肌より明るく浮きやすい
                .add(float(LID_CLOSED_DARKEN).mul(closing))
                .mul(grow),
            ),
          ),
        )
        .toVar();
      const edgeSoft = closing.add(1).mul(constants.lidEdgeSoftPx);
      const m = smooth01(yn.sub(qy).div(edgeSoft).add(0.5))
        .mul(step(crease, qy))
        .mul(smooth01(lower.sub(qy).div(4).add(0.5)))
        .mul(inEye);
      // 暗い所の粒を明るい肌に掛けると粗く強まるので、明るくなった分だけ振れ幅を抑える
      const damp = min(luminance(under).div(max(luminance(lid), 0.001)), 1);
      const fixed = vec3(1).add(lidRatio.sub(1).mul(damp));
      out.assign(mix(out, lid.mul(fixed), m));
    });

    // 暗いひびは明るさだけの比で、白い傷は元の色のまま、どちらも表面に固定
    out.assign(out.mul(read(layers.strong, qx, qy).r.mul(2)));
    const scratch = read(layers.scratch, qx, qy);
    out.assign(mix(out, scratch.rgb, scratch.a));

    // sRGBTransferEOTF の戻り値は型が付いていないので、vec3 として扱う
    const color = sRGBTransferEOTF(vec3(out.clamp(0, 1))) as Node<"vec3">;
    return mix(base.rgb, color, weight);
  })();

  return { colorNode, uniforms };
}
