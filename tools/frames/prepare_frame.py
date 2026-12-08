"""額縁の glTF から、表示用の素材を作る。

元素材: Poly Haven「Fancy Picture Frame 02」(CC0)
  https://polyhaven.com/a/fancy_picture_frame_02
  Scan & Painting: Rob Tuytel, Modeling: Rico Cilliers

使い方（リポジトリのルートで）:
    python -I tools/frames/prepare_frame.py

すること:
- 中の絵（canvas）の部品と質感を外す（絵はモナリザなどに差し替えるため）
- 質感を 4K から 2K に縮める（4K を 3 枚使うと GPU 上で約 255MB になり、スマホで重すぎる）
- public/models/fancy-frame-02/ に glTF と質感を書き出す
"""

import json
import shutil
from pathlib import Path

from PIL import Image

ROOT = Path(__file__).resolve().parents[2]
SOURCE_DIR = ROOT / "assets-src" / "frames" / "fancy_picture_frame_02"
SOURCE = SOURCE_DIR / "fancy_picture_frame_02_4k.gltf"
OUT_DIR = ROOT / "public" / "models" / "fancy-frame-02"
SIZE = 2048


def main() -> None:
    gltf = json.loads(SOURCE.read_text(encoding="utf-8"))

    # 額縁の部品だけを残す（中の絵の部品は使わない）
    frame_node = next(n for n in gltf["nodes"] if n["name"] == "fancy_picture_frame_02")
    frame_mesh_index = frame_node["mesh"]
    frame_mesh = gltf["meshes"][frame_mesh_index]
    frame_material_index = frame_mesh["primitives"][0]["material"]
    frame_material = gltf["materials"][frame_material_index]

    # 額縁の質感が参照しているテクスチャと画像だけを集める
    used_textures = []
    def collect(info):
        if info is not None:
            used_textures.append(info["index"])
    pbr = frame_material.get("pbrMetallicRoughness", {})
    collect(pbr.get("baseColorTexture"))
    collect(pbr.get("metallicRoughnessTexture"))
    collect(frame_material.get("normalTexture"))
    collect(frame_material.get("occlusionTexture"))
    used_textures = sorted(set(used_textures))

    texture_map = {old: new for new, old in enumerate(used_textures)}
    used_images = sorted({gltf["textures"][t]["source"] for t in used_textures})
    image_map = {old: new for new, old in enumerate(used_images)}

    def remap(info):
        if info is not None:
            info["index"] = texture_map[info["index"]]
    remap(pbr.get("baseColorTexture"))
    remap(pbr.get("metallicRoughnessTexture"))
    remap(frame_material.get("normalTexture"))
    remap(frame_material.get("occlusionTexture"))

    OUT_DIR.mkdir(parents=True, exist_ok=True)
    (OUT_DIR / "textures").mkdir(exist_ok=True)
    images = []
    for old in used_images:
        uri = gltf["images"][old]["uri"]
        src = SOURCE_DIR / uri
        name = Path(uri).name.replace("_4k", "_2k")
        image = Image.open(src)
        image = image.resize((SIZE, SIZE), Image.LANCZOS)
        # 法線マップは非可逆圧縮で荒れやすいので、品質を高めにする（元が JPEG なので PNG にしても戻らない）
        quality = 95 if "nor" in name else 90
        image.save(OUT_DIR / "textures" / name, quality=quality, optimize=True)
        images.append({"uri": f"textures/{name}"})

    textures = []
    for old in used_textures:
        texture = dict(gltf["textures"][old])
        texture["source"] = image_map[texture["source"]]
        textures.append(texture)

    frame_mesh["primitives"][0]["material"] = 0
    frame_node["mesh"] = 0
    gltf["nodes"] = [frame_node]
    gltf["scenes"] = [{"name": gltf["scenes"][0].get("name", "Scene"), "nodes": [0]}]
    gltf["scene"] = 0
    gltf["meshes"] = [frame_mesh]
    gltf["materials"] = [frame_material]
    gltf["textures"] = textures
    gltf["images"] = images

    # バイナリ（頂点など）は共有のまま。使わない絵の部品のデータも残るが、800KB なので許容する
    shutil.copyfile(SOURCE_DIR / gltf["buffers"][0]["uri"], OUT_DIR / gltf["buffers"][0]["uri"])
    (OUT_DIR / "fancy-frame-02.gltf").write_text(
        json.dumps(gltf, ensure_ascii=False, indent=2) + "\n", encoding="utf-8"
    )

    for path in sorted(OUT_DIR.rglob("*")):
        if path.is_file():
            print(f"{path.relative_to(ROOT)}: {path.stat().st_size / 1024:.0f} KB")


if __name__ == "__main__":
    main()
