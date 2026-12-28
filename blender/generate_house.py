"""
generate_house.py — CLI entry point executed by Blender in `--background` mode.

Usage:
  blender --background --factory-startup --python blender/generate_house.py -- \
    --input plan.json --output generated-houses/<hash>/ --textures assets/textures/ \
    --preview 1 --audit-renders 0

Outputs:
  - house.blend        (native Blender project with packed PBR textures)
  - house.glb          (complete interactive architectural house)
  - floors/*.glb       (per-floor GLBs for existing floors)
  - rooms/*.glb        (standalone room GLBs matching the complete house identically)
  - preview.png        (optional BLENDER_EEVEE architectural daylight hero render)
  - audit/*.png        (optional multi-angle exterior & interior audit PNGs when --audit-renders 1)
  - manifest.json      (validated metadata, colliders, stairWalkZones, doors, windows)
"""

import argparse
import json
import os
import sys
import traceback

import bpy
from mathutils import Vector

SCRIPT_DIR = os.path.dirname(os.path.abspath(__file__))
if SCRIPT_DIR not in sys.path:
    sys.path.insert(0, SCRIPT_DIR)

from generate_textures import ensure_textures
from material_library import build_material_library
from architectural_builder import build_house_scene, build_isolated_room_scene, get_or_make_collection
from scene_optimizer import optimize_scene
from furniture_assets import g2b
from light_baker import apply_solution, bake_house
from glb_compact import compact
from room_styling import style_rooms
from wall_junctions import seal_wall_junctions


def stage(name: str):
    print(f"STAGE:{name}", flush=True)


def clear_scene():
    bpy.ops.wm.read_factory_settings(use_empty=True)


def clear_objects():
    """Empty the scene but keep loaded materials/images, so each room export starts instantly."""
    bpy.data.batch_remove(list(bpy.data.objects))
    bpy.data.batch_remove([m for m in bpy.data.meshes if not m.name.startswith("decor_")])
    bpy.data.batch_remove(list(bpy.data.collections))


def _cache_exporter_images():
    """Encode every distinct texture once per run instead of once per GLB and material.

    Purely an optimisation: if the exporter's internals change, exports simply run uncached.
    """
    try:
        from io_scene_gltf2.blender.exp.material.encode_image import ExportImage
        original = ExportImage.encode
        cache = {}

        def _original_file(fills):
            """Channels used straight from one JPEG: embed that file instead of re-encoding it.

            The exporter also asks for a white metal channel; it only matters on real metals.
            """
            imgs = {f.image for f in fills.values() if hasattr(f, "image")}
            img = imgs.pop() if len(imgs) == 1 else None
            if img is None or not img.packed_file or any(int(getattr(f, "src_chan", dst)) != int(dst) for dst, f in fills.items()):
                return None
            for m in bpy.data.materials:
                nodes = m.node_tree.nodes if m.node_tree else ()
                if any(n.type == "TEX_IMAGE" and n.image == img for n in nodes) and any(
                        n.type == "BSDF_PRINCIPLED" and n.inputs["Metallic"].default_value > 0 for n in nodes):
                    return None
            data = bytes(img.packed_file.data)
            return (data, None) if data[:2] == b"\xff\xd8" else None

        def encode(self, mime_type, export_settings):
            if self.numpy_calc is not None or not self.fills:
                return original(self, mime_type, export_settings)
            key = (mime_type,) + tuple(
                (str(dst), type(fill).__name__) + tuple(
                    (k, v.name if isinstance(v, bpy.types.Image) else str(v)) for k, v in sorted(vars(fill).items())
                ) for dst, fill in sorted(self.fills.items(), key=lambda kv: str(kv[0]))
            )
            if key not in cache:
                cache[key] = _original_file(self.fills) or original(self, mime_type, export_settings)
            return cache[key]

        ExportImage.encode = encode
    except (ImportError, AttributeError) as err:
        print(f"WARN: image cache unavailable: {err}", flush=True)


def export_glb(filepath: str, use_selection: bool = False):
    os.makedirs(os.path.dirname(filepath), exist_ok=True)
    kwargs = dict(
        filepath=filepath,
        export_format="GLB",
        use_selection=use_selection,
        export_yup=True,
        export_apply=True,
        export_texcoords=True,
        export_normals=True,
        export_materials="EXPORT",
        export_extras=True,
        export_cameras=False,
        export_lights=False,
        export_image_format="AUTO",
        export_vertex_color="ACTIVE",
        export_draco_mesh_compression_enable=False,
    )
    bpy.ops.export_scene.gltf(**kwargs)
    compact(filepath)


def select_hierarchy(objs):
    bpy.ops.object.select_all(action="DESELECT")
    stack = list(objs)
    visited = set()
    while stack:
        o = stack.pop()
        if o is None or o.name in visited:
            continue
        visited.add(o.name)
        o.select_set(True)
        stack.extend(o.children)


def _configure_eevee(res_x=960, res_y=600, samples=20):
    scene = bpy.context.scene
    scene.render.engine = "BLENDER_EEVEE"
    scene.render.resolution_x = res_x
    scene.render.resolution_y = res_y
    scene.render.resolution_percentage = 100
    scene.render.image_settings.file_format = "PNG"
    if hasattr(scene, "eevee"):
        if hasattr(scene.eevee, "taa_render_samples"):
            scene.eevee.taa_render_samples = samples
        if hasattr(scene.eevee, "use_raytracing"):
            scene.eevee.use_raytracing = True
    # Clean AgX architectural color management when supported in Blender 5.x
    if hasattr(scene, "view_settings"):
        try:
            scene.view_settings.view_transform = "AgX"
            scene.view_settings.exposure = 0.0
        except Exception:
            pass


def render_preview(out_path: str):
    _configure_eevee(res_x=960, res_y=600, samples=24)
    bpy.context.scene.render.filepath = out_path
    bpy.ops.render.render(write_still=True)


def _make_temp_camera(name: str, pos_g, target_g, lens_mm: float = 24.0):
    cam_data = bpy.data.cameras.new(name)
    cam_data.lens = lens_mm
    cam_data.sensor_width = 36.0
    cam_data.clip_start = 0.1
    cam_data.clip_end = 280.0
    cam_obj = bpy.data.objects.new(name, cam_data)
    cam_obj.location = g2b(*pos_g)
    direction = Vector(g2b(*target_g)) - cam_obj.location
    cam_obj.rotation_euler = direction.to_track_quat("-Z", "Y").to_euler()
    bpy.context.scene.collection.objects.link(cam_obj)
    return cam_obj


def _find_room(scene_data, room_types, prefer_floor=None):
    all_rooms = []
    for fl in scene_data.get("floors", []):
        for rm in fl.get("rooms", []):
            if rm.get("type") in room_types:
                all_rooms.append(rm)
    if prefer_floor is not None:
        on_fl = [r for r in all_rooms if int(r.get("floorIndex", 0)) == prefer_floor]
        if on_fl:
            return on_fl[0]
    return all_rooms[0] if all_rooms else None


def _interior_shot_pose(rm):
    """Pick an unobstructed corner-to-center wide architectural view inside a room."""
    prim = next((p for p in rm["parts"] if not p.get("isExtension")), rm["parts"][0])
    b = prim["bounds"]
    base_y = float(rm["baseElevM"])
    wall_h = float(rm.get("wallHeightM") or 2.8956)
    eye_y = base_y + min(1.52, wall_h * 0.56)
    pad_x = min(0.42, b["wM"] * 0.16)
    pad_z = min(0.42, b["dM"] * 0.16)
    # Place camera near one corner looking diagonally across hero furniture
    cam_x = b["minXM"] + pad_x
    cam_z = b["minZM"] + pad_z
    tgt_x = b["cxM"] + (b["maxXM"] - b["cxM"]) * 0.25
    tgt_z = b["czM"] + (b["maxZM"] - b["czM"]) * 0.25
    tgt_y = base_y + (0.95 if rm.get("type") not in ("attached_bath", "common_bath") else 1.05)

    # Bias camera away from large blocking items if a bed/wardrobe/fridge sits in the min corner
    for item in (rm.get("furniture") or []):
        ib = item.get("bounds")
        if not ib:
            continue
        if ib["minXM"] - 0.18 <= cam_x <= ib["maxXM"] + 0.18 and ib["minZM"] - 0.18 <= cam_z <= ib["maxZM"] + 0.18:
            # Flip to opposite corner
            corners = [
                (b["maxXM"] - pad_x, b["maxZM"] - pad_z, b["minXM"] + b["wM"] * 0.35, b["minZM"] + b["dM"] * 0.35),
                (b["maxXM"] - pad_x, b["minZM"] + pad_z, b["minXM"] + b["wM"] * 0.35, b["maxZM"] - b["dM"] * 0.35),
                (b["minXM"] + pad_x, b["maxZM"] - pad_z, b["maxXM"] - b["wM"] * 0.35, b["minZM"] + b["dM"] * 0.35),
            ]
            for cx, cz, tx, tz in corners:
                hit = any(
                    f.get("bounds")
                    and f["bounds"]["minXM"] - 0.14 <= cx <= f["bounds"]["maxXM"] + 0.14
                    and f["bounds"]["minZM"] - 0.14 <= cz <= f["bounds"]["maxZM"] + 0.14
                    for f in (rm.get("furniture") or [])
                )
                if not hit:
                    cam_x, cam_z, tgt_x, tgt_z = cx, cz, tx, tz
                    break
            break
    if rm.get("type") in ("attached_bath", "common_bath"):
        # Pick the room corner farthest from fixture centroid (near door) so WC, basin, and glass shower all appear
        fixes = [f["bounds"] for f in (rm.get("furniture") or []) if f.get("bounds")]
        if fixes:
            fx = sum(fb["cxM"] for fb in fixes) / len(fixes)
            fz = sum(fb["czM"] for fb in fixes) / len(fixes)
            corners = [
                (b["minXM"] + 0.24, b["minZM"] + 0.24),
                (b["maxXM"] - 0.24, b["minZM"] + 0.24),
                (b["minXM"] + 0.24, b["maxZM"] - 0.24),
                (b["maxXM"] - 0.24, b["maxZM"] - 0.24),
            ]
            # Prefer a corner that isn't inside a fixture, farthest from fixture centroid
            def _corner_score(pt):
                cx, cz = pt
                blocked = any(fb["minXM"] - 0.14 <= cx <= fb["maxXM"] + 0.14 and fb["minZM"] - 0.14 <= cz <= fb["maxZM"] + 0.14 for fb in fixes)
                dist = ((cx - fx) ** 2 + (cz - fz) ** 2) ** 0.5
                return (-10.0 if blocked else 0.0) + dist
            cam_x, cam_z = max(corners, key=_corner_score)
            return (cam_x, base_y + 1.56, cam_z), (fx, base_y + 0.78, fz), 14.0, (b["cxM"], base_y + wall_h - 0.30, b["czM"])
    span = min(b["wM"], b["dM"])
    lens = 16.0 if span < 2.2 else (18.5 if span < 3.0 else 21.0)
    return (cam_x, eye_y, cam_z), (tgt_x, tgt_y, tgt_z), lens, (b["cxM"], base_y + wall_h - 0.35, b["czM"])


def render_audit_views(scene_data: dict, audit_dir: str) -> int:
    """Render 8 diagnostic EEVEE views under `<output>/audit/` AFTER house.blend/house.glb export."""
    os.makedirs(audit_dir, exist_ok=True)
    scene = bpy.context.scene
    orig_cam = scene.camera
    _configure_eevee(res_x=960, res_y=600, samples=16)

    pb = scene_data["plot"]["bounds"]
    env = scene_data["envelope"]
    facing = scene_data["facing"]
    front_v = {"north": (0, -1), "south": (0, 1), "east": (1, 0), "west": (-1, 0)}.get(facing, (0, 1))
    right_v = (-front_v[1], front_v[0])
    total_h = float(env["totalHeightM"])
    span = max(pb["wM"], pb["dM"], total_h * 1.4, 10.0)
    center = (pb["cxM"], total_h * 0.40, pb["czM"])

    temp_objs = []
    shots = []

    # 1. Exterior Front (lower eye-to-low-drone 3/4 view)
    shots.append((
        "exterior_front.png",
        (pb["cxM"] + front_v[0] * span * 1.32 + right_v[0] * span * 0.62, max(2.8, total_h * 0.48), pb["czM"] + front_v[1] * span * 1.32 + right_v[1] * span * 0.62),
        center,
        32.0,
        None,
    ))
    # 2. Exterior Rear (opposite 3/4 elevation)
    shots.append((
        "exterior_rear.png",
        (pb["cxM"] - front_v[0] * span * 1.30 - right_v[0] * span * 0.88, max(3.6, total_h * 0.72), pb["czM"] - front_v[1] * span * 1.30 - right_v[1] * span * 0.88),
        center,
        32.0,
        None,
    ))

    # 3-6. Key Interior Rooms (with gentle temporary ceiling fill light removed immediately after shot!)
    for fname, rtypes, floor_pref in [
        ("living.png", ("living", "drawing", "family_lounge"), 0),
        ("kitchen.png", ("kitchen",), 0),
        ("master_bedroom.png", ("master_bedroom", "other_bedroom"), 0),
        ("bathroom.png", ("common_bath", "attached_bath"), 0),
        ("pooja.png", ("pooja",), 0),
    ]:
        rm = _find_room(scene_data, rtypes, prefer_floor=floor_pref)
        if rm:
            pos_g, tgt_g, lens, light_g = _interior_shot_pose(rm)
            area_w = 110.0 if fname != "bathroom.png" else 65.0
            shots.append((fname, pos_g, tgt_g, lens, (light_g, area_w)))

    # 7. Terrace (open_terrace if present, else top-floor roof deck inspection)
    terrace = _find_room(scene_data, ("open_terrace",))
    if terrace:
        prim = next((p for p in terrace["parts"] if not p.get("isExtension")), terrace["parts"][0])
        tb = prim["bounds"]
        ty = float(terrace["baseElevM"])
        shots.append((
            "terrace.png",
            (tb["minXM"] + 0.35, ty + 1.65, tb["minZM"] + 0.35),
            (tb["cxM"] + (tb["maxXM"] - tb["cxM"]) * 0.3, ty + 0.9, tb["czM"] + (tb["maxZM"] - tb["czM"]) * 0.3),
            22.0,
            None,
        ))
    else:
        top_fl = scene_data["floors"][-1]
        ry = float(top_fl["baseElevM"]) + float(top_fl["clearWallHeightM"]) + float(top_fl["slabThicknessM"])
        ob = env["outerBounds"]
        shots.append((
            "terrace.png",
            (ob["maxXM"] - 0.8, ry + 2.6, ob["maxZM"] - 0.8),
            (ob["cxM"] - ob["wM"] * 0.12, ry + 0.35, ob["czM"] - ob["dM"] * 0.12),
            24.0,
            None,
        ))

    # 8. Walkthrough Entry (human eye height looking straight toward main door & portico)
    me = scene_data.get("mainEntrance")
    if me:
        shots.append((
            "walkthrough_entry.png",
            (me["cxM"] + front_v[0] * 4.4 + right_v[0] * 1.15, 1.62, me["czM"] + front_v[1] * 4.4 + right_v[1] * 1.15),
            (me["cxM"], float(env["plinthHeightM"]) + 1.35, me["czM"]),
            24.0,
            None,
        ))

    rendered = 0
    for fname, pos_g, tgt_g, lens, fill_cfg in shots:
        cam = _make_temp_camera(f"_audit_{fname}", pos_g, tgt_g, lens)
        temp_objs.append(cam)
        fill_obj = None
        if fill_cfg is not None:
            lpos_g, power = fill_cfg
            ldata = bpy.data.lights.new(f"_audit_light_{fname}", type="AREA")
            ldata.energy = power
            ldata.size = 1.6
            ldata.color = (1.0, 0.94, 0.84)
            fill_obj = bpy.data.objects.new(f"_audit_light_{fname}", ldata)
            fill_obj.location = g2b(*lpos_g)
            bpy.context.scene.collection.objects.link(fill_obj)
        scene.camera = cam
        scene.render.filepath = os.path.join(audit_dir, fname)
        try:
            bpy.ops.render.render(write_still=True)
            rendered += 1
        except Exception as err:
            print(f"WARN: Audit render {fname} skipped: {err}", file=sys.stderr, flush=True)
        if fill_obj is not None:
            ldata_ref = fill_obj.data
            bpy.data.objects.remove(fill_obj, do_unlink=True)
            bpy.data.lights.remove(ldata_ref, do_unlink=True)
        cam_data_ref = cam.data
        bpy.data.objects.remove(cam, do_unlink=True)
        bpy.data.cameras.remove(cam_data_ref, do_unlink=True)

    scene.camera = orig_cam
    print(f"AUDIT_RENDERS:{rendered}", flush=True)
    return rendered


def parse_args():
    argv = sys.argv
    if "--" in argv:
        argv = argv[argv.index("--") + 1:]
    else:
        argv = []
    parser = argparse.ArgumentParser()
    parser.add_argument("--input", required=True)
    parser.add_argument("--output", required=True)
    parser.add_argument("--textures", required=True)
    parser.add_argument("--preview", default="1")
    parser.add_argument("--audit-renders", dest="audit_renders", default="0")
    return parser.parse_args(argv)


def main():
    args = parse_args()
    os.makedirs(args.output, exist_ok=True)
    floors_dir = os.path.join(args.output, "floors")
    rooms_dir = os.path.join(args.output, "rooms")
    os.makedirs(floors_dir, exist_ok=True)
    os.makedirs(rooms_dir, exist_ok=True)

    with open(args.input, "r", encoding="utf-8") as f:
        scene_data = json.load(f)
    print(f"SEALED_JUNCTIONS:{seal_wall_junctions(scene_data)}", flush=True)

    style_rooms(scene_data)

    _cache_exporter_images()
    stage("textures")
    textures = ensure_textures(args.textures, size=512)

    stage("building")
    clear_scene()
    mats = build_material_library(textures)

    stage("materials")
    built = build_house_scene(scene_data, mats)

    stage("furnishing")
    # Save native .blend project with packed PBR textures
    blend_path = os.path.join(args.output, "house.blend")
    try:
        bpy.ops.file.pack_all()
    except Exception:
        pass
    bpy.ops.wm.save_as_mainfile(filepath=blend_path)

    stage("exporting")
    dynamic = optimize_scene(built["doors"], built["windows"])
    light = bake_house(scene_data, dynamic)
    house_glb = os.path.join(args.output, "house.glb")
    export_glb(house_glb, use_selection=False)

    # Export individual floor GLBs (only floors that exist!)
    floor_slugs = {0: "ground-floor.glb", 1: "first-floor.glb", 2: "second-floor.glb"}
    floors_manifest = []
    for fl in scene_data["floors"]:
        fi = fl["floorIndex"]
        slug = floor_slugs.get(fi, f"floor-{fi}.glb")
        grp = built["floorGroups"].get(fi)
        if grp is not None:
            select_hierarchy([grp])
            export_glb(os.path.join(floors_dir, slug), use_selection=True)
        floors_manifest.append({
            "floorIndex": fi,
            "floorName": fl["floorName"],
            "file": f"floors/{slug}",
            "baseElevM": fl["baseElevM"],
            "clearWallHeightM": fl["clearWallHeightM"],
            "floorToFloorM": fl.get("floorToFloorM", 3.048),
            "isTopFloor": bool(fl.get("isTopFloor")),
        })

    # Optional architectural preview render + optional multi-angle diagnostic audit PNGs
    preview_file = None
    want_preview = str(args.preview) not in ("0", "false", "False")
    want_audit = str(args.audit_renders) not in ("0", "false", "False")
    if want_preview or want_audit:
        stage("rendering")
        if want_preview:
            try:
                preview_path = os.path.join(args.output, "preview.png")
                render_preview(preview_path)
                if os.path.exists(preview_path) and os.path.getsize(preview_path) > 1024:
                    preview_file = "preview.png"
            except Exception as err:
                print(f"WARN: Preview render skipped: {err}", file=sys.stderr, flush=True)
        if want_audit:
            try:
                render_audit_views(scene_data, os.path.join(args.output, "audit"))
            except Exception as err:
                print(f"WARN: Audit renders skipped: {err}", file=sys.stderr, flush=True)

    # Export standalone individual room GLBs (exact same geometry/materials/skirting/furniture!)
    stage("rooms")
    rooms_manifest = []
    rm_mats = mats
    for fl in scene_data["floors"]:
        for rm in fl.get("rooms", []):
            clear_objects()
            rm_col = get_or_make_collection(f"ROOM_{rm['id']}")
            rm_info = build_isolated_room_scene(rm, rm_mats, rm_col)
            origin = g2b(rm["bbox"]["cxM"], rm["baseElevM"], rm["bbox"]["czM"])
            optimize_scene(rm_info["doors"], rm_info["windows"], origin)
            apply_solution(light, origin)
            rel_file = f"rooms/{rm['id']}.glb"
            export_glb(os.path.join(args.output, rel_file), use_selection=False)
            rooms_manifest.append({
                "id": rm["id"],
                "name": rm["name"],
                "type": rm["type"],
                "floorIndex": int(rm["floorIndex"]),
                "floorName": rm["floorName"],
                "zone": rm.get("zone", ""),
                "areaSqFt": rm.get("areaSqFt", 0),
                "isMergedShape": bool(rm.get("isMergedShape")),
                "hasCeiling": bool(rm.get("hasCeiling", True)),
                "wallHeightM": rm.get("wallHeightM", 2.8956),
                "bbox": rm["bbox"],
                "file": rel_file,
                "wallEntries": rm_info["wallEntries"],
                "doors": rm_info["doors"],
                "windows": rm_info["windows"],
                "interiorAnchor": rm_info["interiorAnchor"],
            })

    # Write manifest.json consumed by modelValidationService.js & Three.js GLTFLoader viewer
    manifest = {
        "version": "blender-5.3-v2",
        "lighting": "baked-v1",
        "blenderVersion": bpy.app.version_string,
        "facing": scene_data["facing"],
        "floorCount": len(scene_data["floors"]),
        "input": scene_data["input"],
        "plotBounds": scene_data["plot"]["bounds"],
        "buildingBounds": scene_data["envelope"]["outerBounds"],
        "frontWingOuterBounds": scene_data["envelope"].get("frontWingOuterBounds"),
        "frontCeilingSlab": scene_data["envelope"].get("frontCeilingSlab"),
        "plinthHeightM": scene_data["envelope"]["plinthHeightM"],
        "totalHeightM": scene_data["envelope"]["totalHeightM"],
        "includeWaterTank": bool(scene_data.get("includeWaterTank")),
        "mainEntrance": scene_data.get("mainEntrance"),
        "f1Entry": scene_data.get("f1Entry"),
        "floors": floors_manifest,
        "rooms": rooms_manifest,
        "doors": built["doors"],
        "windows": built["windows"],
        "colliders": built["colliders"],
        "stairWalkZones": built["stairWalkZones"],
        "previewFile": preview_file,
    }
    manifest_path = os.path.join(args.output, "manifest.json")
    with open(manifest_path, "w", encoding="utf-8") as f:
        json.dump(manifest, f)

    stage("ready")
    print(f"DONE_ROOMS:{len(rooms_manifest)}", flush=True)


if __name__ == "__main__":
    try:
        main()
    except Exception:
        traceback.print_exc()
        sys.exit(1)
