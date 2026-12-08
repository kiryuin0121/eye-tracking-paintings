"""組み立てた額縁（Green Man）の焼き込み画像から、表示用の質感を作る。

使い方（リポジトリのルートで、build_rail_frame.py の後に）:
    python -I tools/frames/prepare_rail_textures.py

入力: assets-src/frames/green-man/baked/rail_{color,normal,ao}.png（build_rail_frame.py が焼き込む）
出力: public/models/green-man/textures/
- rail_color.jpg: 焼き込んだ色
- rail_normal.png: 焼き込んだ法線の縁を立たせたもの。
  写真測量のスキャンは細部がなめらかに丸まっていて、近くで見ると「溶けた蝋」に見える。
  法線の傾き（x, y）にアンシャープマスクをかけ、彫りの縁の変化を強める
- rail_ao.jpg: 焼き込んだ AO（グレー 1 枚なので JPEG で十分）
また、色の明るさの中央値（リニア）を測り、frames.json に scanMedianLuminance として書き込む
（金箔のくすみのむらの基準にする）。
"""

import json
from pathlib import Path

import numpy as np
from PIL import Image
from scipy.ndimage import gaussian_filter

ROOT = Path(__file__).resolve().parents[2]
CONFIG = json.loads((ROOT / "tools" / "frames" / "green-man.json").read_text(encoding="utf-8"))
BAKED = ROOT / CONFIG["bakedDir"]
OUT_DIR = ROOT / CONFIG["output"]


def sharpen_normals(image: Image.Image, radius: float, amount: float) -> Image.Image:
    n = np.asarray(image.convert("RGB")).astype(np.float64) / 255 * 2 - 1
    xy = n[..., :2]
    blurred = np.stack([gaussian_filter(xy[..., i], radius) for i in range(2)], axis=-1)
    sharp = xy + (xy - blurred) * amount
    # 傾きが大きくなりすぎないように抑え、z を作り直す
    length = np.linalg.norm(sharp, axis=-1, keepdims=True)
    sharp = sharp * np.minimum(1, 0.95 / np.maximum(length, 1e-6))
    z = np.sqrt(np.clip(1 - (sharp**2).sum(axis=-1), 0, 1))
    out = np.concatenate([sharp, z[..., None]], axis=-1)
    return Image.fromarray(np.round((out + 1) / 2 * 255).clip(0, 255).astype(np.uint8))


def main() -> None:
    tex_dir = OUT_DIR / "textures"
    tex_dir.mkdir(parents=True, exist_ok=True)

    color = Image.open(BAKED / "rail_color.png").convert("RGB")
    color.save(tex_dir / "rail_color.jpg", quality=90, optimize=True)

    settings = CONFIG["normalSharpen"]
    sharpen_normals(Image.open(BAKED / "rail_normal.png"), settings["radiusPx"], settings["amount"]).save(
        tex_dir / "rail_normal.png", optimize=True
    )
    Image.open(BAKED / "rail_ao.png").convert("L").save(tex_dir / "rail_ao.jpg", quality=92, optimize=True)

    srgb = np.asarray(color.resize((256, 256), Image.BOX)).astype(np.float64) / 255
    linear = np.where(srgb <= 0.04045, srgb / 12.92, ((srgb + 0.055) / 1.055) ** 2.4)
    luminance = linear[..., 0] * 0.3 + linear[..., 1] * 0.59 + linear[..., 2] * 0.11
    # 黒い余白（UV の外）を除いて測る
    median = float(np.median(luminance[luminance > 0.003]))

    meta_path = OUT_DIR / "frames.json"
    meta = json.loads(meta_path.read_text(encoding="utf-8"))
    meta["scanMedianLuminance"] = round(median, 5)
    meta_path.write_text(json.dumps(meta, indent=2) + "\n", encoding="utf-8")

    for path in sorted(tex_dir.glob("*")):
        print(f"{path.relative_to(ROOT)}: {path.stat().st_size / 1024:.0f} KB")
    print("scanMedianLuminance", median)


if __name__ == "__main__":
    main()
