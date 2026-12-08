"""歴史的な壁紙の画像から、継ぎ目なく敷き詰められるダマスク柄の形（マスク）を作る。

元画像: Cooper Hewitt, Smithsonian Design Museum「Sidewall」1880年, CC0
  https://collection.cooperhewitt.org/view/objects/asitem/id/106271

使い方（リポジトリのルートで）:
    python -I tools/wallpaper/make_damask_tile.py

考え方:
- 柄は左右対称で、「中央の柄」と「両端の柄」が交互に並ぶまっすぐな繰り返し。
  横の周期 = 両端の鏡の軸の間（約 1526px）、縦の周期 = 約 1988px（自己相関で測った値）
- 横: 中央の軸の右半分を鏡写しにして左半分を作る。つなぎ目が両端の鏡の軸に来るので、継ぎ目が出ない
- 縦: 1 周期の上端と、その 1 周期下を少しずつ混ぜて、継ぎ目を目立たなくする
- 明るさのむら（紙の焼けや撮影の光）を取り除く
- 書き出すもの（public/textures/wallpaper/）:
    damask-tile.png   R = 柄の形（斑点を除き縁をなめらかに）、G = 刷りの濃淡（元の中間の濃さ）
    damask-normal.png 柄の縁が丸く盛り上がる高さから作った法線マップ（OpenGL 形式）
"""

from pathlib import Path

import numpy as np
from PIL import Image
from scipy import ndimage

ROOT = Path(__file__).resolve().parents[2]
SOURCE = ROOT / "assets-src" / "wallpaper" / "CHSDM-1952-52-8MattFlynn" / "original.jpg"

PATTERN_AREA = (212, 2801, 174, 1816)  # 柄が写っている範囲（上, 下, 左, 右）。外は白い余白
CENTER_AXIS_X = 994  # 中央の柄の鏡の軸（元画像の px）
HALF_PERIOD_X = 763  # 中央の軸から、両端の柄の鏡の軸まで
PERIOD_Y = 1988  # 縦の周期
SEARCH_Y = (250, 700)  # 縦の切り出し位置を探す範囲（柄が写っている範囲の中）
BLEND_Y = 80  # 縦の継ぎ目で混ぜる幅
OUTPUT_WIDTH = 1024  # 表示用の幅（画面上の 1 周期は数百 px なので十分）
CM_PER_PERIOD_X = 46  # 横の 1 周期の実寸（見本の幅 49.5cm から換算）
HEIGHT_MM = 0.15  # 柄の盛り上がりの高さ（刷りや植毛の厚み）


def main() -> None:
    gray = np.asarray(Image.open(SOURCE).convert("L")).astype(np.float64)

    # 明るさのむらを取り除く: 大きくぼかした画像で割る。
    # 見本の外の白い余白をぼかしに含めると端が暗く補正されるので、柄の範囲だけでぼかす
    py0, py1, px0, px1 = PATTERN_AREA
    area = gray[py0:py1, px0:px1]
    shading = ndimage.gaussian_filter(area, 120, mode="reflect")
    flat = np.zeros_like(gray)
    flat[py0:py1, px0:px1] = area / np.maximum(shading, 1)

    # 縦の切り出し位置: 上端の行と 1 周期下の行が最もよく似る位置（継ぎ目が目立ちにくい）
    x0 = CENTER_AXIS_X - HALF_PERIOD_X
    x1 = CENTER_AXIS_X + HALF_PERIOD_X
    best_y, best_err = SEARCH_Y[0], float("inf")
    for y in range(*SEARCH_Y):
        band_a = flat[y : y + BLEND_Y, x0:x1]
        band_b = flat[y + PERIOD_Y : y + PERIOD_Y + BLEND_Y, x0:x1]
        err = float(np.mean((band_a - band_b) ** 2))
        if err < best_err:
            best_y, best_err = y, err
    y0 = best_y

    # 縦: 上端の帯を、1 周期下の帯と少しずつ混ぜる
    tile = flat[y0 : y0 + PERIOD_Y, x0:x1].copy()
    below = flat[y0 + PERIOD_Y : y0 + PERIOD_Y + BLEND_Y, x0:x1]
    ramp = np.linspace(0, 1, BLEND_Y)[:, None]
    tile[:BLEND_Y] = below * (1 - ramp) + tile[:BLEND_Y] * ramp

    # 横: 右半分を鏡写しにして、左右対称にする
    half = HALF_PERIOD_X
    right = tile[:, half:]
    tile = np.concatenate([right[:, ::-1], right], axis=1)

    # 明るさを 0〜1 に合わせる（地の山を 0、柄の山を 1 に）
    lo, hi = np.percentile(tile, [8, 92])
    level = np.clip((tile - lo) / (hi - lo), 0, 1)

    # R: 柄の形。刷りのかすれ（細かい斑点）は形に入れない。少しぼかしてから閾値をかけ、縁をなめらかにする
    smooth = ndimage.gaussian_filter(level, 2.5, mode="wrap")
    coverage = np.clip((smooth - 0.42) / 0.16, 0, 1)

    # G: 刷りの濃淡。元のスキャンの中間の濃さ（かすれ、むら）を残す。色と粗さのむらに使う（高さには使わない）
    density = ndimage.gaussian_filter(level, 0.8, mode="wrap")

    # 高さ: 柄の形をぼかし、縁が丸く盛り上がる形にする（刷りの厚み・植毛の厚み）
    height = ndimage.gaussian_filter(coverage, 3.0, mode="wrap")

    # 法線マップ（OpenGL 形式、緑が上）。継ぎ目が出ないよう、端を回り込んで差分を取る
    px_mm = CM_PER_PERIOD_X * 10 / height.shape[1]
    dx = (np.roll(height, -1, axis=1) - np.roll(height, 1, axis=1)) / 2
    dy = (np.roll(height, -1, axis=0) - np.roll(height, 1, axis=0)) / 2
    strength = HEIGHT_MM / px_mm
    nx, ny, nz = -dx * strength, dy * strength, np.ones_like(dx)
    length = np.sqrt(nx * nx + ny * ny + nz * nz)
    normal = np.stack([nx / length, ny / length, nz / length], axis=-1)

    out_w = OUTPUT_WIDTH
    out_h = round(OUTPUT_WIDTH * tile.shape[0] / tile.shape[1] / 4) * 4

    def to_image(channels: list[np.ndarray]) -> Image.Image:
        stacked = np.stack(channels, axis=-1)
        image = Image.fromarray((np.clip(stacked, 0, 1) * 255).astype(np.uint8))
        return image.resize((out_w, out_h), Image.LANCZOS)

    out_dir = ROOT / "public" / "textures" / "wallpaper"
    out_dir.mkdir(parents=True, exist_ok=True)
    zeros = np.zeros_like(coverage)
    to_image([coverage, density, zeros]).save(out_dir / "damask-tile.png", optimize=True)
    to_image([(normal[..., i] + 1) / 2 for i in range(3)]).save(
        out_dir / "damask-normal.png", optimize=True
    )
    old_mask = out_dir / "damask-mask.png"
    if old_mask.exists():
        old_mask.unlink()

    cm_per_period_y = CM_PER_PERIOD_X * tile.shape[0] / tile.shape[1]
    print(f"seam y0={y0} err={best_err:.5f}")
    print(f"tile {tile.shape[1]}x{tile.shape[0]} -> {out_w}x{out_h}")
    print(f"repeat {CM_PER_PERIOD_X}cm x {cm_per_period_y:.1f}cm, px {px_mm:.2f}mm")

    # 確認用: 青に塗り、3x2 に敷き詰めた画像（Git の対象外）
    m = coverage[..., None] * (0.75 + 0.25 * density[..., None])
    ground = np.array([30, 38, 56], dtype=np.float64)
    pattern = np.array([62, 74, 100], dtype=np.float64)
    colored = (ground * (1 - m) + pattern * m).astype(np.uint8)
    preview = np.tile(colored, (2, 3, 1))
    Image.fromarray(preview).save(
        ROOT / "assets-src" / "wallpaper" / "damask-preview.jpg", quality=88
    )


if __name__ == "__main__":
    main()
