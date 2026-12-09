"""目元の画像を、動かすための層に分ける（段階 3）。

使い方（リポジトリのルートで）:
    python -I tools/paintings/eye_layers.py tools/paintings/mona-lisa.json check    まぶたの線を 3 倍の目元に重ねて確かめる
    python -I tools/paintings/eye_layers.py tools/paintings/mona-lisa.json build    層を書き出し、比較画像も作る
    python -I tools/paintings/eye_layers.py tools/paintings/mona-lisa.json preview  比較画像だけ作る

層の考え方（計画の「段階 3」）:
- 目元の画像を、なめらかな成分 L（ガウスぼかし）と、明るさの比 R（= 元 / L）に分ける。
  色 = L × R。R はひび・傷・絵の具の粒を持つ。足し算でなく比で持つので、下地が明るくなればひびも同じ割合で見える
- R は表面に固定する（ひびは絵の表面にあり、虹彩やまぶたと一緒に滑らない）
- 虹彩を消した所（白目を埋めた所）の R は、目の上の肌から、ひびの網をそのまま写す（乱数は使わない）。
  元の白い傷（強い線）は、元の位置に残す
- 動くのは L だけ:
  - 下地 under: 虹彩を消し、白目として見えている明るい所の色から埋めた L。上まぶたの影を足す
  - 虹彩 iris-*: 虹彩の円の L（と、虹彩自身の細かい明暗 G）。まぶたに隠れた部分と、白目の色が混じった部分を、
    見えている角度から描き足して丸くした RGBA
  - まぶた: 画像は作らない。上まぶたの縁の暗い帯を厚みのまま閉じる線まで下ろし、帯の上の肌の L を縦に伸ばしてつなぐ
    （段階 4 のシェーダーも同じ計算をする）

座標は目元の画像の px（左上が原点）。まぶたの線は 3 次ベジェで、端の 2 点（目尻と目頭）を共有する。
"""

# 段階 4 から、まぶたの動かし方（線を弧のまま下ろす、閉じるにつれて縁をぼかす）は shaders/eyePainting.ts が正。
# この preview のまばたきは段階 3 の作り方のまま
import json
import sys
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw
from scipy.ndimage import label, binary_dilation, binary_erosion, gaussian_filter, map_coordinates
from scipy.sparse import lil_matrix
from scipy.sparse.linalg import spsolve

ROOT = Path(__file__).resolve().parents[2]

# まぶたの線より上の、下ろす暗い帯（上まぶたの縁の影）の厚み px
LID_BAND_PX = 26
# 閉じるときに伸ばす、帯の上の肌の高さ px
LID_SKIN_PX = 24
# 下ろした縁を、帯のこの px だけ内側から読む
LID_EDGE_INSET_PX = 2.0
# 下ろした縁のぼかしの幅 px（元の上まぶたの帯の下側の境目と同じくらい。スフマートなので硬い線にしない）
LID_EDGE_SOFT_PX = 8.0
# 虹彩の円の外側に取る、やわらかい縁の幅 px（モナリザの虹彩の縁はぼかして描かれている）
IRIS_EDGE_PX = 14
# 虹彩が見える範囲の縁の幅 px（スフマートの目なので、まぶたの縁で虹彩を硬く切らない）
VISIBLE_SOFT_TOP_PX = 6
VISIBLE_SOFT_BOTTOM_PX = 10
# 強い線（白い傷と暗いひび）を見分けるしきい値（細かい成分の明るさの差）
STRONG_BRIGHT = 0.16
STRONG_DARK = -0.11
# 虹彩の中で、ひびとみなす暗い線の最小の画素数（これより小さい点は絵の具の粒）
CRACK_MIN_PX = 30
# 白目を埋めた所の、上まぶたの影（上ほど暗い）の強さと幅 px
# 白目を埋める円を、虹彩の縁（IRIS_EDGE_PX）よりさらに外へ広げる px
FILL_MARGIN_PX = 8
LID_SHADOW_PX = 12.0
# 閉じるときに伸ばす肌を、閉じる線に向かって暗くする割合
LID_ROUND_SHADE = 0.22
# 可動範囲の目安: 虹彩の中心の上下で、目の開いた高さが最大の高さのこの割合以上ある所まで
SAFE_OPENING_RATIO = 0.8


# ---------- 幾何 ----------


def bezier(p0, p1, p2, p3, n=400) -> np.ndarray:
    t = np.linspace(0, 1, n)[:, None]
    p0, p1, p2, p3 = (np.asarray(p, float) for p in (p0, p1, p2, p3))
    return (1 - t) ** 3 * p0 + 3 * (1 - t) ** 2 * t * p1 + 3 * (1 - t) * t**2 * p2 + t**3 * p3


def lid_curve(lids: dict, name: str, n=400) -> np.ndarray:
    a, b = lids["corners"]
    c1, c2 = lids[name]
    return bezier(a, c1, c2, b, n)


def lerp_lid(lids: dict, openness: float) -> np.ndarray:
    """開き具合（1 = 開いている、0 = 閉じている）での上まぶたの線。制御点を補間する。"""
    a, b = lids["corners"]
    up = np.asarray(lids["upper"], float)
    cl = np.asarray(lids["closed"], float)
    c = cl + (up - cl) * openness
    return bezier(a, c[0], c[1], b)


def lid_now_profile(lids: dict, openness: float, width: int) -> np.ndarray:
    """開き具合でのいまの上まぶたの線（列ごとの y）。開いた線と閉じた線の列ごとの y を補間する（段階 4 のシェーダーと同じ）。"""
    up = column_profile(lid_curve(lids, "upper"), width)
    cl = column_profile(lid_curve(lids, "closed"), width)
    return cl + (up - cl) * openness


def column_profile(curve: np.ndarray, width: int) -> np.ndarray:
    """曲線を列ごとの y にする（曲線の x の範囲の外は nan）。"""
    xs = np.arange(width, dtype=float)
    order = np.argsort(curve[:, 0])
    return np.interp(xs, curve[order, 0], curve[order, 1], left=np.nan, right=np.nan)


def smooth01(x):
    x = np.clip(x, 0, 1)
    return x * x * (3 - 2 * x)


def soft_between(top, bottom, shape, soft_top=1.5, soft_bottom=1.5) -> np.ndarray:
    """列ごとの上下の線の間を 1 にした、縁のやわらかいマスク（縁の幅は上下で別に決める）。"""
    h, _ = shape
    ys = np.arange(h, dtype=float)[:, None]
    t = np.nan_to_num(top, nan=1e9)[None, :]
    b = np.nan_to_num(bottom, nan=-1e9)[None, :]
    return smooth01((ys - t) / soft_top + 0.5) * smooth01((b - ys) / soft_bottom + 0.5)


def opening_mask(eye: dict, shape, soft_top=1.5, soft_bottom=1.5) -> np.ndarray:
    w = shape[1]
    top = column_profile(lid_curve(eye["lids"], "upper"), w)
    bottom = column_profile(lid_curve(eye["lids"], "lower"), w)
    return soft_between(top, bottom, shape, soft_top, soft_bottom)


def sample(img: np.ndarray, ys, xs, mode="nearest") -> np.ndarray:
    return np.stack([map_coordinates(img[..., c], [ys, xs], order=1, mode=mode) for c in range(img.shape[-1])], -1)


# ---------- 埋める ----------


def harmonic_fill(values: np.ndarray, unknown: np.ndarray, domain: np.ndarray | None = None) -> np.ndarray:
    """unknown の画素を、ラプラス方程式で埋める（なめらかにつなぐ）。
    domain を渡すと、domain の外の画素は境界の値として使わない（そちら側は「つながっていない」扱い）。"""
    out = values.copy()
    ys, xs = np.nonzero(unknown)
    index = -np.ones(unknown.shape, int)
    index[ys, xs] = np.arange(len(ys))
    n = len(ys)
    a = lil_matrix((n, n))
    rhs = np.zeros((n, values.shape[-1]))
    h, w = unknown.shape
    for k, (y, x) in enumerate(zip(ys, xs)):
        diag = 0
        for dy, dx in ((-1, 0), (1, 0), (0, -1), (0, 1)):
            yy, xx = y + dy, x + dx
            if not (0 <= yy < h and 0 <= xx < w):
                continue
            if domain is not None and not domain[yy, xx]:
                continue
            diag += 1
            if index[yy, xx] >= 0:
                a[k, index[yy, xx]] = -1
            else:
                rhs[k] += values[yy, xx]
        a[k, k] = max(diag, 1)
    out[ys, xs] = spsolve(a.tocsr(), rhs)
    return out


# ---------- 層を作る ----------


def iris_layer(low: np.ndarray, gain: np.ndarray, eye: dict, visible: np.ndarray):
    """虹彩の円を切り出し、隠れた所と白目の色が混じった所を、見えている角度から補間して丸くする。
    low は虹彩の L、gain は虹彩自身の細かい明暗（比）。RGBA と原点を返す。"""
    cx, cy, r = eye["iris"]["x"], eye["iris"]["y"], eye["iris"]["radius"]
    outer = r + IRIS_EDGE_PX
    n_theta, n_rho = 720, int(outer) + 1
    theta = np.linspace(0, 2 * np.pi, n_theta, endpoint=False)
    rho = np.arange(n_rho, dtype=float)
    tt, rr = np.meshgrid(theta, rho, indexing="ij")
    px, py = cx + rr * np.cos(tt), cy + rr * np.sin(tt)
    src = low
    polar = sample(src, py, px)
    vis = map_coordinates(visible, [py, px], order=1, mode="constant") > 0.98
    filled = polar.copy()
    # 隠れた角度は、まず左右の鏡の角度（π − θ）が見えていればそこから写す（縁がまっすぐに切れないように）
    mirror = np.mod(n_theta // 2 - np.arange(n_theta), n_theta)
    for j in range(n_rho):
        take = ~vis[:, j] & vis[mirror, j]
        filled[take, j] = polar[mirror[take], j]
    vis = vis | vis[mirror]
    polar = filled.copy()
    for j in range(n_rho):
        ok = vis[:, j]
        if ok.all():
            continue
        if not ok.any():
            filled[:, j] = filled[:, j - 1] if j > 0 else polar[:, j].mean(0)
            continue
        idx = np.nonzero(ok)[0]
        ext = np.concatenate([idx - n_theta, idx, idx + n_theta])
        for c in range(src.shape[-1]):
            filled[:, j, c] = np.interp(np.arange(n_theta), ext, np.concatenate([polar[idx, j, c]] * 3))
    blur = np.stack([gaussian_filter(filled[..., c], (6, 1), mode=("wrap", "nearest")) for c in range(src.shape[-1])], -1)
    keep = gaussian_filter(vis.astype(float), (8, 2), mode=("wrap", "nearest"))
    filled = filled * keep[..., None] + blur * (1 - keep[..., None])

    size = int(np.ceil(outer)) * 2 + 1
    ox, oy = int(round(cx)) - size // 2, int(round(cy)) - size // 2
    gy, gx = np.mgrid[0:size, 0:size].astype(float)
    dx, dy = gx + ox - cx, gy + oy - cy
    d = np.hypot(dx, dy)
    ang = np.mod(np.arctan2(dy, dx), 2 * np.pi) / (2 * np.pi) * n_theta
    layer = np.stack(
        [map_coordinates(filled[..., c], [ang, np.clip(d, 0, n_rho - 1)], order=1, mode="grid-wrap") for c in range(src.shape[-1])], -1
    )
    # 虹彩自身の粒（比）は角度方向に補間すると輪の筋になる。隠れた所には、見えている所の粒をずらして写す
    ix, iy = gx + ox, gy + oy
    vis_img = map_coordinates(visible, [iy, ix], order=0, mode="constant") > 0.5
    g = np.stack([map_coordinates(gain[..., c], [iy, ix], order=0, mode="nearest") for c in range(3)], -1)
    todo = ~vis_img
    for sy, sx in [(dy_, dx_) for dy_ in (40, -40, 70, -70, 100, -100, 20, -20) for dx_ in (0, 30, -30, 60, -60)]:
        if not todo.any():
            break
        src_ok = map_coordinates(visible, [iy + sy, ix + sx], order=0, mode="constant") > 0.5
        take = todo & src_ok
        for c in range(3):
            g[..., c][take] = map_coordinates(gain[..., c], [iy[take] + sy, ix[take] + sx], order=0, mode="nearest")
        todo &= ~take
    g[todo] = 1.0
    # 不透明度: 虹彩の半径の少し内側から、なだらかに消す（元の虹彩の縁と同じくらいの幅）
    r0 = r - IRIS_EDGE_PX * 0.4
    alpha = smooth01((r0 + IRIS_EDGE_PX * 1.2 - d) / (IRIS_EDGE_PX * 1.2))
    # 粒は縁で 0/1 に切らず、不透明度と一緒に弱める（縁がディザのように散らないように）
    g = 1 + (g - 1) * alpha[..., None]
    rgb = layer * g
    return np.concatenate([rgb, alpha[..., None]], -1), (ox, oy)


def build_layers(config, image):
    sigma = config["eyeLayers"]["detailSigmaPx"]
    h, w = image.shape[:2]
    gy, gx = np.mgrid[0:h, 0:w]
    low = np.stack([gaussian_filter(image[..., c], sigma) for c in range(3)], -1)
    high_lum = (image - low).mean(-1)
    strong = (high_lum > STRONG_BRIGHT) | (high_lum < STRONG_DARK)
    strong_soft = np.clip(gaussian_filter(strong.astype(float), 1.0) * 2.5, 0, 1)

    # 傷の芯の周りのにじみが L に残ると、虹彩と一緒に動いて「傷の残像」になる。
    # 目の周りでは、傷を少し広げた範囲の L を、周りから埋めておく
    eye_area = np.zeros((h, w), bool)
    for eye in config["eyes"]:
        ir = eye["iris"]
        eye_area |= np.hypot(gx - ir["x"], gy - ir["y"]) <= ir["radius"] + IRIS_EDGE_PX + 20
    scratch = binary_dilation(strong & (high_lum > 0), iterations=7) & eye_area
    low_clean = harmonic_fill(low, scratch)
    # 比は、傷を埋めた L に対して取る（傷の明るさは、すべて固定の比が持つ）
    ratio = np.clip(image / np.maximum(low_clean, 0.02), 0.2, 2.4)
    # 虹彩の中のひび（暗い虹彩の上では差が小さいが、比では深い）も表面に固定する。
    # 虹彩が退くと、同じひびが白目の上に現れる（ひびは絵の表面にあるので、それが正しい）
    crack = (ratio.mean(-1) < 0.72) & eye_area
    # 点（絵の具の粒の暗い所）は除き、線としてつながったものだけをひびとする
    lab, n = label(crack, structure=np.ones((3, 3)))
    sizes = np.bincount(lab.ravel())
    crack &= sizes[lab] >= CRACK_MIN_PX
    dark = (strong & (high_lum < 0)) | crack
    dark_soft = np.clip(gaussian_filter(dark.astype(float), 1.0) * 2.5, 0, 1)
    bright_soft = np.clip(gaussian_filter((strong & (high_lum > 0)).astype(float), 1.0) * 2.5, 0, 1)

    under = low_clean.copy()
    # 比を「固定の傷」S と「それ以外」N に分ける（S × N = 元の比）。
    # S（白い傷・強いひび）はどの層の上でも元の位置に掛かる。N は、虹彩の中では虹彩の粒として虹彩と一緒に動き、
    # 虹彩の外（下地とまぶた）では表面のひびと粒として固定される
    # 暗いひびは明るさだけの比で掛ける（色ごとに掛けると、下の色によって黄や橙に転ぶ）。
    # 白い傷は「絵の具が欠けて地が見えている」ものなので、元の色のまま上に重ねる（scratch、RGBA）
    lum_ratio = ratio.mean(-1, keepdims=True)
    strong_ratio = np.repeat(np.power(lum_ratio, dark_soft[..., None]), 3, -1)
    plain = np.power(ratio / strong_ratio, 1 - bright_soft[..., None])
    scratch_rgba = np.concatenate([image, bright_soft[..., None]], -1)
    fixed_ratio = plain.copy()
    lid_ratio = plain.copy()
    layers = {}
    for eye in config["eyes"]:
        side = eye["side"]
        ir = eye["iris"]
        d = np.hypot(gx - ir["x"], gy - ir["y"])
        top = column_profile(lid_curve(eye["lids"], "upper"), w)
        opening = opening_mask(eye, (h, w))
        lum = low_clean.mean(-1)

        # 白目として見えている明るい所と、虹彩の暗い所を、明るさで分ける
        inside = opening > 0.5
        iris_core = inside & (d < ir["radius"] * 0.6)
        sclera_ring = inside & (d > ir["radius"] + IRIS_EDGE_PX + 2)
        iris_lum = np.median(lum[iris_core])
        sclera_lum = np.percentile(lum[sclera_ring], 75)
        threshold = (iris_lum + sclera_lum) / 2
        # 虹彩の層に入れるのは、虹彩らしい暗さの所だけ（影に沈んだ白目を虹彩として持ち運ばない）
        iris_threshold = iris_lum + (sclera_lum - iris_lum) * 0.3

        # 虹彩の層: まぶたの縁から離れ、白目の色が混じっていない所だけを「見えている」とする
        visible = gaussian_filter(inside.astype(float), 3) > 0.99
        visible &= lum < iris_threshold
        # 虹彩の半径の外（下まぶたの影など）は虹彩の層に入れない。動かすと暗い弧として付いてくるため
        visible &= d < ir["radius"] - 2
        # 虹彩自身の細かい明暗は、固定の比 R が受け持つ（ここでは持たない）
        gain = plain
        rgba, origin = iris_layer(low_clean, gain, eye, visible.astype(float))
        layers[f"iris-{side}"] = rgba
        layers[f"origin-{side}"] = origin

        # 下地: 虹彩の円（＋縁）の中を、白目として見えている明るい所の色だけから埋める。
        # まぶたの暗い帯や虹彩の縁の色は基準にしない（埋めた白目が灰色に沈まないように）
        fill_area = (d <= ir["radius"] + IRIS_EDGE_PX) & (opening > 0.02)
        domain = binary_dilation(opening > 0.02, iterations=2)
        # 境界には元の色をそのまま使う（目尻・目頭の影の暗さを残す）。虹彩の暗い暈が境界に入らないよう、
        # 埋める円は虹彩の縁より FILL_MARGIN_PX 外まで広げる
        fill_wide = (d <= ir["radius"] + IRIS_EDGE_PX + FILL_MARGIN_PX) & domain
        # 1 回目: 目の内側だけで埋める。まぶたの暗い帯は境界に使わない（埋めた白目が灰色に沈まないように）
        interior = opening > 0.5
        filled = harmonic_fill(low_clean, fill_wide & interior, interior)
        # 2 回目: まぶたの縁の細い帯を、1 回目の結果と帯の色の間でつなぐ
        filled = harmonic_fill(filled, fill_wide & ~interior, domain)
        # 上まぶたの影: 開いた線のすぐ下ほど暗い
        ys = np.arange(h, dtype=float)[:, None]
        depth = ys - np.nan_to_num(top, nan=-1e9)[None, :]
        # まぶたの線の所の色（帯の下の端）から、下へ向かって単調に白目の色へ戻す（線や段を作らない）
        line_y = np.clip(np.nan_to_num(top, nan=0) + 1, 0, h - 1)
        line_col = sample(low_clean, np.broadcast_to(line_y[None, :], (h, w)), gx.astype(float))
        k = np.exp(-np.clip(depth, 0, None) / LID_SHADOW_PX)[..., None]
        filled = filled + (line_col - filled) * k
        soft_fill = gaussian_filter(fill_wide.astype(float), 2.0)[..., None]
        under = under * (1 - soft_fill) + filled * soft_fill

        # 固定の比 R: 埋めた所（と閉じたまぶたが覆う所）は、目の上の肌のひびの網を、列をそろえて写す。
        # 元の白い傷は元の位置に残す
        bottom = column_profile(lid_curve(eye["lids"], "lower"), w)
        lid_area = soft_between(top, bottom, (h, w), 4, 4)
        replace = np.clip(np.maximum(soft_fill[..., 0], lid_area * 0.0) * 1.0, 0, 1)
        replace = np.maximum(replace, gaussian_filter(((d <= ir["radius"] + IRIS_EDGE_PX) & (opening > 0.02)).astype(float), 2.0))
        shift = config["eyeLayers"].get("skinCopyShiftPx", 110)
        skin = sample(ratio, gy - float(shift), gx.astype(float))
        # 元の比（虹彩の絵の具の粒）と、写した肌のひびを、明るさの比として半分ずつ混ぜる。
        # 元の位置の虹彩はほぼそのまま見え、虹彩が退いた白目にはひびの網が現れる。白い傷は元のまま
        # 虹彩を消した所の下地には、目の上の肌のひびの網（と粒）をそのまま写す
        # 虹彩のひびは固定の傷 S が持つので、肌の網は弱めに重ねる（網が二重に見えないように）
        fixed_ratio = fixed_ratio * (1 - replace[..., None]) + np.power(skin, 0.85) * replace[..., None]
        # 閉じたまぶたが覆う所（目の開いた範囲）は、まぶたの肌として、ひびの網を全体に写す
        cover = gaussian_filter((opening > 0.3).astype(float), 3.0)[..., None]
        # 閉じたまぶたのひびは、周りの肌より薄く見えやすい（明るい面の上で平らに見える）ので少し強める
        lid_ratio = lid_ratio * (1 - cover) + np.power(skin, 1.3) * cover
        print(side, f"iris lum {iris_lum:.3f} sclera lum {sclera_lum:.3f}")

    layers["under"] = under
    layers["ratio"] = fixed_ratio
    layers["strong"] = strong_ratio
    layers["scratch"] = scratch_rgba
    layers["lidRatio"] = lid_ratio
    # まぶたを下ろすときに読む L（傷を埋めた L から、さらに絵の傷みの点を消したもの。伸ばすと縦の筋になる）
    lid_low = low_clean.copy()
    for x, y, r in config["eyeLayers"].get("lidSourceSpots", []):
        lid_low = harmonic_fill(lid_low, np.hypot(gx - x, gy - y) <= r)
    layers["low"] = lid_low
    return layers


# ---------- 合成（段階 4 のシェーダーと同じ順） ----------


def paste(dst, layer_rgba, origin, offset):
    """layer を origin + offset に、アルファで重ねる（小数のずれは双線形で読む）。"""
    h, w = dst.shape[:2]
    ox, oy = origin[0] + offset[0], origin[1] + offset[1]
    gy, gx = np.mgrid[0:h, 0:w].astype(float)
    ly, lx = gy - oy, gx - ox
    lh, lw = layer_rgba.shape[:2]
    inside = (lx >= 0) & (ly >= 0) & (lx <= lw - 1) & (ly <= lh - 1)
    s = sample(layer_rgba, ly, lx, mode="constant")
    a = s[..., 3:4] * inside[..., None]
    return dst * (1 - a) + s[..., :3] * a


def lower_lid(out_low, layers, lids, openness):
    """上まぶたを下ろす（L だけを動かす。ひびと粒は固定の比 R が受け持つ）。
    - 縁の暗い帯（LID_BAND_PX）は、厚みを変えずに今の線まで下ろす
    - 溝（帯の上 LID_SKIN_PX）から帯までの肌は、縦に伸ばしてつなぐ（L はなめらかなので筋にならない）
    - 縁は LID_EDGE_SOFT_PX でぼかし、目頭・目尻では、ずれが小さいほど効かせない
    """
    low = layers["low"]
    h, w = out_low.shape[:2]
    yo = np.nan_to_num(column_profile(lid_curve(lids, "upper"), w), nan=-1e9)[None, :]
    yn = np.nan_to_num(lid_now_profile(lids, openness, w), nan=-1e9)[None, :]
    bottom = np.nan_to_num(column_profile(lid_curve(lids, "lower"), w), nan=1e9)[None, :]
    ys = np.arange(h, dtype=float)[:, None]
    shift = np.maximum(yn - yo, 0)
    crease = yo - LID_BAND_PX - LID_SKIN_PX
    band_top_now = yn - LID_BAND_PX
    in_band = ys > band_top_now
    src_band = ys - shift - LID_EDGE_INSET_PX
    stretch = LID_SKIN_PX / np.maximum(band_top_now - crease, 1)
    src_skin = crease + (ys - crease) * stretch
    src_y = np.broadcast_to(np.where(in_band, src_band, src_skin), (h, w))
    xs = np.broadcast_to(np.arange(w, dtype=float)[None, :], (h, w))
    lid = sample(low, src_y, xs)
    # 伸ばした肌は、閉じる線に向かって少し暗くする（まぶたの丸みと、目の上の影）
    t = np.clip((ys - crease) / np.maximum(band_top_now - crease, 1), 0, 1)
    lid = lid * (1 - LID_ROUND_SHADE * np.where(in_band, 1.0, t * t))[..., None]
    edge = smooth01((yn - ys) / LID_EDGE_SOFT_PX + 0.5)
    amount = smooth01(shift / 4.0)
    m = edge * amount * (ys > crease) * smooth01((bottom - ys) / 4.0 + 0.5)
    # 帯の粒（元の帯の比）も、帯と一緒に下ろす。帯の外（伸ばした肌）は固定の比を使う
    band_ratio = sample(layers["ratio"], src_y, xs)
    use_band = np.broadcast_to(in_band, (h, w))[..., None]
    return lid, m[..., None], band_ratio, use_band


def composite(layers: dict, eyes: list, offsets: list, openness: float) -> np.ndarray:
    under = layers["under"]
    h, w = under.shape[:2]
    ratio = layers["ratio"]
    # 下地（固定のひびと粒を掛けたもの）→ 虹彩（自分の粒を持つ）→ まぶた（固定のひびと粒を掛ける）→ 固定の傷
    out = under * ratio
    for eye, offset in zip(eyes, offsets):
        lids = eye["lids"]
        top_now = lid_now_profile(lids, openness, w)
        bottom = column_profile(lid_curve(lids, "lower"), w)
        visible = soft_between(top_now, bottom, (h, w), VISIBLE_SOFT_TOP_PX, VISIBLE_SOFT_BOTTOM_PX)
        moved = paste(out, layers[f"iris-{eye['side']}"], layers[f"origin-{eye['side']}"], offset)
        out = out * (1 - visible[..., None]) + moved * visible[..., None]
        if openness < 1:
            lid, m, band_ratio, use_band = lower_lid(out, layers, lids, openness)
            # 暗い所の比を明るい肌に掛けると、粒が粗く強まる。明るくなった分だけ振れ幅を抑える（足し算の大きさに合わせる）
            damp = np.minimum(1, under.mean(-1, keepdims=True) / np.maximum(lid.mean(-1, keepdims=True), 1e-3))
            fixed = 1 + (layers["lidRatio"] - 1) * damp
            out = out * (1 - m) + lid * fixed * m
    out = out * layers["strong"]
    # 白い傷（地が見えている所）は、元の色のまま一番上に重ねる
    a = layers["scratch"][..., 3:4]
    return out * (1 - a) + layers["scratch"][..., :3] * a


# ---------- コマンド ----------


def load(config_path: str):
    config = json.loads(Path(config_path).read_text(encoding="utf-8"))
    image = np.asarray(Image.open(ROOT / "public" / "paintings" / config["id"] / "eyes.webp").convert("RGB"), float) / 255
    return config, image


def crop_box(eye, pad=60):
    a, b = eye["lids"]["corners"]
    return int(min(a[0], b[0])) - pad, 130, int(max(a[0], b[0])) + pad, 350


def enlarge(rgb: np.ndarray, box, scale=3) -> Image.Image:
    x0, y0, x1, y1 = box
    img = Image.fromarray((np.clip(rgb[y0:y1, x0:x1], 0, 1) * 255).astype(np.uint8))
    return img.resize((img.width * scale, img.height * scale), Image.LANCZOS)


def cmd_check(config, image, work: Path):
    scale = 3
    for eye in config["eyes"]:
        box = crop_box(eye)
        big = enlarge(image, box, scale)
        d = ImageDraw.Draw(big)
        x0, y0 = box[0], box[1]

        def tr(pts):
            return [((x - x0) * scale, (y - y0) * scale) for x, y in pts]

        d.line(tr(lid_curve(eye["lids"], "upper")), fill=(0, 255, 255), width=2)
        d.line(tr(lid_curve(eye["lids"], "lower")), fill=(0, 255, 0), width=2)
        d.line(tr(lid_curve(eye["lids"], "closed")), fill=(255, 0, 255), width=1)
        ir = eye["iris"]
        c = ((ir["x"] - x0) * scale, (ir["y"] - y0) * scale)
        rr = ir["radius"] * scale
        d.ellipse([c[0] - rr, c[1] - rr, c[0] + rr, c[1] + rr], outline=(255, 200, 0), width=1)
        big.save(work / f"check-{eye['side']}.png")
        print("wrote", work / f"check-{eye['side']}.png")


def save_rgb(path: Path, rgb: np.ndarray):
    Image.fromarray((np.clip(rgb, 0, 1) * 255 + 0.5).astype(np.uint8)).save(path, "WEBP", lossless=True, method=6)


def cmd_build(config, image, out_dir: Path):
    layers = build_layers(config, image)
    out_dir.mkdir(parents=True, exist_ok=True)
    for stale in ["detail.webp", "fill-grain.webp"]:
        (out_dir / stale).unlink(missing_ok=True)
    save_rgb(out_dir / "under.webp", layers["under"])
    # 比 R は 0〜2 を 0〜1 に詰めて保存する（段階 4 のシェーダーは 2 倍して掛ける）
    save_rgb(out_dir / "ratio.webp", layers["ratio"] / 2)
    save_rgb(out_dir / "strong.webp", layers["strong"][..., :1].repeat(3, -1) / 2)
    Image.fromarray((np.clip(layers["scratch"], 0, 1) * 255 + 0.5).astype(np.uint8), "RGBA").save(
        out_dir / "scratch.webp", "WEBP", lossless=True, method=6
    )
    save_rgb(out_dir / "lid-ratio.webp", layers["lidRatio"] / 2)
    save_rgb(out_dir / "low.webp", layers["low"])
    for eye in config["eyes"]:
        rgba = layers[f"iris-{eye['side']}"]
        Image.fromarray((np.clip(rgba, 0, 1) * 255 + 0.5).astype(np.uint8), "RGBA").save(
            out_dir / f"iris-{eye['side']}.webp", "WEBP", lossless=True, method=6
        )
    write_meta(config, layers)
    return layers


def write_meta(config, layers):
    """表示側の設定（data/paintings/<id>.json）に、まぶたの線と層の画像の場所を書き足す。"""
    path = ROOT / "data" / "paintings" / f"{config['id']}.json"
    meta = json.loads(path.read_text(encoding="utf-8"))
    base = "/" + config["eyeLayers"]["output"].removeprefix("public/")
    by_side = {e["side"]: e for e in config["eyes"]}
    for eye in meta["eyes"]:
        eye["lids"] = by_side[eye["side"]]["lids"]
        ox, oy = layers[f"origin-{eye['side']}"]
        size = layers[f"iris-{eye['side']}"].shape[0]
        eye["irisLayer"] = {"file": f"{base}/iris-{eye['side']}.webp", "x": ox, "y": oy, "size": size}
        eye["safeRange"] = safe_range(by_side[eye["side"]])
    meta["eyeLayers"] = {
        "under": f"{base}/under.webp",
        "ratio": f"{base}/ratio.webp",
        "strong": f"{base}/strong.webp",
        "lidRatio": f"{base}/lid-ratio.webp",
        "scratch": f"{base}/scratch.webp",
        "lidRoundShade": LID_ROUND_SHADE,
        "low": f"{base}/low.webp",
        "lidBandPx": LID_BAND_PX,
        "lidSkinPx": LID_SKIN_PX,
        "lidEdgeInsetPx": LID_EDGE_INSET_PX,
        "lidEdgeSoftPx": LID_EDGE_SOFT_PX,
        "visibleSoftTopPx": VISIBLE_SOFT_TOP_PX,
        "visibleSoftBottomPx": VISIBLE_SOFT_BOTTOM_PX,
    }
    path.write_text(json.dumps(meta, ensure_ascii=False, indent=2) + "\n", encoding="utf-8", newline="\n")
    print("wrote", path)


def safe_range(eye) -> dict:
    """虹彩の中心を置いてよい横の範囲（目の開いた高さが、最大の高さの SAFE_OPENING_RATIO 以上ある所）。"""
    w = 1600
    top = column_profile(lid_curve(eye["lids"], "upper"), w)
    bottom = column_profile(lid_curve(eye["lids"], "lower"), w)
    height = np.nan_to_num(bottom - top, nan=0)
    # 虹彩の中心だけでなく、虹彩の左右の縁の近く（半径の 0.8 倍）でも目が十分に開いている所まで
    r = eye["iris"]["radius"]
    xs = np.arange(w)
    reach = int(r * 0.8)
    at = lambda off: height[np.clip(xs + off, 0, w - 1)]
    ok_mask = (height >= height.max() * SAFE_OPENING_RATIO) & (np.minimum(at(-reach), at(reach)) >= height.max() * 0.6)
    ok = np.nonzero(ok_mask)[0]
    return {"minX": int(ok.min()), "maxX": int(ok.max())}


def gaze_offsets(eye, where: str):
    """虹彩のずれ。左右の端は、形が崩れない範囲（safe_range）の端。上下は段階 1 の 18px。"""
    op, ir = eye["opening"], eye["iris"]
    cx, cy = op["x"], op["y"]
    rng = safe_range(eye)
    target = {
        "painted": (ir["x"], ir["y"]),
        "center": (cx, cy),
        "left": (rng["minX"], cy),
        "right": (rng["maxX"], cy),
        "up": (cx, cy - 18),
        "down": (cx, cy + 18),
    }[where]
    return (target[0] - ir["x"], target[1] - ir["y"])


def cmd_preview(config, image, work: Path, layers=None):
    layers = layers or build_layers(config, image)
    eyes = config["eyes"]
    for e in eyes:
        r = safe_range(e)
        op = e["opening"]
        print(
            e["side"],
            f"形が崩れない横の範囲: x {r['minX']}〜{r['maxX']}（中心 {op['x']} から {r['minX'] - op['x']:+d}〜{r['maxX'] - op['x']:+d}px。"
            f"段階 1 の範囲は ±{op['radiusX'] * 0.55:.0f}px）",
        )
    neutral = composite(layers, eyes, [(0, 0)] * len(eyes), 1.0)
    diff = np.abs(neutral - image).mean(-1)
    print(f"動かしていない合成と元の差: 平均 {diff.mean() * 255:.3f}/255, 最大 {diff.max() * 255:.1f}/255")
    frames = [("original", image)]
    for where in ["painted", "center", "left", "right", "up", "down"]:
        frames.append((f"gaze-{where}", composite(layers, eyes, [gaze_offsets(e, where) for e in eyes], 1.0)))
    for t in [0.66, 0.33, 0.0]:
        frames.append((f"blink-{t}", composite(layers, eyes, [(0, 0)] * len(eyes), t)))
    frames.append(("diff-x8", np.repeat(np.clip(diff * 8, 0, 1)[..., None], 3, -1)))
    for eye in eyes:
        box = crop_box(eye)
        tiles = [enlarge(rgb, box, 2) for _, rgb in frames]
        tw, th = tiles[0].size
        cols = 2
        rows = (len(tiles) + cols - 1) // cols
        sheet = Image.new("RGB", (tw * cols, (th + 18) * rows), (16, 16, 16))
        d = ImageDraw.Draw(sheet)
        for i, ((name, _), tile) in enumerate(zip(frames, tiles)):
            x, y = (i % cols) * tw, (i // cols) * (th + 18)
            sheet.paste(tile, (x, y + 18))
            d.text((x + 4, y + 3), name, fill=(230, 230, 230))
        path = work / f"preview-{eye['side']}.png"
        sheet.save(path)
        print("wrote", path)


def main():
    config_path, command = sys.argv[1], sys.argv[2]
    config, image = load(config_path)
    work = ROOT / config["eyeLayers"]["work"]
    work.mkdir(parents=True, exist_ok=True)
    if command == "check":
        cmd_check(config, image, work)
    elif command == "build":
        layers = cmd_build(config, image, ROOT / config["eyeLayers"]["output"])
        cmd_preview(config, image, work, layers)
    elif command == "preview":
        cmd_preview(config, image, work)
    else:
        raise SystemExit(f"unknown command: {command}")


if __name__ == "__main__":
    main()
