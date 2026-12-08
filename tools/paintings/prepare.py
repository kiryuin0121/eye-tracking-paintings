"""絵の元画像から、表示用の素材と設定を作る。

使い方（リポジトリのルートで）:
    python -I tools/paintings/prepare.py tools/paintings/mona-lisa.json

作るもの:
    public/paintings/<id>/base.webp   絵全体（長辺を縮め、非可逆で圧縮）
    public/paintings/<id>/eyes.webp   目元だけ（元の解像度のまま、可逆で保存）
    data/paintings/<id>.json          表示側が読む設定（実寸、画像の寸法、目元の範囲）

目元の範囲は、画像の左上を原点にし、幅と高さで割った 0〜1 の値で書き出す。
"""

import json
import sys
from pathlib import Path

from PIL import Image

Image.MAX_IMAGE_PIXELS = None  # 元画像は 8000 万画素を超える

ROOT = Path(__file__).resolve().parents[2]


def main(config_path: str) -> None:
    config = json.loads(Path(config_path).read_text(encoding="utf-8"))
    painting_id = config["id"]

    source = Image.open(ROOT / config["source"]["path"]).convert("RGB")
    src_w, src_h = source.size

    out_dir = ROOT / "public" / "paintings" / painting_id
    out_dir.mkdir(parents=True, exist_ok=True)

    # 絵全体: 長辺をそろえて縮める。縦横比は保つ
    long_side = config["base"]["longSide"]
    scale = long_side / max(src_w, src_h)
    base_size = (round(src_w * scale), round(src_h * scale))
    base = source.resize(base_size, Image.LANCZOS)
    base.save(out_dir / "base.webp", quality=config["base"]["quality"], method=6)

    # 目元: 元の解像度のまま切り出し、可逆で保存する（拡大しても荒れないように）
    region = config["eyeRegion"]
    box = (
        region["x"],
        region["y"],
        region["x"] + region["width"],
        region["y"] + region["height"],
    )
    eyes = source.crop(box)
    eyes.save(out_dir / "eyes.webp", lossless=True, method=6)

    height_cm = config["physicalHeightCm"]
    meta = {
        "id": painting_id,
        "title": config["title"],
        "artist": config["artist"],
        "source": {"url": config["source"]["url"], "license": config["source"]["license"]},
        "physicalSizeCm": {
            "width": round(height_cm * src_w / src_h, 2),
            "height": height_cm,
        },
        "base": {
            "file": f"/paintings/{painting_id}/base.webp",
            "width": base_size[0],
            "height": base_size[1],
        },
        "eyeRegion": {
            "file": f"/paintings/{painting_id}/eyes.webp",
            "width": region["width"],
            "height": region["height"],
            # 画像の左上を原点とした 0〜1 の範囲
            "rect": {
                "x": region["x"] / src_w,
                "y": region["y"] / src_h,
                "width": region["width"] / src_w,
                "height": region["height"] / src_h,
            },
        },
    }
    data_dir = ROOT / "data" / "paintings"
    data_dir.mkdir(parents=True, exist_ok=True)
    (data_dir / f"{painting_id}.json").write_text(
        json.dumps(meta, ensure_ascii=False, indent=2) + "\n", encoding="utf-8"
    )

    for name in ("base.webp", "eyes.webp"):
        path = out_dir / name
        print(f"{path.relative_to(ROOT)}: {path.stat().st_size / 1024:.0f} KB")
    print(f"base {base_size[0]}x{base_size[1]}, eyes {region['width']}x{region['height']}")


if __name__ == "__main__":
    main(sys.argv[1])
