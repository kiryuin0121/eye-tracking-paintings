"""展示室の素材を表示用に変換する（段階 5a）。

- ダミーの絵（と、目が動く前の作品の枠に掛ける画像）: assets-src/dummies/<id>.jpg
  → public/paintings/gallery/<id>.webp（長辺 1024px。止まって鑑賞する枠の画像は 2048px）

元画像は Wikimedia Commons から取得したもの（出所は docs/credits.md）。
実行: python -I -X utf8 tools/paintings/prepare_gallery.py
"""

from pathlib import Path

from PIL import Image

ROOT = Path(__file__).resolve().parents[2]
DUMMIES = ROOT / "assets-src" / "dummies"
OUT_PAINTINGS = ROOT / "public" / "paintings" / "gallery"

# 止まって鑑賞する枠に掛ける画像は、近くで見るので解像度を高くする
LARGE = {"girl-with-a-pearl-earring": 2048}
DEFAULT_LONG_SIDE = 1024
# ダミーの置き場所の外にある元画像（止まる枠の作品）。kiritan はユーザーの自作（1264px。拡大はしない）
EXTRA_SOURCES = {"kiritan": ROOT / "assets-src" / "textures" / "kiritan.png"}


def fit_long_side(image: Image.Image, long_side: int) -> Image.Image:
    scale = long_side / max(image.size)
    if scale >= 1:
        return image
    size = (round(image.width * scale), round(image.height * scale))
    return image.resize(size, Image.Resampling.LANCZOS)


def main() -> None:
    OUT_PAINTINGS.mkdir(parents=True, exist_ok=True)
    sources = {p.stem: p for p in sorted(DUMMIES.glob("*.jpg"))} | EXTRA_SOURCES
    for stem, source in sources.items():
        image = Image.open(source).convert("RGB")
        image = fit_long_side(image, LARGE.get(stem, DEFAULT_LONG_SIDE if stem not in EXTRA_SOURCES else 2048))
        target = OUT_PAINTINGS / f"{stem}.webp"
        image.save(target, "WEBP", quality=88, method=6)
        print(f"{target.relative_to(ROOT)} {image.size} {target.stat().st_size // 1024}KB")


if __name__ == "__main__":
    main()
