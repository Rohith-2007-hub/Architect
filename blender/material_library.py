"""
material_library.py — coordinated calm modern Indian residential Principled BSDF
PBR material library for Blender 5.x (glTF 2.0 export ready).

Palette notes:
  - Warm limestone/alabaster stucco exterior, warm ivory matte interior plaster
  - Architectural charcoal slate coping & aluminium window mullions
  - Natural oiled teak, walnut & seamless European oak (no plank seams on furniture)
  - Honed large-format crema marble, matte oak planks, spa dove-limestone bath,
    warm ivory-taupe kitchen porcelain, sandstone anti-skid terrace tiles
  - Muted eucalyptus/sage-slate modular kitchen lowers + honed dark granite countertop
  - Crisp low-opacity reflective glass, brushed steel, aged brass, woven upholstery
"""

import os
import bpy


def _jpeg_variant(path: str) -> str:
    """JPEG twin of a PNG texture. The glTF exporter embeds JPEG sources byte-for-byte,
    so the house, floor and room exports never re-encode the same image."""
    jpg = os.path.splitext(path)[0] + ".jpg"
    if os.path.exists(jpg) and os.path.getmtime(jpg) >= os.path.getmtime(path):
        return jpg
    tmp = f"{jpg}.{os.getpid()}.tmp.jpg"
    try:
        img = bpy.data.images.load(path)
        img.file_format = "JPEG"
        img.save(filepath=tmp, quality=90)
        bpy.data.images.remove(img)
        os.replace(tmp, jpg)
        return jpg
    except (RuntimeError, OSError):
        # Another Blender job may be writing the same file: use the PNG this time.
        try:
            os.remove(tmp)
        except OSError:
            pass
        return path


def _load_image_cached(path: str, colorspace: str = "sRGB"):
    png = os.path.abspath(path)
    path = _jpeg_variant(png)
    norm = os.path.abspath(path)
    for img in bpy.data.images:
        if img.filepath and os.path.abspath(bpy.path.abspath(img.filepath)) == norm:
            img.colorspace_settings.name = colorspace
            return img
    try:
        img = bpy.data.images.load(norm)
    except RuntimeError:
        img = bpy.data.images.load(png)
    img.colorspace_settings.name = colorspace
    return img


def _set_input(node, name: str, value):
    sock = node.inputs.get(name)
    if sock is not None:
        sock.default_value = value


def _create_pbr_mat(
    name: str,
    tex_set: dict = None,
    base_color=(0.8, 0.8, 0.8, 1.0),
    roughness: float = 0.65,
    metallic: float = 0.0,
    uv_scale=(1.0, 1.0),
    normal_strength: float = 0.55,
    alpha: float = 1.0,
    coat: float = 0.0,
    coat_roughness: float = 0.16,
    specular_ior: float = 0.5,
    tint=None,
    emission=None,
    emission_strength: float = 0.0,
):
    if name in bpy.data.materials:
        return bpy.data.materials[name]

    mat = bpy.data.materials.new(name=name)
    if mat.node_tree is None:
        mat.use_nodes = True
    nt = mat.node_tree
    nt.nodes.clear()

    out = nt.nodes.new("ShaderNodeOutputMaterial")
    out.location = (600, 0)
    bsdf = nt.nodes.new("ShaderNodeBsdfPrincipled")
    bsdf.location = (250, 0)
    nt.links.new(bsdf.outputs["BSDF"], out.inputs["Surface"])

    _set_input(bsdf, "Base Color", base_color)
    _set_input(bsdf, "Roughness", roughness)
    _set_input(bsdf, "Metallic", metallic)
    _set_input(bsdf, "Alpha", alpha)
    _set_input(bsdf, "Specular IOR Level", specular_ior)
    if coat > 0.0:
        _set_input(bsdf, "Coat Weight", coat)
        _set_input(bsdf, "Coat Roughness", coat_roughness)
    if emission is not None and emission_strength > 0.0:
        _set_input(bsdf, "Emission Color", emission)
        _set_input(bsdf, "Emission Strength", emission_strength)

    if tex_set:
        tex_coord = nt.nodes.new("ShaderNodeTexCoord")
        tex_coord.location = (-780, 0)
        mapping = nt.nodes.new("ShaderNodeMapping")
        mapping.location = (-560, 0)
        mapping.inputs["Scale"].default_value = (uv_scale[0], uv_scale[1], 1.0)
        nt.links.new(tex_coord.outputs["UV"], mapping.inputs["Vector"])

        if tex_set.get("albedo") and os.path.exists(tex_set["albedo"]):
            img_node = nt.nodes.new("ShaderNodeTexImage")
            img_node.location = (-280, 220)
            img_node.image = _load_image_cached(tex_set["albedo"], "sRGB")
            nt.links.new(mapping.outputs["Vector"], img_node.inputs["Vector"])
            if tint is not None:
                # Clamp tint strictly within [0..1] for valid glTF 2.0 baseColorFactor export
                clamped = (
                    min(1.0, max(0.0, float(tint[0]))),
                    min(1.0, max(0.0, float(tint[1]))),
                    min(1.0, max(0.0, float(tint[2]))),
                    min(1.0, max(0.0, float(tint[3]) if len(tint) > 3 else 1.0)),
                )
                mix = nt.nodes.new("ShaderNodeMix")
                mix.data_type = "RGBA"
                mix.blend_type = "MULTIPLY"
                mix.inputs["Factor"].default_value = 1.0
                mix.inputs[7].default_value = clamped
                mix.location = (-10, 220)
                nt.links.new(img_node.outputs["Color"], mix.inputs[6])
                nt.links.new(mix.outputs[2], bsdf.inputs["Base Color"])
            else:
                nt.links.new(img_node.outputs["Color"], bsdf.inputs["Base Color"])

        if tex_set.get("rough") and os.path.exists(tex_set["rough"]):
            r_node = nt.nodes.new("ShaderNodeTexImage")
            r_node.location = (-280, -40)
            r_node.image = _load_image_cached(tex_set["rough"], "Non-Color")
            nt.links.new(mapping.outputs["Vector"], r_node.inputs["Vector"])
            # glTF stores roughness in G: an explicit channel lets the exporter reuse the file.
            sep = nt.nodes.new("ShaderNodeSeparateColor")
            sep.location = (0, -60)
            nt.links.new(r_node.outputs["Color"], sep.inputs["Color"])
            nt.links.new(sep.outputs["Green"], bsdf.inputs["Roughness"])

        if tex_set.get("normal") and os.path.exists(tex_set["normal"]):
            n_node = nt.nodes.new("ShaderNodeTexImage")
            n_node.location = (-280, -320)
            n_node.image = _load_image_cached(tex_set["normal"], "Non-Color")
            nt.links.new(mapping.outputs["Vector"], n_node.inputs["Vector"])
            nmap = nt.nodes.new("ShaderNodeNormalMap")
            nmap.location = (10, -280)
            nmap.inputs["Strength"].default_value = normal_strength
            nt.links.new(n_node.outputs["Color"], nmap.inputs["Color"])
            nt.links.new(nmap.outputs["Normal"], bsdf.inputs["Normal"])

    if alpha < 0.99 and hasattr(mat, "blend_method"):
        mat.blend_method = "BLEND"
    # Single-layer cloth and open lamp shades are seen from both sides; solids are not.
    mat.use_backface_culling = not any(k in name for k in ("Curtain", "Shade", "Foliage", "Throw", "Duvet", "Pendant", "Brass", "Glass"))
    return mat


def build_material_library(textures: dict) -> dict:
    """Create and return the full coordinated modern Indian residential material dict."""
    def hd(name, fallback):
        """Scanned set when it is installed, else the procedural one."""
        return textures.get(f"hd_{name}") or textures.get(fallback)

    mats = {
        # Architecture
        "wall_exterior": _create_pbr_mat(
            "Mat_Wall_Exterior", hd("wall_render", "ext_stucco"),
            base_color=(0.89, 0.86, 0.80, 1.0), roughness=0.88, normal_strength=0.85,
            tint=(0.95, 0.925, 0.88, 1.0), specular_ior=0.32,
        ),
        "wall_interior": _create_pbr_mat(
            "Mat_Wall_Interior", hd("wall_paint", "int_plaster"), base_color=(0.9, 0.87, 0.82, 1.0), roughness=0.86, normal_strength=0.8, tint=(0.93, 0.895, 0.84, 1.0), specular_ior=0.25,
        ),
        "wall_trim": _create_pbr_mat(
            "Mat_Wall_Trim", textures.get("ext_stucco"),
            base_color=(0.76, 0.72, 0.66, 1.0), roughness=0.80, normal_strength=0.32,
            tint=(0.40, 0.375, 0.35, 1.0), specular_ior=0.35,
        ),
        "parapet": _create_pbr_mat(
            "Mat_Parapet", hd("wall_render", "ext_stucco"),
            base_color=(0.81, 0.78, 0.72, 1.0), roughness=0.90, normal_strength=0.85,
            tint=(0.95, 0.925, 0.88, 1.0), specular_ior=0.28,
        ),
        "compound_wall": _create_pbr_mat(
            "Mat_Compound_Wall", hd("wall_render", "ext_stucco"),
            base_color=(0.81, 0.78, 0.72, 1.0), roughness=0.90, normal_strength=0.85,
            tint=(0.66, 0.61, 0.55, 1.0), specular_ior=0.28,
        ),
        "compound_cap": _create_pbr_mat(
            "Mat_Compound_Cap", textures.get("granite_grey"),
            base_color=(0.20, 0.23, 0.26, 1.0), roughness=0.52, normal_strength=0.38,
            tint=(0.30, 0.34, 0.38, 1.0), specular_ior=0.42,
        ),
        "plinth": _create_pbr_mat(
            "Mat_Plinth", textures.get("granite_grey"),
            base_color=(0.44, 0.43, 0.41, 1.0), roughness=0.72, normal_strength=0.50,
            tint=(0.66, 0.65, 0.62, 1.0), specular_ior=0.35,
        ),
        "slab": _create_pbr_mat(
            "Mat_Concrete_Slab", textures.get("ext_stucco"),
            base_color=(0.76, 0.75, 0.72, 1.0), roughness=0.84, normal_strength=0.28,
            tint=(0.84, 0.83, 0.81, 1.0), specular_ior=0.30,
        ),
        "ceiling": _create_pbr_mat(
            "Mat_Ceiling_White", hd("plaster", "int_plaster"), base_color=(0.95, 0.94, 0.92, 1.0), roughness=0.92, normal_strength=0.1, tint=(0.985, 0.975, 0.955, 1.0), specular_ior=0.2,
        ),
        "roof": _create_pbr_mat(
            "Mat_Roof_Tile", textures.get("roof_tile"),
            base_color=(0.80, 0.77, 0.72, 1.0), roughness=0.84, normal_strength=0.38,
            tint=(0.74, 0.66, 0.57, 1.0), specular_ior=0.28,
        ),
        "skirting": _create_pbr_mat(
            "Mat_Skirting_Granite", textures.get("granite_dark"),
            base_color=(0.24, 0.24, 0.25, 1.0), roughness=0.36, normal_strength=0.25,
            specular_ior=0.50,
        ),

        # Finishes (finishes.py)
        "wall_tile": _create_pbr_mat(
            "Mat_Tile_Wall", hd("bath_slab", "bath_tile"), base_color=(0.72, 0.69, 0.65, 1.0), roughness=0.18, normal_strength=0.5, specular_ior=0.5,
        ),
        "backsplash": _create_pbr_mat(
            "Mat_Tile_Wall_Kitchen", textures.get("metro_tile"),
            base_color=(0.86, 0.85, 0.80, 1.0), roughness=0.22, normal_strength=0.55,
            coat=0.45, coat_roughness=0.12,
        ),
        "accent_master": _create_pbr_mat(
            "Mat_Accent_Sage", hd("wall_paint", "int_plaster"), roughness=0.88, normal_strength=0.8, tint=(0.42, 0.455, 0.385, 1.0), specular_ior=0.22,
        ),
        "accent_bedroom": _create_pbr_mat(
            "Mat_Accent_Clay", hd("wall_paint", "int_plaster"), roughness=0.88, normal_strength=0.8, tint=(0.7, 0.565, 0.465, 1.0), specular_ior=0.22,
        ),
        "stone_clad": _create_pbr_mat(
            "Mat_Stone_Clad", hd("stone_wall", "ledge_stone"), base_color=(0.5, 0.45, 0.39, 1.0), roughness=0.8, normal_strength=1.0, specular_ior=0.3,
        ),
        "balcony_glass": _create_pbr_mat("Mat_Balcony_Glass", base_color=(0.80, 0.90, 0.90, 1.0), roughness=0.05, alpha=0.22),
        "headlamp": _create_pbr_mat("Mat_Headlamp", base_color=(0.86, 0.90, 0.94, 1.0), roughness=0.08, metallic=0.55, coat=1.0, coat_roughness=0.03),
        "tail_lamp": _create_pbr_mat("Mat_Tail_Lamp", base_color=(0.42, 0.015, 0.02, 1.0), roughness=0.12, coat=1.0, coat_roughness=0.04),
        "facade_wood": _create_pbr_mat(
            "Mat_Facade_Wood", hd("teak", "teak_wood"), base_color=(0.4, 0.26, 0.17, 1.0), roughness=0.5, normal_strength=0.35, uv_scale=(0.5, 0.5), coat=0.08, coat_roughness=0.14, specular_ior=0.45, tint=(0.72, 0.6, 0.5, 1.0),
        ),
        "cove_glow": _create_pbr_mat(
            "Mat_Cove_Glow", base_color=(1.0, 0.86, 0.66, 1.0), roughness=0.6, emission=(1.0, 0.72, 0.42, 1.0), emission_strength=2.6,
        ),

        # Floors (uv_scale stays 1.0; metric span comes from tile_span_for_room())
        "floor_living": _create_pbr_mat(
            "Mat_Floor_Marble", hd("statuario", "marble_tile"), base_color=(0.9, 0.88, 0.85, 1.0), roughness=0.13, normal_strength=0.4, specular_ior=0.5,
        ),
        "floor_bedroom": _create_pbr_mat(
            "Mat_Floor_Wood", hd("plank_floor", "wood_floor"), base_color=(0.6, 0.46, 0.32, 1.0), roughness=0.36, normal_strength=0.5, coat=0.12, coat_roughness=0.2, specular_ior=0.42,
        ),
        "floor_bath": _create_pbr_mat(
            "Mat_Floor_Bath", hd("bath_slab", "bath_tile"), base_color=(0.6, 0.57, 0.53, 1.0), roughness=0.3, normal_strength=0.5, tint=(0.8, 0.78, 0.76, 1.0), specular_ior=0.4,
        ),
        "floor_kitchen": _create_pbr_mat(
            "Mat_Floor_Kitchen", textures.get("kitchen_tile"),
            base_color=(0.86, 0.84, 0.79, 1.0), roughness=0.42, normal_strength=0.30,
            coat=0.08, coat_roughness=0.26, specular_ior=0.42,
        ),
        "floor_terrace": _create_pbr_mat(
            "Mat_Floor_Terrace", hd("limestone", "terrace_tile"), base_color=(0.75, 0.7, 0.67, 1.0), roughness=0.62, normal_strength=0.6, specular_ior=0.32,
        ),
        "floor_pooja": _create_pbr_mat(
            "Mat_Floor_Pooja", hd("statuario", "marble_tile"), base_color=(0.92, 0.88, 0.8, 1.0), roughness=0.13, normal_strength=0.4, tint=(1.0, 0.95, 0.86, 1.0), specular_ior=0.5,
        ),

        # Site
        "lawn": _create_pbr_mat(
            "Mat_Lawn_Grass", textures.get("lawn_grass"),
            base_color=(0.30, 0.42, 0.24, 1.0), roughness=0.94, normal_strength=0.58,
            tint=(0.86, 0.74, 0.70, 1.0),
            specular_ior=0.20,
        ),
        "ground_outside": _create_pbr_mat(
            "Mat_Ground_Outside", textures.get("lawn_grass"),
            base_color=(0.64, 0.60, 0.52, 1.0), roughness=0.96, normal_strength=0.34,
            tint=(0.80, 0.66, 0.62, 1.0), specular_ior=0.10,
        ),
        "road": _create_pbr_mat(
            "Mat_Asphalt_Road", textures.get("asphalt_road"),
            base_color=(0.22, 0.24, 0.26, 1.0), roughness=0.90, normal_strength=0.48,
            specular_ior=0.28,
        ),
        "road_line": _create_pbr_mat(
            "Mat_Road_Line", base_color=(0.86, 0.86, 0.84, 1.0), roughness=0.78,
            specular_ior=0.28,
        ),
        "paving": _create_pbr_mat(
            "Mat_Paving_Stone", hd("paver", "paving_stone"), base_color=(0.62, 0.59, 0.55, 1.0), roughness=0.82, normal_strength=0.8, specular_ior=0.3,
        ),
        "ped_path": _create_pbr_mat(
            "Mat_Pedestrian_Path", hd("paver", "terrace_tile"), base_color=(0.7, 0.67, 0.62, 1.0), roughness=0.8, normal_strength=0.8, tint=(1.0, 0.965, 0.9, 1.0), specular_ior=0.3,
        ),

        # Openings & Metals
        "door_frame": _create_pbr_mat(
            "Mat_Door_Frame", hd("teak", "teak_wood"), base_color=(0.4, 0.26, 0.17, 1.0), roughness=0.38, normal_strength=0.35, uv_scale=(0.72, 0.72), coat=0.2, coat_roughness=0.14, specular_ior=0.45, tint=(0.62, 0.52, 0.45, 1.0),
        ),
        "door_panel": _create_pbr_mat(
            "Mat_Door_Panel", hd("teak", "teak_wood"), base_color=(0.4, 0.26, 0.17, 1.0), roughness=0.34, normal_strength=0.35, uv_scale=(0.72, 0.72), coat=0.28, coat_roughness=0.14, specular_ior=0.45, tint=(0.8, 0.7, 0.62, 1.0),
        ),
        "main_door_panel": _create_pbr_mat(
            "Mat_Main_Door_Panel", hd("teak", "teak_wood"), base_color=(0.4, 0.26, 0.17, 1.0), roughness=0.28, normal_strength=0.35, uv_scale=(0.72, 0.72), coat=0.45, coat_roughness=0.14, specular_ior=0.45, tint=(0.6, 0.46, 0.38, 1.0),
        ),
        "window_frame": _create_pbr_mat(
            "Mat_Window_Frame", base_color=(0.13, 0.15, 0.17, 1.0), roughness=0.38,
            metallic=0.78, specular_ior=0.55,
        ),
        "window_sill": _create_pbr_mat(
            "Mat_Granite_Dark", hd("slab_dark", "granite_dark"), base_color=(0.1, 0.1, 0.1, 1.0), roughness=0.14, normal_strength=0.1, uv_scale=(0.8, 0.8), specular_ior=0.5,
        ),
        "glass": _create_pbr_mat(
            "Mat_Glass", base_color=(0.78, 0.87, 0.92, 1.0), roughness=0.04,
            metallic=0.08, alpha=0.22, coat=0.90, coat_roughness=0.05, specular_ior=0.65,
        ),
        "shower_glass": _create_pbr_mat(
            "Mat_Shower_Glass", base_color=(0.82, 0.91, 0.93, 1.0), roughness=0.05,
            metallic=0.04, alpha=0.18, coat=0.85, coat_roughness=0.06, specular_ior=0.62,
        ),
        "mirror": _create_pbr_mat(
            "Mat_Mirror", base_color=(0.92, 0.93, 0.93, 1.0), roughness=0.02, metallic=1.0,
        ),
        "chrome": _create_pbr_mat(
            "Mat_Chrome", base_color=(0.8, 0.81, 0.82, 1.0), roughness=0.07, metallic=1.0,
        ),
        "steel": _create_pbr_mat(
            "Mat_Brushed_Steel", base_color=(0.6, 0.6, 0.6, 1.0), roughness=0.27, metallic=1.0,
        ),
        "railing": _create_pbr_mat(
            "Mat_Railing_Steel", base_color=(0.18, 0.21, 0.24, 1.0), roughness=0.34,
            metallic=0.82, specular_ior=0.55,
        ),
        "brass": _create_pbr_mat(
            "Mat_Brass", base_color=(0.7, 0.5, 0.25, 1.0), roughness=0.24, metallic=1.0,
        ),
        "gate_metal": _create_pbr_mat(
            "Mat_Gate_Metal", base_color=(0.14, 0.16, 0.18, 1.0), roughness=0.42,
            metallic=0.80, specular_ior=0.52,
        ),

        # Staircase (fixed invalid tint > 1.0 with dedicated honed grey granite texture!)
        "stair_tread": _create_pbr_mat(
            "Mat_Stair_Tread", textures.get("granite_grey"), base_color=(0.54, 0.52, 0.49, 1.0), roughness=0.3, normal_strength=0.3, specular_ior=0.45,
        ),
        "stair_riser": _create_pbr_mat(
            "Mat_Stair_Riser", textures.get("ext_stucco"),
            base_color=(0.88, 0.85, 0.80, 1.0), roughness=0.82, normal_strength=0.25,
            tint=(0.96, 0.94, 0.91, 1.0), specular_ior=0.28,
        ),

        # Furniture & Fabrics (seam-free oak/teak + soft linen weave!)
        "sofa_fabric": _create_pbr_mat(
            "Mat_Sofa_Fabric", hd("linen", "fabric_weave"), base_color=(0.66, 0.6, 0.52, 1.0), roughness=0.92, normal_strength=0.8, uv_scale=(3.0, 3.0), tint=(0.66, 0.6, 0.52, 1.0), specular_ior=0.22,
        ),
        "sofa_cushion": _create_pbr_mat(
            "Mat_Sofa_Cushion", hd("velvet", "fabric_weave"), base_color=(0.62, 0.3, 0.16, 1.0), roughness=0.92, normal_strength=0.55, uv_scale=(2.6, 2.6), tint=(0.62, 0.3, 0.16, 1.0), specular_ior=0.22,
        ),
        "wood_walnut": _create_pbr_mat(
            "Mat_Wood_Walnut", hd("walnut", "teak_wood"), base_color=(0.4, 0.26, 0.17, 1.0), roughness=0.36, normal_strength=0.35, uv_scale=(0.72, 0.72), coat=0.22, coat_roughness=0.14, specular_ior=0.45,
        ),
        "wood_oak": _create_pbr_mat(
            "Mat_Wood_Oak", hd("oak", "oak_wood"), base_color=(0.4, 0.26, 0.17, 1.0), roughness=0.44, normal_strength=0.35, uv_scale=(0.9, 0.9), coat=0.1, coat_roughness=0.14, specular_ior=0.45,
        ),
        "bed_sheet": _create_pbr_mat(
            "Mat_Bed_Sheet", hd("cotton", "fabric_weave"), base_color=(0.97, 0.955, 0.93, 1.0), roughness=0.92, normal_strength=0.35, uv_scale=(3.4, 3.4), tint=(0.97, 0.955, 0.93, 1.0), specular_ior=0.22,
        ),
        "bed_duvet": _create_pbr_mat(
            "Mat_Bed_Duvet", hd("satin", "fabric_weave"), base_color=(0.88, 0.83, 0.75, 1.0), roughness=0.6, normal_strength=0.45, uv_scale=(2.6, 2.6), tint=(0.88, 0.83, 0.75, 1.0), specular_ior=0.22,
        ),
        "bed_pillow": _create_pbr_mat(
            "Mat_Bed_Pillow", hd("cotton", "fabric_weave"), base_color=(0.985, 0.975, 0.955, 1.0), roughness=0.92, normal_strength=0.35, uv_scale=(3.4, 3.4), tint=(0.985, 0.975, 0.955, 1.0), specular_ior=0.22,
        ),
        "wardrobe": _create_pbr_mat(
            "Mat_Wardrobe", base_color=(0.8, 0.765, 0.7, 1.0), roughness=0.16, coat=0.55, coat_roughness=0.06, specular_ior=0.5,
        ),
        "cabinet_lower": _create_pbr_mat(
            "Mat_Kitchen_Cab_Lower", base_color=(0.155, 0.195, 0.172, 1.0), roughness=0.42, coat=0.12, coat_roughness=0.25, specular_ior=0.45,
        ),
        "cabinet_upper": _create_pbr_mat(
            "Mat_Kitchen_Cab_Upper", base_color=(0.86, 0.835, 0.785, 1.0), roughness=0.13, coat=0.6, coat_roughness=0.05, specular_ior=0.5,
        ),
        "countertop": _create_pbr_mat(
            "Mat_Kitchen_Countertop", hd("slab_white", "granite_dark"), base_color=(0.9, 0.89, 0.87, 1.0), roughness=0.12, normal_strength=0.1, uv_scale=(0.62, 0.62), specular_ior=0.5,
        ),
        "ceramic": _create_pbr_mat(
            "Mat_Ceramic_White", base_color=(0.91, 0.905, 0.89, 1.0), roughness=0.09, coat=0.5, coat_roughness=0.04, specular_ior=0.55,
        ),
        "tv_screen": _create_pbr_mat(
            "Mat_TV_Screen", base_color=(0.008, 0.009, 0.011, 1.0), roughness=0.09, specular_ior=0.55,
        ),
        "curtain": _create_pbr_mat(
            "Mat_Curtain", hd("linen", "fabric_weave"), base_color=(0.7, 0.62, 0.52, 1.0), roughness=0.92, normal_strength=0.6, uv_scale=(2.6, 2.6), tint=(0.7, 0.62, 0.52, 1.0), specular_ior=0.22,
        ),
        "appliance_black": _create_pbr_mat(
            "Mat_Appliance_Black", base_color=(0.07, 0.08, 0.10, 1.0), roughness=0.26,
            metallic=0.32, specular_ior=0.52,
        ),
        "pooja_accent": _create_pbr_mat(
            "Mat_Pooja_Teak", hd("teak", "teak_wood"), base_color=(0.4, 0.26, 0.17, 1.0), roughness=0.32, normal_strength=0.35, uv_scale=(0.72, 0.72), coat=0.32, coat_roughness=0.14, specular_ior=0.45, tint=(0.86, 0.7, 0.56, 1.0),
        ),
        "lamp_glow": _create_pbr_mat(
            "Mat_Lamp_Glow", base_color=(1.0, 0.9, 0.74, 1.0), roughness=0.5, emission=(1.0, 0.78, 0.5, 1.0), emission_strength=3.4,
        ),
        "wood_walnut_gloss": _create_pbr_mat(
            "Mat_Wood_Walnut_Gloss", hd("walnut", "teak_wood"), base_color=(0.34, 0.22, 0.14, 1.0), roughness=0.26, normal_strength=0.25, uv_scale=(0.72, 0.72), coat=0.55, coat_roughness=0.07, specular_ior=0.5,
        ),
        "lacquer_white": _create_pbr_mat(
            "Mat_Lacquer_White", base_color=(0.85, 0.83, 0.79, 1.0), roughness=0.14, coat=0.5, coat_roughness=0.05, specular_ior=0.5,
        ),
        "slab_white": _create_pbr_mat(
            "Mat_Slab_White", hd("slab_white", "marble_tile"), base_color=(0.9, 0.89, 0.87, 1.0), roughness=0.12, normal_strength=0.1, uv_scale=(0.62, 0.62), specular_ior=0.5,
        ),
        "table_marble": _create_pbr_mat(
            "Mat_Table_Marble", hd("slab_dark", "granite_dark"), base_color=(0.1, 0.1, 0.1, 1.0), roughness=0.12, normal_strength=0.1, uv_scale=(0.75, 0.75), specular_ior=0.5,
        ),
        "bed_throw": _create_pbr_mat(
            "Mat_Bed_Throw", hd("wool", "fabric_weave"), base_color=(0.4, 0.42, 0.34, 1.0), roughness=0.92, normal_strength=0.9, uv_scale=(2.4, 2.4), tint=(0.4, 0.42, 0.34, 1.0), specular_ior=0.22,
        ),
        "bed_sham": _create_pbr_mat(
            "Mat_Bed_Sham", hd("satin", "fabric_weave"), base_color=(0.8, 0.73, 0.63, 1.0), roughness=0.6, normal_strength=0.45, uv_scale=(2.6, 2.6), tint=(0.8, 0.73, 0.63, 1.0), specular_ior=0.22,
        ),
        "headboard_fabric": _create_pbr_mat(
            "Mat_Headboard_Velvet", hd("velvet", "fabric_weave"), base_color=(0.36, 0.4, 0.32, 1.0), roughness=0.8, normal_strength=0.5, uv_scale=(2.2, 2.2), tint=(0.36, 0.4, 0.32, 1.0), specular_ior=0.3,
        ),
        "headboard_linen": _create_pbr_mat(
            "Mat_Headboard_Linen", hd("linen", "fabric_weave"), base_color=(0.7, 0.6, 0.49, 1.0), roughness=0.92, normal_strength=0.8, uv_scale=(3.0, 3.0), tint=(0.7, 0.6, 0.49, 1.0), specular_ior=0.22,
        ),
        "fabric_sage": _create_pbr_mat(
            "Mat_Fabric_Sage", hd("linen", "fabric_weave"), base_color=(0.42, 0.46, 0.37, 1.0), roughness=0.92, normal_strength=0.6, uv_scale=(3.0, 3.0), tint=(0.42, 0.46, 0.37, 1.0), specular_ior=0.22,
        ),
        "cushion_rust": _create_pbr_mat(
            "Mat_Cushion_Rust", hd("velvet", "fabric_weave"), base_color=(0.6, 0.27, 0.13, 1.0), roughness=0.8, normal_strength=0.5, uv_scale=(2.4, 2.4), tint=(0.6, 0.27, 0.13, 1.0), specular_ior=0.3,
        ),
        "cushion_cream": _create_pbr_mat(
            "Mat_Cushion_Cream", hd("linen", "fabric_weave"), base_color=(0.92, 0.87, 0.78, 1.0), roughness=0.92, normal_strength=0.9, uv_scale=(3.4, 3.4), tint=(0.92, 0.87, 0.78, 1.0), specular_ior=0.22,
        ),
        "cushion_pattern": _create_pbr_mat(
            "Mat_Cushion_Pattern", hd("wool", "fabric_weave"), base_color=(0.62, 0.52, 0.36, 1.0), roughness=0.92, normal_strength=1.0, uv_scale=(1.7, 1.7), tint=(0.62, 0.52, 0.36, 1.0), specular_ior=0.22,
        ),
        "dining_fabric": _create_pbr_mat(
            "Mat_Dining_Fabric", hd("linen", "fabric_weave"), base_color=(0.78, 0.71, 0.61, 1.0), roughness=0.92, normal_strength=0.8, uv_scale=(3.4, 3.4), tint=(0.78, 0.71, 0.61, 1.0), specular_ior=0.22,
        ),
        "seam_dark": _create_pbr_mat(
            "Mat_Seam", hd("linen", "fabric_weave"), base_color=(0.44, 0.39, 0.33, 1.0), roughness=0.92, normal_strength=0.5, uv_scale=(3.4, 3.4), tint=(0.44, 0.39, 0.33, 1.0), specular_ior=0.22,
        ),
        "leather_tan": _create_pbr_mat(
            "Mat_Leather_Tan", hd("leather", "fabric_weave"), base_color=(0.6, 0.34, 0.19, 1.0), roughness=0.46, normal_strength=0.8, uv_scale=(1.8, 1.8), tint=(0.6, 0.34, 0.19, 1.0), specular_ior=0.42,
        ),
        "rug": _create_pbr_mat(
            "Mat_Rug", hd("rug", "fabric_weave"), base_color=(0.9, 0.84, 0.74, 1.0), roughness=0.97, normal_strength=1.0, uv_scale=(1.7, 1.7), tint=(0.9, 0.84, 0.74, 1.0), specular_ior=0.1,
        ),
        **{f"art_{i}": _create_pbr_mat(
            f"Mat_Art_Print_{i}", textures.get(f"hd_art_{i}"), base_color=(0.75, 0.66, 0.55, 1.0), roughness=0.55, specular_ior=0.3,
        ) for i in range(3)},
        "rug_border": _create_pbr_mat(
            "Mat_Rug_Border", hd("wool", "fabric_weave"), base_color=(0.46, 0.4, 0.32, 1.0), roughness=0.95, normal_strength=1.0, uv_scale=(2.2, 2.2), tint=(0.46, 0.4, 0.32, 1.0), specular_ior=0.1,
        ),
        "curtain_sheer": _create_pbr_mat(
            "Mat_Curtain_Sheer", base_color=(0.98, 0.965, 0.93, 1.0), roughness=0.95, alpha=0.42, specular_ior=0.1,
        ),
        "lamp_shade": _create_pbr_mat(
            "Mat_Lamp_Shade", base_color=(0.93, 0.84, 0.68, 1.0), roughness=0.9, specular_ior=0.1, emission=(1.0, 0.7, 0.4, 1.0), emission_strength=0.75,
        ),
        "ceramic_sage": _create_pbr_mat(
            "Mat_Ceramic_Sage", base_color=(0.33, 0.37, 0.3, 1.0), roughness=0.24, coat=0.3, coat_roughness=0.1,
        ),
        "pendant_shell": _create_pbr_mat(
            "Mat_Pendant_Shell", base_color=(0.045, 0.043, 0.04, 1.0), roughness=0.42, metallic=0.4,
        ),
        "glassware": _create_pbr_mat(
            "Mat_Glassware_Glass", base_color=(0.95, 0.97, 0.97, 1.0), roughness=0.03, alpha=0.22, specular_ior=0.6,
        ),
        "hob_glass": _create_pbr_mat(
            "Mat_Black_Gloss", base_color=(0.012, 0.012, 0.013, 1.0), roughness=0.06, specular_ior=0.55,
        ),
        "oven_glass": _create_pbr_mat(
            "Mat_Smoked_Gloss", base_color=(0.03, 0.027, 0.025, 1.0), roughness=0.07, specular_ior=0.55,
        ),
        "oven_display": _create_pbr_mat(
            "Mat_Display_Glow", base_color=(0.6, 0.85, 1.0, 1.0), roughness=0.4, emission=(0.55, 0.8, 1.0, 1.0), emission_strength=1.2,
        ),
        "cast_iron": _create_pbr_mat(
            "Mat_Cast_Iron", base_color=(0.03, 0.03, 0.03, 1.0), roughness=0.62, metallic=0.3,
        ),
        "appliance_grey": _create_pbr_mat(
            "Mat_Appliance_Grey", base_color=(0.36, 0.37, 0.38, 1.0), roughness=0.34, metallic=0.7,
        ),
        "shower_base": _create_pbr_mat(
            "Mat_Shower_Base", hd("bath_slab", "bath_tile"), base_color=(0.5, 0.48, 0.45, 1.0), roughness=0.4, normal_strength=0.5, tint=(0.62, 0.6, 0.58, 1.0),
        ),
        "fruit_orange": _create_pbr_mat(
            "Mat_Fruit_Orange", base_color=(0.8, 0.33, 0.05, 1.0), roughness=0.42,
        ),
        "fruit_green": _create_pbr_mat(
            "Mat_Fruit_Green", base_color=(0.36, 0.48, 0.1, 1.0), roughness=0.36,
        ),
        "tv_halo": _create_pbr_mat(
            "Mat_TV_Halo_Glow", base_color=(1.0, 0.86, 0.68, 1.0), roughness=0.6, emission=(1.0, 0.74, 0.46, 1.0), emission_strength=2.4,
        ),
        "jali_glow": _create_pbr_mat(
            "Mat_Jali_Glow", base_color=(1.0, 0.86, 0.62, 1.0), roughness=0.6, emission=(1.0, 0.7, 0.36, 1.0), emission_strength=1.5,
        ),
        "skirting_int": _create_pbr_mat(
            "Mat_Skirting_Lacquer", base_color=(0.86, 0.84, 0.8, 1.0), roughness=0.28, coat=0.2, coat_roughness=0.15,
        ),
        "ceiling_trim": _create_pbr_mat(
            "Mat_Ceiling_Trim", base_color=(0.93, 0.92, 0.89, 1.0), roughness=0.55, specular_ior=0.3,
        ),
        "water_tank": _create_pbr_mat(
            "Mat_Water_Tank", base_color=(0.12, 0.14, 0.17, 1.0), roughness=0.52,
            specular_ior=0.35,
        ),
        "car_body": _create_pbr_mat(
            "Mat_Car_Body", base_color=(0.24, 0.31, 0.39, 1.0), roughness=0.22,
            metallic=0.72, coat=0.82, coat_roughness=0.08,
        ),
        "car_glass": _create_pbr_mat(
            "Mat_Car_Glass", base_color=(0.08, 0.13, 0.18, 1.0), roughness=0.06,
            metallic=0.16, coat=0.90, coat_roughness=0.05,
        ),
        "car_wheel": _create_pbr_mat(
            "Mat_Car_Wheel", base_color=(0.09, 0.09, 0.10, 1.0), roughness=0.86,
            specular_ior=0.25,
        ),
        "bark": _create_pbr_mat(
            "Mat_Bark", textures.get("bark_wood"),
            base_color=(0.30, 0.22, 0.16, 1.0), roughness=0.94, normal_strength=0.85,
            specular_ior=0.20,
        ),
        "foliage_dark": _create_pbr_mat(
            "Mat_Foliage_Dark", base_color=(0.055, 0.125, 0.045, 1.0), roughness=0.82,
            specular_ior=0.28,
        ),
        "foliage_light": _create_pbr_mat(
            "Mat_Foliage_Light", base_color=(0.125, 0.235, 0.075, 1.0), roughness=0.82,
            specular_ior=0.28,
        ),
        "planter_box": _create_pbr_mat(
            "Mat_Planter", textures.get("granite_grey"),
            base_color=(0.56, 0.54, 0.50, 1.0), roughness=0.86, normal_strength=0.35,
            tint=(0.82, 0.80, 0.76, 1.0), specular_ior=0.26,
        ),
    }
    return mats


def floor_mat_for_room(room_type: str, mats: dict):
    if room_type in ("master_bedroom", "other_bedroom"):
        return mats["floor_bedroom"]
    if room_type in ("attached_bath", "common_bath"):
        return mats["floor_bath"]
    if room_type in ("kitchen", "utility"):
        return mats["floor_kitchen"]
    if room_type == "open_terrace":
        return mats["floor_terrace"]
    if room_type == "pooja":
        return mats["floor_pooja"]
    return mats["floor_living"]


def tile_span_for_room(room_type: str) -> float:
    """Large realistic architectural slab/plank repeats per texture sheet (in metres)."""
    if room_type in ("master_bedroom", "other_bedroom"):
        return 1.9
    if room_type in ("attached_bath", "common_bath"):
        return 1.2
    if room_type in ("kitchen", "utility"):
        return 1.6
    if room_type == "open_terrace":
        return 1.8
    return 2.4
