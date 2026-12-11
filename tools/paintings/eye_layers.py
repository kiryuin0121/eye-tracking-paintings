"""目元の画像を、動かすための層に分ける（段階 3）。

使い方（リポジトリのルートで）:
    python -I tools/paintings/eye_layers.py tools/paintings/mona-lisa.json check    まぶたの線を 3 倍の目元に重ねて確かめる
    python -I tools/paintings/eye_layers.py tools/paintings/mona-lisa.json build    層を書き出し、比較画像も作る
    python -I tools/paintings/eye_layers.py tools/paintings/mona-lisa.json preview  比較画像だけ作る
    python -I tools/paintings/eye_layers.py tools/paintings/mona-lisa.json atlas    書き出した虹彩・ハイライトの層を 1 枚にまとめ直す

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
from scipy.ndimage import gaussian_filter1d, label, binary_dilation, binary_erosion, gaussian_filter, map_coordinates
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
# 縁の幅を線に直角にそろえるときの、傾きの上限（目の端のほぼ縦の線で、幅が際限なく広がらないように）
MAX_LINE_SLOPE = 6.0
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
# ハイライト（角膜に映った光）が、虹彩のずれの何倍動くか。角膜の丸みの中心は眼球の回る中心に近いので、
# 映った光は虹彩（瞳）より少なく動く（角膜の曲率半径 約 7.7mm、回る中心から角膜の頂点まで 約 13.5mm → 約 0.55）
HIGHLIGHT_FOLLOW = 0.55
# 虹彩の不透明度を、描かれた位置の値（元の絵から逆算した形）から丸い形へ移し終えるずれ px。
# 描かれた虹彩は円になっていない（耳飾りの少女の右の目は、左上に白目とハイライトが食い込んでいる）。
# 止まっている間は元の絵と一致させ、動いたら丸い虹彩にする
IRIS_SHAPE_BLEND_PX = 6.0
# ハイライトの円の外側に取る、やわらかい縁の幅 px
HIGHLIGHT_EDGE_PX = 5
# 白目の陰影の球の半径の候補（目の開いた範囲の横の半径に対する倍率）
SCLERA_BALL_SCALES = (0.9, 1.0, 1.1, 1.25, 1.4)
# 陰影の指数の候補（明るさ = a × (n·L)^p + b。大きいほど影の境目へ向かって急に暗くなる）
SCLERA_SHADE_POWERS = (1.0, 2.0, 3.0, 5.0)
# 白目の陰影を元の色へなじませる幅 px（境界からこの程度で陰影の値へ移る）
SCLERA_BLEND_PX = 14.0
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


def ys_minus_top(top: np.ndarray, h: int) -> np.ndarray:
    """各画素の、上まぶたの線からの下向きの距離 px。"""
    return np.arange(h, dtype=float)[:, None] - top[None, :]


def smooth01(x):
    x = np.clip(x, 0, 1)
    return x * x * (3 - 2 * x)


def line_slope_scale(profile: np.ndarray) -> np.ndarray:
    """列ごとの線の傾き（±2 列の差）から、縦の幅を「線に直角な幅」にそろえる倍率 sqrt(1 + 傾き²) を出す。
    隣の列が目の外なら傾き 0。シェーダー（shaders/eyePainting.ts の visibleSlopeAware）も同じ式"""
    n = len(profile)
    idx = np.arange(n)
    left, right = profile[np.clip(idx - 2, 0, n - 1)], profile[np.clip(idx + 2, 0, n - 1)]
    slope = np.where(np.isfinite(left) & np.isfinite(right), (right - left) * 0.25, 0.0)
    return np.sqrt(1 + np.clip(slope, -MAX_LINE_SLOPE, MAX_LINE_SLOPE) ** 2)


def soft_between(top, bottom, shape, soft_top=1.5, soft_bottom=1.5, slope_aware=False) -> np.ndarray:
    """列ごとの上下の線の間を 1 にした、縁のやわらかいマスク（縁の幅は上下で別に決める）。
    slope_aware: 縁の幅を線に直角な向きで測る。縦だけで測ると、線が急に下りる目の端で、横には縁がほとんどぼけず、
    目の形に切り抜いた硬い縁に見えた（耳飾りの少女、round 6）"""
    h, _ = shape
    ys = np.arange(h, dtype=float)[:, None]
    t = np.nan_to_num(top, nan=1e9)[None, :]
    b = np.nan_to_num(bottom, nan=-1e9)[None, :]
    st, sb = soft_top, soft_bottom
    if slope_aware:
        st = soft_top * line_slope_scale(top)[None, :]
        sb = soft_bottom * line_slope_scale(bottom)[None, :]
    return smooth01((ys - t) / st + 0.5) * smooth01((b - ys) / sb + 0.5)


def opening_mask(eye: dict, shape, soft_top=1.5, soft_bottom=1.5) -> np.ndarray:
    w = shape[1]
    top = column_profile(lid_curve(eye["lids"], "upper"), w)
    bottom = column_profile(lid_curve(eye["lids"], "lower"), w)
    return soft_between(top, bottom, shape, soft_top, soft_bottom)


def sample(img: np.ndarray, ys, xs, mode="nearest") -> np.ndarray:
    return np.stack([map_coordinates(img[..., c], [ys, xs], order=1, mode=mode) for c in range(img.shape[-1])], -1)


# ---------- 埋める ----------


def harmonic_fill(values: np.ndarray, unknown: np.ndarray, domain: np.ndarray | None = None, screen: float = 0.0) -> np.ndarray:
    """unknown の画素を、ラプラス方程式で埋める（なめらかにつなぐ）。
    domain を渡すと、domain の外の画素は境界の値として使わない（そちら側は「つながっていない」扱い）。
    screen > 0 なら、境界の値は 1/sqrt(screen) px ほどで 0 へ減る（境界の近くだけをなじませる）。"""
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
        a[k, k] = max(diag, 1) + screen
    out[ys, xs] = spsolve(a.tocsr(), rhs)
    return out


# ---------- 層を作る ----------


def reflect_fill(polar: np.ndarray, vis: np.ndarray) -> np.ndarray:
    """極座標（角度 × 半径）の各輪で、隠れた角度の連なりを、両隣の見えている角度から折り返して埋める。
    継ぎ目は連なりの真ん中の 1 本の放射の線だけになる（平行にずらして写すと、まっすぐな継ぎ目が出る）。"""
    out = polar.copy()
    n = polar.shape[0]
    for j in range(polar.shape[1]):
        ok = vis[:, j]
        if ok.all() or not ok.any():
            continue
        # 見えている所から始まるように回して、隠れた連なりを順に埋める
        start = int(np.argmax(ok))
        order = (np.arange(n) + start) % n
        k = 0
        while k < n:
            if ok[order[k]]:
                k += 1
                continue
            e = k
            while e < n and not ok[order[e]]:
                e += 1
            length = e - k
            for t in range(length):
                if t < (length + 1) // 2:
                    src = order[(k - 1 - t) % n]
                else:
                    src = order[(e + (length - 1 - t)) % n]
                out[order[k + t], j] = polar[src, j]
            k = e
    return out


def iris_layer(
    low: np.ndarray, gain: np.ndarray, eye: dict, visible: np.ndarray, grain_clip=None, radial_fill=False, edge_clamp_px=None, ramp_deg=15.0, limbus=None, outer_mirror=None
):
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
    if radial_fill:
        # 隠れた所の色は、同じ半径の見えている所の中央値に寄せる（虹彩の明暗は主に中心からの距離で決まる。
        # 両隣の角度から補間すると、ハイライトの近くの明るい所が、隠れた上側へ広がる）
        hidden_far = np.ones_like(vis, float)
        for j in range(n_rho):
            if vis[:, j].any():
                med = np.median(polar[vis[:, j], j], axis=0)
                dist = np.min(np.abs(np.arange(n_theta)[:, None] - np.nonzero(vis[:, j])[0][None, :]), axis=1)
                dist = np.minimum(dist, n_theta - dist)
                # ramp_deg: 見えている所から中央値へ移る角度の幅。狭いと、境目が虹彩の中を横切る線に見えた（kiritan）
                t = smooth01(dist / (n_theta * ramp_deg / 360))[:, None]
                filled[:, j] = filled[:, j] * (1 - t) + med[None, :] * t
    blur = np.stack([gaussian_filter(filled[..., c], (6, 1), mode=("wrap", "nearest")) for c in range(src.shape[-1])], -1)
    keep = gaussian_filter(vis.astype(float), (8, 2), mode=("wrap", "nearest"))
    filled = filled * keep[..., None] + blur * (1 - keep[..., None])
    if outer_mirror and eye["side"] in outer_mirror.get("eyes", [eye["side"]]):
        # 外周の帯のうち、目頭・目尻の陰の側（角度の範囲）は、陰と白目が混ざった灰色の面で、虹彩の色ではない。
        # 動いて白目の上に出ると、半透明の灰色の帯（輪）に見えた（耳飾りの少女、round 7・8 の指摘）。
        # 同じ半径の左右の鏡の角度（π − θ。縁がはっきりした側）の色にする。内側の描かれた反射は残す
        j0 = int(round(r - outer_mirror["fromPx"]))
        deg = np.degrees(theta)
        deg = np.where(deg > 180, deg - 360, deg)
        lo, hi = outer_mirror["angles"]
        ramp = outer_mirror.get("rampDeg", 15.0)
        wa = smooth01((deg - lo) / ramp) * smooth01((hi - deg) / ramp)
        wr = smooth01((rho - j0) / max(outer_mirror.get("rampPx", 6.0), 1.0))
        wgt = (wa[:, None] * wr[None, :])[..., None]
        filled = filled * (1 - wgt) + filled[mirror] * wgt
    if edge_clamp_px is not None:
        # 縁の帯（半径 − edge_clamp_px より外）の色は、描かれた絵では虹彩と白目が混ざった明るい色。
        # そのまま不透明度で重ねると、動いた虹彩の周りに白く濁った半透明の輪が出る（耳飾りの少女、2026-12-11 の指摘）。
        # 帯の色は、同じ角度のすぐ内側の虹彩の色にする（混ざる前の色。不透明度だけで縁を作る）
        jc = int(round(r - edge_clamp_px))
        band_orig = filled[:, jc:].copy()
        if limbus:
            # 平均で塗ると、粒の無い平らな輪になり、白目の上で半透明の灰色の帯に見えた（round 7 の批評）。
            # 内側の色を半径の方向に折り返して写し（粒と明暗を残す）、縁へ向かって暗くして輪部（虹彩の縁の暗い輪）にする
            for j in range(jc, n_rho):
                filled[:, j] = filled[:, max(2 * jc - 1 - j, 0)]
            ring = smooth01((rho - (r - limbus["widthPx"])) / limbus["widthPx"])
            filled = filled * (1 - limbus.get("darken", 0.0) * ring)[None, :, None]
            if limbus.get("keepDarkBand"):
                # 縁の帯が内側より暗い角度は、描かれた暗い輪部（白目は混ざっていない）なので元のまま残す。
                # 置き換えると、耳飾りの少女の右の目の右側の暗い輪部が消え、明るい灰色の輪になった（round 8）
                inner_l = filled[:, max(jc - 6, 0) : jc].mean((1, 2))
                band_l = band_orig[:, : int(edge_clamp_px)].mean((1, 2))
                keep = smooth01((inner_l - band_l) / 0.04)[:, None, None]
                filled[:, jc:] = band_orig * keep + filled[:, jc:] * (1 - keep)
        else:
            inner = filled[:, max(jc - 3, 0) : jc].mean(1)
            filled[:, jc:] = inner[:, None]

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
    if radial_fill:
        # 粒は、同じ半径の輪の上で、見えている所から折り返して写す
        gpol = np.stack([map_coordinates(gain[..., c], [py, px], order=1, mode="nearest") for c in range(3)], -1)
        vis_pol = map_coordinates(visible, [py, px], order=0, mode="constant") > 0.5
        gpol = reflect_fill(gpol, vis_pol)
        gfill = np.stack(
            [map_coordinates(gpol[..., c], [ang, np.clip(d, 0, n_rho - 1)], order=1, mode="grid-wrap") for c in range(3)], -1
        )
        g[todo] = gfill[todo]
        todo[:] = False
    for sy, sx in [(dy_, dx_) for dy_ in (40, -40, 70, -70, 100, -100, 20, -20) for dx_ in (0, 30, -30, 60, -60)]:
        if not todo.any():
            break
        src_ok = map_coordinates(visible, [iy + sy, ix + sx], order=0, mode="constant") > 0.5
        take = todo & src_ok
        for c in range(3):
            g[..., c][take] = map_coordinates(gain[..., c], [iy[take] + sy, ix[take] + sx], order=0, mode="nearest")
        todo &= ~take
    g[todo] = 1.0
    if grain_clip:
        # 写した粒に白い傷の点が混じると、虹彩と一緒に動く白い粒になる。振れ幅に上限を付ける
        g = np.where(vis_img[..., None], g, np.clip(g, *grain_clip))
    alpha = round_iris_alpha(d, r)
    # 粒は縁で 0/1 に切らず、不透明度と一緒に弱める（縁がディザのように散らないように）
    g = 1 + (g - 1) * alpha[..., None]
    rgb = layer * g
    return np.concatenate([rgb, alpha[..., None]], -1), (ox, oy)


def sclera_shading(eye: dict, low: np.ndarray, samples: np.ndarray, shade_scale: float = 1.0, bright_chroma: bool = False) -> np.ndarray:
    """白目を眼球（球）の面とみなし、白目の色に「光が当たった球の陰影」を当てはめる。
    色（チャンネルごと） = a × max(n·L, 0) + b。n は目の開いた範囲の中心を中心とする球の法線、L は光の向き。
    明るい白目だけでなく、目尻・目頭の影に沈んだ白目も samples に入れる（影の向きと影の色を決めるため）。
    見えていた白目が目の片側にしかなくても、隠れていた側を球の陰影として描ける（平らな面にしない）。RGB を返す。"""
    h, w = low.shape[:2]
    op = eye["opening"]
    gy, gx = np.mgrid[0:h, 0:w].astype(float)
    ys, xs = np.nonzero(samples)
    lum = low.mean(-1)[ys, xs]
    # 虹彩の左右の白目が同じ重みになるようにする（見えている白目の多い側に陰影が引っぱられないように）
    left = xs < eye["iris"]["x"]
    wgt = np.where(left, 0.5 / max(left.sum(), 1), 0.5 / max((~left).sum(), 1))
    sw = np.sqrt(wgt * len(xs))
    best = None
    # 球の半径（目の開いた範囲の横の半径に対する倍率）も当てはめる。小さいほど端へ向かって急に暗くなる
    for scale in SCLERA_BALL_SCALES:
        radius = op["radiusX"] * scale
        sx, sy = (xs - op["x"]) / radius, (ys - op["y"]) / radius
        sz = np.sqrt(np.clip(1 - sx**2 - sy**2, 0.02, 1))
        for lx in np.linspace(-0.95, 0.95, 39):
            for ly in np.linspace(-0.95, 0.95, 39):
                if lx**2 + ly**2 > 0.97:
                    continue
                lz = np.sqrt(1 - lx**2 - ly**2)
                base = np.clip(sx * lx + sy * ly + sz * lz, 0, None)
                for power in SCLERA_SHADE_POWERS:
                    m = np.stack([base**power, np.ones_like(base)], -1)
                    coef, *_ = np.linalg.lstsq(m * sw[:, None], lum * sw, rcond=None)
                    err = np.mean(((m @ coef - lum) * sw) ** 2)
                    if coef[0] > 0 and (best is None or err < best[0]):
                        best = (err, (lx, ly, lz), m, scale, power)
    err, (lx, ly, lz), m, scale, power = best
    coef, *_ = np.linalg.lstsq(m * sw[:, None], lum * sw, rcond=None)
    radius = op["radiusX"] * scale
    nx, ny = (gx - op["x"]) / radius, (gy - op["y"]) / radius
    nz = np.sqrt(np.clip(1 - nx**2 - ny**2, 0.02, 1))
    dot = np.clip(nx * lx + ny * ly + nz * lz, 0, None) ** power
    # 明るさは、見えている白目の明るさの範囲の外へ外挿しない
    lo_l, hi_l = lum.min(), lum.max()
    model_lum = np.clip(coef[0] * dot + coef[1], lo_l, hi_l)
    # 陰影の深さを弱める（shade_scale < 1）。当てはめた陰影のままだと、現れた白目が描かれた白目より一段暗い灰色の面に見える
    bright_ref = np.percentile(lum, 70)
    model_lum = bright_ref + (model_lum - bright_ref) * np.where(model_lum < bright_ref, shade_scale, 1.0)
    # 色味（明るさに対する色の比）は、影の白目と明るい白目の色味の間を、明るさで補間する
    # （チャンネルごとに直線を当てはめると、影の側で色が外挿されて赤橙に転ぶ）
    chroma = low[ys, xs] / np.maximum(lum[:, None], 1e-3)
    dark, bright = lum <= np.percentile(lum, 20), lum >= np.percentile(lum, 70)
    dark_l, bright_l = lum[dark].mean(), lum[bright].mean()
    t = np.clip((model_lum - dark_l) / max(bright_l - dark_l, 1e-3), 0, 1)[..., None]
    if bright_chroma:
        # 色味は明るい白目のものだけを使う（kiritan。影の白目の標本は目尻の肌の茶色が混じり、現れた白目が茶色い板になった）
        t = np.ones_like(t)
    model = (chroma[dark].mean(0) * (1 - t) + chroma[bright].mean(0) * t) * model_lum[..., None]
    print(eye["side"], f"白目の陰影: 球の半径 {scale:.2f} 倍 指数 {power} 光の向き ({lx:+.2f}, {ly:+.2f}, {lz:.2f}) 誤差 {np.sqrt(err) * 255:.1f}/255 標本 {len(ys)}")
    return np.clip(model, 0, 1)


def image_alpha(rgba, origin, low, under, opening, iris):
    """虹彩の縁の不透明度を、元の絵から逆算する（元 = 下地 × (1 − a) + 虹彩 × a）。
    形から決めた不透明度では、描かれた位置でも縁に明るい輪・暗い輪が残る（縁のぼかし方が絵と違うため）。
    逆算するのは、縁の帯（半径 − IRIS_EDGE_PX 〜 半径 + IRIS_EDGE_PX）の、目の開いた所だけ。
    内側の明るい模様（虹彩の中の光）まで逆算すると、そこが透けて下地が見えるので、内側は今の値のまま。
    外側は形の不透明度を上限にする（目尻の影まで虹彩と一緒に動かさない）。"""
    out = rgba.copy()
    size = rgba.shape[0]
    ox, oy = origin
    h, w = low.shape[:2]
    y0, y1, x0, x1 = max(oy, 0), min(oy + size, h), max(ox, 0), min(ox + size, w)
    sl = (slice(y0 - oy, y1 - oy), slice(x0 - ox, x1 - ox))
    col = rgba[sl][..., :3]
    lo, un = low[y0:y1, x0:x1], under[y0:y1, x0:x1]
    span = un - col
    # 下地と虹彩の色の差が小さい所は逆算が不安定なので、差の大きい色の成分で重みを付ける
    wgt = np.abs(span)
    a = ((un - lo) * np.sign(span) / np.maximum(np.abs(span), 1e-3) * wgt).sum(-1) / np.maximum(wgt.sum(-1), 1e-3)
    a = np.clip(a, 0, 1)
    gy, gx = np.mgrid[y0:y1, x0:x1]
    d = np.hypot(gx - iris["x"], gy - iris["y"])
    geo = rgba[sl][..., 3]
    band = smooth01((d - (iris["radius"] - IRIS_EDGE_PX)) / 4.0) * np.clip((opening[y0:y1, x0:x1] - 0.5) * 2, 0, 1)
    band *= np.abs(span).max(-1) > 0.08
    target = np.minimum(a, np.maximum(geo, smooth01((iris["radius"] + IRIS_EDGE_PX * 0.5 - d) / (IRIS_EDGE_PX * 0.5))))
    out[sl][..., 3] = geo * (1 - band) + target * band
    return out


def round_iris_alpha(d, r, edge=IRIS_EDGE_PX):
    """丸い虹彩の不透明度: 虹彩の半径の少し内側から、なだらかに消す（元の虹彩の縁と同じくらいの幅）。
    シェーダー（shaders/eyePainting.ts）も同じ式で計算する。"""
    r0 = r - edge * 0.4
    return smooth01((r0 + edge * 1.2 - d) / (edge * 1.2))


def split_highlights(config, image):
    """ハイライト（瞳の白い光）を、虹彩とは別に動く層に分ける。
    設定の eyes[].highlight（x, y, radius）の円の中を周りの色から埋めた画像と、
    ハイライトの RGBA（埋めた色の上に重ねると元に戻る）を返す。"""
    h, w = image.shape[:2]
    gy, gx = np.mgrid[0:h, 0:w]
    out = image.copy()
    layers = {}
    for eye in config["eyes"]:
        hl = eye.get("highlight")
        if not hl:
            continue
        d = np.hypot(gx - hl["x"], gy - hl["y"])
        area = d <= hl["radius"] + HIGHLIGHT_EDGE_PX
        out = harmonic_fill(out, area)
        # 埋めた所が平らな面にならないよう、すぐ下の虹彩の粒（比）を写す
        shift = int(round((hl["radius"] + HIGHLIGHT_EDGE_PX) * 2))
        src = sample(image, gy + float(shift), gx.astype(float))
        grain = src / np.maximum(np.stack([gaussian_filter(src[..., c], 3.5) for c in range(3)], -1), 0.02)
        out = np.where(area[..., None], out * np.clip(grain, 0.5, 1.6), out)
        # 光の色: 円の中心付近の明るい所の平均
        core = d <= hl["radius"] * 0.6
        lum = image.mean(-1)
        bright = core & (lum >= np.percentile(lum[core], 60))
        color = image[bright].mean(0)
        # 不透明度: 埋めた色から光の色へ、どこまで寄っているか（元 = 埋めた色 × (1 − a) + 光の色 × a）
        span = np.maximum(color[None, None, :] - out, 1e-3)
        a = np.clip(((image - out) / span).mean(-1), 0, 1)
        a *= smooth01((hl["radius"] + HIGHLIGHT_EDGE_PX - d) / HIGHLIGHT_EDGE_PX)
        size = int(np.ceil(hl["radius"] + HIGHLIGHT_EDGE_PX)) * 2 + 1
        ox, oy = int(round(hl["x"])) - size // 2, int(round(hl["y"])) - size // 2
        rgba = np.zeros((size, size, 4))
        rgba[..., :3] = color
        rgba[..., 3] = a[oy : oy + size, ox : ox + size]
        layers[f"highlight-{eye['side']}"] = rgba
        layers[f"highlight-origin-{eye['side']}"] = (ox, oy)
    return out, layers


def lid_shade_map(eye, low, top, opening, d, sclera_lum, iris_rgba, origin, cfg) -> np.ndarray:
    """上まぶたが眼球に落とす影とまつげ（lidShadeLayer）。まぶたに付いて動かないので、虹彩と白目の上に固定して掛ける。
    元の絵の明るさ ÷ 影が無いときの明るさ（虹彩は帯より下の、同じ半径の明るさ。白目は球の陰影の当てはめ）を、
    上まぶたの線から帯の深さ（目の高さ × lidShadeDepth）までで取る。虹彩を丸ごと動かすと、虹彩の上を覆っていた影と
    まつげが一緒に動いて消え、目を見開いたように見えた（kiritan、耳飾りの少女）"""
    h, w = low.shape[:2]
    lum = low.mean(-1)
    gy, gx = np.mgrid[0:h, 0:w]
    valid = ~np.isnan(top)
    depth = np.where(valid[None, :], gy - np.nan_to_num(top, nan=0)[None, :], -1e9)
    bottom = column_profile(lid_curve(eye["lids"], "lower"), w)
    height = float(np.nanmedian(bottom - top))
    band = cfg.get("lidShadeDepth", 0.4) * height
    r = eye["iris"]["radius"]
    inside = opening > 0.02
    # 虹彩の、影が無いときの明るさ: 虹彩の下半分（上まぶたの影が届かない）の、中心からの距離ごとの中央値。
    # 瞳孔と縁の暗い輪を影と取り違えない（帯より下だけで取ると、瞳孔の距離の標本が無く、瞳孔が影として固定された）
    rho = d / r
    nb = 10
    idx = np.clip((rho * nb).astype(int), 0, nb - 1)
    iris_px = inside & (d < r - 2) & (gy >= eye["iris"]["y"])
    ref_i = np.full(nb, np.nan)
    for k in range(nb):
        sel = iris_px & (idx == k)
        if sel.sum() > 20:
            ref_i[k] = np.median(lum[sel])
    ref_i = np.where(np.isnan(ref_i), np.nanmedian(ref_i), ref_i)
    # 描かれた虹彩の不透明度（目元の画像の座標へ）
    a = np.zeros((h, w))
    ox, oy = origin
    s = iris_rgba.shape[0]
    y0, x0 = max(oy, 0), max(ox, 0)
    y1, x1 = min(oy + s, h), min(ox + s, w)
    a[y0:y1, x0:x1] = iris_rgba[y0 - oy : y1 - oy, x0 - ox : x1 - ox, 3]
    ref = a * ref_i[idx] + (1 - a) * sclera_lum
    shade = np.clip(lum / np.maximum(ref, 1e-3), 0.05, 1.0)
    line_part = None
    if cfg.get("lidShadeSmooth"):
        # 影は、まぶたの線からの深さで決まる、なだらかな面にする（まつげの線の所 lidShadeLinePx だけは画素ごと）。
        # 画素ごとの値のままだと、虹彩の所（虹彩の基準）と白目の所（球の基準）で見積もりが食い違い、
        # 描かれた虹彩の輪郭の形の段が影の層に残る。虹彩が退くと、白目の上に元の虹彩の輪郭が白濁した輪として見えた
        # （耳飾りの少女、2026-12-11 の指摘）。横の向きには虹彩より広い幅でならし、目頭・目尻のゆるやかな違いだけ残す
        line_px = cfg.get("lidShadeLinePx", 5.0)
        xs = np.nonzero(valid & inside.any(0))[0]
        n_depth = int(np.ceil(band)) + 6
        dd = np.arange(-4, n_depth, dtype=float)
        ys_s = np.nan_to_num(top, nan=0)[None, xs] + dd[:, None]
        grid = map_coordinates(shade, [ys_s, np.broadcast_to(xs[None, :].astype(float), ys_s.shape)], order=1, mode="nearest")
        wgt = map_coordinates(inside.astype(float), [ys_s, np.broadcast_to(xs[None, :].astype(float), ys_s.shape)], order=1, mode="constant")
        sig = (1.0, r * 0.8)
        smooth = gaussian_filter(grid * wgt, sig, mode="nearest") / np.maximum(gaussian_filter(wgt, sig, mode="nearest"), 1e-3)
        prof = np.ones((h, w))
        dep_i = depth[:, xs] + 4
        ok = (dep_i >= 0) & (dep_i <= len(dd) - 1)
        di = np.clip(dep_i, 0, len(dd) - 1)
        d0 = np.floor(di).astype(int)
        d1 = np.minimum(d0 + 1, len(dd) - 1)
        f = di - d0
        cols = np.arange(len(xs))[None, :]
        val = smooth[d0, cols] * (1 - f) + smooth[d1, cols] * f
        prof[:, xs] = np.where(ok, val, 1.0)
        near = 1 - smooth01((depth - line_px) / max(line_px, 1.0))
        # 虹彩に掛けるのは、まつげの線の所だけ（線より深い所のなだらかな影は、虹彩の描かれた明暗と区別できない。
        # 虹彩をこの影で割ると、虹彩の上が明るくなり、動いたときに虹彩の中の明るい弧として付いてきた。kiritan、2026-12-11）
        line_part = 1 - (1 - shade) * near
        line_u = shade
        if cfg.get("lidShadeLineScleraRef"):
            # 下地（埋めた白目）に掛ける線の所の影は、虹彩の所でも白目の明るさを基準にする。描かれた虹彩の所を虹彩の基準で
            # 見積もると影がほとんど掛からず、虹彩が動くと、埋めた明るい白目がまぶたの線のすぐ下に細い明るい縁として
            # 見えた（kiritan・耳飾りの少女、round 6 の批評）
            line_u = np.clip(lum / np.maximum(sclera_lum, 1e-3), 0.05, 1.0)
        shade = line_u * near + prof * (1 - near)
    # 帯の中だけ。帯の下の 3 割で 1 へ戻す
    ramp = 1 - smooth01((depth - band * 0.7) / max(band * 0.3, 1.0))
    edge_px = cfg.get("lidShadeEdgePx")
    if edge_px:
        # 目の開いた範囲の縁（目頭・目尻・下まぶた）では、影を 1 へなだらかに戻す。縁で急に 1 に戻ると、
        # 現れた白目だけが縁でくっきり暗くなり、目の形に切り抜いた板の縁のような硬い線に見えた（kiritan、2026-12-11）
        inside_w = smooth01((gaussian_filter((opening > 0.5).astype(float), edge_px * 0.5) - 0.35) / 0.5)
        # 上まぶたの線の所では戻さない（線の影が消えると、埋めた白目が線に沿った明るい縁として見えた。round 6）
        lp = cfg.get("lidShadeLinePx", 5.0)
        cols = (opening > 0.5).any(0)[None, :]
        near_top = smooth01((depth + 4) / 2) * (1 - smooth01((depth - 2 * lp) / max(lp, 1.0))) * cols
        inside_w = np.maximum(inside_w, near_top)
    else:
        inside_w = inside
    weight = ramp * inside_w * (depth > -4)
    shade = 1 - (1 - shade) * weight
    iris_shade = shade if line_part is None else 1 - (1 - line_part) * weight
    return gaussian_filter(shade, 0.7), gaussian_filter(iris_shade, 0.7)


def build_layers(config, image):
    # ハイライトは先に取り出し、残り（光を消した目）から層を作る
    image, highlight_layers = split_highlights(config, image)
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
    layers = {"visibleSlopeAware": bool(config["eyeLayers"].get("visibleSlopeAware"))}
    fill_all = np.zeros((h, w))
    iris_src = {}
    keep_orig = np.zeros((h, w))
    for eye in config["eyes"]:
        side = eye["side"]
        sclera_ref = None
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
        iris_threshold = iris_lum + (sclera_lum - iris_lum) * config["eyeLayers"].get("irisThresholdMix", 0.3)

        # 虹彩の層: まぶたの縁から離れ、白目の色が混じっていない所だけを「見えている」とする
        visible = gaussian_filter(inside.astype(float), 3) > 0.99
        lid_margin = config["eyeLayers"].get("irisLidMarginPx")
        if lid_margin:
            # 上まぶたの線のすぐ下（描かれたまつげの線の暗さ）を虹彩の層に入れない。入れると、動いた虹彩の中を横切る
            # 暗い線として付いてきた（kiritan、2026-12-11 の批評）
            visible &= np.nan_to_num(ys_minus_top(top, h), nan=-1e9) > lid_margin
        if config["eyeLayers"].get("irisRadialFill"):
            # 白目が混じるのは縁の近くだけ。内側の明るい模様（耳飾りの少女の右の目の、右下の反射）は虹彩の一部として運ぶ
            # kiritan は虹彩が小さく縁がぼけているので、白目の色が内側まで混じる。irisVisibleScale で内側へ絞る
            visible &= (lum < iris_threshold) | (d < ir["radius"] * config["eyeLayers"].get("irisVisibleScale", 0.75))
        else:
            visible &= lum < iris_threshold
        # 虹彩の半径の外（下まぶたの影など）は虹彩の層に入れない。動かすと暗い弧として付いてくるため
        visible &= d < ir["radius"] - 2
        # 虹彩自身の細かい明暗は、固定の比 R が受け持つ（ここでは持たない）
        gain = plain
        iris_src[side] = visible.copy()
        rgba, origin = iris_layer(
            low_clean,
            gain,
            eye,
            visible.astype(float),
            config["eyeLayers"].get("irisGrainClip"),
            config["eyeLayers"].get("irisRadialFill", False),
            config["eyeLayers"].get("irisEdgeClampPx"),
            config["eyeLayers"].get("irisFillRampDeg", 15.0),
            config["eyeLayers"].get("irisLimbus"),
            config["eyeLayers"].get("irisOuterMirror"),
        )
        layers[f"iris-{side}"] = rgba
        layers[f"origin-{side}"] = origin

        # 下地: 虹彩の円（＋縁）の中を、白目として見えている明るい所の色だけから埋める。
        # まぶたの暗い帯や虹彩の縁の色は基準にしない（埋めた白目が灰色に沈まないように）
        fill_area = (d <= ir["radius"] + IRIS_EDGE_PX) & (opening > 0.02)
        domain = binary_dilation(opening > 0.02, iterations=config["eyeLayers"].get("fillDomainDilatePx", 2))
        # 境界には元の色をそのまま使う（目尻・目頭の影の暗さを残す）。虹彩の暗い暈が境界に入らないよう、
        # 埋める円は虹彩の縁より FILL_MARGIN_PX 外まで広げる
        fill_wide = (d <= ir["radius"] + IRIS_EDGE_PX + FILL_MARGIN_PX) & domain
        if config["eyeLayers"].get("irisAlphaFromImage"):
            # 縁の暗さは虹彩の不透明度として逆算するので、埋めるのは縁のすぐ外まで。
            # 外まで埋めると、描かれている影の白目（目尻の暗がり）まで明るい白目に塗り替わる
            # irisFillOuterPx: 埋める円の、虹彩の半径より外の幅。描かれた虹彩の縁の暗いにじみ（絵の縁のぼけ＋L のぼかし）が
            # 埋める円の外に残ると、虹彩が退いたときに白目の上に灰色の輪として残る（耳飾りの少女、2026-12-11 の指摘
            # 「虹彩の周りに白濁した半透明のリング」）。その絵では、にじみの外まで埋める
            fill_wide = (d <= ir["radius"] + config["eyeLayers"].get("irisFillOuterPx", IRIS_EDGE_PX * 0.5 + 2)) & domain
        # 1 回目: 目の内側だけで埋める。まぶたの暗い帯は境界に使わない（埋めた白目が灰色に沈まないように）
        interior = opening > 0.5
        filled = harmonic_fill(low_clean, fill_wide & interior, interior)
        # 2 回目: まぶたの縁の細い帯を、1 回目の結果と帯の色の間でつなぐ
        filled = harmonic_fill(filled, fill_wide & ~interior, domain)
        if config["eyeLayers"].get("scleraModel"):
            # 隠れていた白目は、球の陰影 × 白目の色で描き、境界の近く（SCLERA_BLEND_PX）だけ元の色へなじませる。
            # ラプラスで埋めると、遠い所まで境界（まぶたの影）の灰色が広がり、平らな冷たい灰色の面になる
            # 当てはめる白目: 虹彩の縁の外の、目の開いた所（明るい所も影の所も）。まぶたの縁の影の帯は除く
            below_top = np.nan_to_num(ys_minus_top(top, h), nan=-1e9)
            above_bottom = np.nan_to_num(column_profile(lid_curve(eye["lids"], "lower"), w)[None, :] - np.arange(h)[:, None], nan=-1e9)
            fit_px = inside & (d > ir["radius"] + IRIS_EDGE_PX * 0.5 + 3) & (below_top > LID_SHADOW_PX * 2) & (above_bottom > 6)
            model = sclera_shading(
                eye,
                low_clean,
                fit_px,
                config["eyeLayers"].get("scleraShadeScale", 1.0),
                config["eyeLayers"].get("scleraBrightChroma", False),
            )
            sclera_ref = model.mean(-1)
            region = fill_wide & interior
            known = low_clean - model
            if config["eyeLayers"].get("lidShadeLayer"):
                # 上まぶたの帯（描かれた影とまつげ）は固定の影の層が掛けるので、埋める白目へ引き込まない（影が二重になり、暗い点が残る）
                bottom_l = column_profile(lid_curve(eye["lids"], "lower"), w)
                band_px = config["eyeLayers"].get("lidShadeDepth", 0.4) * float(np.nanmedian(bottom_l - top))
                # residualBandPx: 止めるのを上まぶたの線の近くだけにする。帯の深さまで止めると、目の端の描かれた陰（帯の
                # 深さの中にある）の色が届かず、現れた白目が目の端で周りより暗い板になった（耳飾りの少女、round 6）
                band_stop = config["eyeLayers"].get("residualBandPx", band_px)
                in_band = (below_top >= -4) & (below_top < band_stop)
                known = np.where((in_band & ~region)[..., None], 0.0, known)
            blend_px = config["eyeLayers"].get("scleraBlendPx", SCLERA_BLEND_PX)
            out_px = config["eyeLayers"].get("scleraResidualOutsidePx")
            # scleraResidualOutsidePx: なじませる境界に、目の開いた範囲のすぐ外（描かれたまぶたの縁の陰）も含める。
            # 目の内側だけだと縁が「つながっていない」扱いになり、埋めた白目が開いた範囲の縁まで同じ明るさのまま届いて、
            # 外の暗い陰とくっきり切り替わった。虹彩が退くと、目の形に切り抜いたガラスの縁のように見えた（耳飾りの少女、round 6）
            res_domain = binary_dilation(opening > 0.02, iterations=out_px) if out_px else interior
            residual = harmonic_fill(known, region, res_domain, screen=1 / blend_px**2)
            filled = np.where(region[..., None], model + residual, filled)
            tex = config["eyeLayers"].get("scleraTextureCopy")
            if tex:
                # 現れた白目に、同じ目の見えている白目の粒を写す（kiritan）。元画像を 4 倍に拡大した絵なので、
                # 絵の粒は細かい成分（比）ではなく L の側にある。球の陰影とラプラスで埋めただけでは、のっぺりした板に見えた
                sig = tex.get("sigmaPx", 6.0)
                lum_l = low_clean.mean(-1)
                grain = lum_l / np.maximum(gaussian_filter(lum_l, sig), 0.02)
                src_ok = fit_px & (gaussian_filter(fit_px.astype(float), 2) > 0.99)
                g_fill = np.ones((h, w))
                todo = region.copy()
                r_i = ir["radius"]
                for sx in [k * r_i for k in (-2.0, 2.0, -2.4, 2.4, -1.6, 1.6, -2.8, 2.8, -1.2, 1.2)]:
                    for sy in (0, -8, 8, -16, 16):
                        if not todo.any():
                            break
                        yy, xx = np.nonzero(todo)
                        ys2, xs2 = yy + sy, (xx + sx).round().astype(int)
                        okk = (ys2 >= 0) & (ys2 < h) & (xs2 >= 0) & (xs2 < w)
                        okk[okk] = src_ok[ys2[okk], xs2[okk]]
                        g_fill[yy[okk], xx[okk]] = grain[ys2[okk], xs2[okk]]
                        todo[yy[okk], xx[okk]] = False
                # 写した塊の継ぎ目をなじませる
                g_fill = 1 + gaussian_filter(g_fill - 1, 0.6)
                filled = np.where(region[..., None], filled * g_fill[..., None], filled)
        corner_px = config["eyeLayers"].get("scleraCornerShadePx")
        if corner_px:
            # 現れた白目を、目頭・目尻へ向かって暗くする（kiritan。目の端は奥まって影になる。明るいまま端で切れると縦の線に見える）
            a_x, b_x = sorted(p[0] for p in eye["lids"]["corners"])
            near = np.exp(-np.clip(gx - a_x, 0, None) / corner_px) + np.exp(-np.clip(b_x - gx, 0, None) / corner_px)
            shade = 1 - config["eyeLayers"].get("scleraCornerShade", 0.5) * np.clip(near, 0, 1)
            filled = np.where(fill_wide[..., None], filled * shade[..., None], filled)
        # 上まぶたの影: 開いた線のすぐ下ほど暗い
        ys = np.arange(h, dtype=float)[:, None]
        depth = ys - np.nan_to_num(top, nan=-1e9)[None, :]
        # まぶたの線の所の色（帯の下の端）から、下へ向かって単調に白目の色へ戻す（線や段を作らない）
        line_y = np.clip(np.nan_to_num(top, nan=0) + 1, 0, h - 1)
        line_col = sample(low_clean, np.broadcast_to(line_y[None, :], (h, w)), gx.astype(float))
        k = np.exp(-np.clip(depth, 0, None) / LID_SHADOW_PX)[..., None]
        if not config["eyeLayers"].get("lidShadeLayer"):
            # lidShadeLayer の絵は、描かれた影そのもの（固定の層）が現れた白目にも掛かるので、ここでは描かない
            filled = filled + (line_col - filled) * k
        soft_fill = gaussian_filter(fill_wide.astype(float), config["eyeLayers"].get("fillBlendPx", 2.0))[..., None]
        if config["eyeLayers"].get("fillStopAtUpperLine"):
            # 埋めた白目を、目の開いた範囲（上下のまぶたの線と目の端）の外へにじませない。線の外の数 px が明るくなり、
            # 目の形に沿った明るい縁（ガラスの縁のような輪郭）になった（耳飾りの少女・kiritan、round 6）
            # fillStopSoftPx: 上・下の線での切り方の幅。下まぶたの線を 1.5px で切ると、現れた白目の下の縁が
            # まっすぐな硬い線になり、目尻がナイフの刃先のように尖った（kiritan、round 7・8 の批評）
            st, sb = config["eyeLayers"].get("fillStopSoftPx", [1.5, 1.5])
            soft_fill = soft_fill * soft_between(top, column_profile(lid_curve(eye["lids"], "lower"), w), (h, w), st, sb, True)[..., None]
        under = under * (1 - soft_fill) + filled * soft_fill

        # 固定の比 R: 埋めた所（と閉じたまぶたが覆う所）は、目の上の肌のひびの網を、列をそろえて写す。
        # 元の白い傷は元の位置に残す
        bottom = column_profile(lid_curve(eye["lids"], "lower"), w)
        lid_area = soft_between(top, bottom, (h, w), 4, 4)
        replace = np.clip(np.maximum(soft_fill[..., 0], lid_area * 0.0) * 1.0, 0, 1)
        replace = np.maximum(replace, gaussian_filter(((d <= ir["radius"] + IRIS_EDGE_PX) & (opening > 0.02)).astype(float), 2.0))
        shift = config["eyeLayers"].get("skinCopyShiftPx", 110)
        skin = sample(ratio, gy - float(shift), gx.astype(float))
        if config["eyeLayers"].get("skinCleanDots"):
            # 小さな暗い点（絵の具の粒・汚れ）は、白目に写すと穴や汚れに見える。線としてつながったひびだけを残す
            dots = skin.mean(-1) < 0.85
            lab_s, _ = label(dots, structure=np.ones((3, 3)))
            size_s = np.bincount(lab_s.ravel())
            small = dots & (size_s[lab_s] < CRACK_MIN_PX)
            skin = np.where(binary_dilation(small, iterations=1)[..., None], 1.0, skin)
        skin_power = config["eyeLayers"].get("skinCrackPower", 0.85)
        lid_power = config["eyeLayers"].get("lidCrackPower", 1.3)
        if config["eyeLayers"].get("skinRatioNormalize"):
            # 写した比の平均を 1 にそろえる（ひびの線だけを運び、面全体の明るさは変えない）。
            # 平均が 1 より小さいまま掛けると、差し替えた範囲（目の開いた形）が一段暗い楕円として見える
            local = np.stack([gaussian_filter(skin[..., c], 10) for c in range(3)], -1)
            skin = skin / np.maximum(local, 0.3)
        # 元の比（虹彩の絵の具の粒）と、写した肌のひびを、明るさの比として半分ずつ混ぜる。
        # 元の位置の虹彩はほぼそのまま見え、虹彩が退いた白目にはひびの網が現れる。白い傷は元のまま
        # 虹彩を消した所の下地には、目の上の肌のひびの網（と粒）をそのまま写す
        # 虹彩のひびは固定の傷 S が持つので、肌の網は弱めに重ねる（網が二重に見えないように）
        fixed_ratio = fixed_ratio * (1 - replace[..., None]) + np.power(skin, skin_power) * replace[..., None]
        ko = config["eyeLayers"].get("underKeepOriginal")
        if ko and side in ko.get("eyes", [side]):
            # 虹彩の円のうち、目頭・目尻の陰の側の外周は、描かれた絵では虹彩ではなく、陰の中の白目（ざらついた灰褐色）。
            # 合成した白目で埋めると、目の形に切り抜いたなめらかな灰色の板に縁の暗い帯が付き、虹彩が退くと
            # 半透明のレンズの尾に見えた（耳飾りの少女、round 8・9 の「レモンの尻尾」）。ここは元の絵のまま残す
            deg = np.degrees(np.arctan2(gy - ir["y"], gx - ir["x"]))
            lo_a, hi_a = ko["angles"]
            ramp = ko.get("rampDeg", 15.0)
            wa = smooth01((deg - lo_a) / ramp) * smooth01((hi_a - deg) / ramp)
            wr = smooth01((d - (ir["radius"] - ko["fromPx"])) / ko.get("rampPx", 8.0))
            wk = wa * wr * (opening > 0.02)
            keep_orig = np.maximum(keep_orig, wk)
            fixed_ratio = fixed_ratio * (1 - wk[..., None]) + plain * wk[..., None]
        # 閉じたまぶたが覆う所（目の開いた範囲）は、まぶたの肌として、ひびの網を全体に写す
        cover = gaussian_filter((opening > 0.3).astype(float), 3.0)[..., None]
        # 閉じたまぶたのひびは、周りの肌より薄く見えやすい（明るい面の上で平らに見える）ので少し強める
        lid_ratio = lid_ratio * (1 - cover) + np.power(skin, lid_power) * cover
        if config["eyeLayers"].get("irisAlphaFromImage"):
            # 合成と同じ式（下地 × 固定の比 の上に虹彩）で、元の絵（傷を除いた所）に合う不透明度を逆算する
            layers[f"iris-{side}"] = image_alpha(rgba, origin, low_clean * plain, under * fixed_ratio, opening, ir)
            # 動いたときの丸い縁の幅（irisRoundEdgePx）。広いと、暗い虹彩と明るい白目が混ざった灰色の輪になる
            layers["irisRoundEdgePx"] = config["eyeLayers"].get("irisRoundEdgePx", IRIS_EDGE_PX)
            # irisRoundInsetPx: 動いたときの丸い形の半径を、設定の半径より内側にする。設定の半径のままだと、元の絵の
            # 虹彩（縁の明るさの中間が半径 − 3px 前後）より一回り大きく縁のはっきりした円盤になり、ガラス玉・見開いた目に
            # 見えた（耳飾りの少女、round 7・8 の「半透明の輪」）
            inset = ir.get("roundInsetPx", config["eyeLayers"].get("irisRoundInsetPx", 0))
            layers[f"iris-shape-{side}"] = (ir["x"] - origin[0], ir["y"] - origin[1], ir["radius"] - inset)
        print(side, f"iris lum {iris_lum:.3f} sclera lum {sclera_lum:.3f}")
        if config["eyeLayers"].get("lidShadeLayer"):
            ref = sclera_ref if sclera_ref is not None else np.full((h, w), sclera_lum)
            shade_e, shade_i = lid_shade_map(eye, low_clean, top, opening, d, ref, layers[f"iris-{side}"], origin, config["eyeLayers"])
            hl = highlight_layers.get(f"highlight-{side}")
            if hl is not None:
                # ハイライトを取り除いた跡は影ではない（固定すると、虹彩が退いた白目に暗い点として残る）
                hx, hy = highlight_layers[f"highlight-origin-{side}"]
                mask = np.zeros((h, w))
                hh, hw = hl.shape[:2]
                y0, x0 = max(hy, 0), max(hx, 0)
                y1, x1 = min(hy + hh, h), min(hx + hw, w)
                mask[y0:y1, x0:x1] = hl[y0 - hy : y1 - hy, x0 - hx : x1 - hx, 3] > 0.02
                mask = gaussian_filter(binary_dilation(mask > 0, iterations=4).astype(float), 2.0)
                shade_e = shade_e + (1 - shade_e) * mask
                shade_i = shade_i + (1 - shade_i) * mask
            lower_px = config["eyeLayers"].get("scleraLowerShadePx")
            if lower_px:
                # 下まぶたの際の影（下まぶたの縁と涙の縁）。上まぶたの影と同じく固定の層に入れる（描かれた位置では打ち消され、
                # 現れた白目にだけ効く）。明るいまま下まぶたの線で切れると、平らな板を目の形に切り抜いたように見えた（kiritan、2026-12-11）
                bottom_e = column_profile(lid_curve(eye["lids"], "lower"), w)
                up = np.nan_to_num(bottom_e, nan=1e9)[None, :] - gy
                lower = 1 - config["eyeLayers"].get("scleraLowerShade", 0.4) * np.exp(-np.clip(up, 0, None) / lower_px)
                edge_px = config["eyeLayers"].get("lidShadeEdgePx", 0)
                open_w = (
                    smooth01((gaussian_filter((opening > 0.5).astype(float), edge_px * 0.5) - 0.35) / 0.5)
                    if edge_px
                    else (opening > 0.02).astype(float)
                )
                shade_e = shade_e * (1 - (1 - lower) * open_w)
            layers[f"lidShade-{side}"] = shade_e
            layers[f"lidShadeIris-{side}"] = shade_i
            fill_all = np.maximum(fill_all, soft_fill[..., 0])

    hair = front_hair_mask(config, low_clean) if config["eyeLayers"].get("frontHair") else None
    if hair is not None:
        # 前髪（kiritan）: まぶたより手前にある。元の色のまま一番上に固定して重ねる（白い傷の層と同じ置き方）
        scratch_rgba[..., :3] = np.where(hair[..., None] > scratch_rgba[..., 3:4], image, scratch_rgba[..., :3])
        scratch_rgba[..., 3] = np.maximum(scratch_rgba[..., 3], hair)
        layers["hair"] = hair
    if config["eyeLayers"].get("lidShadeLayer"):
        # 影を外した明るさで持ち、合成で固定の影を掛け直す（動かしていない合成は元の絵のまま）。
        # 埋めた白目（虹彩の後ろ）は影の無い白目として描いてあるので割らない（現れたときに描かれた影が掛かる）
        # 影は 2 枚: 下地（白目）に掛ける影（G）と、虹彩に掛ける影（B、まつげの線の所だけ）。
        # 下地は虹彩より先に影を掛け、虹彩は自分の影を掛けてから重ねる（シェーダーと同じ順）
        shade_all = np.ones((h, w))
        iris_all = np.ones((h, w))
        for eye in config["eyes"]:
            shade_all = np.minimum(shade_all, layers[f"lidShade-{eye['side']}"])
            iris_all = np.minimum(iris_all, layers[f"lidShadeIris-{eye['side']}"])
        # 割った値が 1 を超えると、画像に保存するときに切り捨てられ、シェーダーの合成が元の絵とずれる
        # （描かれた位置でも、まつげの線に沿って明るい線が出た）。割っても 1 を超えない所までしか暗くしない
        floor = under.max(-1) * (1 - fill_all)
        floor_i = np.zeros((h, w))
        for eye in config["eyes"]:
            side = eye["side"]
            rgba = layers[f"iris-{side}"]
            ox, oy = layers[f"origin-{side}"]
            s = rgba.shape[0]
            y0, x0 = max(oy, 0), max(ox, 0)
            y1, x1 = min(oy + s, h), min(ox + s, w)
            part = rgba[y0 - oy : y1 - oy, x0 - ox : x1 - ox]
            floor_i[y0:y1, x0:x1] = np.maximum(floor_i[y0:y1, x0:x1], part[..., :3].max(-1) * (part[..., 3] > 0.01))
        shade_all = np.maximum(shade_all, np.clip(floor / 0.99, 0, 1))
        iris_all = np.maximum(iris_all, np.clip(floor_i / 0.99, 0, 1))
        for eye in config["eyes"]:
            layers[f"lidShade-{eye['side']}"] = np.maximum(layers[f"lidShade-{eye['side']}"], shade_all)
            layers[f"lidShadeIris-{eye['side']}"] = np.maximum(layers[f"lidShadeIris-{eye['side']}"], iris_all)
        layers["lidShade"] = shade_all
        layers["lidShadeIris"] = iris_all
        under = under * ((1 - fill_all) / shade_all + fill_all)[..., None]
        for eye in config["eyes"]:
            side = eye["side"]
            rgba = layers[f"iris-{side}"].copy()
            ox, oy = layers[f"origin-{side}"]
            s = rgba.shape[0]
            crop = np.ones((s, s))
            y0, x0 = max(oy, 0), max(ox, 0)
            y1, x1 = min(oy + s, h), min(ox + s, w)
            crop[y0 - oy : y1 - oy, x0 - ox : x1 - ox] = iris_all[y0:y1, x0:x1]
            # 割るのは、元の絵から色を取った所（見えていた所）だけ。まぶたの裏の埋めた色は影を含まないので、割ると
            # まつげの線に沿った明るい弧になり、虹彩が動くと斜めの明るい筋として付いてきた（kiritan、round 7・8 の批評）
            src = np.zeros((s, s))
            src[y0 - oy : y1 - oy, x0 - ox : x1 - ox] = gaussian_filter(iris_src[side].astype(float), 1.5)[y0:y1, x0:x1]
            crop = 1 - (1 - crop) * src
            rgba[..., :3] = np.clip(rgba[..., :3] / crop[..., None], 0, 1)
            layers[f"iris-{side}"] = rgba
    if keep_orig.any():
        # 元の絵のまま残す所: 合成で固定の影（lidShade）が掛かるので、影で割っておく
        sh = layers.get("lidShade", np.ones((h, w)))
        under = under * (1 - keep_orig[..., None]) + (low_clean / np.maximum(sh, 0.05)[..., None]) * keep_orig[..., None]
    layers["under"] = under
    layers["ratio"] = fixed_ratio
    layers["strong"] = strong_ratio
    layers["scratch"] = scratch_rgba
    layers["lidRatio"] = lid_ratio
    # まぶたを下ろすときに読む L（傷を埋めた L から、さらに絵の傷みの点を消したもの。伸ばすと縦の筋になる）
    lid_low = low_clean.copy()
    for x, y, r in config["eyeLayers"].get("lidSourceSpots", []):
        lid_low = harmonic_fill(lid_low, np.hypot(gx - x, gy - y) <= r)
    # 伸ばして下ろす肌の L を、さらにぼかす（まつ毛や絵の具の点が、縦に伸びた筋にならないように）
    if hair is not None:
        # まぶたを下ろすときに伸ばす肌と、閉じた目の画像から髪を消す（髪の筋が下へ引き伸ばされないように）
        lid_low = harmonic_fill(lid_low, binary_dilation(hair > 0.05, iterations=3))
    blur = config["eyeLayers"].get("lidLowBlurPx")
    if blur:
        lid_low = np.stack([gaussian_filter(lid_low[..., c], blur) for c in range(3)], -1)
    layers["low"] = lid_low
    layers["lidParams"] = lid_params(config)
    if config["eyeLayers"].get("lidClosedImage"):
        if config["eyeLayers"].get("closedLidNatural"):
            layers["lidClosed"] = closed_lid_natural(config, lid_low, low_clean, ratio, image)
        else:
            layers["lidClosed"] = closed_lid_image(config, lid_low)
    layers.update(highlight_layers)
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


# 閉じた目の画像の、まつ毛の線（閉じる線に沿った暗い線）の濃さと太さ px
CLOSED_LASH_DARKEN = 0.5
CLOSED_LASH_PX = 3.5


def closed_lid_image(config, low: np.ndarray) -> np.ndarray:
    """閉じきったまぶたの L（なめらかな成分）を作る（耳飾りの少女。設定 lidClosedImage）。
    上まぶたのしわから下まぶたまでを、周りの肌の L からラプラスでなめらかにつなぐ。
    周りの光の当たり方がそのまま入るので、伸ばした肌のような影の色の板にならず、外周に輪郭も出ない。
    閉じる線には、細いまつ毛の線を足す。ひびの網は固定の lidRatio が受け持つ（ここでは持たない）。"""
    h, w = low.shape[:2]
    lp = lid_params(config)
    out = low.copy()
    ys = np.arange(h, dtype=float)[:, None]
    for eye in config["eyes"]:
        lids = eye["lids"]
        top = column_profile(lid_curve(lids, "upper"), w)
        bottom = column_profile(lid_curve(lids, "lower"), w)
        closed = column_profile(lid_curve(lids, "closed"), w)
        crease = top - lp["band"] - lp["skin"]
        valid = ~np.isnan(top)
        region = valid[None, :] & (ys >= np.nan_to_num(crease, nan=1e9)[None, :]) & (ys <= np.nan_to_num(bottom, nan=-1e9)[None, :] + 3)
        out = harmonic_fill(out, region)
        # まつ毛の線: 閉じる線に沿って暗く。目頭・目尻へ向かって細く消す
        xs = np.nonzero(valid)[0]
        x0, x1 = xs.min(), xs.max()
        taper = np.zeros(w)
        taper[x0 : x1 + 1] = smooth01(np.minimum(np.arange(x0, x1 + 1) - x0, x1 - np.arange(x0, x1 + 1)) / 30.0)
        dist = (ys - np.nan_to_num(closed, nan=-1e9)[None, :]) / CLOSED_LASH_PX
        lash = CLOSED_LASH_DARKEN * np.exp(-(dist**2)) * taper[None, :]
        out = out * (1 - lash[..., None])
    return out


def front_hair_mask(config, low: np.ndarray) -> np.ndarray:
    """まぶたの上の、伸ばして下ろす肌の範囲にかかる前髪（暗い所）のマスク（0〜1）。kiritan の右の目は前髪が上まぶたに接する。
    まぶたの縁の暗い帯（lidBandPx）より上だけを見る（帯は髪と同じくらい暗いが、まぶたと一緒に動く）。"""
    h, w = low.shape[:2]
    lp = lid_params(config)
    opt = config["eyeLayers"]["frontHair"]
    ys = np.arange(h, dtype=float)[:, None]
    lum = low.mean(-1)
    out = np.zeros((h, w))
    for eye in config["eyes"]:
        if eye["side"] not in opt.get("eyes", [e["side"] for e in config["eyes"]]):
            continue
        top = column_profile(lid_curve(eye["lids"], "upper"), w)
        valid = ~np.isnan(top)
        t = np.nan_to_num(top, nan=-1e9)[None, :]
        hard = valid[None, :] & (ys < t - lp["band"] - opt.get("gapPx", 3)) & (ys > t - lp["band"] - lp["skin"] - opt.get("abovePx", 40))
        # 下の端（まぶたの縁の帯の手前）は 8px かけて消す。硬く切ると、まぶたが下りたときに髪の端が線になる
        fade = smooth01((t - lp["band"] - opt.get("gapPx", 3) - ys) / 8.0)
        zone = hard
        # 明るさの絶対値で決める（範囲の中のいちばん暗い所を髪とみなすと、髪の無い目でまぶたのしわの影を拾う）。
        # kiritan: 髪 0.08〜0.12、髪の影の肌 0.22、まぶたの縁の帯 0.18
        skin_lum, hair_lum = opt.get("skinLum", 0.17), opt.get("hairLum", 0.11)
        a = np.clip((skin_lum - lum) / (skin_lum - hair_lum), 0, 1)
        out = np.maximum(out, a * zone * fade)
    return gaussian_filter(out, 1.5)


# 閉じた目の自然な形（closedLidNatural）: まつ毛の線の太さ px（目頭 → いちばん太い所）、毛先の長さ px、眼球のふくらみの陰影の強さ
# kiritan は 4 倍に拡大した画像で作るので、元の画像の 1 画素 = 4px。細すぎる線は表示で消える
NATURAL_LASH_PX = (1.6, 4.2)
NATURAL_LASH_STRAND_PX = (10.0, 22.0)
NATURAL_LASH_STRAND_WIDTH_PX = 1.5
# 閉じたまぶたを埋めるとき、下の境界を下まぶたの線のこの px 下から取る（シェーダーが元の絵へ戻す所。離すと境目に段ができる）
NATURAL_BOTTOM_PX = 3
# 塗り直す範囲の上の端: まつげの帯（lidBandPx）のさらにこの px 上から
NATURAL_BAND_MARGIN_PX = 4
NATURAL_DOME_SHADE = 0.16


def closed_lid_natural(config, low: np.ndarray, low_clean: np.ndarray, ratio: np.ndarray, image: np.ndarray) -> np.ndarray:
    """閉じきったまぶたの L（kiritan）。closed_lid_image と同じく周りの肌からなめらかにつなぎ、さらに:
    - 眼球のふくらみの陰影（左上からの光。閉じたまぶたは眼球の丸みに沿う）
    - まつ毛: 描かれた上まぶたのまつ毛の色で、目頭は細く目尻へ向かって太く、端で消える線と、目尻寄りの短い毛先
    黒い 1 本の線にしない。"""
    h, w = low.shape[:2]
    lp = lid_params(config)
    # 上まぶたの肌（まつげの帯より上）は、元の絵をそのまま使う（シェーダーは閉じた所で固定の細かい成分を掛けないので、
    # この画像が細かい成分まで持つ）。ぼかした肌で塗り直すと、周りより平らな板に見える
    out = image.copy()
    ys = np.arange(h, dtype=float)[:, None]
    gy, gx = np.mgrid[0:h, 0:w].astype(float)
    for eye in config["eyes"]:
        lids = eye["lids"]
        top = column_profile(lid_curve(lids, "upper"), w)
        bottom = column_profile(lid_curve(lids, "lower"), w)
        closed = column_profile(lid_curve(lids, "closed"), w)
        valid = ~np.isnan(top)
        # 塗り直す上の端: まつげの帯の暗さが、上の肌の明るさに戻る所（列ごと）。固定の幅だと、太い帯の上側が縁取りに残る
        lum = low.mean(-1)
        fill_top = np.full(w, np.nan)
        for x in np.nonzero(valid)[0]:
            t0 = int(round(top[x]))
            ref = np.median(lum[max(t0 - 45, 0) : max(t0 - 30, 1), x])
            y = t0
            while y > t0 - 40 and lum[y, x] < ref * 0.92:
                y -= 1
            fill_top[x] = y - NATURAL_BAND_MARGIN_PX
        fill_top[valid] = gaussian_filter(fill_top[valid], 4.0, mode="nearest")
        fill_top = np.minimum(fill_top, top - lp["band"] - NATURAL_BAND_MARGIN_PX)
        region = valid[None, :] & (ys >= np.nan_to_num(fill_top, nan=1e9)[None, :]) & (ys <= np.nan_to_num(bottom, nan=-1e9)[None, :] + NATURAL_BOTTOM_PX)
        # 境界の色は、前髪を消した肌（low）から取る（髪の暗さが閉じた面ににじまないように）
        smooth = harmonic_fill(low, region)
        # 眼球のふくらみ: 目の開いた範囲を覆う楕円の面の向きで、光の当たる量を変える
        (ax, ay), (bx, by) = lids["corners"]
        cx, cy = (ax + bx) / 2, np.nanmean(closed) - 6
        rx = abs(bx - ax) / 2 + 6
        ry = max(np.nanmax(bottom - top) * 0.9, 10)
        u, v = (gx - cx) / rx, (gy - cy) / ry
        z = np.sqrt(np.clip(1 - u * u - v * v, 0, 1))
        light = np.array([-0.45, -0.35, 0.82])
        shade = (u * light[0] + v * light[1] + z * light[2]) * (z > 0)
        inside = smooth01(z / 0.35) * region
        smooth = smooth * (1 + NATURAL_DOME_SHADE * (shade - 0.55) * inside)[..., None]
        # ひびと粒: 頬（skinCopyShiftPx の所）の細かい成分（比）を写し、平均を 1 にそろえて掛ける。
        # シェーダーは閉じた所で固定の細かい成分を掛けないので、この画像が肌の手触りをすべて持つ
        shift = config["eyeLayers"].get("skinCopyShiftPx", 110)
        skin = np.clip(sample(ratio, gy - float(shift), gx), 0.5, 1.5)
        skin = skin / np.maximum(np.stack([gaussian_filter(skin[..., c], 10) for c in range(3)], -1), 0.3)
        soft_region = gaussian_filter(region.astype(float), 3.0)[..., None]
        # 塗り直した所 = なめらかな成分 × 頬の細かい成分。外は元の絵。境目はぼかしてつなぐ
        out = out * (1 - soft_region) + smooth * skin * soft_region
        # まつ毛の色: 描かれた上まぶたの縁の暗い帯の色
        xs = np.nonzero(valid)[0]
        band_y = np.clip(np.nan_to_num(top[xs] - lp["band"] * 0.5), 0, h - 1)
        band = sample(low_clean, band_y, xs.astype(float))
        lash_col = np.percentile(band, 35, axis=0)
        x0, x1 = xs.min(), xs.max()
        # 目頭の側: 鼻に近い方（画像の左の目は右端、右の目は左端）
        inner_x = x1 if eye["side"] == "imageLeft" else x0
        span = max(x1 - x0, 1)
        along = np.abs(gx - inner_x) / span  # 0 = 目頭、1 = 目尻
        thick = NATURAL_LASH_PX[0] + (NATURAL_LASH_PX[1] - NATURAL_LASH_PX[0]) * smooth01(along / 0.7)
        ends = smooth01(np.minimum(gx - x0, x1 - gx) / 14.0) * (gx >= x0) * (gx <= x1)
        line_y = np.nan_to_num(closed, nan=-1e9)[None, :]
        a = np.exp(-(((gy - line_y) / thick) ** 2)) * ends
        # 線の下側へ、わずかに影（閉じたまつ毛の陰）
        a = np.maximum(a, 0.25 * np.exp(-(((gy - line_y - thick * 1.5) / (thick * 1.6)) ** 2)) * ends)
        # 毛先: 目尻寄りに、線から下・外へ向かう短い毛（決まった並び。乱数の種は固定）
        rng = np.random.default_rng(10 + (eye["side"] == "imageRight"))
        out_dir = -1.0 if inner_x == x1 else 1.0  # 目尻へ向かう x の向き
        for sx in np.arange(x0 + 12, x1 - 8, 6.0):
            f = abs(sx - inner_x) / span
            if f < 0.25 or rng.random() < 0.25:
                continue
            sy = float(np.interp(sx, np.arange(w), np.nan_to_num(closed, nan=0)))
            length = NATURAL_LASH_STRAND_PX[0] + (NATURAL_LASH_STRAND_PX[1] - NATURAL_LASH_STRAND_PX[0]) * smooth01((f - 0.25) / 0.5) * (0.7 + 0.3 * rng.random())
            ang = np.deg2rad(55 + 20 * rng.random() - 20 * f)
            dx, dy = np.cos(ang) * out_dir, np.sin(ang)
            px, py = gx - sx, gy - sy
            t = np.clip(px * dx + py * dy, 0, length)
            dist = np.hypot(px - t * dx, py - t * dy)
            strand = np.exp(-((dist / NATURAL_LASH_STRAND_WIDTH_PX) ** 2)) * (1 - t / length) ** 1.5 * 0.5 * float(smooth01(min(sx - x0, x1 - sx) / 14.0))
            a = np.maximum(a, strand)
        a = np.clip(a, 0, 0.85)[..., None]
        out = out * (1 - a) + lash_col[None, None, :] * a
    return out


def lid_params(config) -> dict:
    """まぶたを下ろす値（絵ごとに設定で変えられる）。耳飾りの少女は上まぶたの影が太く暗く、
    モナリザの値のまま下ろすと、閉じたまぶたが暗い楕円の当て物に見える。"""
    c = config["eyeLayers"]
    return {
        "band": c.get("lidBandPx", LID_BAND_PX),
        "skin": c.get("lidSkinPx", LID_SKIN_PX),
        "round": c.get("lidRoundShade", LID_ROUND_SHADE),
    }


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
    lp = layers["lidParams"]
    crease = yo - lp["band"] - lp["skin"]
    band_top_now = yn - lp["band"]
    in_band = ys > band_top_now
    src_band = ys - shift - LID_EDGE_INSET_PX
    stretch = lp["skin"] / np.maximum(band_top_now - crease, 1)
    src_skin = crease + (ys - crease) * stretch
    src_y = np.broadcast_to(np.where(in_band, src_band, src_skin), (h, w))
    xs = np.broadcast_to(np.arange(w, dtype=float)[None, :], (h, w))
    lid = sample(low, src_y, xs)
    # 伸ばした肌は、閉じる線に向かって少し暗くする（まぶたの丸みと、目の上の影）
    t = np.clip((ys - crease) / np.maximum(band_top_now - crease, 1), 0, 1)
    lid = lid * (1 - lp["round"] * np.where(in_band, 1.0, t * t))[..., None]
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
        visible = soft_between(top_now, bottom, (h, w), VISIBLE_SOFT_TOP_PX, VISIBLE_SOFT_BOTTOM_PX, layers.get("visibleSlopeAware", False))
        iris = layers[f"iris-{eye['side']}"]
        shape = layers.get(f"iris-shape-{eye['side']}")
        if shape is not None:
            iris = iris.copy()
            t = smooth01(np.hypot(*offset) / IRIS_SHAPE_BLEND_PX)
            yy, xx = np.mgrid[0 : iris.shape[0], 0 : iris.shape[1]]
            geo = round_iris_alpha(np.hypot(xx - shape[0], yy - shape[1]), shape[2], layers["irisRoundEdgePx"])
            iris[..., 3] = iris[..., 3] * (1 - t) + geo * t
        shade = layers.get(f"lidShade-{eye['side']}")
        s_i = np.ones((h, w, 1))
        if shade is not None:
            # まぶたの影とまつげ（固定）。下地には虹彩より先に、虹彩には虹彩の影（まつげの線の所だけ）を掛けて重ねる
            # （シェーダーと同じ順）。ハイライトとまぶたは影の上
            s_i = layers[f"lidShadeIris-{eye['side']}"][..., None]
            out = out * shade[..., None]
            moved = paste(out / np.maximum(s_i, 1e-3), iris, layers[f"origin-{eye['side']}"], offset) * s_i
        else:
            moved = paste(out, iris, layers[f"origin-{eye['side']}"], offset)
        out = out * (1 - visible[..., None]) + moved * visible[..., None]
        hl = layers.get(f"highlight-{eye['side']}")
        if hl is not None:
            follow = (offset[0] * HIGHLIGHT_FOLLOW, offset[1] * HIGHLIGHT_FOLLOW)
            # 角膜の反射は虹彩の外へ出ない（動いたら円盤の外の分を隠す）。まぶたの影の下では反射も暗い（シェーダーと同じ）
            disc_rgba = np.concatenate([np.ones(iris.shape[:2] + (3,)), iris[..., 3:4]], -1)
            disc = paste(np.zeros((h, w, 3)), disc_rgba, layers[f"origin-{eye['side']}"], offset)[..., :1]
            t = smooth01(np.hypot(*offset) / IRIS_SHAPE_BLEND_PX) if shape is not None else 0.0
            hl_mask = 1 - t + disc * t
            hl_m = hl.copy()
            hl_m[..., :3] = hl[..., :3]
            moved_rgb = paste(np.zeros((h, w, 3)), hl_m, layers[f"highlight-origin-{eye['side']}"], follow)
            hl_a = paste(np.zeros((h, w, 3)), np.concatenate([np.ones(hl.shape[:2] + (3,)), hl[..., 3:4]], -1), layers[f"highlight-origin-{eye['side']}"], follow)[..., :1]
            a = hl_a * hl_m.dtype.type(1) * visible[..., None] * hl_mask
            col = moved_rgb / np.maximum(hl_a, 1e-6) * s_i
            out = out * (1 - a) + col * a
        if openness < 1:
            lid, m, band_ratio, use_band = lower_lid(out, layers, lids, openness)
            # 暗い所の比を明るい肌に掛けると、粒が粗く強まる。明るくなった分だけ振れ幅を抑える（足し算の大きさに合わせる）
            damp = np.minimum(1, under.mean(-1, keepdims=True) / np.maximum(lid.mean(-1, keepdims=True), 1e-3))
            fixed = 1 + (layers["lidRatio"] - 1) * damp
            out = out * (1 - m) + lid * fixed * m
    out = out * layers["strong"]
    # 白い傷（地が見えている所）は、元の色のまま一番上に重ねる
    a = layers["scratch"][..., 3:4]
    out = out * (1 - a) + layers["scratch"][..., :3] * a
    # 描かれた位置の補正（correction_weight。シェーダーと同じ式）
    for eye, offset in zip(eyes, offsets):
        corr = layers.get(f"correction-{eye['side']}")
        if corr is None:
            continue
        wgt = correction_weight(offset, 1 - openness)
        if wgt <= 0:
            continue
        ox, oy = layers[f"origin-{eye['side']}"]
        s = corr.shape[0]
        region = out[oy : oy + s, ox : ox + s]
        region *= 1 + (corr[: region.shape[0], : region.shape[1]] - 1) * wgt
    return out


# 描かれた位置の補正を、まぶたを閉じ始めたら消す速さ（閉じた度合いがこの値で 0 になる）
CORRECTION_LID_FADE = 0.25
# 補正の層の縁で、補正を 1 へ戻す幅 px（層の外との境に段を作らない）
CORRECTION_EDGE_PX = 8


def correction_weight(offset, closing: float) -> float:
    """描かれた位置の補正を掛ける重み。ずれが 0 で 1、虹彩の形を丸へ移すのと同じ幅で 0 になる"""
    t = float(smooth01(np.hypot(*offset) / IRIS_SHAPE_BLEND_PX))
    lid = float(smooth01(closing / CORRECTION_LID_FADE))
    return (1 - t) * (1 - lid)


def painted_correction(config, image, layers):
    """描かれた位置で、合成が元の絵にぴったり合うための比（元の絵 ÷ 合成）を、虹彩の層の範囲だけ作る。
    虹彩の縁の不透明度の逆算は縁の帯だけで、取りきれない差が縁の輪として残る（耳飾りの少女）。
    動いていない間だけ掛ける（ずれると虹彩の層は別の所へ行くので、この比は意味を持たない）"""
    eyes = config["eyes"]
    neutral = composite(layers, eyes, [(0, 0)] * len(eyes), 1.0)
    for eye in eyes:
        side = eye["side"]
        ox, oy = layers[f"origin-{side}"]
        s = layers[f"iris-{side}"].shape[0]
        src = image[oy : oy + s, ox : ox + s]
        now = neutral[oy : oy + s, ox : ox + s]
        corr = np.ones((s, s, 3))
        hh, ww = src.shape[:2]
        corr[:hh, :ww] = np.clip(src / np.maximum(now, 1e-3), 0.3, 2.0)
        yy, xx = np.mgrid[0:s, 0:s]
        fade = smooth01(np.minimum.reduce([xx, yy, s - 1 - xx, s - 1 - yy]) / CORRECTION_EDGE_PX)[..., None]
        layers[f"correction-{side}"] = 1 + (corr - 1) * fade


# ---------- コマンド ----------


def load(config_path: str):
    config = json.loads(Path(config_path).read_text(encoding="utf-8"))
    image = np.asarray(Image.open(ROOT / "public" / "paintings" / config["id"] / "eyes.webp").convert("RGB"), float) / 255
    if config["eyeLayers"].get("lidBandTransfer"):
        image = transfer_lid_band(config, image)
    if config["eyeLayers"].get("lidBandDarken"):
        image = darken_lid_band(config, image)
    if config["eyeLayers"].get("lashRetouch"):
        image = retouch_lashes(config, image)
    return config, image


def darken_lid_band(config, image: np.ndarray) -> np.ndarray:
    """上まぶたの縁の帯（まつげ＋二重幅の影）を、元の帯のまま暗く・太くする（kiritan の左目。ユーザーの指摘
    「まつ毛＋二重幅の黒っぽい線が目に対して細すぎる」「二重幅とまつ毛を虹彩にかぶせる」、2026-12-11）。
    もう一方の目の帯を写す案（lidBandTransfer）は、写した先の上の肌を明るい二重のひだに塗り替え、かえって帯を細い 1 本の線に
    した（round 6 の批評）。ここでは描かれた帯の明暗をそのまま残し、線のまわりを掛け算で暗くする。
    設定 eyeLayers.lidBandDarken: {eye, abovePx（線から上の幅）, belowPx（線から下の幅。虹彩の頭にかぶさる）,
    fadePx（上下の端をなじませる幅）, strength（暗くする割合）, endFade（目頭・目尻で弱める割合）}"""
    specs = config["eyeLayers"]["lidBandDarken"]
    # 両目に別の強さで掛けられるように、リストも受ける（左右の目の開き具合と線の重さをそろえる。round 7 の批評）
    for spec in specs if isinstance(specs, list) else [specs]:
        image = _darken_lid_band_one(config, image, spec)
    return image


def _darken_lid_band_one(config, image: np.ndarray, spec: dict) -> np.ndarray:
    eye = next(e for e in config["eyes"] if e["side"] == spec["eye"])
    h, w = image.shape[:2]
    gy, gx = np.mgrid[0:h, 0:w].astype(float)
    top = column_profile(lid_curve(eye["lids"], "upper"), w)
    depth = gy - np.nan_to_num(top, nan=-1e9)[None, :]
    above, below = float(spec.get("abovePx", 28)), float(spec.get("belowPx", 8))
    fade = float(spec.get("fadePx", 8))
    a_x, b_x = sorted(p[0] for p in eye["lids"]["corners"])
    t = (gx - a_x) / max(b_x - a_x, 1)
    end = float(spec.get("endFade", 0.15))
    along = smooth01(t / end) * smooth01((1 - t) / end)
    across = smooth01((depth + above) / fade) * smooth01((below - depth) / fade)
    m = 1 - float(spec.get("strength", 0.35)) * across * along * np.isfinite(top)[None, :]
    return image * m[..., None]


def transfer_lid_band(config, image: np.ndarray) -> np.ndarray:
    """もう一方の目の「上まぶたの縁のまつげの帯＋二重の線」の帯を、左右反転して、この目の上まぶたの線に沿わせて描き移す
    （kiritan の左の目。描かれた上まぶたの縁が細い 1 本の線で、正面を向くと虹彩の上の弧が出すぎ、右の目より見開いて見えた。
    2026-12-11 のユーザーの指示「開き具合をそろえ、二重幅とまつ毛をかぶせる」）。
    設定 eyeLayers.lidBandTransfer: {from, to, abovePx（線から上に写す幅）, belowPx, fadePx（上の端をなじませる幅）, endFade（両端を消す割合）}。
    to の目の上まぶたの線（eyes[].lids.upper）は、写した後の縁の位置に置いておく"""
    spec = config["eyeLayers"]["lidBandTransfer"]
    src = next(e for e in config["eyes"] if e["side"] == spec["from"])
    dst = next(e for e in config["eyes"] if e["side"] == spec["to"])
    h, w = image.shape[:2]
    gy, gx = np.mgrid[0:h, 0:w].astype(float)
    above, below = float(spec.get("abovePx", 38)), float(spec.get("belowPx", 3))
    fade, end_fade = float(spec.get("fadePx", 10)), float(spec.get("endFade", 0.1))

    def inner_outer(eye):
        # 目頭 = 両目の間（鼻）の側の角
        a, b = eye["lids"]["corners"]
        mid = np.mean([e["iris"]["x"] for e in config["eyes"]])
        return (a, b) if abs(a[0] - mid) < abs(b[0] - mid) else (b, a)

    s_in, s_out = inner_outer(src)
    d_in, d_out = inner_outer(dst)
    top_s = column_profile(lid_curve(src["lids"], "upper"), w)
    top_d = column_profile(lid_curve(dst["lids"], "upper"), w)
    # 行き先の画素ごとに: t（目頭 0 → 目尻 1）と、線からの上向きの距離 v
    t = (gx - d_in[0]) / (d_out[0] - d_in[0])
    v = np.nan_to_num(top_d, nan=-1e9)[None, :] - gy
    scale_v = abs(s_out[0] - s_in[0]) / abs(d_out[0] - d_in[0])
    xs = s_in[0] + t * (s_out[0] - s_in[0])
    ys = np.interp(xs, np.arange(w), np.nan_to_num(top_s, nan=0.0)) - v * scale_v
    valid = (t >= 0) & (t <= 1) & (v >= -below) & (v <= above)
    # 写し元の目の瞳のハイライトは、まぶたの線のすぐ下にかかっている。帯と一緒に写すと、行き先のまぶたの線に明るい線が出る
    src_img, _ = split_highlights(config, image)
    patch = sample(src_img, ys, xs)
    # 色をそろえる: 帯の上の肌（線から above〜above+12px 上）の、なめらかな色の比を t ごとに掛ける
    def skin_mean(top, x_of_t, sgn_scale):
        tt = np.linspace(0, 1, 60)
        cols = []
        for ti in tt:
            x = x_of_t(ti)
            y0 = np.interp(x, np.arange(w), np.nan_to_num(top, nan=0.0))
            pts = [sample(image, np.array([y0 - (above + k) * sgn_scale]), np.array([x]))[0] for k in range(0, 12, 2)]
            cols.append(np.mean(pts, 0))
        return tt, np.array(cols)
    tt, sk_s = skin_mean(top_s, lambda ti: s_in[0] + ti * (s_out[0] - s_in[0]), scale_v)
    _, sk_d = skin_mean(top_d, lambda ti: d_in[0] + ti * (d_out[0] - d_in[0]), 1.0)
    ratio_t = gaussian_filter1d(sk_d / np.maximum(sk_s, 1e-3), 4, axis=0)
    # 行き先の帯の上には前髪の暗い影がかかる所があり、比が小さくなりすぎて帯が反対の目より黒くなった。比に上限・下限を付ける
    ratio_t = np.clip(ratio_t, *spec.get("gainClamp", [0.0, 10.0]))
    gain = np.stack([np.interp(np.clip(t, 0, 1), tt, ratio_t[:, c]) for c in range(3)], -1)
    patch = np.clip(patch * gain, 0, 1)
    # 不透明度: 上の端と下の端、両端（目頭・目尻の角の描写を残す）をなめらかに
    # 下の端（まつげの線の下）は、写した帯の暗さから行き先の白目・虹彩へ、bottomFadePx かけてなじませる（切った縁を見せない）
    a = smooth01((above - v) / fade) * smooth01((v + below) / float(spec.get("bottomFadePx", 5)))
    a *= smooth01(t / spec.get("innerFade", end_fade)) * smooth01((1 - t) / end_fade) * valid
    return image * (1 - a[..., None]) + patch * a[..., None]


def retouch_lashes(config, image: np.ndarray) -> np.ndarray:
    """上まつげを描き足す（kiritan の左の目の目頭〜中央。描かれた絵でまつげが薄い。2026-12-11 のユーザーの指示）。
    目元の画像そのものに描き足してから層を作るので、まぶたと一緒に動き、描かれた位置の合成もこれに合わせる。
    設定 eyeLayers.lashRetouch: [{side, fromX（目頭の側）, toX, colorX: [x0, x1]（色を取る、まつげが描かれた所）, minPx, maxPx}]"""
    h, w = image.shape[:2]
    out = image.copy()
    gy, gx = np.mgrid[0:h, 0:w].astype(float)
    for spec in config["eyeLayers"]["lashRetouch"]:
        eye = next(e for e in config["eyes"] if e["side"] == spec["side"])
        top = column_profile(lid_curve(eye["lids"], "upper"), w)
        top_f = np.nan_to_num(top, nan=0.0)
        # 色: 描かれたまつげ（まぶたの線のすぐ上の暗い所）
        cx0, cx1 = spec["colorX"]
        xs = np.arange(cx0, cx1)
        samples = np.concatenate([sample(image, top_f[xs] - k, xs.astype(float)) for k in range(1, 8)])
        lum = samples.mean(-1)
        color = samples[lum <= np.percentile(lum, 20)].mean(0)
        a_x, b_x = spec["fromX"], spec["toX"]
        sign = 1.0 if b_x > a_x else -1.0
        span = abs(b_x - a_x)
        f = np.clip((gx - a_x) * sign / span, 0, 1)  # 0 = 目頭、1 = 中央
        inside = ((gx - a_x) * sign >= 0) & ((gx - a_x) * sign <= span)
        # 目頭は細く、中央へ太く。目頭の端と、描かれたまつげにつながる中央の端はなめらかに消す
        width = spec.get("minPx", 1.5) + (spec.get("maxPx", 4.0) - spec.get("minPx", 1.5)) * smooth01(f / 0.8)
        ends = smooth01(f * span / 10.0) * smooth01((1 - f) * span / 14.0) * inside
        line_y = np.broadcast_to(top_f[None, :], (h, w))
        center = line_y - width * 0.45
        a = 0.85 * np.exp(-(((gy - center) / width) ** 2)) * ends
        # 毛先: 線から上・目尻の向きへ、短く反る毛（並びは固定の種）
        rng = np.random.default_rng(21)
        for sx in np.arange(min(a_x, b_x) + 6, max(a_x, b_x) - 4, 4.5):
            ff = float(np.clip((sx - a_x) * sign / span, 0, 1))
            if rng.random() < 0.3:
                continue
            sy = float(top_f[int(sx)]) - 1
            length = (7 + 9 * smooth01(ff / 0.8)) * (0.75 + 0.25 * rng.random())
            ang = np.deg2rad(60 + 20 * rng.random())
            dx, dy = np.cos(ang) * sign, -np.sin(ang)
            px, py = gx - sx, gy - sy
            t = np.clip(px * dx + py * dy, 0, length)
            dist = np.hypot(px - t * dx, py - t * dy)
            fade = float(smooth01(ff * span / 10.0) * smooth01((1 - ff) * span / 14.0))
            a = np.maximum(a, np.exp(-((dist / 1.3) ** 2)) * (1 - t / length) ** 1.3 * 0.5 * fade)
        a = np.clip(a, 0, 0.85)[..., None]
        out = out * (1 - a) + color[None, None, :] * a
    return out


def crop_box(eye, pad=60, height=None):
    a, b = eye["lids"]["corners"]
    ys = [p[1] for key in ("corners", "upper", "lower") for p in eye["lids"][key]]
    y0 = max(0, int(min(ys)) - pad)
    y1 = int(max(ys)) + pad
    if height is not None:
        y1 = min(height, y1)
    return max(0, int(min(a[0], b[0])) - pad), y0, int(max(a[0], b[0])) + pad, y1


def enlarge(rgb: np.ndarray, box, scale=3) -> Image.Image:
    x0, y0, x1, y1 = box
    img = Image.fromarray((np.clip(rgb[y0:y1, x0:x1], 0, 1) * 255).astype(np.uint8))
    return img.resize((img.width * scale, img.height * scale), Image.LANCZOS)


def cmd_check(config, image, work: Path):
    scale = 3
    for eye in config["eyes"]:
        box = crop_box(eye, height=image.shape[0])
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
    if config["eyeLayers"].get("irisPaintedCorrection"):
        painted_correction(config, image, layers)
    out_dir.mkdir(parents=True, exist_ok=True)
    for stale in ["detail.webp", "fill-grain.webp"]:
        (out_dir / stale).unlink(missing_ok=True)
    save_rgb(out_dir / "under.webp", layers["under"])
    # 比 R は 0〜2 を 0〜1 に詰めて保存する（段階 4 のシェーダーは 2 倍して掛ける）
    save_rgb(out_dir / "ratio.webp", layers["ratio"] / 2)
    # R・B は暗いひびの比（0〜2 を 0〜1 に）。G は上まぶたの影（lidShadeLayer の絵だけ。シェーダーは使う絵だけ読む）
    # B は、lidShadeLayer の絵では虹彩に掛ける影（まつげの線の所だけ）
    shade_g = layers.get("lidShade", np.ones(layers["strong"].shape[:2]))
    shade_b = layers.get("lidShadeIris", layers["strong"][..., 0] / 2)
    save_rgb(out_dir / "strong.webp", np.stack([layers["strong"][..., 0] / 2, shade_g, shade_b], -1))
    Image.fromarray((np.clip(layers["scratch"], 0, 1) * 255 + 0.5).astype(np.uint8), "RGBA").save(
        out_dir / "scratch.webp", "WEBP", lossless=True, method=6
    )
    save_rgb(out_dir / "lid-ratio.webp", layers["lidRatio"] / 2)
    save_rgb(out_dir / "low.webp", layers["low"])
    if "lidClosed" in layers:
        # なめらかな成分なので半分の大きさで足りる（シェーダーは目元の画像の座標で読む）
        half = Image.fromarray((np.clip(layers["lidClosed"], 0, 1) * 255 + 0.5).astype(np.uint8))
        if not config["eyeLayers"].get("closedLidNatural"):
            half = half.resize((half.width // 2, half.height // 2), Image.LANCZOS)
        half.save(out_dir / "lid-closed.webp", "WEBP", quality=92, method=6)
    for eye in config["eyes"]:
        rgba = layers[f"iris-{eye['side']}"]
        Image.fromarray((np.clip(rgba, 0, 1) * 255 + 0.5).astype(np.uint8), "RGBA").save(
            out_dir / f"iris-{eye['side']}.webp", "WEBP", lossless=True, method=6
        )
        corr = layers.get(f"correction-{eye['side']}")
        if corr is not None:
            # 比 0〜2 を 0〜1 に詰める（不透明。アトラスの透明な隙間と区別する）
            rgba = np.concatenate([np.clip(corr / 2, 0, 1), np.ones(corr.shape[:2] + (1,))], -1)
            Image.fromarray((rgba * 255 + 0.5).astype(np.uint8), "RGBA").save(
                out_dir / f"correction-{eye['side']}.webp", "WEBP", lossless=True, method=6
            )
        hl = layers.get(f"highlight-{eye['side']}")
        if hl is not None:
            Image.fromarray((np.clip(hl, 0, 1) * 255 + 0.5).astype(np.uint8), "RGBA").save(
                out_dir / f"highlight-{eye['side']}.webp", "WEBP", lossless=True, method=6
            )
    write_meta(config, layers)
    pack_atlas(config)
    return layers


# アトラスの中で、層と層の間に空ける透明な px（双線形で読むときに隣の層がにじまないように）
ATLAS_PAD_PX = 2


def pack_atlas(config):
    """両目の虹彩とハイライトの層を、1 枚の画像（アトラス）にまとめる。
    シェーダー 1 つが読めるテクスチャは 16 枚まで（WebGPU の既定、スマホと WebGL2 も同じ）。
    層ごとに 1 枚にすると、ハイライトを足した所で上限を超える。
    書き出した層（public の iris-*.webp と highlight-*.webp）を読み、atlas.webp と設定の位置を書く。"""
    out_dir = ROOT / config["eyeLayers"]["output"]
    path = ROOT / "data" / "paintings" / f"{config['id']}.json"
    meta = json.loads(path.read_text(encoding="utf-8"))
    base = "/" + config["eyeLayers"]["output"].removeprefix("public/")
    parts = []
    for eye in meta["eyes"]:
        for key in ("irisLayer", "highlightLayer", "correctionLayer"):
            layer = eye.get(key)
            if layer:
                name = Path(layer["file"]).name
                parts.append((layer, np.asarray(Image.open(out_dir / name).convert("RGBA"))))
    width = sum(img.shape[1] + ATLAS_PAD_PX for _, img in parts) + ATLAS_PAD_PX
    height = max(img.shape[0] for _, img in parts) + ATLAS_PAD_PX * 2
    atlas = np.zeros((height, width, 4), np.uint8)
    x = ATLAS_PAD_PX
    for layer, img in parts:
        atlas[ATLAS_PAD_PX : ATLAS_PAD_PX + img.shape[0], x : x + img.shape[1]] = img
        layer["atlas"] = [x, ATLAS_PAD_PX]
        layer.pop("file", None)
        x += img.shape[1] + ATLAS_PAD_PX
    Image.fromarray(atlas, "RGBA").save(out_dir / "atlas.webp", "WEBP", lossless=True, method=6)
    for layer_name in [*out_dir.glob("iris-*.webp"), *out_dir.glob("highlight-*.webp"), *out_dir.glob("correction-*.webp")]:
        layer_name.unlink()
    meta["eyeLayers"]["atlas"] = {"file": f"{base}/atlas.webp", "width": width, "height": height}
    path.write_text(json.dumps(meta, ensure_ascii=False, indent=2) + "\n", encoding="utf-8", newline="\n")
    print("wrote", out_dir / "atlas.webp", f"{width}x{height}")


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
        shape = layers.get(f"iris-shape-{eye['side']}")
        if shape is not None:
            # 層の中での虹彩の中心と半径（不透明度を丸い形へ移すため）
            eye["irisLayer"]["shape"] = [round(float(v), 2) for v in shape]
        eye["safeRange"] = safe_range(by_side[eye["side"]])
        if f"correction-{eye['side']}" in layers:
            # 描かれた位置の補正の比（虹彩の層と同じ位置・大きさ）
            eye["correctionLayer"] = {"file": f"{base}/correction-{eye['side']}.webp", "x": ox, "y": oy, "size": size}
        else:
            eye.pop("correctionLayer", None)
        hl = layers.get(f"highlight-{eye['side']}")
        if hl is not None:
            hx, hy = layers[f"highlight-origin-{eye['side']}"]
            eye["highlightLayer"] = {"file": f"{base}/highlight-{eye['side']}.webp", "x": hx, "y": hy, "size": hl.shape[0]}
    meta["eyeLayers"] = {
        "under": f"{base}/under.webp",
        "ratio": f"{base}/ratio.webp",
        "strong": f"{base}/strong.webp",
        "lidRatio": f"{base}/lid-ratio.webp",
        "scratch": f"{base}/scratch.webp",
        "lidRoundShade": layers["lidParams"]["round"],
        "highlightFollow": HIGHLIGHT_FOLLOW,
        "irisEdgePx": layers.get("irisRoundEdgePx", IRIS_EDGE_PX),
        "irisShapeBlendPx": IRIS_SHAPE_BLEND_PX,
        "correctionLidFade": CORRECTION_LID_FADE,
        # まぶたの上のひびを、下の暗さに合わせて弱める割合（1 = 弱める。写した肌のひびなら 0 でよい）
        "lidRatioDamp": config["eyeLayers"].get("lidRatioDamp", 1),
        # 閉じた目の画像（無い絵は移す量 0）
        **({"lidClosed": f"{base}/lid-closed.webp", "lidClosedAmount": 1} if "lidClosed" in layers else {}),
        **({"lidClosedDetail": 1} if config["eyeLayers"].get("closedLidNatural") else {}),
        **({"lidCloseByLerp": 1} if config["eyeLayers"].get("lidCloseByLerp") else {}),
        **({"lidShadeLayer": 1} if config["eyeLayers"].get("lidShadeLayer") else {}),
        **({"visibleSlopeAware": 1} if config["eyeLayers"].get("visibleSlopeAware") else {}),
        "low": f"{base}/low.webp",
        "lidBandPx": layers["lidParams"]["band"],
        "lidSkinPx": layers["lidParams"]["skin"],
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
    # 描かれた位置は、画家が描いた形そのものなので、必ず範囲に含める
    # （耳飾りの少女の左の目は、虹彩がもともと目尻に寄り、上下がまぶたに隠れて描かれている）
    ix = int(round(eye["iris"]["x"]))
    return {"minX": min(int(ok.min()), ix), "maxX": max(int(ok.max()), ix)}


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
        box = crop_box(eye, height=image.shape[0])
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
    elif command == "atlas":
        # 層は作り直さず、書き出し済みの層をアトラスにまとめ直す（モナリザの層を変えずに形式だけ移すため）
        pack_atlas(config)
    elif command == "preview":
        cmd_preview(config, image, work)
    else:
        raise SystemExit(f"unknown command: {command}")


if __name__ == "__main__":
    main()
