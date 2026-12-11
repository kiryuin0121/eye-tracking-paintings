"""表示用の素材を軽くする（画質は落とさない）。

使い方（リポジトリのルートで、素材を作り直した後に）:
    python -I tools/optimize_assets.py

- 変換前のファイルは assets-src/optimized-originals/（Git の対象外）へ移し、そこから変換して public に書き出す。
  何度実行しても同じ結果になる。素材を作るスクリプト（build_rail_frame.py など）を流し直して
  public に元の形式のファイルが出てきたら、それを新しい元として移し直す
- チャンネルをデータとして使う画像（壁紙の柄）: WebP のロスレス（値は 1 つも変わらない）
- 法線マップ: WebP の品質 95（段階 8。角度の差は平均 約 1 度で、画面では見分けられない。額縁 3.3MB → 0.6MB、ひび割れ 1.7MB → 0.16MB）
- 色と AO: WebP の品質 90
- 解像度は変えない（額縁の 4096px は、寄ったときの細部に必要）
- 額縁の glb: meshopt で形を圧縮する（gltf-transform）。drei の useGLTF は meshopt を標準で読める
"""

import pathlib
import shutil
import subprocess

from PIL import Image

ROOT = pathlib.Path(__file__).resolve().parents[1]
PUBLIC = ROOT / "public"
ORIGINALS = ROOT / "assets-src" / "optimized-originals"

# (public からの元のパス, 書き出すパス, 品質。None はロスレス)
IMAGES = [
    ("models/green-man/textures/rail_color.jpg", "models/green-man/textures/rail_color.webp", 90),
    ("models/green-man/textures/rail_ao.jpg", "models/green-man/textures/rail_ao.webp", 90),
    ("models/green-man/textures/rail_normal.png", "models/green-man/textures/rail_normal.webp", 95),
    ("paintings/mona-lisa/craquelure-normal.png", "paintings/mona-lisa/craquelure-normal.webp", 95),
    ("paintings/girl-with-a-pearl-earring/craquelure-normal.png", "paintings/girl-with-a-pearl-earring/craquelure-normal.webp", 95),
    ("paintings/kiritan/craquelure-normal.png", "paintings/kiritan/craquelure-normal.webp", 95),
    # 壁紙の柄は R = 柄の形、G = 刷りの濃淡のデータなので、ロスレスにする
    ("textures/wallpaper/damask-tile.png", "textures/wallpaper/damask-tile.webp", None),
    ("textures/wallpaper/damask-normal.png", "textures/wallpaper/damask-normal.webp", None),
]

GLBS = [
    "models/green-man/frame-mona-lisa.glb",
    "models/green-man/frame-girl-with-a-pearl-earring.glb",
    "models/green-man/frame-kiritan.glb",
]

# 量子化の精度。UV は 4096px の焼き込みを読むので、既定の 12bit（1/4096）では 1 画素ずれうる。16bit にする
MESHOPT_OPTIONS = ["--quantize-texcoord", "16", "--quantize-normal", "12", "--quantize-position", "16"]


def take_original(rel: str) -> pathlib.Path:
    """public にある元のファイルを assets-src へ移し、移した先のパスを返す。"""
    src = PUBLIC / rel
    kept = ORIGINALS / rel
    if src.exists():
        kept.parent.mkdir(parents=True, exist_ok=True)
        shutil.move(str(src), str(kept))
    if not kept.exists():
        raise FileNotFoundError(f"元のファイルが見つからない: {rel}")
    return kept


def kb(path: pathlib.Path) -> str:
    return f"{path.stat().st_size / 1024:,.0f}KB"


def main() -> None:
    for rel, out_rel, quality in IMAGES:
        original = take_original(rel)
        out = PUBLIC / out_rel
        image = Image.open(original)
        image = image.convert("RGB")
        if quality is None:
            image.save(out, "WEBP", lossless=True, quality=100, method=6)
        else:
            image.save(out, "WEBP", quality=quality, method=6)
        print(f"{rel}: {kb(original)} -> {out_rel}: {kb(out)}")

    for rel in GLBS:
        original = take_original(rel)
        out = PUBLIC / rel
        subprocess.run(
            ["bunx", "@gltf-transform/cli@4.5.1", "meshopt", str(original), str(out), *MESHOPT_OPTIONS],
            check=True,
            shell=True,
        )
        print(f"{rel}: {kb(original)} -> {kb(out)}")


if __name__ == "__main__":
    main()
