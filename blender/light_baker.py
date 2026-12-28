"""
light_baker.py — path-traced global illumination, stored per vertex.

Cycles computes the light arriving at every vertex of the finished house twice:
  day   — sky, sunlight bounced off surfaces and daylight entering through each window
  lamps — cove strips, downlights, bedside / pendant lamps, TV and cabinet LEDs
The browser only has to read the result, so soft shadows, bounce light and contact
shadows cost nothing at run time. The sun's direct beam is left out: the viewer draws it live.

COLOR_0 layout (linear): R = sqrt(day / RANGE), G = sqrt(lamps / RANGE), B = 0.5 + day warmth / 2.4
"""

import math
import re
import time

import bpy
import numpy as np
from mathutils import Vector
from mathutils.kdtree import KDTree

from furniture_assets import g2b

RANGE = 4.0
SUN_ENERGY, SUN_COLOR = 2.7, (1.0, 0.87, 0.69)   # linear value of the viewer's sun colour
SKY = (0.52, 0.66, 0.86)
WINDOW_RADIANCE = (6.2, 6.3, 6.4)
SEE_THROUGH = re.compile(r"glass|sheer|foliage|leaf|leaves|mirror", re.I)
MOVING_RE = re.compile(r"^(fan_rotor_|door_pivot_|win_sash_|rm_door_pivot_|rm_win_sash_)")
NO_BAKE = re.compile(r"glass|glow|mirror", re.I)
# How strongly each lamp material lights the room (its look in the viewer is set separately).
LAMP_POWER = {"Mat_Lamp_Glow": 330.0, "Mat_Cove_Glow": 40.0, "Mat_TV_Halo_Glow": 14.0, "Mat_Jali_Glow": 4.0, "Mat_Lamp_Shade": 6.5, "Mat_Display_Glow": 1.5}
LAMP_COLOR = (1.0, 0.76, 0.50)


def bakeable(obj):
    m = obj.data.materials[0].name if obj.data.materials else ""
    return obj.type == "MESH" and not NO_BAKE.search(m)


_albedo_cache = {}


def _albedo(mat):
    if mat.name in _albedo_cache:
        return _albedo_cache[mat.name]
    bsdf = next((n for n in mat.node_tree.nodes if n.type == "BSDF_PRINCIPLED"), None)
    col = np.array([0.6, 0.6, 0.6])
    if bsdf:
        sock = bsdf.inputs["Base Color"]
        col = np.array(sock.default_value[:3])
        if sock.is_linked:
            node, tint = sock.links[0].from_node, np.ones(3)
            if node.type == "MIX":
                tint = np.array(node.inputs[7].default_value[:3])
                node = node.inputs[6].links[0].from_node if node.inputs[6].is_linked else node
            if node.type == "TEX_IMAGE" and node.image:
                im = node.image
                px = np.empty(im.size[0] * im.size[1] * im.channels, np.float32)
                im.pixels.foreach_get(px)
                srgb = px.reshape(-1, im.channels)[::97, :3]
                col = np.mean(np.where(srgb <= 0.04045, srgb / 12.92, ((srgb + 0.055) / 1.055) ** 2.4), axis=0) * tint
    col = np.clip(col, 0.02, 0.86)
    _albedo_cache[mat.name] = col
    return col


def _world(obj):
    me = obj.data
    n = len(me.vertices)
    co = np.empty(n * 3, np.float32)
    me.vertices.foreach_get("co", co)
    m = np.array(obj.matrix_world, np.float64)
    return co.reshape(-1, 3) @ m[:3, :3].T + m[:3, 3], m[:3, :3]


class _Points:
    """Unique (vertex, normal) samples of one object, with the loop -> sample mapping."""

    def __init__(self, obj):
        me = obj.data
        L = len(me.loops)
        co, rot = _world(obj)
        vi = np.empty(L, np.int32)
        me.loops.foreach_get("vertex_index", vi)
        nr = np.empty(L * 3, np.float32)
        me.corner_normals.foreach_get("vector", nr)
        nr = nr.reshape(-1, 3) @ np.linalg.inv(rot)
        nr /= np.maximum(np.linalg.norm(nr, axis=1, keepdims=True), 1e-9)
        F = len(me.polygons)
        ltot = np.empty(F, np.int32)
        me.polygons.foreach_get("loop_total", ltot)
        ctr = np.empty(F * 3, np.float32)
        me.polygons.foreach_get("center", ctr)
        m = np.array(obj.matrix_world, np.float64)
        ctr = ctr.reshape(-1, 3) @ m[:3, :3].T + m[:3, 3]
        fi = np.repeat(np.arange(F), ltot)
        q = np.round(nr * 3).astype(np.int64) + 4
        key = vi.astype(np.int64) * 1000 + q[:, 0] * 100 + q[:, 1] * 10 + q[:, 2]
        _, first, self.loop_to_pt = np.unique(key, return_index=True, return_inverse=True)
        self.P, self.N = co[vi[first]], nr[first]
        # Nudge samples off edges so they do not start inside a neighbouring solid.
        d = ctr[fi[first]] - self.P
        ln = np.maximum(np.linalg.norm(d, axis=1, keepdims=True), 1e-6)
        step = d * (np.minimum(0.02, ln * 0.3) / ln)
        # On upright and level faces step in along both edges, or a long low face never leaves its corner.
        flat = np.abs(self.N).max(1) > 0.999
        step[flat] = np.sign(d[flat]) * np.minimum(0.025, np.abs(d[flat]) * 0.3)
        self.S = self.P + step + self.N * 0.004
        # Neighbours along face edges, used for gentle noise removal.
        start = np.empty(F, np.int32)
        me.polygons.foreach_get("loop_start", start)
        nxt = np.arange(L) + 1
        nxt[start + ltot - 1] = start
        a, b = self.loop_to_pt, self.loop_to_pt[nxt]
        ok = (self.N[a] * self.N[b]).sum(1) > 0.85
        self.edges = np.stack([a[ok], b[ok]], 1)


def _mesh(name, verts, tris):
    me = bpy.data.meshes.new(name)
    n, t = len(verts), len(tris)
    me.vertices.add(n)
    me.vertices.foreach_set("co", np.asarray(verts, np.float32).ravel())
    me.loops.add(t * 3)
    me.loops.foreach_set("vertex_index", np.asarray(tris, np.int32).ravel())
    me.polygons.add(t)
    me.polygons.foreach_set("loop_start", np.arange(t, dtype=np.int32) * 3)
    me.update(calc_edges=True)
    ob = bpy.data.objects.new(name, me)
    bpy.context.scene.collection.objects.link(ob)
    return ob


def _simple_material(name, color, kind="diffuse", strength=1.0):
    mat = bpy.data.materials.new(name)
    mat.use_nodes = True
    nt = mat.node_tree
    nt.nodes.clear()
    out = nt.nodes.new("ShaderNodeOutputMaterial")
    if kind == "emit":
        sh = nt.nodes.new("ShaderNodeEmission")
        sh.inputs["Strength"].default_value = strength
    else:
        sh = nt.nodes.new("ShaderNodeBsdfDiffuse")
    sh.inputs["Color"].default_value = (*[float(c) for c in color], 1.0)
    nt.links.new(sh.outputs[0], out.inputs["Surface"])
    return mat, sh


def _occluder(objs, dynamic):
    """The whole house as one matte mesh; doors stand open so light flows between rooms."""
    V, T, M, mats, lamps, base = [], [], [], {}, [], 0
    for o in objs:
        name = o.data.materials[0].name if o.data.materials else ""
        p = o.parent
        if SEE_THROUGH.search(name) or (p and (p.name in dynamic or MOVING_RE.match(p.name))):
            continue
        me = o.data
        me.calc_loop_triangles()
        t = np.empty(len(me.loop_triangles) * 3, np.int32)
        me.loop_triangles.foreach_get("vertices", t)
        if name not in mats:
            if name in LAMP_POWER:
                mat, sh = _simple_material("BK_" + name, LAMP_COLOR, "emit", 0.0)
                lamps.append((sh, LAMP_POWER[name]))
            else:
                mat, _ = _simple_material("BK_" + name, _albedo(o.data.materials[0]) if name else (0.6,) * 3)
            mats[name] = (len(mats), mat)
        co, _ = _world(o)
        V.append(co)
        T.append(t.reshape(-1, 3) + base)
        M.append(np.full(len(t) // 3, mats[name][0], np.int32))
        base += len(co)
    ob = _mesh("BK_occluder", np.concatenate(V), np.concatenate(T))
    for _, mat in mats.values():
        ob.data.materials.append(mat)
    ob.data.polygons.foreach_set("material_index", np.concatenate(M))
    return ob, lamps


def _window_lights(scene_data):
    """A soft panel of daylight just inside every window, facing into the room."""
    out = []
    for fl in scene_data["floors"]:
        parts = [p["bounds"] for r in fl["rooms"] if r.get("hasCeiling", True) and r["type"] != "open_terrace" for p in r["parts"]]
        for w in fl["walls"]:
            if w.get("isParapet"):
                continue
            is_h, b = w["orientation"] == "h", w["bounds"]
            thick = b["dM"] if is_h else b["wM"]
            for op in w.get("openings") or []:
                if op.get("kind") not in ("window", "ventilator"):
                    continue
                cx, cz = float(op["cxM"]), float(op["czM"])
                sides = []
                for s in (-1, 1):
                    x, z = (cx, cz + s * (thick / 2 + 0.25)) if is_h else (cx + s * (thick / 2 + 0.25), cz)
                    if any(p["minXM"] <= x <= p["maxXM"] and p["minZM"] <= z <= p["maxZM"] for p in parts):
                        sides.append(s)
                if len(sides) != 1:
                    continue
                s, wd, h = sides[0], float(op["widthM"]) * 0.92, float(op["heightM"]) * 0.92
                y = fl["baseElevM"] + float(op.get("sillM", 0)) + float(op["heightM"]) / 2
                off = s * (thick / 2 - 0.02)
                ld = bpy.data.lights.new("BK_win", "AREA")
                ld.shape, ld.size, ld.size_y = "RECTANGLE", wd, h
                ld.color = WINDOW_RADIANCE
                ld.energy = math.pi * wd * h * (1.6 if op["kind"] == "ventilator" else 1.0)
                ob = bpy.data.objects.new("BK_win", ld)
                ob.location = g2b(cx, y, cz + off) if is_h else g2b(cx + off, y, cz)
                d = Vector(g2b(0, 0, s) if is_h else g2b(s, 0, 0))
                ob.rotation_euler = d.to_track_quat("-Z", "Z").to_euler()
                bpy.context.scene.collection.objects.link(ob)
                out.append(ob)
    return out


def sun_direction(facing):
    f = {"north": (0, -1), "east": (1, 0), "west": (-1, 0)}.get(facing, (0, 1))
    r = (f[1], -f[0])  # up x front, exactly as the viewer aims its sun
    return Vector(g2b(f[0] * 0.68 + r[0] * 0.82, 1.12, f[1] * 0.68 + r[1] * 0.82)).normalized()


def _run_bake(target, samples):
    sc = bpy.context.scene
    sc.cycles.samples = samples
    layer = target.data.color_attributes["L"]
    bpy.ops.object.bake(type="DIFFUSE", pass_filter={"DIRECT", "INDIRECT"}, target="VERTEX_COLORS")
    v = np.empty(len(layer.data) * 4, np.float32)
    layer.data.foreach_get("color", v)
    return v.reshape(-1, 3, 4)[:, :, :3].mean(axis=1)


class LightSolution:
    """Light at every sample point, with fast lookup for the separate room models."""

    def __init__(self, P, N, light):
        self.P, self.N, self.light = P, N, light
        self.keys, first = np.unique(self._key(P, N), return_index=True)
        self.first = first
        self.kd = None

    @staticmethod
    def _key(P, N):
        q = np.round(P / 0.012).astype(np.int64) + 8000
        n = np.round(N * 1.4).astype(np.int64) + 2
        return ((q[:, 0] * 16000 + q[:, 1]) * 16000 + q[:, 2]) * 125 + n[:, 0] * 25 + n[:, 1] * 5 + n[:, 2]

    def lookup(self, P, N):
        k = self._key(P, N)
        i = np.minimum(np.searchsorted(self.keys, k), len(self.keys) - 1)
        out = self.light[self.first[i]].copy()
        miss = np.nonzero(self.keys[i] != k)[0]
        if len(miss):
            if self.kd is None:
                self.kd = KDTree(len(self.P))
                for j, p in enumerate(self.P.tolist()):
                    self.kd.insert(p, j)
                self.kd.balance()
            for m in miss:
                n, best = self.N[0], None
                for _, j, d in self.kd.find_n(P[m].tolist(), 6):
                    if best is None:
                        best = j
                    if float(self.N[j] @ N[m]) > 0.7:
                        best = j
                        break
                out[m] = self.light[best]
        return out


def _smooth(light, P, edges, valid, radius=0.13, most=26):
    """Fill samples buried in other solids, cut stray bright ones, then diffuse the render noise.

    Finely meshed shapes get more passes, so noise is spread over a similar real distance everywhere.
    """
    n = len(light)
    a, b = np.concatenate([edges, edges[:, ::-1]]).T
    length = np.linalg.norm(P[a] - P[b], axis=1)
    keep = length > 1e-5
    a, b, length = a[keep], b[keep], length[keep]
    cnt = np.bincount(a, minlength=n)
    has = cnt > 0
    mean_len = np.where(has, np.bincount(a, length, n) / np.maximum(cnt, 1), 1.0)

    def around(w=None):
        w = np.ones(len(b)) if w is None else w[b]
        tot = np.bincount(a, w, n)
        acc = np.stack([np.bincount(a, light[b, c] * w, n) for c in range(light.shape[1])], 1)
        return acc / np.maximum(tot, 1e-9)[:, None], tot

    for _ in range(12):
        acc, tot = around(valid.astype(float))
        fill = ~valid & (tot > 0)
        if not fill.any():
            break
        light[fill] = acc[fill]
        valid = valid | fill
    acc, _ = around()
    light[has] = np.minimum(light[has], acc[has] * 1.8 + 0.03)
    passes = np.clip((radius / mean_len) ** 2 * 1.5, 5, most).astype(int)
    for i in range(most):
        on = has & (passes > i)
        # Only the still-active points (and their edges) take part, so late passes are cheap.
        e = on[a]
        a, b = a[e], b[e]
        cnt_i = np.bincount(a, minlength=n)
        acc = np.stack([np.bincount(a, light[b, c], n) for c in range(light.shape[1])], 1)
        light[on] = light[on] * 0.4 + acc[on] / cnt_i[on, None] * 0.6
    return light


def _weld(P, N):
    """One label per place: walls are built in pieces, and light must run on across their joints."""
    nq = np.round(N * 2).astype(np.int64) + 2
    label = np.arange(len(P))
    groups = []
    for shift in (0.0, 0.5):  # two offset grids, so no pair is split by a cell border
        q = np.floor(P / 0.005 + shift).astype(np.int64) + 20000
        key = ((q[:, 0] * 40000 + q[:, 1]) * 40000 + q[:, 2]) * 125 + nq[:, 0] * 25 + nq[:, 1] * 5 + nq[:, 2]
        groups.append(np.unique(key, return_inverse=True)[1])
    for _ in range(2):
        for g in groups:
            low = np.full(g.max() + 1, len(P))
            np.minimum.at(low, g, label)
            label = low[g]
    return np.unique(label, return_inverse=True)[1]


def _smooth_welded(light, P, N, edges, valid):
    at = _weld(P, N)
    n = at.max() + 1
    w = np.bincount(at, valid.astype(float), n)
    div = np.maximum(w, 1.0)[:, None]
    mean = np.stack([np.bincount(at, light[:, c] * valid, n) for c in range(light.shape[1])], 1) / div
    place = np.stack([np.bincount(at, P[:, c], n) for c in range(3)], 1) / np.bincount(at, minlength=n)[:, None]
    e = np.sort(at[edges], 1)
    e = np.unique(e[e[:, 0] != e[:, 1]], axis=0)
    return _smooth(mean, place, e, w > 0)[at]


def _write(obj, pts, enc):
    me = obj.data
    layer = me.color_attributes.new(name="Light", type="FLOAT_COLOR", domain="CORNER")
    cols = np.ones((len(me.loops), 4), np.float32)
    cols[:, :3] = enc[pts.loop_to_pt]
    layer.data.foreach_set("color", cols.ravel())
    me.color_attributes.active_color = layer
    me.color_attributes.render_color_index = me.color_attributes.active_color_index


def bake_house(scene_data, dynamic_names=(), day_samples=9, lamp_samples=14):
    t0 = time.time()
    dynamic = set(dynamic_names)
    objs = [o for o in bpy.context.scene.objects if o.type == "MESH" and o.data.polygons]
    todo = [(o, _Points(o)) for o in objs if bakeable(o)]
    P = np.concatenate([p.P for _, p in todo])
    N = np.concatenate([p.N for _, p in todo])
    Sp = np.concatenate([p.S for _, p in todo])
    # Dense shapes (cushions, vases) share one sample per 7 cm: light changes slowly across them.
    q, nq = np.round(P / 0.07).astype(np.int64) + 2000, np.round(N * 2).astype(np.int64) + 2
    cell = ((q[:, 0] * 4000 + q[:, 1]) * 4000 + q[:, 2]) * 125 + nq[:, 0] * 25 + nq[:, 1] * 5 + nq[:, 2]
    # Never across objects: a thin tile must not borrow the light of the covered slab right under it.
    cell = cell * 4096 + np.repeat(np.arange(len(todo)), [len(p.P) for _, p in todo])
    _, pick, share = np.unique(cell, return_index=True, return_inverse=True)
    allP, allN, P, N, Sp = P, N, P[pick], N[pick], Sp[pick]
    count = len(P)

    # One 2 mm triangle per sample; nothing else in the scene can see it.
    ref = np.where(np.abs(N[:, 2:3]) < 0.9, np.array([[0.0, 0.0, 1.0]]), np.array([[1.0, 0.0, 0.0]]))
    t = np.cross(ref, N)
    t /= np.linalg.norm(t, axis=1, keepdims=True)
    b = np.cross(N, t)
    tri = np.stack([Sp + t * 0.002, Sp - t * 0.001 + b * 0.0017, Sp - t * 0.001 - b * 0.0017], 1)
    hidden = [o for o in bpy.context.scene.objects]
    occ, lamps = _occluder(objs, dynamic)
    target = _mesh("BK_target", tri.reshape(-1, 3), np.arange(count * 3).reshape(-1, 3))
    target.data.materials.append(_simple_material("BK_white", (0.8, 0.8, 0.8))[0])
    target.data.color_attributes.new("L", "FLOAT_COLOR", "CORNER")
    target.data.color_attributes.active_color_index = 0
    for f in ("visible_diffuse", "visible_glossy", "visible_shadow", "visible_transmission", "visible_volume_scatter", "visible_camera"):
        setattr(target, f, False)
    for o in hidden:
        o.hide_render = True

    sc = bpy.context.scene
    world = bpy.data.worlds.new("BK_world")
    world.use_nodes = True
    bg = world.node_tree.nodes["Background"]
    bg.inputs[0].default_value = (*SKY, 1.0)
    old_world, sc.world = sc.world, world
    sun_l = bpy.data.lights.new("BK_sun", "SUN")
    sun_l.energy, sun_l.color, sun_l.angle = SUN_ENERGY, SUN_COLOR, 0.02
    sun = bpy.data.objects.new("BK_sun", sun_l)
    sun.rotation_euler = (-sun_direction(scene_data["facing"])).to_track_quat("-Z", "Y").to_euler()
    sc.collection.objects.link(sun)
    lit = bpy.data.collections.new("BK_sunlit")
    lit.objects.link(occ)
    sun.light_linking.receiver_collection = lit  # only bounced sun reaches the samples
    windows = _window_lights(scene_data)

    engine = sc.render.engine
    sc.render.engine = "CYCLES"
    sc.cycles.device = "CPU"
    sc.cycles.max_bounces = 4
    sc.cycles.diffuse_bounces = 4
    sc.cycles.sample_clamp_indirect = 1.5
    sc.cycles.use_denoising = False
    sc.render.bake.margin = 0
    bpy.ops.object.select_all(action="DESELECT")
    target.select_set(True)
    bpy.context.view_layer.objects.active = target
    print(f"BAKE_SETUP:{count} of {len(allP)} points {time.time() - t0:.1f}s", flush=True)
    day = _run_bake(target, day_samples)
    t1 = time.time()
    print(f"BAKE_DAY:{t1 - t0:.1f}s", flush=True)
    bg.inputs[1].default_value = 0.0
    sun.hide_render = True
    for w in windows:
        w.hide_render = True
    for sh, power in lamps:
        sh.inputs["Strength"].default_value = power
    lamp = _run_bake(target, lamp_samples)
    print(f"BAKE_LAMPS:{time.time() - t1:.1f}s", flush=True)

    light = np.concatenate([day, lamp @ np.array([[0.3], [0.5], [0.2]])], 1).astype(np.float64)[share]
    offs = np.cumsum([0] + [len(p.P) for _, p in todo])
    edges = np.concatenate([p.edges + o for (_, p), o in zip(todo, offs)])
    light = _smooth_welded(light, allP, allN, edges, light.sum(1) > 1e-5)
    lum = light[:, :3] @ np.array([0.2126, 0.7152, 0.0722])
    warm = (light[:, 0] - light[:, 2]) / np.maximum(lum * 2.0, 1e-4)
    enc = np.stack([np.sqrt(np.clip(lum / RANGE, 0, 1)), np.sqrt(np.clip(light[:, 3] / RANGE, 0, 1)), np.clip(0.5 + warm / 2.4, 0, 1)], 1).astype(np.float32)
    for (o, p), k in zip(todo, offs):
        _write(o, p, enc[k:k + len(p.P)])

    sc.render.engine, sc.world = engine, old_world
    bpy.data.batch_remove([occ.data, target.data])
    bpy.data.batch_remove([sun_l] + [w.data for w in windows])
    bpy.data.batch_remove([m for m in bpy.data.materials if m.name.startswith("BK_")])
    bpy.data.batch_remove([lit, world])
    for o in hidden:
        o.hide_render = False
    print(f"BAKE_DONE:{time.time() - t0:.1f}s", flush=True)
    return LightSolution(allP, allN, enc)


def apply_solution(solution, offset):
    """Light a separately built room from the finished house (offset = the room's place in it)."""
    off = np.array(offset, np.float64)
    for o in list(bpy.context.scene.objects):
        if o.type == "MESH" and o.data.polygons and bakeable(o):
            p = _Points(o)
            _write(o, p, solution.lookup(p.P + off, p.N))
