"""床の、オークの板の素材を表示用に変換する（段階 5a の作り直し 2）。

assets-src/floor-source/wood_floor/（Poly Haven「Wood Floor」、Dimitrios Savva、CC0。2K の JPG）
→ public/textures/floor/{color,wood,normal}.webp

- color（sRGB）: 実物のスキャンの色（板ごとの色の差、年輪）。彩度と明るさはシェーダーで整える

- wood（RGB、データ）
  - R: 木の明暗（なめらかな成分。板ごとの濃淡と、年輪の幅の広い明暗）。平均 0.5
  - G: 導管（木目の細い溝）。0〜1
  - B: 粗さ（元の rough の明暗）
- normal: 法線（OpenGL 形式）。1K（離れて見る床なので細かさは要らない）

元の板は縦（テクスチャの v）に流れ、1 周期（170cm）に 9 枚（幅 約 19cm）並ぶ。

実行: python -I -X utf8 tools/paintings/prepare_floor.py
"""

from pathlib import Path

import numpy as np
from PIL import Image

ROOT = Path(__file__).resolve().parents[2]
SOURCE = ROOT / "assets-src" / "floor-source" / "wood_floor"
OUT = ROOT / "public" / "textures" / "floor"
SIZE = 2048
NORMAL_SIZE = 1024


def luminance(path: Path) -> np.ndarray:
    image = Image.open(path).convert("L").resize((SIZE, SIZE), Image.Resampling.LANCZOS)
    return np.asarray(image, dtype=np.float32) / 255


def blur(values: np.ndarray, radius: float) -> np.ndarray:
    from scipy.ndimage import gaussian_filter

    return gaussian_filter(values, radius, mode="wrap").astype(np.float32)


def main() -> None:
    OUT.mkdir(parents=True, exist_ok=True)
    lum = luminance(SOURCE / "wood_floor_diff_2k.jpg")

    # なめらかな成分（年輪の幅の広い明暗と板ごとの濃淡）と、細い溝（導管）に分ける
    smooth = blur(lum, 6)
    tone = 0.5 + (smooth - smooth.mean()) / (smooth.std() * 6 + 1e-6)
    # 導管: 周りより暗い細い線。暗さの量を 0〜1 にする（上位 2% を 1）
    pores = np.maximum(smooth - lum, 0)
    pores = np.clip(pores / (np.percentile(pores, 98) + 1e-6), 0, 1)

    rough = luminance(SOURCE / "wood_floor_rough_2k.jpg")

    rgb = np.stack([np.clip(tone, 0, 1), pores, rough], axis=-1)
    wood = Image.fromarray((rgb * 255).round().astype(np.uint8), mode="RGB")
    wood.save(OUT / "wood.webp", "WEBP", quality=92, method=6)

    color = Image.open(SOURCE / "wood_floor_diff_2k.jpg").convert("RGB")
    color = color.resize((SIZE, SIZE), Image.Resampling.LANCZOS)
    color.save(OUT / "color.webp", "WEBP", quality=88, method=6)

    normal = Image.open(SOURCE / "wood_floor_nor_gl_2k.jpg").convert("RGB")
    normal = normal.resize((NORMAL_SIZE, NORMAL_SIZE), Image.Resampling.LANCZOS)
    normal.save(OUT / "normal.webp", "WEBP", lossless=True, method=6)

    for name in ("color", "wood", "normal"):
        path = OUT / f"{name}.webp"
        print(path.relative_to(ROOT), path.stat().st_size // 1024, "KB")


if __name__ == "__main__":
    main()
