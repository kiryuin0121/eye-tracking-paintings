"""床の、オークの板の素材を表示用に変換する（段階 5a の作り直し 2）。

assets-src/floor-source/wood_floor/（Poly Haven「Wood Floor」、Dimitrios Savva、CC0。2K の JPG）
→ public/textures/floor/{color,wood,normal}.webp

- color（sRGB）: 実物のスキャンの色（板ごとの色の差、年輪）。彩度と明るさはシェーダーで整える

- wood（データ）: 粗さ（元の rough の明暗）。シェーダー（shaders/oakFloor.ts）は B だけを読む。
  段階 8 で、使っていなかった R（木の明暗）と G（導管）を外し、1K・品質 90 にした（2.5MB → 0.36MB。
  粗さの差は平均 0.015 で、床はピントの外なので見分けられない）。3 チャンネルとも同じ値を入れる
- normal: 法線（OpenGL 形式）。1K・品質 90（離れて見る床なので細かさは要らない）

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
WOOD_SIZE = 1024
NORMAL_SIZE = 1024


def luminance(path: Path) -> np.ndarray:
    image = Image.open(path).convert("L").resize((SIZE, SIZE), Image.Resampling.LANCZOS)
    return np.asarray(image, dtype=np.float32) / 255


def main() -> None:
    OUT.mkdir(parents=True, exist_ok=True)
    rough = luminance(SOURCE / "wood_floor_rough_2k.jpg")
    gray = Image.fromarray((rough * 255).round().astype(np.uint8), mode="L")
    gray = gray.resize((WOOD_SIZE, WOOD_SIZE), Image.Resampling.LANCZOS)
    wood = Image.merge("RGB", (gray, gray, gray))
    wood.save(OUT / "wood.webp", "WEBP", quality=90, method=6)

    color = Image.open(SOURCE / "wood_floor_diff_2k.jpg").convert("RGB")
    color = color.resize((SIZE, SIZE), Image.Resampling.LANCZOS)
    color.save(OUT / "color.webp", "WEBP", quality=88, method=6)

    normal = Image.open(SOURCE / "wood_floor_nor_gl_2k.jpg").convert("RGB")
    normal = normal.resize((NORMAL_SIZE, NORMAL_SIZE), Image.Resampling.LANCZOS)
    normal.save(OUT / "normal.webp", "WEBP", quality=90, method=6)

    for name in ("color", "wood", "normal"):
        path = OUT / f"{name}.webp"
        print(path.relative_to(ROOT), path.stat().st_size // 1024, "KB")


if __name__ == "__main__":
    main()
