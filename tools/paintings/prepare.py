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

from PIL import Image, ImageDraw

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
    eye_image = source.crop(box)
    eye_image.save(out_dir / "eyes.webp", lossless=True, method=6)

    height_cm = config["physicalHeightCm"]
    # 目の位置は、目元の画像の左上を原点とした px で書く（目元の画像は元の解像度のまま）
    eyes = config.get("eyes", [])
    meta = {
        "id": painting_id,
        "title": config["title"],
        "artist": config["artist"],
        "source": {"url": config["source"]["url"], "license": config["source"]["license"]},
        "physicalSizeCm": {
            "width": round(height_cm * src_w / src_h, 2),
            "height": height_cm,
        },
        # 元画像（と目元の画像）の 1cm あたりの px
        "pxPerCm": round(src_h / height_cm, 3),
        # 視線の動かし方の絵ごとの値（gazeK: 虹彩を見る人の方へ動かす倍率、gazeForeshorten: 奥の目の横の動きを縮める、
        # restOffsetPx: 視線の基準の位置、eyeballRadiusPx: 眼球の半径）
        **{k: config[k] for k in ("gazeK", "gazeForeshorten", "restOffsetPx", "eyeballRadiusPx") if k in config},
        "eyes": eyes,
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

    # 目の位置の確認用に、目元の画像へ虹彩と目の開いた範囲を描いたものを残す（Git の対象外）
    check = eye_image.copy()
    draw = ImageDraw.Draw(check)
    for eye in eyes:
        o, i = eye["opening"], eye["iris"]
        draw.ellipse(
            (o["x"] - o["radiusX"], o["y"] - o["radiusY"], o["x"] + o["radiusX"], o["y"] + o["radiusY"]),
            outline=(0, 255, 255),
            width=2,
        )
        draw.ellipse(
            (i["x"] - i["radius"], i["y"] - i["radius"], i["x"] + i["radius"], i["y"] + i["radius"]),
            outline=(255, 0, 255),
            width=2,
        )
    check_dir = ROOT / "assets-src" / "paintings" / painting_id
    check.save(check_dir / "eyes-check.jpg", quality=90)

    for name in ("base.webp", "eyes.webp"):
        path = out_dir / name
        print(f"{path.relative_to(ROOT)}: {path.stat().st_size / 1024:.0f} KB")
    print(f"base {base_size[0]}x{base_size[1]}, eyes {region['width']}x{region['height']}")


if __name__ == "__main__":
    main(sys.argv[1])
