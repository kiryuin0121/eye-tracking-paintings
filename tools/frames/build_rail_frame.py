"""彫刻のある額縁の 1 辺のスキャンから、絵ごとの額縁を組み立てる（Blender で実行）。

元素材: "Antique Picture Frame, Green Man" by MattMakesSwords - Scans, CC BY 4.0
  https://sketchfab.com/3d-models/antique-picture-frame-green-man-3f8304e7a4094fd1b67f5db678edeefc

使い方（リポジトリのルートで）:
    "C:/Program Files/Blender Foundation/Blender 4.5/blender.exe" -b --factory-startup \\
        --python tools/frames/build_rail_frame.py -- tools/frames/green-man.json

本物の彫刻額縁も、彫った棒を 4 本、45 度で突き合わせて（留め継ぎで）作る。それにならう。
1. スキャン（表面だけの殻）を読み込み、向きをそろえる（彫刻の面を +Z、絵側の縁を y = 0、外側の縁を +Y）
2. ぎざぎざの縁を、まっすぐな面で切りそろえる
3. 軽くした棒を作り、元の細かい凹凸を法線マップに、溝の暗がりを AO に焼き込む（4 辺で共有）
4. 絵ごとに、辺の長さに合わせて棒を伸び縮みさせる。角（45 度の対角線）は変形させず、
   中央の顔はわずかに、その間の渦巻きの葉を主に伸縮させる
5. 両端を 45 度で切り、殻の縁を奥の平面まで押し出して側面と裏を作る（側面は無地の金の材質）
6. 彫刻の帯の内側と外側に、断面の形を一周させた縁（モールディング）を足す。
   内側は絵の際の見切りと玉縁、外側は太い玉縁の外枠。スキャンのぎざぎざの縁はこの下に隠れる。
   本物の額縁らしさの大半は、この「外枠 → 彫刻の帯 → 内側の縁 → 奥の絵」の段の階層から来る
7. 4 本を上下左右に置いて glTF に書き出す。長さの単位は cm、絵の面が z = 0
"""

import json
import math
import sys
from pathlib import Path

import bmesh
import bpy
import numpy as np
from mathutils import Matrix, Vector

ROOT = Path(__file__).resolve().parents[2]
args = sys.argv[sys.argv.index("--") + 1 :]
CONFIG = json.loads(Path(args[0]).read_text(encoding="utf-8"))


def log(*values):
    print("[build_rail_frame]", *values, flush=True)


# ---------------------------------------------------------------- 読み込みと向き

def import_rail() -> bpy.types.Object:
    bpy.ops.wm.read_factory_settings(use_empty=True)
    bpy.ops.import_scene.gltf(filepath=str(ROOT / CONFIG["source"]))
    meshes = [o for o in bpy.context.scene.objects if o.type == "MESH"]
    for o in bpy.context.scene.objects:
        o.select_set(o in meshes)
    bpy.context.view_layer.objects.active = meshes[0]
    bpy.ops.object.parent_clear(type="CLEAR_KEEP_TRANSFORM")
    bpy.ops.object.transform_apply(location=True, rotation=True, scale=True)
    bpy.ops.object.join()
    rail = bpy.context.view_layer.objects.active
    rail.name = "rail_high"
    for o in list(bpy.context.scene.objects):
        if o is not rail:
            bpy.data.objects.remove(o, do_unlink=True)

    # glTF は UV の切れ目ごとに頂点を分けて持つので、読み込むとメッシュが破片の集まりになる。
    # 同じ位置の頂点をまとめて、つながった面に戻す（UV は面ごとに持つので失われない）
    bm = bmesh.new()
    bm.from_mesh(rail.data)
    before = len(bm.verts)
    bmesh.ops.remove_doubles(bm, verts=bm.verts[:], dist=CONFIG["mergeDistanceUnits"])
    bm.to_mesh(rail.data)
    bm.free()
    rail.data.update()
    log("merged vertices", before, "->", len(rail.data.vertices))

    # 主成分分析で、長さ = X、幅 = Y、厚み = Z にそろえる
    verts = np.array([v.co[:] for v in rail.data.vertices])
    center = verts.mean(axis=0)
    values, vectors = np.linalg.eigh(np.cov((verts - center).T))
    axes = vectors[:, np.argsort(values)[::-1]]
    if np.linalg.det(axes) < 0:
        axes[:, 2] *= -1
    rail.data.transform(Matrix(axes.T.tolist()).to_4x4() @ Matrix.Translation((-center).tolist()))

    # 符号: 確認用の画像で決めた向き（config）。彫刻の面を +Z、絵側の縁を -Y にする
    orient = CONFIG["orientation"]
    flip = Matrix.Identity(4)
    if orient["carvedFaceIsMinusZ"]:
        flip = Matrix.Rotation(math.pi, 4, "Y") @ flip  # x と z を反転（y はそのまま）
    if not orient["innerEdgeIsMinusY"]:
        flip = Matrix.Rotation(math.pi, 4, "Z") @ flip  # x と y を反転
    rail.data.transform(flip)
    rail.data.update()

    # 面の向き（巻き方向）を、彫刻の面が手前（+Z）を向くようにそろえる。
    # スキャンの殻は裏向きで保存されていることがあり、そのままだと表側から見えない面として描画が省かれる
    bm = bmesh.new()
    bm.from_mesh(rail.data)
    bm.normal_update()
    mean_z = sum(f.normal.z * f.calc_area() for f in bm.faces)
    if mean_z < 0:
        bmesh.ops.reverse_faces(bm, faces=bm.faces[:])
        log("reversed face winding (carved face now +Z)")
    bm.to_mesh(rail.data)
    bm.free()
    rail.data.update()
    return rail


def bisect(obj: bpy.types.Object, co, no, clear_outer: bool):
    bm = bmesh.new()
    bm.from_mesh(obj.data)
    geom = bm.verts[:] + bm.edges[:] + bm.faces[:]
    bmesh.ops.bisect_plane(
        bm, geom=geom, plane_co=co, plane_no=no, clear_outer=clear_outer, clear_inner=not clear_outer
    )
    bm.to_mesh(obj.data)
    bm.free()
    obj.data.update()


def vertex_array(obj) -> np.ndarray:
    return np.array([v.co[:] for v in obj.data.vertices])


# ---------------------------------------------------------------- 伸び縮み

def stretch_weights(x_abs: np.ndarray, zones: dict) -> np.ndarray:
    """長さ方向の位置ごとの伸縮のしやすさ（中央からの距離 |x| の関数、0〜1）。"""
    face = zones["faceHalf"]
    corner = zones["cornerStart"]
    ramp = zones["ramp"]
    w_face = zones["faceWeight"]
    # 顔の区間 → 葉の区間 へなめらかに上がり、角の手前でなめらかに 0 へ下がる
    up = np.clip((x_abs - face) / ramp, 0, 1)
    down = np.clip((corner - x_abs) / ramp, 0, 1)
    up = up * up * (3 - 2 * up)
    down = down * down * (3 - 2 * down)
    return (w_face + (1 - w_face) * up) * down


def make_mapping(half_natural: float, half_target: float, zones: dict):
    """中央からの距離 |x| を、伸縮後の距離に写す関数を作る（単調、角は剛体のまま平行移動）。"""
    grid = np.linspace(0, half_natural + 10, 4001)
    weights = stretch_weights(grid, zones)
    cumulative = np.concatenate([[0], np.cumsum((weights[1:] + weights[:-1]) / 2 * np.diff(grid))])
    total = np.interp(half_natural, grid, cumulative)
    extra = half_target - half_natural

    def mapping(x: np.ndarray) -> np.ndarray:
        a = np.abs(x)
        c = np.interp(a, grid, cumulative)
        return np.sign(x) * (a + extra * np.minimum(c / total, 1.0))

    return mapping


# ---------------------------------------------------------------- 側面と裏

def close_shell(obj: bpy.types.Object, back_z: float):
    """殻の外周の縁を奥の平面（z = back_z）まで押し出して、額縁の側面を作る。新しい面は材質 1（無地の金）。

    スキャンの殻には小さな穴が多いので、先に塞ぐ（押し出すのは外周だけ）。
    裏は台座に接していて見えないので塞がない（巨大な多角形で重くなるため）。
    """
    bm = bmesh.new()
    bm.from_mesh(obj.data)
    boundary = [e for e in bm.edges if e.is_boundary]
    bmesh.ops.holes_fill(bm, edges=boundary, sides=CONFIG["smallHoleMaxSides"])
    boundary = [e for e in bm.edges if e.is_boundary]
    extruded = bmesh.ops.extrude_edge_only(bm, edges=boundary)
    for g in extruded["geom"]:
        if isinstance(g, bmesh.types.BMVert):
            g.co.z = back_z
        elif isinstance(g, bmesh.types.BMFace):
            g.material_index = 1
            g.smooth = False  # 側面は平らに陰影を付ける（彫刻の面と法線が平均されると縞が出る）
    bm.to_mesh(obj.data)
    bm.free()
    obj.data.update()


# ---------------------------------------------------------------- 縁（モールディング）

def arc(cx, cz, r, a0, a1, n, cavity=0.0, polish=0.0):
    """断面の円弧。角度は度、(d, z, 凹みの暗さ, 磨き) の列を返す。磨きは頂上（90 度）ほど強い。"""
    points = []
    for i in range(n + 1):
        a = math.radians(a0 + (a1 - a0) * i / n)
        top = max(0.0, math.sin(a)) ** 6
        points.append((cx + r * math.cos(a), cz + r * math.sin(a), cavity, polish * top))
    return points


def moulding_profiles(back_z: float):
    """内側と外側の縁の断面。d は絵の見える範囲の縁から外への距離（cm）、z は絵の面からの高さ（cm）。

    折れ線を「なめらかにつなぐ区間」のリストで返す。区間どうしの境目は鋭い角になる。
    各点は (d, z, 凹みの暗さ 0〜1, 磨き 0〜1)。
    """
    c = CONFIG["moulding"]
    i0 = 0.0
    bead_r = c["innerBeadRadiusCm"]
    bead_c = c["innerFilletCm"] + bead_r
    inner = [
        # 絵の際の見切り（絵の面より奥から立ち上がる）
        [(i0, -0.6, 0.9, 0), (i0, c["sightEdgeCm"], 0.35, 0)],
        [(i0, c["sightEdgeCm"], 0.3, 0), (i0 + 0.12, c["sightEdgeCm"] + 0.12, 0.1, 0.3),
         (c["innerFilletCm"] - 0.05, c["sightEdgeCm"] + 0.15, 0.25, 0)],
        # 玉縁
        [(c["innerFilletCm"] - 0.05, c["sightEdgeCm"] + 0.15, 0.6, 0)]
        + arc(bead_c, c["sightEdgeCm"] + 0.15, bead_r, 180, 0, 14, 0.0, 1.0)
        + [(bead_c + bead_r + 0.05, c["sightEdgeCm"] + 0.15, 0.6, 0)],
        # 玉縁の外の平らな細帯（平縁）。彫刻の帯の内縁（スキャンのぎざぎざの切り口）より高く置いて覆い、
        # まっすぐな縁で区切る。彫刻はこの平縁の外側の斜面の下から始まる
        [(bead_c + bead_r + 0.05, c["sightEdgeCm"] + 0.15, 0.3, 0),
         (bead_c + bead_r + 0.08, c["innerShelfZCm"], 0.25, 0)],
        [(bead_c + bead_r + 0.08, c["innerShelfZCm"], 0.1, 0.25),
         (bead_c + bead_r + c["innerShelfCm"], c["innerShelfZCm"], 0.1, 0.25)],
        [(bead_c + bead_r + c["innerShelfCm"], c["innerShelfZCm"], 0.3, 0),
         (bead_c + bead_r + c["innerShelfCm"] + 0.15, c["innerShelfZCm"] - 0.35, 0.5, 0),
         (bead_c + bead_r + c["innerShelfCm"] + 0.45, -0.3, 0.7, 0)],
    ]
    o = CONFIG["_outerStartCm"]  # 外枠の立ち上がり（彫刻の帯の外縁の少し内側）
    rim_r = c["outerRimRadiusCm"]
    rim_z = c["outerRimBaseCm"]
    rim_c = o + 0.45 + rim_r
    outer_d = rim_c + rim_r + c["outerFlatCm"] + c["outerChamferCm"]
    outer = [
        [(o - 0.2, -0.3, 1.0, 0), (o + 0.2, rim_z - 0.15, 0.7, 0)],
        [(o + 0.2, rim_z - 0.15, 0.5, 0), (o + 0.45, rim_z, 0.4, 0)],
        arc(rim_c, rim_z, rim_r, 180, 0, 20, 0.0, 1.0),
        [(rim_c + rim_r, rim_z, 0.15, 0), (rim_c + rim_r + c["outerFlatCm"], rim_z, 0.15, 0.2)],
        [(rim_c + rim_r + c["outerFlatCm"], rim_z, 0.1, 0.4),
         (outer_d, rim_z - c["outerChamferCm"], 0.1, 0)],
        [(outer_d, rim_z - c["outerChamferCm"], 0.2, 0), (outer_d, back_z, 0.8, 0)],
    ]
    return inner, outer, outer_d


def frame_materials():
    """額縁の材質の枠（0 彫刻の帯、1 側面、2 縁）。中身は表示側で名前から付ける。

    結合（join）は材質の枠を持たないメッシュの材質番号を 0 に戻すので、面を作る前から枠を持たせる。
    """
    return [bpy.data.materials.get(n) or bpy.data.materials.new(n) for n in ("carved", "plain", "moulding")]


def build_moulding(name: str, sight_w: float, sight_h: float, segments) -> bpy.types.Object:
    """断面の折れ線を、絵の見える範囲の長方形に沿って一周させる。角は 45 度で突き合わせる。

    辺ごとに頂点を分けるので、角は折り目になり、断面の向きの陰影は辺ごとに正しくなる。
    UV は u = 辺に沿った長さ、v = 断面に沿った長さ（どちらも cm / 10）。
    頂点の色: R = 凹みの暗さ、G = 磨き（材質で使う）。
    """
    mesh = bpy.data.meshes.new(name)
    for material in frame_materials():
        mesh.materials.append(material)
    obj = bpy.data.objects.new(name, mesh)
    bpy.context.scene.collection.objects.link(obj)
    bm = bmesh.new()
    uv_layer = bm.loops.layers.uv.new("planar")  # 彫刻の帯の UV と同じ名前（結合で 1 つになる）
    color_layer = bm.loops.layers.float_color.new("Col")  # 値をそのまま（sRGB の変換なし）
    hw, hh = sight_w / 2, sight_h / 2
    # 各辺: 長さ方向の単位ベクトル t、外向き n、内側の角の始点と終点
    sides = [
        ((1, 0), (0, 1), (-hw, hh), (hw, hh)),     # 上
        ((-1, 0), (0, -1), (hw, -hh), (-hw, -hh)),  # 下
        ((0, -1), (1, 0), (hw, hh), (hw, -hh)),     # 右
        ((0, 1), (-1, 0), (-hw, -hh), (-hw, hh)),   # 左
    ]
    for t, n, a, b in sides:
        for seg in segments:
            rows = []
            arc_len = 0.0
            for j, (d, z, cavity, polish) in enumerate(seg):
                if j:
                    arc_len += math.hypot(d - seg[j - 1][0], z - seg[j - 1][1])
                # 外へ d 出た位置では、角は内側の角から (±d, d) だけずれる（45 度の継ぎ目）
                p0 = Vector((a[0] + n[0] * d - t[0] * d, a[1] + n[1] * d - t[1] * d, z))
                p1 = Vector((b[0] + n[0] * d + t[0] * d, b[1] + n[1] * d + t[1] * d, z))
                rows.append((bm.verts.new(p0), bm.verts.new(p1), arc_len, cavity, polish, p0, p1))
            for j in range(len(rows) - 1):
                r0, r1 = rows[j], rows[j + 1]
                # 面の向き = 辺の向き t × 断面をたどる向き。断面を内から外へたどるので、
                # 上を向く面は +Z、外側の側面は外向き、絵の際の見切りは絵の側を向く
                face = bm.faces.new((r0[0], r0[1], r1[1], r1[0]))
                face.smooth = True
                face.material_index = 2
                for loop in face.loops:
                    row = r0 if loop.vert in (r0[0], r0[1]) else r1
                    co = loop.vert.co
                    along = co.x * t[0] + co.y * t[1]
                    loop[uv_layer].uv = (along / 10, row[2] / 10)
                    loop[color_layer] = (row[3], row[4], 0.0, 1.0)
    bm.to_mesh(mesh)
    bm.free()
    mesh.update()
    return obj


# ---------------------------------------------------------------- 焼き込み

def planar_uv(obj: bpy.types.Object):
    mesh = obj.data
    while len(mesh.uv_layers) > 0:
        mesh.uv_layers.remove(mesh.uv_layers[0])
    layer = mesh.uv_layers.new(name="planar")
    coords = vertex_array(obj)
    lo, hi = coords.min(axis=0), coords.max(axis=0)
    loop_verts = np.zeros(len(mesh.loops), dtype=np.int64)
    mesh.loops.foreach_get("vertex_index", loop_verts)
    uvs = np.stack(
        [(coords[loop_verts, 0] - lo[0]) / (hi[0] - lo[0]), (coords[loop_verts, 1] - lo[1]) / (hi[1] - lo[1])],
        axis=1,
    )
    layer.data.foreach_set("uv", uvs.ravel())
    mesh.update()

def bake(high: bpy.types.Object, low: bpy.types.Object, out_dir: Path):
    scene = bpy.context.scene
    scene.render.engine = "CYCLES"
    scene.cycles.device = "CPU"
    scene.cycles.samples = CONFIG["bake"]["samples"]
    if scene.world is None:
        scene.world = bpy.data.worlds.new("World")
    scene.world.light_settings.distance = CONFIG["bake"]["aoDistanceCm"]

    material = bpy.data.materials.new("bake_target")
    material.use_nodes = True
    low.data.materials.clear()
    low.data.materials.append(material)
    nodes = material.node_tree.nodes

    results = {}
    width, height = CONFIG["bake"]["width"], CONFIG["bake"]["height"]
    for kind, colorspace in (("DIFFUSE", "sRGB"), ("NORMAL", "Non-Color"), ("AO", "Non-Color")):
        image = bpy.data.images.new(f"rail_{kind.lower()}", width, height, alpha=False, float_buffer=False)
        image.colorspace_settings.name = colorspace
        node = nodes.new("ShaderNodeTexImage")
        node.image = image
        for n in nodes:
            n.select = False
        node.select = True
        nodes.active = node

        for o in bpy.context.scene.objects:
            o.select_set(False)
        high.select_set(True)
        low.select_set(True)
        bpy.context.view_layer.objects.active = low
        bpy.ops.object.bake(
            type=kind,
            use_selected_to_active=True,
            cage_extrusion=CONFIG["bake"]["cageExtrusionCm"],
            max_ray_distance=CONFIG["bake"]["maxRayDistanceCm"],
            margin=16,
            normal_space="TANGENT",
            pass_filter={"COLOR"} if kind == "DIFFUSE" else set(),
        )
        name = {"DIFFUSE": "color", "NORMAL": "normal", "AO": "ao"}[kind]
        path = out_dir / f"rail_{name}.png"
        image.filepath_raw = str(path)
        image.file_format = "PNG"
        image.save()
        results[kind] = path
        log("baked", kind, "->", path)
    low.data.materials.clear()
    return results


# ---------------------------------------------------------------- 組み立て

def remove_small_islands(obj: bpy.types.Object, min_area: float):
    """本体から離れた小片（切り出しの境界で切れた葉の断片）を消す。面積が min_area（cm²）未満の島を消す。"""
    bm = bmesh.new()
    bm.from_mesh(obj.data)
    bm.faces.ensure_lookup_table()
    seen = set()
    removed = 0
    for face in bm.faces:
        if face.index in seen:
            continue
        island, stack = [], [face]
        seen.add(face.index)
        while stack:
            f = stack.pop()
            island.append(f)
            for edge in f.edges:
                for other in edge.link_faces:
                    if other.index not in seen:
                        seen.add(other.index)
                        stack.append(other)
        if sum(f.calc_area() for f in island) < min_area:
            bmesh.ops.delete(bm, geom=island, context="FACES")
            removed += 1
    bm.to_mesh(obj.data)
    bm.free()
    obj.data.update()
    log("removed small islands", removed)


def build_corner_pieces(low: bpy.types.Object, inner_w: float, inner_h: float, width: float):
    """角の飾り（カルトゥーシュ）。棒の中央の顔の飾りを切り出し、4 つの角の対角線に沿って外向きに重ねる。

    同じ棒を 45 度で突き合わせただけの角は、模様が対角線で鏡合わせにぶつかり、量産の額縁に見える。
    手彫りの額縁は角に専用の飾りを置くので、それにならって継ぎ目を覆う。
    中央は少し持ち上げ、縁は下の彫刻の帯へ沈める（切り口の崖を見せず、帯から盛り上がって見える）。
    """
    c = CONFIG["corner"]
    half_w = c["halfWidthCm"]
    piece = low.copy()
    piece.data = low.data.copy()
    piece.data.materials.clear()
    for material in frame_materials():
        piece.data.materials.append(material)
    bpy.context.scene.collection.objects.link(piece)
    # 切り出す位置（棒の長さの方向、0 = 左端、1 = 右端）。中央の顔は彫りが浅く、拡大すると溶けた塊に見えるので、
    # 端の大きなアカンサスの扇（元の額縁の角飾り。輪郭がはっきりしている）を使えるようにする
    xs = vertex_array(piece)[:, 0]
    cx = float(xs.min() + c.get("centerU", 0.5) * (xs.max() - xs.min()))
    piece.data.transform(Matrix.Translation((-cx, 0, 0)))
    piece.data.update()
    log("corner piece centre x", round(cx, 2), "rail x range", round(float(xs.min()), 2), round(float(xs.max()), 2))
    bisect(piece, (half_w, 0, 0), (1, 0, 0), clear_outer=True)
    bisect(piece, (-half_w, 0, 0), (-1, 0, 0), clear_outer=True)
    bisect(piece, (0, c["yStartCm"], 0), (0, -1, 0), clear_outer=True)
    bisect(piece, (0, c["yEndCm"], 0), (0, 1, 0), clear_outer=True)
    remove_small_islands(piece, c.get("minIslandAreaCm2", 4.0))

    # 持ち上げと、縁の沈み込み（楕円の半径 u で）
    coords = vertex_array(piece)
    y_mid = (c["yStartCm"] + c["yEndCm"]) / 2
    y_half = (c["yEndCm"] - c["yStartCm"]) / 2
    u = np.sqrt((coords[:, 0] / half_w) ** 2 + ((coords[:, 1] - y_mid) / y_half) ** 2)

    def smooth(e0, e1, x):
        t = np.clip((x - e0) / (e1 - e0), 0, 1)
        return t * t * (3 - 2 * t)

    # 変形は弱く、縁のごく外側だけで沈める。焼いた法線は元の面の向きのままなので、
    # 大きく傾けた斜面では彫刻の陰影が引き伸ばされ、溶けた塊に見える
    sink_start = c.get("sinkStartU", 0.75)
    coords[:, 2] += c["liftCm"] * (1 - smooth(0.5, 1.0, u)) - c["sinkCm"] * smooth(sink_start, 1.0, u)
    # 対角線上に置く: 棒の y（内→外）を対角線の外向きに。顔の中心を対角線の帯の中央へ
    diagonal = width * math.sqrt(2)
    coords[:, 1] -= y_mid
    piece.data.vertices.foreach_set("co", coords.ravel())
    piece.data.update()

    pieces = []
    for sx, sy in ((1, 1), (-1, 1), (1, -1), (-1, -1)):
        corner = piece.copy()
        corner.data = piece.data.copy()
        bpy.context.scene.collection.objects.link(corner)
        if sx < 0:
            # 左の角は鏡写し（左右対称にする）
            corner.data.transform(Matrix.Scale(-1, 4, (1, 0, 0)))
            bm = bmesh.new()
            bm.from_mesh(corner.data)
            bmesh.ops.reverse_faces(bm, faces=bm.faces[:])
            bm.to_mesh(corner.data)
            bm.free()
        # 棒の +y を、角の外向きの対角線 (sx, sy)/√2 へ回す
        angle = math.atan2(sy, sx) - math.pi / 2
        center = Vector((sx * inner_w / 2, sy * inner_h / 2, 0)) + Vector((sx, sy, 0)).normalized() * (diagonal / 2)
        corner.data.transform(Matrix.Translation(center) @ Matrix.Rotation(angle, 4, "Z"))
        corner.data.update()
        corner.name = f"corner_{sx}_{sy}"
        pieces.append(corner)
    bpy.data.objects.remove(piece, do_unlink=True)
    return pieces


def build_frame(low: bpy.types.Object, painting: dict, scale: float, natural: dict, out_dir: Path):
    rabbet = CONFIG["rabbetCm"]
    sight_w = painting["widthCm"] - 2 * rabbet
    sight_h = painting["heightCm"] - 2 * rabbet
    # 彫刻の帯は、内側の縁の幅だけ外から始まる
    band_start = CONFIG["moulding"]["scanStartCm"]
    inner_w = sight_w + 2 * band_start
    inner_h = sight_h + 2 * band_start
    width = natural["width"]

    sides = []
    # 左右の辺は鏡写しにする。こうすると、どの角でも出会う 2 本が棒の同じ端を使うので、
    # 2 本の彫刻が対角線をはさんで正確に鏡合わせになり、継ぎ目に段差が出ない
    # （手彫りの左右の非対称や、スキャンのゆがみがあっても）
    for name, inner_len, rotation, offset, mirror in (
        ("top", inner_w, 0.0, (0, inner_h / 2), False),
        ("bottom", inner_w, math.pi, (0, -inner_h / 2), False),
        ("right", inner_h, -math.pi / 2, (inner_w / 2, 0), True),
        ("left", inner_h, math.pi / 2, (-inner_w / 2, 0), True),
    ):
        rail = low.copy()
        rail.data = low.data.copy()
        rail.data.materials.clear()
        for material in frame_materials():
            rail.data.materials.append(material)
        rail.name = f"rail_{name}"
        bpy.context.scene.collection.objects.link(rail)
        if mirror:
            rail.data.transform(Matrix.Scale(-1, 4, (1, 0, 0)))
            bm = bmesh.new()
            bm.from_mesh(rail.data)
            bmesh.ops.reverse_faces(bm, faces=bm.faces[:])  # 鏡写しで裏返った面の向きを戻す
            bm.to_mesh(rail.data)
            bm.free()
            rail.data.update()

        # 伸び縮み（中央の顔をわずかに、葉の区間を主に）
        mapping = make_mapping(natural["halfInner"], inner_len / 2, CONFIG["zones"])
        coords = vertex_array(rail)
        coords[:, 0] = mapping(coords[:, 0])
        rail.data.vertices.foreach_set("co", coords.ravel())
        rail.data.update()

        # 45 度の留め継ぎ: 内側の角 (±L/2, 0) と外側の角 (±(L/2 + W), W) を通る面で切る
        half = inner_len / 2
        bisect(rail, (half, 0, 0), (1, -1, 0), clear_outer=True)
        bisect(rail, (-half, 0, 0), (-1, -1, 0), clear_outer=True)

        close_shell(rail, natural["backZ"])
        rail.data.transform(Matrix.Translation((offset[0], offset[1], 0)) @ Matrix.Rotation(rotation, 4, "Z"))
        # 回転は「上の辺」を基準にした向き: 下は 180 度、右は -90 度、左は +90 度
        sides.append(rail)

    if CONFIG["corner"]["enabled"]:
        sides.extend(build_corner_pieces(low, inner_w, inner_h, width))

    for o in bpy.context.scene.objects:
        o.select_set(o in sides)
    bpy.context.view_layer.objects.active = sides[0]
    bpy.ops.object.join()
    frame = bpy.context.view_layer.objects.active
    frame.name = f"frame_{painting['id']}"
    # 絵の面を z = 0 に（絵は額縁の内側の縁の少し奥に入る）
    frame.data.transform(Matrix.Translation((0, 0, -natural["paintingZ"])))
    frame.data.update()

    # 内側と外側の縁。外枠は彫刻の帯の外縁の少し内側から立ち上がる
    CONFIG["_outerStartCm"] = band_start + width - CONFIG["moulding"]["outerOverlapCm"]
    back_z = natural["backZ"] - natural["paintingZ"]
    inner_profile, outer_profile, outer_d = moulding_profiles(back_z)
    mouldings = [
        build_moulding("moulding_inner", sight_w, sight_h, inner_profile),
        build_moulding("moulding_outer", sight_w, sight_h, outer_profile),
    ]

    # 彫刻の帯にも同じ名前の頂点の色を持たせる（結合で属性がそろうように）
    if "Col" not in frame.data.color_attributes:
        frame.data.color_attributes.new("Col", "FLOAT_COLOR", "CORNER")
    for o in bpy.context.scene.objects:
        o.select_set(o in [frame, *mouldings])
    bpy.context.view_layer.objects.active = frame
    bpy.ops.object.join()
    frame = bpy.context.view_layer.objects.active
    # スキャン由来の頂点の色は使わないので消す（縁の "Col" だけを書き出す）
    for attr in [a for a in frame.data.color_attributes if a.name != "Col"]:
        frame.data.color_attributes.remove(attr)
    frame.data.color_attributes.active_color = frame.data.color_attributes["Col"]
    log("color attributes", [(a.name, a.data_type, a.domain) for a in frame.data.color_attributes])

    coords = vertex_array(frame)
    mins, maxs = coords.min(axis=0), coords.max(axis=0)
    meta = {
        "id": painting["id"],
        "file": f"/models/green-man/frame-{painting['id']}.glb",
        "outerCm": {"width": float(maxs[0] - mins[0]), "height": float(maxs[1] - mins[1])},
        "sightCm": {"width": sight_w, "height": sight_h},
        # 内側の縁の頂（玉縁の頂上）の高さ
        "lipHeightCm": CONFIG["moulding"]["sightEdgeCm"] + 0.15 + CONFIG["moulding"]["innerBeadRadiusCm"],
        "backZ": float(mins[2]),
        "frontZ": float(maxs[2]),
        "triangles": sum(len(p.vertices) - 2 for p in frame.data.polygons),
        "stretch": {
            "horizontal": (inner_w - 2 * natural["halfInner"]) / (2 * natural["halfInner"]),
            "vertical": (inner_h - 2 * natural["halfInner"]) / (2 * natural["halfInner"]),
        },
    }

    frame.data.validate(clean_customdata=False)
    # 使っていない 2 つ目以降の UV は書き出さない
    while len(frame.data.uv_layers) > 1:
        frame.data.uv_layers.remove(frame.data.uv_layers[-1])

    for o in bpy.context.scene.objects:
        o.select_set(o is frame)
    bpy.context.view_layer.objects.active = frame
    bpy.ops.export_scene.gltf(
        filepath=str(out_dir / f"frame-{painting['id']}.glb"),
        export_format="GLB",
        use_selection=True,
        export_texcoords=True,
        export_normals=True,
        export_tangents=False,
        # 材質は名前だけを使う（中身は表示側で付ける）。PLACEHOLDER だと名前が残らず、
        # 表示側で彫刻の帯・縁・側面を見分けられない
        export_materials="EXPORT",
        export_vertex_color="ACTIVE",
        export_yup=False,  # 長さの単位も向きもそのまま（cm、z が手前）
    )
    bpy.data.objects.remove(frame, do_unlink=True)
    log("exported", painting["id"], meta)
    return meta


def main():
    out_dir = ROOT / CONFIG["output"]
    out_dir.mkdir(parents=True, exist_ok=True)
    # 焼き込んだ画像は元データとして assets-src に置き、表示用は prepare_rail_textures.py が作る
    tex_dir = ROOT / CONFIG["bakedDir"]
    tex_dir.mkdir(parents=True, exist_ok=True)

    rail = import_rail()
    coords = vertex_array(rail)
    raw_width = coords[:, 1].max() - coords[:, 1].min()

    # 実寸（cm）に: 額縁の幅を決める倍率 k（スキャンの 1 単位あたりの cm）。
    # 縦と横の伸縮率が釣り合う k を、絵の大きさから求める（config の paintings の最初の絵を基準）
    zones_units = CONFIG["zones"]
    trim = CONFIG["edgeTrimUnits"]
    y_min = coords[:, 1].min() + trim
    y_max = coords[:, 1].max() - trim
    half_inner_units = CONFIG["naturalHalfInnerUnits"]

    reference = CONFIG["paintings"][0]
    grid = np.linspace(0, half_inner_units, 2001)
    integrate = getattr(np, "trapezoid", None) or np.trapz
    weight_total = integrate(stretch_weights(grid, zones_units), grid)

    def factor(k, inner_cm):
        # 伸縮する区間の実効的な伸び率
        return 1 + (inner_cm / 2 - half_inner_units * k) / (weight_total * k)

    # 彫刻の帯の内側の長さ（絵の見える範囲 + 内側の縁の幅）
    band_start = CONFIG["moulding"]["scanStartCm"]
    inner_w = reference["widthCm"] - 2 * CONFIG["rabbetCm"] + 2 * band_start
    inner_h = reference["heightCm"] - 2 * CONFIG["rabbetCm"] + 2 * band_start
    ks = np.linspace(0.5, 6, 5501)
    balance = np.abs(np.log(factor(ks, inner_w)) + np.log(factor(ks, inner_h)))
    k = float(ks[np.argmin(balance)])
    # 小さな絵では、同じ太さの額縁だと彫刻を大きく縮めることになり、額縁が絵を圧倒する。
    # config で倍率を指定したときは、額縁ごと細くする（彫刻の縮みを抑える）
    if CONFIG.get("scaleCmPerUnit"):
        k = float(CONFIG["scaleCmPerUnit"])
    log("scale cm/unit", round(k, 3), "frame width cm", round((y_max - y_min) * k, 2),
        "zone stretch w/h", round(factor(k, inner_w), 3), round(factor(k, inner_h), 3))

    # y の縁を切りそろえ、絵側の縁を y = 0 に、cm に拡大
    bisect(rail, (0, y_min, 0), (0, -1, 0), clear_outer=True)
    bisect(rail, (0, y_max, 0), (0, 1, 0), clear_outer=True)
    rail.data.transform(Matrix.Scale(k, 4) @ Matrix.Translation((0, -y_min, 0)))
    rail.data.update()
    zones_cm = {key: (value * k if key in ("faceHalf", "cornerStart", "ramp") else value)
                for key, value in zones_units.items()}
    CONFIG["zones"] = zones_cm

    coords = vertex_array(rail)
    z_min, z_max = float(coords[:, 2].min()), float(coords[:, 2].max())
    inner_edge = coords[coords[:, 1] < 0.6]
    painting_z = float(np.percentile(inner_edge[:, 2], 20)) - CONFIG["paintingBehindLipCm"]
    natural = {
        "width": float((y_max - y_min) * k),
        "halfInner": half_inner_units * k,
        "backZ": z_min - CONFIG["backExtraCm"],
        "paintingZ": painting_z,
    }
    log("natural", natural, "z range", round(z_min, 2), round(z_max, 2))
    # 幅の方向の断面（高さの分布）を記録する。額縁の断面の形（外縁・内側の縁）を合わせるのに使う
    w = natural["width"]
    for label, sel in (("inner", coords[:, 1] < 0.4), ("outer", coords[:, 1] > w - 0.4)):
        edge = coords[sel]
        for x0 in np.linspace(-natural["halfInner"], natural["halfInner"], 9):
            near = edge[np.abs(edge[:, 0] - x0) < natural["halfInner"] / 8]
            if len(near):
                log("edge", label, "x", round(float(x0), 1), "z max", round(float(near[:, 2].max() - painting_z), 2))
    for y0 in np.linspace(0, w, 15):
        band = coords[np.abs(coords[:, 1] - y0) < w / 40]
        if len(band):
            log("profile y", round(float(y0), 2), "z p10/p50/p90",
                *[round(float(np.percentile(band[:, 2], q)), 2) for q in (10, 50, 90)])

    # 軽い棒を作って、元の凹凸を焼き込む
    low = rail.copy()
    low.data = rail.data.copy()
    low.name = "rail_low"
    bpy.context.scene.collection.objects.link(low)
    modifier = low.modifiers.new("decimate", "DECIMATE")
    modifier.ratio = CONFIG["decimateRatio"]
    for o in bpy.context.scene.objects:
        o.select_set(o is low)
    bpy.context.view_layer.objects.active = low
    bpy.ops.object.modifier_apply(modifier=modifier.name)
    log("low triangles", sum(len(p.vertices) - 2 for p in low.data.polygons))

    # スキャンの UV は三角形ごとの細かい破片の寄せ集めで、軽くした三角形が破片をまたいでしまう。
    # 棒はほぼ正面を向いた浮き彫りなので、正面（XY 平面）からの投影で UV を作り直し、そこへ焼き込む
    planar_uv(low)

    if CONFIG["bake"]["enabled"]:
        bake(rail, low, tex_dir)

    metas = [build_frame(low, p, k, natural, out_dir) for p in CONFIG["paintings"]]
    meta_path = out_dir / "frames.json"
    previous = json.loads(meta_path.read_text(encoding="utf-8")) if meta_path.exists() else {}
    # 別の config（倍率の違う額縁）で作った絵の額縁は残し、同じ id だけ置き換える
    built = {m["id"] for m in metas}
    kept = [m for m in previous.get("frames", []) if m["id"] not in built]
    result = {"scaleCmPerUnit": previous.get("scaleCmPerUnit", k), "frames": kept + metas}
    if "scanMedianLuminance" in previous:
        # 焼き込みを飛ばしたときは、前回測った値を引き継ぐ（prepare_rail_textures.py が測る）
        result["scanMedianLuminance"] = previous["scanMedianLuminance"]
    meta_path.write_text(json.dumps(result, indent=2) + "\n", encoding="utf-8")
    log("done")


main()
