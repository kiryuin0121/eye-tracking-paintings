"""絵のひび割れ（クラクリュール）だけを凹凸にした法線マップを作る。

明るさをそのまま高さにすると、顔の輪郭や目鼻まで浮き彫りになり、
「エンボス加工」の作り物感が出る。そこで、周りより細く暗い線（ひび割れ）だけを
ブラックハット変換（グレースケールの閉処理 − 元の画像）で取り出し、凹みにする。

使い方（リポジトリのルートで）:
    python -I tools/paintings/make_craquelure_normal.py tools/paintings/mona-lisa.json

出力: public/paintings/<id>/craquelure-normal.png（絵全体と同じ UV。OpenGL 形式）
ひび割れは絵に固定されるので、虹彩を動かしても一緒には滑らない
"""

import json
import sys
from pathlib import Path

import numpy as np
from PIL import Image
from scipy import ndimage

Image.MAX_IMAGE_PIXELS = None
ROOT = Path(__file__).resolve().parents[2]

OUTPUT_LONG_SIDE = 2048
CRACK_WIDTH_PX = 9  # 取り出すひび割れの最大の太さ（元画像の px）。これより太い暗部は凹みにしない
DEPTH_MM = 0.08  # ひび割れの深さ


def main(config_path: str) -> None:
    config = json.loads(Path(config_path).read_text(encoding="utf-8"))
    source = Image.open(ROOT / config["source"]["path"]).convert("L")

    # 元画像は 1 万 px 級。ひび割れが 1〜2 px に潰れない程度（長辺 4096）で処理する
    work_scale = 4096 / max(source.size)
    work = source.resize(
        (round(source.width * work_scale), round(source.height * work_scale)),
        Image.LANCZOS,
    )
    lum = np.asarray(work).astype(np.float64) / 255

    size = max(3, round(CRACK_WIDTH_PX * work_scale) | 1)
    closed = ndimage.grey_closing(lum, size=(size, size))
    cracks = closed - lum
    # 弱いものは筆致やノイズなので落とし、強さを 0〜1 にそろえる
    lo, hi = np.percentile(cracks, [70, 99.7])
    cracks = np.clip((cracks - lo) / (hi - lo), 0, 1)

    # 高さ: ひび割れは凹み。縁を少し丸める
    height = -ndimage.gaussian_filter(cracks, 0.7)

    px_mm = config["physicalHeightCm"] * 10 / lum.shape[0]
    dx = np.gradient(height, axis=1)
    dy = np.gradient(height, axis=0)
    strength = DEPTH_MM / px_mm
    nx, ny, nz = -dx * strength, dy * strength, np.ones_like(dx)
    length = np.sqrt(nx * nx + ny * ny + nz * nz)
    normal = np.stack([nx / length, ny / length, nz / length], axis=-1)

    out_scale = OUTPUT_LONG_SIDE / max(normal.shape[:2])
    out_size = (round(normal.shape[1] * out_scale), round(normal.shape[0] * out_scale))
    image = Image.fromarray(((normal + 1) / 2 * 255).astype(np.uint8)).resize(
        out_size, Image.LANCZOS
    )
    out = ROOT / "public" / "paintings" / config["id"] / "craquelure-normal.png"
    image.save(out, optimize=True)
    print(f"{out.relative_to(ROOT)}: {image.size}, {out.stat().st_size / 1024:.0f} KB")

    # 確認用: ひび割れの取り出し結果（Git の対象外）
    preview = Image.fromarray((255 - cracks * 255).astype(np.uint8))
    preview.crop((1300, 800, 2500, 1500)).save(
        ROOT / "assets-src" / "paintings" / config["id"] / "craquelure-check.png"
    )


if __name__ == "__main__":
    main(sys.argv[1])
