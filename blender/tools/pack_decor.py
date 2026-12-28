"""
pack_decor.py — one-off developer tool (never runs for a customer).

Lightens a few CC0 decor models from polyhaven.com (fewer triangles, 512 px JPEG maps) and
stores them in one small library, assets/models/decor.blend.

  blender -b --factory-startup -P blender/tools/pack_decor.py -- <model_dir> <out.blend>
"""
import os
import sys
import tempfile

import bpy

SRC, OUT = sys.argv[-2], sys.argv[-1]
# library name: (model, parts to keep, share of triangles kept, texture size)
ITEMS = {
    "decor_calathea": ("calathea_orbifolia_01", ("_a",), 0.5, 512),
    "decor_anthurium": ("anthurium_botany_01", ("01_c",), 0.50, 512),
    "decor_pot_plant": ("potted_plant_04", ("",), 0.45, 512),
    "decor_vase_tall": ("ceramic_vase_03", ("",), 0.12, 256),
    "decor_vase_round": ("ceramic_vase_01", ("",), 0.07, 256),
    "decor_vase_brass": ("brass_vase_03", ("",), 0.22, 256),
    "decor_diya": ("brass_diya_lantern", ("brass_diya_lantern",), 0.25, 256),
    "decor_elephant": ("carved_wooden_elephant", ("",), 0.32, 256),
    "decor_frame": ("hanging_picture_frame_01", ("",), 0.10, 512),
}
bpy.ops.wm.read_factory_settings(use_empty=True)
tmp = tempfile.mkdtemp()
keep = []
for name, (model, parts, ratio, size) in ITEMS.items():
    before = set(bpy.data.objects)
    bpy.ops.import_scene.gltf(filepath=f"{SRC}/{model}/{model}.gltf")
    new = [o for o in bpy.data.objects if o not in before]
    meshes = [o for o in new if o.type == "MESH"]
    chosen = [o for o in meshes if any(o.name.endswith(p) for p in parts)]
    bpy.ops.object.select_all(action="DESELECT")
    for o in chosen:
        o.select_set(True)
    bpy.context.view_layer.objects.active = chosen[0]
    if len(chosen) > 1:
        bpy.ops.object.join()
    ob = chosen[0]
    bpy.ops.object.parent_clear(type="CLEAR_KEEP_TRANSFORM")
    bpy.ops.object.transform_apply(location=True, rotation=True, scale=True)
    # Glass and flame are left out: they cost transparency for almost nothing.
    drop = [i for i, m in enumerate(ob.data.materials) if m and ("glass" in m.name or "flame" in m.name)]
    if drop:
        import bmesh
        bm = bmesh.new()
        bm.from_mesh(ob.data)
        bmesh.ops.delete(bm, geom=[f for f in bm.faces if f.material_index in drop], context="FACES")
        bm.to_mesh(ob.data)
        bm.free()
        bpy.ops.object.material_slot_remove_unused()
    mod = ob.modifiers.new("d", "DECIMATE")
    mod.ratio = ratio
    bpy.ops.object.modifier_apply(modifier="d")
    lo = [min(v.co[i] for v in ob.data.vertices) for i in range(3)]
    hi = [max(v.co[i] for v in ob.data.vertices) for i in range(3)]
    for v in ob.data.vertices:  # origin: centre of the base
        v.co.x -= (lo[0] + hi[0]) / 2
        v.co.y -= (lo[1] + hi[1]) / 2
        v.co.z -= lo[2]
    ob.name = ob.data.name = name
    for i, m in enumerate(ob.data.materials):
        if m is None:
            continue
        m.name = f"Mat_Decor_{name[6:].title()}{i or ''}"
        for n in m.node_tree.nodes:
            if n.type == "TEX_IMAGE" and n.image and not n.image.get("done"):
                img = n.image
                cs = img.colorspace_settings.name
                img.scale(size, size)
                path = os.path.join(tmp, f"{bpy.path.clean_name(img.name)}.jpg")
                img.file_format = "JPEG"
                img.save(filepath=path, quality=82)
                small = bpy.data.images.load(path)
                small.name = f"{name}_{img.name}"
                small.colorspace_settings.name = cs
                small.pack()
                small["done"] = True
                for mm in ob.data.materials:
                    for nn in (mm.node_tree.nodes if mm else []):
                        if nn.type == "TEX_IMAGE" and nn.image == img:
                            nn.image = small
    keep.append(ob)
    print("DECOR", name, len(ob.data.polygons), [round(x, 2) for x in ob.dimensions], [m.name for m in ob.data.materials], flush=True)
# One material per mesh: split the picture from its frame.
fr = next(o for o in keep if o.name == "decor_frame")
art = bpy.data.objects.new("decor_art", fr.data.copy())
art.data.name = "decor_art"
names = [m.name for m in fr.data.materials]
pic = next(i for i, m in enumerate(fr.data.materials) if any("artwork" in (n.image.name if n.type == "TEX_IMAGE" and n.image else "") for n in m.node_tree.nodes))
import bmesh
for ob, want in ((fr, lambda i: i != pic), (art, lambda i: i == pic)):
    bm = bmesh.new()
    bm.from_mesh(ob.data)
    bmesh.ops.delete(bm, geom=[f for f in bm.faces if not want(f.material_index)], context="FACES")
    for f in bm.faces:
        f.material_index = 0
    bm.to_mesh(ob.data)
    bm.free()
    m = ob.data.materials[pic if ob is art else 1 - pic]
    ob.data.materials.clear()
    ob.data.materials.append(m)
keep.append(art)
print("ART", names, pic, len(art.data.polygons), len(fr.data.polygons))
bpy.data.libraries.write(OUT, {o.data for o in keep}, compress=True)
print("DONE", os.path.getsize(OUT) // 1024, "KB")
