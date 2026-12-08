"""額縁の 1 辺のスキャンを読み込み、向きをそろえて、確認用の画像を書き出す（Blender で実行）。

使い方（リポジトリのルートで）:
    "C:/Program Files/Blender Foundation/Blender 4.5/blender.exe" -b --factory-startup \\
        --python tools/frames/inspect_rail.py -- <入力の glTF> <出力フォルダ>

向きのそろえ方: 点の広がりを主成分分析し、最も長い向きを X（長さ）、最も短い向きを Z（厚み）、
残りを Y（幅）にする。符号（どちらが彫刻の面か、どちらが絵側の縁か）は画像を見て決める。
"""

import sys
from pathlib import Path

import bpy
import numpy as np
from mathutils import Matrix

args = sys.argv[sys.argv.index("--") + 1 :]
SOURCE, OUT = Path(args[0]).resolve(), Path(args[1]).resolve()
OUT.mkdir(parents=True, exist_ok=True)

bpy.ops.wm.read_factory_settings(use_empty=True)
bpy.ops.import_scene.gltf(filepath=str(SOURCE))

meshes = [o for o in bpy.context.scene.objects if o.type == "MESH"]
for o in bpy.context.scene.objects:
    o.select_set(o in meshes)
bpy.context.view_layer.objects.active = meshes[0]
# 親の回転と縮尺を頂点に焼き込んでから 1 つにまとめる
bpy.ops.object.parent_clear(type="CLEAR_KEEP_TRANSFORM")
bpy.ops.object.transform_apply(location=True, rotation=True, scale=True)
bpy.ops.object.join()
rail = bpy.context.view_layer.objects.active

verts = np.array([v.co[:] for v in rail.data.vertices])
center = verts.mean(axis=0)
cov = np.cov((verts - center).T)
values, vectors = np.linalg.eigh(cov)
order = np.argsort(values)[::-1]  # 長い順: 長さ, 幅, 厚み
axes = vectors[:, order]
if np.linalg.det(axes) < 0:
    axes[:, 2] *= -1
rotation = Matrix(axes.T.tolist()).to_4x4()
translate = Matrix.Translation((-center).tolist())
rail.data.transform(rotation @ translate)
rail.data.update()

aligned = np.array([v.co[:] for v in rail.data.vertices])
mins, maxs = aligned.min(axis=0), aligned.max(axis=0)
print("vertices", len(aligned))
print("extent (length, width, depth)", (maxs - mins).round(3))
# 厚みの向きの分布: 彫刻の面のほうが凹凸が多い（点が散らばる）
for name, idx in (("width(Y)", 1), ("depth(Z)", 2)):
    col = aligned[:, idx]
    print(name, "percentiles", np.percentile(col, [1, 25, 50, 75, 99]).round(3))

# 確認用の画像: 正面（+Z から）、裏（-Z から）、端の断面（+X から）
scene = bpy.context.scene
scene.render.engine = "BLENDER_WORKBENCH"
scene.display.shading.light = "STUDIO"
scene.display.shading.color_type = "TEXTURE"
scene.render.resolution_x = 1600
scene.render.resolution_y = 800
scene.render.film_transparent = False
world = bpy.data.worlds.new("w")
scene.world = world

cam_data = bpy.data.cameras.new("cam")
cam_data.type = "ORTHO"
cam = bpy.data.objects.new("cam", cam_data)
scene.collection.objects.link(cam)
scene.camera = cam
size = float((maxs - mins).max()) * 1.05


def shoot(name, location, rotation_euler, ortho):
    cam.location = location
    cam.rotation_euler = rotation_euler
    cam_data.ortho_scale = ortho
    scene.render.filepath = str(OUT / f"{name}.png")
    bpy.ops.render.render(write_still=True)


import math

d = size * 3
shoot("front_plusZ", (0, 0, d), (0, 0, 0), size)
shoot("back_minusZ", (0, 0, -d), (math.pi, 0, 0), size)
shoot("end_plusX", (d, 0, 0), (math.pi / 2, 0, math.pi / 2), float((maxs - mins)[1:].max()) * 1.4)
shoot("top_plusY", (0, d, 0), (-math.pi / 2, math.pi, 0), size)

bpy.ops.wm.save_as_mainfile(filepath=str(OUT / "rail_aligned.blend"))
print("done")
