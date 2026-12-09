"""シャンデリアのスキャンから、壁付けの 2 灯のブラケットを組み立てる（Blender で実行）。

元: Poly Haven Chandelier 01（Kirill Sannikov、CC0）
    assets-src/sconce-source/Chandelier_01/Chandelier_01_2k.gltf
出力: public/models/sconce/sconce.glb

- 6 本の腕のうち、正面（-90°）の左右 60° にある 2 本（-151° と -32°）を、笠ごと残す
- 中心の柱と受け皿は、壁の面（y = 0）で半分に切る。壁から生えているように見せる
- 実寸で幅 約 55cm にする（元のシャンデリアの 0.75 倍）
- 原点は壁の面の、笠の中心の高さ。glTF では +Z が壁から手前

実行:
    "C:/Program Files/Blender Foundation/Blender 4.5/blender.exe" -b --factory-startup \
        --python tools/lighting/build_sconce.py
"""

import math
from pathlib import Path

import bmesh
import bpy
from mathutils import Matrix, Vector

ROOT = Path(__file__).resolve().parents[2]
SOURCE = ROOT / "assets-src" / "sconce-source" / "Chandelier_01" / "Chandelier_01_2k.gltf"
OUT = ROOT / "public" / "models" / "sconce" / "sconce.glb"
ARM_ANGLES = (-151.0, -32.0)
ARM_WINDOW_DEG = 25.0
SHADE_CENTER_Z = -0.466
SCALE = 0.75


def part_center(ob):
    vs = [v.co for v in ob.data.vertices]
    mn = Vector((min(v.x for v in vs), min(v.y for v in vs), min(v.z for v in vs)))
    mx = Vector((max(v.x for v in vs), max(v.y for v in vs), max(v.z for v in vs)))
    return (mn + mx) / 2


def angle_diff(a, b):
    return abs((a - b + 180) % 360 - 180)


def main():
    bpy.ops.wm.read_factory_settings(use_empty=True)
    bpy.ops.import_scene.gltf(filepath=str(SOURCE))
    ob = next(o for o in bpy.context.scene.objects if o.type == "MESH")
    bpy.context.view_layer.objects.active = ob
    ob.select_set(True)
    bpy.ops.object.transform_apply(location=True, rotation=True, scale=True)
    bpy.ops.object.mode_set(mode="EDIT")
    bpy.ops.mesh.separate(type="LOOSE")
    bpy.ops.object.mode_set(mode="OBJECT")

    keep_arm, keep_hub, drop = [], [], []
    for part in [o for o in bpy.context.scene.objects if o.type == "MESH"]:
        c = part_center(part)
        r = math.hypot(c.x, c.y)
        ang = math.degrees(math.atan2(c.y, c.x))
        if r < 0.05 and -0.78 < c.z < -0.32:
            keep_hub.append(part)
        elif r >= 0.05 and c.z < -0.3 and any(
            angle_diff(ang, a) < ARM_WINDOW_DEG for a in ARM_ANGLES
        ):
            keep_arm.append(part)
        else:
            drop.append(part)
    for part in drop:
        bpy.data.objects.remove(part, do_unlink=True)

    # 布の笠を別の材質に分ける（アプリで内側から透けて光らせる）。笠は腕の先の、幅 10cm 以上の部品
    base = keep_arm[0].data.materials[0]
    shade = base.copy()
    shade.name = "shade"
    for part in keep_arm:
        c = part_center(part)
        dims = part.dimensions
        if 0.25 < math.hypot(c.x, c.y) < 0.36 and -0.56 < c.z < -0.37 and max(dims.x, dims.y) > 0.1:
            part.data.materials.clear()
            part.data.materials.append(shade)

    # 柱と受け皿を壁の面で半分に（手前 y < 0 を残す）
    for part in keep_hub:
        bm = bmesh.new()
        bm.from_mesh(part.data)
        geom = bm.verts[:] + bm.edges[:] + bm.faces[:]
        bmesh.ops.bisect_plane(
            bm,
            geom=geom,
            plane_co=Vector((0, 0, 0)),
            plane_no=Vector((0, 1, 0)),
            clear_outer=True,
        )
        bm.to_mesh(part.data)
        bm.free()

    parts = keep_arm + keep_hub
    bpy.ops.object.select_all(action="DESELECT")
    for part in parts:
        part.select_set(True)
    bpy.context.view_layer.objects.active = parts[0]
    bpy.ops.object.join()
    sconce = bpy.context.view_layer.objects.active
    sconce.name = "sconce"
    sconce.data.transform(
        Matrix.Scale(SCALE, 4) @ Matrix.Translation((0, 0, -SHADE_CENTER_Z))
    )
    # 面積 0 の三角形と重なった頂点を除く（法線が 0 になり、描画で NaN が出て、ブルームで画面が黒く広がる）
    bm = bmesh.new()
    bm.from_mesh(sconce.data)
    before = len(bm.faces)
    bmesh.ops.remove_doubles(bm, verts=bm.verts[:], dist=1e-5)
    bmesh.ops.dissolve_degenerate(bm, edges=bm.edges[:], dist=1e-5)
    for f in [f for f in bm.faces if f.calc_area() < 1e-10]:
        bm.faces.remove(f)
    bm.to_mesh(sconce.data)
    print("faces", before, "->", len(bm.faces))
    bm.free()
    bpy.ops.object.select_all(action="DESELECT")
    sconce.select_set(True)
    print("dims", sconce.dimensions, "verts", len(sconce.data.vertices))

    OUT.parent.mkdir(parents=True, exist_ok=True)
    bpy.ops.export_scene.gltf(
        filepath=str(OUT),
        export_format="GLB",
        use_selection=True,
        export_yup=True,
        export_image_format="WEBP",
        export_draco_mesh_compression_enable=False,
    )
    print("wrote", OUT)


main()
