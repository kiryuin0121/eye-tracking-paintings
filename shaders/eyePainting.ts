import type { Texture } from "three";
import {
  exp,
  Fn,
  float,
  length,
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
import { type Node, Vector2, Vector3, Vector4 } from "three/webgpu";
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
  // 両目の虹彩とハイライトの層をまとめた 1 枚（eyeLayers.atlas）
  atlas: Texture;
  // 閉じきったまぶたの L（耳飾りの少女。無い絵は low を渡し、移す量 0）
  lidClosed: Texture;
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
// 目の開いた範囲の縁の幅を線に直角にそろえるときの、傾きの上限（eye_layers.py の MAX_LINE_SLOPE と同じ）
const MAX_LINE_SLOPE = 6;
// 下ろした量がこの px に届くまでに、まぶたの陰影を効かせ切る
const LID_GROW_PX = 10;
// 閉じたまぶたの、しわの側のゆるい陰と、面全体を暗くする量
const LID_CREASE_SHADE = 0.08;
const LID_CLOSED_DARKEN = 0.05;

// 目は 2 つで固定（絵ごとの値はすべて uniform で渡し、目が動く絵が何枚あっても同じシェーダーを使う。段階 8）
export const EYE_COUNT = 2;

// 絵ごとの値。数値をシェーダーに書き込むと、絵ごとに別の（いちばん重い）シェーダーになり、
// 読み込みのコンパイルが絵の枚数だけ増える。ここで uniform にしておく
function paintingUniforms(painting: Painting) {
  const { rect, width: cropW, height: cropH } = painting.eyeRegion;
  const c = painting.eyeLayers;
  if (!c) throw new Error(`${painting.id} に目元の層がありません`);
  if (painting.eyes.length !== EYE_COUNT)
    throw new Error(`${painting.id} の目の数が ${EYE_COUNT} ではありません`);
  return {
    rect: uniform(new Vector4(rect.x, rect.y, rect.width, rect.height)),
    crop: uniform(new Vector2(cropW, cropH)),
    visibleSoft: uniform(
      new Vector2(c.visibleSoftTopPx, c.visibleSoftBottomPx),
    ),
    lidBandPx: uniform(c.lidBandPx),
    lidSkinPx: uniform(c.lidSkinPx),
    lidEdgeInsetPx: uniform(c.lidEdgeInsetPx),
    lidRoundShade: uniform(c.lidRoundShade),
    lidEdgeSoftPx: uniform(c.lidEdgeSoftPx),
    atlasSize: uniform(new Vector2(c.atlas.width, c.atlas.height)),
    highlightFollow: uniform(c.highlightFollow ?? 0.55),
    lidClosedAmount: uniform(c.lidClosedAmount ?? 0),
    lidClosedDetail: uniform(c.lidClosedDetail ?? 0),
    lidCloseByLerp: uniform(c.lidCloseByLerp ?? 0),
    lidShadeLayer: uniform(c.lidShadeLayer ?? 0),
    visibleSlopeAware: uniform(c.visibleSlopeAware ?? 0),
    lidRatioDamp: uniform(c.lidRatioDamp ?? 1),
    irisEdgePx: uniform(c.irisEdgePx ?? 14),
    irisShapeBlendPx: uniform(c.irisShapeBlendPx ?? 6),
    correctionLidFade: uniform(c.correctionLidFade ?? 0.25),
    eyes: painting.eyes.map((eye) => {
      const [x0, x1] = eyeXRange(eye);
      const layer = eye.irisLayer;
      return {
        xRange: uniform(new Vector2(x0, x1)),
        // 閉じきるまでに下ろす量（px）。0 で割らないよう 1 以上
        maxDrop: uniform(Math.max(maxLidDrop(eye, cropW), 1)),
        // 虹彩の層の位置と大きさ（px）。層が無い目は大きさ 0（読まない）
        iris: uniform(
          new Vector4(layer?.x ?? 0, layer?.y ?? 0, layer?.size ?? 0, 0),
        ),
        // 層の中での虹彩の中心と半径。半径 0 は「層の不透明度をそのまま使う」（モナリザ）
        irisShape: uniform(
          new Vector3(
            layer?.shape?.[0] ?? 0,
            layer?.shape?.[1] ?? 0,
            layer?.shape?.[2] ?? 0,
          ),
        ),
        // アトラスの中での、虹彩とハイライトの層の左上 (x, y, ハイライトの x, ハイライトの y)
        atlas: uniform(
          new Vector4(
            layer?.atlas[0] ?? 0,
            layer?.atlas[1] ?? 0,
            eye.highlightLayer?.atlas[0] ?? 0,
            eye.highlightLayer?.atlas[1] ?? 0,
          ),
        ),
        // 描かれた位置の補正の層（元の絵 ÷ 合成の比）の位置・大きさと、アトラスの中の左上。無い目は大きさ 0
        correction: uniform(
          new Vector4(
            eye.correctionLayer?.x ?? 0,
            eye.correctionLayer?.y ?? 0,
            eye.correctionLayer?.size ?? 0,
            0,
          ),
        ),
        correctionAtlas: uniform(
          new Vector2(
            eye.correctionLayer?.atlas[0] ?? 0,
            eye.correctionLayer?.atlas[1] ?? 0,
          ),
        ),
        // ハイライトの層の位置と大きさ（px）。無い目は大きさ 0（読まない）
        highlight: uniform(
          new Vector4(
            eye.highlightLayer?.x ?? 0,
            eye.highlightLayer?.y ?? 0,
            eye.highlightLayer?.size ?? 0,
            0,
          ),
        ),
      };
    }),
  };
}

// 絵の表面の色（段階 4）。
// 絵全体（縮めた画像）の上に、目元だけ層を合成した色を重ねる。合成の順は eye_layers.py の composite と同じ:
//   下地 under × 比 ratio → 虹彩（目の開いた範囲で切り抜く）→ まぶたを下ろす（× lidRatio）→ × 暗いひび strong → 白い傷 scratch
// 層の画像は、元の画像と同じ sRGB の値のまま計算し、最後に線形の色へ直す（Python の合成と同じ数になるように）
export function createEyePainting(
  baseMap: Texture,
  layers: EyeLayerTextures,
  painting: Painting,
) {
  const u = paintingUniforms(painting);
  const rect = { x: u.rect.x, y: u.rect.y, width: u.rect.z, height: u.rect.w };
  const cropW = u.crop.x;
  const cropH = u.crop.y;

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
    // 閉じた目の画像（細かい成分まで持つもの）で覆った度合い。覆った所では固定の細かい成分を掛けない
    const closedCover = float(0).toVar();

    // まぶたの線（この列の y）
    const profile = texture(layers.lidProfile, vec2(qx.div(cropW), 0.5));
    const upper = profile.r;
    const lower = profile.g;
    const closed = profile.b;
    // 線の傾き（±2 列の差）。目の開いた範囲の縁の幅を、線に直角な向きでそろえる（visibleSlopeAware の絵だけ）。
    // 縦だけで測ると、線が急に下りる目の端で横に縁がぼけず、硬い縁に見えた（eye_layers.py の line_slope_scale と同じ式）
    const profileL = texture(
      layers.lidProfile,
      vec2(qx.sub(2).div(cropW), 0.5),
    );
    const profileR = texture(
      layers.lidProfile,
      vec2(qx.add(2).div(cropW), 0.5),
    );
    const slopeValid = profileL.a.mul(profileR.a);
    const slopeScale = (a: FloatNode, b: FloatNode) => {
      // 2 乗は掛け算で（負の数の pow は WGSL で NaN になる）
      const slope = b
        .sub(a)
        .mul(0.25)
        .mul(slopeValid)
        .clamp(-MAX_LINE_SLOPE, MAX_LINE_SLOPE);
      return mix(
        float(1),
        float(1).add(slope.mul(slope)).sqrt(),
        u.visibleSlopeAware,
      );
    };
    const upperSoft = u.visibleSoft.x.mul(slopeScale(profileL.r, profileR.r));
    const lowerSoft = u.visibleSoft.y.mul(slopeScale(profileL.g, profileR.g));

    u.eyes.forEach((eye, i) => {
      const x0 = eye.xRange.x;
      const x1 = eye.xRange.y;
      const maxDrop = eye.maxDrop;
      const inEye = step(x0.sub(1), qx).mul(step(qx, x1.add(1)));
      // 列ごとに下ろす量は、その列の開き（閉じた線までの距離）の平方根に比例させる。
      // 弧のまま同じ量を下ろすと、両端が先に下まぶたに当たって目頭・目尻から閉じ（鉤の形）、
      // 開きに比例させると途中で縁がまっすぐになる。平方根はその間で、弧を保ったまま両端が遅れて動く
      const gap = max(closed.sub(upper), 0);
      // 目頭・目尻の近く（描かれた角の影）は、さらに動きを弱める。右の目の目頭は影が広く、縁が肌の上へはみ出したため
      const cornerTaper = gap
        .div(maxDrop)
        .clamp(0, 1)
        .sqrt()
        .mul(smooth01(min(qx.sub(x0), x1.sub(qx)).div(LID_CORNER_TAPER_PX)));
      const drop = uniforms.lidDrop[i].mul(cornerTaper);
      const offset = uniforms.offsets[i];
      // いまの上まぶたの線: 開いた線を弧の形のまま下ろし、閉じた線（下まぶた）に当たったら沿わせる。
      // 2 本の線の間を補間すると、途中で縁がまっすぐになる（本物の上まぶたは閉じる途中も弧を保つ）
      // 閉じた度合い（0〜1）。閉じるにつれて縁をぼかし、帯を少し肌の色に寄せる
      const closing = uniforms.lidDrop[i].div(maxDrop).clamp(0, 1);
      const topNow = mix(
        smoothMin(upper.add(drop), closed, LID_MEET_PX),
        // 補間（lidCloseByLerp）: 両端を共有する 2 本の線の間なので、縁は目頭から目尻まで 1 本の弧のまま
        upper.add(max(closed.sub(upper), 0).mul(closing)),
        u.lidCloseByLerp,
      );

      // 虹彩: 目の開いた範囲（いまの上まぶたと下まぶたの間）でだけ見える。縁はやわらかく
      const visible = smooth01(qy.sub(topNow).div(upperSoft).add(0.5))
        .mul(smooth01(lower.sub(qy).div(lowerSoft).add(0.5)))
        .mul(inEye);
      // 上まぶたが落とす影とまつげ（lidShadeLayer）。まぶたに付いて動かない。下地（白目）には strong の G を虹彩より先に、
      // 虹彩には strong の B（まつげの線の所だけ）を掛けて重ねる（eye_layers.py の composite と同じ順）
      const shadeOn = u.lidShadeLayer.mul(inEye);
      const shadeSample = read(layers.strong, qx, qy);
      out.assign(out.mul(mix(float(1), shadeSample.g, shadeOn)));
      const irisShade = mix(float(1), shadeSample.b, shadeOn);
      // 動いた虹彩の円盤（ハイライトを虹彩の外へ出さないため）と、丸い形へ移った度合い
      const irisDisc = float(1).toVar();
      const discBlend = float(0).toVar();
      {
        const size = eye.iris.z;
        const lx = qx.sub(eye.iris.x).sub(offset.x);
        const ly = qy.sub(eye.iris.y).sub(offset.y);
        const iris = texture(
          layers.atlas,
          vec2(
            eye.atlas.x.add(lx).div(u.atlasSize.x),
            float(1).sub(eye.atlas.y.add(ly).div(u.atlasSize.y)),
          ),
        );
        // 層の外（大きさ 0 の目はどこも外）は虹彩を重ねない
        const insideLayer = step(0, lx)
          .mul(step(lx, size.sub(1)))
          .mul(step(0, ly))
          .mul(step(ly, size.sub(1)));
        // 不透明度: 描かれた位置では層の値（元の絵から逆算した形）、ずれるにつれて丸い形（eye_layers.py の round_iris_alpha）
        const shape = eye.irisShape;
        const edge = u.irisEdgePx;
        const round = smooth01(
          shape.z
            .sub(edge.mul(0.4))
            .add(edge.mul(1.2))
            .sub(length(vec2(lx, ly).sub(shape.xy)))
            .div(edge.mul(1.2)),
        );
        const toRound = smooth01(length(offset).div(u.irisShapeBlendPx)).mul(
          step(0.5, shape.z),
        );
        const alpha = mix(iris.a, round, toRound).mul(insideLayer).mul(visible);
        out.assign(mix(out, iris.rgb.mul(irisShade), alpha));
        irisDisc.assign(mix(iris.a, round, toRound).mul(insideLayer));
        discBlend.assign(toRound);
      }
      {
        // 瞳のハイライト: 虹彩の上、まぶたの下。虹彩のずれの highlightFollow 倍だけ動く
        const hl = eye.highlight;
        const size = hl.z;
        const hx = qx.sub(hl.x).sub(offset.x.mul(u.highlightFollow));
        const hy = qy.sub(hl.y).sub(offset.y.mul(u.highlightFollow));
        const light = texture(
          layers.atlas,
          vec2(
            eye.atlas.z.add(hx).div(u.atlasSize.x),
            float(1).sub(eye.atlas.w.add(hy).div(u.atlasSize.y)),
          ),
        );
        const insideLayer = step(0, hx)
          .mul(step(hx, size.sub(1)))
          .mul(step(0, hy))
          .mul(step(hy, size.sub(1)));
        // 角膜の反射は虹彩（角膜）の外へ出ない。虹彩が動いたら、円盤の外に出る分を隠す（描かれた位置では元の形のまま）。
        // まぶたの影とまつげの下では、反射も暗くなる（kiritan で帯の上に光って見えた。round 7 の批評）
        const hlMask = mix(float(1), irisDisc, discBlend);
        out.assign(
          mix(
            out,
            light.rgb.mul(irisShade),
            light.a.mul(insideLayer).mul(visible).mul(hlMask),
          ),
        );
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
      const crease = yo.sub(u.lidBandPx.add(u.lidSkinPx));
      const bandTop = yn.sub(u.lidBandPx);
      const inBand = step(bandTop, qy);
      const srcBand = qy.sub(shift).sub(grow.mul(u.lidEdgeInsetPx));
      const span = max(bandTop.sub(crease), 1);
      const srcSkin = crease.add(qy.sub(crease).mul(u.lidSkinPx.div(span)));
      const srcY = mix(srcSkin, srcBand, inBand);
      const t = qy.sub(crease).div(span).clamp(0, 1);
      const skin = read(layers.low, qx, crease).rgb;
      const lid = mix(
        read(layers.low, qx, srcY).rgb,
        skin,
        // kiritan（lidClosedDetail）は縁の帯を明るくしない（閉じる途中で、まつ毛の線が明るい帯に見えるため）
        closing
          .mul(LID_BAND_LIGHTEN)
          .mul(inBand)
          .mul(float(1).sub(u.lidClosedDetail)),
      )
        .mul(
          // 陰は黒でなく肌の陰の色（赤茶）へ寄せる。黄土色の肌を一様に暗くすると、オリーブ色に転ぶ
          vec3(1).sub(
            LID_SHADE_TINT.mul(
              u.lidRoundShade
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
      // 閉じた目の画像へ移す（eye_layers.py の closed_lid_image）。周りの肌からなめらかにつないだ面なので、
      // 伸ばした肌のような影の色の板にならず、外周に輪郭も出ない。
      // 肌の所は早めに移し、縁の暗い帯（まつ毛の線）は閉じきる直前まで動く縁として残す
      // kiritan（lidClosedDetail）は、縁の帯を閉じきる直前まで元のまつげの帯（手触りを含む）のまま下ろす
      const bandToClosed = mix(
        closing.mul(closing),
        closing.pow(4),
        u.lidClosedDetail,
      );
      const toClosed = u.lidClosedAmount.mul(
        mix(smooth01(closing.div(0.6)), bandToClosed, inBand),
      );
      lid.assign(mix(lid, read(layers.lidClosed, qx, qy).rgb, toClosed));
      const edgeSoft = closing.add(1).mul(u.lidEdgeSoftPx);
      const m = smooth01(yn.sub(qy).div(edgeSoft).add(0.5))
        .mul(step(crease, qy))
        .mul(smooth01(lower.sub(qy).div(4).add(0.5)))
        .mul(inEye)
        // まぶたが下りていない列では描かない（eye_layers.py の lower_lid の amount）。kiritan だけ。
        // 伸ばす肌の画像は前髪を消してぼかしてあるので、開いたままでも上書きすると目の両端に縦の線が出る
        .mul(mix(float(1), smooth01(shift.div(4)), u.lidClosedDetail));
      // 暗い所の粒を明るい肌に掛けると粗く強まるので、明るくなった分だけ振れ幅を抑える
      // 耳飾りの少女の lidRatio は頬から写した肌のひびなので、下の虹彩の暗さで弱めない（lidRatioDamp = 0）
      const damp = mix(
        float(1),
        min(luminance(under).div(max(luminance(lid), 0.001)), 1),
        u.lidRatioDamp,
      );
      const covered = toClosed.mul(u.lidClosedDetail);
      const fixed = mix(
        vec3(1).add(lidRatio.sub(1).mul(damp)),
        vec3(1),
        covered,
      );
      out.assign(mix(out, lid.mul(fixed), m));
      closedCover.assign(max(closedCover, covered.mul(m)));
    });

    // 暗いひびは明るさだけの比で、白い傷は元の色のまま、どちらも表面に固定
    out.assign(
      out.mul(mix(read(layers.strong, qx, qy).r.mul(2), float(1), closedCover)),
    );
    const scratch = read(layers.scratch, qx, qy);
    out.assign(mix(out, scratch.rgb, scratch.a));

    // 描かれた位置の補正（eye_layers.py の painted_correction）。動いていない間だけ、元の絵にぴったり合わせる比を掛ける。
    // ずれが増えると（虹彩の形を丸へ移すのと同じ幅で）、まぶたを閉じ始めると消す
    u.eyes.forEach((eye, i) => {
      const c = eye.correction;
      const lx = qx.sub(c.x);
      const ly = qy.sub(c.y);
      const insideLayer = step(0, lx)
        .mul(step(lx, c.z.sub(1)))
        .mul(step(0, ly))
        .mul(step(ly, c.z.sub(1)));
      const ratio = texture(
        layers.atlas,
        vec2(
          eye.correctionAtlas.x.add(lx).div(u.atlasSize.x),
          float(1).sub(eye.correctionAtlas.y.add(ly).div(u.atlasSize.y)),
        ),
      ).rgb.mul(2);
      const closing = uniforms.lidDrop[i].div(eye.maxDrop).clamp(0, 1);
      const w = float(1)
        .sub(smooth01(length(uniforms.offsets[i]).div(u.irisShapeBlendPx)))
        .mul(float(1).sub(smooth01(closing.div(u.correctionLidFade))))
        .mul(insideLayer);
      out.assign(out.mul(mix(vec3(1), ratio, w)));
    });

    // sRGBTransferEOTF の戻り値は型が付いていないので、vec3 として扱う
    const color = sRGBTransferEOTF(vec3(out.clamp(0, 1))) as Node<"vec3">;
    return mix(base.rgb, color, weight);
  })();

  return { colorNode, uniforms };
}
