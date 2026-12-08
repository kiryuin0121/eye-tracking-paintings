"""額縁の「くぼみの暗さ」（アンビエントオクルージョン）を Blender の Cycles で焼き込む。

Poly Haven の配布する AO の画像は中身が真っ白だったため、自分で焼く。
彫刻の溝や重なりで光が回り込みにくい所ほど暗くなる画像を、額縁の UV に書き出す。

使い方（リポジトリのルートで）:
    "C:/Program Files/Blender Foundation/Blender 4.5/blender.exe" -b --factory-startup \\
        --python tools/frames/bake_frame_ao.py

出力: public/models/fancy-frame-02/textures/fancy_picture_frame_02_ao_2k.png
"""

from pathlib import Path

import bpy

ROOT = Path(__file__).resolve().parents[2]
SOURCE = ROOT / "public" / "models" / "fancy-frame-02" / "fancy-frame-02.gltf"
OUTPUT = (
    ROOT
    / "public"
    / "models"
    / "fancy-frame-02"
    / "textures"
    / "fancy_picture_frame_02_ao_2k.png"
)
SIZE = 2048
SAMPLES = 128
# 光が回り込む距離の上限（m）。彫刻の溝（数 mm〜数 cm）に効き、額縁全体は暗くしない
AO_DISTANCE = 0.03


def main() -> None:
    bpy.ops.wm.read_factory_settings(use_empty=True)
    bpy.ops.import_scene.gltf(filepath=str(SOURCE))

    frame = next(o for o in bpy.context.scene.objects if o.type == "MESH")
    bpy.context.view_layer.objects.active = frame
    frame.select_set(True)

    scene = bpy.context.scene
    scene.render.engine = "CYCLES"
    scene.cycles.device = "CPU"
    scene.cycles.samples = SAMPLES
    scene.world = bpy.data.worlds.new("World") if scene.world is None else scene.world
    scene.world.light_settings.distance = AO_DISTANCE

    image = bpy.data.images.new("frame_ao", SIZE, SIZE, alpha=False, float_buffer=False)
    image.colorspace_settings.name = "Non-Color"

    # 焼き込み先の画像を、材質のノードで「選択中の画像」にする
    material = frame.active_material
    nodes = material.node_tree.nodes
    node = nodes.new("ShaderNodeTexImage")
    node.image = image
    for n in nodes:
        n.select = False
    node.select = True
    nodes.active = node

    bpy.ops.object.bake(type="AO", margin=16, use_clear=True)

    image.filepath_raw = str(OUTPUT)
    image.file_format = "PNG"
    image.save()
    print(f"baked AO -> {OUTPUT}")


main()
