/* eslint-disable */
// Written by scripts/house_to_web.py from the scripts in blender/. Do not edit: change those and run it again.
// source 6512a2c9bc613fb0

import {
  $TAU,
  $add,
  $all,
  $and,
  $any,
  $copysign,
  $dict,
  $enumerate,
  $eq,
  $extend,
  $fix,
  $float,
  $get,
  $iadd,
  $in,
  $int,
  $it,
  $ix,
  $len,
  $list,
  $map,
  $max,
  $min,
  $mod,
  $next,
  $or,
  $ord,
  $range,
  $rep,
  $reversed,
  $round,
  $set,
  $setdefault,
  $slice,
  $sort,
  $sorted,
  $str,
  $sum,
  $t,
  $tuple,
  $union,
  $values,
  $vec,
  $zip,
} from './pythonLike.js';
import {
  _finish as sh$_finish,
  mesh_from_arrays as sh$mesh_from_arrays,
  box as sh$box,
  loft as sh$loft,
  tube as sh$tube,
  soft as sh$soft,
  bedding as sh$bedding,
  curtain as sh$curtain,
  decor as sh$decor,
  build_leaf_cloud as fo$build_leaf_cloud,
  make_beveled_box as fa$make_beveled_box,
  make_cylinder as fa$make_cylinder,
  _make_tapered_cyl as fa$_make_tapered_cyl,
  make_uv_sphere as fa$make_uv_sphere,
  make_empty_group as fa$make_empty_group,
  _create_pbr_mat as ml$_create_pbr_mat,
  get_or_make_collection as ab$get_or_make_collection,
  make_uv_box as ab$make_uv_box,
  make_inclined_slab as ab$make_inclined_slab,
  _add_rail_bar as ab$_add_rail_bar,
} from './parts.js';

// ---- blender/shapes.py ------------------------------------------------------
function sh$lathe(name, profile, mat, col, parent, loc = [0, 0, 0], segs = 20, scale = [1, 1], rot = null, cap_top = false, cap_bottom = true) {
  let rings;
  rings = (() => { const $r = []; const $s1 = profile; for (const [r, z] of $it($s1)) { $r.push((() => { const $r = []; const $s2 = $range(segs); for (const i of $it($s2)) { $r.push([((Math.max(r, 0.0001) * Math.cos(((i * $TAU) / segs))) * scale[0]), ((Math.max(r, 0.0001) * Math.sin(((i * $TAU) / segs))) * scale[1]), z]); } return $r; })()); } return $r; })();
  return sh$loft(name, rings, mat, col, parent, loc, cap_bottom, cap_top, true, rot);
}

function sh$oval(rx, ry, z, n = 28, power = 2.0, cx = 0.0, cy = 0.0) {
  let a, c, i, out, s;
  out = [];
  for (i of $it($range(n))) {
    a = ((i * $TAU) / n);
    [c, s] = [Math.cos(a), Math.sin(a)];
    out.push([(cx + (rx * $copysign((Math.abs(c) ** (2 / power)), c))), (cy + (ry * $copysign((Math.abs(s) ** (2 / power)), s))), z]);
  }
  return out;
}

function sh$slab(name, w, d, t, loc, mat, col, parent, power = 9.0, edge = 0.006, n = 44) {
  let e, rings;
  e = Math.min(edge, (t * 0.45));
  rings = [sh$oval(((w / 2) - e), ((d / 2) - e), ((-t) / 2), n, power), sh$oval((w / 2), (d / 2), (((-t) / 2) + e), n, power), sh$oval((w / 2), (d / 2), ((t / 2) - e), n, power), sh$oval(((w / 2) - e), ((d / 2) - e), (t / 2), n, power)];
  return sh$loft(name, rings, mat, col, parent, loc);
}

function sh$arc(centre, radius, a0, a1, steps, plane = 'yz') {
  let a, c, i, out, s;
  out = [];
  for (i of $it($range((steps + 1)))) {
    a = (a0 + (((a1 - a0) * i) / steps));
    [c, s] = [(radius * Math.cos(a)), (radius * Math.sin(a))];
    out.push($ix(({ yz: [centre[0], $add(centre[1], c), $add(centre[2], s)], xz: [$add(centre[0], c), centre[1], $add(centre[2], s)], xy: [$add(centre[0], c), $add(centre[1], s), centre[2]] }), plane));
  }
  return out;
}

// ---- blender/foliage.py -----------------------------------------------------
// ---- blender/furniture_assets.py --------------------------------------------
function fa$g2b(x, y_up, z_south) {
  return [x, (-z_south), y_up];
}

function fa$_facing_yaw_blender(facing, default_side = 'north') {
  let dir_map, opp;
  dir_map = ({ south: 0.0, east: (Math.PI / 2), north: Math.PI, west: ((-Math.PI) / 2) });
  if (($in(facing, dir_map))) {
    return $ix(dir_map, facing);
  }
  opp = ({ north: 'south', south: 'north', east: 'west', west: 'east' });
  return $get(dir_map, $get(opp, default_side, 'north'), 0.0);
}

function fa$_local_dims_for_rot(w_m, d_m, rot_z) {
  if ((Math.abs(Math.sin(rot_z)) > 0.7)) {
    return [d_m, w_m];
  }
  return [w_m, d_m];
}

const fa$_BUILDERS = ({ sofa: 'sofa', wardrobe: 'wardrobe', coffee_table: 'coffee_table', side_table: 'side_table', dining_table: 'dining', sink: 'sink', fridge: 'fridge', wc: 'wc', washbasin: 'washbasin', basin: 'washbasin', shower: 'shower', pooja_altar: 'pooja_altar', altar: 'pooja_altar', washing_machine: 'washing_machine', washer: 'washing_machine', dressing_table: 'dressing_table' });

function fa$_local_cuts(item, cx_m, cz_m, rot_z) {
  let b, c, d, dx, dy, hd, hw, o, out, oy, s, w, x, y;
  out = [];
  [c, s] = [Math.cos((-rot_z)), Math.sin((-rot_z))];
  for (o of $it(($t($get(item, 'onTop')) ? $get(item, 'onTop') : []))) {
    b = o.bounds;
    [dx, dy] = [($float(b.cxM) - cx_m), (-($float(b.czM) - cz_m))];
    [x, y] = [((dx * c) - (dy * s)), ((dx * s) + (dy * c))];
    [w, d] = fa$_local_dims_for_rot(Math.max(0.18, $float(b.wM)), Math.max(0.18, $float(b.dM)), rot_z);
    if ((o.kind === 'sink')) {
      [hw, hd, oy] = lf$sink_cut(w, d);
      out.push([(x - hw), $add(x, hw), ($add(y, oy) - hd), $add($add(y, oy), hd), 'sink']);
    } else {
      out.push([(x - (w / 2)), (x + (w / 2)), (y - (d / 2)), (y + (d / 2)), 'stove']);
    }
  }
  return out;
}

function fa$build_furniture_item(item, base_elev_m, mats, col, parent = null, idx = 0, has_window_behind = false) {
  let b, cx_m, cz_m, d_m, facing, kind, ld, lw, root, rot_z, safe_id, side, suf, w_m, win_behind;
  b = $get(item, 'bounds');
  if (!$t(b)) {
    return null;
  }
  kind = $get(item, 'kind', 'box');
  w_m = Math.max(0.18, $float(b.wM));
  d_m = Math.max(0.18, $float(b.dM));
  cx_m = $float(b.cxM);
  cz_m = $float(b.czM);
  safe_id = $str(($t($get(item, 'id')) ? $get(item, 'id') : `${kind}_${idx}`)).replaceAll(' ', '_');
  facing = $get(item, 'facing');
  side = $get(item, 'side');
  if ((!$t(facing) && !$t(side))) {
    for (suf of $it(['east', 'west', 'north', 'south'])) {
      if ($t(safe_id.toLowerCase().endsWith(`_${suf}`))) {
        side = suf;
        break;
      }
    }
  }
  rot_z = fa$_facing_yaw_blender(facing, ($t(side) ? side : 'north'));
  [lw, ld] = fa$_local_dims_for_rot(w_m, d_m, rot_z);
  win_behind = ($t(has_window_behind) || $t($get(item, 'hasWindowBehind')));
  root = fa$make_empty_group(`furn_${safe_id}`, fa$g2b(cx_m, (base_elev_m + 0.026), cz_m), col, parent, ({ furnitureKind: kind, roomId: $str(($t($get(item, 'roomId')) ? $get(item, 'roomId') : '')) }));
  root.rotation_euler = [0, 0, rot_z];
  if ((kind === 'bed')) {
    lf$bed(root, lw, ld, mats, col, $t($get(item, 'isMaster')));
  } else if ((kind === 'tv_unit')) {
    lf$tv_unit(root, lw, ld, mats, col, $t($get(item, 'needsStandPanel')));
  } else if (($in(kind, ['kitchen_counter', 'counter']))) {
    lf$kitchen_counter(root, lw, ld, mats, col, win_behind, fa$_local_cuts(item, cx_m, cz_m, rot_z));
  } else if ((kind === 'stove')) {
    lf$stove(root, lw, ld, mats, col, win_behind);
  } else if (($in(kind, fa$_BUILDERS))) {
    $ns_lf[$ix(fa$_BUILDERS, kind)](root, lw, ld, mats, col);
  } else {
    fa$make_beveled_box(`${root.name}_box`, [lw, ld, 0.72], [0, 0, 0.36], mats.wood_oak, col, 0.015, 1, root, false);
  }
  return root;
}

function fa$build_ceiling_fan(name, cx_m, ceil_y_m, cz_m, room_min_span_m, mats, col, parent = null) {
  let ang, bl, blade_len, br, i, root, rotor;
  root = fa$make_empty_group(name, fa$g2b(cx_m, ceil_y_m, cz_m), col, parent);
  fa$_make_tapered_cyl(`${name}_canopy`, 0.048, 0.078, 0.06, [0, 0, (-0.03)], mats.window_frame, col, 12, undefined, root);
  fa$make_cylinder(`${name}_rod`, 0.013, 0.28, [0, 0, (-0.17)], mats.window_frame, col, 8, undefined, root);
  rotor = fa$make_empty_group(`fan_rotor_${name}`, [0, 0, (-0.31)], col, root, ({ interactableKind: 'fan_rotor' }));
  fa$make_cylinder(`${name}_hub`, 0.115, 0.062, [0, 0, 0], mats.wood_walnut, col, 16, undefined, rotor);
  fa$make_cylinder(`${name}_ring`, 0.12, 0.014, [0, 0, (-0.024)], mats.brass, col, 16, undefined, rotor);
  fa$make_cylinder(`${name}_cap`, 0.042, 0.016, [0, 0, (-0.036)], mats.brass, col, 12, undefined, rotor);
  blade_len = Math.max(0.46, Math.min(0.68, (room_min_span_m * 0.2)));
  for (i of $it($range(3))) {
    ang = (((i * 2.0) * Math.PI) / 3.0);
    br = fa$make_beveled_box(`${name}_brk${i}`, [0.12, 0.045, 0.012], [(Math.cos(ang) * 0.11), (Math.sin(ang) * 0.11), 0.008], mats.brass, col, 0.003, 1, rotor, false);
    if ($t(br)) {
      br.rotation_euler = [0, 0, ang];
    }
    bl = fa$make_beveled_box(`${name}_blade${i}`, [blade_len, 0.135, 0.012], [(Math.cos(ang) * ((blade_len / 2) + 0.09)), (Math.sin(ang) * ((blade_len / 2) + 0.09)), 0], mats.wood_walnut, col, 0.005, 1, rotor, false);
    if ($t(bl)) {
      bl.rotation_euler = [0.07, 0, ang];
    }
  }
  return root;
}

function fa$build_vehicle(v, mats, col, idx = 0) {
  let b, horiz, root, sx, vlen, vwid;
  b = v.bounds;
  horiz = (b.wM >= b.dM);
  vlen = ($t(horiz) ? b.wM : b.dM);
  vwid = ($t(horiz) ? b.dM : b.wM);
  root = fa$make_empty_group(`vehicle_${v.kind}_${idx}`, fa$g2b(b.cxM, 0.06, b.czM), col);
  if (!$t(horiz)) {
    root.rotation_euler = [0, 0, (Math.PI / 2)];
  }
  if ((v.kind === 'car')) {
    ex$car(root, vlen, vwid, mats, col);
  } else {
    fa$make_beveled_box(`${root.name}_body`, [(vlen * 0.76), 0.28, 0.36], [((-vlen) * 0.03), 0, 0.52], mats.car_body, col, 0.045, 2, root, true);
    fa$make_beveled_box(`${root.name}_seat`, [(vlen * 0.4), 0.24, 0.11], [((-vlen) * 0.1), 0, 0.76], mats.car_wheel, col, 0.03, 2, root, true);
    fa$make_cylinder(`${root.name}_stem`, 0.032, 0.56, [(vlen * 0.27), 0, 0.76], mats.car_body, col, 8, [0, (-0.18), 0], root);
    fa$make_cylinder(`${root.name}_hbar`, 0.016, 0.54, [(vlen * 0.24), 0, 1.02], mats.chrome, col, 8, [(Math.PI / 2), 0, 0], root);
    fa$make_beveled_box(`${root.name}_hl`, [0.04, 0.13, 0.09], [(vlen * 0.3), 0, 0.96], mats.lamp_glow, col, 0.012, 1, root, true);
    for (sx of $it([(-1), 1])) {
      fa$make_cylinder(`${root.name}_w_${sx}`, 0.25, 0.1, [((sx * vlen) * 0.31), 0, 0.25], mats.car_wheel, col, 14, [(Math.PI / 2), 0, 0], root);
      fa$make_cylinder(`${root.name}_rim_${sx}`, 0.13, 0.114, [((sx * vlen) * 0.31), 0, 0.25], mats.chrome, col, 10, [(Math.PI / 2), 0, 0], root);
    }
  }
  return root;
}

function fa$build_tree(name, x_m, z_m, mats, col) {
  let _mat, br1, br2, clusters, i, ox, oy, oz, rad, root, scl, seed, shells;
  root = fa$make_empty_group(name, fa$g2b(x_m, 0.0, z_m), col);
  fa$_make_tapered_cyl(`${name}_root`, 0.17, 0.11, 0.38, [0, 0, 0.19], mats.bark, col, 10, undefined, root);
  fa$_make_tapered_cyl(`${name}_trunk`, 0.11, 0.072, 1.65, [0, 0, 1.15], mats.bark, col, 10, undefined, root);
  br1 = fa$_make_tapered_cyl(`${name}_br1`, 0.055, 0.028, 0.85, [0.22, 0.14, 1.88], mats.bark, col, 8, [0.38, 0.48, 0.2], root);
  br2 = fa$_make_tapered_cyl(`${name}_br2`, 0.052, 0.026, 0.8, [(-0.2), (-0.16), 1.94], mats.bark, col, 8, [(-0.36), (-0.46), 0.1], root);
  clusters = [[0.0, 0.0, 2.55, 0.78, [1.1, 1.04, 0.82], mats.foliage_dark], [0.46, 0.28, 2.18, 0.56, [1.06, 0.96, 0.8], mats.foliage_light], [(-0.44), (-0.26), 2.24, 0.6, [1.02, 1.08, 0.82], mats.foliage_dark], [0.24, (-0.42), 2.42, 0.52, [1.04, 0.98, 0.84], mats.foliage_light], [(-0.28), 0.4, 2.52, 0.5, [0.98, 1.06, 0.86], mats.foliage_light], [0.12, 0.18, 2.86, 0.52, [1.1, 1.02, 0.78], mats.foliage_light], [(-0.18), (-0.1), 2.74, 0.46, [1.02, 0.95, 0.82], mats.foliage_dark]];
  for ([i, [ox, oy, oz, rad, scl, _mat]] of $it($enumerate(clusters))) {
    fa$make_uv_sphere(`${name}_c${i}`, (rad * 0.74), [ox, oy, oz], mats.foliage_dark, col, scl, 8, 6, root);
  }
  seed = $sum($map($ord, name));
  shells = (() => { const $r = []; const $s1 = clusters; for (const c of $it($s1)) { $r.push($slice(c, null, 4, null)); } return $r; })();
  fo$build_leaf_cloud(`${name}_leafA`, shells, 1150, 0.135, mats.foliage_dark, col, root, seed);
  fo$build_leaf_cloud(`${name}_leafB`, shells, 1150, 0.12, mats.foliage_light, col, root, (seed + 9));
  return root;
}

function fa$build_shrub_planter(name, x_m, z_m, mats, col, dark = false) {
  let i, m_acc, m_main, mat, ox, oy, oz, rad, root, shells;
  root = fa$make_empty_group(name, fa$g2b(x_m, 0.0, z_m), col);
  fa$make_beveled_box(`${name}_box`, [0.72, 0.72, 0.24], [0, 0, 0.12], mats.planter_box, col, 0.014, 1, root, false);
  fa$make_beveled_box(`${name}_rim`, [0.74, 0.74, 0.036], [0, 0, 0.255], mats.planter_box, col, 0.008, 1, root, false);
  fa$make_beveled_box(`${name}_soil`, [0.62, 0.62, 0.02], [0, 0, 0.268], mats.bark, col, 0.004, 1, root, false);
  m_main = $ix(mats, ($t(dark) ? 'foliage_dark' : 'foliage_light'));
  m_acc = $ix(mats, ($t(dark) ? 'foliage_light' : 'foliage_dark'));
  for ([i, [ox, oy, oz, rad, mat]] of $it($enumerate([[0.0, 0.0, 0.44, 0.26, m_main], [0.18, 0.12, 0.37, 0.18, m_acc], [(-0.17), (-0.11), 0.39, 0.19, m_acc], [0.12, (-0.15), 0.36, 0.16, m_main]]))) {
    fa$make_uv_sphere(`${name}_b${i}`, (rad * 0.78), [ox, oy, oz], mats.foliage_dark, col, [1.06, 0.98, 0.82], 8, 5, root);
  }
  shells = [[0.0, 0.0, 0.44, 0.27], [0.18, 0.12, 0.37, 0.19], [(-0.17), (-0.11), 0.39, 0.2], [0.12, (-0.15), 0.36, 0.17]];
  fo$build_leaf_cloud(`${name}_leafA`, shells, 170, 0.08, m_main, col, root, $sum($map($ord, name)));
  fo$build_leaf_cloud(`${name}_leafB`, shells, 170, 0.075, m_acc, col, root, ($sum($map($ord, name)) + 5));
  return root;
}

// ---- blender/material_library.py --------------------------------------------
function ml$build_material_library(textures) {
  let hd, mats;
  hd = (name, fallback) => {
    return ($t($get(textures, `hd_${name}`)) ? $get(textures, `hd_${name}`) : $get(textures, fallback));
  };
  mats = ({ wall_exterior: ml$_create_pbr_mat('Mat_Wall_Exterior', hd('wall_render', 'ext_stucco'), [0.89, 0.86, 0.8, 1.0], 0.88, undefined, undefined, 0.85, undefined, undefined, undefined, 0.32, [0.95, 0.925, 0.88, 1.0]), wall_interior: ml$_create_pbr_mat('Mat_Wall_Interior', hd('wall_paint', 'int_plaster'), [0.9, 0.87, 0.82, 1.0], 0.86, undefined, undefined, 0.8, undefined, undefined, undefined, 0.25, [0.93, 0.895, 0.84, 1.0]), wall_trim: ml$_create_pbr_mat('Mat_Wall_Trim', $get(textures, 'ext_stucco'), [0.76, 0.72, 0.66, 1.0], 0.8, undefined, undefined, 0.32, undefined, undefined, undefined, 0.35, [0.4, 0.375, 0.35, 1.0]), parapet: ml$_create_pbr_mat('Mat_Parapet', hd('wall_render', 'ext_stucco'), [0.81, 0.78, 0.72, 1.0], 0.9, undefined, undefined, 0.85, undefined, undefined, undefined, 0.28, [0.95, 0.925, 0.88, 1.0]), compound_wall: ml$_create_pbr_mat('Mat_Compound_Wall', hd('wall_render', 'ext_stucco'), [0.81, 0.78, 0.72, 1.0], 0.9, undefined, undefined, 0.85, undefined, undefined, undefined, 0.28, [0.66, 0.61, 0.55, 1.0]), compound_cap: ml$_create_pbr_mat('Mat_Compound_Cap', $get(textures, 'granite_grey'), [0.2, 0.23, 0.26, 1.0], 0.52, undefined, undefined, 0.38, undefined, undefined, undefined, 0.42, [0.3, 0.34, 0.38, 1.0]), plinth: ml$_create_pbr_mat('Mat_Plinth', $get(textures, 'granite_grey'), [0.44, 0.43, 0.41, 1.0], 0.72, undefined, undefined, 0.5, undefined, undefined, undefined, 0.35, [0.66, 0.65, 0.62, 1.0]), slab: ml$_create_pbr_mat('Mat_Concrete_Slab', $get(textures, 'ext_stucco'), [0.76, 0.75, 0.72, 1.0], 0.84, undefined, undefined, 0.28, undefined, undefined, undefined, 0.3, [0.84, 0.83, 0.81, 1.0]), ceiling: ml$_create_pbr_mat('Mat_Ceiling_White', hd('plaster', 'int_plaster'), [0.95, 0.94, 0.92, 1.0], 0.92, undefined, undefined, 0.1, undefined, undefined, undefined, 0.2, [0.985, 0.975, 0.955, 1.0]), roof: ml$_create_pbr_mat('Mat_Roof_Tile', $get(textures, 'roof_tile'), [0.8, 0.77, 0.72, 1.0], 0.84, undefined, undefined, 0.38, undefined, undefined, undefined, 0.28, [0.74, 0.66, 0.57, 1.0]), skirting: ml$_create_pbr_mat('Mat_Skirting_Granite', $get(textures, 'granite_dark'), [0.24, 0.24, 0.25, 1.0], 0.36, undefined, undefined, 0.25, undefined, undefined, undefined, 0.5), wall_tile: ml$_create_pbr_mat('Mat_Tile_Wall', hd('bath_slab', 'bath_tile'), [0.72, 0.69, 0.65, 1.0], 0.18, undefined, undefined, 0.5, undefined, undefined, undefined, 0.5), backsplash: ml$_create_pbr_mat('Mat_Tile_Wall_Kitchen', $get(textures, 'metro_tile'), [0.86, 0.85, 0.8, 1.0], 0.22, undefined, undefined, 0.55, undefined, 0.45, 0.12), accent_master: ml$_create_pbr_mat('Mat_Accent_Sage', hd('wall_paint', 'int_plaster'), undefined, 0.88, undefined, undefined, 0.8, undefined, undefined, undefined, 0.22, [0.42, 0.455, 0.385, 1.0]), accent_bedroom: ml$_create_pbr_mat('Mat_Accent_Clay', hd('wall_paint', 'int_plaster'), undefined, 0.88, undefined, undefined, 0.8, undefined, undefined, undefined, 0.22, [0.7, 0.565, 0.465, 1.0]), stone_clad: ml$_create_pbr_mat('Mat_Stone_Clad', hd('stone_wall', 'ledge_stone'), [0.5, 0.45, 0.39, 1.0], 0.8, undefined, undefined, 1.0, undefined, undefined, undefined, 0.3), balcony_glass: ml$_create_pbr_mat('Mat_Balcony_Glass', undefined, [0.8, 0.9, 0.9, 1.0], 0.05, undefined, undefined, undefined, 0.22), headlamp: ml$_create_pbr_mat('Mat_Headlamp', undefined, [0.86, 0.9, 0.94, 1.0], 0.08, 0.55, undefined, undefined, undefined, 1.0, 0.03), tail_lamp: ml$_create_pbr_mat('Mat_Tail_Lamp', undefined, [0.42, 0.015, 0.02, 1.0], 0.12, undefined, undefined, undefined, undefined, 1.0, 0.04), facade_wood: ml$_create_pbr_mat('Mat_Facade_Wood', hd('teak', 'teak_wood'), [0.4, 0.26, 0.17, 1.0], 0.5, undefined, [0.5, 0.5], 0.35, undefined, 0.08, 0.14, 0.45, [0.72, 0.6, 0.5, 1.0]), cove_glow: ml$_create_pbr_mat('Mat_Cove_Glow', undefined, [1.0, 0.86, 0.66, 1.0], 0.6, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, [1.0, 0.72, 0.42, 1.0], 2.6), floor_living: ml$_create_pbr_mat('Mat_Floor_Marble', hd('statuario', 'marble_tile'), [0.9, 0.88, 0.85, 1.0], 0.13, undefined, undefined, 0.4, undefined, undefined, undefined, 0.5), floor_bedroom: ml$_create_pbr_mat('Mat_Floor_Wood', hd('plank_floor', 'wood_floor'), [0.6, 0.46, 0.32, 1.0], 0.36, undefined, undefined, 0.5, undefined, 0.12, 0.2, 0.42), floor_bath: ml$_create_pbr_mat('Mat_Floor_Bath', hd('bath_slab', 'bath_tile'), [0.6, 0.57, 0.53, 1.0], 0.3, undefined, undefined, 0.5, undefined, undefined, undefined, 0.4, [0.8, 0.78, 0.76, 1.0]), floor_kitchen: ml$_create_pbr_mat('Mat_Floor_Kitchen', $get(textures, 'kitchen_tile'), [0.86, 0.84, 0.79, 1.0], 0.42, undefined, undefined, 0.3, undefined, 0.08, 0.26, 0.42), floor_terrace: ml$_create_pbr_mat('Mat_Floor_Terrace', hd('limestone', 'terrace_tile'), [0.75, 0.7, 0.67, 1.0], 0.62, undefined, undefined, 0.6, undefined, undefined, undefined, 0.32), floor_pooja: ml$_create_pbr_mat('Mat_Floor_Pooja', hd('statuario', 'marble_tile'), [0.92, 0.88, 0.8, 1.0], 0.13, undefined, undefined, 0.4, undefined, undefined, undefined, 0.5, [1.0, 0.95, 0.86, 1.0]), lawn: ml$_create_pbr_mat('Mat_Lawn_Grass', $get(textures, 'lawn_grass'), [0.3, 0.42, 0.24, 1.0], 0.94, undefined, undefined, 0.58, undefined, undefined, undefined, 0.2, [0.86, 0.74, 0.7, 1.0]), ground_outside: ml$_create_pbr_mat('Mat_Ground_Outside', $get(textures, 'lawn_grass'), [0.64, 0.6, 0.52, 1.0], 0.96, undefined, undefined, 0.34, undefined, undefined, undefined, 0.1, [0.8, 0.66, 0.62, 1.0]), road: ml$_create_pbr_mat('Mat_Asphalt_Road', $get(textures, 'asphalt_road'), [0.22, 0.24, 0.26, 1.0], 0.9, undefined, undefined, 0.48, undefined, undefined, undefined, 0.28), road_line: ml$_create_pbr_mat('Mat_Road_Line', undefined, [0.86, 0.86, 0.84, 1.0], 0.78, undefined, undefined, undefined, undefined, undefined, undefined, 0.28), paving: ml$_create_pbr_mat('Mat_Paving_Stone', hd('paver', 'paving_stone'), [0.62, 0.59, 0.55, 1.0], 0.82, undefined, undefined, 0.8, undefined, undefined, undefined, 0.3), ped_path: ml$_create_pbr_mat('Mat_Pedestrian_Path', hd('paver', 'terrace_tile'), [0.7, 0.67, 0.62, 1.0], 0.8, undefined, undefined, 0.8, undefined, undefined, undefined, 0.3, [1.0, 0.965, 0.9, 1.0]), door_frame: ml$_create_pbr_mat('Mat_Door_Frame', hd('teak', 'teak_wood'), [0.4, 0.26, 0.17, 1.0], 0.38, undefined, [0.72, 0.72], 0.35, undefined, 0.2, 0.14, 0.45, [0.62, 0.52, 0.45, 1.0]), door_panel: ml$_create_pbr_mat('Mat_Door_Panel', hd('teak', 'teak_wood'), [0.4, 0.26, 0.17, 1.0], 0.34, undefined, [0.72, 0.72], 0.35, undefined, 0.28, 0.14, 0.45, [0.8, 0.7, 0.62, 1.0]), main_door_panel: ml$_create_pbr_mat('Mat_Main_Door_Panel', hd('teak', 'teak_wood'), [0.4, 0.26, 0.17, 1.0], 0.28, undefined, [0.72, 0.72], 0.35, undefined, 0.45, 0.14, 0.45, [0.6, 0.46, 0.38, 1.0]), window_frame: ml$_create_pbr_mat('Mat_Window_Frame', undefined, [0.13, 0.15, 0.17, 1.0], 0.38, 0.78, undefined, undefined, undefined, undefined, undefined, 0.55), window_sill: ml$_create_pbr_mat('Mat_Granite_Dark', hd('slab_dark', 'granite_dark'), [0.1, 0.1, 0.1, 1.0], 0.14, undefined, [0.8, 0.8], 0.1, undefined, undefined, undefined, 0.5), glass: ml$_create_pbr_mat('Mat_Glass', undefined, [0.78, 0.87, 0.92, 1.0], 0.04, 0.08, undefined, undefined, 0.22, 0.9, 0.05, 0.65), shower_glass: ml$_create_pbr_mat('Mat_Shower_Glass', undefined, [0.82, 0.91, 0.93, 1.0], 0.05, 0.04, undefined, undefined, 0.18, 0.85, 0.06, 0.62), mirror: ml$_create_pbr_mat('Mat_Mirror', undefined, [0.92, 0.93, 0.93, 1.0], 0.02, 1.0), chrome: ml$_create_pbr_mat('Mat_Chrome', undefined, [0.8, 0.81, 0.82, 1.0], 0.07, 1.0), steel: ml$_create_pbr_mat('Mat_Brushed_Steel', undefined, [0.6, 0.6, 0.6, 1.0], 0.27, 1.0), railing: ml$_create_pbr_mat('Mat_Railing_Steel', undefined, [0.18, 0.21, 0.24, 1.0], 0.34, 0.82, undefined, undefined, undefined, undefined, undefined, 0.55), brass: ml$_create_pbr_mat('Mat_Brass', undefined, [0.7, 0.5, 0.25, 1.0], 0.24, 1.0), gate_metal: ml$_create_pbr_mat('Mat_Gate_Metal', undefined, [0.14, 0.16, 0.18, 1.0], 0.42, 0.8, undefined, undefined, undefined, undefined, undefined, 0.52), stair_tread: ml$_create_pbr_mat('Mat_Stair_Tread', $get(textures, 'granite_grey'), [0.54, 0.52, 0.49, 1.0], 0.3, undefined, undefined, 0.3, undefined, undefined, undefined, 0.45), stair_riser: ml$_create_pbr_mat('Mat_Stair_Riser', $get(textures, 'ext_stucco'), [0.88, 0.85, 0.8, 1.0], 0.82, undefined, undefined, 0.25, undefined, undefined, undefined, 0.28, [0.96, 0.94, 0.91, 1.0]), sofa_fabric: ml$_create_pbr_mat('Mat_Sofa_Fabric', hd('linen', 'fabric_weave'), [0.66, 0.6, 0.52, 1.0], 0.92, undefined, [3.0, 3.0], 0.8, undefined, undefined, undefined, 0.22, [0.66, 0.6, 0.52, 1.0]), sofa_cushion: ml$_create_pbr_mat('Mat_Sofa_Cushion', hd('velvet', 'fabric_weave'), [0.62, 0.3, 0.16, 1.0], 0.92, undefined, [2.6, 2.6], 0.55, undefined, undefined, undefined, 0.22, [0.62, 0.3, 0.16, 1.0]), wood_walnut: ml$_create_pbr_mat('Mat_Wood_Walnut', hd('walnut', 'teak_wood'), [0.4, 0.26, 0.17, 1.0], 0.36, undefined, [0.72, 0.72], 0.35, undefined, 0.22, 0.14, 0.45), wood_oak: ml$_create_pbr_mat('Mat_Wood_Oak', hd('oak', 'oak_wood'), [0.4, 0.26, 0.17, 1.0], 0.44, undefined, [0.9, 0.9], 0.35, undefined, 0.1, 0.14, 0.45), bed_sheet: ml$_create_pbr_mat('Mat_Bed_Sheet', hd('cotton', 'fabric_weave'), [0.97, 0.955, 0.93, 1.0], 0.92, undefined, [3.4, 3.4], 0.35, undefined, undefined, undefined, 0.22, [0.97, 0.955, 0.93, 1.0]), bed_duvet: ml$_create_pbr_mat('Mat_Bed_Duvet', hd('satin', 'fabric_weave'), [0.88, 0.83, 0.75, 1.0], 0.6, undefined, [2.6, 2.6], 0.45, undefined, undefined, undefined, 0.22, [0.88, 0.83, 0.75, 1.0]), bed_pillow: ml$_create_pbr_mat('Mat_Bed_Pillow', hd('cotton', 'fabric_weave'), [0.985, 0.975, 0.955, 1.0], 0.92, undefined, [3.4, 3.4], 0.35, undefined, undefined, undefined, 0.22, [0.985, 0.975, 0.955, 1.0]), wardrobe: ml$_create_pbr_mat('Mat_Wardrobe', undefined, [0.8, 0.765, 0.7, 1.0], 0.16, undefined, undefined, undefined, undefined, 0.55, 0.06, 0.5), cabinet_lower: ml$_create_pbr_mat('Mat_Kitchen_Cab_Lower', undefined, [0.155, 0.195, 0.172, 1.0], 0.42, undefined, undefined, undefined, undefined, 0.12, 0.25, 0.45), cabinet_upper: ml$_create_pbr_mat('Mat_Kitchen_Cab_Upper', undefined, [0.86, 0.835, 0.785, 1.0], 0.13, undefined, undefined, undefined, undefined, 0.6, 0.05, 0.5), countertop: ml$_create_pbr_mat('Mat_Kitchen_Countertop', hd('slab_white', 'granite_dark'), [0.9, 0.89, 0.87, 1.0], 0.12, undefined, [0.62, 0.62], 0.1, undefined, undefined, undefined, 0.5), ceramic: ml$_create_pbr_mat('Mat_Ceramic_White', undefined, [0.91, 0.905, 0.89, 1.0], 0.09, undefined, undefined, undefined, undefined, 0.5, 0.04, 0.55), tv_screen: ml$_create_pbr_mat('Mat_TV_Screen', undefined, [0.008, 0.009, 0.011, 1.0], 0.09, undefined, undefined, undefined, undefined, undefined, undefined, 0.55), curtain: ml$_create_pbr_mat('Mat_Curtain', hd('linen', 'fabric_weave'), [0.7, 0.62, 0.52, 1.0], 0.92, undefined, [2.6, 2.6], 0.6, undefined, undefined, undefined, 0.22, [0.7, 0.62, 0.52, 1.0]), appliance_black: ml$_create_pbr_mat('Mat_Appliance_Black', undefined, [0.07, 0.08, 0.1, 1.0], 0.26, 0.32, undefined, undefined, undefined, undefined, undefined, 0.52), pooja_accent: ml$_create_pbr_mat('Mat_Pooja_Teak', hd('teak', 'teak_wood'), [0.4, 0.26, 0.17, 1.0], 0.32, undefined, [0.72, 0.72], 0.35, undefined, 0.32, 0.14, 0.45, [0.86, 0.7, 0.56, 1.0]), lamp_glow: ml$_create_pbr_mat('Mat_Lamp_Glow', undefined, [1.0, 0.9, 0.74, 1.0], 0.5, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, [1.0, 0.78, 0.5, 1.0], 3.4), wood_walnut_gloss: ml$_create_pbr_mat('Mat_Wood_Walnut_Gloss', hd('walnut', 'teak_wood'), [0.34, 0.22, 0.14, 1.0], 0.26, undefined, [0.72, 0.72], 0.25, undefined, 0.55, 0.07, 0.5), lacquer_white: ml$_create_pbr_mat('Mat_Lacquer_White', undefined, [0.85, 0.83, 0.79, 1.0], 0.14, undefined, undefined, undefined, undefined, 0.5, 0.05, 0.5), slab_white: ml$_create_pbr_mat('Mat_Slab_White', hd('slab_white', 'marble_tile'), [0.9, 0.89, 0.87, 1.0], 0.12, undefined, [0.62, 0.62], 0.1, undefined, undefined, undefined, 0.5), table_marble: ml$_create_pbr_mat('Mat_Table_Marble', hd('slab_dark', 'granite_dark'), [0.1, 0.1, 0.1, 1.0], 0.12, undefined, [0.75, 0.75], 0.1, undefined, undefined, undefined, 0.5), bed_throw: ml$_create_pbr_mat('Mat_Bed_Throw', hd('wool', 'fabric_weave'), [0.4, 0.42, 0.34, 1.0], 0.92, undefined, [2.4, 2.4], 0.9, undefined, undefined, undefined, 0.22, [0.4, 0.42, 0.34, 1.0]), bed_sham: ml$_create_pbr_mat('Mat_Bed_Sham', hd('satin', 'fabric_weave'), [0.8, 0.73, 0.63, 1.0], 0.6, undefined, [2.6, 2.6], 0.45, undefined, undefined, undefined, 0.22, [0.8, 0.73, 0.63, 1.0]), headboard_fabric: ml$_create_pbr_mat('Mat_Headboard_Velvet', hd('velvet', 'fabric_weave'), [0.36, 0.4, 0.32, 1.0], 0.8, undefined, [2.2, 2.2], 0.5, undefined, undefined, undefined, 0.3, [0.36, 0.4, 0.32, 1.0]), headboard_linen: ml$_create_pbr_mat('Mat_Headboard_Linen', hd('linen', 'fabric_weave'), [0.7, 0.6, 0.49, 1.0], 0.92, undefined, [3.0, 3.0], 0.8, undefined, undefined, undefined, 0.22, [0.7, 0.6, 0.49, 1.0]), fabric_sage: ml$_create_pbr_mat('Mat_Fabric_Sage', hd('linen', 'fabric_weave'), [0.42, 0.46, 0.37, 1.0], 0.92, undefined, [3.0, 3.0], 0.6, undefined, undefined, undefined, 0.22, [0.42, 0.46, 0.37, 1.0]), cushion_rust: ml$_create_pbr_mat('Mat_Cushion_Rust', hd('velvet', 'fabric_weave'), [0.6, 0.27, 0.13, 1.0], 0.8, undefined, [2.4, 2.4], 0.5, undefined, undefined, undefined, 0.3, [0.6, 0.27, 0.13, 1.0]), cushion_cream: ml$_create_pbr_mat('Mat_Cushion_Cream', hd('linen', 'fabric_weave'), [0.92, 0.87, 0.78, 1.0], 0.92, undefined, [3.4, 3.4], 0.9, undefined, undefined, undefined, 0.22, [0.92, 0.87, 0.78, 1.0]), cushion_pattern: ml$_create_pbr_mat('Mat_Cushion_Pattern', hd('wool', 'fabric_weave'), [0.62, 0.52, 0.36, 1.0], 0.92, undefined, [1.7, 1.7], 1.0, undefined, undefined, undefined, 0.22, [0.62, 0.52, 0.36, 1.0]), dining_fabric: ml$_create_pbr_mat('Mat_Dining_Fabric', hd('linen', 'fabric_weave'), [0.78, 0.71, 0.61, 1.0], 0.92, undefined, [3.4, 3.4], 0.8, undefined, undefined, undefined, 0.22, [0.78, 0.71, 0.61, 1.0]), seam_dark: ml$_create_pbr_mat('Mat_Seam', hd('linen', 'fabric_weave'), [0.44, 0.39, 0.33, 1.0], 0.92, undefined, [3.4, 3.4], 0.5, undefined, undefined, undefined, 0.22, [0.44, 0.39, 0.33, 1.0]), leather_tan: ml$_create_pbr_mat('Mat_Leather_Tan', hd('leather', 'fabric_weave'), [0.6, 0.34, 0.19, 1.0], 0.46, undefined, [1.8, 1.8], 0.8, undefined, undefined, undefined, 0.42, [0.6, 0.34, 0.19, 1.0]), rug: ml$_create_pbr_mat('Mat_Rug', hd('rug', 'fabric_weave'), [0.9, 0.84, 0.74, 1.0], 0.97, undefined, [1.7, 1.7], 1.0, undefined, undefined, undefined, 0.1, [0.9, 0.84, 0.74, 1.0]), ...Object.fromEntries((() => { const $r = []; const $s1 = $range(3); for (const i of $it($s1)) { $r.push([`art_${i}`, ml$_create_pbr_mat(`Mat_Art_Print_${i}`, $get(textures, `hd_art_${i}`), [0.75, 0.66, 0.55, 1.0], 0.55, undefined, undefined, undefined, undefined, undefined, undefined, 0.3)]); } return $r; })()), rug_border: ml$_create_pbr_mat('Mat_Rug_Border', hd('wool', 'fabric_weave'), [0.46, 0.4, 0.32, 1.0], 0.95, undefined, [2.2, 2.2], 1.0, undefined, undefined, undefined, 0.1, [0.46, 0.4, 0.32, 1.0]), curtain_sheer: ml$_create_pbr_mat('Mat_Curtain_Sheer', undefined, [0.98, 0.965, 0.93, 1.0], 0.95, undefined, undefined, undefined, 0.42, undefined, undefined, 0.1), lamp_shade: ml$_create_pbr_mat('Mat_Lamp_Shade', undefined, [0.93, 0.84, 0.68, 1.0], 0.9, undefined, undefined, undefined, undefined, undefined, undefined, 0.1, undefined, [1.0, 0.7, 0.4, 1.0], 0.75), ceramic_sage: ml$_create_pbr_mat('Mat_Ceramic_Sage', undefined, [0.33, 0.37, 0.3, 1.0], 0.24, undefined, undefined, undefined, undefined, 0.3, 0.1), pendant_shell: ml$_create_pbr_mat('Mat_Pendant_Shell', undefined, [0.045, 0.043, 0.04, 1.0], 0.42, 0.4), glassware: ml$_create_pbr_mat('Mat_Glassware_Glass', undefined, [0.95, 0.97, 0.97, 1.0], 0.03, undefined, undefined, undefined, 0.22, undefined, undefined, 0.6), hob_glass: ml$_create_pbr_mat('Mat_Black_Gloss', undefined, [0.012, 0.012, 0.013, 1.0], 0.06, undefined, undefined, undefined, undefined, undefined, undefined, 0.55), oven_glass: ml$_create_pbr_mat('Mat_Smoked_Gloss', undefined, [0.03, 0.027, 0.025, 1.0], 0.07, undefined, undefined, undefined, undefined, undefined, undefined, 0.55), oven_display: ml$_create_pbr_mat('Mat_Display_Glow', undefined, [0.6, 0.85, 1.0, 1.0], 0.4, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, [0.55, 0.8, 1.0, 1.0], 1.2), cast_iron: ml$_create_pbr_mat('Mat_Cast_Iron', undefined, [0.03, 0.03, 0.03, 1.0], 0.62, 0.3), appliance_grey: ml$_create_pbr_mat('Mat_Appliance_Grey', undefined, [0.36, 0.37, 0.38, 1.0], 0.34, 0.7), shower_base: ml$_create_pbr_mat('Mat_Shower_Base', hd('bath_slab', 'bath_tile'), [0.5, 0.48, 0.45, 1.0], 0.4, undefined, undefined, 0.5, undefined, undefined, undefined, undefined, [0.62, 0.6, 0.58, 1.0]), fruit_orange: ml$_create_pbr_mat('Mat_Fruit_Orange', undefined, [0.8, 0.33, 0.05, 1.0], 0.42), fruit_green: ml$_create_pbr_mat('Mat_Fruit_Green', undefined, [0.36, 0.48, 0.1, 1.0], 0.36), tv_halo: ml$_create_pbr_mat('Mat_TV_Halo_Glow', undefined, [1.0, 0.86, 0.68, 1.0], 0.6, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, [1.0, 0.74, 0.46, 1.0], 2.4), jali_glow: ml$_create_pbr_mat('Mat_Jali_Glow', undefined, [1.0, 0.86, 0.62, 1.0], 0.6, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, [1.0, 0.7, 0.36, 1.0], 1.5), skirting_int: ml$_create_pbr_mat('Mat_Skirting_Lacquer', undefined, [0.86, 0.84, 0.8, 1.0], 0.28, undefined, undefined, undefined, undefined, 0.2, 0.15), ceiling_trim: ml$_create_pbr_mat('Mat_Ceiling_Trim', undefined, [0.93, 0.92, 0.89, 1.0], 0.55, undefined, undefined, undefined, undefined, undefined, undefined, 0.3), water_tank: ml$_create_pbr_mat('Mat_Water_Tank', undefined, [0.12, 0.14, 0.17, 1.0], 0.52, undefined, undefined, undefined, undefined, undefined, undefined, 0.35), car_body: ml$_create_pbr_mat('Mat_Car_Body', undefined, [0.24, 0.31, 0.39, 1.0], 0.22, 0.72, undefined, undefined, undefined, 0.82, 0.08), car_glass: ml$_create_pbr_mat('Mat_Car_Glass', undefined, [0.08, 0.13, 0.18, 1.0], 0.06, 0.16, undefined, undefined, undefined, 0.9, 0.05), car_wheel: ml$_create_pbr_mat('Mat_Car_Wheel', undefined, [0.09, 0.09, 0.1, 1.0], 0.86, undefined, undefined, undefined, undefined, undefined, undefined, 0.25), bark: ml$_create_pbr_mat('Mat_Bark', $get(textures, 'bark_wood'), [0.3, 0.22, 0.16, 1.0], 0.94, undefined, undefined, 0.85, undefined, undefined, undefined, 0.2), foliage_dark: ml$_create_pbr_mat('Mat_Foliage_Dark', undefined, [0.055, 0.125, 0.045, 1.0], 0.82, undefined, undefined, undefined, undefined, undefined, undefined, 0.28), foliage_light: ml$_create_pbr_mat('Mat_Foliage_Light', undefined, [0.125, 0.235, 0.075, 1.0], 0.82, undefined, undefined, undefined, undefined, undefined, undefined, 0.28), planter_box: ml$_create_pbr_mat('Mat_Planter', $get(textures, 'granite_grey'), [0.56, 0.54, 0.5, 1.0], 0.86, undefined, undefined, 0.35, undefined, undefined, undefined, 0.26, [0.82, 0.8, 0.76, 1.0]) });
  return mats;
}

function ml$floor_mat_for_room(room_type, mats) {
  if (($in(room_type, ['master_bedroom', 'other_bedroom']))) {
    return mats.floor_bedroom;
  }
  if (($in(room_type, ['attached_bath', 'common_bath']))) {
    return mats.floor_bath;
  }
  if (($in(room_type, ['kitchen', 'utility']))) {
    return mats.floor_kitchen;
  }
  if ((room_type === 'open_terrace')) {
    return mats.floor_terrace;
  }
  if ((room_type === 'pooja')) {
    return mats.floor_pooja;
  }
  return mats.floor_living;
}

function ml$tile_span_for_room(room_type) {
  if (($in(room_type, ['master_bedroom', 'other_bedroom']))) {
    return 1.9;
  }
  if (($in(room_type, ['attached_bath', 'common_bath']))) {
    return 1.2;
  }
  if (($in(room_type, ['kitchen', 'utility']))) {
    return 1.6;
  }
  if ((room_type === 'open_terrace')) {
    return 1.8;
  }
  return 2.4;
}

// ---- blender/luxury_furniture.py --------------------------------------------
const lf$PI = Math.PI;

function lf$_handle(n, x, y, z, length, mats, col, root, vertical = true, mat = 'brass') {
  let h, p0, p1, q, s;
  h = (length / 2);
  [p0, p1] = ($t(vertical) ? [[x, (y - 0.026), (z - h)], [x, (y - 0.026), $add(z, h)]] : [[(x - h), (y - 0.026), z], [$add(x, h), (y - 0.026), z]]);
  sh$tube(`${n}_bar`, [p0, p1], 0.0055, $ix(mats, mat), col, root, undefined, 8);
  for (s of $it([(-0.78), 0.78])) {
    q = ($t(vertical) ? [x, y, (z + (s * h))] : [(x + (s * h)), y, z]);
    sh$tube(`${n}_post${s}`, [q, [q[0], (y - 0.026), q[2]]], 0.004, $ix(mats, mat), col, root, undefined, 6);
  }
}

function lf$_legs(n, lw, ld, h, inset, r0, r1, mats, col, root, mat = 'wood_walnut', tip = 'brass', cy = 0.0) {
  let sx, sy, x, y;
  for (sx of $it([(-1), 1])) {
    for (sy of $it([(-1), 1])) {
      [x, y] = [(sx * ((lw / 2) - inset)), (cy + (sy * ((ld / 2) - inset)))];
      sh$lathe(`${n}_leg${sx}${sy}`, [[r0, 0.03], [r1, h]], $ix(mats, mat), col, root, [x, y, 0], 10);
      sh$lathe(`${n}_tip${sx}${sy}`, [[(r0 * 0.92), 0], [(r0 * 1.05), 0.03]], $ix(mats, tip), col, root, [x, y, 0], 10);
    }
  }
}

function lf$_books(n, loc, mats, col, root, count = 3, w = 0.24) {
  let i, k, m, rot, s, t, x, y, z;
  [x, y, z] = loc;
  for ([i, m] of $it($enumerate($slice(['fabric_sage', 'bed_sheet', 'leather_tan', 'wood_walnut'], null, count, null)))) {
    t = (0.03 - (0.005 * $mod(i, 2)));
    s = (1 - (0.09 * i));
    rot = [0, 0, (0.1 * ((-1) ** i))];
    sh$box(`${n}_pg${i}`, [((w * s) - 0.012), (((w * 0.72) * s) - 0.012), (t - 0.006)], [(x + 0.002), y, (z + (t / 2))], mats.bed_sheet, col, root, 0.001, 1, rot);
    for (k of $it([0, 1])) {
      sh$box(`${n}_cv${i}${k}`, [(w * s), ((w * 0.72) * s), 0.003], [x, y, (z + ((k === 0) ? 0.0015 : (t - 0.0015)))], $ix(mats, m), col, root, 0.001, 1, rot);
    }
    sh$box(`${n}_sp${i}`, [0.004, ((w * 0.72) * s), t], [(x - (((w * s) / 2) * Math.cos(rot[2]))), (y - (((w * s) / 2) * Math.sin(rot[2]))), (z + (t / 2))], $ix(mats, m), col, root, 0.001, 1, rot);
    z = $iadd(z, t);
  }
  return z;
}

function lf$sofa(root, lw, ld, mats, col, variant = 0) {
  let a, ad, arm_w, ax, ay, back_t, fab, fl, i, inner, kind, leg, mat, n, outline, prof, rings, s, sd, seats, sw, sz, w2, x, y, yf, z0, z1, z_seat, zc, zt;
  n = root.name;
  fab = mats.sofa_fabric;
  [leg, arm_w] = [0.12, Math.min(0.16, (lw * 0.1))];
  back_t = Math.min(0.17, (ld * 0.2));
  lf$_legs(n, lw, ld, leg, 0.075, 0.013, 0.021, mats, col, root);
  sh$box(`${n}_rail`, [(lw - 0.05), (ld - 0.05), 0.045], [0, 0, (leg + 0.012)], mats.wood_walnut, col, root, 0.006, 2);
  sh$box(`${n}_base`, [(lw - 0.012), (ld - 0.03), 0.17], [0, 0, (leg + 0.12)], fab, col, root, 0.03, 3);
  sh$box(`${n}_back`, [(lw - 0.012), back_t, 0.6], [0, (((ld / 2) - (back_t / 2)) - 0.004), (leg + 0.36)], fab, col, root, 0.05, 4);
  sh$tube(`${n}_bseam`, [[(((-lw) / 2) + 0.05), (((ld / 2) - back_t) - 0.003), (leg + 0.645)], [((lw / 2) - 0.05), (((ld / 2) - back_t) - 0.003), (leg + 0.645)]], 0.004, mats.seam_dark, col, root, undefined, 5);
  for (s of $it([(-1), 1])) {
    ax = (s * (((lw / 2) - (arm_w / 2)) - 0.002));
    [ay, ad] = [(-0.004), (ld - 0.012)];
    sh$box(`${n}_arm${s}`, [arm_w, ad, 0.46], [ax, ay, (leg + 0.265)], fab, col, root, 0.045, 4);
    [w2, y] = [((arm_w / 2) - 0.03), ((ay - (ad / 2)) + 0.001)];
    [z0, z1] = [(leg + 0.075), (leg + 0.455)];
    outline = [[(ax - w2), y, z0], [$add(ax, w2), y, z0], [$add(ax, w2), y, (z1 - 0.03)], [($add(ax, w2) - 0.02), y, z1], [((ax - w2) + 0.02), y, z1], [(ax - w2), y, (z1 - 0.03)]];
    sh$tube(`${n}_apipe${s}`, outline, 0.0045, fab, col, root, undefined, 5, true);
  }
  seats = Math.max(1, Math.min(4, $int($round(((lw - (2 * arm_w)) / 0.68)))));
  inner = ((lw - (2 * arm_w)) - 0.012);
  [sw, sd] = [(inner / seats), ((ld - back_t) - 0.03)];
  z_seat = (leg + 0.195);
  for (i of $it($range(seats))) {
    x = (((-inner) / 2) + ((i + 0.5) * sw));
    [a, fl] = [$ix(['a', 'b'], $mod(i, 2)), ($mod(i, 3) === 1)];
    sh$soft(`${n}_seat${i}`, `seat_${a}`, [(sw - 0.006), sd, 0.2], [x, ((((-ld) / 2) + 0.018) + (sd / 2)), (z_seat + 0.085)], fab, col, root, null, fab, 0.0045, fl);
    sh$soft(`${n}_bk${i}`, `back_${a}`, [(sw - 0.012), 0.44, 0.19], [x, (((ld / 2) - back_t) - 0.085), (z_seat + 0.365)], fab, col, root, [((lf$PI / 2) - 0.17), 0, 0], fab, 0.0045, fl);
  }
  y = (((ld / 2) - back_t) - 0.235);
  zc = (z_seat + 0.335);
  sz = Math.min(0.44, (sw * 0.72));
  if ((lw >= 1.3)) {
    for ([s, [kind, mat]] of $it($zip([(-1), 1], [['cushion_a', 'cushion_rust'], ['cushion_b', 'cushion_cream']]))) {
      sh$soft(`${n}_cush${s}`, kind, [sz, sz, 0.15], [(s * ((inner / 2) - (sz * 0.5))), y, zc], $ix(mats, mat), col, root, [((lf$PI / 2) - 0.3), 0, ((-s) * 0.3)], $ix(mats, mat), 0.0035);
    }
  }
  if ((lw >= 1.9)) {
    sh$soft(`${n}_cush2`, 'cushion_b', [(sz * 0.86), (sz * 0.86), 0.13], [(-((inner / 2) - (sz * 1.22))), (y - 0.06), (zc - 0.035)], mats.cushion_pattern, col, root, [((lf$PI / 2) - 0.36), 0, 0.12], null);
    x = ((inner / 2) - (sw * 0.52));
    yf = (((-ld) / 2) + 0.014);
    zt = (z_seat + 0.182);
    prof = [[(yf + (sd * 0.62)), (zt - 0.004)], [(yf + (sd * 0.3)), (zt + 0.004)], [(yf + 0.06), (zt - 0.004)], [(yf + 0.012), (zt - 0.03)], [(yf + 0.004), (zt - 0.09)], [(yf + 0.004), (zt - 0.2)]];
    rings = (() => { const $r = []; const $s1 = prof; for (const [py, pz] of $it($s1)) { $r.push([[(x - 0.17), (py - 0.0), (pz + 0.007)], [(x - 0.17), py, pz], [(x + 0.17), py, pz], [(x + 0.17), py, (pz + 0.007)]]); } return $r; })();
    sh$loft(`${n}_throw`, rings, mats.bed_throw, col, root);
  }
}

function lf$tv_unit(root, lw, ld, mats, col, needs_stand = false) {
  let back, cy, d, fl, fx, fy, h, i, j, k, n, pw, sw, sx, sz, th, top, tw, ty, tz, x, z0;
  n = root.name;
  back = ((ld / 2) - ($t(needs_stand) ? 0.03 : 0.0));
  d = Math.min(0.42, ((ld - 0.012) - ((ld / 2) - back)));
  cy = (back - (d / 2));
  [z0, h] = [0.24, 0.34];
  if ($t(needs_stand)) {
    sh$box(`${n}_panel`, [lw, 0.028, 2.1], [0, ((ld / 2) - 0.014), 1.05], mats.wood_walnut, col, root, 0.003);
  }
  sh$box(`${n}_carc`, [lw, (d - 0.022), h], [0, (cy + 0.011), (z0 + (h / 2))], mats.wood_walnut, col, root, 0.003);
  sh$slab(`${n}_top`, lw, d, 0.022, [0, cy, ($add(z0, h) + 0.011)], mats.slab_white, col, root, 24);
  k = Math.max(2, Math.min(4, $int($round((lw / 0.5)))));
  pw = ((lw - 0.024) / k);
  fy = ((cy - (d / 2)) + 0.01);
  for (i of $it($range(k))) {
    x = (((-(lw - 0.024)) / 2) + ((i + 0.5) * pw));
    if ((Number($mod(i, 2)) === Number((($mod(k, 2) === 0) && (i >= Math.floor(k / 2)))))) {
      for (j of $it($range(2))) {
        sh$box(`${n}_dr${i}${j}`, [(pw - 0.005), 0.018, ((h / 2) - 0.014)], [x, fy, (z0 + (h * (0.27 + (0.46 * j))))], mats.lacquer_white, col, root, 0.0025, 2);
        sh$box(`${n}_dh${i}${j}`, [(pw * 0.42), 0.01, 0.006], [x, (fy - 0.013), (((z0 + (h * (0.27 + (0.46 * j)))) + (h / 4)) - 0.018)], mats.brass, col, root, 0.002);
      }
    } else {
      fl = Math.max(6, $int((pw / 0.03)));
      for (j of $it($range(fl))) {
        fx = ((x - (pw / 2)) + (((j + 0.5) * pw) / fl));
        sh$box(`${n}_fl${i}_${j}`, [((pw / fl) - 0.004), 0.018, (h - 0.02)], [fx, fy, (z0 + (h / 2))], mats.wood_oak, col, root, 0.005, 1, null, 'z');
      }
    }
  }
  sh$box(`${n}_led`, [(lw - 0.1), 0.012, 0.008], [0, (back - 0.05), (z0 - 0.005)], mats.cove_glow, col, root, 0);
  tw = Math.min(1.45, (lw * 0.8));
  th = (tw * 0.5625);
  top = ($add(z0, h) + 0.022);
  tz = Math.max(1.16, ((top + 0.2) + (th / 2)));
  ty = (back - 0.075);
  sh$box(`${n}_tvhalo`, [(tw - 0.1), 0.01, (th - 0.1)], [0, (back - 0.04), tz], mats.tv_halo, col, root, 0);
  sh$box(`${n}_tvarm`, [0.3, 0.04, 0.22], [0, (back - 0.022), tz], mats.appliance_black, col, root, 0.003);
  sh$box(`${n}_tvbody`, [tw, 0.028, th], [0, ty, tz], mats.appliance_black, col, root, 0.004, 2);
  sh$box(`${n}_tvscr`, [(tw - 0.01), 0.004, (th - 0.018)], [0, (ty - 0.0145), (tz + 0.003)], mats.tv_screen, col, root, 0.001);
  sh$box(`${n}_sbar`, [(tw * 0.66), 0.075, 0.052], [0, (cy - 0.04), (top + 0.027)], mats.appliance_black, col, root, 0.014, 3);
  sz = ((tz + (th / 2)) + 0.24);
  if ((sz < 2.15)) {
    sw = (lw * 0.62);
    sx = ((-lw) * 0.19);
    sh$box(`${n}_shelf`, [sw, 0.19, 0.03], [sx, (back - 0.1), sz], mats.wood_walnut, col, root, 0.003);
    sh$box(`${n}_shled`, [(sw - 0.06), 0.01, 0.006], [sx, (back - 0.15), (sz - 0.017)], mats.cove_glow, col, root, 0);
    lf$_books(`${n}_bk`, [(sx - (sw * 0.3)), (back - 0.1), (sz + 0.015)], mats, col, root, 3, 0.2);
    sh$decor(`${n}_ele`, 'elephant', [(sx - (sw * 0.02)), (back - 0.1), (sz + 0.015)], col, root, 0.13, 0.3);
    sh$decor(`${n}_vb`, 'vase_brass', [(sx + (sw * 0.34)), (back - 0.1), (sz + 0.015)], col, root, 0.2);
  }
  if ((lw >= 1.3)) {
    sh$decor(`${n}_plant`, 'pot_plant', [((lw / 2) - 0.15), (cy + 0.02), top], col, root, 0.3);
  }
}

function lf$console(root, lw, ld, mats, col) {
  let h, n, ring, s, x, z;
  n = root.name;
  h = 0.8;
  sh$slab(`${n}_top`, lw, ld, 0.024, [0, 0, (h - 0.012)], mats.table_marble, col, root, 20, 0.005, 40);
  sh$box(`${n}_ap`, [(lw - 0.06), (ld - 0.04), 0.1], [0, 0, (h - 0.074)], mats.wood_walnut, col, root, 0.004, 2);
  for (s of $it([(-1), 1])) {
    x = ((s * lw) * 0.36);
    ring = (() => { const $r = []; const $s3 = $enumerate((() => { const $r = []; const $s3 = $range(48); for (const k of $it($s3)) { $r.push(((k * $TAU) / 48)); } return $r; })()); for (const [i, a] of $it($s3)) { $r.push([((Math.cos(a) * 0.085) * ($t($mod(i, 3)) ? 1 : 0.92)), ((Math.sin(a) * Math.min(0.085, (ld * 0.3))) * ($t($mod(i, 3)) ? 1 : 0.92))]); } return $r; })();
    sh$loft(`${n}_col${s}`, (() => { const $r = []; const $s4 = [0.012, (h - 0.124)]; for (const z of $it($s4)) { $r.push((() => { const $r = []; const $s5 = ring; for (const [px, py] of $it($s5)) { $r.push([px, py, z]); } return $r; })()); } return $r; })(), mats.wood_walnut, col, root, [x, 0, 0]);
    sh$loft(`${n}_ft${s}`, (() => { const $r = []; const $s6 = [0, 0.012]; for (const z of $it($s6)) { $r.push(sh$oval(0.09, Math.min(0.09, (ld * 0.32)), z, 24)); } return $r; })(), mats.brass, col, root, [x, 0, 0]);
  }
  sh$decor(`${n}_v`, 'vase_round', [(lw * 0.34), 0, h], col, root, 0.3);
  z = lf$_books(`${n}_bk`, [0, 0, h], mats, col, root, 3, 0.24);
  sh$decor(`${n}_e`, 'elephant', [0, 0, z], col, root, 0.1, 0.4);
  sh$lathe(`${n}_lb`, [[0.055, 0], [0.057, 0.01], [0.03, 0.022], [0.066, 0.085], [0.076, 0.14], [0.05, 0.205], [0.016, 0.235], [0.012, 0.25]], mats.ceramic_sage, col, root, [((-lw) * 0.33), 0, h], 22);
  sh$tube(`${n}_ln`, [[((-lw) * 0.33), 0, (h + 0.24)], [((-lw) * 0.33), 0, (h + 0.34)]], 0.006, mats.brass, col, root);
  sh$lathe(`${n}_bb`, [[0.012, 0.0], [0.03, 0.035], [0.022, 0.065], [0.001, 0.075]], mats.lamp_glow, col, root, [((-lw) * 0.33), 0, (h + 0.3)], 10);
  sh$lathe(`${n}_sh`, [[0.145, 0.0], [0.11, 0.2]], mats.lamp_shade, col, root, [((-lw) * 0.33), 0, (h + 0.27)], 28, undefined, undefined, undefined, false);
}

function lf$coffee_table(root, lw, ld, mats, col) {
  let a, cx, h, i, n, r, ring, rx, ry, s, t, tr, tx, z;
  n = root.name;
  [h, t] = [0.4, 0.03];
  sh$slab(`${n}_top`, lw, ld, t, [0, 0, (h - (t / 2))], mats.table_marble, col, root, 7, 0.008, 52);
  sh$slab(`${n}_rev`, (lw - 0.07), (ld - 0.07), 0.012, [0, 0, ((h - t) - 0.006)], mats.brass, col, root, 7, 0.002, 36);
  [rx, ry] = [Math.min(0.17, (lw * 0.18)), Math.min(0.17, (ld * 0.33))];
  for (s of $it(((lw > 0.8) ? [(-1), 1] : [0]))) {
    cx = (s * (((lw / 2) - rx) - 0.1));
    ring = [];
    for (i of $it($range(72))) {
      a = ((i * $TAU) / 72);
      r = ($t($mod(i, 3)) ? 1.0 : 0.93);
      ring.push([((rx * r) * Math.cos(a)), ((ry * r) * Math.sin(a))]);
    }
    sh$loft(`${n}_drum${s}`, (() => { const $r = []; const $s7 = [0.012, ((h - t) - 0.012)]; for (const z of $it($s7)) { $r.push((() => { const $r = []; const $s8 = ring; for (const [x, y] of $it($s8)) { $r.push([x, y, z]); } return $r; })()); } return $r; })(), mats.wood_walnut, col, root, [cx, 0, 0]);
    sh$loft(`${n}_foot${s}`, (() => { const $r = []; const $s9 = [0, 0.012]; for (const z of $it($s9)) { $r.push(sh$oval((rx * 0.9), (ry * 0.9), z, 24)); } return $r; })(), mats.brass, col, root, [cx, 0, 0]);
  }
  if ((lw >= 0.7)) {
    z = lf$_books(`${n}_bk`, [((-lw) * 0.24), (ld * 0.03), h], mats, col, root, 2, Math.min(0.27, (ld * 0.44)));
    sh$decor(`${n}_ele`, 'elephant', [((-lw) * 0.24), (ld * 0.03), z], col, root, 0.085, 0.6);
  }
  tr = Math.min(0.17, (ld * 0.3));
  tx = (lw * 0.18);
  sh$lathe(`${n}_tray`, [[(tr * 0.96), 0], [tr, 0.004], [tr, 0.02], [(tr * 0.965), 0.02], [(tr * 0.955), 0.007], [0.001, 0.007]], mats.brass, col, root, [tx, 0, h], 28);
  sh$decor(`${n}_vase`, 'vase_round', [(tx - (tr * 0.36)), (tr * 0.22), (h + 0.007)], col, root, 0.21);
  sh$lathe(`${n}_candle`, [[0.034, 0], [0.036, 0.003], [0.036, 0.075], [0.032, 0.078], [0.031, 0.06], [0.001, 0.06]], mats.ceramic, col, root, [(tx + (tr * 0.42)), ((-tr) * 0.25), (h + 0.007)], 18);
}

function lf$side_table(root, lw, ld, mats, col) {
  let bh, cy, d, fy, h, j, leg, lx, ly, n, rr, s, z, zz;
  n = root.name;
  [h, leg] = [0.54, 0.15];
  d = (ld - 0.034);
  cy = 0.017;
  lf$_legs(n, lw, d, leg, 0.045, 0.009, 0.015, mats, col, root, undefined, undefined, cy);
  bh = ((h - leg) - 0.02);
  sh$box(`${n}_body`, [lw, (d - 0.018), bh], [0, (cy + 0.009), (leg + (bh / 2))], mats.wood_walnut, col, root, 0.004, 2);
  sh$slab(`${n}_top`, lw, d, 0.02, [0, cy, (h - 0.01)], mats.table_marble, col, root, 14, 0.005, 36);
  fy = ((cy - (d / 2)) + 0.009);
  for (j of $it($range(2))) {
    z = (leg + (bh * (0.255 + (0.49 * j))));
    sh$box(`${n}_dr${j}`, [(lw - 0.024), 0.018, ((bh / 2) - 0.012)], [0, fy, z], $ix(mats, ($t(j) ? 'wood_walnut' : 'wood_walnut')), col, root, 0.003, 2);
    lf$_handle(`${n}_h${j}`, 0, (fy - 0.009), (z + (bh * 0.13)), Math.min(0.16, (lw * 0.4)), mats, col, root, false);
  }
  s = Math.min(1.0, (Math.min(lw, d) / 0.4));
  [lx, ly] = [((-lw) * 0.14), (cy + (d * 0.12))];
  sh$lathe(`${n}_lb`, [[(0.05 * s), 0], [(0.052 * s), 0.01], [(0.03 * s), 0.02], [(0.06 * s), 0.075], [(0.07 * s), 0.12], [(0.052 * s), 0.17], [(0.018 * s), 0.2], [(0.014 * s), 0.215]], mats.ceramic_sage, col, root, [lx, ly, h], 20);
  sh$tube(`${n}_ln`, [[lx, ly, (h + 0.21)], [lx, ly, (h + 0.3)]], 0.006, mats.brass, col, root);
  sh$lathe(`${n}_bulb`, [[0.012, 0.0], [(0.03 * s), 0.035], [(0.022 * s), 0.065], [0.001, 0.075]], mats.lamp_glow, col, root, [lx, ly, (h + 0.255)], 10);
  sh$lathe(`${n}_shade`, [[(0.128 * s), 0.0], [(0.094 * s), 0.185]], mats.lamp_shade, col, root, [lx, ly, (h + 0.225)], 28, undefined, undefined, undefined, false);
  for ([zz, rr] of $it([[0.0, 0.129], [0.185, 0.095]])) {
    sh$tube(`${n}_rim${zz}`, (() => { const $r = []; const $s10 = $range(24); for (const i of $it($s10)) { $r.push([(lx + ((rr * s) * Math.cos(((i * $TAU) / 24)))), (ly + ((rr * s) * Math.sin(((i * $TAU) / 24)))), ((h + 0.225) + zz)]); } return $r; })(), 0.003, mats.brass, col, root, undefined, 5, true);
  }
  if ((lw >= 0.36)) {
    lf$_books(`${n}_bk`, [(lw * 0.24), (cy - (d * 0.16)), h], mats, col, root, 2, 0.14);
  }
}

function lf$bed(root, lw, ld, mats, col, master = false) {
  let ch, cw, edge, hb_t, head, hh, hy, i, j, k, leg, lim, m, md, mh, mw, my, n, pairs, ph, prof, pw, py, pz, r, rail, ring, rings, row, rows, s, top, u, x, yb, z, z0, z1;
  n = root.name;
  hb_t = 0.11;
  [leg, rail] = [0.1, 0.22];
  head = $ix(mats, ($t(master) ? 'headboard_fabric' : 'headboard_linen'));
  hy = ((ld / 2) - hb_t);
  lf$_legs(n, lw, (ld - 0.1), (leg + 0.02), 0.1, 0.018, 0.028, mats, col, root, undefined, undefined, (-0.05));
  for (s of $it([(-1), 1])) {
    sh$box(`${n}_rail${s}`, [0.04, (ld - hb_t), rail], [(s * ((lw / 2) - 0.02)), ((-hb_t) / 2), (leg + (rail / 2))], mats.wood_walnut_gloss, col, root, 0.01, 3, null, 'y');
  }
  sh$box(`${n}_foot`, [(lw - 0.08), 0.04, rail], [0, (((-ld) / 2) + 0.02), (leg + (rail / 2))], mats.wood_walnut_gloss, col, root, 0.01, 3);
  sh$box(`${n}_deck`, [(lw - 0.08), ((ld - hb_t) - 0.04), 0.04], [0, (((-hb_t) / 2) + 0.02), ($add(leg, rail) - 0.045)], mats.wood_oak, col, root, 0);
  hh = 1.18;
  sh$box(`${n}_hbf`, [lw, 0.035, hh], [0, ((ld / 2) - 0.0305), ((hh / 2) + 0.02)], mats.wood_walnut_gloss, col, root, 0.006, 2);
  sh$box(`${n}_hbl`, [(lw - 0.06), 0.01, 0.012], [0, ((ld / 2) - 0.006), (hh + 0.012)], mats.cove_glow, col, root, 0);
  ch = Math.max(5, $int($round(((lw - 0.05) / 0.155))));
  cw = ((lw - 0.05) / ch);
  for (i of $it($range(ch))) {
    x = (((-(lw - 0.05)) / 2) + ((i + 0.5) * cw));
    r = 0.045;
    [z0, z1] = [($add(leg, rail) - 0.02), (hh - 0.012)];
    rings = [];
    for ([z, k] of $it([[z0, 0.55], [(z0 + 0.03), 0.95], [(z0 + 0.2), 1.0], [($add(z0, z1) / 2), 1.0], [(z1 - 0.1), 1.0], [(z1 - 0.03), 0.9], [z1, 0.45]])) {
      rings.push($add((() => { const $r = []; const $s11 = [0, 0.08, 0.2, 0.35, 0.5, 0.65, 0.8, 0.92, 1]; for (const u of $it($s11)) { $r.push([(((x - (cw / 2)) + 0.001) + ((cw - 0.002) * u)), ((hy + 0.062) - ((0.012 + (r * k)) * (Math.sin((lf$PI * Math.min(Math.max(u, 0.02), 0.98))) ** 0.55))), z]); } return $r; })(), [[((x + (cw / 2)) - 0.001), (hy + 0.064), z], [((x - (cw / 2)) + 0.001), (hy + 0.064), z]]));
    }
    sh$loft(`${n}_ch${i}`, rings, head, col, root);
  }
  [mw, md, mh] = [(lw - 0.1), ((ld - hb_t) - 0.055), 0.24];
  my = (((-hb_t) / 2) + 0.018);
  z0 = ($add(leg, rail) - 0.025);
  top = $add(z0, mh);
  sh$box(`${n}_matt`, [mw, md, mh], [0, my, (z0 + (mh / 2))], mats.bed_sheet, col, root, 0.05, 4);
  for (z of $it([(z0 + 0.05), (top - 0.045)])) {
    ring = (() => { const $r = []; const $s12 = sh$oval(((mw / 2) + 0.001), ((md / 2) + 0.001), 0, 48, 26); for (const [x, y, ] of $it($s12)) { $r.push([x, $add(y, my), z]); } return $r; })();
    sh$tube(`${n}_cord${$fix(z, 2)}`, ring, 0.004, mats.bed_sheet, col, root, undefined, 5, true);
  }
  lim = [(lw - 0.004), ((2 * ((ld / 2) + my)) - 0.004)];
  sh$bedding(`${n}_duvet`, 'duvet', [mw, md], lim, top, mats.bed_duvet, col, root, 0.03, (mh - 0.03), my);
  yb = (my + (md * ((((-0.36) / 1.95) + (0.76 / 1.95)) + 0.02)));
  prof = [[(yb - 0.2), 0.05], [(yb - 0.19), 0.058], [(yb - 0.02), 0.06], [(yb + 0.02), 0.048], [(yb + 0.03), 0.026], [(yb + 0.01), 0.01], [(yb - 0.05), 0.004]];
  m = 40;
  rows = [];
  for ([j, [py, pz]] of $it($enumerate(prof))) {
    row = [];
    for (i of $it($range((m + 1)))) {
      u = (((i / m) * 2) - 1);
      x = (u * ((mw / 2) + 0.018));
      edge = (Math.max(0.0, (Math.abs(u) - 0.94)) / 0.06);
      row.push([x, (py + (0.008 * Math.sin(((u * 11) + j)))), (($add(top, pz) + (0.004 * Math.sin(((u * 17) + (j * 0.9))))) - (0.055 * (edge ** 2)))]);
    }
    rows.push($add(row, (() => { const $r = []; const $s13 = $reversed(row); for (const p of $it($s13)) { $r.push([p[0], p[1], (p[2] - 0.004)]); } return $r; })()));
  }
  sh$loft(`${n}_fold`, rows, mats.bed_sheet, col, root);
  sh$bedding(`${n}_throw`, 'throw', [(mw + 0.012), (md + 0.012)], lim, top, mats.bed_throw, col, root, 0.052, (mh - 0.06), my);
  pairs = ((lw >= 1.3) ? [(-1), 1] : [0]);
  pw = Math.min(0.7, ((mw - 0.06) / $len(pairs)));
  ph = (hy - 0.02);
  for (s of $it(pairs)) {
    x = (s * ((pw / 2) + 0.008));
    k = ((s >= 0) ? 'pillow_a' : 'pillow_b');
    sh$soft(`${n}_p1${s}`, k, [pw, 0.46, 0.17], [x, (ph - 0.115), (top + 0.225)], mats.bed_pillow, col, root, [1.02, 0, (0.02 * s)], mats.bed_pillow, 0.003);
    sh$soft(`${n}_p2${s}`, ((s >= 0) ? 'pillow_b' : 'pillow_a'), [(pw * 0.94), 0.44, 0.16], [(x * 0.97), (ph - 0.3), (top + 0.175)], mats.bed_sham, col, root, [0.8, 0, ((-0.03) * s)], mats.bed_sham, 0.003, true);
  }
  if ((lw >= 1.3)) {
    sh$soft(`${n}_lum`, 'lumbar', [Math.min(0.62, (mw * 0.4)), 0.3, 0.13], [0, (ph - 0.5), (top + 0.155)], $ix(mats, ($t(master) ? 'cushion_rust' : 'cushion_pattern')), col, root, [0.86, 0, 0], $ix(mats, ($t(master) ? 'brass' : 'cushion_cream')), 0.0028);
  }
}

function lf$wardrobe(root, lw, ld, mats, col, height = 2.3) {
  let cy, d, dt, dw, f, fx, fy, h, i, j, k, loft_z, lower, mirror, n, side, x, z0, z1, zc;
  n = root.name;
  dt = 0.02;
  d = ((ld - dt) - 0.034);
  cy = 0.027;
  h = height;
  sh$box(`${n}_plinth`, [(lw - 0.02), (d - 0.06), 0.08], [0, (cy + 0.02), 0.04], mats.appliance_black, col, root, 0.002);
  sh$box(`${n}_carc`, [lw, d, (h - 0.08)], [0, cy, (0.08 + ((h - 0.08) / 2))], mats.wood_walnut, col, root, 0.003, 1, null, 'z');
  k = Math.max(2, Math.min(6, $int($round((lw / 0.48)))));
  dw = ((lw - 0.036) / k);
  fy = (((cy - (d / 2)) - (dt / 2)) - 0.001);
  [z0, z1] = [0.095, (h - 0.018)];
  loft_z = (z1 - 0.36);
  mirror = ((k >= 3) ? Math.floor(k / 2) : (-1));
  for (i of $it($range(k))) {
    x = (((-(lw - 0.036)) / 2) + ((i + 0.5) * dw));
    lower = ((loft_z - z0) - 0.004);
    zc = (z0 + (lower / 2));
    if (($eq(i, mirror))) {
      sh$box(`${n}_mf${i}`, [(dw - 0.005), dt, lower], [x, fy, zc], mats.brass, col, root, 0.002);
      sh$box(`${n}_mg${i}`, [(dw - 0.028), 0.006, (lower - 0.024)], [x, ((fy - (dt / 2)) - 0.001), zc], mats.mirror, col, root, 0.003, 1);
    } else if (($mod(i, 2) === 0)) {
      sh$box(`${n}_d${i}`, [(dw - 0.005), dt, lower], [x, fy, zc], mats.wardrobe, col, root, 0.003, 2);
    } else {
      f = Math.max(6, $int((dw / 0.036)));
      for (j of $it($range(f))) {
        fx = ((x - ((dw - 0.005) / 2)) + (((j + 0.5) * (dw - 0.005)) / f));
        sh$box(`${n}_f${i}_${j}`, [(((dw - 0.005) / f) - 0.003), dt, lower], [fx, fy, zc], mats.wood_walnut, col, root, 0.006, 1, null, 'z');
      }
    }
    sh$box(`${n}_l${i}`, [(dw - 0.005), dt, (z1 - loft_z)], [x, fy, ($add(loft_z, z1) / 2)], mats.wardrobe, col, root, 0.003, 2);
    side = (($mod(i, 2) === 0) ? 1 : (-1));
    lf$_handle(`${n}_h${i}`, (x + (side * ((dw / 2) - 0.045))), ((fy - (dt / 2)) - (($eq(i, mirror)) ? 0.004 : 0)), 1.1, 0.42, mats, col, root);
  }
}

function lf$dressing_table(root, lw, ld, mats, col) {
  let arch, back, cy, d, dx, fy, h, hh, i, m, mh, mw, n, r, s, sy, zc;
  n = root.name;
  h = 0.76;
  d = (ld - 0.03);
  cy = 0.015;
  lf$_legs(n, lw, d, (h - 0.15), 0.045, 0.01, 0.017, mats, col, root, undefined, undefined, cy);
  sh$box(`${n}_deck`, [lw, (d - 0.018), 0.13], [0, (cy + 0.009), (h - 0.085)], mats.wood_walnut, col, root, 0.004, 2);
  sh$slab(`${n}_top`, lw, d, 0.02, [0, cy, (h - 0.01)], mats.table_marble, col, root, 18, 0.005, 36);
  fy = ((cy - (d / 2)) + 0.009);
  for (s of $it([(-1), 1])) {
    sh$box(`${n}_dr${s}`, [((lw / 2) - 0.016), 0.018, 0.112], [((s * lw) / 4), fy, (h - 0.085)], mats.lacquer_white, col, root, 0.003, 2);
    sh$lathe(`${n}_kb${s}`, [[0.006, 0], [0.005, 0.01], [0.013, 0.018], [0.013, 0.024], [0.001, 0.027]], mats.brass, col, root, [((s * lw) / 4), (fy - 0.009), (h - 0.085)], 14, undefined, [(lf$PI / 2), 0, 0]);
  }
  [mw, mh] = [Math.min(0.62, (lw * 0.7)), 0.92];
  zc = (h + 0.12);
  arch = (w, hh, y) => {
    let pts, r;
    r = (w / 2);
    pts = $add([[(-r), y, 0], [r, y, 0]], (() => { const $r = []; const $s15 = (() => { const $r = []; const $s15 = $range(19); for (const i of $it($s15)) { $r.push(((lf$PI * i) / 18)); } return $r; })(); for (const a of $it($s15)) { $r.push([(r * Math.cos(a)), y, ((hh - r) + (r * Math.sin(a)))]); } return $r; })());
    return pts;
  };
  back = (ld / 2);
  sh$loft(`${n}_halo`, (() => { const $r = []; const $s16 = [0.0, (-0.008)]; for (const y of $it($s16)) { $r.push(arch((mw - 0.05), (mh - 0.05), y)); } return $r; })(), mats.cove_glow, col, root, [0, (back - 0.004), (zc + 0.025)]);
  sh$loft(`${n}_mf`, (() => { const $r = []; const $s17 = [0.0, (-0.022)]; for (const y of $it($s17)) { $r.push(arch(mw, mh, y)); } return $r; })(), mats.brass, col, root, [0, (back - 0.016), zc]);
  sh$loft(`${n}_mg`, (() => { const $r = []; const $s18 = [0.0, (-0.004)]; for (const y of $it($s18)) { $r.push(arch((mw - 0.03), (mh - 0.03), y)); } return $r; })(), mats.mirror, col, root, [0, (back - 0.038), (zc + 0.015)]);
  sh$decor(`${n}_v`, 'vase_brass', [((-lw) * 0.36), (cy + 0.03), h], col, root, 0.17);
  for ([i, [dx, r, hh, m]] of $it($enumerate([[0.3, 0.02, 0.09, 'ceramic_sage'], [0.36, 0.016, 0.12, 'brass'], [0.4, 0.024, 0.05, 'ceramic']]))) {
    sh$lathe(`${n}_b${i}`, [[r, 0], [r, (hh * 0.7)], [(r * 0.4), (hh * 0.8)], [(r * 0.45), hh], [0.001, hh]], $ix(mats, m), col, root, [(lw * dx), ((cy + 0.02) - (0.05 * $mod(i, 2))), h], 14);
  }
  r = Math.min(0.17, (lw * 0.2), (d * 0.45));
  sy = ((((-ld) / 2) + r) + 0.03);
  sh$lathe(`${n}_st`, [[(r * 0.8), 0.0], [(r * 0.8), 0.03]], mats.brass, col, root, [0, sy, 0], 26, undefined, undefined, true);
  sh$lathe(`${n}_ss`, [[(r * 0.9), 0.03], [r, 0.06], [r, 0.37], [(r * 0.97), 0.41], [(r * 0.8), 0.432], [(r * 0.4), 0.44], [0.001, 0.44]], mats.headboard_fabric, col, root, [0, sy, 0], 26);
}

function lf$_chair(cg, mats, col, w = 0.44, d = 0.44) {
  let back, bow, front, i, k, lean, n, rings, sx, taper, thick, u, x, yb, z;
  n = cg.name;
  for (sx of $it([(-1), 1])) {
    sh$lathe(`${n}_lf${sx}`, [[0.011, 0], [0.017, 0.4]], mats.wood_walnut, col, cg, [(sx * ((w / 2) - 0.035)), (((-d) / 2) + 0.045), 0], 8);
    sh$tube(`${n}_lb${sx}`, [[(sx * ((w / 2) - 0.035)), ((d / 2) - 0.02), 0], [(sx * ((w / 2) - 0.035)), ((d / 2) - 0.055), 0.4], [(sx * ((w / 2) - 0.04)), ((d / 2) - 0.05), 0.62]], 0.014, mats.wood_walnut, col, cg, undefined, 8);
  }
  sh$box(`${n}_fr`, [(w - 0.04), (d - 0.06), 0.035], [0, (-0.005), 0.405], mats.wood_walnut, col, cg, 0.008, 2);
  sh$soft(`${n}_seat`, 'seat_a', [w, (d - 0.02), 0.105], [0, (-0.01), 0.462], mats.dining_fabric, col, cg, null, mats.dining_fabric, 0.0035);
  rings = [];
  for ([z, thick, lean] of $it([[0.555, 0.01, 0.0], [0.565, 0.034, 0.0], [0.66, 0.05, 0.008], [0.78, 0.044, 0.018], [0.875, 0.032, 0.026], [0.888, 0.01, 0.027]])) {
    [front, back] = [[], []];
    k = ((1.0 - (0.1 * (Math.max(0.0, ((z - 0.8) / 0.09)) ** 2))) - (0.05 * Math.max(0.0, ((0.6 - z) / 0.045))));
    for (i of $it($range(11))) {
      u = (((i / 10) * 2) - 1);
      x = ((u * ((w / 2) - 0.004)) * k);
      bow = ((0.05 * u) * u);
      taper = (((1 - (Math.abs(u) ** 6)) * 0.9) + 0.1);
      yb = ((((d / 2) - 0.052) + lean) - bow);
      front.push([x, (yb - (thick * taper)), z]);
      back.push([x, (yb + (0.016 * taper)), z]);
    }
    rings.push($add(front, $slice(back, null, null, (-1))));
  }
  sh$loft(`${n}_back`, rings, mats.dining_fabric, col, cg);
  sh$tube(`${n}_seam`, (() => { const $r = []; const $s19 = [[0.57, 0.034, 0.0], [0.66, 0.05, 0.008], [0.78, 0.044, 0.018], [0.872, 0.032, 0.026]]; for (const [z, t, l] of $it($s19)) { $r.push([0, (((((d / 2) - 0.052) + l) - t) - 0.0005), z]); } return $r; })(), 0.0022, mats.seam_dark, col, cg, undefined, 5);
}

function lf$_place_setting(n, x, y, z, ang, mats, col, root) {
  let dx, g, w;
  g = fa$make_empty_group(n, [x, y, z], col, root);
  g.rotation_euler = [0, 0, ang];
  sh$lathe(`${n}_mat`, [[0.165, 0], [0.165, 0.003]], mats.cushion_cream, col, g, [0, 0, 0], 28, undefined, undefined, true);
  sh$lathe(`${n}_pl`, [[0.075, 0.003], [0.08, 0.006], [0.128, 0.018], [0.13, 0.021], [0.126, 0.021], [0.08, 0.01], [0.001, 0.009]], mats.ceramic, col, g, [0, 0, 0], 28);
  sh$lathe(`${n}_bw`, [[0.03, 0.01], [0.052, 0.03], [0.062, 0.055], [0.059, 0.055], [0.045, 0.03], [0.001, 0.018]], mats.ceramic_sage, col, g, [0, 0, 0], 22);
  sh$lathe(`${n}_gl`, [[0.026, 0], [0.03, 0.004], [0.034, 0.105], [0.032, 0.105], [0.027, 0.012], [0.001, 0.01]], mats.glassware, col, g, [0.135, 0.12, 0], 16);
  for ([dx, w] of $it([[(-0.148), 0.02], [0.148, 0.018], [0.17, 0.012]])) {
    sh$box(`${n}_c${dx}`, [0.007, 0.15, 0.003], [dx, (-0.02), 0.005], mats.steel, col, g, 0.001);
    sh$box(`${n}_e${dx}`, [w, 0.045, 0.003], [dx, 0.07, 0.005], mats.steel, col, g, 0.001);
  }
}

function lf$dining(root, lw, ld, mats, col) {
  let L, W, a, cd, cg, ends, g, h, i, long_x, m, n, pr, px, py, r, rings, s, seats, side, t, td, tl, top, x, y;
  n = root.name;
  long_x = (lw >= ld);
  g = fa$make_empty_group(`${n}_g`, [0, 0, 0], col, root);
  if (!$t(long_x)) {
    g.rotation_euler = [0, 0, (lf$PI / 2)];
  }
  [L, W] = [Math.max(lw, ld), Math.min(lw, ld)];
  cd = 0.44;
  td = Math.max(0.66, Math.min(0.95, ((W - (2 * cd)) + 0.36)));
  ends = (L >= 2.15);
  tl = Math.max(0.85, Math.min((L - ($t(ends) ? 0.52 : 0.06)), (L * 0.92)));
  h = 0.76;
  top = ((tl >= 1.45) ? 'table_marble' : 'wood_walnut_gloss');
  sh$slab(`${n}_top`, tl, td, 0.032, [0, 0, (h - 0.016)], $ix(mats, top), col, g, 9, 0.01, 56);
  sh$slab(`${n}_sub`, (tl - 0.1), (td - 0.1), 0.03, [0, 0, (h - 0.047)], mats.wood_walnut, col, g, 9, 0.004, 40);
  for (s of $it([(-1), 1])) {
    x = (s * ((tl / 2) - 0.2));
    for (t of $it([(-1), 1])) {
      rings = (() => { const $r = []; const $s20 = [0, 1]; for (const z of $it($s20)) { $r.push((() => { const $r = []; const $s21 = [[(-0.028), (-0.045)], [0.028, (-0.045)], [0.028, 0.045], [(-0.028), 0.045]]; for (const [dx, dy] of $it($s21)) { $r.push([$add(x, dx), ((t * (((td * 0.5) - 0.1) - (0.1 * z))) + dy), (z * (h - 0.06))]); } return $r; })()); } return $r; })();
      sh$loft(`${n}_lg${s}${t}`, rings, mats.wood_walnut, col, g, undefined, undefined, undefined, false);
    }
    sh$box(`${n}_st${s}`, [0.05, (td - 0.34), 0.045], [x, 0, (h - 0.1)], mats.wood_walnut, col, g, 0.006, 2);
  }
  sh$box(`${n}_str`, [(tl - 0.42), 0.04, 0.05], [0, 0, (h - 0.1)], mats.wood_walnut, col, g, 0.006, 2);
  side = ((tl < 1.55) ? 2 : 3);
  seats = [];
  for (s of $it([(-1), 1])) {
    for (i of $it($range(side))) {
      x = ((((i + 0.5) / side) - 0.5) * (tl - 0.1));
      seats.push([x, (s * (((W / 2) - (cd / 2)) - 0.004)), ((s > 0) ? 0.0 : lf$PI), x, (s * ((td / 2) - 0.19)), ((s < 0) ? 0 : lf$PI)]);
    }
  }
  if ($t(ends)) {
    for (s of $it([(-1), 1])) {
      seats.push([(s * (((L / 2) - (cd / 2)) - 0.004)), 0, ((s > 0) ? ((-lf$PI) / 2) : (lf$PI / 2)), null, null, null]);
    }
  }
  for ([i, [x, y, r, px, py, pr]] of $it($enumerate(seats))) {
    cg = fa$make_empty_group(`${n}_c${i}`, [x, y, 0], col, g);
    cg.rotation_euler = [0, 0, r];
    lf$_chair(cg, mats, col, ((px != null) ? Math.min(0.46, (((tl - 0.1) / side) - 0.03)) : 0.44), cd);
    if ((px != null)) {
      lf$_place_setting(`${n}_ps${i}`, px, py, h, pr, mats, col, g);
    }
  }
  sh$box(`${n}_run`, [(tl * 0.62), 0.26, 0.003], [0, 0, (h + 0.002)], mats.cushion_cream, col, g, 0);
  sh$decor(`${n}_vase`, 'vase_tall', [0.02, 0, (h + 0.003)], col, g, 0.3);
  if ((tl > 1.2)) {
    sh$lathe(`${n}_bowl`, [[0.045, 0], [0.05, 0.006], [0.105, 0.045], [0.125, 0.075], [0.12, 0.075], [0.09, 0.04], [0.001, 0.014]], mats.wood_oak, col, g, [0.27, 0, (h + 0.003)], 26);
    for ([i, [a, m]] of $it($enumerate([[0.3, 'fruit_orange'], [2.3, 'fruit_green'], [4.4, 'fruit_orange']]))) {
      sh$lathe(`${n}_fr${i}`, [[0.012, 0], [0.03, 0.012], [0.036, 0.034], [0.028, 0.058], [0.01, 0.066], [0.001, 0.062]], $ix(mats, m), col, g, [(0.27 + (0.045 * Math.cos(a))), (0.045 * Math.sin(a)), (h + 0.03)], 14);
    }
  }
}

function lf$pendants(name, x, y, ceil_z, table_z, spread, along_x, mats, col, parent) {
  let i, px, py, z;
  for (i of $it([(-1), 0, 1])) {
    [px, py] = ($t(along_x) ? [(x + (i * spread)), y] : [x, (y + (i * spread))]);
    z = (table_z + 0.78);
    sh$lathe(`${name}_can${i}`, [[0.045, 0], [0.045, 0.02]], mats.brass, col, parent, [px, py, (ceil_z - 0.022)], 16);
    sh$tube(`${name}_cord${i}`, [[px, py, (z + 0.19)], [px, py, (ceil_z - 0.02)]], 0.0028, mats.appliance_black, col, parent, undefined, 5);
    sh$lathe(`${name}_sh${i}`, [[0.125, 0.0], [0.122, 0.03], [0.085, 0.11], [0.03, 0.165], [0.016, 0.195], [0.001, 0.196]], mats.pendant_shell, col, parent, [px, py, z], 26, undefined, undefined, undefined, false);
    sh$lathe(`${name}_in${i}`, [[0.121, 0.002], [0.08, 0.105], [0.001, 0.15]], mats.brass, col, parent, [px, py, z], 20, undefined, undefined, undefined, false);
    sh$lathe(`${name}_bl${i}`, [[0.001, 0.0], [0.032, 0.022], [0.03, 0.055], [0.012, 0.085]], mats.lamp_glow, col, parent, [px, py, (z + 0.012)], 12);
  }
}

function lf$_split(length, cuts, target) {
  let _, a, b, e, edges, k, out;
  edges = new Set([((-length) / 2), (length / 2)]);
  for ([a, b, , , ] of $it(cuts)) {
    edges = $union(edges, new Set([Math.max(((-length) / 2), a), Math.min((length / 2), b)]));
  }
  e = $sorted(edges, null, false);
  out = [];
  for ([a, b] of $it($zip(e, $slice(e, 1, null, null)))) {
    k = Math.max(1, $int($round(((b - a) / target))));
    out = $iadd(out, (() => { const $r = []; const $s22 = $range(k); for (const i of $it($s22)) { $r.push([(a + (((b - a) * i) / k)), (a + (((b - a) * (i + 1)) / k))]); } return $r; })());
  }
  return (() => { const $r = []; const $s23 = out; for (const [a, b] of $it($s23)) { if (!((b - a) > 0.03)) continue; $r.push([a, b]); } return $r; })();
}

function lf$kitchen_counter(root, lw, ld, mats, col, window_behind = false, cuts = []) {
  let _, a, b, bd, body_top, c, ch, cy, dt, dw, dx, free, front, fy, g, gloss, hh, hobs, hs, i, is_hob, is_sink, j, jx, k, low, mods, n, ov, ow, r, s, sinks, t, ud, uy, uz0, uz1, w, x, xs, y0, y1, ya, yb, z, z0, z1, zt;
  n = root.name;
  [ch, t] = [0.86, 0.03];
  ov = 0.022;
  dt = 0.019;
  front = (((-ld) / 2) + ov);
  bd = ((ld - ov) - dt);
  cy = ($add(front, dt) + (bd / 2));
  [low, gloss] = [mats.cabinet_lower, mats.cabinet_upper];
  sinks = (() => { const $r = []; const $s24 = cuts; for (const c of $it($s24)) { if (!(c[4] === 'sink')) continue; $r.push(c); } return $r; })();
  hobs = (() => { const $r = []; const $s25 = cuts; for (const c of $it($s25)) { if (!(c[4] === 'stove')) continue; $r.push(c); } return $r; })();
  sh$box(`${n}_toe`, [lw, (bd - 0.05), 0.1], [0, (cy + 0.025), 0.05], mats.appliance_black, col, root, 0);
  mods = lf$_split(lw, cuts, 0.52);
  body_top = (ch - t);
  for ([i, [a, b]] of $it($enumerate(mods))) {
    [w, x] = [(b - a), ($add(a, b) / 2)];
    is_sink = $any((() => { const $r = []; const $s26 = sinks; for (const c of $it($s26)) { $r.push((c[0] < x && x < c[1])); } return $r; })());
    is_hob = $any((() => { const $r = []; const $s27 = hobs; for (const c of $it($s27)) { $r.push((c[0] < x && x < c[1])); } return $r; })());
    sh$box(`${n}_c${i}`, [w, bd, ((body_top - 0.1) - ($t(is_sink) ? 0.24 : 0))], [x, cy, (0.1 + (((body_top - 0.1) - ($t(is_sink) ? 0.24 : 0)) / 2))], low, col, root, 0);
    fy = (front + (dt / 2));
    [z0, z1] = [0.104, (body_top - 0.026)];
    g = 0.0015;
    if (($t(is_hob) && (w >= 0.42))) {
      ow = Math.min((w - 0.004), 0.6);
      zt = z1;
      sh$box(`${n}_ovf${i}`, [ow, dt, ((zt - z0) - 0.09)], [x, fy, (($add(zt, z0) + 0.09) / 2)], mats.appliance_black, col, root, 0.003, 2);
      sh$box(`${n}_ovg${i}`, [(ow - 0.07), 0.006, ((zt - z0) - 0.27)], [x, ((fy - (dt / 2)) - 0.001), (($add(zt, z0) - 0.06) / 2)], mats.oven_glass, col, root, 0.002);
      sh$box(`${n}_ovp${i}`, [(ow - 0.02), 0.006, 0.075], [x, ((fy - (dt / 2)) - 0.001), (zt - 0.05)], mats.steel, col, root, 0.002);
      sh$box(`${n}_ovd${i}`, [0.1, 0.004, 0.026], [x, ((fy - (dt / 2)) - 0.005), (zt - 0.05)], mats.oven_display, col, root, 0);
      for (s of $it([(-1), 1])) {
        sh$lathe(`${n}_ovk${i}${s}`, [[0.017, 0], [0.016, 0.018], [0.001, 0.019]], mats.appliance_black, col, root, [(x + ((s * ow) * 0.34)), ((fy - (dt / 2)) - 0.004), (zt - 0.05)], 16, undefined, [(lf$PI / 2), 0, 0]);
      }
      sh$tube(`${n}_ovh${i}`, [[(x - (ow * 0.4)), (fy - 0.03), (zt - 0.115)], [(x + (ow * 0.4)), (fy - 0.03), (zt - 0.115)]], 0.007, mats.steel, col, root, undefined, 8);
      for (s of $it([(-1), 1])) {
        sh$tube(`${n}_ovs${i}${s}`, [[(x + ((s * ow) * 0.36)), fy, (zt - 0.115)], [(x + ((s * ow) * 0.36)), (fy - 0.03), (zt - 0.115)]], 0.005, mats.steel, col, root);
      }
      sh$box(`${n}_ovw${i}`, [(w - (2 * g)), dt, 0.084], [x, fy, (z0 + 0.042)], low, col, root, 0.002);
    } else if ((($mod(i, 3) === 1) && !$t(is_sink))) {
      hs = [0.22, 0.3, 0.48];
      z = z1;
      for ([j, s] of $it($enumerate(hs))) {
        hh = ((z1 - z0) * s);
        sh$box(`${n}_d${i}${j}`, [(w - (2 * g)), dt, (hh - 0.004)], [x, fy, (z - (hh / 2))], low, col, root, 0.0025, 2);
        lf$_handle(`${n}_dh${i}${j}`, x, (fy - (dt / 2)), (z - Math.min(0.05, (hh / 2))), Math.min(0.22, (w * 0.45)), mats, col, root, false);
        z -= hh;
      }
    } else {
      k = (((w > 0.62) || ($t(is_sink) && (w > 0.5))) ? 2 : 1);
      for (j of $it($range(k))) {
        dw = (w / k);
        dx = (a + ((j + 0.5) * dw));
        sh$box(`${n}_d${i}${j}`, [(dw - (2 * g)), dt, (z1 - z0)], [dx, fy, ($add(z0, z1) / 2)], low, col, root, 0.0025, 2);
        s = ((k === 2) ? ((j === 0) ? 1 : (-1)) : (($mod(i, 2) === 0) ? 1 : (-1)));
        lf$_handle(`${n}_h${i}${j}`, (dx + (s * ((dw / 2) - 0.04))), (fy - (dt / 2)), (z1 - 0.13), 0.16, mats, col, root);
      }
    }
  }
  xs = [((-lw) / 2)];
  for ([a, b, y0, y1, ] of $it($sorted(sinks, null, false))) {
    xs = $iadd(xs, [a, b]);
    for ([ya, yb] of $it([[((-ld) / 2), y0], [y1, (ld / 2)]])) {
      if (((yb - ya) > 0.004)) {
        sh$box(`${n}_tp${$fix(a, 2)}${$fix(ya, 2)}`, [(b - a), (yb - ya), t], [($add(a, b) / 2), ($add(ya, yb) / 2), (ch - (t / 2))], mats.countertop, col, root, 0.003, ((ya < (y0 - 0.001)) ? 2 : 1));
      }
    }
  }
  xs.push((lw / 2));
  for ([a, b] of $it($zip($slice(xs, null, null, 2), $slice(xs, 1, null, 2)))) {
    if (((b - a) > 0.004)) {
      sh$box(`${n}_t${$fix(a, 2)}`, [(b - a), ld, t], [($add(a, b) / 2), 0, (ch - (t / 2))], mats.countertop, col, root, 0.003, 2);
    }
  }
  if (!$t(window_behind)) {
    [ud, uz0, uz1] = [Math.min(0.34, (ld * 0.58)), 1.44, 2.14];
    uy = ((ld / 2) - (ud / 2));
    for ([i, [a, b]] of $it($enumerate(mods))) {
      [w, x] = [(b - a), ($add(a, b) / 2)];
      if ($any((() => { const $r = []; const $s28 = hobs; for (const c of $it($s28)) { $r.push((c[0] < x && x < c[1])); } return $r; })())) {
        continue;
      }
      sh$box(`${n}_u${i}`, [w, (ud - dt), (uz1 - uz0)], [x, (uy + (dt / 2)), ($add(uz0, uz1) / 2)], gloss, col, root, 0);
      fy = ((uy - (ud / 2)) + (dt / 2));
      if ((($mod(i, 4) === 2) && (w > 0.3))) {
        sh$box(`${n}_uf${i}`, [(w - 0.003), (dt * 0.8), (uz1 - uz0)], [x, fy, ($add(uz0, uz1) / 2)], mats.appliance_black, col, root, 0.002);
        sh$box(`${n}_ug${i}`, [(w - 0.045), 0.006, ((uz1 - uz0) - 0.045)], [x, (fy - (dt / 2)), ($add(uz0, uz1) / 2)], mats.oven_glass, col, root, 0.001);
      } else {
        sh$box(`${n}_ud${i}`, [(w - 0.003), dt, ((uz1 - uz0) + 0.016)], [x, fy, (($add(uz0, uz1) / 2) - 0.008)], gloss, col, root, 0.0025, 2);
      }
      sh$box(`${n}_ul${i}`, [(w - 0.02), 0.012, 0.007], [x, (uy + 0.04), (uz0 - 0.004)], mats.cove_glow, col, root, 0);
    }
    sh$box(`${n}_ucor`, [lw, (ud - 0.01), 0.05], [0, (uy + 0.005), (uz1 + 0.026)], mats.wood_walnut, col, root, 0.002);
  }
  free = (() => { const $r = []; const $s29 = $zip($slice(xs, null, null, 2), $slice(xs, 1, null, 2)); for (const [a, b] of $it($s29)) { $r.push([a, b]); } return $r; })();
  for (c of $it(hobs)) {
    free = (() => { const $r = []; const $s30 = free; for (const [a, b] of $it($s30)) { const $s31 = [[a, Math.min(b, c[0])], [Math.max(a, c[1]), b]]; for (const q of $it($s31)) { if (!((q[1] - q[0]) > 0.02)) continue; $r.push(q); } } return $r; })();
  }
  $sort(free, ((q) => (q[0] - q[1])));
  if (($t(free) && ((free[0][1] - free[0][0]) >= 0.62) && (ld >= 0.5))) {
    [a, b] = free[0];
    x = (a + 0.31);
    yb = ((ld / 2) - 0.19);
    sh$box(`${n}_mw`, [0.46, 0.32, 0.26], [x, yb, (ch + 0.136)], mats.steel, col, root, 0.01, 3);
    sh$box(`${n}_mwg`, [0.32, 0.006, 0.2], [(x - 0.055), (yb - 0.161), (ch + 0.136)], mats.oven_glass, col, root, 0.002);
    sh$box(`${n}_mwp`, [0.085, 0.006, 0.2], [(x + 0.165), (yb - 0.161), (ch + 0.136)], mats.appliance_black, col, root, 0.002);
    sh$lathe(`${n}_mwk`, [[0.018, 0], [0.017, 0.014], [0.001, 0.015]], mats.steel, col, root, [(x + 0.165), (yb - 0.163), (ch + 0.09)], 16, undefined, [(lf$PI / 2), 0, 0]);
    if (((b - a) >= 1.05)) {
      for ([i, [hh, r]] of $it($enumerate([[0.19, 0.05], [0.155, 0.046], [0.12, 0.042]]))) {
        jx = ((x + 0.36) + (i * 0.115));
        if (($add(jx, r) < (b - 0.02))) {
          sh$lathe(`${n}_jar${i}`, [[r, 0], [r, (hh * 0.86)], [(r * 0.94), (hh * 0.88)]], mats.ceramic, col, root, [jx, ((ld / 2) - 0.1), ch], 20);
          sh$lathe(`${n}_lid${i}`, [[(r * 1.02), 0], [(r * 1.02), 0.018], [0.012, 0.02], [0.012, 0.034], [0.001, 0.035]], mats.wood_oak, col, root, [jx, ((ld / 2) - 0.1), (ch + (hh * 0.88))], 20);
        }
      }
    }
  } else if (($t(free) && ((free[0][1] - free[0][0]) >= 0.34))) {
    [a, b] = free[0];
    sh$box(`${n}_brd`, [0.24, 0.018, 0.34], [($add(a, b) / 2), ((ld / 2) - 0.045), (ch + 0.172)], mats.wood_oak, col, root, 0.006, 2, [(-0.12), 0, 0]);
  }
}

function lf$stove(root, lw, ld, mats, col, window_behind = false) {
  let a, b, c, d, hw, k, n, prof, r, rings, s, sx, sy, w, x, y, z;
  n = root.name;
  z = 0.86;
  [w, d] = [Math.min((lw * 0.96), 0.78), Math.min((ld * 0.86), 0.52)];
  sh$slab(`${n}_glass`, w, d, 0.01, [0, 0, (z + 0.006)], mats.hob_glass, col, root, 22, 0.003, 40);
  for (sx of $it([(-1), 1])) {
    for (sy of $it([(-1), 1])) {
      [x, y] = [(((sx * w) * 0.25) - (w * 0.03)), ((sy * d) * 0.24)];
      r = (Math.min(w, d) * (((sx * sy) > 0) ? 0.115 : 0.095));
      sh$lathe(`${n}_b${sx}${sy}`, [[(r * 1.05), 0], [(r * 1.05), 0.006], [(r * 0.62), 0.008], [(r * 0.6), 0.02], [0.001, 0.021]], mats.brass, col, root, [x, y, (z + 0.011)], 22);
      sh$lathe(`${n}_bc${sx}${sy}`, [[(r * 0.56), 0], [(r * 0.54), 0.006], [0.001, 0.007]], mats.appliance_black, col, root, [x, y, (z + 0.031)], 18);
      for (k of $it($range(2))) {
        a = ((lf$PI / 4) + ((k * lf$PI) / 2));
        [c, s] = [((Math.cos(a) * r) * 1.5), ((Math.sin(a) * r) * 1.5)];
        sh$tube(`${n}_g${sx}${sy}${k}`, [[(x - c), (y - s), (z + 0.012)], [(x - (c * 0.94)), (y - (s * 0.94)), (z + 0.044)], [(x + (c * 0.94)), (y + (s * 0.94)), (z + 0.044)], [$add(x, c), $add(y, s), (z + 0.012)]], 0.0048, mats.cast_iron, col, root, undefined, 5);
      }
    }
  }
  for (k of $it($range(4))) {
    sh$lathe(`${n}_k${k}`, [[0.017, 0], [0.015, 0.02], [0.001, 0.021]], mats.steel, col, root, [(w * 0.435), (((-d) * 0.3) + ((k * d) * 0.2)), (z + 0.011)], 16);
  }
  if ($t(window_behind)) {
    return null;
  }
  hw = (lw * 0.96);
  b = (ld / 2);
  prof = [[(b - 0.002), 1.5], [(b - 0.3), 1.5], [(b - 0.32), 1.53], [(b - 0.12), 1.9], [(b - 0.002), 1.9]];
  rings = (() => { const $r = []; const $s32 = [((-hw) / 2), (hw / 2)]; for (const x of $it($s32)) { $r.push((() => { const $r = []; const $s33 = prof; for (const [y, zz] of $it($s33)) { $r.push([x, y, zz]); } return $r; })()); } return $r; })();
  sh$loft(`${n}_hood`, rings, mats.hob_glass, col, root, undefined, undefined, undefined, false);
  sh$box(`${n}_hoodrim`, [(hw + 0.002), 0.3, 0.012], [0, (b - 0.153), 1.497], mats.steel, col, root, 0.002);
  for (s of $it([(-1), 1])) {
    sh$box(`${n}_hl${s}`, [0.05, 0.05, 0.004], [((s * hw) * 0.3), (b - 0.2), 1.489], mats.lamp_glow, col, root, 0);
  }
  sh$box(`${n}_flue`, [Math.min(0.28, (lw * 0.42)), 0.22, 0.86], [0, (b - 0.112), 2.33], mats.steel, col, root, 0.003, 1, null, 'z');
}

function lf$sink_cut(lw, ld) {
  return [(lw * 0.42), (ld * 0.33), ((-ld) * 0.05)];
}

function lf$sink(root, lw, ld, mats, col) {
  let cy, depth, fy, hd, hw, inner, n, path, r, r_top, st, z;
  n = root.name;
  [hw, hd, cy] = lf$sink_cut(lw, ld);
  [z, depth] = [0.86, 0.2];
  st = mats.steel;
  r_top = sh$oval(hw, hd, (z - 0.004), 40, 10, 0, cy);
  inner = [sh$oval((hw - 0.012), (hd - 0.012), (z - 0.004), 40, 10, 0, cy), sh$oval((hw - 0.016), (hd - 0.016), ((z - depth) + 0.03), 40, 8, 0, cy), sh$oval((hw - 0.04), (hd - 0.04), (z - depth), 40, 6, 0, cy)];
  sh$loft(`${n}_bowl`, $add([r_top], inner), st, col, root, undefined, false, true);
  sh$loft(`${n}_out`, [sh$oval((hw + 0.0), (hd + 0.0), ((z - depth) - 0.01), 40, 10, 0, cy), r_top], st, col, root, undefined, undefined, false);
  sh$lathe(`${n}_drain`, [[0.04, 0], [0.038, 0.004], [0.026, 0.002], [0.001, 0.002]], mats.chrome, col, root, [0, cy, (z - depth)], 20);
  fy = Math.min(((ld / 2) - 0.045), ($add(cy, hd) + 0.045));
  sh$lathe(`${n}_fb`, [[0.026, 0], [0.026, 0.006], [0.017, 0.012], [0.016, 0.07]], mats.chrome, col, root, [0, fy, z], 18);
  r = Math.min(0.095, (((fy - cy) * 0.5) + 0.02));
  path = $add($add([[0, fy, (z + 0.06)], [0, fy, (z + 0.3)]], $slice(sh$arc([0, (fy - r), (z + 0.3)], r, 0.0, lf$PI, 10), 1, null, null)), [[0, (fy - (2 * r)), (z + 0.22)]]);
  sh$tube(`${n}_neck`, path, 0.0105, mats.chrome, col, root, undefined, 10);
  sh$lathe(`${n}_spray`, [[0.015, 0], [0.0155, 0.06], [0.011, 0.075]], mats.chrome, col, root, [0, (fy - (2 * r)), (z + 0.165)], 14);
  sh$tube(`${n}_lev`, [[0.014, fy, (z + 0.045)], [0.045, fy, (z + 0.055)], [0.085, fy, (z + 0.085)]], 0.006, mats.chrome, col, root, undefined, 8);
  sh$lathe(`${n}_soap`, [[0.026, 0], [0.028, 0.01], [0.027, 0.1], [0.01, 0.118], [0.008, 0.14]], mats.ceramic_sage, col, root, [(hw * 0.72), fy, z], 16);
}

function lf$fridge(root, lw, ld, mats, col) {
  let a, b, bd, cy, dt, fy, h, j, n, s, split, st, x, z;
  n = root.name;
  [h, dt] = [1.8, 0.055];
  bd = ((ld - dt) - 0.04);
  cy = ((ld / 2) - (bd / 2));
  sh$box(`${n}_body`, [(lw - 0.006), bd, (h - 0.05)], [0, cy, (0.04 + ((h - 0.05) / 2))], mats.appliance_grey, col, root, 0.006, 2);
  sh$box(`${n}_toe`, [(lw - 0.05), (bd - 0.05), 0.04], [0, (cy + 0.02), 0.02], mats.appliance_black, col, root, 0);
  fy = (((cy - (bd / 2)) - (dt / 2)) - 0.004);
  split = 0.66;
  st = mats.steel;
  for (s of $it([(-1), 1])) {
    sh$box(`${n}_d${s}`, [((lw / 2) - 0.0035), dt, ((h - split) - 0.012)], [((s * lw) / 4), fy, ($add(h, split) / 2)], st, col, root, 0.014, 3, null, 'z');
    sh$tube(`${n}_h${s}`, [[(s * 0.038), (fy - (dt / 2)), (split + 0.2)], [(s * 0.038), ((fy - (dt / 2)) - 0.032), (split + 0.24)], [(s * 0.038), ((fy - (dt / 2)) - 0.032), (h - 0.24)], [(s * 0.038), (fy - (dt / 2)), (h - 0.2)]], 0.0095, mats.chrome, col, root, undefined, 8);
  }
  for ([j, [a, b]] of $it($enumerate([[0.045, 0.345], [0.351, (split - 0.006)]]))) {
    sh$box(`${n}_fz${j}`, [(lw - 0.004), dt, (b - a)], [0, fy, ($add(a, b) / 2)], st, col, root, 0.014, 3, null, 'x');
    z = (b - 0.055);
    sh$tube(`${n}_fh${j}`, [[((-lw) * 0.36), (fy - (dt / 2)), z], [((-lw) * 0.33), ((fy - (dt / 2)) - 0.032), z], [(lw * 0.33), ((fy - (dt / 2)) - 0.032), z], [(lw * 0.36), (fy - (dt / 2)), z]], 0.0095, mats.chrome, col, root, undefined, 8);
  }
  if ((lw >= 0.6)) {
    x = ((-lw) / 4);
    sh$box(`${n}_wd`, [0.17, 0.006, 0.3], [x, ((fy - (dt / 2)) - 0.001), 1.2], mats.appliance_black, col, root, 0.002);
    sh$box(`${n}_wg`, [0.14, 0.006, 0.19], [x, ((fy - (dt / 2)) - 0.003), 1.165], mats.oven_glass, col, root, 0.001);
    sh$box(`${n}_wl`, [0.07, 0.003, 0.014], [x, ((fy - (dt / 2)) - 0.005), 1.31], mats.oven_display, col, root, 0);
  }
}

function lf$washing_machine(root, lw, ld, mats, col) {
  let bd, cy, fy, h, n, r;
  n = root.name;
  h = 0.85;
  bd = (ld - 0.03);
  cy = 0.015;
  fy = (cy - (bd / 2));
  sh$box(`${n}_body`, [lw, bd, (h - 0.012)], [0, cy, ((h / 2) + 0.006)], mats.appliance_grey, col, root, 0.014, 3);
  sh$box(`${n}_ctrl`, [(lw - 0.02), 0.008, 0.105], [0, (fy - 0.003), (h - 0.075)], mats.appliance_black, col, root, 0.003);
  sh$box(`${n}_disp`, [0.11, 0.004, 0.034], [(lw * 0.2), (fy - 0.008), (h - 0.075)], mats.oven_display, col, root, 0);
  sh$lathe(`${n}_dial`, [[0.03, 0], [0.028, 0.02], [0.001, 0.021]], mats.chrome, col, root, [0, (fy - 0.006), (h - 0.075)], 22, undefined, [(lf$PI / 2), 0, 0]);
  r = Math.min(0.19, (lw * 0.32));
  sh$lathe(`${n}_ring`, [[r, 0], [r, 0.012], [(r * 0.94), 0.022], [(r * 0.8), 0.02], [(r * 0.78), 0.008]], mats.chrome, col, root, [0, fy, 0.4], 36, undefined, [(lf$PI / 2), 0, 0]);
  sh$lathe(`${n}_glass`, [[(r * 0.79), 0.008], [(r * 0.6), 0.016], [(r * 0.3), 0.021], [0.001, 0.022]], mats.oven_glass, col, root, [0, fy, 0.4], 30, undefined, [(lf$PI / 2), 0, 0]);
}

function lf$wc(root, lw, ld, mats, col) {
  let back, cer, dy, ln, n, rings, s, sx, sy, w, x, y1, yc, z;
  n = root.name;
  cer = mats.ceramic;
  w = Math.min(lw, 0.37);
  back = ((ld / 2) - 0.004);
  sh$box(`${n}_cis`, [Math.min(lw, 0.4), 0.145, 0.46], [0, (back - 0.0725), 0.63], cer, col, root, 0.024, 4);
  sh$box(`${n}_lid`, [Math.min(lw, 0.405), 0.15, 0.03], [0, (back - 0.075), 0.875], cer, col, root, 0.01, 3);
  sh$lathe(`${n}_btn`, [[0.026, 0], [0.026, 0.005], [0.001, 0.006]], mats.chrome, col, root, [0, (back - 0.075), 0.89], 20);
  y1 = (back - 0.1);
  ln = Math.min(0.56, (ld - 0.14));
  yc = (y1 - (ln / 2));
  rings = [];
  for ([z, sx, sy, dy] of $it([[0.0, 0.58, 0.56, 0.085], [0.04, 0.56, 0.55, 0.085], [0.16, 0.62, 0.62, 0.07], [0.27, 0.82, 0.82, 0.03], [0.35, 0.97, 0.97, 0.005], [0.392, 1.0, 1.0, 0.0], [0.4, 0.985, 0.985, 0.0]])) {
    rings.push(sh$oval(((w / 2) * sx), ((ln / 2) * sy), z, 32, 2.5, 0, $add(yc, dy)));
  }
  rings = $iadd(rings, [sh$oval(((w / 2) * 0.8), ((ln / 2) * 0.84), 0.4, 32, 2.4, 0, yc), sh$oval(((w / 2) * 0.7), ((ln / 2) * 0.74), 0.34, 32, 2.2, 0, yc), sh$oval(((w / 2) * 0.3), ((ln / 2) * 0.36), 0.23, 32, 2, 0, (yc + 0.03))]);
  sh$loft(`${n}_bowl`, rings, cer, col, root);
  sh$loft(`${n}_seat`, (() => { const $r = []; const $s34 = [[0.99, 0.404], [1.0, 0.41], [1.0, 0.42], [0.99, 0.426]]; for (const [a, z] of $it($s34)) { $r.push(sh$oval(((w / 2) * a), ((ln / 2) * a), z, 32, 2.5, 0, yc)); } return $r; })(), cer, col, root);
  sh$loft(`${n}_cover`, (() => { const $r = []; const $s35 = [[0.985, 0.43], [1.0, 0.435], [0.985, 0.446], [0.85, 0.451], [0.4, 0.453]]; for (const [a, z] of $it($s35)) { $r.push(sh$oval(((w / 2) * a), ((ln / 2) * a), z, 32, 2.5, 0, yc)); } return $r; })(), cer, col, root);
  for (s of $it([(-1), 1])) {
    sh$tube(`${n}_hg${s}`, [[(s * 0.055), (y1 - 0.008), 0.43], [(s * 0.095), (y1 - 0.008), 0.43]], 0.01, mats.chrome, col, root, undefined, 8);
  }
  if ((lw >= 0.62)) {
    x = ((lw / 2) - 0.05);
    sh$lathe(`${n}_hf`, [[0.018, 0], [0.018, 0.012], [0.009, 0.014]], mats.chrome, col, root, [x, back, 0.62], 14, undefined, [(lf$PI / 2), 0, 0]);
    sh$tube(`${n}_hh`, [[x, (back - 0.03), 0.62], [x, (back - 0.05), 0.5], [(x - 0.02), (back - 0.06), 0.36], [x, (back - 0.05), 0.3]], 0.005, mats.chrome, col, root);
  }
}

function lf$washbasin(root, lw, ld, mats, col) {
  let b, by, cy, d, dt, fy, j, mh, mw, n, prof, rx, ry, top, ty, vh, z;
  n = root.name;
  top = 0.82;
  dt = 0.018;
  d = (ld - 0.034);
  cy = ((ld / 2) - (d / 2));
  vh = 0.42;
  sh$box(`${n}_van`, [(lw - 0.01), (d - dt), vh], [0, (cy + (dt / 2)), ((top - 0.022) - (vh / 2))], mats.wood_walnut, col, root, 0.003);
  fy = ((cy - (d / 2)) + (dt / 2));
  for (j of $it($range(2))) {
    z = ((top - 0.022) - (vh * (0.25 + (0.5 * j))));
    sh$box(`${n}_dr${j}`, [(lw - 0.014), dt, ((vh / 2) - 0.006)], [0, fy, z], mats.wood_walnut, col, root, 0.003, 2);
    lf$_handle(`${n}_h${j}`, 0, (fy - (dt / 2)), (z + (vh * 0.17)), Math.min(0.22, (lw * 0.42)), mats, col, root, false);
  }
  sh$slab(`${n}_top`, lw, (ld - 0.002), 0.024, [0, 0.001, (top - 0.01)], mats.slab_white, col, root, 26, 0.004, 44);
  sh$box(`${n}_vled`, [(lw - 0.08), 0.01, 0.006], [0, ((ld / 2) - 0.04), (((top - 0.022) - vh) - 0.004)], mats.cove_glow, col, root, 0);
  [rx, ry] = [Math.min(0.215, (lw * 0.36)), Math.min(0.165, (ld * 0.33))];
  by = ((((-ld) / 2) + ry) + 0.035);
  z = (top + 0.002);
  prof = [[0.7, 0.0], [0.76, 0.006], [0.93, 0.06], [1.0, 0.118], [0.985, 0.122], [0.965, 0.118], [0.88, 0.06], [0.62, 0.022], [0.15, 0.014]];
  sh$loft(`${n}_bowl`, (() => { const $r = []; const $s36 = prof; for (const [k, zz] of $it($s36)) { $r.push(sh$oval((rx * k), (ry * k), $add(z, zz), 40, 2.6, 0, by)); } return $r; })(), mats.ceramic, col, root);
  sh$lathe(`${n}_drain`, [[0.022, 0], [0.021, 0.004], [0.001, 0.005]], mats.chrome, col, root, [0, by, (z + 0.014)], 18);
  ty = Math.min(((ld / 2) - 0.045), ($add(by, ry) + 0.04));
  sh$lathe(`${n}_fb`, [[0.024, 0], [0.024, 0.005], [0.014, 0.01], [0.013, 0.19]], mats.chrome, col, root, [0, ty, top], 16);
  sh$tube(`${n}_sp`, [[0, ty, (top + 0.185)], [0, (ty - 0.04), (top + 0.205)], [0, (ty - (ry * 0.75)), (top + 0.2)], [0, (ty - (ry * 0.8)), (top + 0.18)]], 0.0095, mats.chrome, col, root, undefined, 10);
  sh$tube(`${n}_lv`, [[0, ty, (top + 0.2)], [0, (ty + 0.004), (top + 0.225)], [0, (ty - 0.055), (top + 0.245)]], 0.005, mats.chrome, col, root);
  [mw, mh] = [Math.min((lw * 0.92), 0.95), 0.8];
  b = (ld / 2);
  sh$box(`${n}_mled`, [(mw - 0.04), 0.012, (mh - 0.04)], [0, (b - 0.01), 1.5], mats.cove_glow, col, root, 0);
  sh$slab(`${n}_mir`, mw, mh, 0.008, [0, (b - 0.026), 1.5], mats.mirror, col, root, 12, 0.002, 44).rotation_euler = [(lf$PI / 2), 0, 0];
  if ((lw >= 0.55)) {
    sh$lathe(`${n}_soap`, [[0.026, 0], [0.028, 0.01], [0.027, 0.1], [0.01, 0.118], [0.008, 0.145]], mats.ceramic_sage, col, root, [(lw * 0.4), (by + 0.03), (top + 0.002)], 16);
    if ((lw >= 0.75)) {
      sh$decor(`${n}_pl`, 'pot_plant', [((-lw) * 0.41), (by + 0.05), (top + 0.002)], col, root, 0.17);
    }
  }
}

function lf$shower(root, lw, ld, mats, col) {
  let b, c, dx, gh, gw, gx, gy, h, i, m, n, r, s, sx, x, z;
  n = root.name;
  b = (ld / 2);
  sh$box(`${n}_tray`, [lw, ld, 0.03], [0, 0, 0.015], mats.shower_base, col, root, 0.004, 2);
  sh$box(`${n}_drain`, [Math.min(0.6, (lw * 0.7)), 0.07, 0.004], [0, (b - 0.12), 0.031], mats.steel, col, root, 0.001);
  for (i of $it($range(5))) {
    sh$box(`${n}_ds${i}`, [Math.min(0.56, (lw * 0.64)), 0.004, 0.002], [0, ((b - 0.144) + (i * 0.012)), 0.034], mats.appliance_black, col, root, 0);
  }
  [gw, gh] = [(lw * 0.6), 2.02];
  [gx, gy] = [(((-lw) / 2) + (gw / 2)), (((-ld) / 2) + 0.012)];
  sh$box(`${n}_glass`, [gw, 0.01, gh], [gx, gy, (0.032 + (gh / 2))], mats.shower_glass, col, root, 0.001);
  sh$box(`${n}_gch`, [gw, 0.018, 0.018], [gx, gy, 0.04], mats.chrome, col, root, 0.002);
  sh$tube(`${n}_gbar`, [[((gx + (gw / 2)) - 0.03), gy, gh], [((gx + (gw / 2)) - 0.03), (b - 0.004), gh]], 0.0085, mats.chrome, col, root, undefined, 8);
  for (z of $it([0.35, (gh - 0.3)])) {
    sh$box(`${n}_cl${z}`, [0.045, 0.022, 0.05], [(((-lw) / 2) + 0.024), gy, z], mats.chrome, col, root, 0.003, 2);
  }
  c = mats.chrome;
  x = Math.min(0.0, ((lw / 2) - 0.25));
  sh$tube(`${n}_rise`, $add($add([[x, (b - 0.045), 1.02], [x, (b - 0.045), 2.06]], $slice(sh$arc([x, (b - 0.105), 2.06], 0.06, 0.0, (lf$PI / 2), 5), 1, null, null)), [[x, (b - 0.36), 2.12]]), 0.01, c, col, root, undefined, 10);
  sh$lathe(`${n}_head`, [[0.115, 0], [0.118, 0.004], [0.112, 0.01], [0.022, 0.018], [0.016, 0.04], [0.001, 0.041]], c, col, root, [x, (b - 0.36), 2.075], 30);
  sh$tube(`${n}_bar`, [[(x - 0.14), (b - 0.05), 1.02], [(x + 0.14), (b - 0.05), 1.02]], 0.02, c, col, root, undefined, 12);
  for (s of $it([(-1), 1])) {
    sh$lathe(`${n}_kn${s}`, [[0.024, 0], [0.024, 0.032], [0.001, 0.034]], c, col, root, [(x + (s * 0.14)), (b - 0.05), 1.02], 16, undefined, [0, ((s * lf$PI) / 2), 0]);
  }
  sh$lathe(`${n}_hs`, [[0.01, 0], [0.012, 0.13], [0.036, 0.155], [0.036, 0.172], [0.001, 0.174]], c, col, root, [(x + 0.06), (b - 0.075), 1.42], 16, undefined, [0.35, 0, 0]);
  sh$tube(`${n}_hose`, [[(x + 0.05), (b - 0.05), 1.0], [(x + 0.1), (b - 0.07), 0.8], [(x + 0.16), (b - 0.07), 0.86], [(x + 0.12), (b - 0.07), 1.16], [(x + 0.06), (b - 0.07), 1.42]], 0.005, c, col, root);
  sx = ((lw / 2) - 0.1);
  sh$box(`${n}_sh`, [0.19, 0.11, 0.01], [sx, (b - 0.057), 1.18], mats.slab_white, col, root, 0.002);
  for ([i, [dx, r, h, m]] of $it($enumerate([[(-0.05), 0.024, 0.17, 'ceramic_sage'], [0.01, 0.022, 0.14, 'ceramic'], [0.06, 0.02, 0.1, 'cushion_rust']]))) {
    sh$lathe(`${n}_bt${i}`, [[r, 0], [r, (h * 0.78)], [(r * 0.45), (h * 0.86)], [(r * 0.45), h], [0.001, h]], $ix(mats, m), col, root, [$add(sx, dx), (b - 0.055), 1.185], 14);
  }
}

function lf$pooja_altar(root, lw, ld, mats, col) {
  let a, br, by, c, cell, cx, cz, fy, hh, i, j, k, kx, ky, n, p, ring, rows, s, tk, turned, z;
  n = root.name;
  [tk, br] = [mats.pooja_accent, mats.brass];
  sh$box(`${n}_base`, [lw, ld, 0.08], [0, 0, 0.04], tk, col, root, 0.006, 2);
  sh$box(`${n}_cab`, [(lw * 0.95), (ld * 0.9), 0.62], [0, (ld * 0.03), 0.39], tk, col, root, 0.004);
  fy = (((-ld) * 0.42) - 0.009);
  for (s of $it([(-1), 1])) {
    sh$box(`${n}_d${s}`, [(lw * 0.455), 0.018, 0.56], [((s * lw) * 0.235), fy, 0.39], tk, col, root, 0.003, 2, null, 'z');
    for (k of $it($range(2))) {
      z = (0.26 + (0.27 * k));
      ring = (() => { const $r = []; const $s38 = (() => { const $r = []; const $s38 = $range(20); for (const i of $it($s38)) { $r.push(((i * $TAU) / 20)); } return $r; })(); for (const a of $it($s38)) { $r.push([(((s * lw) * 0.235) + ((Math.cos(a) * lw) * 0.13)), (fy - 0.01), (z + (Math.sin(a) * 0.095))]); } return $r; })();
      sh$tube(`${n}_m${s}${k}`, ring, 0.006, tk, col, root, undefined, 6, true);
      sh$lathe(`${n}_r${s}${k}`, [[0.03, 0], [0.022, 0.008], [0.001, 0.012]], br, col, root, [((s * lw) * 0.235), (fy - 0.008), z], 12, undefined, [(lf$PI / 2), 0, 0]);
    }
    sh$lathe(`${n}_k${s}`, [[0.006, 0], [0.005, 0.012], [0.012, 0.02], [0.001, 0.028]], br, col, root, [((s * lw) * 0.035), (fy - 0.009), 0.42], 12, undefined, [(lf$PI / 2), 0, 0]);
  }
  sh$slab(`${n}_top`, lw, ld, 0.03, [0, 0, 0.717], mats.table_marble, col, root, 24, 0.007, 40);
  p = 0.732;
  sh$box(`${n}_step`, [(lw * 0.62), (ld * 0.36), 0.07], [0, (ld * 0.24), (p + 0.035)], mats.table_marble, col, root, 0.006, 2);
  by = ((ld / 2) - 0.03);
  sh$box(`${n}_bk`, [(lw * 0.9), 0.02, 1.08], [0, ((ld / 2) - 0.012), (p + 0.54)], tk, col, root, 0.002, 1, null, 'z');
  sh$box(`${n}_gl`, [(lw * 0.7), 0.006, 0.86], [0, (by - 0.002), (p + 0.56)], mats.jali_glow, col, root, 0);
  k = Math.max(3, $int(((lw * 0.74) / 0.13)));
  cell = ((lw * 0.74) / k);
  rows = Math.max(3, $int((0.9 / cell)));
  for (i of $it($range(k))) {
    for (j of $it($range(rows))) {
      [cx, cz] = [(((-lw) * 0.37) + ((i + 0.5) * cell)), ((p + 0.11) + ((j + 0.5) * cell))];
      ring = (() => { const $r = []; const $s40 = (() => { const $r = []; const $s40 = $range(12); for (const q of $it($s40)) { $r.push(((q * $TAU) / 12)); } return $r; })(); for (const a of $it($s40)) { $r.push([(cx + ((Math.cos(a) * cell) * 0.49)), (by - 0.01), (cz + ((Math.sin(a) * cell) * 0.49))]); } return $r; })();
      sh$tube(`${n}_j${i}${j}`, ring, 0.0055, tk, col, root, undefined, 4, true);
      for (a of $it([(lf$PI / 4), ((-lf$PI) / 4)])) {
        [c, s] = [((Math.cos(a) * cell) * 0.5), ((Math.sin(a) * cell) * 0.5)];
        sh$tube(`${n}_x${i}${j}${$fix(a, 1)}`, [[(cx - c), (by - 0.01), (cz - s)], [$add(cx, c), (by - 0.01), $add(cz, s)]], 0.0045, tk, col, root, undefined, 4);
      }
    }
  }
  turned = [[0.036, 0], [0.036, 0.03], [0.024, 0.045], [0.03, 0.08], [0.02, 0.12], [0.024, 0.42], [0.022, 0.8], [0.03, 0.84], [0.02, 0.88], [0.036, 0.93], [0.036, 0.98]];
  for (s of $it([(-1), 1])) {
    sh$lathe(`${n}_pl${s}`, turned, tk, col, root, [((s * lw) * 0.42), ((-ld) * 0.3), p], 16);
    sh$lathe(`${n}_pr${s}`, [[0.026, 0], [0.028, 0.008], [0.026, 0.016]], br, col, root, [((s * lw) * 0.42), ((-ld) * 0.3), (p + 0.835)], 16);
    sh$lathe(`${n}_bch${s}`, [[0.002, 0], [0.002, 0.1]], br, col, root, [((s * lw) * 0.24), ((-ld) * 0.3), (p + 0.86)], 6);
    sh$lathe(`${n}_bell${s}`, [[0.034, 0], [0.03, 0.008], [0.022, 0.035], [0.018, 0.052], [0.004, 0.06]], br, col, root, [((s * lw) * 0.24), ((-ld) * 0.3), (p + 0.8)], 16);
  }
  z = (p + 0.98);
  for ([i, [kx, ky, hh]] of $it($enumerate([[1.0, 1.0, 0.045], [0.94, 0.92, 0.05], [0.74, 0.76, 0.055], [0.54, 0.58, 0.055], [0.34, 0.4, 0.055], [0.18, 0.22, 0.05]]))) {
    sh$box(`${n}_cn${i}`, [((lw * kx) - 0.004), ((ld * ky) - 0.004), hh], [0, ((ld * (1 - ky)) * 0.1), (z + (hh / 2))], tk, col, root, 0.01, 3);
    z = $iadd(z, hh);
  }
  sh$lathe(`${n}_kal`, [[0.016, 0], [0.03, 0.018], [0.026, 0.04], [0.01, 0.052], [0.014, 0.066], [0.001, 0.09]], br, col, root, [0, 0.01, z], 16);
  sh$decor(`${n}_diya`, 'diya', [0, ((-ld) * 0.14), p], col, root, 0.11);
  for (s of $it([(-1), 1])) {
    sh$lathe(`${n}_dy${s}`, [[0.018, 0], [0.03, 0.01], [0.036, 0.022], [0.033, 0.022], [0.001, 0.012]], br, col, root, [((s * lw) * 0.24), ((-ld) * 0.12), p], 16);
    sh$lathe(`${n}_fl${s}`, [[0.001, 0], [0.0055, 0.01], [0.001, 0.028]], mats.lamp_glow, col, root, [((s * lw) * 0.24), ((-ld) * 0.12), (p + 0.016)], 8);
  }
}

function lf$add_curtains(prefix, w, h_top, drop, mats, col, parent, seed = 0, reach = [9.0, 9.0]) {
  let cw, ends, s, x;
  ends = Object.fromEntries((() => { const $r = []; const $s41 = [[(-1), reach[0]], [1, reach[1]]]; for (const [s, r] of $it($s41)) { $r.push([s, Math.max((w / 2), Math.min(((w / 2) + 0.25), (r - 0.07)))]); } return $r; })());
  sh$tube(`${prefix}_rod`, [[(-$ix(ends, (-1))), 0, h_top], [ends[1], 0, h_top]], 0.012, mats.brass, col, parent, undefined, 10);
  for (s of $it([(-1), 1])) {
    sh$lathe(`${prefix}_fin${s}`, [[0.012, 0], [0.022, 0.012], [0.018, 0.032], [0.001, 0.04]], mats.brass, col, parent, [(s * $ix(ends, s)), 0, h_top], 12, undefined, [0, ((s * lf$PI) / 2), 0]);
    sh$tube(`${prefix}_brk${s}`, [[(s * ($ix(ends, s) - 0.05)), 0.075, h_top], [(s * ($ix(ends, s) - 0.05)), 0, h_top]], 0.007, mats.brass, col, parent);
    cw = Math.min(0.46, ((w * 0.27) + 0.12));
    x = (s * (($ix(ends, s) - 0.03) - (cw / 2)));
    sh$curtain(`${prefix}_cur${((s > 0) ? 1 : 0)}`, cw, drop, Math.max(4, $int((cw / 0.075))), 0.034, mats.curtain, col, parent, [x, (-0.004), (h_top - 0.014)], null, $add(seed, s), 0.0);
  }
  sh$curtain(`${prefix}_shr_cur2`, (w + 0.1), (drop - 0.02), Math.max(8, $int((w / 0.095))), 0.014, mats.curtain_sheer, col, parent, [0, 0.04, (h_top - 0.014)], null, (seed + 5));
}

// ---- blender/finishes.py ----------------------------------------------------
const fi$OPPOSITE = ({ north: 'south', south: 'north', east: 'west', west: 'east' });

const fi$BATH_TYPES = new Set(['attached_bath', 'common_bath']);

const fi$COVE_TYPES = new Set(['living', 'drawing', 'family_lounge', 'master_bedroom', 'other_bedroom']);

const fi$TILE_T = 0.009;

const fi$PAINT_T = 0.004;

function fi$_wall_side_of_item(bounds, room_box) {
  let d, long_x;
  d = ({ north: Math.abs((bounds.minZM - room_box.minZM)), south: Math.abs((room_box.maxZM - bounds.maxZM)), west: Math.abs((bounds.minXM - room_box.minXM)), east: Math.abs((room_box.maxXM - bounds.maxXM)) });
  long_x = (bounds.wM >= bounds.dM);
  return $min(($t(long_x) ? ['north', 'south'] : ['west', 'east']), ((s) => $ix(d, s)));
}

function fi$room_face_specs(rooms) {
  let accents, b, counters, it, kind, p, panel, rm, specs;
  specs = [];
  for (rm of $it(rooms)) {
    [accents, panel, counters] = [({}), null, []];
    for (it of $it(($t($get(rm, 'furniture')) ? $get(rm, 'furniture') : []))) {
      [b, kind] = [$get(it, 'bounds'), $get(it, 'kind')];
      if (!$t(b)) {
        continue;
      }
      if (((kind === 'bed') && ($in($get(it, 'facing'), fi$OPPOSITE)))) {
        accents[$ix(fi$OPPOSITE, it.facing)] = ((rm.type === 'master_bedroom') ? 'accent_master' : 'accent_bedroom');
      } else if (((kind === 'tv_unit') && ($in(rm.type, ['living', 'drawing', 'family_lounge'])))) {
        panel = [($t($get(it, 'side')) ? $get(it, 'side') : fi$_wall_side_of_item(b, rm.bbox)), b];
      } else if (($in(kind, ['counter', 'kitchen_counter', 'stove', 'sink']))) {
        counters.push(b);
      }
    }
    for (p of $it(($t($get(rm, 'parts')) ? $get(rm, 'parts') : []))) {
      specs.push(({ type: rm.type, b: p.bounds, accents: accents, panel: panel, counters: counters, items: (() => { const $r = []; const $s1 = $add($list(($t($get(rm, 'furniture')) ? $get(rm, 'furniture') : [])), $list(($t($get(rm, 'extras')) ? $get(rm, 'extras') : []))); for (const f of $it($s1)) { if (!($t($get(f, 'bounds')) && (!$in(f.kind, ['rug', 'art'])))) continue; $r.push(f.bounds); } return $r; })() }));
    }
  }
  return specs;
}

function fi$wall_faces(wall, specs) {
  let b, faces, hi, is_h, lo, p_hi, p_lo, r, s, u0, u1;
  b = wall.bounds;
  is_h = (wall.orientation === 'h');
  [lo, hi] = ($t(is_h) ? ['minXM', 'maxXM'] : ['minZM', 'maxZM']);
  [p_lo, p_hi] = ($t(is_h) ? ['minZM', 'maxZM'] : ['minXM', 'maxXM']);
  faces = [];
  for (s of $it(specs)) {
    r = s.b;
    [u0, u1] = [(Math.max($ix(b, lo), $ix(r, lo)) - $ix(b, lo)), (Math.min($ix(b, hi), $ix(r, hi)) - $ix(b, lo))];
    if (((u1 - u0) < 0.08)) {
      continue;
    }
    if ((Math.abs(($ix(r, p_lo) - $ix(b, p_hi))) < 0.17)) {
      faces.push([1, ($t(is_h) ? 'north' : 'west'), u0, u1, s]);
    } else if ((Math.abs(($ix(b, p_lo) - $ix(r, p_hi))) < 0.17)) {
      faces.push([(-1), ($t(is_h) ? 'south' : 'east'), u0, u1, s]);
    }
  }
  return faces;
}

function fi$drapes_reach_floor(wall, op, specs) {
  let _, b, c, f, half, hi, is_h, lo, ph, pl, s;
  [b, is_h] = [wall.bounds, (wall.orientation === 'h')];
  [c, half] = [$float($ix(op, ($t(is_h) ? 'cxM' : 'czM'))), (($float(op.widthM) / 2) + 0.28)];
  [lo, hi, pl, ph] = ($t(is_h) ? ['minXM', 'maxXM', 'minZM', 'maxZM'] : ['minZM', 'maxZM', 'minXM', 'maxXM']);
  for ([, , , , s] of $it(fi$wall_faces(wall, specs))) {
    for (f of $it(s.items)) {
      if ((($ix(f, lo) < $add(c, half)) && ($ix(f, hi) > (c - half)) && ($ix(f, pl) < ($ix(b, ph) + 0.24)) && ($ix(f, ph) > ($ix(b, pl) - 0.24)))) {
        return false;
      }
    }
  }
  return true;
}

function fi$drape_reach(wall, op, specs) {
  let a, b, c, here, hi, is_h, lo, near, s, z;
  [b, is_h] = [wall.bounds, (wall.orientation === 'h')];
  c = $float($ix(op, ($t(is_h) ? 'cxM' : 'czM')));
  [lo, hi] = ($t(is_h) ? ['minXM', 'maxXM'] : ['minZM', 'maxZM']);
  near = (() => { const $r = []; const $s2 = fi$wall_faces(wall, specs); for (const [, , , , s] of $it($s2)) { $r.push(s); } return $r; })();
  here = $next((() => { const $r = []; const $s3 = near; for (const s of $it($s3)) { if (!($ix(s.b, lo) <= c && c <= $ix(s.b, hi))) continue; $r.push(s); } return $r; })(), null);
  if (!$t(here)) {
    return [9.0, 9.0];
  }
  [a, z] = [$ix(here.b, lo), $ix(here.b, hi)];
  for (s of $it(near)) {
    if (((s.accents === here.accents) && ($ix(s.b, lo) <= (z + 0.02)) && ($ix(s.b, hi) >= (a - 0.02)))) {
      [a, z] = [Math.min(a, $ix(s.b, lo)), Math.max(z, $ix(s.b, hi))];
    }
  }
  return [(c - a), (z - c)];
}

function fi$_rects_minus_openings(u0, u1, v0, v1, openings, pad = 0.0) {
  let a, c, cur, ops, out, s0, s1;
  [out, cur] = [[], u0];
  ops = $sorted((() => { const $r = []; const $s4 = openings; for (const o of $it($s4)) { $r.push([Math.max(u0, ($float(o.localStartM) - pad)), Math.min(u1, ($float(o.localEndM) + pad)), $float($get(o, 'sillM', 0)), ($float($get(o, 'sillM', 0)) + $float($get(o, 'heightM', 9)))]); } return $r; })(), null, false);
  for ([a, c, s0, s1] of $it(ops)) {
    if ((((c - a) < 0.01) || (s0 >= v1) || (s1 <= v0))) {
      continue;
    }
    if ((a > (cur + 0.01))) {
      out.push([cur, a, v0, v1]);
    }
    if ((s0 > (v0 + 0.01))) {
      out.push([a, c, v0, Math.min(s0, v1)]);
    }
    if ((s1 < (v1 - 0.01))) {
      out.push([a, c, s1, v1]);
    }
    cur = Math.max(cur, c);
  }
  if ((cur < (u1 - 0.01))) {
    out.push([cur, u1, v0, v1]);
  }
  return out;
}

function fi$_panel(make_box, name, wall, sign, base, rect, t, mat, col, parent, uv) {
  let b, u0, u1, um, v0, v1, vm, x, z;
  [u0, u1, v0, v1] = rect;
  b = wall.bounds;
  [um, vm] = [($add(u0, u1) / 2), (base + ($add(v0, v1) / 2))];
  if ((wall.orientation === 'h')) {
    z = (((sign > 0) ? b.maxZM : b.minZM) + (sign * ((t / 2) + 0.0005)));
    make_box(name, (u1 - u0), (v1 - v0), t, $add(b.minXM, um), vm, z, mat, col, uv, parent);
  } else {
    x = (((sign > 0) ? b.maxXM : b.minXM) + (sign * ((t / 2) + 0.0005)));
    make_box(name, t, (v1 - v0), (u1 - u0), x, vm, $add(b.minZM, um), mat, col, uv, parent);
  }
}

function fi$apply_wall_finishes(wall, specs, base, mats, col, parent, make_box, prefix = '') {
  let a, axis0, b, c, face, fi, h, hi, i, j, k, key, lo, m, merged, n, no_skirt, ops, p_hi, p_lo, pitch, r, s, side, sign, spans, tag, tb, top, u0, u1, um, w, z0, z1;
  if ($t($get(wall, 'isParapet'))) {
    return ({ neg: [], pos: [] });
  }
  ops = ($t($get(wall, 'openings')) ? $get(wall, 'openings') : []);
  h = $float(wall.heightM);
  b = wall.bounds;
  axis0 = ((wall.orientation === 'h') ? b.minXM : b.minZM);
  no_skirt = ({ neg: [], pos: [] });
  for ([fi, [sign, side, u0, u1, s]] of $it($enumerate(fi$wall_faces(wall, specs)))) {
    tag = `${prefix}${wall.id}_fin${fi}`;
    key = ((sign > 0) ? 'pos' : 'neg');
    if (($in(s.type, fi$BATH_TYPES))) {
      for ([i, r] of $it($enumerate(fi$_rects_minus_openings(u0, u1, 0.026, (h - 0.026), ops)))) {
        fi$_panel(make_box, `${tag}_t${i}`, wall, sign, base, r, fi$TILE_T, mats.wall_tile, col, parent, 1.2);
      }
      $ix(no_skirt, key).push([u0, u1]);
      continue;
    }
    [lo, hi, p_lo, p_hi] = ((wall.orientation === 'h') ? ['minXM', 'maxXM', 'minZM', 'maxZM'] : ['minZM', 'maxZM', 'minXM', 'maxXM']);
    if ($t(s.counters)) {
      face = ((sign > 0) ? $ix(b, p_hi) : $ix(b, p_lo));
      spans = $sorted((() => { const $r = []; const $s5 = s.counters; for (const c of $it($s5)) { if (!(Math.abs((((sign > 0) ? $ix(c, p_lo) : $ix(c, p_hi)) - face)) < 0.2)) continue; $r.push([Math.max(u0, ($ix(c, lo) - axis0)), Math.min(u1, ($ix(c, hi) - axis0))]); } return $r; })(), null, false);
      merged = [];
      for ([a, c] of $it(spans)) {
        if (((c - a) < 0.05)) {
          continue;
        }
        if (($t(merged) && (a <= ($ix(merged, (-1))[1] + 0.05)))) {
          $ix(merged, (-1))[1] = Math.max($ix(merged, (-1))[1], c);
        } else {
          merged.push([a, c]);
        }
      }
      for ([k, [a, c]] of $it($enumerate(merged))) {
        for ([i, r] of $it($enumerate(fi$_rects_minus_openings(a, c, 0.88, 1.52, ops)))) {
          fi$_panel(make_box, `${tag}_k${k}_${i}`, wall, sign, base, r, fi$TILE_T, mats.backsplash, col, parent, 0.52);
        }
      }
    }
    if (($in(side, s.accents))) {
      for ([i, r] of $it($enumerate(fi$_rects_minus_openings(u0, u1, 0.026, (h - 0.024), ops)))) {
        fi$_panel(make_box, `${tag}_a${i}`, wall, sign, base, r, fi$PAINT_T, $ix(mats, $ix(s.accents, side)), col, parent, 2.4);
      }
      if ((((u1 - u0) > 0.75) && !$any((() => { const $r = []; const $s6 = ops; for (const o of $it($s6)) { $r.push((($float(o.localStartM) < u1) && ($float(o.localEndM) > u0))); } return $r; })()))) {
        k = Math.max(2, $int($round(((u1 - u0) / 0.95))));
        w = (((u1 - u0) - (0.14 * (k + 1))) / k);
        for (i of $it($range(k))) {
          a = ((u0 + 0.14) + (i * (w + 0.14)));
          [z0, z1, m] = [0.24, (h - 0.34), 0.022];
          for ([j, r] of $it($enumerate([[a, $add(a, w), z0, $add(z0, m)], [a, $add(a, w), (z1 - m), z1], [a, $add(a, m), $add(z0, m), (z1 - m)], [($add(a, w) - m), $add(a, w), $add(z0, m), (z1 - m)]]))) {
            fi$_panel(make_box, `${tag}_mo${i}${j}`, wall, sign, base, r, 0.015, $ix(mats, $ix(s.accents, side)), col, parent, 2.4);
          }
        }
      }
    }
    if (($t(s.panel) && ($eq(s.panel[0], side)))) {
      tb = s.panel[1];
      [a, c] = [Math.max(u0, (($ix(tb, lo) - axis0) - 0.22)), Math.min(u1, (($ix(tb, hi) - axis0) + 0.22))];
      if ((((c - a) > 0.8) && !$any((() => { const $r = []; const $s7 = ops; for (const o of $it($s7)) { $r.push((($float(o.localStartM) < c) && ($float(o.localEndM) > a))); } return $r; })()))) {
        top = Math.min(2.55, (h - 0.12));
        fi$_panel(make_box, `${tag}_pb`, wall, sign, base, [a, c, 0.12, top], 0.012, mats.wood_walnut, col, parent, 1.0);
        n = Math.max(8, $int(((c - a) / 0.052)));
        pitch = ((c - a) / n);
        for (i of $it($range(n))) {
          um = (a + ((i + 0.5) * pitch));
          fi$_panel(make_box, `${tag}_ps${i}`, wall, sign, base, [(um - (pitch * 0.31)), (um + (pitch * 0.31)), 0.124, (top - 0.004)], 0.028, mats.wood_oak, col, parent, 1.0);
        }
      }
    }
  }
  return no_skirt;
}

function fi$_downlight(name, x, y, z, mats, col, parent) {
  let loc;
  loc = fa$g2b(x, y, z);
  sh$lathe(`${name}_tr`, [[0.03, (-0.0025)], [0.034, (-0.006)], [0.044, (-0.005)], [0.046, 0.001]], mats.ceiling_trim, col, parent, loc, 14, undefined, undefined, undefined, false);
  sh$lathe(`${name}_ln`, [[0.031, 0.003], [0.001, 0.003]], mats.lamp_glow, col, parent, loc, 12, undefined, [3.14159, 0, 0], undefined, false);
}

function fi$build_cove_panel(room, y_ceil, mats, col, parent, make_box, prefix = '') {
  let b, c, cx, cz, d, gap, i, idp, iw, j, kx, kz, ly, n, nx, nz, prim, s, t, tr, w, x, y, yl, z;
  if ((!$t($get(room, 'hasCeiling')) || (room.type === 'open_terrace'))) {
    return null;
  }
  prim = $next((() => { const $r = []; const $s8 = room.parts; for (const p of $it($s8)) { if (!!$t($get(p, 'isExtension'))) continue; $r.push(p); } return $r; })(), room.parts[0]).bounds;
  [w, d, cx, cz] = [prim.wM, prim.dM, prim.cxM, prim.czM];
  n = `${prefix}cove_${room.id}`;
  if (((!$in(room.type, fi$COVE_TYPES)) || (Math.min(w, d) < 2.7))) {
    gap = ((room.type === 'kitchen') ? 1.15 : 1.5);
    [nx, nz] = [Math.max(1, Math.min(3, $round((w / gap)))), Math.max(1, Math.min(3, $round((d / gap))))];
    for (i of $it($range(nx))) {
      for (j of $it($range(nz))) {
        [x, z] = [(cx + ((((i + 0.5) / nx) - 0.5) * w)), (cz + ((((j + 0.5) / nz) - 0.5) * d))];
        if (((room.type === 'dining') && $t($mod(nx, 2)) && $t($mod(nz, 2)) && (i === Math.floor(nx / 2)) && (j === Math.floor(nz / 2)))) {
          continue;
        }
        fi$_downlight(`${n}_s${i}${j}`, x, (y_ceil - 0.024), z, mats, col, parent);
      }
    }
    return null;
  }
  [b, t] = [Math.min(0.48, (Math.min(w, d) * 0.14)), 0.085];
  y = (y_ceil - 0.105);
  c = mats.ceiling;
  make_box(`${n}_n`, w, t, b, cx, y, ((cz - (d / 2)) + (b / 2)), c, col, 2.2, parent);
  make_box(`${n}_s`, w, t, b, cx, y, ((cz + (d / 2)) - (b / 2)), c, col, 2.2, parent);
  make_box(`${n}_w`, b, t, (d - (2 * b)), ((cx - (w / 2)) + (b / 2)), y, cz, c, col, 2.2, parent);
  make_box(`${n}_e`, b, t, (d - (2 * b)), ((cx + (w / 2)) - (b / 2)), y, cz, c, col, 2.2, parent);
  [iw, idp, tr] = [(w - (2 * b)), (d - (2 * b)), mats.ceiling_trim];
  ly = ((y + (t / 2)) + 0.006);
  for (s of $it([(-1), 1])) {
    make_box(`${n}_mx${s}`, iw, 0.016, 0.012, cx, ((y - (t / 2)) + 0.018), (cz + (s * ((idp / 2) - 0.006))), tr, col, 1.0, parent);
    make_box(`${n}_mz${s}`, 0.012, 0.016, (idp - 0.024), (cx + (s * ((iw / 2) - 0.006))), ((y - (t / 2)) + 0.018), cz, tr, col, 1.0, parent);
    make_box(`${n}_lx${s}`, (iw + 0.1), 0.01, 0.014, cx, ly, (cz + (s * ((idp / 2) + 0.05))), mats.cove_glow, col, 1.0, parent);
    make_box(`${n}_lz${s}`, 0.014, 0.01, (idp + 0.08), (cx + (s * ((iw / 2) + 0.05))), ly, cz, mats.cove_glow, col, 1.0, parent);
  }
  [kx, kz] = [Math.max(2, $round((w / 1.45))), Math.max(2, $round((d / 1.45)))];
  yl = ((y - (t / 2)) - 0.0005);
  for (i of $it($range(kx))) {
    for (s of $it([(-1), 1])) {
      fi$_downlight(`${n}_dx${i}${s}`, (cx + ((((i + 0.5) / kx) - 0.5) * w)), yl, (cz + (s * ((d / 2) - (b / 2)))), mats, col, parent);
    }
  }
  for (j of $it($range(1, (kz - 1)))) {
    for (s of $it([(-1), 1])) {
      fi$_downlight(`${n}_dz${j}${s}`, (cx + (s * ((w / 2) - (b / 2)))), yl, (cz + ((((j + 0.5) / kz) - 0.5) * d)), mats, col, parent);
    }
  }
}

function fi$apply_facade(wall, facing, base, mats, col, parent, make_box, specs = []) {
  let a, b, c, h, i, k, length, main, ops, r, si, sign, spans, u, u0, u1, v, v0, v1, wins;
  if ($t($get(wall, 'isParapet'))) {
    return null;
  }
  sign = (($in(facing, ['south', 'east'])) ? 1 : (-1));
  if (($get(wall, 'kind') === 'terrace_boundary')) {
    if ((!$eq(wall.orientation, (($in(facing, ['north', 'south'])) ? 'h' : 'v')))) {
      return null;
    }
    if (!$any((() => { const $r = []; const $s9 = fi$wall_faces(wall, specs); for (const [sg, , , , s] of $it($s9)) { $r.push(((s.type === 'open_terrace') && ($eq(sg, sign)))); } return $r; })())) {
      return null;
    }
  } else if ((($get(wall, 'kind') !== 'external') || (!$eq($get(wall, 'side'), facing)))) {
    return null;
  }
  b = wall.bounds;
  length = ((wall.orientation === 'h') ? b.wM : b.dM);
  ops = ($t($get(wall, 'openings')) ? $get(wall, 'openings') : []);
  h = ($float(wall.heightM) - 0.16);
  main = $next((() => { const $r = []; const $s10 = ops; for (const o of $it($s10)) { if (!($t($get(o, 'isMainEntrance')) || $t($get(o, 'isMainUpperEntry')) || $t($get(o, 'isTerraceDoor')))) continue; $r.push(o); } return $r; })(), null);
  if ($t(main)) {
    [u0, u1] = [Math.max(0.0, ($float(main.localStartM) - 0.75)), Math.min(length, ($float(main.localEndM) + 0.75))];
    for ([i, r] of $it($enumerate(fi$_rects_minus_openings(u0, u1, 0.0, h, ops)))) {
      fi$_panel(make_box, `${wall.id}_stone${i}`, wall, sign, base, r, 0.022, mats.stone_clad, col, parent, 1.5);
    }
    spans = [[0.0, u0], [u1, length]];
    for ([k, u] of $it($enumerate([($float(main.localStartM) - 0.36), ($float(main.localEndM) + 0.36)]))) {
      if (((0.1 < u && u < (length - 0.1)) && !$any((() => { const $r = []; const $s11 = ops; for (const o of $it($s11)) { $r.push((($float(o.localStartM) - 0.1) < u && u < ($float(o.localEndM) + 0.1))); } return $r; })()))) {
        fi$_panel(make_box, `${wall.id}_wl${k}`, wall, sign, base, [(u - 0.045), (u + 0.045), 1.72, 2.0], 0.1, mats.railing, col, parent, 1.0);
        for (v of $it([1.712, 2.0])) {
          fi$_panel(make_box, `${wall.id}_wg${k}${v}`, wall, sign, base, [(u - 0.032), (u + 0.032), v, (v + 0.008)], 0.085, mats.lamp_glow, col, parent, 1.0);
        }
      }
    }
  } else {
    spans = [[0.0, length]];
  }
  wins = (() => { const $r = []; const $s12 = ops; for (const o of $it($s12)) { if (!($get(o, 'kind') === 'window')) continue; $r.push(o); } return $r; })();
  if ($t(wins)) {
    v0 = $min((() => { const $r = []; const $s13 = wins; for (const o of $it($s13)) { $r.push($float(o.sillM)); } return $r; })(), null);
    v1 = $max((() => { const $r = []; const $s14 = wins; for (const o of $it($s14)) { $r.push(($float(o.sillM) + $float(o.heightM))); } return $r; })(), null);
    for ([si, [a, c]] of $it($enumerate(spans))) {
      if ((((c - a) < 0.5) || !$any((() => { const $r = []; const $s15 = wins; for (const o of $it($s15)) { $r.push((($float(o.localStartM) < c) && ($float(o.localEndM) > a))); } return $r; })()))) {
        continue;
      }
      for ([i, r] of $it($enumerate(fi$_rects_minus_openings(a, c, v0, v1, ops)))) {
        fi$_panel(make_box, `${wall.id}_hpl${si}_${i}`, wall, sign, base, r, 0.016, mats.facade_wood, col, parent, 1.6);
      }
    }
  }
}

// ---- blender/exterior.py ----------------------------------------------------
const ex$RAIL_BASE_H = 0.4;

function ex$balcony_rail(name, make_box, is_h, line, u0, u1, y0, height, mats, col, parent) {
  let hi, i, lo, n, pitch, put, u;
  n = Math.max(1, $int($round(((u1 - u0) / 1.15))));
  [lo, hi] = [($add(y0, ex$RAIL_BASE_H) + 0.068), $add(y0, height)];
  pitch = ((u1 - u0) / n);
  put = (tag, u, w, y, h, t, mat, bevel = 0.0) => {
    if ($t(is_h)) {
      make_box(`${name}_${tag}`, w, h, t, u, y, line, mat, col, 1.0, parent, bevel);
    } else {
      make_box(`${name}_${tag}`, t, h, w, line, y, u, mat, col, 1.0, parent, bevel);
    }
  };
  for (i of $it($range((n + 1)))) {
    u = Math.min(Math.max((u0 + (i * pitch)), (u0 + 0.022)), (u1 - 0.022));
    put(`post${i}`, u, 0.032, ($add(lo, hi) / 2), (hi - lo), 0.032, mats.railing);
  }
  for (i of $it($range(n))) {
    put(`gl${i}`, (u0 + ((i + 0.5) * pitch)), (pitch - 0.075), (($add(lo, hi) / 2) - 0.01), ((hi - lo) - 0.11), 0.01, mats.balcony_glass);
  }
  put('hand', ($add(u0, u1) / 2), (u1 - u0), (hi + 0.018), 0.036, 0.062, mats.railing, 0.008);
}

function ex$porch_lights(name, plate, y_soffit, avoid, mats, col, parent) {
  let d, i, j, nx, nz, w, x, z;
  [w, d] = [plate.wM, plate.dM];
  if ((Math.min(w, d) < 0.9)) {
    return null;
  }
  [nx, nz] = [Math.max(1, Math.min(4, $round((w / 2.3)))), Math.max(1, Math.min(3, $round((d / 2.3))))];
  for (i of $it($range(nx))) {
    for (j of $it($range(nz))) {
      [x, z] = [(plate.minXM + ((w * (i + 0.5)) / nx)), (plate.minZM + ((d * (j + 0.5)) / nz))];
      if (!$any((() => { const $r = []; const $s1 = avoid; for (const b of $it($s1)) { $r.push((((b.minXM - 0.2) < x && x < (b.maxXM + 0.2)) && ((b.minZM - 0.2) < z && z < (b.maxZM + 0.2)))); } return $r; })())) {
        fi$_downlight(`${name}_${i}${j}`, x, y_soffit, z, mats, col, parent);
      }
    }
  }
}

function ex$gate_lantern(name, x, y, z, mats, col, parent) {
  let root, sx, sy;
  root = fa$make_empty_group(name, fa$g2b(x, y, z), col, parent);
  sh$box(`${name}_b`, [0.1, 0.1, 0.018], [0, 0, 0.009], mats.railing, col, root);
  sh$box(`${name}_g`, [0.066, 0.066, 0.13], [0, 0, 0.083], mats.cove_glow, col, root, 0.004, 1);
  for (sx of $it([(-1), 1])) {
    for (sy of $it([(-1), 1])) {
      sh$box(`${name}_p${sx}${sy}`, [0.01, 0.01, 0.13], [(sx * 0.043), (sy * 0.043), 0.083], mats.railing, col, root, 0);
    }
  }
  sh$box(`${name}_t`, [0.12, 0.12, 0.016], [0, 0, 0.156], mats.railing, col, root);
}

function ex$planting_beds(pb, wall_t, facing, avoid, mats, col, parent) {
  let clear, depth, edge, hi, i, inward, is_h, k, ln, lo, mid, n, p0, p1, pc, r, ri, root, run, runs, s, shells, step, total, u, x;
  is_h = ($in(facing, ['north', 'south']));
  [lo, hi] = ($t(is_h) ? [pb.minXM, pb.maxXM] : [pb.minZM, pb.maxZM]);
  edge = $ix(({ north: $add(pb.minZM, wall_t), south: (pb.maxZM - wall_t), west: $add(pb.minXM, wall_t), east: (pb.maxXM - wall_t) }), facing);
  inward = (($in(facing, ['north', 'west'])) ? 1 : (-1));
  [depth, step] = [0.4, 0.42];
  [p0, p1] = $sorted([(edge + (inward * 0.012)), (edge + (inward * (0.012 + depth)))], null, false);
  clear = (u) => {
    let a, b, r, rp0, rp1, ru0, ru1;
    [a, b] = [(u - (step / 2)), (u + (step / 2))];
    for (r of $it(avoid)) {
      [ru0, ru1, rp0, rp1] = ($t(is_h) ? [r.minXM, r.maxXM, r.minZM, r.maxZM] : [r.minZM, r.maxZM, r.minXM, r.maxXM]);
      if ((((ru0 - 0.1) < b) && ((ru1 + 0.1) > a) && ((rp0 - 0.05) < p1) && ((rp1 + 0.05) > p0))) {
        return false;
      }
    }
    return true;
  };
  [u, run, runs] = [(($add(lo, wall_t) + 0.25) + (step / 2)), [], []];
  while ((u < (((hi - wall_t) - 0.25) - (step / 2)))) {
    if ($t(clear(u))) {
      run.push(u);
    } else if ($t(run)) {
      runs.push(run);
      run = [];
    }
    u = $iadd(u, step);
  }
  runs = (() => { const $r = []; const $s2 = $add(runs, [run]); for (const r of $it($s2)) { if (!($len(r) >= 2)) continue; $r.push(r); } return $r; })();
  total = 0;
  for ([ri, r] of $it($enumerate(runs))) {
    r = $slice(r, null, Math.max(0, (26 - total)), null);
    if (($len(r) < 2)) {
      break;
    }
    total += $len(r);
    [mid, ln, pc] = [($add(r[0], $ix(r, (-1))) / 2), (($ix(r, (-1)) - r[0]) + step), ($add(p0, p1) / 2)];
    root = fa$make_empty_group(`hedge_${ri}`, ($t(is_h) ? fa$g2b(mid, 0.012, pc) : fa$g2b(pc, 0.012, mid)), col, parent);
    root.rotation_euler = [0, 0, ($t(is_h) ? 0 : (Math.PI / 2))];
    n = root.name;
    for (s of $it([(-1), 1])) {
      sh$box(`${n}_k${s}`, [ln, 0.045, 0.13], [0, (s * ((depth / 2) - 0.022)), 0.065], mats.compound_cap, col, root, 0.006, 1);
      sh$box(`${n}_e${s}`, [0.045, (depth - 0.09), 0.13], [(s * ((ln / 2) - 0.022)), 0, 0.065], mats.compound_cap, col, root, 0.006, 1);
    }
    sh$box(`${n}_soil`, [(ln - 0.09), (depth - 0.09), 0.09], [0, 0, 0.055], mats.bark, col, root, 0);
    shells = [];
    for (i of $it($range($len(r)))) {
      x = (((-ln) / 2) + (step * (i + 0.5)));
      k = (1 + (0.12 * Math.sin(((i * 2.3) + ri))));
      shells.push([x, 0.0, (0.31 + (0.03 * Math.sin((i * 1.7)))), (0.2 * k)]);
      sh$loft(`${n}_c${i}`, (() => { const $r = []; const $s3 = [[0.7, 0.1], [1.0, 0.24], [0.9, 0.36], [0.4, 0.44]]; for (const [a, z] of $it($s3)) { $r.push(sh$oval((0.19 * a), (0.13 * a), z, 10)); } return $r; })(), mats.foliage_dark, col, root, [x, 0, 0]);
    }
    fo$build_leaf_cloud(`${n}_leafA`, shells, (85 * $len(r)), 0.075, mats.foliage_dark, col, root, (11 + ri));
    fo$build_leaf_cloud(`${n}_leafB`, shells, (85 * $len(r)), 0.068, mats.foliage_light, col, root, (31 + ri));
  }
}

function ex$car(root, length, width, mats, col) {
  let L, W, a, at, dark, glass, i, k, n, paint, plan_ring, q, r, s, section, side, x, z;
  [n, L, W] = [root.name, (length * 0.465), (width * 0.43)];
  [paint, dark] = [mats.car_body, mats.appliance_black];
  section = (x, w, z0, z1) => {
    let a, c, i, ring, s, shoulder, y, z, zz;
    ring = [];
    for (i of $it($range(28))) {
      a = (($TAU * i) / 28);
      [c, s] = [Math.cos(a), Math.sin(a)];
      y = $copysign((Math.abs(c) ** 0.42), c);
      z = $copysign((Math.abs(s) ** 0.5), s);
      zz = (($add(z0, z1) / 2) + ((z * (z1 - z0)) / 2));
      shoulder = ((1.0 - (0.1 * (Math.max(0.0, ((zz - 0.72) / 0.35)) ** 1.5))) - (0.05 * Math.max(0.0, ((0.42 - zz) / 0.2))));
      ring.push([(x * L), (((y * w) * W) * shoulder), zz]);
    }
    return ring;
  };
  sh$loft(`${n}_body`, (() => { const $r = []; const $s4 = [[(-1.0), 0.8, 0.46, 0.84], [(-0.985), 0.9, 0.36, 0.96], [(-0.93), 0.965, 0.28, 1.02], [(-0.7), 1.0, 0.25, 1.04], [(-0.2), 1.0, 0.24, 1.03], [0.3, 1.0, 0.24, 1.02], [0.46, 0.995, 0.24, 1.0], [0.7, 0.98, 0.25, 0.95], [0.88, 0.94, 0.28, 0.88], [0.965, 0.87, 0.33, 0.79], [1.0, 0.76, 0.42, 0.68]]; for (const s of $it($s4)) { $r.push(section(...s)); } return $r; })(), paint, col, root);
  plan_ring = (x0, x1, w, z, p = 5.0) => {
    let cx, rx;
    [cx, rx] = [(($add(x0, x1) / 2) * L), (((x1 - x0) / 2) * L)];
    return (() => { const $r = []; const $s5 = sh$oval(rx, (w * W), 0, 36, p); for (const [x, y, ] of $it($s5)) { $r.push([$add(cx, x), y, z]); } return $r; })();
  };
  sh$loft(`${n}_cabin`, [plan_ring((-0.955), 0.47, 0.87, 0.96), plan_ring((-0.9), 0.33, 0.84, 1.14), plan_ring((-0.82), 0.12, 0.765, 1.44)], mats.car_glass, col, root);
  sh$loft(`${n}_roof`, [plan_ring((-0.835), 0.135, 0.775, 1.435), plan_ring((-0.84), 0.11, 0.775, 1.47), plan_ring((-0.78), 0.03, 0.7, 1.505)], paint, col, root);
  glass = [plan_ring((-0.955), 0.47, 0.87, 0.96), plan_ring((-0.9), 0.33, 0.84, 1.14), plan_ring((-0.82), 0.12, 0.765, 1.44)];
  for (s of $it([(-1), 1])) {
    for ([k, [i, r]] of $it($enumerate([[5, 0.03], [9, 0.026], [11, 0.026], [14, 0.042]]))) {
      sh$tube(`${n}_pl${k}${s}`, (() => { const $r = []; const $s6 = glass; for (const ring of $it($s6)) { $r.push($ix(ring, ((s > 0) ? i : (-i)))); } return $r; })(), r, (($in(k, [0, 3])) ? paint : dark), col, root, undefined, 8);
    }
    sh$tube(`${n}_rack${s}`, [[((-0.74) * L), ((s * 0.62) * W), 1.49], [((-0.7) * L), ((s * 0.62) * W), 1.535], [((-0.02) * L), ((s * 0.62) * W), 1.535], [(0.02 * L), ((s * 0.62) * W), 1.49]], 0.012, mats.chrome, col, root, undefined, 8);
    for (x of $it([(-0.6), (-0.23), 0.33])) {
      sh$box(`${n}_dl${x}${s}`, [0.006, 0.006, 0.56], [(x * L), ((s * W) * 0.992), 0.66], dark, col, root, 0);
    }
    for (x of $it([(-0.5), (-0.12)])) {
      sh$box(`${n}_dh${x}${s}`, [0.17, 0.028, 0.024], [(x * L), ((s * W) * 0.985), 0.88], mats.chrome, col, root, 0.008, 2);
    }
    sh$box(`${n}_sill${s}`, [(1.05 * L), 0.05, 0.1], [0, ((s * W) * 0.955), 0.285], dark, col, root, 0.015, 2);
    sh$box(`${n}_mira${s}`, [0.05, 0.16, 0.03], [(0.3 * L), ((s * W) * 0.9), 1.02], dark, col, root, 0.008, 2);
    sh$box(`${n}_mir${s}`, [0.1, 0.17, 0.12], [(0.3 * L), (s * ((W * 0.9) + 0.13)), 1.06], paint, col, root, 0.03, 3);
    sh$box(`${n}_hl${s}`, [0.1, 0.34, 0.075], [(0.945 * L), ((s * W) * 0.62), 0.755], mats.headlamp, col, root, 0.022, 3, [0, 0, ((-s) * 0.32)]);
    sh$box(`${n}_fog${s}`, [0.05, 0.16, 0.05], [(0.955 * L), ((s * W) * 0.62), 0.44], dark, col, root, 0.012, 2, [0, 0, ((-s) * 0.25)]);
    sh$box(`${n}_tl${s}`, [0.05, 0.32, 0.11], [((-0.985) * L), ((s * W) * 0.66), 0.86], mats.tail_lamp, col, root, 0.018, 2, [0, 0, (s * 0.12)]);
    for (x of $it([(-0.62), 0.62])) {
      at = [(x * L), (s * (W - 0.1)), 0.335];
      side = [(((-s) * Math.PI) / 2), 0, 0];
      sh$lathe(`${n}_ar${x}${s}`, [[0.395, 0.0], [0.395, 0.098], [0.345, 0.108], [0.34, 0.02]], dark, col, root, at, 28, undefined, side);
      sh$lathe(`${n}_ty${x}${s}`, [[0.2, 0.006], [0.315, 0.006], [0.332, 0.03], [0.332, 0.105], [0.315, 0.128], [0.225, 0.128], [0.215, 0.095]], mats.car_wheel, col, root, at, 28, undefined, side, undefined, false);
      sh$lathe(`${n}_rm${x}${s}`, [[0.215, 0.05], [0.222, 0.118], [0.21, 0.122], [0.2, 0.06], [0.001, 0.055]], dark, col, root, at, 24, undefined, side, undefined, false);
      for (q of $it($range(5))) {
        a = ((q * $TAU) / 5);
        sh$box(`${n}_sp${x}${s}${q}`, [0.185, 0.02, 0.046], [(at[0] + (Math.cos(a) * 0.108)), (at[1] + (s * 0.104)), (at[2] + (Math.sin(a) * 0.108))], mats.chrome, col, root, 0.006, 2, [0, (-a), 0]);
      }
      sh$lathe(`${n}_hb${x}${s}`, [[0.04, 0.09], [0.036, 0.12], [0.001, 0.124]], mats.chrome, col, root, at, 14, undefined, side);
    }
  }
  sh$box(`${n}_gr`, [0.05, (1.0 * W), 0.13], [(0.985 * L), 0, 0.62], dark, col, root, 0.02, 2);
  for (z of $it([0.585, 0.62, 0.655])) {
    sh$box(`${n}_gb${z}`, [0.055, (0.96 * W), 0.01], [(0.99 * L), 0, z], mats.chrome, col, root, 0.003, 1);
  }
  sh$box(`${n}_pf`, [0.02, 0.44, 0.1], [(1.005 * L), 0, 0.47], mats.ceramic, col, root, 0.004, 1);
  sh$box(`${n}_pr`, [0.02, 0.44, 0.1], [((-1.005) * L), 0, 0.66], mats.ceramic, col, root, 0.004, 1);
}

// ---- blender/room_styling.py ------------------------------------------------
const rs$DOORS = ['door', 'main_door', 'open_arch'];

const rs$PI = Math.PI;

function rs$_rect(cx, cz, w, d) {
  return ({ minXM: (cx - (w / 2)), maxXM: (cx + (w / 2)), minZM: (cz - (d / 2)), maxZM: (cz + (d / 2)), cxM: cx, czM: cz, wM: w, dM: d });
}

function rs$_hit(a, b, pad = 0.0) {
  return (((Math.min(a.maxXM, b.maxXM) - Math.max(a.minXM, b.minXM)) > (-pad)) && ((Math.min(a.maxZM, b.maxZM) - Math.max(a.minZM, b.minZM)) > (-pad)));
}

function rs$_inside(r, parts, inset = 0.02) {
  return $any((() => { const $r = []; const $s1 = parts; for (const p of $it($s1)) { $r.push((($add(p.minXM, inset) <= r.minXM) && (r.maxXM <= (p.maxXM - inset)) && ($add(p.minZM, inset) <= r.minZM) && (r.maxZM <= (p.maxZM - inset)))); } return $r; })());
}

class rs$Room {
  constructor(rm, walls) {
    let is_h, op, ow, w, wb;
    this.rm = rm;
    this.parts = (() => { const $r = []; const $s2 = rm.parts; for (const p of $it($s2)) { $r.push(p.bounds); } return $r; })();
    this.prim = $next((() => { const $r = []; const $s3 = rm.parts; for (const p of $it($s3)) { if (!!$t($get(p, 'isExtension'))) continue; $r.push(p); } return $r; })(), rm.parts[0]).bounds;
    this.items = (() => { const $r = []; const $s4 = ($t($get(rm, 'furniture')) ? $get(rm, 'furniture') : []); for (const f of $it($s4)) { if (!$t($get(f, 'bounds'))) continue; $r.push(f); } return $r; })();
    this.taken = (() => { const $r = []; const $s5 = this.items; for (const f of $it($s5)) { $r.push(f.bounds); } return $r; })();
    [this.doors, this.spans] = [[], []];
    for (w of $it(walls)) {
      [wb, is_h] = [w.bounds, (w.orientation === 'h')];
      if (!$any((() => { const $r = []; const $s6 = this.parts; for (const p of $it($s6)) { $r.push(rs$_hit(wb, p, 0.17)); } return $r; })())) {
        continue;
      }
      for (op of $it(($t($get(w, 'openings')) ? $get(w, 'openings') : []))) {
        if ((($in($get(op, 'kind'), rs$DOORS)) || $t($get(op, 'isMainEntrance')))) {
          ow = ($float(op.widthM) + 0.16);
          this.doors.push(rs$_rect($float(op.cxM), $float(op.czM), ($t(is_h) ? ow : 1.9), ($t(is_h) ? 1.9 : ow)));
        }
      }
      this.spans = $iadd(this.spans, this._wall_faces(w));
    }
  }
  _wall_faces(w) {
    let a, b, cur, cuts, hi, is_h, lo, out, p, ph, pl, plane, side, u0, u1, wb;
    [wb, is_h, out] = [w.bounds, (w.orientation === 'h'), []];
    if ($t($get(w, 'isParapet'))) {
      return out;
    }
    [lo, hi, pl, ph] = ($t(is_h) ? ['minXM', 'maxXM', 'minZM', 'maxZM'] : ['minZM', 'maxZM', 'minXM', 'maxXM']);
    for (p of $it(this.parts)) {
      [u0, u1] = [Math.max($ix(wb, lo), $ix(p, lo)), Math.min($ix(wb, hi), $ix(p, hi))];
      if (((u1 - u0) < 0.4)) {
        continue;
      }
      if ((Math.abs(($ix(p, pl) - $ix(wb, ph))) < 0.17)) {
        [side, plane] = [($t(is_h) ? 'north' : 'west'), $ix(wb, ph)];
      } else if ((Math.abs(($ix(wb, pl) - $ix(p, ph))) < 0.17)) {
        [side, plane] = [($t(is_h) ? 'south' : 'east'), $ix(wb, pl)];
      } else {
        continue;
      }
      cuts = $sorted((() => { const $r = []; const $s7 = ($t($get(w, 'openings')) ? $get(w, 'openings') : []); for (const o of $it($s7)) { $r.push([(($float($ix(o, ($t(is_h) ? 'cxM' : 'czM'))) - ($float(o.widthM) / 2)) - 0.1), (($float($ix(o, ($t(is_h) ? 'cxM' : 'czM'))) + ($float(o.widthM) / 2)) + 0.1)]); } return $r; })(), null, false);
      cur = u0;
      for ([a, b] of $it($add(cuts, [[u1, u1]]))) {
        if (((Math.min(a, u1) - cur) > 0.4)) {
          out.push([side, plane, cur, Math.min(a, u1)]);
        }
        cur = Math.max(cur, b);
      }
    }
    return out;
  }
  free(r, pad = 0.04) {
    return $and(rs$_inside(r, this.parts), () => $and(!$any((() => { const $r = []; const $s9 = this.taken; for (const t of $it($s9)) { $r.push(rs$_hit(r, t, pad)); } return $r; })()), () => !$any((() => { const $r = []; const $s8 = this.doors; for (const d of $it($s8)) { $r.push(rs$_hit(r, d)); } return $r; })())));
  }
  on_wall(side, u0, u1, near = null) {
    let a, b, plane, s;
    for ([s, plane, a, b] of $it(this.spans)) {
      if ((($eq(s, side)) && (a <= (u0 + 0.01)) && (b >= (u1 - 0.01)) && ((near == null) || (Math.abs((plane - near)) < 0.5)))) {
        return plane;
      }
    }
    return null;
  }
  add(kind, r, facing, kw = {}) {
    this.taken.push(r);
    $setdefault(this.rm, 'extras', []).push(({ kind: kind, bounds: r, facing: facing, ...kw }));
  }
}

const rs$OPP = ({ north: 'south', south: 'north', east: 'west', west: 'east' });

const rs$VEC = ({ north: [0, (-1)], south: [0, 1], east: [1, 0], west: [(-1), 0] });

function rs$_front(item) {
  return ($t($get(item, 'facing')) ? $get(item, 'facing') : $get(rs$OPP, ($t($get(item, 'side')) ? $get(item, 'side') : 'north'), 'south'));
}

function rs$_style_bedroom(R) {
  let a, along_z, b, bed, best, bl, bw, c, d, f, hor, k, nx, nz, p, plane, r, s, score, side, st, stand, t, u, vx, vz, w, want;
  bed = $next((() => { const $r = []; const $s10 = R.items; for (const i of $it($s10)) { if (!(i.kind === 'bed')) continue; $r.push(i); } return $r; })(), null);
  if (!$t(bed)) {
    return null;
  }
  bed['isMaster'] = (R.rm.type === 'master_bedroom');
  [b, f] = [bed.bounds, rs$_front(bed)];
  [vx, vz] = $ix(rs$VEC, f);
  along_z = (vz !== 0);
  st = (() => { const $r = []; const $s11 = R.items; for (const i of $it($s11)) { if (!(i.kind === 'side_table')) continue; $r.push(i); } return $r; })();
  if (($len(st) === 1)) {
    s = st[0].bounds;
    r = ($t(along_z) ? rs$_rect(((2 * b.cxM) - s.cxM), s.czM, s.wM, s.dM) : rs$_rect(s.cxM, ((2 * b.czM) - s.czM), s.wM, s.dM));
    if ($t(R.free(r, 0.0))) {
      R.add('side_table', r, f);
    }
  }
  for (t of $it(st)) {
    t['facing'] = ($t($get(t, 'facing')) ? $get(t, 'facing') : f);
  }
  [bw, bl] = ($t(along_z) ? [b.wM, b.dM] : [b.dM, b.wM]);
  want = rs$_rect((b.cxM + (vx * 0.42)), (b.czM + (vz * 0.42)), ...($t(along_z) ? [(bw + 1.05), (bl * 0.86)] : [(bl * 0.86), (bw + 1.05)]));
  rs$_add_rug(R, want, (() => { const $r = []; const $s12 = R.items; for (const i of $it($s12)) { if (!(i !== bed)) continue; $r.push(i); } return $r; })());
  best = null;
  for ([side, plane, a, c] of $it(R.spans)) {
    for (w of $it([1.05, 0.9])) {
      if (((c - a) < (w + 0.06))) {
        continue;
      }
      for (k of $it($range(9))) {
        u = (((a + 0.03) + (w / 2)) + (((((c - a) - w) - 0.06) * k) / 8));
        [nx, nz] = $ix(rs$VEC, $ix(rs$OPP, side));
        d = 0.42;
        p = (plane + ($add(nx, nz) * ((d / 2) + 0.025)));
        hor = ($in(side, ['north', 'south']));
        r = ($t(hor) ? rs$_rect(u, p, w, d) : rs$_rect(p, u, d, w));
        stand = rs$_rect((r.cxM + (nx * 0.62)), (r.czM + (nz * 0.62)), ($t(hor) ? (w * 0.9) : 0.75), ($t(hor) ? 0.75 : (w * 0.9)));
        if (($t(R.free(r)) && $t(rs$_inside(stand, R.parts, 0)) && !$any((() => { const $r = []; const $s13 = R.taken; for (const t of $it($s13)) { $r.push(rs$_hit(stand, t)); } return $r; })()))) {
          score = (((w * 2) - (Math.abs((k - 4)) * 0.02)) + ((!$eq(side, $ix(rs$OPP, f))) ? 0.4 : 0.0));
          if (((best == null) || (score > best[0]))) {
            best = [score, r, $ix(rs$OPP, side)];
          }
        }
      }
    }
  }
  if ($t(best)) {
    R.add('dressing_table', best[1], best[2]);
  }
  rs$_corner_plants(R, 1, 'calathea');
  rs$_wall_art(R, f, ($t(along_z) ? b.cxM : b.czM), 2);
}

function rs$_style_lounge(R) {
  let along_z, b, c, cx, cz, f, face, k, off, push, r, rd, rw, s, sd, sofas, sw, t, table, th, u, vx, vz, want;
  sofas = (() => { const $r = []; const $s14 = R.items; for (const i of $it($s14)) { if (!(i.kind === 'sofa')) continue; $r.push(i); } return $r; })();
  table = $next((() => { const $r = []; const $s15 = R.items; for (const i of $it($s15)) { if (!(i.kind === 'coffee_table')) continue; $r.push(i); } return $r; })(), null);
  if ($t(sofas)) {
    s = sofas[0];
    [b, f] = [s.bounds, rs$_front(s)];
    [vx, vz] = $ix(rs$VEC, f);
    along_z = (vz !== 0);
    [sw, sd] = ($t(along_z) ? [b.wM, b.dM] : [b.dM, b.wM]);
    t = ($t(table) ? table.bounds : rs$_rect((b.cxM + (vx * ((sd / 2) + 0.75))), (b.czM + (vz * ((sd / 2) + 0.75))), 0.1, 0.1));
    [rw, rd] = [(sw + 0.95), 2.05];
    c = (((sd / 2) - 0.3) + (rd / 2));
    want = rs$_rect((b.cxM + (vx * c)), (b.czM + (vz * c)), ...($t(along_z) ? [rw, rd] : [rd, rw]));
    rs$_add_rug(R, want, (() => { const $r = []; const $s16 = R.items; for (const i of $it($s16)) { if (!(!$in(i.kind, ['sofa', 'coffee_table']))) continue; $r.push(i); } return $r; })());
    th = (($t(along_z) ? t.wM : t.dM) / 2);
    for (k of $it([(-1), 1])) {
      off = (k * (Math.max(th, ((sw / 2) - 0.25)) + 0.58));
      for (push of $it([0.12, 0.35, 0.6])) {
        cx = ($add(t.cxM, ($t(along_z) ? off : 0)) + (vx * push));
        cz = ($add(t.czM, ($t(along_z) ? 0 : off)) + (vz * push));
        r = rs$_rect(cx, cz, 0.78, 0.78);
        if ($t(R.free(r, 0.1))) {
          face = ($t(along_z) ? ((k > 0) ? 'west' : 'east') : ((k > 0) ? 'north' : 'south'));
          R.add('armchair', r, face, { yaw: (((0.22 * k) * $add(vx, vz)) * ($t(along_z) ? (-1) : 1)) });
          break;
        }
      }
    }
    for (k of $it([1, (-1)])) {
      off = (k * ((sw / 2) + 0.24));
      r = rs$_rect(($add(b.cxM, ($t(along_z) ? off : 0)) - (vx * ((sd / 2) - 0.24))), ($add(b.czM, ($t(along_z) ? 0 : off)) - (vz * ((sd / 2) - 0.24))), 0.34, 0.34);
      u = ($t(along_z) ? b.cxM : b.czM);
      if (($t(R.free(r, 0.02)) && (R.on_wall($ix(rs$OPP, f), (u - 0.3), (u + 0.3), ($t(along_z) ? r.czM : r.cxM)) != null))) {
        R.add('floor_lamp', r, f);
        break;
      }
    }
    rs$_wall_art(R, f, ($t(along_z) ? b.cxM : b.czM), 3, b);
  }
  rs$_consoles(R);
  rs$_corner_plants(R, 2, 'calathea');
}

function rs$_consoles(R) {
  let a, c, d, hor, k, left, nx, nz, p, path, plane, q, r, side, tv, u, w;
  left = (((R.rm.bbox.wM * R.rm.bbox.dM) > 30) ? 2 : 1);
  tv = (() => { const $r = []; const $s17 = R.items; for (const i of $it($s17)) { if (!(i.kind === 'tv_unit')) continue; $r.push(rs$_front(i)); } return $r; })();
  for ([side, plane, a, c] of $it($sorted(R.spans, ((s) => (s[2] - s[3])), false))) {
    if ((!$t(left) || ((c - a) < 2.1))) {
      return null;
    }
    if (($in($ix(rs$OPP, side), tv))) {
      continue;
    }
    [hor, [nx, nz]] = [($in(side, ['north', 'south'])), $ix(rs$VEC, $ix(rs$OPP, side))];
    [u, d, w] = [($add(a, c) / 2), 0.36, 1.3];
    p = (plane + ($add(nx, nz) * ((d / 2) + 0.025)));
    r = ($t(hor) ? rs$_rect(u, p, w, d) : rs$_rect(p, u, d, w));
    path = rs$_rect((r.cxM + (nx * 0.68)), (r.czM + (nz * 0.68)), ($t(hor) ? w : 0.9), ($t(hor) ? 0.9 : w));
    if (($t(R.free(r, 0.1)) && !$any((() => { const $r = []; const $s18 = R.taken; for (const t of $it($s18)) { $r.push(rs$_hit(path, t)); } return $r; })()))) {
      R.add('console', r, $ix(rs$OPP, side));
      for (k of $it((((c - a) > 2.6) ? [(-1), 0, 1] : [(-0.5), 0.5]))) {
        q = ($t(hor) ? rs$_rect((u + (k * 0.68)), plane, 0.59, 0.02) : rs$_rect(plane, (u + (k * 0.68)), 0.02, 0.59));
        if (!$any((() => { const $r = []; const $s19 = R.rm.extras; for (const e of $it($s19)) { $r.push(((e.kind === 'art') ? rs$_hit(e.bounds, q, 0.05) : (e.kind === 'art'))); } return $r; })())) {
          R.rm.extras.push(({ kind: 'art', bounds: q, facing: $ix(rs$OPP, side) }));
        }
      }
      left -= 1;
    }
  }
}

function rs$_add_rug(R, want, avoid) {
  let b, cuts, i, k, part, x0, x1, z0, z1;
  part = $max(R.parts, ((p) => (Math.max(0, (Math.min(p.maxXM, want.maxXM) - Math.max(p.minXM, want.minXM))) * Math.max(0, (Math.min(p.maxZM, want.maxZM) - Math.max(p.minZM, want.minZM))))));
  [x0, x1] = [Math.max(want.minXM, (part.minXM + 0.12)), Math.min(want.maxXM, (part.maxXM - 0.12))];
  [z0, z1] = [Math.max(want.minZM, (part.minZM + 0.12)), Math.min(want.maxZM, (part.maxZM - 0.12))];
  for (i of $it(avoid)) {
    b = i.bounds;
    if (!$t(rs$_hit(rs$_rect(($add(x0, x1) / 2), ($add(z0, z1) / 2), (x1 - x0), (z1 - z0)), b, 0.03))) {
      continue;
    }
    cuts = [[((b.maxXM + 0.05) - x0), 'x0'], [((x1 - b.minXM) + 0.05), 'x1'], [((b.maxZM + 0.05) - z0), 'z0'], [((z1 - b.minZM) + 0.05), 'z1']];
    k = $min(cuts, null)[1];
    if ((k === 'x0')) {
      x0 = (b.maxXM + 0.05);
    } else if ((k === 'x1')) {
      x1 = (b.minXM - 0.05);
    } else if ((k === 'z0')) {
      z0 = (b.maxZM + 0.05);
    } else {
      z1 = (b.minZM - 0.05);
    }
  }
  if ((((x1 - x0) > 1.1) && ((z1 - z0) > 0.9))) {
    $setdefault(R.rm, 'extras', []).push(({ kind: 'rug', bounds: rs$_rect(($add(x0, x1) / 2), ($add(z0, z1) / 2), (x1 - x0), (z1 - z0)), facing: 'south' }));
  }
}

function rs$_corner_plants(R, count, plant) {
  let corner, p, r, sx, sz;
  p = $max(R.parts, ((q) => (q.wM * q.dM)));
  for ([sx, sz] of $it([[1, 1], [(-1), (-1)], [1, (-1)], [(-1), 1]])) {
    if (!$t(count)) {
      return null;
    }
    r = rs$_rect((p.cxM + (sx * ((p.wM / 2) - 0.44))), (p.czM + (sz * ((p.dM / 2) - 0.44))), 0.5, 0.5);
    corner = ((R.on_wall(((sx > 0) ? 'east' : 'west'), r.minZM, r.maxZM, r.cxM) != null) && (R.on_wall(((sz > 0) ? 'south' : 'north'), r.minXM, r.maxXM, r.czM) != null));
    if (($t(corner) && $t(R.free(r, 0.06)))) {
      R.add('plant', r, 'south', { plant: plant });
      count -= 1;
    }
  }
}

function rs$_wall_art(R, front, u, count, near = null) {
  let band, c, half, hor, i, pitch, plane, r, side;
  side = ($t(near) ? $ix(rs$OPP, front) : front);
  pitch = 0.66;
  half = ((pitch * count) / 2);
  plane = R.on_wall(side, (u - half), $add(u, half));
  if ((plane == null)) {
    return null;
  }
  hor = ($in(side, ['north', 'south']));
  band = ($t(hor) ? rs$_rect(u, plane, (2 * half), 0.5) : rs$_rect(plane, u, 0.5, (2 * half)));
  if ($any((() => { const $r = []; const $s20 = R.items; for (const i of $it($s20)) { $r.push((($in(i.kind, ['wardrobe', 'tv_unit', 'altar', 'fridge'])) ? rs$_hit(i.bounds, band) : ($in(i.kind, ['wardrobe', 'tv_unit', 'altar', 'fridge'])))); } return $r; })())) {
    return null;
  }
  if ($any((() => { const $r = []; const $s21 = $get(R.rm, 'extras', []); for (const e of $it($s21)) { $r.push(((e.kind === 'dressing_table') ? rs$_hit(e.bounds, band) : (e.kind === 'dressing_table'))); } return $r; })())) {
    return null;
  }
  for (i of $it($range(count))) {
    c = (u + ((i - ((count - 1) / 2)) * pitch));
    r = ($t(hor) ? rs$_rect(c, plane, 0.59, 0.02) : rs$_rect(plane, c, 0.02, 0.59));
    $setdefault(R.rm, 'extras', []).push(({ kind: 'art', bounds: r, facing: $ix(rs$OPP, side) }));
  }
}

function rs$style_rooms(scene) {
  let R, c, fl, items, rm;
  for (fl of $it(scene.floors)) {
    for (rm of $it($get(fl, 'rooms', []))) {
      rm['extras'] = [];
      items = ($t($get(rm, 'furniture')) ? $get(rm, 'furniture') : []);
      for (c of $it(items)) {
        if (($in(c.kind, ['counter', 'kitchen_counter']))) {
          c['onTop'] = (() => { const $r = []; const $s22 = items; for (const o of $it($s22)) { if (!(($in(o.kind, ['sink', 'stove'])) && ((c.bounds.minXM - 0.05) <= o.bounds.cxM && o.bounds.cxM <= (c.bounds.maxXM + 0.05)) && ((c.bounds.minZM - 0.05) <= o.bounds.czM && o.bounds.czM <= (c.bounds.maxZM + 0.05)))) continue; $r.push(({ kind: o.kind, bounds: o.bounds })); } return $r; })();
        }
      }
      R = new rs$Room(rm, ($t($get(rm, 'walls')) ? $get(rm, 'walls') : ($t($get(fl, 'walls')) ? $get(fl, 'walls') : [])));
      if (($in(rm.type, ['master_bedroom', 'other_bedroom']))) {
        rs$_style_bedroom(R);
      } else if (($in(rm.type, ['living', 'drawing', 'family_lounge']))) {
        rs$_style_lounge(R);
      } else if ((rm.type === 'dining')) {
        rs$_corner_plants(R, 1, 'anthurium');
      }
    }
  }
}

function rs$_plant(root, plant, mats, col) {
  let n;
  n = root.name;
  sh$lathe(`${n}_pot`, [[0.125, 0.0], [0.135, 0.01], [0.175, 0.2], [0.185, 0.34], [0.18, 0.36], [0.168, 0.36], [0.165, 0.325], [0.001, 0.325]], mats.ceramic, col, root, undefined, 30);
  sh$lathe(`${n}_soil`, [[0.166, 0.328], [0.1, 0.336], [0.001, 0.34]], mats.bark, col, root, undefined, 18, undefined, undefined, undefined, false);
  sh$decor(`${n}_leaf`, plant, [0, 0, 0.33], col, root, ((plant === 'calathea') ? 0.56 : 0.35), 0.8);
}

function rs$_armchair(root, mats, col) {
  let a, dip, i, inner, k, n, outer, rings, sx, sy, th, w, z, zz;
  n = root.name;
  w = 0.72;
  for (sx of $it([(-1), 1])) {
    for (sy of $it([(-1), 1])) {
      sh$lathe(`${n}_l${sx}${sy}`, [[0.01, 0], [0.017, 0.2]], mats.wood_walnut, col, root, [(sx * 0.26), (sy * 0.24), 0], 8);
    }
  }
  rings = [];
  for ([z, k, th] of $it([[0.19, 0.9, 0.05], [0.22, 0.97, 0.075], [0.42, 1.0, 0.085], [0.6, 1.03, 0.08], [0.68, 1.04, 0.062], [0.705, 1.03, 0.03]])) {
    [outer, inner] = [[], []];
    for (i of $it($range(23))) {
      a = ((-0.62) + (((rs$PI + 1.24) * i) / 22));
      dip = ((z > 0.5) ? (1.0 - (0.32 * Math.max(0.0, (-Math.sin(a))))) : 1.0);
      zz = (0.42 + ((z - 0.42) * ((z > 0.42) ? dip : 1)));
      outer.push([((((w / 2) * k) * Math.cos(a)) * 0.96), (((((w / 2) * k) * Math.sin(a)) * 0.94) - 0.01), zz]);
      inner.push([(((((w / 2) * k) - th) * Math.cos(a)) * 0.96), ((((((w / 2) * k) - th) * Math.sin(a)) * 0.94) - 0.01), zz]);
    }
    rings.push($add(outer, $slice(inner, null, null, (-1))));
  }
  sh$loft(`${n}_shell`, rings, mats.leather_tan, col, root);
  sh$lathe(`${n}_base`, [[0.29, 0.19], [0.31, 0.21], [0.31, 0.3]], mats.leather_tan, col, root, [0, (-0.01), 0], 28, undefined, undefined, true);
  sh$soft(`${n}_seat`, 'seat_a', [0.56, 0.6, 0.17], [0, (-0.035), 0.36], mats.leather_tan, col, root, null, mats.leather_tan, 0.0045);
  sh$soft(`${n}_cush`, 'lumbar', [0.44, 0.28, 0.13], [0, 0.15, 0.55], mats.cushion_cream, col, root, [1.25, 0, 0], mats.cushion_cream, 0.003);
}

function rs$_floor_lamp(root, mats, col) {
  let n;
  n = root.name;
  sh$lathe(`${n}_b`, [[0.145, 0], [0.145, 0.012], [0.018, 0.022]], mats.brass, col, root, undefined, 28);
  sh$tube(`${n}_s`, [[0, 0, 0.02], [0, 0, 1.42]], 0.008, mats.brass, col, root, undefined, 8);
  sh$lathe(`${n}_bulb`, [[0.012, 0.0], [0.032, 0.035], [0.022, 0.065], [0.001, 0.075]], mats.lamp_glow, col, root, [0, 0, 1.4], 10);
  sh$lathe(`${n}_sh`, [[0.165, 0], [0.135, 0.26]], mats.lamp_shade, col, root, [0, 0, 1.33], 30, undefined, undefined, undefined, false);
}

function rs$build_extras(room, y_top, mats, col, parent, off = [0, 0]) {
  let b, e, h, i, kind, ld, lw, me, n, root, rot, w, y, z;
  for ([i, e] of $it($enumerate(($t($get(room, 'extras')) ? $get(room, 'extras') : [])))) {
    [b, kind] = [e.bounds, e.kind];
    rot = fa$_facing_yaw_blender(e.facing);
    root = fa$make_empty_group(`extra_${room.id}_${kind}_${i}`, fa$g2b(b.cxM, (y_top + 0.026), b.czM), col, parent, ({ furnitureKind: kind, roomId: room.id }));
    root.rotation_euler = [0, 0, $add(rot, $get(e, 'yaw', 0.0))];
    [lw, ld] = fa$_local_dims_for_rot(b.wM, b.dM, rot);
    n = root.name;
    if ((kind === 'rug')) {
      sh$slab(`${n}_bd`, lw, ld, 0.009, [0, 0, 0.0045], mats.rug_border, col, root, 40, 0.003, 44);
      sh$slab(`${n}_in`, (lw - 0.16), (ld - 0.16), 0.011, [0, 0, 0.0055], mats.rug, col, root, 40, 0.004, 44);
    } else if ((kind === 'plant')) {
      rs$_plant(root, e.plant, mats, col);
    } else if ((kind === 'armchair')) {
      rs$_armchair(root, mats, col);
    } else if ((kind === 'floor_lamp')) {
      rs$_floor_lamp(root, mats, col);
    } else if ((kind === 'art')) {
      sh$decor(`${n}_f`, 'frame', [0, (-0.016), 1.33], col, root);
      [w, h, z, y] = [0.257, 0.382, (1.33 + 0.4205), (-0.0175)];
      me = sh$mesh_from_arrays(`${n}_a`, [[(-w), y, (z - h)], [w, y, (z - h)], [w, y, $add(z, h)], [(-w), y, $add(z, h)]], [0, 1, 2, 3], [0], [[0, 0], [1, 0], [1, 1], [0, 1]], false);
      sh$_finish(`${n}_a`, me, [0, 0, 0], $ix(mats, `art_${$mod(i, 3)}`), col, root);
    } else if ((kind === 'side_table')) {
      lf$side_table(root, lw, ld, mats, col);
    } else if ((kind === 'console')) {
      lf$console(root, lw, ld, mats, col);
    } else if ((kind === 'dressing_table')) {
      lf$dressing_table(root, lw, ld, mats, col);
    }
  }
}

function rs$build_pendants(room, y_top, y_ceil, mats, col, parent, fan_at = null, prefix = '') {
  let along_x, spread, t, x, y, z;
  t = $next((() => { const $r = []; const $s23 = ($t($get(room, 'furniture')) ? $get(room, 'furniture') : []); for (const f of $it($s23)) { if (!(f.kind === 'dining_table')) continue; $r.push(f.bounds); } return $r; })(), null);
  if ((!$t(t) || !$t($get(room, 'hasCeiling')))) {
    return null;
  }
  along_x = (t.wM >= t.dM);
  spread = (Math.max(t.wM, t.dM) * 0.27);
  if (($t(fan_at) && (Math.hypot((fan_at[0] - t.cxM), (fan_at[1] - t.czM)) < (0.95 + spread)))) {
    return null;
  }
  [x, y, z] = fa$g2b(t.cxM, (y_top + 0.026), t.czM);
  lf$pendants(`${prefix}pend_${room.id}`, x, y, (y_ceil - 0.024), (z + 0.76), spread, along_x, mats, col, parent);
}

// ---- blender/wall_junctions.py ----------------------------------------------
const wj$MAX_VOID_M = 0.25;

function wj$_uniq(vals, tol = 0.004) {
  let out, v;
  out = [];
  for (v of $it($sorted(vals, null, false))) {
    if ((!$t(out) || ((v - $ix(out, (-1))) > tol))) {
      out.push(v);
    }
  }
  return out;
}

function wj$_find_voids(floor) {
  let cx, cz, e, ea, every, hit, n, parts, s, solid, voids, w, walls, x0, x1, xs, z0, z1, zs;
  walls = (() => { const $r = []; const $s1 = $get(floor, 'walls', []); for (const w of $it($s1)) { if (!!$t($get(w, 'isParapet'))) continue; $r.push(w); } return $r; })();
  solid = $add((() => { const $r = []; const $s2 = walls; for (const w of $it($s2)) { $r.push(w.bounds); } return $r; })(), (() => { const $r = []; const $s3 = ($t($get(floor, 'cornerPillars')) ? $get(floor, 'cornerPillars') : []); for (const c of $it($s3)) { $r.push(({ minXM: (c.cxM - (c.wM / 2)), maxXM: (c.cxM + (c.wM / 2)), minZM: (c.czM - (c.dM / 2)), maxZM: (c.czM + (c.dM / 2)) })); } return $r; })());
  parts = (() => { const $r = []; const $s4 = $get(floor, 'parts', []); for (const p of $it($s4)) { $r.push(p.bounds); } return $r; })();
  every = $add(solid, parts);
  if (!$t(every)) {
    return [];
  }
  xs = wj$_uniq((() => { const $r = []; const $s5 = every; for (const b of $it($s5)) { const $s6 = [b.minXM, b.maxXM]; for (const v of $it($s6)) { $r.push(v); } } return $r; })());
  zs = wj$_uniq((() => { const $r = []; const $s7 = every; for (const b of $it($s7)) { const $s8 = [b.minZM, b.maxZM]; for (const v of $it($s8)) { $r.push(v); } } return $r; })());
  hit = (rects, x, z) => {
    return $any((() => { const $r = []; const $s9 = rects; for (const r of $it($s9)) { $r.push(((r.minXM < x && x < r.maxXM) && (r.minZM < z && z < r.maxZM))); } return $r; })());
  };
  voids = [];
  for ([x0, x1] of $it($zip(xs, $slice(xs, 1, null, null)))) {
    if (((x1 - x0) > wj$MAX_VOID_M)) {
      continue;
    }
    for ([z0, z1] of $it($zip(zs, $slice(zs, 1, null, null)))) {
      if (((z1 - z0) > wj$MAX_VOID_M)) {
        continue;
      }
      [cx, cz] = [($add(x0, x1) / 2), ($add(z0, z1) / 2)];
      if ($t(hit(every, cx, cz))) {
        continue;
      }
      e = 0.02;
      [w, ea] = [hit(solid, (x0 - e), cz), hit(solid, $add(x1, e), cz)];
      [n, s] = [hit(solid, cx, (z0 - e)), hit(solid, cx, $add(z1, e))];
      if (($add($add($add(w, ea), n), s) >= 2)) {
        voids.push([x0, x1, z0, z1, ((($t(w) || $t(ea)) && !($t(n) && $t(s) && !($t(w) && $t(ea)))) ? 'h' : 'v')]);
      }
    }
  }
  return voids;
}

function wj$seal_wall_junctions(scene_data) {
  let fl, i, orient, piece, rm, total, x0, x1, z0, z1;
  total = 0;
  for (fl of $it($get(scene_data, 'floors', []))) {
    for ([i, [x0, x1, z0, z1, orient]] of $it($enumerate(wj$_find_voids(fl)))) {
      piece = ({ id: `int_seal_f${fl.floorIndex}_${i}`, kind: 'internal', orientation: orient, isParapet: false, side: null, roomIds: [], openings: [], heightM: fl.clearWallHeightM, bounds: ({ minXM: x0, maxXM: x1, minZM: z0, maxZM: z1, cxM: ($add(x0, x1) / 2), czM: ($add(z0, z1) / 2), wM: (x1 - x0), dM: (z1 - z0) }) });
      fl.walls.push(piece);
      total += 1;
      for (rm of $it($get(fl, 'rooms', []))) {
        if ($any((() => { const $r = []; const $s10 = $get(rm, 'parts', []); for (const p of $it($s10)) { $r.push((((p.bounds.minXM - 0.13) < x1) && ((p.bounds.maxXM + 0.13) > x0) && ((p.bounds.minZM - 0.13) < z1) && ((p.bounds.maxZM + 0.13) > z0))); } return $r; })())) {
          if ((($get(rm, 'walls') != null) && (rm.walls !== fl.walls))) {
            rm.walls.push(piece);
          }
        }
      }
    }
  }
  return total;
}

// ---- blender/architectural_builder.py ---------------------------------------
const ab$FAN_ROOM_TYPES = new Set(['living', 'family_lounge', 'drawing', 'dining', 'master_bedroom', 'other_bedroom']);

const ab$WOOD_MATS = new Set(['Mat_Door_Frame', 'Mat_Door_Panel', 'Mat_Main_Door_Panel', 'Mat_Wood_Walnut', 'Mat_Wood_Oak']);

const ab$SKIRTING_H = 0.095;

const ab$SKIRTING_T = 0.014;

const ab$TILE_TOP_OFFSET = 0.025;

function ab$_unique_coords(vals, tol = 0.005) {
  let out, s, v;
  s = $sorted(vals, null, false);
  out = [];
  for (v of $it(s)) {
    if ((!$t(out) || ((v - $ix(out, (-1))) > tol))) {
      out.push(v);
    }
  }
  return out;
}

function ab$_subtract_intervals(lo, hi, cov, min_keep = 0.04) {
  let a, b, clean, cur, res;
  clean = $sorted((() => { const $r = []; const $s1 = cov; for (const [a, b] of $it($s1)) { if (!((Math.min(hi, b) - Math.max(lo, a)) > 0.005)) continue; $r.push([Math.max(lo, a), Math.min(hi, b)]); } return $r; })(), null, false);
  res = [];
  cur = lo;
  for ([a, b] of $it(clean)) {
    if ((a > (cur + 0.005))) {
      res.push([cur, a]);
    }
    cur = Math.max(cur, b);
  }
  if ((hi > (cur + 0.005))) {
    res.push([cur, hi]);
  }
  return (() => { const $r = []; const $s2 = res; for (const [a, b] of $it($s2)) { if (!((b - a) >= min_keep)) continue; $r.push([a, b]); } return $r; })();
}

function ab$_merge_spans(spans, tol = 0.015) {
  let a, b, merged, ss;
  if (!$t(spans)) {
    return [];
  }
  ss = $sorted(spans, null, false);
  merged = [[ss[0][0], ss[0][1]]];
  for ([a, b] of $it($slice(ss, 1, null, null))) {
    if ((a <= $add($ix(merged, (-1))[1], tol))) {
      $ix(merged, (-1))[1] = Math.max($ix(merged, (-1))[1], b);
    } else {
      merged.push([a, b]);
    }
  }
  return (() => { const $r = []; const $s3 = merged; for (const [a, b] of $it($s3)) { $r.push([a, b]); } return $r; })();
}

function ab$disjoint_union_rects(raw_rects) {
  let c, filled, ix, iz, nx, nz, out, plates, r, used, xe, xs, ze, zs;
  plates = (() => { const $r = []; const $s4 = raw_rects; for (const r of $it($s4)) { if (!($t(r) && ((r.maxXM - r.minXM) > 0.005) && ((r.maxZM - r.minZM) > 0.005))) continue; $r.push(r); } return $r; })();
  if (!$t(plates)) {
    return [];
  }
  xs = ab$_unique_coords((() => { const $r = []; const $s5 = plates; for (const p of $it($s5)) { const $s6 = [p.minXM, p.maxXM]; for (const v of $it($s6)) { $r.push(v); } } return $r; })());
  zs = ab$_unique_coords((() => { const $r = []; const $s7 = plates; for (const p of $it($s7)) { const $s8 = [p.minZM, p.maxZM]; for (const v of $it($s8)) { $r.push(v); } } return $r; })());
  [nx, nz] = [($len(xs) - 1), ($len(zs) - 1)];
  if (((nx <= 0) || (nz <= 0))) {
    return [];
  }
  filled = (() => { const $r = []; const $s9 = $range(nz); for (const iz of $it($s9)) { $r.push((() => { const $r = []; const $s10 = $range(nx); for (const ix of $it($s10)) { $r.push($any((() => { const $r = []; const $s11 = plates; for (const p of $it($s11)) { $r.push(((p.minXM <= ($add($ix(xs, ix), $ix(xs, (ix + 1))) / 2) && ($add($ix(xs, ix), $ix(xs, (ix + 1))) / 2) <= p.maxXM) && (p.minZM <= ($add($ix(zs, iz), $ix(zs, (iz + 1))) / 2) && ($add($ix(zs, iz), $ix(zs, (iz + 1))) / 2) <= p.maxZM))); } return $r; })())); } return $r; })()); } return $r; })();
  used = (() => { const $r = []; const $s12 = $range(nz); for (const _ of $it($s12)) { $r.push($rep([false], nx)); } return $r; })();
  out = [];
  for (iz of $it($range(nz))) {
    for (ix of $it($range(nx))) {
      if ((!$t($ix($ix(filled, iz), ix)) || $t($ix($ix(used, iz), ix)))) {
        continue;
      }
      xe = (ix + 1);
      while (((xe < nx) && $t($ix($ix(filled, iz), xe)) && !$t($ix($ix(used, iz), xe)))) {
        xe += 1;
      }
      ze = (iz + 1);
      while (((ze < nz) && $all((() => { const $r = []; const $s13 = $range(ix, xe); for (const k of $it($s13)) { $r.push(($t($ix($ix(filled, ze), k)) ? !$t($ix($ix(used, ze), k)) : $ix($ix(filled, ze), k))); } return $r; })()))) {
        ze += 1;
      }
      for (r of $it($range(iz, ze))) {
        for (c of $it($range(ix, xe))) {
          $ix(used, r)[c] = true;
        }
      }
      out.push(({ minXM: $ix(xs, ix), maxXM: $ix(xs, xe), minZM: $ix(zs, iz), maxZM: $ix(zs, ze), wM: ($ix(xs, xe) - $ix(xs, ix)), dM: ($ix(zs, ze) - $ix(zs, iz)), cxM: ($add($ix(xs, ix), $ix(xs, xe)) / 2), czM: ($add($ix(zs, iz), $ix(zs, ze)) / 2) }));
    }
  }
  return out;
}

function ab$_clamp_plate(b, pad, plot_bounds) {
  let x0, x1, z0, z1;
  [x0, x1] = [(b.minXM - pad), $add(b.maxXM, pad)];
  [z0, z1] = [(b.minZM - pad), $add(b.maxZM, pad)];
  if ($t(plot_bounds)) {
    x0 = Math.max(x0, plot_bounds.minXM);
    x1 = Math.min(x1, plot_bounds.maxXM);
    z0 = Math.max(z0, plot_bounds.minZM);
    z1 = Math.min(z1, plot_bounds.maxZM);
  }
  return ({ minXM: x0, maxXM: x1, minZM: z0, maxZM: z1, wM: Math.max(0.05, (x1 - x0)), dM: Math.max(0.05, (z1 - z0)), cxM: ($add(x0, x1) / 2), czM: ($add(z0, z1) / 2) });
}

function ab$_resolve_skirting_sides(wall, floor_parts_by_id) {
  let _is_enclosed, b, info, is_h, kind, matched_any, neg_enc, out, pos_enc, r_ids, r_mid, rid, side, tp, w_mid;
  if ($t($get(wall, 'isParapet'))) {
    return [];
  }
  is_h = (wall.orientation === 'h');
  kind = $get(wall, 'kind', '');
  side = $get(wall, 'side');
  r_ids = ($t($get(wall, 'roomIds')) ? $get(wall, 'roomIds') : []);
  _is_enclosed = (rid) => {
    let tp;
    tp = $get(floor_parts_by_id, rid);
    return ((tp != null) && (tp !== 'open_terrace'));
  };
  if ((kind === 'external')) {
    if (($t(r_ids) && !$any((() => { const $r = []; const $s14 = r_ids; for (const rid of $it($s14)) { $r.push(_is_enclosed(rid)); } return $r; })()))) {
      return [];
    }
    if ($t(is_h)) {
      return ((side === 'north') ? ['pos'] : ((side === 'south') ? ['neg'] : []));
    }
    return ((side === 'west') ? ['pos'] : ((side === 'east') ? ['neg'] : []));
  }
  if ((kind === 'terrace_boundary')) {
    return [];
  }
  b = wall.bounds;
  w_mid = ($t(is_h) ? b.czM : b.cxM);
  neg_enc = false;
  pos_enc = false;
  matched_any = false;
  for (rid of $it(r_ids)) {
    info = $get(floor_parts_by_id, `__bounds__${rid}`);
    tp = $get(floor_parts_by_id, rid);
    if ((!$t(info) || (tp == null))) {
      continue;
    }
    matched_any = true;
    r_mid = ($t(is_h) ? info.czM : info.cxM);
    if ((r_mid < w_mid)) {
      if ((tp !== 'open_terrace')) {
        neg_enc = true;
      }
    } else if ((tp !== 'open_terrace')) {
      pos_enc = true;
    }
  }
  if (!$t(matched_any)) {
    return ['neg', 'pos'];
  }
  out = [];
  if ($t(neg_enc)) {
    out.push('neg');
  }
  if ($t(pos_enc)) {
    out.push('pos');
  }
  return $tuple(out);
}

function ab$_build_wall_and_openings(wall, base_elev_m, mats, col, colliders, doors_meta, windows_meta, floor_index, parent = null, id_prefix = '', skirting_sides = [], allow_curtain = true, face_specs = []) {
  let b, band_y, cap_y, cursor, e_sign, edge, floor_cuts, idx_s, is_ext, is_h, is_parapet, kind, length_m, mat, no_skirt, off, op, ops, out_s, pos, push_seg, railed, s_sign, seg_l, side_tag, sk_spans, sk_y, skin, thick_m, top_y, u0, u1, u_mid, uv_scale, wall_h, wid;
  b = wall.bounds;
  is_h = (wall.orientation === 'h');
  length_m = ($t(is_h) ? b.wM : b.dM);
  thick_m = ($t(is_h) ? b.dM : b.wM);
  wall_h = $float(wall.heightM);
  is_parapet = $t($get(wall, 'isParapet'));
  is_ext = ($in(wall.kind, ['external', 'terrace_boundary']));
  mat = ($t(is_parapet) ? mats.parapet : ($t(is_ext) ? mats.wall_exterior : mats.wall_interior));
  uv_scale = ($t(is_ext) ? 2.6 : 2.4);
  wid = `${id_prefix}${wall.id}`;
  skin = (thick_m + ($t(is_parapet) ? 0.004 : 0.0));
  railed = ($t(is_parapet) ? ((floor_index > 0) ? (wall_h > 0.75) : (floor_index > 0)) : is_parapet);
  push_seg = (u0, u1, v0, v1, solid = true, tag = 'seg') => {
    let cd, cw, cx, cz, line, seg_h, seg_len, start, u_mid, y_mid;
    [seg_len, seg_h] = [(u1 - u0), (v1 - v0)];
    if (((seg_len <= 0.004) || (seg_h <= 0.004))) {
      return null;
    }
    u_mid = ($add(u0, u1) / 2);
    y_mid = (base_elev_m + ($add(v0, v1) / 2));
    if (($t(railed) && ($in(tag, ['full', 'pier'])))) {
      seg_h = ex$RAIL_BASE_H;
      y_mid = (base_elev_m + (seg_h / 2));
      start = ($t(is_h) ? b.minXM : b.minZM);
      line = ($t(is_h) ? b.czM : b.cxM);
      [cw, cd] = ($t(is_h) ? [(seg_len + 0.004), (thick_m + 0.056)] : [(thick_m + 0.056), (seg_len + 0.004)]);
      ab$make_uv_box(`${wid}_kcap_${$fix(u0, 2)}`, cw, 0.065, cd, ($t(is_h) ? $add(start, u_mid) : line), ($add(base_elev_m, seg_h) + 0.0335), ($t(is_h) ? line : $add(start, u_mid)), mats.compound_cap, col, 1.0, parent, 0.006);
      ex$balcony_rail(`${wid}_rail_${$fix(u0, 2)}`, ab$make_uv_box, is_h, line, $add(start, u0), $add(start, u1), base_elev_m, wall_h, mats, col, parent);
    }
    if ($t(is_h)) {
      cx = $add(b.minXM, u_mid);
      ab$make_uv_box(`${wid}_${tag}_${$fix(u0, 2)}_${$fix(v0, 2)}`, seg_len, seg_h, skin, cx, y_mid, b.czM, mat, col, uv_scale, parent);
      if (($t(solid) && (v0 < 1.8) && (v1 > 0.3) && (colliders != null))) {
        colliders.push(({ minX: $round($add(b.minXM, u0), 4), maxX: $round($add(b.minXM, u1), 4), minZ: $round(b.minZM, 4), maxZ: $round(b.maxZM, 4), minY: $round($add(base_elev_m, v0), 4), maxY: $round($add(base_elev_m, v1), 4), floorIndex: floor_index }));
      }
    } else {
      cz = $add(b.minZM, u_mid);
      ab$make_uv_box(`${wid}_${tag}_${$fix(u0, 2)}_${$fix(v0, 2)}`, skin, seg_h, seg_len, b.cxM, y_mid, cz, mat, col, uv_scale, parent);
      if (($t(solid) && (v0 < 1.8) && (v1 > 0.3) && (colliders != null))) {
        colliders.push(({ minX: $round(b.minXM, 4), maxX: $round(b.maxXM, 4), minZ: $round($add(b.minZM, u0), 4), maxZ: $round($add(b.minZM, u1), 4), minY: $round($add(base_elev_m, v0), 4), maxY: $round($add(base_elev_m, v1), 4), floorIndex: floor_index }));
      }
    }
  };
  ops = $sorted((() => { const $r = []; const $s15 = ($t($get(wall, 'openings')) ? $get(wall, 'openings') : []); for (const op of $it($s15)) { if (!(($float(op.localEndM) - $float(op.localStartM)) > 0.05)) continue; $r.push(({ ...op, u0: Math.max(0.0, Math.min(length_m, $float(op.localStartM))), u1: Math.max(0.0, Math.min(length_m, $float(op.localEndM))) })); } return $r; })(), ((o) => o.u0), false);
  if (!$t(ops)) {
    push_seg(0.0, length_m, 0.0, wall_h, true, 'full');
  } else {
    cursor = 0.0;
    for (op of $it(ops)) {
      if ((op.u0 > (cursor + 0.005))) {
        push_seg(cursor, op.u0, 0.0, wall_h, true, 'pier');
      }
      if (($float($get(op, 'sillM', 0)) > 0.01)) {
        push_seg(op.u0, op.u1, 0.0, Math.min($float(op.sillM), wall_h), true, 'sill');
      }
      top_y = Math.min(wall_h, ($float($get(op, 'sillM', 0)) + $float($get(op, 'heightM', wall_h))));
      if ((top_y < (wall_h - 0.01))) {
        push_seg(op.u0, op.u1, top_y, wall_h, false, 'lint');
      }
      cursor = Math.max(cursor, op.u1);
    }
    if ((cursor < (length_m - 0.005))) {
      push_seg(cursor, length_m, 0.0, wall_h, true, 'pier');
    }
  }
  no_skirt = fi$apply_wall_finishes(wall, face_specs, base_elev_m, mats, col, parent, ab$make_uv_box, id_prefix);
  if (($t(skirting_sides) && !$t(is_parapet))) {
    floor_cuts = (() => { const $r = []; const $s16 = ops; for (const op of $it($s16)) { if (!($float($get(op, 'sillM', 0)) < 0.14)) continue; $r.push([(op.u0 - 0.012), (op.u1 + 0.012)]); } return $r; })();
    sk_y = (($add(base_elev_m, ab$TILE_TOP_OFFSET) + 0.001) + (ab$SKIRTING_H * 0.5));
    for (side_tag of $it(skirting_sides)) {
      s_sign = ((side_tag === 'neg') ? (-1.0) : 1.0);
      sk_spans = ab$_subtract_intervals(0.0, length_m, $sorted($add(floor_cuts, $ix(no_skirt, side_tag)), null, false), 0.06);
      for ([idx_s, [u0, u1]] of $it($enumerate(sk_spans))) {
        seg_l = (u1 - u0);
        u_mid = ($add(u0, u1) * 0.5);
        if ($t(is_h)) {
          ab$make_uv_box(`${wid}_sk_${side_tag}_${idx_s}`, seg_l, ab$SKIRTING_H, ab$SKIRTING_T, $add(b.minXM, u_mid), sk_y, (b.czM + (s_sign * (((thick_m * 0.5) + (ab$SKIRTING_T * 0.5)) + 0.001))), mats.skirting_int, col, 1.4, parent);
        } else {
          ab$make_uv_box(`${wid}_sk_${side_tag}_${idx_s}`, ab$SKIRTING_T, ab$SKIRTING_H, seg_l, (b.cxM + (s_sign * (((thick_m * 0.5) + (ab$SKIRTING_T * 0.5)) + 0.001))), sk_y, $add(b.minZM, u_mid), mats.skirting_int, col, 1.4, parent);
        }
      }
    }
  }
  if ($t($str(wall.id).startsWith('int_seal_'))) {
    sk_y = (($add(base_elev_m, ab$TILE_TOP_OFFSET) + 0.001) + (ab$SKIRTING_H * 0.5));
    off = ((ab$SKIRTING_T * 0.5) + 0.001);
    for ([e_sign, edge] of $it([[(-1.0), ($t(is_h) ? b.minXM : b.minZM)], [1.0, ($t(is_h) ? b.maxXM : b.maxZM)]])) {
      pos = (edge + (e_sign * off));
      if ($t(is_h)) {
        ab$make_uv_box(`${wid}_ske${$fix(e_sign, 0)}`, ab$SKIRTING_T, ab$SKIRTING_H, thick_m, pos, sk_y, b.czM, mats.skirting_int, col, 1.4, parent);
      } else {
        ab$make_uv_box(`${wid}_ske${$fix(e_sign, 0)}`, thick_m, ab$SKIRTING_H, ab$SKIRTING_T, b.cxM, sk_y, pos, mats.skirting_int, col, 1.4, parent);
      }
    }
  }
  if ($t(railed)) {
  } else if ($t(is_parapet)) {
    cap_y = (($add(base_elev_m, wall_h) + 0.001) + 0.0325);
    if ($t(is_h)) {
      ab$make_uv_box(`${wid}_cap`, (length_m + 0.02), 0.065, (thick_m + 0.056), b.cxM, cap_y, b.czM, mats.compound_cap, col, 1.0, parent, 0.006);
    } else {
      ab$make_uv_box(`${wid}_cap`, (thick_m + 0.056), 0.065, (length_m + 0.02), b.cxM, cap_y, b.czM, mats.compound_cap, col, 1.0, parent, 0.006);
    }
  } else if ($t(is_ext)) {
    band_y = ($add(base_elev_m, wall_h) - 0.061);
    if ($t(is_h)) {
      ab$make_uv_box(`${wid}_band`, (length_m + 0.028), 0.13, (thick_m + 0.028), b.cxM, band_y, b.czM, mats.wall_trim, col, 1.2, parent);
    } else {
      ab$make_uv_box(`${wid}_band`, (thick_m + 0.028), 0.13, (length_m + 0.028), b.cxM, band_y, b.czM, mats.wall_trim, col, 1.2, parent);
    }
  }
  for (op of $it(($t($get(wall, 'openings')) ? $get(wall, 'openings') : []))) {
    kind = $get(op, 'kind');
    if ((kind === 'open_arch')) {
      ab$_build_arch(op, thick_m, base_elev_m, is_parapet, mats, col, parent, wid);
      if ($t($get(op, 'hasSteps'))) {
        out_s = (($in($get(op, 'side'), ['north', 'west'])) ? (-1) : 1);
        ab$_build_entrance_steps(wid, 'gap', is_h, out_s, ($float(op.widthM) - 0.5), thick_m, base_elev_m, $float(op.cxM), $float(op.czM), mats, col, parent);
      }
    } else if (($in(kind, ['window', 'ventilator']))) {
      ab$_build_window(op, thick_m, base_elev_m, is_ext, $get(wall, 'side'), floor_index, mats, col, windows_meta, parent, wid, allow_curtain, fi$drapes_reach_floor(wall, op, face_specs), fi$drape_reach(wall, op, face_specs));
    } else {
      ab$_build_door(op, thick_m, base_elev_m, floor_index, mats, col, doors_meta, parent, wid);
    }
  }
}

function ab$_build_arch(op, thick_m, base_elev_m, is_parapet, mats, col, parent, prefix) {
  let cx, cz, h, jamb_h, jamb_y, jt, w;
  h = $float(op.heightM);
  w = $float(op.widthM);
  [cx, cz] = [$float(op.cxM), $float(op.czM)];
  jt = 0.05;
  jamb_h = ($t(is_parapet) ? h : Math.max(0.2, ((h - jt) - 0.002)));
  jamb_y = (base_elev_m + (jamb_h * 0.5));
  if ((op.orientation === 'h')) {
    ab$make_uv_box(`${prefix}_archL`, jt, jamb_h, (thick_m + 0.026), ((cx - (w / 2)) + (jt / 2)), jamb_y, cz, mats.wall_trim, col, 1.0, parent);
    ab$make_uv_box(`${prefix}_archR`, jt, jamb_h, (thick_m + 0.026), ((cx + (w / 2)) - (jt / 2)), jamb_y, cz, mats.wall_trim, col, 1.0, parent);
    if (!$t(is_parapet)) {
      ab$make_uv_box(`${prefix}_archT`, w, jt, (thick_m + 0.028), cx, ($add(base_elev_m, h) - (jt / 2)), cz, mats.wall_trim, col, 1.0, parent);
    }
  } else {
    ab$make_uv_box(`${prefix}_archL`, (thick_m + 0.026), jamb_h, jt, cx, jamb_y, ((cz - (w / 2)) + (jt / 2)), mats.wall_trim, col, 1.0, parent);
    ab$make_uv_box(`${prefix}_archR`, (thick_m + 0.026), jamb_h, jt, cx, jamb_y, ((cz + (w / 2)) - (jt / 2)), mats.wall_trim, col, 1.0, parent);
    if (!$t(is_parapet)) {
      ab$make_uv_box(`${prefix}_archT`, (thick_m + 0.028), jt, w, cx, ($add(base_elev_m, h) - (jt / 2)), cz, mats.wall_trim, col, 1.0, parent);
    }
  }
}

function ab$_build_entrance_steps(prefix, did, is_h, ext_s, w, thick_m, base_elev_m, cx, cz, mats, col, parent) {
  let body_h, d0, d_mid, n_steps, riser_h, s, scx, scz, step_d, sw, top_y, tread_t;
  n_steps = Math.max(2, Math.min(4, $int($round((base_elev_m / 0.155)))));
  riser_h = (base_elev_m / n_steps);
  step_d = 0.34;
  tread_t = 0.032;
  for (s of $it($range(1, n_steps))) {
    top_y = (base_elev_m - (s * riser_h));
    if ((top_y <= 0.06)) {
      break;
    }
    d0 = ((thick_m * 0.5) + ((s - 1) * step_d));
    d_mid = (d0 + (step_d * 0.5));
    sw = ((w + 0.38) + (s * 0.14));
    body_h = Math.max(0.04, ((top_y - tread_t) - 0.002));
    if ($t(is_h)) {
      scz = (cz + (ext_s * d_mid));
      ab$make_uv_box(`${prefix}_${did}_stR${s}`, sw, body_h, (step_d - 0.002), cx, (body_h * 0.5), scz, mats.stair_riser, col, 1.2, parent);
      ab$make_uv_box(`${prefix}_${did}_stT${s}`, (sw + 0.03), tread_t, (step_d + 0.022), cx, (top_y - (tread_t * 0.5)), (cz + (ext_s * (d_mid + 0.011))), mats.window_sill, col, 1.0, parent, 0.005);
    } else {
      scx = (cx + (ext_s * d_mid));
      ab$make_uv_box(`${prefix}_${did}_stR${s}`, (step_d - 0.002), body_h, sw, scx, (body_h * 0.5), cz, mats.stair_riser, col, 1.2, parent);
      ab$make_uv_box(`${prefix}_${did}_stT${s}`, (step_d + 0.022), tread_t, (sw + 0.03), (cx + (ext_s * (d_mid + 0.011))), (top_y - (tread_t * 0.5)), cz, mats.window_sill, col, 1.0, parent, 0.005);
    }
  }
}

function ab$_build_entry_canopy(prefix, did, is_h, ext_s, w, h, thick_m, base_elev_m, cx, cz, depth, mats, col, parent) {
  let can_cx, can_cz, can_thick, can_w, can_y;
  can_y = ($add(base_elev_m, h) + 0.14);
  can_w = (w + 0.72);
  can_thick = 0.085;
  if ($t(is_h)) {
    can_cz = (cz + (ext_s * (((thick_m * 0.5) + (depth * 0.5)) + 0.002)));
    ab$make_uv_box(`${prefix}_${did}_canopy`, can_w, can_thick, depth, cx, can_y, can_cz, mats.wall_trim, col, 1.2, parent, 0.008);
    ab$make_uv_box(`${prefix}_${did}_can_lip`, (can_w + 0.02), 0.028, 0.03, cx, ((can_y - (can_thick * 0.5)) + 0.014), (cz + (ext_s * (((thick_m * 0.5) + depth) + 0.01))), mats.compound_cap, col, 1.0, parent);
    ab$make_uv_box(`${prefix}_${did}_can_sof`, (can_w - 0.12), 0.018, (depth - 0.1), cx, ((can_y - (can_thick * 0.5)) - 0.01), (can_cz - (ext_s * 0.01)), mats.wood_walnut, col, 1.2, parent);
  } else {
    can_cx = (cx + (ext_s * (((thick_m * 0.5) + (depth * 0.5)) + 0.002)));
    ab$make_uv_box(`${prefix}_${did}_canopy`, depth, can_thick, can_w, can_cx, can_y, cz, mats.wall_trim, col, 1.2, parent, 0.008);
    ab$make_uv_box(`${prefix}_${did}_can_lip`, 0.03, 0.028, (can_w + 0.02), (cx + (ext_s * (((thick_m * 0.5) + depth) + 0.01))), ((can_y - (can_thick * 0.5)) + 0.014), cz, mats.compound_cap, col, 1.0, parent);
    ab$make_uv_box(`${prefix}_${did}_can_sof`, (depth - 0.1), 0.018, (can_w - 0.12), (can_cx - (ext_s * 0.01)), ((can_y - (can_thick * 0.5)) - 0.01), cz, mats.wood_walnut, col, 1.2, parent);
  }
}

function ab$_door_leaf(n, s, yaw, w, t, h, panel_mat, grand, mats, col, pivot) {
  let c, d, frame, g, i, j, k, m, sz, x, x0, x1, y, yy, z, z0, z1;
  g = fa$make_empty_group(`${n}_lf`, [0, 0, 0], col, pivot);
  g.rotation_euler = [0, 0, yaw];
  sh$box(`${n}_leaf`, [w, t, h], [((s * w) / 2), 0, (h / 2)], panel_mat, col, g, 0.003, 2, null, 'z');
  frame = mats.door_frame;
  if ($t(grand)) {
    for (i of $it($range(1, 5))) {
      for (y of $it([(-1), 1])) {
        sh$box(`${n}_in${i}${y}`, [0.006, 0.004, (h - 0.2)], [(((s * w) * i) / 5), (y * ((t / 2) + 0.001)), (h / 2)], mats.brass, col, g, 0);
      }
    }
    for (y of $it([(-1), 1])) {
      x = (s * (w - 0.1));
      sh$tube(`${n}_pull${y}`, [[x, (y * ((t / 2) + 0.05)), 0.62], [x, (y * ((t / 2) + 0.05)), 1.52]], 0.013, mats.brass, col, g, undefined, 12);
      for (z of $it([0.74, 1.4])) {
        sh$tube(`${n}_ps${y}${z}`, [[x, ((y * t) / 2), z], [x, (y * ((t / 2) + 0.05)), z]], 0.008, mats.brass, col, g, undefined, 8);
      }
      sh$lathe(`${n}_lk${y}`, [[0.024, 0], [0.022, 0.008], [0.001, 0.009]], mats.brass, col, g, [x, ((y * t) / 2), 1.62], 18, undefined, [(((-y) * Math.PI) / 2), 0, 0]);
    }
  } else {
    [m, d] = [0.024, 0.011];
    for ([k, [z0, z1]] of $it($enumerate([[0.16, (h * 0.4)], [(h * 0.46), (h - 0.14)]]))) {
      [x0, x1] = [0.12, (w - 0.12)];
      for (y of $it([(-1), 1])) {
        yy = (y * (((t / 2) + (d / 2)) - 0.001));
        for ([j, [sz, c]] of $it($enumerate([[[(x1 - x0), d, m], [($add(x0, x1) / 2), z0]], [[(x1 - x0), d, m], [($add(x0, x1) / 2), z1]], [[m, d, (z1 - z0)], [x0, ($add(z0, z1) / 2)]], [[m, d, (z1 - z0)], [x1, ($add(z0, z1) / 2)]]]))) {
          sh$box(`${n}_mo${k}${y}${j}`, sz, [(s * c[0]), yy, c[1]], frame, col, g, 0.004, 2);
        }
      }
    }
    for (y of $it([(-1), 1])) {
      x = (s * (w - 0.065));
      sh$lathe(`${n}_rs${y}`, [[0.025, 0], [0.024, 0.007], [0.01, 0.009], [0.009, 0.042]], mats.brass, col, g, [x, ((y * t) / 2), 0.98], 18, undefined, [(((-y) * Math.PI) / 2), 0, 0]);
      yy = (y * ((t / 2) + 0.044));
      sh$tube(`${n}_lv${y}`, [[(x + (s * 0.008)), yy, 0.98], [(x - (s * 0.06)), yy, 0.98], [(x - (s * 0.125)), yy, 0.976]], 0.0085, mats.brass, col, g, undefined, 8);
    }
  }
  for (z of $it([0.2, (h / 2), (h - 0.2)])) {
    sh$tube(`${n}_hg${$fix(z, 2)}`, [[(s * 0.002), ((t / 2) + 0.004), (z - 0.045)], [(s * 0.002), ((t / 2) + 0.004), (z + 0.045)]], 0.006, mats.brass, col, g, undefined, 8);
  }
}

function ab$_build_door(op, thick_m, base_elev_m, floor_index, mats, col, doors_meta, parent, prefix) {
  let collider, cx, cz, did, dir_sign, ext_s, f_d, f_t, frame_mat, h, head_h, head_w, hinge_start, hx, hz, is_entry, is_h, is_main, is_upper_main, jamb_h, jamb_y, label, leaf_clear_bot, leaf_h, leaf_t, leaf_w, open_angle, panel_mat, pivot, sill_mat, swing_dir, swing_sign, sx, sz, w;
  is_h = (op.orientation === 'h');
  is_main = (($get(op, 'kind') === 'main_door') || $t($get(op, 'isMainEntrance')));
  is_upper_main = ($t($get(op, 'isMainUpperEntry')) && !$t(is_main));
  is_entry = ($t(is_main) ? is_main : ($t(is_upper_main) ? is_upper_main : $or($t($get(op, 'isRearDoor')), () => $t($get(op, 'isStairAccess')))));
  w = $float(op.widthM);
  h = $float(op.heightM);
  [cx, cz] = [$float(op.cxM), $float(op.czM)];
  f_t = (($t(is_main) || $t(is_upper_main)) ? 0.075 : 0.055);
  head_h = (($t(is_main) || $t(is_upper_main)) ? 0.095 : f_t);
  f_d = (thick_m + (($t(is_main) || $t(is_upper_main)) ? 0.075 : 0.036));
  jamb_h = Math.max(0.3, ((h - head_h) - 0.002));
  jamb_y = (base_elev_m + (jamb_h * 0.5));
  panel_mat = (($t(is_main) || $t(is_upper_main)) ? mats.main_door_panel : mats.door_panel);
  frame_mat = mats.door_frame;
  sill_mat = mats.window_sill;
  did = ($t($get(op, 'id')) ? $get(op, 'id') : `door_${floor_index}_${$fix(cx, 2)}_${$fix(cz, 2)}`);
  if ($t(floor_index)) {
    did = `f${floor_index}_${did}`;
  }
  if ($t(is_h)) {
    ab$make_uv_box(`${prefix}_${did}_fL`, f_t, jamb_h, f_d, ((cx - (w / 2)) + (f_t / 2)), jamb_y, cz, frame_mat, col, 1.0, parent);
    ab$make_uv_box(`${prefix}_${did}_fR`, f_t, jamb_h, f_d, ((cx + (w / 2)) - (f_t / 2)), jamb_y, cz, frame_mat, col, 1.0, parent);
    head_w = (w + (($t(is_main) || $t(is_upper_main)) ? 0.14 : 0.06));
    ab$make_uv_box(`${prefix}_${did}_fT`, head_w, head_h, (f_d + (($t(is_main) || $t(is_upper_main)) ? 0.03 : 0.012)), cx, ($add(base_elev_m, h) - (head_h * 0.5)), cz, frame_mat, col, 1.0, parent, 0.005);
    if (($t(is_main) || $t(is_upper_main))) {
      for (sx of $it([(-1), 1])) {
        ab$make_uv_box(`${prefix}_${did}_cas${sx}`, 0.045, jamb_h, (f_d + 0.018), (cx + (sx * ((w / 2) + 0.024))), jamb_y, cz, frame_mat, col, 1.0, parent);
      }
    }
    if ($t(is_main)) {
      ext_s = (($get(op, 'side') === 'north') ? (-1) : 1);
      ab$make_uv_box(`${prefix}_${did}_thr`, (w + 0.24), 0.038, (thick_m + 0.16), cx, (base_elev_m + 0.019), cz, sill_mat, col, 1.0, parent, 0.004);
      ab$_build_entrance_steps(prefix, did, true, ext_s, w, thick_m, base_elev_m, cx, cz, mats, col, parent);
      ab$_build_entry_canopy(prefix, did, true, ext_s, w, h, thick_m, base_elev_m, cx, cz, 0.72, mats, col, parent);
    } else if ($t(is_upper_main)) {
      ext_s = (($get(op, 'swingDir') === 'south') ? (-1) : 1);
      ab$make_uv_box(`${prefix}_${did}_thr`, (w + 0.22), 0.036, (thick_m + 0.14), cx, (base_elev_m + 0.018), cz, sill_mat, col, 1.0, parent, 0.004);
      ab$_build_entry_canopy(prefix, did, true, ext_s, w, h, thick_m, base_elev_m, cx, cz, 0.6, mats, col, parent);
    } else if ($t(is_entry)) {
      ab$make_uv_box(`${prefix}_${did}_thr`, (w + 0.04), 0.032, (thick_m + 0.08), cx, (base_elev_m + 0.016), cz, sill_mat, col, 1.0, parent);
    }
  } else {
    ab$make_uv_box(`${prefix}_${did}_fL`, f_d, jamb_h, f_t, cx, jamb_y, ((cz - (w / 2)) + (f_t / 2)), frame_mat, col, 1.0, parent);
    ab$make_uv_box(`${prefix}_${did}_fR`, f_d, jamb_h, f_t, cx, jamb_y, ((cz + (w / 2)) - (f_t / 2)), frame_mat, col, 1.0, parent);
    head_w = (w + (($t(is_main) || $t(is_upper_main)) ? 0.14 : 0.06));
    ab$make_uv_box(`${prefix}_${did}_fT`, (f_d + (($t(is_main) || $t(is_upper_main)) ? 0.03 : 0.012)), head_h, head_w, cx, ($add(base_elev_m, h) - (head_h * 0.5)), cz, frame_mat, col, 1.0, parent, 0.005);
    if (($t(is_main) || $t(is_upper_main))) {
      for (sz of $it([(-1), 1])) {
        ab$make_uv_box(`${prefix}_${did}_cas${sz}`, (f_d + 0.018), jamb_h, 0.045, cx, jamb_y, (cz + (sz * ((w / 2) + 0.024))), frame_mat, col, 1.0, parent);
      }
    }
    if ($t(is_main)) {
      ext_s = (($get(op, 'side') === 'west') ? (-1) : 1);
      ab$make_uv_box(`${prefix}_${did}_thr`, (thick_m + 0.16), 0.038, (w + 0.24), cx, (base_elev_m + 0.019), cz, sill_mat, col, 1.0, parent, 0.004);
      ab$_build_entrance_steps(prefix, did, false, ext_s, w, thick_m, base_elev_m, cx, cz, mats, col, parent);
      ab$_build_entry_canopy(prefix, did, false, ext_s, w, h, thick_m, base_elev_m, cx, cz, 0.72, mats, col, parent);
    } else if ($t(is_upper_main)) {
      ext_s = (($get(op, 'swingDir') === 'east') ? (-1) : 1);
      ab$make_uv_box(`${prefix}_${did}_thr`, (thick_m + 0.14), 0.036, (w + 0.22), cx, (base_elev_m + 0.018), cz, sill_mat, col, 1.0, parent, 0.004);
      ab$_build_entry_canopy(prefix, did, false, ext_s, w, h, thick_m, base_elev_m, cx, cz, 0.6, mats, col, parent);
    } else if ($t(is_entry)) {
      ab$make_uv_box(`${prefix}_${did}_thr`, (thick_m + 0.08), 0.032, (w + 0.04), cx, (base_elev_m + 0.016), cz, sill_mat, col, 1.0, parent);
    }
  }
  leaf_w = Math.max(0.25, ((w - (2 * f_t)) - 0.008));
  leaf_clear_bot = ($t(is_entry) ? 0.04 : 0.028);
  leaf_h = Math.max(0.4, (((h - head_h) - leaf_clear_bot) - 0.008));
  leaf_t = 0.048;
  hinge_start = ($get(op, 'hinge', 'start') !== 'end');
  swing_dir = $get(op, 'swingDir');
  label = ($t(is_main) ? 'Main Door' : ($t(is_upper_main) ? 'Upper Entry Door' : ($t($get(op, 'isRearDoor')) ? 'Back Door' : 'Door')));
  if ($t(is_h)) {
    hx = ($t(hinge_start) ? (cx - (leaf_w / 2)) : (cx + (leaf_w / 2)));
    hz = cz;
    dir_sign = ($t(hinge_start) ? 1 : (-1));
    swing_sign = ((swing_dir === 'north') ? (-1) : 1);
    open_angle = ((dir_sign * swing_sign) * (-1.38));
    pivot = fa$make_empty_group(`door_pivot_${did}`, fa$g2b(hx, $add(base_elev_m, leaf_clear_bot), hz), col, parent, ({ interactableKind: 'door', doorId: did, label: label, closedAngle: 0.0, openAngle: $round(open_angle, 4), floorIndex: $int(floor_index) }));
    ab$_door_leaf(`${prefix}_${did}`, dir_sign, 0.0, leaf_w, leaf_t, leaf_h, panel_mat, ($t(is_main) ? is_main : is_upper_main), mats, col, pivot);
    collider = ({ minX: $round((cx - (w / 2)), 4), maxX: $round((cx + (w / 2)), 4), minZ: $round(((cz - (thick_m / 2)) - 0.04), 4), maxZ: $round(((cz + (thick_m / 2)) + 0.04), 4), minY: $round(base_elev_m, 4), maxY: $round($add(base_elev_m, h), 4), floorIndex: $int(floor_index) });
  } else {
    hx = cx;
    hz = ($t(hinge_start) ? (cz - (leaf_w / 2)) : (cz + (leaf_w / 2)));
    dir_sign = ($t(hinge_start) ? 1 : (-1));
    swing_sign = ((swing_dir === 'west') ? (-1) : 1);
    open_angle = ((dir_sign * swing_sign) * 1.38);
    pivot = fa$make_empty_group(`door_pivot_${did}`, fa$g2b(hx, $add(base_elev_m, leaf_clear_bot), hz), col, parent, ({ interactableKind: 'door', doorId: did, label: label, closedAngle: 0.0, openAngle: $round(open_angle, 4), floorIndex: $int(floor_index) }));
    ab$_door_leaf(`${prefix}_${did}`, dir_sign, ((-Math.PI) / 2), leaf_w, leaf_t, leaf_h, panel_mat, ($t(is_main) ? is_main : is_upper_main), mats, col, pivot);
    collider = ({ minX: $round(((cx - (thick_m / 2)) - 0.04), 4), maxX: $round(((cx + (thick_m / 2)) + 0.04), 4), minZ: $round((cz - (w / 2)), 4), maxZ: $round((cz + (w / 2)), 4), minY: $round(base_elev_m, 4), maxY: $round($add(base_elev_m, h), 4), floorIndex: $int(floor_index) });
  }
  if ((doors_meta != null)) {
    doors_meta.push(({ id: did, nodeName: `door_pivot_${did}`, label: label, closedAngle: 0.0, openAngle: $round(open_angle, 4), worldCenter: ({ x: $round(cx, 4), y: $round((base_elev_m + (h * 0.5)), 4), z: $round(cz, 4) }), floorIndex: $int(floor_index), collider: collider }));
  }
}

function ab$_build_curtains(prefix, wid, is_h, ext_s, w, h, thick_m, y0, base_elev_m, cx, cz, mats, col, parent, to_floor, reach) {
  let drop, g, gx, gz, off, sill, top, wall_dir;
  off = ((thick_m * 0.5) + 0.09);
  [gx, gz] = ($t(is_h) ? [cx, (cz - (ext_s * off))] : [(cx - (ext_s * off)), cz]);
  g = fa$make_empty_group(`${prefix}_${wid}_cset`, fa$g2b(gx, base_elev_m, gz), col, parent);
  wall_dir = $vec(($t(is_h) ? fa$g2b(0, 0, ext_s) : fa$g2b(ext_s, 0, 0)));
  g.rotation_euler = [0, 0, Math.atan2((-wall_dir.x), wall_dir.y)];
  sill = (y0 - base_elev_m);
  top = ($add(sill, h) + 0.15);
  drop = ($t(to_floor) ? (top - 0.05) : (h + 0.36));
  lf$add_curtains(`${prefix}_${wid}`, w, top, drop, mats, col, g, $int(Math.abs(((cx * 31) + (cz * 17)))), ((Number((ext_s > 0)) === Number(is_h)) ? $slice(reach, null, null, (-1)) : reach));
}

function ab$_build_window(op, thick_m, base_elev_m, is_ext, wall_side, floor_index, mats, col, windows_meta, parent, prefix, allow_curtain = true, drape_floor = false, reach = [9.0, 9.0]) {
  let ch_x, ch_z, cx, cz, ext_s, f_d, f_t, fx_c, fx_t, fz_c, fz_t, h, half_w, inner_bot, inner_h, inner_mid, is_h, is_vent, jamb_h, pane_h, sash, sash_d, sash_name, sash_t, si, slide_dist, sx, sz, track_off, w, wid, y0, y_mid;
  is_h = (op.orientation === 'h');
  is_vent = ($get(op, 'kind') === 'ventilator');
  w = $float(op.widthM);
  h = $float(op.heightM);
  y0 = (base_elev_m + $float($get(op, 'sillM', 0)));
  y_mid = (y0 + (h * 0.5));
  [cx, cz] = [$float(op.cxM), $float(op.czM)];
  f_t = ($t(is_vent) ? 0.042 : 0.056);
  f_d = Math.min((thick_m - 0.01), 0.15);
  jamb_h = Math.max(0.08, ((h - (2 * f_t)) - 0.002));
  wid = ($t($get(op, 'id')) ? $get(op, 'id') : `win_${floor_index}_${$fix(cx, 2)}_${$fix(cz, 2)}`);
  if ($t(floor_index)) {
    wid = `f${floor_index}_${wid}`;
  }
  ext_s = ($t(is_h) ? ((wall_side === 'north') ? (-1) : 1) : ((wall_side === 'west') ? (-1) : 1));
  sash_t = 0.03;
  sash_d = 0.034;
  track_off = 0.024;
  if ($t(is_h)) {
    ab$make_uv_box(`${prefix}_${wid}_sill`, (w + 0.16), 0.044, (thick_m + 0.13), cx, (y0 + 0.018), cz, mats.window_sill, col, 1.0, parent, 0.005);
    if (($t(is_ext) && !$t(is_vent) && $t(wall_side))) {
      ch_z = (cz + (ext_s * ((thick_m * 0.5) + 0.18)));
      ab$make_uv_box(`${prefix}_${wid}_chajja`, (w + 0.3), 0.062, 0.36, cx, ($add(y0, h) + 0.065), ch_z, mats.wall_trim, col, 1.1, parent, 0.006);
      ab$make_uv_box(`${prefix}_${wid}_ch_lip`, (w + 0.31), 0.024, 0.026, cx, ($add(y0, h) + 0.028), (cz + (ext_s * ((thick_m * 0.5) + 0.35))), mats.compound_cap, col, 1.0, parent);
      for (sx of $it([(-1), 1])) {
        ab$make_uv_box(`${prefix}_${wid}_rev${sx}`, 0.042, (h + 0.06), 0.032, (cx + (sx * ((w * 0.5) + 0.022))), (y_mid + 0.02), (cz + (ext_s * ((thick_m * 0.5) + 0.015))), mats.wall_trim, col, 1.0, parent);
      }
    }
    ab$make_uv_box(`${prefix}_${wid}_fT`, w, f_t, f_d, cx, ($add(y0, h) - (f_t * 0.5)), cz, mats.window_frame, col, 1.0, parent);
    ab$make_uv_box(`${prefix}_${wid}_fB`, w, f_t, f_d, cx, ((y0 + (f_t * 0.5)) + 0.041), cz, mats.window_frame, col, 1.0, parent);
    inner_bot = ($add(y0, f_t) + 0.041);
    inner_h = Math.max(0.06, (($add(y0, h) - f_t) - inner_bot));
    inner_mid = (($add($add(inner_bot, y0), h) - f_t) * 0.5);
    ab$make_uv_box(`${prefix}_${wid}_fL`, f_t, inner_h, f_d, ((cx - (w / 2)) + (f_t / 2)), inner_mid, cz, mats.window_frame, col, 1.0, parent);
    ab$make_uv_box(`${prefix}_${wid}_fR`, f_t, inner_h, f_d, ((cx + (w / 2)) - (f_t / 2)), inner_mid, cz, mats.window_frame, col, 1.0, parent);
    if ($t(is_vent)) {
      for (si of $it($range(1, 4))) {
        ab$make_uv_box(`${prefix}_${wid}_sl${si}`, Math.max(0.08, ((w - (2 * f_t)) - 0.004)), 0.022, 0.075, cx, (inner_bot + ((inner_h * si) / 4.0)), (cz + 0.022), mats.window_frame, col, 1.0, parent);
      }
      ab$make_uv_box(`${prefix}_${wid}_vg`, Math.max(0.08, ((w - (2 * f_t)) - 0.008)), Math.max(0.08, (inner_h - 0.008)), 0.014, cx, inner_mid, (cz - 0.022), mats.glass, col, 1.0, parent);
    } else {
      half_w = Math.max(0.18, (((w - (2 * f_t)) - 0.004) * 0.5));
      pane_h = Math.max(0.18, (inner_h - 0.004));
      fx_c = (cx - (half_w * 0.5));
      fz_t = (cz - track_off);
      ab$make_uv_box(`${prefix}_${wid}_fixt`, half_w, sash_t, sash_d, fx_c, ((inner_mid + (pane_h * 0.5)) - (sash_t * 0.5)), fz_t, mats.window_frame, col, 1.0, parent);
      ab$make_uv_box(`${prefix}_${wid}_fixb`, half_w, sash_t, sash_d, fx_c, ((inner_mid - (pane_h * 0.5)) + (sash_t * 0.5)), fz_t, mats.window_frame, col, 1.0, parent);
      ab$make_uv_box(`${prefix}_${wid}_fixl`, sash_t, ((pane_h - (2 * sash_t)) - 0.002), sash_d, ((fx_c - (half_w * 0.5)) + (sash_t * 0.5)), inner_mid, fz_t, mats.window_frame, col, 1.0, parent);
      ab$make_uv_box(`${prefix}_${wid}_fixm`, sash_t, ((pane_h - (2 * sash_t)) - 0.002), sash_d, ((fx_c + (half_w * 0.5)) - (sash_t * 0.5)), inner_mid, fz_t, mats.window_frame, col, 1.0, parent);
      ab$make_uv_box(`${prefix}_${wid}_fixg`, Math.max(0.08, ((half_w - (2 * sash_t)) - 0.004)), Math.max(0.08, ((pane_h - (2 * sash_t)) - 0.004)), 0.014, fx_c, inner_mid, fz_t, mats.glass, col, 1.0, parent);
      slide_dist = $round(((-half_w) * 0.88), 4);
      sash_name = `win_sash_${wid}`;
      sash = fa$make_empty_group(sash_name, fa$g2b((cx + (half_w * 0.5)), inner_mid, $add(cz, track_off)), col, parent, ({ interactableKind: 'window', windowId: wid, axis: 'x', slideDist: slide_dist }));
      fa$make_beveled_box(`${sash_name}_g`, [Math.max(0.08, ((half_w - (2 * sash_t)) - 0.004)), 0.014, Math.max(0.08, ((pane_h - (2 * sash_t)) - 0.004))], [0, 0, 0], mats.glass, col, 0.0, 0, sash);
      fa$make_beveled_box(`${sash_name}_tp`, [half_w, sash_d, sash_t], [0, 0, ((pane_h * 0.5) - (sash_t * 0.5))], mats.window_frame, col, 0.002, 1, sash);
      fa$make_beveled_box(`${sash_name}_bt`, [half_w, sash_d, sash_t], [0, 0, (((-pane_h) * 0.5) + (sash_t * 0.5))], mats.window_frame, col, 0.002, 1, sash);
      fa$make_beveled_box(`${sash_name}_st`, [sash_t, sash_d, ((pane_h - (2 * sash_t)) - 0.002)], [(((-half_w) * 0.5) + (sash_t * 0.5)), 0, 0], mats.window_frame, col, 0.002, 1, sash);
      fa$make_beveled_box(`${sash_name}_sr`, [sash_t, sash_d, ((pane_h - (2 * sash_t)) - 0.002)], [((half_w * 0.5) - (sash_t * 0.5)), 0, 0], mats.window_frame, col, 0.002, 1, sash);
      if ((windows_meta != null)) {
        windows_meta.push(({ id: wid, nodeName: sash_name, axis: 'x', slideDist: slide_dist, basePos: $round((cx + (half_w * 0.5)), 4), floorIndex: $int(floor_index) }));
      }
      if (($t(is_ext) && $t(allow_curtain) && $t(wall_side) && (w >= 1.05))) {
        ab$_build_curtains(prefix, wid, true, ext_s, w, h, thick_m, y0, base_elev_m, cx, cz, mats, col, parent, drape_floor, reach);
      }
    }
  } else {
    ab$make_uv_box(`${prefix}_${wid}_sill`, (thick_m + 0.13), 0.044, (w + 0.16), cx, (y0 + 0.018), cz, mats.window_sill, col, 1.0, parent, 0.005);
    if (($t(is_ext) && !$t(is_vent) && $t(wall_side))) {
      ch_x = (cx + (ext_s * ((thick_m * 0.5) + 0.18)));
      ab$make_uv_box(`${prefix}_${wid}_chajja`, 0.36, 0.062, (w + 0.3), ch_x, ($add(y0, h) + 0.065), cz, mats.wall_trim, col, 1.1, parent, 0.006);
      ab$make_uv_box(`${prefix}_${wid}_ch_lip`, 0.026, 0.024, (w + 0.31), (cx + (ext_s * ((thick_m * 0.5) + 0.35))), ($add(y0, h) + 0.028), cz, mats.compound_cap, col, 1.0, parent);
      for (sz of $it([(-1), 1])) {
        ab$make_uv_box(`${prefix}_${wid}_rev${sz}`, 0.032, (h + 0.06), 0.042, (cx + (ext_s * ((thick_m * 0.5) + 0.015))), (y_mid + 0.02), (cz + (sz * ((w * 0.5) + 0.022))), mats.wall_trim, col, 1.0, parent);
      }
    }
    ab$make_uv_box(`${prefix}_${wid}_fT`, f_d, f_t, w, cx, ($add(y0, h) - (f_t * 0.5)), cz, mats.window_frame, col, 1.0, parent);
    ab$make_uv_box(`${prefix}_${wid}_fB`, f_d, f_t, w, cx, ((y0 + (f_t * 0.5)) + 0.041), cz, mats.window_frame, col, 1.0, parent);
    inner_bot = ($add(y0, f_t) + 0.041);
    inner_h = Math.max(0.06, (($add(y0, h) - f_t) - inner_bot));
    inner_mid = (($add($add(inner_bot, y0), h) - f_t) * 0.5);
    ab$make_uv_box(`${prefix}_${wid}_fL`, f_d, inner_h, f_t, cx, inner_mid, ((cz - (w / 2)) + (f_t / 2)), mats.window_frame, col, 1.0, parent);
    ab$make_uv_box(`${prefix}_${wid}_fR`, f_d, inner_h, f_t, cx, inner_mid, ((cz + (w / 2)) - (f_t / 2)), mats.window_frame, col, 1.0, parent);
    if ($t(is_vent)) {
      for (si of $it($range(1, 4))) {
        ab$make_uv_box(`${prefix}_${wid}_sl${si}`, 0.075, 0.022, Math.max(0.08, ((w - (2 * f_t)) - 0.004)), (cx + 0.022), (inner_bot + ((inner_h * si) / 4.0)), cz, mats.window_frame, col, 1.0, parent);
      }
      ab$make_uv_box(`${prefix}_${wid}_vg`, 0.014, Math.max(0.08, (inner_h - 0.008)), Math.max(0.08, ((w - (2 * f_t)) - 0.008)), (cx - 0.022), inner_mid, cz, mats.glass, col, 1.0, parent);
    } else {
      half_w = Math.max(0.18, (((w - (2 * f_t)) - 0.004) * 0.5));
      pane_h = Math.max(0.18, (inner_h - 0.004));
      fz_c = (cz - (half_w * 0.5));
      fx_t = (cx - track_off);
      ab$make_uv_box(`${prefix}_${wid}_fixt`, sash_d, sash_t, half_w, fx_t, ((inner_mid + (pane_h * 0.5)) - (sash_t * 0.5)), fz_c, mats.window_frame, col, 1.0, parent);
      ab$make_uv_box(`${prefix}_${wid}_fixb`, sash_d, sash_t, half_w, fx_t, ((inner_mid - (pane_h * 0.5)) + (sash_t * 0.5)), fz_c, mats.window_frame, col, 1.0, parent);
      ab$make_uv_box(`${prefix}_${wid}_fixl`, sash_d, ((pane_h - (2 * sash_t)) - 0.002), sash_t, fx_t, inner_mid, ((fz_c - (half_w * 0.5)) + (sash_t * 0.5)), mats.window_frame, col, 1.0, parent);
      ab$make_uv_box(`${prefix}_${wid}_fixm`, sash_d, ((pane_h - (2 * sash_t)) - 0.002), sash_t, fx_t, inner_mid, ((fz_c + (half_w * 0.5)) - (sash_t * 0.5)), mats.window_frame, col, 1.0, parent);
      ab$make_uv_box(`${prefix}_${wid}_fixg`, 0.014, Math.max(0.08, ((pane_h - (2 * sash_t)) - 0.004)), Math.max(0.08, ((half_w - (2 * sash_t)) - 0.004)), fx_t, inner_mid, fz_c, mats.glass, col, 1.0, parent);
      slide_dist = $round(((-half_w) * 0.88), 4);
      sash_name = `win_sash_${wid}`;
      sash = fa$make_empty_group(sash_name, fa$g2b($add(cx, track_off), inner_mid, (cz + (half_w * 0.5))), col, parent, ({ interactableKind: 'window', windowId: wid, axis: 'z', slideDist: slide_dist }));
      fa$make_beveled_box(`${sash_name}_g`, [0.014, Math.max(0.08, ((half_w - (2 * sash_t)) - 0.004)), Math.max(0.08, ((pane_h - (2 * sash_t)) - 0.004))], [0, 0, 0], mats.glass, col, 0.0, 0, sash);
      fa$make_beveled_box(`${sash_name}_tp`, [sash_d, half_w, sash_t], [0, 0, ((pane_h * 0.5) - (sash_t * 0.5))], mats.window_frame, col, 0.002, 1, sash);
      fa$make_beveled_box(`${sash_name}_bt`, [sash_d, half_w, sash_t], [0, 0, (((-pane_h) * 0.5) + (sash_t * 0.5))], mats.window_frame, col, 0.002, 1, sash);
      fa$make_beveled_box(`${sash_name}_st`, [sash_d, sash_t, ((pane_h - (2 * sash_t)) - 0.002)], [0, ((half_w * 0.5) - (sash_t * 0.5)), 0], mats.window_frame, col, 0.002, 1, sash);
      fa$make_beveled_box(`${sash_name}_sr`, [sash_d, sash_t, ((pane_h - (2 * sash_t)) - 0.002)], [0, (((-half_w) * 0.5) + (sash_t * 0.5)), 0], mats.window_frame, col, 0.002, 1, sash);
      if ((windows_meta != null)) {
        windows_meta.push(({ id: wid, nodeName: sash_name, axis: 'z', slideDist: slide_dist, basePos: $round((cz + (half_w * 0.5)), 4), floorIndex: $int(floor_index) }));
      }
      if (($t(is_ext) && $t(allow_curtain) && $t(wall_side) && (w >= 1.05))) {
        ab$_build_curtains(prefix, wid, false, ext_s, w, h, thick_m, y0, base_elev_m, cx, cz, mats, col, parent, drape_floor, reach);
      }
    }
  }
}

function ab$_build_union_roof_parapets(plates, p_h, p_t, y_base, cutouts, mats, col, colliders, floor_index, parent) {
  let a, b, bx0, bx1, bz0, bz1, cap_h, cap_oh, cap_y, cov, cov_cap, cov_wall, cut_cov, cx, cz, e, edge_buckets, filled, h_bands, h_cap_bands, idx, ix, iz, nx, nz, par_y, push_e, s0, s1, xs, zs;
  if (!$t(plates)) {
    return null;
  }
  xs = ab$_unique_coords((() => { const $r = []; const $s17 = plates; for (const p of $it($s17)) { const $s18 = [p.minXM, p.maxXM]; for (const v of $it($s18)) { $r.push(v); } } return $r; })());
  zs = ab$_unique_coords((() => { const $r = []; const $s19 = plates; for (const p of $it($s19)) { const $s20 = [p.minZM, p.maxZM]; for (const v of $it($s20)) { $r.push(v); } } return $r; })());
  [nx, nz] = [($len(xs) - 1), ($len(zs) - 1)];
  if (((nx <= 0) || (nz <= 0))) {
    return null;
  }
  filled = (() => { const $r = []; const $s21 = $range(nz); for (const iz of $it($s21)) { $r.push((() => { const $r = []; const $s22 = $range(nx); for (const ix of $it($s22)) { $r.push($any((() => { const $r = []; const $s23 = plates; for (const p of $it($s23)) { $r.push(((p.minXM <= ($add($ix(xs, ix), $ix(xs, (ix + 1))) / 2) && ($add($ix(xs, ix), $ix(xs, (ix + 1))) / 2) <= p.maxXM) && (p.minZM <= ($add($ix(zs, iz), $ix(zs, (iz + 1))) / 2) && ($add($ix(zs, iz), $ix(zs, (iz + 1))) / 2) <= p.maxZM))); } return $r; })())); } return $r; })()); } return $r; })();
  edge_buckets = ({});
  push_e = (side, coord, a, b) => {
    let key;
    key = `${side}:${$fix(coord, 3)}`;
    $setdefault(edge_buckets, key, ({ side: side, coord: coord, spans: [] })).spans.push([a, b]);
  };
  for (iz of $it($range(nz))) {
    for (ix of $it($range(nx))) {
      if (!$t($ix($ix(filled, iz), ix))) {
        continue;
      }
      if (((iz === 0) || !$t($ix($ix(filled, (iz - 1)), ix)))) {
        push_e('north', $ix(zs, iz), $ix(xs, ix), $ix(xs, (ix + 1)));
      }
      if (((iz === (nz - 1)) || !$t($ix($ix(filled, (iz + 1)), ix)))) {
        push_e('south', $ix(zs, (iz + 1)), $ix(xs, ix), $ix(xs, (ix + 1)));
      }
      if (((ix === 0) || !$t($ix($ix(filled, iz), (ix - 1))))) {
        push_e('west', $ix(xs, ix), $ix(zs, iz), $ix(zs, (iz + 1)));
      }
      if (((ix === (nx - 1)) || !$t($ix($ix(filled, iz), (ix + 1))))) {
        push_e('east', $ix(xs, (ix + 1)), $ix(zs, iz), $ix(zs, (iz + 1)));
      }
    }
  }
  cut_cov = (side, coord, is_h) => {
    let c, cov, hit;
    cov = [];
    for (c of $it(cutouts)) {
      if (!$t(c)) {
        continue;
      }
      if ((side === 'north')) {
        hit = ((Math.abs((c.maxZM - coord)) <= 0.08) || ((c.minZM <= (coord + 0.06)) && (c.maxZM >= (coord - 0.06))));
      } else if ((side === 'south')) {
        hit = ((Math.abs((c.minZM - coord)) <= 0.08) || ((c.minZM <= (coord + 0.06)) && (c.maxZM >= (coord - 0.06))));
      } else if ((side === 'west')) {
        hit = ((Math.abs((c.maxXM - coord)) <= 0.08) || ((c.minXM <= (coord + 0.06)) && (c.maxXM >= (coord - 0.06))));
      } else {
        hit = ((Math.abs((c.minXM - coord)) <= 0.08) || ((c.minXM <= (coord + 0.06)) && (c.maxXM >= (coord - 0.06))));
      }
      if ($t(hit)) {
        cov.push(($t(is_h) ? [(c.minXM - 0.04), (c.maxXM + 0.04)] : [(c.minZM - 0.04), (c.maxZM + 0.04)]));
      }
    }
    return cov;
  };
  cap_oh = 0.028;
  cap_h = 0.065;
  par_y = ((y_base + 0.002) + (p_h * 0.5));
  cap_y = ((((y_base + 0.002) + p_h) + 0.001) + (cap_h * 0.5));
  h_bands = [];
  h_cap_bands = [];
  idx = 0;
  for (e of $it($values(edge_buckets))) {
    if ((!$in(e.side, ['north', 'south']))) {
      continue;
    }
    cov = cut_cov(e.side, e.coord, true);
    cz = ((e.side === 'north') ? (e.coord + (p_t / 2)) : (e.coord - (p_t / 2)));
    for ([s0, s1] of $it(ab$_merge_spans(e.spans))) {
      for ([a, b] of $it(ab$_subtract_intervals(s0, s1, cov, 0.06))) {
        idx += 1;
        ab$make_uv_box(`roof_par_f${floor_index}_${idx}`, (b - a), p_h, p_t, ($add(a, b) / 2), par_y, cz, mats.parapet, col, 2.4, parent);
        ab$make_uv_box(`roof_cap_f${floor_index}_${idx}`, ((b - a) + (2 * cap_oh)), cap_h, (p_t + (2 * cap_oh)), ($add(a, b) / 2), cap_y, cz, mats.compound_cap, col, 1.0, parent, 0.006);
        h_bands.push([(a - 0.001), (b + 0.001), ((cz - (p_t / 2)) - 0.001), ((cz + (p_t / 2)) + 0.001)]);
        h_cap_bands.push([((a - cap_oh) - 0.001), ($add(b, cap_oh) + 0.001), (((cz - (p_t / 2)) - cap_oh) - 0.001), (((cz + (p_t / 2)) + cap_oh) + 0.001)]);
        colliders.push(({ minX: $round(a, 4), maxX: $round(b, 4), minZ: $round((cz - (p_t / 2)), 4), maxZ: $round((cz + (p_t / 2)), 4), minY: $round(y_base, 4), maxY: $round($add(y_base, p_h), 4), floorIndex: floor_index }));
      }
    }
  }
  for (e of $it($values(edge_buckets))) {
    if ((!$in(e.side, ['west', 'east']))) {
      continue;
    }
    cx = ((e.side === 'west') ? (e.coord + (p_t / 2)) : (e.coord - (p_t / 2)));
    cov_wall = $list(cut_cov(e.side, e.coord, false));
    cov_cap = $list(cut_cov(e.side, e.coord, false));
    for ([bx0, bx1, bz0, bz1] of $it(h_bands)) {
      if ((((cx + (p_t / 2)) > bx0) && ((cx - (p_t / 2)) < bx1))) {
        cov_wall.push([bz0, bz1]);
      }
    }
    for ([bx0, bx1, bz0, bz1] of $it(h_cap_bands)) {
      if (((((cx + (p_t / 2)) + cap_oh) > bx0) && (((cx - (p_t / 2)) - cap_oh) < bx1))) {
        cov_cap.push([bz0, bz1]);
      }
    }
    for ([s0, s1] of $it(ab$_merge_spans(e.spans))) {
      for ([a, b] of $it(ab$_subtract_intervals(s0, s1, cov_wall, 0.06))) {
        idx += 1;
        ab$make_uv_box(`roof_par_f${floor_index}_${idx}`, p_t, p_h, (b - a), cx, par_y, ($add(a, b) / 2), mats.parapet, col, 2.4, parent);
        colliders.push(({ minX: $round((cx - (p_t / 2)), 4), maxX: $round((cx + (p_t / 2)), 4), minZ: $round(a, 4), maxZ: $round(b, 4), minY: $round(y_base, 4), maxY: $round($add(y_base, p_h), 4), floorIndex: floor_index }));
      }
      for ([a, b] of $it(ab$_subtract_intervals(s0, s1, cov_cap, 0.04))) {
        idx += 1;
        ab$make_uv_box(`roof_cap_f${floor_index}_${idx}`, (p_t + (2 * cap_oh)), cap_h, (b - a), cx, cap_y, ($add(a, b) / 2), mats.compound_cap, col, 1.0, parent, 0.006);
      }
    }
  }
}

function ab$_build_tower_wall(w, mats, col, colliders, parent) {
  let at, b, c, cols, d, door, f, glass, h, hi, holes, i, is_h, length, line, lo, put, r, rows, spans, start, thick, u, u0, u1, v0, v1, wid, y, y0, y1;
  b = w.bounds;
  is_h = (w.orientation === 'h');
  length = ($t(is_h) ? b.wM : b.dM);
  thick = ($t(is_h) ? b.dM : b.wM);
  start = ($t(is_h) ? b.minXM : b.minZM);
  line = ($t(is_h) ? b.czM : b.cxM);
  wid = w.id;
  [y0, y1] = [$float(w.y0M), $float(w.y1M)];
  [door, glass] = [$get(w, 'door'), $get(w, 'glass')];
  put = (tag, u0, u1, v0, v1, t, mat, uv = 1.0, bevel = 0.0, off = 0.0) => {
    let mid, y;
    if ((((u1 - u0) < 0.004) || ((v1 - v0) < 0.004))) {
      return null;
    }
    [mid, y] = [(start + ($add(u0, u1) / 2)), ($add(v0, v1) / 2)];
    if ($t(is_h)) {
      ab$make_uv_box(`${wid}_${tag}`, (u1 - u0), (v1 - v0), t, mid, y, $add(line, off), mat, col, uv, parent, bevel);
    } else {
      ab$make_uv_box(`${wid}_${tag}`, t, (v1 - v0), (u1 - u0), $add(line, off), y, mid, mat, col, uv, parent, bevel);
    }
  };
  holes = $sorted((() => { const $r = []; const $s24 = [door, glass]; for (const h of $it($s24)) { if (!$t(h)) continue; $r.push(h); } return $r; })(), ((h) => h.localStartM), false);
  at = 0.0;
  for ([i, h] of $it($enumerate(holes))) {
    [u0, u1] = [$float(h.localStartM), $float(h.localEndM)];
    put(`w${i}`, at, u0, y0, y1, thick, mats.wall_exterior, 2.6);
    put(`b${i}`, u0, u1, y0, $float(h.y0M), thick, mats.wall_exterior, 2.6);
    put(`t${i}`, u0, u1, $float(h.y1M), y1, thick, mats.wall_exterior, 2.6);
    at = u1;
  }
  put('wz', at, length, y0, y1, thick, mats.wall_exterior, 2.6);
  if ($t(glass)) {
    [u0, u1, v0, v1] = (() => { const $r = []; const $s25 = ['localStartM', 'localEndM', 'y0M', 'y1M']; for (const k of $it($s25)) { $r.push($float($ix(glass, k))); } return $r; })();
    [f, d] = [0.05, (thick + 0.03)];
    put('fl', u0, $add(u0, f), v0, v1, d, mats.window_frame);
    put('fr', (u1 - f), u1, v0, v1, d, mats.window_frame);
    rows = Math.max(2, $int($round(((v1 - v0) / 1.05))));
    cols = Math.max(1, $int($round(((u1 - u0) / 0.62))));
    for (r of $it($range((rows + 1)))) {
      y = Math.min(Math.max((v0 + (((v1 - v0) * r) / rows)), (v0 + (f / 2))), (v1 - (f / 2)));
      put(`fh${r}`, $add(u0, f), (u1 - f), (y - (f / 2)), (y + (f / 2)), (d - 0.012), mats.window_frame);
    }
    for (c of $it($range(1, cols))) {
      u = (u0 + (((u1 - u0) * c) / cols));
      put(`fv${c}`, (u - 0.018), (u + 0.018), $add(v0, f), (v1 - f), (d - 0.024), mats.window_frame);
    }
    put('glass', $add(u0, f), (u1 - f), $add(v0, f), (v1 - f), 0.012, mats.balcony_glass);
  }
  if ($t(door)) {
    [u0, u1, v1] = [$float(door.localStartM), $float(door.localEndM), $float(door.y1M)];
    put('dl', (u0 - 0.07), u0, 0.0, (v1 + 0.07), (thick + 0.04), mats.stone_clad, 1.5);
    put('dr', u1, Math.min(length, (u1 + 0.07)), 0.0, (v1 + 0.07), (thick + 0.04), mats.stone_clad, 1.5);
    put('dt', u0, u1, v1, (v1 + 0.07), (thick + 0.04), mats.stone_clad, 1.5);
  }
  spans = (!$t(door) ? [[0.0, length]] : [[0.0, $float(door.localStartM)], [$float(door.localEndM), length]]);
  for ([u0, u1] of $it(spans)) {
    if (((u1 - u0) > 0.05)) {
      [lo, hi] = [$add(start, u0), $add(start, u1)];
      colliders.push(({ minX: $round(($t(is_h) ? lo : b.minXM), 4), maxX: $round(($t(is_h) ? hi : b.maxXM), 4), minZ: $round(($t(is_h) ? b.minZM : lo), 4), maxZ: $round(($t(is_h) ? b.maxZM : hi), 4), minY: $round(y0, 4), maxY: $round(y1, 4), floorIndex: $int(w.floorIndex) }));
    }
  }
}

function ab$_build_steel_steps(rs, mats, col, parent, colliders, stair_walk_zones) {
  let b, direction, edges, end_u, far_v, first, going, h, hi, inset, is_z, k, last, line, lo, n, p0, p1, p_i, pf, plate, r, rail, rise, rod, roof_v, si, spot, steel, t, tag, top, u, up, v, v0, v1, wide, y, y0, y1, zone;
  b = rs.bounds;
  direction = rs.direction;
  is_z = ($in(direction, ['north', 'south']));
  up = (($in(direction, ['south', 'east'])) ? 1.0 : (-1.0));
  [y0, y1] = [$float(rs.baseM), $float(rs.topM)];
  n = $int(rs.treads);
  [lo, hi] = ($t(is_z) ? [b.minZM, b.maxZM] : [b.minXM, b.maxXM]);
  [first, last] = ((up > 0) ? [lo, hi] : [hi, lo]);
  line = ($t(is_z) ? b.cxM : b.czM);
  wide = ($t(is_z) ? b.wM : b.dM);
  [steel, rail] = [mats.gate_metal, mats.railing];
  spot = (u, v, y) => {
    return ($t(is_z) ? [v, y, u] : [u, y, v]);
  };
  plate = (tag, u0, u1, v0, v1, ya, yb, mat = steel, bevel = 0.0) => {
    let su, sv, x, y, z;
    [x, y, z] = spot(($add(u0, u1) / 2), ($add(v0, v1) / 2), ($add(ya, yb) / 2));
    [su, sv] = [Math.abs((u1 - u0)), Math.abs((v1 - v0))];
    ab$make_uv_box(`roof_steps_${tag}`, ($t(is_z) ? sv : su), (yb - ya), ($t(is_z) ? su : sv), x, y, z, mat, col, 1.0, parent, bevel);
  };
  rod = (tag, p, q, r) => {
    ab$_add_rail_bar(`roof_steps_${tag}`, fa$g2b(...p), fa$g2b(...q), r, rail, col, parent);
  };
  going = ((hi - lo) / n);
  rise = ((y1 - y0) / n);
  edges = [((line - (wide / 2)) + 0.02), ((line + (wide / 2)) - 0.02)];
  for (si of $it($range(n))) {
    u = (first + ((up * (si + 0.5)) * going));
    top = (y0 + ((si + 1) * rise));
    plate(`tr${si}`, (u - 0.12), (u + 0.12), ((line - (wide / 2)) + 0.03), ((line + (wide / 2)) - 0.03), (top - 0.028), top, steel, 0.004);
  }
  for ([k, v] of $it($enumerate(edges))) {
    ab$make_inclined_slab(`roof_steps_side${k}`, spot(first, v, (y0 + 0.02)), spot(last, v, (y1 - 0.06)), 0.022, 0.17, is_z, steel, col, 1.0, parent);
    for ([h, r, tag] of $it([[0.92, 0.019, 'hr'], [0.48, 0.01, 'mr']])) {
      rod(`${tag}${k}`, spot(first, v, $add($add(y0, rise), h)), spot(last, v, $add(y1, h)), r);
    }
    for (p_i of $it($range(4))) {
      t = (p_i / 3.0);
      [u, y] = [(first + ((last - first) * t)), ($add(y0, rise) + (((y1 - y0) - rise) * t))];
      rod(`ps${k}${p_i}`, spot(u, v, (y - 0.05)), spot(u, v, (y + 0.92)), 0.014);
    }
  }
  zone = ({ minX: $round(b.minXM, 4), maxX: $round(b.maxXM, 4), minZ: $round(b.minZM, 4), maxZ: $round(b.maxZM, 4) });
  stair_walk_zones.push(({ ...zone, yStart: $round(y0, 4), yEnd: $round(y1, 4), direction: direction }));
  pf = $get(rs, 'platform');
  if ($t(pf)) {
    [p0, p1] = ($t(is_z) ? [pf.minZM, pf.maxZM] : [pf.minXM, pf.maxXM]);
    [v0, v1] = ($t(is_z) ? [pf.minXM, pf.maxXM] : [pf.minZM, pf.maxZM]);
    plate('deck', p0, p1, (v0 + 0.004), v1, (y1 - 0.045), (y1 - 0.002), steel, 0.004);
    roof_v = (($in($get(rs, 'roofSide'), ['north', 'west'])) ? v0 : v1);
    far_v = (($eq(roof_v, v0)) ? v1 : v0);
    end_u = ((up > 0) ? p1 : p0);
    inset = ((far_v > roof_v) ? 0.03 : (-0.03));
    for ([k, u] of $it($enumerate([(p0 + 0.04), (p1 - 0.04)]))) {
      rod(`leg${k}`, spot(u, (far_v - inset), y0), spot(u, (far_v - inset), (y1 + 0.92)), 0.022);
    }
    rod('leg2', spot((end_u - (up * 0.04)), (roof_v + (inset * 2)), (y1 - 0.05)), spot((end_u - (up * 0.04)), (roof_v + (inset * 2)), (y1 + 0.92)), 0.016);
    for ([h, r, tag] of $it([[0.92, 0.019, 'ph'], [0.48, 0.01, 'pm']])) {
      rod(`${tag}a`, spot((p0 + 0.04), (far_v - inset), $add(y1, h)), spot((p1 - 0.04), (far_v - inset), $add(y1, h)), r);
      rod(`${tag}b`, spot((end_u - (up * 0.04)), (far_v - inset), $add(y1, h)), spot((end_u - (up * 0.04)), (roof_v + (inset * 2)), $add(y1, h)), r);
    }
    zone = ({ minX: $round(pf.minXM, 4), maxX: $round(pf.maxXM, 4), minZ: $round(pf.minZM, 4), maxZ: $round(pf.maxZM, 4) });
    stair_walk_zones.push(({ ...zone, yStart: $round(y1, 4), yEnd: $round(y1, 4), direction: 'flat' }));
  }
}

function ab$_build_external_staircase(es, floor_to_floor_m, mats, col, colliders, stair_walk_zones) {
  let base_y, c_bot, c_top, cx_m, cx_s, cz_m, cz_s, d, direction, edge, end_x, end_z, f0, f_end_y, f_start_y, fb, fi, fl, flights, h_off, h_riser, is_z, landings, ld, li, n_floors, n_posts, near, ob, p, p0_w, p1_w, p_i, post_h, px, py_base, pz, q, r_bot, r_top, rad, rail_h, rise, rx, rz, s_top, si, span, stair_root, start_x, start_z, steps, t, tag, tg, ti, tiers, tower, tread_d, ul, w, w_slab, walls, wt, y0, y_mid, y_r, y_top;
  if (!$t(es)) {
    return null;
  }
  stair_root = fa$make_empty_group('external_staircase', [0, 0, 0], col);
  ob = es.outerBounds;
  wt = Math.max(0.18, $float(($t($get(es, 'wallThicknessM')) ? $get(es, 'wallThicknessM') : 0.18)));
  n_floors = Math.max(1, $int(($t($get(es, 'floorCount')) ? $get(es, 'floorCount') : 1)));
  tiers = Math.max(1, $int(($t($get(es, 'flightTiers')) ? $get(es, 'flightTiers') : 1)));
  base_y = $float(es.baseElevM);
  tower = ($t($get(es, 'towerWalls')) ? $get(es, 'towerWalls') : []);
  for (ti of $it($range(Math.max(tiers, n_floors)))) {
    tg = fa$make_empty_group(`ext_stair_tier_${ti}`, [0, 0, 0], col, stair_root);
    y0 = (base_y + (ti * floor_to_floor_m));
    y_mid = (y0 + (floor_to_floor_m * 0.5));
    y_top = $add(y0, floor_to_floor_m);
    walls = (() => { const $r = []; const $s26 = tower; for (const w of $it($s26)) { if (!($int(w.floorIndex) === ti)) continue; $r.push(w); } return $r; })();
    for (w of $it(walls)) {
      ab$_build_tower_wall(w, mats, col, colliders, tg);
    }
    c_bot = ((ti === 0) ? 0.222 : y0);
    c_top = (y_top - ((ti === (n_floors - 1)) ? 0.1524 : 0.0));
    for ([cx_m, cz_m, tag] of $it([[(ob.minXM + (wt / 2)), (ob.minZM + (wt / 2)), 'nw'], [(ob.maxXM - (wt / 2)), (ob.minZM + (wt / 2)), 'ne'], [(ob.minXM + (wt / 2)), (ob.maxZM - (wt / 2)), 'sw'], [(ob.maxXM - (wt / 2)), (ob.maxZM - (wt / 2)), 'se']])) {
      if ($any((() => { const $r = []; const $s27 = walls; for (const w of $it($s27)) { $r.push((((w.bounds.minXM - 0.03) < cx_m && cx_m < (w.bounds.maxXM + 0.03)) && ((w.bounds.minZM - 0.03) < cz_m && cz_m < (w.bounds.maxZM + 0.03)))); } return $r; })())) {
        continue;
      }
      if ((ti === 0)) {
        ab$make_uv_box(`stair_pad_${tag}`, (wt + 0.07), 0.22, (wt + 0.07), cx_m, 0.11, cz_m, mats.plinth, col, 1.0, tg);
      }
      ab$make_uv_box(`stair_col_${ti}_${tag}`, wt, (c_top - c_bot), wt, cx_m, ($add(c_bot, c_top) * 0.5), cz_m, mats.wall_exterior, col, 1.8, tg);
    }
    flights = ((ti === 0) ? $get(es, 'flights', []) : ($t($get(es, 'upperFlights')) ? $get(es, 'upperFlights') : $get(es, 'flights', [])));
    landings = ((ti === 0) ? $get(es, 'landings', []) : ($t($get(es, 'upperLandings')) ? $get(es, 'upperLandings') : $get(es, 'landings', [])));
    ul = $get(es, 'upperLandingBounds');
    if ((ti >= tiers)) {
      f0 = ($t(flights) ? flights[0] : null);
      if ((($eq(ti, tiers)) && $t(ul) && $t(f0))) {
        [fb, d] = [f0.bounds, f0.direction];
        if (($in(d, ['north', 'south']))) {
          edge = ((d === 'south') ? fb.minZM : fb.maxZM);
          near = (Math.min(Math.abs((edge - ul.minZM)), Math.abs((edge - ul.maxZM))) < 0.12);
          [p, q] = [[(fb.minXM + 0.03), y0, edge], [(fb.maxXM - 0.03), y0, edge]];
        } else {
          edge = ((d === 'east') ? fb.minXM : fb.maxXM);
          near = (Math.min(Math.abs((edge - ul.minXM)), Math.abs((edge - ul.maxXM))) < 0.12);
          [p, q] = [[edge, y0, (fb.minZM + 0.03)], [edge, y0, (fb.maxZM - 0.03)]];
        }
        if (($t(near) && !$t($get(es, 'stepsInWell')))) {
          for ([h_off, rad, tag] of $it([[0.92, 0.023, 'h'], [0.5, 0.012, 'm'], [0.17, 0.012, 'b']])) {
            ab$_add_rail_bar(`well_${tag}`, fa$g2b(p[0], $add(y0, h_off), p[2]), fa$g2b(q[0], $add(y0, h_off), q[2]), rad, mats.railing, col, tg);
          }
          for (p_i of $it($range(5))) {
            t = (p_i / 4.0);
            fa$make_cylinder(`well_p${p_i}`, 0.016, 0.94, fa$g2b((p[0] + ((q[0] - p[0]) * t)), (y0 + 0.45), (p[2] + ((q[2] - p[2]) * t))), mats.railing, col, 8, undefined, tg);
          }
          colliders.push(({ minX: $round((Math.min(p[0], q[0]) - 0.03), 4), maxX: $round((Math.max(p[0], q[0]) + 0.03), 4), minZ: $round((Math.min(p[2], q[2]) - 0.03), 4), maxZ: $round((Math.max(p[2], q[2]) + 0.03), 4), minY: $round((y0 + 0.1), 4), maxY: $round((y0 + 0.95), 4), floorIndex: ti }));
        }
      }
      continue;
    }
    for ([fi, fl] of $it($enumerate(flights))) {
      fb = fl.bounds;
      direction = fl.direction;
      steps = Math.max(5, $int(($t($get(fl, 'treads')) ? $get(fl, 'treads') : 8)));
      f_start_y = ((fi === 0) ? y0 : y_mid);
      f_end_y = (f_start_y + (floor_to_floor_m * 0.5));
      rise = ((floor_to_floor_m * 0.5) / steps);
      is_z = ($in(direction, ['north', 'south']));
      span = ($t(is_z) ? fb.dM : fb.wM);
      tread_d = (span / steps);
      if ((direction === 'south')) {
        p0_w = [fb.cxM, (f_start_y - 0.036), fb.minZM];
        p1_w = [fb.cxM, (f_end_y - 0.036), fb.maxZM];
        w_slab = (fb.wM - 0.03);
      } else if ((direction === 'north')) {
        p0_w = [fb.cxM, (f_start_y - 0.036), fb.maxZM];
        p1_w = [fb.cxM, (f_end_y - 0.036), fb.minZM];
        w_slab = (fb.wM - 0.03);
      } else if ((direction === 'east')) {
        p0_w = [fb.minXM, (f_start_y - 0.036), fb.czM];
        p1_w = [fb.maxXM, (f_end_y - 0.036), fb.czM];
        w_slab = (fb.dM - 0.03);
      } else {
        p0_w = [fb.maxXM, (f_start_y - 0.036), fb.czM];
        p1_w = [fb.minXM, (f_end_y - 0.036), fb.czM];
        w_slab = (fb.dM - 0.03);
      }
      ab$make_inclined_slab(`st_waist_${ti}_${fi}`, p0_w, p1_w, w_slab, 0.16, is_z, mats.wall_exterior, col, 1.5, tg);
      for (si of $it($range(steps))) {
        s_top = (f_start_y + ((si + 1) * rise));
        r_bot = ((f_start_y + (si * rise)) - 0.045);
        r_top = (s_top - 0.032);
        h_riser = Math.max(0.03, (r_top - r_bot));
        y_r = ($add(r_bot, r_top) * 0.5);
        if ((direction === 'south')) {
          cz_s = (fb.minZM + ((si + 0.5) * tread_d));
          ab$make_uv_box(`st_${ti}_${fi}_${si}`, fb.wM, h_riser, (tread_d - 0.002), fb.cxM, y_r, cz_s, mats.stair_riser, col, 1.0, tg);
          ab$make_uv_box(`strd_${ti}_${fi}_${si}`, (fb.wM + 0.006), 0.03, (tread_d + 0.018), fb.cxM, (s_top - 0.015), (cz_s - 0.009), mats.stair_tread, col, 1.0, tg, 0.004);
        } else if ((direction === 'north')) {
          cz_s = (fb.maxZM - ((si + 0.5) * tread_d));
          ab$make_uv_box(`st_${ti}_${fi}_${si}`, fb.wM, h_riser, (tread_d - 0.002), fb.cxM, y_r, cz_s, mats.stair_riser, col, 1.0, tg);
          ab$make_uv_box(`strd_${ti}_${fi}_${si}`, (fb.wM + 0.006), 0.03, (tread_d + 0.018), fb.cxM, (s_top - 0.015), (cz_s + 0.009), mats.stair_tread, col, 1.0, tg, 0.004);
        } else if ((direction === 'east')) {
          cx_s = (fb.minXM + ((si + 0.5) * tread_d));
          ab$make_uv_box(`st_${ti}_${fi}_${si}`, (tread_d - 0.002), h_riser, fb.dM, cx_s, y_r, fb.czM, mats.stair_riser, col, 1.0, tg);
          ab$make_uv_box(`strd_${ti}_${fi}_${si}`, (tread_d + 0.018), 0.03, (fb.dM + 0.006), (cx_s - 0.009), (s_top - 0.015), fb.czM, mats.stair_tread, col, 1.0, tg, 0.004);
        } else {
          cx_s = (fb.maxXM - ((si + 0.5) * tread_d));
          ab$make_uv_box(`st_${ti}_${fi}_${si}`, (tread_d - 0.002), h_riser, fb.dM, cx_s, y_r, fb.czM, mats.stair_riser, col, 1.0, tg);
          ab$make_uv_box(`strd_${ti}_${fi}_${si}`, (tread_d + 0.018), 0.03, (fb.dM + 0.006), (cx_s + 0.009), (s_top - 0.015), fb.czM, mats.stair_tread, col, 1.0, tg, 0.004);
        }
      }
      rail_h = 0.92;
      n_posts = Math.max(4, Math.min(7, ($int($round((span / 0.58))) + 1)));
      if ($t(is_z)) {
        rx = ((fi === 0) ? (fb.maxXM - 0.05) : (fb.minXM + 0.05));
        start_z = ((direction === 'south') ? fb.minZM : fb.maxZM);
        end_z = ((direction === 'south') ? fb.maxZM : fb.minZM);
        for (p_i of $it($range(n_posts))) {
          t = (p_i / Math.max(1, (n_posts - 1)));
          pz = (start_z + ((end_z - start_z) * t));
          py_base = ((f_start_y + ((f_end_y - f_start_y) * t)) - 0.04);
          post_h = (rail_h + 0.04);
          fa$make_cylinder(`bal_${ti}_${fi}_${p_i}`, 0.016, post_h, fa$g2b(rx, (py_base + (post_h * 0.5)), pz), mats.railing, col, 8, undefined, tg);
        }
        for ([h_off, rad, tag] of $it([[rail_h, 0.023, 'hr'], [(rail_h * 0.54), 0.012, 'mr'], [(rail_h * 0.18), 0.012, 'br']])) {
          ab$_add_rail_bar(`${tag}_${ti}_${fi}`, fa$g2b(rx, $add(f_start_y, h_off), start_z), fa$g2b(rx, $add(f_end_y, h_off), end_z), rad, mats.railing, col, tg);
        }
      } else {
        rz = ((fi === 0) ? (fb.maxZM - 0.05) : (fb.minZM + 0.05));
        start_x = ((direction === 'east') ? fb.minXM : fb.maxXM);
        end_x = ((direction === 'east') ? fb.maxXM : fb.minXM);
        for (p_i of $it($range(n_posts))) {
          t = (p_i / Math.max(1, (n_posts - 1)));
          px = (start_x + ((end_x - start_x) * t));
          py_base = ((f_start_y + ((f_end_y - f_start_y) * t)) - 0.04);
          post_h = (rail_h + 0.04);
          fa$make_cylinder(`bal_${ti}_${fi}_${p_i}`, 0.016, post_h, fa$g2b(px, (py_base + (post_h * 0.5)), rz), mats.railing, col, 8, undefined, tg);
        }
        for ([h_off, rad, tag] of $it([[rail_h, 0.023, 'hr'], [(rail_h * 0.54), 0.012, 'mr'], [(rail_h * 0.18), 0.012, 'br']])) {
          ab$_add_rail_bar(`${tag}_${ti}_${fi}`, fa$g2b(start_x, $add(f_start_y, h_off), rz), fa$g2b(end_x, $add(f_end_y, h_off), rz), rad, mats.railing, col, tg);
        }
      }
      stair_walk_zones.push(({ minX: $round(fb.minXM, 4), maxX: $round(fb.maxXM, 4), minZ: $round(fb.minZM, 4), maxZ: $round(fb.maxZM, 4), yStart: $round(f_start_y, 4), yEnd: $round(f_end_y, 4), direction: direction }));
    }
    for ([li, ld] of $it($enumerate(landings))) {
      ab$make_uv_box(`st_land_${ti}_${li}`, ld.wM, 0.18, ld.dM, ld.cxM, (y_mid - 0.092), ld.czM, mats.wall_exterior, col, 1.4, tg);
      ab$make_uv_box(`st_land_cap_${ti}_${li}`, (ld.wM + 0.02), 0.028, (ld.dM + 0.02), ld.cxM, (y_mid - 0.014), ld.czM, mats.stair_tread, col, 1.0, tg, 0.004);
      stair_walk_zones.push(({ minX: $round(ld.minXM, 4), maxX: $round(ld.maxXM, 4), minZ: $round(ld.minZM, 4), maxZ: $round(ld.maxZM, 4), yStart: $round(y_mid, 4), yEnd: $round(y_mid, 4), direction: 'flat' }));
    }
    if ($t(ul)) {
      ab$make_uv_box(`st_ul_${ti}`, ul.wM, 0.18, ul.dM, ul.cxM, (y_top - 0.092), ul.czM, mats.wall_exterior, col, 1.4, tg);
      ab$make_uv_box(`st_ul_cap_${ti}`, (ul.wM + 0.02), 0.028, (ul.dM + 0.02), ul.cxM, (y_top - 0.014), ul.czM, mats.stair_tread, col, 1.0, tg, 0.004);
      stair_walk_zones.push(({ minX: $round(ul.minXM, 4), maxX: $round(ul.maxXM, 4), minZ: $round(ul.minZM, 4), maxZ: $round(ul.maxZM, 4), yStart: $round(y_top, 4), yEnd: $round(y_top, 4), direction: 'flat' }));
    }
  }
}

function ab$_build_floor_tiles(floor_data, y_top, mats, col, parent) {
  let a, all_tiles, b, c, cand, candidates, eff_tp, fi, fill_tp, grid, gx, gz, i, idx, ix, iz, j, near, nx, nz, op, op_maxx, op_maxz, op_minx, op_minz, open_plan, ovx, ovz, p, r, rid, same, same_open, seam_fills, t, tb, tile_cy, tile_t, tp, used, w, wb, xe, xs, ze, zs;
  tile_t = 0.024;
  tile_cy = ((y_top + 0.001) + (tile_t * 0.5));
  candidates = [];
  for (p of $it($get(floor_data, 'parts', []))) {
    b = p.bounds;
    candidates.push(({ minXM: b.minXM, maxXM: b.maxXM, minZM: b.minZM, maxZM: b.maxZM, type: p.type, mg: $get(p, 'mergeGroup') }));
  }
  for (tb of $it($get(floor_data, 'terraceBridges', []))) {
    b = tb.bounds;
    candidates.push(({ minXM: b.minXM, maxXM: b.maxXM, minZM: b.minZM, maxZM: b.maxZM, type: 'open_terrace', mg: null }));
  }
  for (b of $it(($t($get(floor_data, 'passageDecks')) ? $get(floor_data, 'passageDecks') : []))) {
    candidates.push(({ minXM: b.minXM, maxXM: b.maxXM, minZM: b.minZM, maxZM: b.maxZM, type: 'open_terrace', mg: null }));
  }
  open_plan = new Set(['living', 'dining', 'family_lounge', 'passage']);
  seam_fills = [];
  for (i of $it($range($len(candidates)))) {
    for (j of $it($range((i + 1), $len(candidates)))) {
      [a, b] = [$ix(candidates, i), $ix(candidates, j)];
      same_open = (($in(a.type, open_plan)) && ($in(b.type, open_plan)));
      same_open = ($t(same_open) ? same_open : (((a.type === 'kitchen') && ($in(b.type, open_plan))) ? ((a.type === 'kitchen') && ($in(b.type, open_plan))) : ((b.type === 'kitchen') && ($in(a.type, open_plan)))));
      same = ($t(same_open) ? same_open : (((a.type === 'open_terrace') && (b.type === 'open_terrace')) ? ((a.type === 'open_terrace') && (b.type === 'open_terrace')) : ($t(a.mg) ? ($t(b.mg) ? ($eq(a.mg, b.mg)) : b.mg) : a.mg)));
      if (!$t(same)) {
        continue;
      }
      fill_tp = ($t(same_open) ? 'living' : a.type);
      ovz = (Math.min(a.maxZM, b.maxZM) - Math.max(a.minZM, b.minZM));
      ovx = (Math.min(a.maxXM, b.maxXM) - Math.max(a.minXM, b.minXM));
      gx = Math.max((a.minXM - b.maxXM), (b.minXM - a.maxXM), 0);
      gz = Math.max((a.minZM - b.maxZM), (b.minZM - a.maxZM), 0);
      if (((ovz > 0.02) && (0.002 < gx && gx <= 0.25))) {
        seam_fills.push(({ minXM: Math.min(a.maxXM, b.maxXM), maxXM: Math.max(a.minXM, b.minXM), minZM: Math.max(a.minZM, b.minZM), maxZM: Math.min(a.maxZM, b.maxZM), type: fill_tp }));
      } else if (((ovx > 0.02) && (0.002 < gz && gz <= 0.25))) {
        seam_fills.push(({ minXM: Math.max(a.minXM, b.minXM), maxXM: Math.min(a.maxXM, b.maxXM), minZM: Math.min(a.maxZM, b.maxZM), maxZM: Math.max(a.minZM, b.minZM), type: fill_tp }));
      }
    }
  }
  for (w of $it($get(floor_data, 'walls', []))) {
    if (($get(w, 'kind') !== 'internal')) {
      continue;
    }
    wb = w.bounds;
    for (op of $it(($t($get(w, 'openings')) ? $get(w, 'openings') : []))) {
      if ((!$in($get(op, 'kind'), ['open_arch', 'door']))) {
        continue;
      }
      if ((w.orientation === 'h')) {
        op_minx = ($float(op.cxM) - ($float(op.widthM) * 0.5));
        op_maxx = ($float(op.cxM) + ($float(op.widthM) * 0.5));
        tp = 'living';
        for (rid of $it(($t($get(w, 'roomIds')) ? $get(w, 'roomIds') : []))) {
          cand = $next((() => { const $r = []; const $s28 = $get(floor_data, 'parts', []); for (const p of $it($s28)) { if (!($eq(p.id, rid))) continue; $r.push(p.type); } return $r; })(), null);
          if (($t(cand) && (cand !== 'open_terrace'))) {
            tp = cand;
            if (($in(cand, ['living', 'family_lounge', 'drawing']))) {
              break;
            }
          }
        }
        seam_fills.push(({ minXM: op_minx, maxXM: op_maxx, minZM: (wb.minZM - 0.002), maxZM: (wb.maxZM + 0.002), type: tp }));
      } else {
        op_minz = ($float(op.czM) - ($float(op.widthM) * 0.5));
        op_maxz = ($float(op.czM) + ($float(op.widthM) * 0.5));
        tp = 'living';
        for (rid of $it(($t($get(w, 'roomIds')) ? $get(w, 'roomIds') : []))) {
          cand = $next((() => { const $r = []; const $s29 = $get(floor_data, 'parts', []); for (const p of $it($s29)) { if (!($eq(p.id, rid))) continue; $r.push(p.type); } return $r; })(), null);
          if (($t(cand) && (cand !== 'open_terrace'))) {
            tp = cand;
            if (($in(cand, ['living', 'family_lounge', 'drawing']))) {
              break;
            }
          }
        }
        seam_fills.push(({ minXM: (wb.minXM - 0.002), maxXM: (wb.maxXM + 0.002), minZM: op_minz, maxZM: op_maxz, type: tp }));
      }
    }
  }
  all_tiles = [];
  for (t of $it($add(candidates, seam_fills))) {
    eff_tp = (($in(t.type, open_plan)) ? 'living' : t.type);
    all_tiles.push(({ ...t, type: eff_tp }));
  }
  if (!$t(all_tiles)) {
    return null;
  }
  xs = ab$_unique_coords((() => { const $r = []; const $s30 = all_tiles; for (const t of $it($s30)) { const $s31 = [t.minXM, t.maxXM]; for (const v of $it($s31)) { $r.push(v); } } return $r; })());
  zs = ab$_unique_coords((() => { const $r = []; const $s32 = all_tiles; for (const t of $it($s32)) { const $s33 = [t.minZM, t.maxZM]; for (const v of $it($s33)) { $r.push(v); } } return $r; })());
  [nx, nz] = [($len(xs) - 1), ($len(zs) - 1)];
  if (((nx <= 0) || (nz <= 0))) {
    return null;
  }
  grid = (() => { const $r = []; const $s34 = $range(nz); for (const iz of $it($s34)) { $r.push((() => { const $r = []; const $s35 = $range(nx); for (const ix of $it($s35)) { $r.push($next((() => { const $r = []; const $s36 = all_tiles; for (const t of $it($s36)) { if (!((t.minXM <= ($add($ix(xs, ix), $ix(xs, (ix + 1))) / 2) && ($add($ix(xs, ix), $ix(xs, (ix + 1))) / 2) <= t.maxXM) && (t.minZM <= ($add($ix(zs, iz), $ix(zs, (iz + 1))) / 2) && ($add($ix(zs, iz), $ix(zs, (iz + 1))) / 2) <= t.maxZM))) continue; $r.push(t.type); } return $r; })(), null)); } return $r; })()); } return $r; })();
  for (iz of $it($range(nz))) {
    for (ix of $it($range(nx))) {
      if (($t($ix($ix(grid, iz), ix)) || (($ix(xs, (ix + 1)) - $ix(xs, ix)) > 0.25) || (($ix(zs, (iz + 1)) - $ix(zs, iz)) > 0.25))) {
        continue;
      }
      near = (() => { const $r = []; const $s37 = [[iz, (ix - 1)], [iz, (ix + 1)], [(iz - 1), ix], [(iz + 1), ix]]; for (const [j, i] of $it($s37)) { if (!((0 <= j && j < nz) && (0 <= i && i < nx) && $t($ix($ix(grid, j), i)) && ($ix($ix(grid, j), i) !== 'open_terrace'))) continue; $r.push($ix($ix(grid, j), i)); } return $r; })();
      if (($len(near) >= 2)) {
        $ix(grid, iz)[ix] = (($in('living', near)) ? 'living' : near[0]);
      }
    }
  }
  used = (() => { const $r = []; const $s38 = $range(nz); for (const _ of $it($s38)) { $r.push($rep([false], nx)); } return $r; })();
  fi = floor_data.floorIndex;
  idx = 0;
  for (iz of $it($range(nz))) {
    for (ix of $it($range(nx))) {
      tp = $ix($ix(grid, iz), ix);
      if ((!$t(tp) || $t($ix($ix(used, iz), ix)))) {
        continue;
      }
      xe = (ix + 1);
      while (((xe < nx) && ($eq($ix($ix(grid, iz), xe), tp)) && !$t($ix($ix(used, iz), xe)))) {
        xe += 1;
      }
      ze = (iz + 1);
      while (((ze < nz) && $all((() => { const $r = []; const $s39 = $range(ix, xe); for (const k of $it($s39)) { $r.push((($eq($ix($ix(grid, ze), k), tp)) && !$t($ix($ix(used, ze), k)))); } return $r; })()))) {
        ze += 1;
      }
      for (r of $it($range(iz, ze))) {
        for (c of $it($range(ix, xe))) {
          $ix(used, r)[c] = true;
        }
      }
      idx += 1;
      ab$make_uv_box(`tile_f${fi}_${idx}_${tp}`, ($ix(xs, xe) - $ix(xs, ix)), tile_t, ($ix(zs, ze) - $ix(zs, iz)), ($add($ix(xs, ix), $ix(xs, xe)) / 2), tile_cy, ($add($ix(zs, iz), $ix(zs, ze)) / 2), ml$floor_mat_for_room(tp, mats), col, ml$tile_span_for_room(tp), parent);
    }
  }
}

function ab$_build_slatted_gate(side, idx, is_h, c0, c1, gh, fixed, mats, site_col, comp_root) {
  let bar_w, bi, bot_y, bx, bz, frame_t, inner_s, mid, mid_y, n_bars, span, top_y;
  span = ((c1 - c0) * 0.94);
  mid = ($add(c0, c1) * 0.5);
  bot_y = 0.08;
  top_y = $add(bot_y, gh);
  mid_y = ($add(bot_y, top_y) * 0.5);
  frame_t = 0.048;
  bar_w = 0.024;
  n_bars = Math.max(5, Math.min(14, $int($round((span / 0.16)))));
  if ($t(is_h)) {
    ab$make_uv_box(`gate_fT_${side}_${idx}`, span, frame_t, 0.046, mid, (top_y - (frame_t * 0.5)), fixed, mats.gate_metal, site_col, 1.0, comp_root);
    ab$make_uv_box(`gate_fB_${side}_${idx}`, span, frame_t, 0.046, mid, (bot_y + (frame_t * 0.5)), fixed, mats.gate_metal, site_col, 1.0, comp_root);
    ab$make_uv_box(`gate_fL_${side}_${idx}`, frame_t, ((gh - (2 * frame_t)) - 0.002), 0.046, ((mid - (span * 0.5)) + (frame_t * 0.5)), mid_y, fixed, mats.gate_metal, site_col, 1.0, comp_root);
    ab$make_uv_box(`gate_fR_${side}_${idx}`, frame_t, ((gh - (2 * frame_t)) - 0.002), 0.046, ((mid + (span * 0.5)) - (frame_t * 0.5)), mid_y, fixed, mats.gate_metal, site_col, 1.0, comp_root);
    inner_s = (span - (2 * frame_t));
    for (bi of $it($range(1, n_bars))) {
      bx = ((mid - (inner_s * 0.5)) + (inner_s * (bi / n_bars)));
      ab$make_uv_box(`gate_b_${side}_${idx}_${bi}`, bar_w, ((gh - (2 * frame_t)) - 0.002), 0.026, bx, mid_y, fixed, mats.gate_metal, site_col, 1.0, comp_root);
    }
  } else {
    ab$make_uv_box(`gate_fT_${side}_${idx}`, 0.046, frame_t, span, fixed, (top_y - (frame_t * 0.5)), mid, mats.gate_metal, site_col, 1.0, comp_root);
    ab$make_uv_box(`gate_fB_${side}_${idx}`, 0.046, frame_t, span, fixed, (bot_y + (frame_t * 0.5)), mid, mats.gate_metal, site_col, 1.0, comp_root);
    ab$make_uv_box(`gate_fL_${side}_${idx}`, 0.046, ((gh - (2 * frame_t)) - 0.002), frame_t, fixed, mid_y, ((mid - (span * 0.5)) + (frame_t * 0.5)), mats.gate_metal, site_col, 1.0, comp_root);
    ab$make_uv_box(`gate_fR_${side}_${idx}`, 0.046, ((gh - (2 * frame_t)) - 0.002), frame_t, fixed, mid_y, ((mid + (span * 0.5)) - (frame_t * 0.5)), mats.gate_metal, site_col, 1.0, comp_root);
    inner_s = (span - (2 * frame_t));
    for (bi of $it($range(1, n_bars))) {
      bz = ((mid - (inner_s * 0.5)) + (inner_s * (bi / n_bars)));
      ab$make_uv_box(`gate_b_${side}_${idx}_${bi}`, 0.026, ((gh - (2 * frame_t)) - 0.002), bar_w, fixed, mid_y, bz, mats.gate_metal, site_col, 1.0, comp_root);
    }
  }
}

function ab$_build_column_and_cap(prefix, cx, cz, base_y, top_y, mats, col, parent, col_w = 0.2286) {
  let cap_h, pad_h, pcap_h, shaft_bot, shaft_top, total_h;
  total_h = (top_y - base_y);
  if ((total_h < 0.6)) {
    return null;
  }
  pad_h = Math.min(0.18, (total_h * 0.12));
  cap_h = Math.min(0.12, (total_h * 0.1));
  pcap_h = 0.028;
  shaft_bot = ($add($add(base_y, pad_h), pcap_h) + 0.002);
  shaft_top = ((top_y - cap_h) - 0.002);
  if (((shaft_top - shaft_bot) < 0.25)) {
    ab$make_uv_box(`${prefix}_sh`, col_w, (total_h - 0.002), col_w, cx, (base_y + (total_h * 0.5)), cz, mats.wall_exterior, col, 1.8, parent);
    return null;
  }
  ab$make_uv_box(`${prefix}_pad`, (col_w + 0.07), pad_h, (col_w + 0.07), cx, (base_y + (pad_h * 0.5)), cz, mats.plinth, col, 1.2, parent);
  ab$make_uv_box(`${prefix}_pcap`, (col_w + 0.1), pcap_h, (col_w + 0.1), cx, (($add(base_y, pad_h) + (pcap_h * 0.5)) + 0.001), cz, mats.skirting, col, 1.0, parent, 0.004);
  ab$make_uv_box(`${prefix}_sh`, col_w, (shaft_top - shaft_bot), col_w, cx, ($add(shaft_bot, shaft_top) * 0.5), cz, mats.wall_exterior, col, 1.8, parent);
  ab$make_uv_box(`${prefix}_cap`, (col_w + 0.06), cap_h, (col_w + 0.06), cx, ((shaft_top + 0.002) + (cap_h * 0.5)), cz, mats.wall_trim, col, 1.0, parent, 0.005);
}

function ab$_front_slab_plates(env, level) {
  let fcs;
  fcs = ($t($get(env, 'frontCeilingSlab')) ? $get(env, 'frontCeilingSlab') : ({}));
  if ((level < 1)) {
    return [];
  }
  return ($t($get(fcs, 'upperOuterBoundsList')) ? $get(fcs, 'upperOuterBoundsList') : ($t($get(fcs, 'outerBoundsList')) ? $get(fcs, 'outerBoundsList') : []));
}

function ab$_add_upper_slab_supports(fl, prev_fl, slab_in, slab_bot, pb, env, mats, fl_col, parent, colliders, resting = [], vehicles = []) {
  let _in_any, a, at, b, base_y, beam_h, beam_idx, beam_u0, beam_u1, beam_w, beam_y, best, bi, cells, cid, col_pts, col_top_y, col_w, comp_id, coord, curr_rects, cx_c, cx_i, cz_c, cz_i, d_near, decks, dx, dz, e, edge_buckets, fi, hi, inset, is_blocked, is_curr, is_h, is_sup, is_unsup, ix, iz, keep_comp, line_c, lo, max_depth, max_x, max_z, min_x, min_z, n_bays, nx, nx_i, nz, nz_i, on_terrace, placed, prev_enclosed, prev_fi, prev_terraces, prev_walls, prev_y, pt, push_e, px, pz, raw_x, raw_z, s0, s1, side, span_len, spots, stack, sup_in, sup_rects, sup_xs, u, u0, u1, v, vb, w, wb, xs, zs;
  fi = fl.floorIndex;
  prev_fi = prev_fl.floorIndex;
  prev_y = $float(prev_fl.baseElevM);
  curr_rects = ab$disjoint_union_rects(slab_in);
  if (!$t(curr_rects)) {
    return null;
  }
  sup_in = (() => { const $r = []; const $s40 = $get(prev_fl, 'parts', []); for (const p of $it($s40)) { if (!(p.type !== 'open_terrace')) continue; $r.push(ab$_clamp_plate(p.bounds, 0.25, pb)); } return $r; })();
  $extend(sup_in, ab$_front_slab_plates(env, fi));
  $extend(sup_in, resting);
  sup_rects = ab$disjoint_union_rects(sup_in);
  xs = ab$_unique_coords((() => { const $r = []; const $s41 = $add(curr_rects, sup_rects); for (const p of $it($s41)) { const $s42 = [p.minXM, p.maxXM]; for (const v of $it($s42)) { $r.push(v); } } return $r; })());
  zs = ab$_unique_coords((() => { const $r = []; const $s43 = $add(curr_rects, sup_rects); for (const p of $it($s43)) { const $s44 = [p.minZM, p.maxZM]; for (const v of $it($s44)) { $r.push(v); } } return $r; })());
  [nx, nz] = [($len(xs) - 1), ($len(zs) - 1)];
  if (((nx <= 0) || (nz <= 0))) {
    return null;
  }
  _in_any = (rects, x, z) => {
    return $any((() => { const $r = []; const $s45 = rects; for (const r of $it($s45)) { $r.push(((r.minXM <= x && x <= r.maxXM) && (r.minZM <= z && z <= r.maxZM))); } return $r; })());
  };
  is_curr = (() => { const $r = []; const $s46 = $range(nz); for (const iz of $it($s46)) { $r.push((() => { const $r = []; const $s47 = $range(nx); for (const ix of $it($s47)) { $r.push(_in_any(curr_rects, ($add($ix(xs, ix), $ix(xs, (ix + 1))) * 0.5), ($add($ix(zs, iz), $ix(zs, (iz + 1))) * 0.5))); } return $r; })()); } return $r; })();
  is_sup = (() => { const $r = []; const $s48 = $range(nz); for (const iz of $it($s48)) { $r.push((() => { const $r = []; const $s49 = $range(nx); for (const ix of $it($s49)) { $r.push(_in_any(sup_rects, ($add($ix(xs, ix), $ix(xs, (ix + 1))) * 0.5), ($add($ix(zs, iz), $ix(zs, (iz + 1))) * 0.5))); } return $r; })()); } return $r; })();
  is_unsup = (() => { const $r = []; const $s50 = $range(nz); for (const iz of $it($s50)) { $r.push((() => { const $r = []; const $s51 = $range(nx); for (const ix of $it($s51)) { $r.push(($t($ix($ix(is_curr, iz), ix)) ? !$t($ix($ix(is_sup, iz), ix)) : $ix($ix(is_curr, iz), ix))); } return $r; })()); } return $r; })();
  comp_id = (() => { const $r = []; const $s52 = $range(nz); for (const _ of $it($s52)) { $r.push($rep([(-1)], nx)); } return $r; })();
  keep_comp = $set();
  cid = 0;
  for (iz of $it($range(nz))) {
    for (ix of $it($range(nx))) {
      if ((!$t($ix($ix(is_unsup, iz), ix)) || ($ix($ix(comp_id, iz), ix) >= 0))) {
        continue;
      }
      stack = [[ix, iz]];
      $ix(comp_id, iz)[ix] = cid;
      cells = [];
      while ($t(stack)) {
        [cx_i, cz_i] = stack.pop();
        cells.push([cx_i, cz_i]);
        for ([dx, dz] of $it([[1, 0], [(-1), 0], [0, 1], [0, (-1)]])) {
          [nx_i, nz_i] = [$add(cx_i, dx), $add(cz_i, dz)];
          if (((0 <= nx_i && nx_i < nx) && (0 <= nz_i && nz_i < nz) && $t($ix($ix(is_unsup, nz_i), nx_i)) && ($ix($ix(comp_id, nz_i), nx_i) < 0))) {
            $ix(comp_id, nz_i)[nx_i] = cid;
            stack.push([nx_i, nz_i]);
          }
        }
      }
      min_x = $min((() => { const $r = []; const $s53 = cells; for (const [a, ] of $it($s53)) { $r.push($ix(xs, a)); } return $r; })(), null);
      max_x = $max((() => { const $r = []; const $s54 = cells; for (const [a, ] of $it($s54)) { $r.push($ix(xs, (a + 1))); } return $r; })(), null);
      min_z = $min((() => { const $r = []; const $s55 = cells; for (const [, b] of $it($s55)) { $r.push($ix(zs, b)); } return $r; })(), null);
      max_z = $max((() => { const $r = []; const $s56 = cells; for (const [, b] of $it($s56)) { $r.push($ix(zs, (b + 1))); } return $r; })(), null);
      sup_xs = (() => { const $r = []; const $s57 = $range(nz); for (const b of $it($s57)) { const $s58 = $range(nx); for (const a of $it($s58)) { if (!$t($ix($ix(is_sup, b), a))) continue; $r.push([($add($ix(xs, a), $ix(xs, (a + 1))) * 0.5), ($add($ix(zs, b), $ix(zs, (b + 1))) * 0.5)]); } } return $r; })();
      max_depth = 0.0;
      if (!$t(sup_xs)) {
        max_depth = Math.max((max_x - min_x), (max_z - min_z));
      } else {
        for ([a, b] of $it(cells)) {
          for ([px, pz] of $it([[$ix(xs, a), $ix(zs, b)], [$ix(xs, (a + 1)), $ix(zs, b)], [$ix(xs, a), $ix(zs, (b + 1))], [$ix(xs, (a + 1)), $ix(zs, (b + 1))]])) {
            d_near = $min((() => { const $r = []; const $s59 = sup_xs; for (const [sx, sz] of $it($s59)) { $r.push(Math.max(Math.abs((px - sx)), Math.abs((pz - sz)))); } return $r; })(), null);
            if ((d_near > max_depth)) {
              max_depth = d_near;
            }
          }
        }
      }
      if (((max_depth >= 0.9) && (Math.min((max_x - min_x), (max_z - min_z)) >= 0.85))) {
        keep_comp.add(cid);
      }
      cid += 1;
    }
  }
  if (!$t(keep_comp)) {
    return null;
  }
  edge_buckets = ({});
  push_e = (side, coord, a, b) => {
    let key;
    key = `${side}:${$fix(coord, 3)}`;
    $setdefault(edge_buckets, key, ({ side: side, coord: coord, spans: [] })).spans.push([a, b]);
  };
  for (iz of $it($range(nz))) {
    for (ix of $it($range(nx))) {
      if ((!$in($ix($ix(comp_id, iz), ix), keep_comp))) {
        continue;
      }
      if (((iz === 0) || !$t($ix($ix(is_curr, (iz - 1)), ix)))) {
        push_e('north', $ix(zs, iz), $ix(xs, ix), $ix(xs, (ix + 1)));
      }
      if (((iz === (nz - 1)) || !$t($ix($ix(is_curr, (iz + 1)), ix)))) {
        push_e('south', $ix(zs, (iz + 1)), $ix(xs, ix), $ix(xs, (ix + 1)));
      }
      if (((ix === 0) || !$t($ix($ix(is_curr, iz), (ix - 1))))) {
        push_e('west', $ix(xs, ix), $ix(zs, iz), $ix(zs, (iz + 1)));
      }
      if (((ix === (nx - 1)) || !$t($ix($ix(is_curr, iz), (ix + 1))))) {
        push_e('east', $ix(xs, (ix + 1)), $ix(zs, iz), $ix(zs, (iz + 1)));
      }
    }
  }
  inset = 0.255;
  beam_h = 0.18;
  beam_w = 0.2;
  beam_y = ((slab_bot - (beam_h * 0.5)) - 0.002);
  col_top_y = ((slab_bot - beam_h) - 0.004);
  col_w = 0.2286;
  col_pts = [];
  beam_idx = 0;
  for (e of $it($values(edge_buckets))) {
    side = e.side;
    coord = e.coord;
    is_h = ($in(side, ['north', 'south']));
    line_c = (($in(side, ['north', 'west'])) ? $add(coord, inset) : (coord - inset));
    for ([s0, s1] of $it(ab$_merge_spans(e.spans, 0.05))) {
      if (((s1 - s0) < 0.35)) {
        continue;
      }
      u0 = $add(s0, (!$t(_in_any(sup_rects, ($t(is_h) ? (s0 - 0.05) : line_c), ($t(is_h) ? line_c : (s0 - 0.05)))) ? inset : 0.0));
      u1 = (s1 - (!$t(_in_any(sup_rects, ($t(is_h) ? (s1 + 0.05) : line_c), ($t(is_h) ? line_c : (s1 + 0.05)))) ? inset : 0.0));
      if (((u1 - u0) < 0.25)) {
        continue;
      }
      beam_idx += 1;
      if ($t(is_h)) {
        ab$make_uv_box(`ubeam_f${fi}_${beam_idx}`, ((u1 - u0) + beam_w), beam_h, beam_w, ($add(u0, u1) * 0.5), beam_y, line_c, mats.wall_exterior, fl_col, 1.8, parent);
      } else {
        ab$make_uv_box(`ubeam_f${fi}_${beam_idx}`, beam_w, beam_h, ((u1 - u0) + beam_w), line_c, beam_y, ($add(u0, u1) * 0.5), mats.wall_exterior, fl_col, 1.8, parent);
      }
      span_len = (u1 - u0);
      n_bays = Math.max(1, $int(Math.ceil((span_len / 4.0))));
      for (bi of $it($range((n_bays + 1)))) {
        u = (u0 + (span_len * (bi / n_bays)));
        pt = ($t(is_h) ? [u, line_c] : [line_c, u]);
        col_pts.push([pt[0], pt[1], is_h, u0, u1]);
      }
    }
  }
  prev_terraces = (() => { const $r = []; const $s60 = $get(prev_fl, 'parts', []); for (const p of $it($s60)) { if (!(p.type === 'open_terrace')) continue; $r.push(p.bounds); } return $r; })();
  prev_enclosed = (() => { const $r = []; const $s61 = $get(prev_fl, 'parts', []); for (const p of $it($s61)) { if (!(p.type !== 'open_terrace')) continue; $r.push(p.bounds); } return $r; })();
  prev_walls = ($t($get(prev_fl, 'walls')) ? $get(prev_fl, 'walls') : []);
  decks = ($t($get(prev_fl, 'passageDecks')) ? $get(prev_fl, 'passageDecks') : []);
  placed = [];
  for ([raw_x, raw_z, is_h, beam_u0, beam_u1] of $it(col_pts)) {
    if ($any((() => { const $r = []; const $s62 = prev_enclosed; for (const r of $it($s62)) { $r.push((((r.minXM - 0.3) <= raw_x && raw_x <= (r.maxXM + 0.3)) && ((r.minZM - 0.3) <= raw_z && raw_z <= (r.maxZM + 0.3)))); } return $r; })())) {
      continue;
    }
    if (($any((() => { const $r = []; const $s63 = decks; for (const d of $it($s63)) { $r.push((((d.minXM - 0.12) <= raw_x && raw_x <= (d.maxXM + 0.12)) && ((d.minZM - 0.12) <= raw_z && raw_z <= (d.maxZM + 0.12)))); } return $r; })()) && $any((() => { const $r = []; const $s64 = prev_enclosed; for (const r of $it($s64)) { $r.push((((r.minXM - 0.95) <= raw_x && raw_x <= (r.maxXM + 0.95)) && ((r.minZM - 0.95) <= raw_z && raw_z <= (r.maxZM + 0.95)))); } return $r; })()))) {
      continue;
    }
    [cx_c, cz_c] = [raw_x, raw_z];
    for (w of $it(prev_walls)) {
      wb = $get(w, 'bounds');
      if (!$t(wb)) {
        continue;
      }
      if ((((wb.minXM - 0.14) <= cx_c && cx_c <= (wb.maxXM + 0.14)) && ((wb.minZM - 0.14) <= cz_c && cz_c <= (wb.maxZM + 0.14)))) {
        if ($t(is_h)) {
          cx_c += ((cx_c < pb.cxM) ? 0.28 : (-0.28));
        } else {
          cz_c += ((cz_c < pb.czM) ? 0.28 : (-0.28));
        }
      }
    }
    is_blocked = false;
    for (v of $it(vehicles)) {
      vb = v.bounds;
      if (!(((vb.minXM - 0.3) < cx_c && cx_c < (vb.maxXM + 0.3)) && ((vb.minZM - 0.3) < cz_c && cz_c < (vb.maxZM + 0.3)))) {
        continue;
      }
      at = ($t(is_h) ? cx_c : cz_c);
      lo = (($t(is_h) ? vb.minXM : vb.minZM) - 0.32);
      hi = (($t(is_h) ? vb.maxXM : vb.maxZM) + 0.32);
      spots = (() => { const $r = []; const $s65 = [lo, hi]; for (const u of $it($s65)) { if (!(beam_u0 <= u && u <= beam_u1)) continue; $r.push(u); } return $r; })();
      if (!$t(spots)) {
        is_blocked = true;
        break;
      }
      best = spots[0];
      for (u of $it(spots)) {
        if ((Math.abs((u - at)) < Math.abs((best - at)))) {
          best = u;
        }
      }
      if ($t(is_h)) {
        cx_c = best;
      } else {
        cz_c = best;
      }
    }
    if ($t(is_blocked)) {
      continue;
    }
    if ($any((() => { const $r = []; const $s66 = placed; for (const [px, pz] of $it($s66)) { $r.push(((((cx_c - px) ** 2) + ((cz_c - pz) ** 2)) < (0.85 ** 2))); } return $r; })())) {
      continue;
    }
    placed.push([cx_c, cz_c]);
    on_terrace = $any((() => { const $r = []; const $s67 = prev_terraces; for (const t of $it($s67)) { $r.push((((t.minXM - 0.16) <= cx_c && cx_c <= (t.maxXM + 0.16)) && ((t.minZM - 0.16) <= cz_c && cz_c <= (t.maxZM + 0.16)))); } return $r; })());
    base_y = ($t(on_terrace) ? ($add(prev_y, ab$TILE_TOP_OFFSET) + 0.001) : 0.002);
    ab$_build_column_and_cap(`ucol_f${fi}_${$len(placed)}`, cx_c, cz_c, base_y, col_top_y, mats, fl_col, parent, col_w);
    colliders.push(({ minX: $round((cx_c - (col_w * 0.5)), 4), maxX: $round((cx_c + (col_w * 0.5)), 4), minZ: $round((cz_c - (col_w * 0.5)), 4), maxZ: $round((cz_c + (col_w * 0.5)), 4), minY: $round(base_y, 4), maxY: $round(slab_bot, 4), floorIndex: prev_fi }));
  }
}

function ab$_build_passage(fl, prev_fl, y_top, slab_bot, mats, col, slab_parent, wall_parent, colliders) {
  let b, base, below, c, cap_oh, ci, fi, h, is_h, on_deck, w, y;
  fi = fl.floorIndex;
  cap_oh = 0.026;
  for (w of $it(($t($get(fl, 'upperCompoundWalls')) ? $get(fl, 'upperCompoundWalls') : []))) {
    [b, h] = [w.bounds, $float(w.heightM)];
    is_h = (w.orientation === 'h');
    y = (y_top - 0.002);
    ab$make_uv_box(`pw_f${fi}_${w.id}`, b.wM, h, b.dM, b.cxM, (y + (h / 2)), b.czM, mats.compound_wall, col, 2.8, wall_parent);
    ab$make_uv_box(`pw_f${fi}_${w.id}_cap`, (b.wM + ($t(is_h) ? 0.0 : (2 * cap_oh))), 0.068, (b.dM + ($t(is_h) ? (2 * cap_oh) : 0.0)), b.cxM, ($add(y, h) + 0.036), b.czM, mats.compound_cap, col, 1.0, wall_parent, 0.006);
    colliders.push(({ minX: $round(b.minXM, 4), maxX: $round(b.maxXM, 4), minZ: $round(b.minZM, 4), maxZ: $round(b.maxZM, 4), minY: $round(y_top, 4), maxY: $round($add(y_top, h), 4), floorIndex: fi }));
  }
  below = $float(prev_fl.baseElevM);
  for ([ci, c] of $it($enumerate(($t($get(fl, 'passageColumns')) ? $get(fl, 'passageColumns') : [])))) {
    on_deck = $t($get(prev_fl, 'passageSlabs'));
    base = ($t(on_deck) ? ($add(below, ab$TILE_TOP_OFFSET) + 0.001) : 0.002);
    ab$_build_column_and_cap(`pwcol_f${fi}_${ci}`, c.cxM, c.czM, base, (slab_bot - 0.024), mats, col, slab_parent, c.wM);
    colliders.push(({ minX: $round(c.minXM, 4), maxX: $round(c.maxXM, 4), minZ: $round(c.minZM, 4), maxZ: $round(c.maxZM, 4), minY: $round(base, 4), maxY: $round(slab_bot, 4), floorIndex: prev_fl.floorIndex }));
  }
}

function ab$_prepare_furniture_item(item, room, walls) {
  let b, d_east, d_north, d_south, d_west, has_win, infer_kinds, is_h, kind, nearest, op, op_hi, op_lo, out, ov, ow, perp, rb, sill, top, w, wb;
  b = $get(item, 'bounds');
  if (!$t(b)) {
    return item;
  }
  out = $dict(item);
  kind = $str(($t($get(out, 'kind')) ? $get(out, 'kind') : ''));
  has_win = false;
  if (($in(kind, ['counter', 'kitchen_counter', 'stove']))) {
    for (w of $it(($t(walls) ? walls : []))) {
      wb = $get(w, 'bounds');
      if (!$t(wb)) {
        continue;
      }
      is_h = ($get(w, 'orientation') === 'h');
      for (op of $it(($t($get(w, 'openings')) ? $get(w, 'openings') : []))) {
        if (($get(op, 'kind') !== 'window')) {
          continue;
        }
        sill = $float($get(op, 'sillM', 0));
        top = (sill + $float($get(op, 'heightM', 0)));
        if (((sill > 2.2) || (top < 0.9))) {
          continue;
        }
        ow = $float($get(op, 'widthM', 0));
        if ($t(is_h)) {
          [op_lo, op_hi] = [($float(op.cxM) - (ow * 0.5)), ($float(op.cxM) + (ow * 0.5))];
          ov = (Math.min(b.maxXM, op_hi) - Math.max(b.minXM, op_lo));
          perp = Math.min(Math.abs((wb.minZM - b.maxZM)), Math.abs((b.minZM - wb.maxZM)));
        } else {
          [op_lo, op_hi] = [($float(op.czM) - (ow * 0.5)), ($float(op.czM) + (ow * 0.5))];
          ov = (Math.min(b.maxZM, op_hi) - Math.max(b.minZM, op_lo));
          perp = Math.min(Math.abs((wb.minXM - b.maxXM)), Math.abs((b.minXM - wb.maxXM)));
        }
        if (((ov >= 0.15) && (perp <= 0.45))) {
          has_win = true;
          break;
        }
      }
      if ($t(has_win)) {
        break;
      }
    }
  }
  if ($t(has_win)) {
    out['hasWindowBehind'] = true;
  }
  infer_kinds = new Set(['counter', 'kitchen_counter', 'sink', 'fridge', 'wc', 'basin', 'washbasin', 'washer', 'washing_machine', 'wardrobe', 'altar', 'pooja_altar']);
  if ((!$t($get(out, 'facing')) && ($in(kind, infer_kinds)) && $t($get(room, 'bbox')))) {
    rb = room.bbox;
    d_north = Math.abs((b.minZM - rb.minZM));
    d_south = Math.abs((rb.maxZM - b.maxZM));
    d_west = Math.abs((b.minXM - rb.minXM));
    d_east = Math.abs((rb.maxXM - b.maxXM));
    if ((($in(kind, ['counter', 'kitchen_counter', 'wardrobe'])) && (Math.abs((b.wM - b.dM)) > 0.25))) {
      if ((b.dM > b.wM)) {
        out['facing'] = ((d_west <= d_east) ? 'east' : 'west');
      } else {
        out['facing'] = ((d_north <= d_south) ? 'south' : 'north');
      }
    } else {
      nearest = $min([[d_north, 'south'], [d_south, 'north'], [d_west, 'east'], [d_east, 'west']], ((x) => x[0]));
      out['facing'] = nearest[1];
    }
  }
  return out;
}

function ab$build_house_scene(scene_data, mats) {
  let allow_cur, ap_h, ap_w, ap_y, around, b, base_plinth_h, base_top, bb, beam_h, beam_w, beam_y, bi, c_bot, cam_col, cam_data, cam_g, cam_obj, cap_bot, cap_h, cap_oh, ceil_bot, ceil_grp, ceil_in, ch, ci, clear_h, colliders, comp_root, cp, ct, cx_p, cz_p, d_z, direction, doors_meta, drip_bot, drip_h, emit_comp_edge, env, es, ext_col, ext_r_len, face_specs, facing, fan_at, fb, fcs, fi, fl, fl_col, fl_root, fl_walls, floor_groups, floor_parts_map, fname, front_outers, ftf_m, furn_col, furn_grp, g_sz, gates, hits_box, i, idx, in_z_sign, include_water_tank, inner_d, is_top, item, keep, lawn_in, light_col, min_span, n_dash, no_curtain_types, ob_env, p, pb, pc, ped_top, ph, pi, pk, pk_box, planters, plinth_h, plinth_plates, plinth_root, plot, pp, prim, r_d, r_w, rb, rb_box, rb_h, rbath, rh, rm, rm_walls, road_h, roof_cy, roof_grp, roof_h, roof_in, root_col, rt, s_cy, s_h, shaft_h, site_col, site_root, sk_sides, slab_bot, slab_grp, slab_in, slab_t, stair_col, stair_walk_zones, steps, surf_grp, t, target_g, tb, ti, tk_x, tk_y, tk_z, to_off, tree_spots, tslab, tuck, tx, tz, u, ui, v, vi, w, w_types, walls_grp, windows_meta, y_ceil, y_top, z0_side, z1_side;
  root_col = ab$get_or_make_collection('HOUSE');
  site_col = ab$get_or_make_collection('SITE', root_col);
  ext_col = ab$get_or_make_collection('EXTERIOR', root_col);
  stair_col = ab$get_or_make_collection('STAIRCASE', root_col);
  furn_col = ab$get_or_make_collection('FURNITURE', root_col);
  light_col = ab$get_or_make_collection('LIGHTING', root_col);
  cam_col = ab$get_or_make_collection('CAMERAS', root_col);
  colliders = [];
  doors_meta = [];
  windows_meta = [];
  stair_walk_zones = [];
  floor_groups = ({});
  plot = scene_data.plot;
  pb = plot.bounds;
  rb = plot.roadBounds;
  env = scene_data.envelope;
  facing = scene_data.facing;
  include_water_tank = $t($get(scene_data, 'includeWaterTank'));
  site_root = fa$make_empty_group('site_and_plot', [0, 0, 0], site_col);
  g_sz = (Math.max(pb.wM, pb.dM) * 7.5);
  ab$make_uv_box('ground_outside', g_sz, 0.1, g_sz, pb.cxM, (-0.13), pb.czM, mats.ground_outside, site_col, 11.0, site_root);
  road_h = (rb.wM >= rb.dM);
  ext_r_len = Math.max(($t(road_h) ? rb.wM : rb.dM), (g_sz * 0.92));
  r_w = ($t(road_h) ? ext_r_len : rb.wM);
  r_d = ($t(road_h) ? rb.dM : ext_r_len);
  ab$make_uv_box('road_asphalt', r_w, 0.07, r_d, rb.cxM, (-0.06), rb.czM, mats.road, site_col, 3.6, site_root);
  n_dash = Math.max(9, $int($round((ext_r_len / 5.2))));
  for (i of $it($range(n_dash))) {
    t = (((i + 0.5) / n_dash) - 0.5);
    if ($t(road_h)) {
      ab$make_uv_box(`road_dash_${i}`, 2.2, 0.012, 0.14, (rb.cxM + ((t * ext_r_len) * 0.94)), (-0.016), rb.czM, mats.road_line, site_col, 1.0, site_root);
    } else {
      ab$make_uv_box(`road_dash_${i}`, 0.14, 0.012, 2.2, rb.cxM, (-0.016), (rb.czM + ((t * ext_r_len) * 0.94)), mats.road_line, site_col, 1.0, site_root);
    }
  }
  ap_w = 1.2;
  tuck = 0.04;
  ap_h = 0.062;
  ap_y = ((-0.015) - (ap_h * 0.5));
  if ((facing !== 'north')) {
    ab$make_uv_box('site_apron_n', (pb.wM + (2 * ap_w)), ap_h, ap_w, pb.cxM, ap_y, ((pb.minZM - (ap_w * 0.5)) + tuck), mats.ped_path, site_col, 1.8, site_root);
  }
  if ((facing !== 'south')) {
    ab$make_uv_box('site_apron_s', (pb.wM + (2 * ap_w)), ap_h, ap_w, pb.cxM, ap_y, ((pb.maxZM + (ap_w * 0.5)) - tuck), mats.ped_path, site_col, 1.8, site_root);
  }
  z0_side = (pb.minZM - ((facing === 'north') ? 0.0 : (-tuck)));
  z1_side = (pb.maxZM + ((facing === 'south') ? 0.0 : (-tuck)));
  if ((facing !== 'west')) {
    ab$make_uv_box('site_apron_w', ap_w, ap_h, (z1_side - z0_side), ((pb.minXM - (ap_w * 0.5)) + tuck), ap_y, ($add(z0_side, z1_side) * 0.5), mats.ped_path, site_col, 1.8, site_root);
  }
  if ((facing !== 'east')) {
    ab$make_uv_box('site_apron_e', ap_w, ap_h, (z1_side - z0_side), ((pb.maxXM + (ap_w * 0.5)) - tuck), ap_y, ($add(z0_side, z1_side) * 0.5), mats.ped_path, site_col, 1.8, site_root);
  }
  lawn_in = $float(($t($get(plot, 'compoundWallThicknessM')) ? $get(plot, 'compoundWallThicknessM') : 0.1524));
  ab$make_uv_box('plot_lawn', (pb.wM - (1.3 * lawn_in)), 0.087, (pb.dM - (1.3 * lawn_in)), pb.cxM, (-0.0315), pb.czM, mats.lawn, site_col, 3.0, site_root);
  comp_root = fa$make_empty_group('compound_walls', [0, 0, 0], site_col);
  ct = $float(($t($get(plot, 'compoundWallThicknessM')) ? $get(plot, 'compoundWallThicknessM') : 0.1524));
  ch = $float(($t($get(plot, 'compoundWallHeightM')) ? $get(plot, 'compoundWallHeightM') : 1.524));
  pk = $get(scene_data, 'parking');
  gates = (() => { const $r = []; const $s68 = [$get(($t(pk) ? pk : ({})), 'gateBounds'), $get(($t(pk) ? pk : ({})), 'pedGateBounds')]; for (const g of $it($s68)) { if (!$t(g)) continue; $r.push(g); } return $r; })();
  cap_oh = 0.026;
  emit_comp_edge = (side, is_h, fixed, u0, u1, trim_caps = false) => {
    let c0, c1, cap_segs, cap_u0, cap_u1, cuts, face, g, gf, gh, idx, out, pier_cuts, pier_h, ptag, pu, px, pz, road_side, s0, s1, segs;
    cuts = [];
    for (g of $it(gates)) {
      gf = ($t(is_h) ? g.czM : g.cxM);
      if ((Math.abs((gf - fixed)) <= 0.65)) {
        cuts.push(($t(is_h) ? [g.minXM, g.maxXM] : [g.minZM, g.maxZM]));
      }
    }
    pier_cuts = (() => { const $r = []; const $s69 = cuts; for (const [c0, c1] of $it($s69)) { if (!((c1 - c0) >= 0.5)) continue; $r.push([(c0 - 0.082), (c1 + 0.082)]); } return $r; })();
    segs = ab$_subtract_intervals(u0, u1, pier_cuts, 0.06);
    cap_u0 = (u0 + ($t(trim_caps) ? (cap_oh - 0.004) : 0.0));
    cap_u1 = (u1 - ($t(trim_caps) ? (cap_oh - 0.004) : 0.0));
    cap_segs = ab$_subtract_intervals(cap_u0, cap_u1, pier_cuts, 0.04);
    road_side = ($eq(side, facing));
    for ([idx, [s0, s1]] of $it($enumerate(segs))) {
      if (($t(road_side) && ((s1 - s0) > 0.3))) {
        out = (($in(side, ['north', 'west'])) ? (-1) : 1);
        face = (fixed + (out * ((ct / 2) + 0.009)));
        if ($t(is_h)) {
          ab$make_uv_box(`cw_clad_${idx}`, ((s1 - s0) - 0.004), (ch - 0.02), 0.018, ($add(s0, s1) / 2), ((ch - 0.02) / 2), face, mats.stone_clad, site_col, 1.5, comp_root);
        } else {
          ab$make_uv_box(`cw_clad_${idx}`, 0.018, (ch - 0.02), ((s1 - s0) - 0.004), face, ((ch - 0.02) / 2), ($add(s0, s1) / 2), mats.stone_clad, site_col, 1.5, comp_root);
        }
      }
      if ($t(is_h)) {
        ab$make_uv_box(`cw_${side}_${idx}`, (s1 - s0), ch, ct, ($add(s0, s1) / 2), (ch / 2), fixed, mats.compound_wall, site_col, 2.8, comp_root);
        colliders.push(({ minX: $round(s0, 4), maxX: $round(s1, 4), minZ: $round((fixed - (ct / 2)), 4), maxZ: $round((fixed + (ct / 2)), 4), minY: 0, maxY: $round(ch, 4), floorIndex: 0 }));
      } else {
        ab$make_uv_box(`cw_${side}_${idx}`, ct, ch, (s1 - s0), fixed, (ch / 2), ($add(s0, s1) / 2), mats.compound_wall, site_col, 2.8, comp_root);
        colliders.push(({ minX: $round((fixed - (ct / 2)), 4), maxX: $round((fixed + (ct / 2)), 4), minZ: $round(s0, 4), maxZ: $round(s1, 4), minY: 0, maxY: $round(ch, 4), floorIndex: 0 }));
      }
    }
    for ([idx, [s0, s1]] of $it($enumerate(cap_segs))) {
      if ($t(is_h)) {
        ab$make_uv_box(`cw_${side}_cap_${idx}`, (s1 - s0), 0.068, (ct + (2 * cap_oh)), ($add(s0, s1) / 2), (ch + 0.036), fixed, mats.compound_cap, site_col, 1.0, comp_root, 0.006);
      } else {
        ab$make_uv_box(`cw_${side}_cap_${idx}`, (ct + (2 * cap_oh)), 0.068, (s1 - s0), fixed, (ch + 0.036), ($add(s0, s1) / 2), mats.compound_cap, site_col, 1.0, comp_root, 0.006);
      }
    }
    for ([idx, [c0, c1]] of $it($enumerate(cuts))) {
      if (((c1 - c0) < 0.5)) {
        continue;
      }
      gh = Math.min((ch * 0.84), 1.32);
      pier_h = (ch + 0.16);
      if ($t(is_h)) {
        for ([ptag, px] of $it([['pA', c0], ['pB', c1]])) {
          ab$make_uv_box(`gate_${ptag}_${side}_${idx}`, 0.16, pier_h, (ct + 0.09), px, (pier_h * 0.5), fixed, mats.stone_clad, site_col, 1.5, comp_root);
          ab$make_uv_box(`gate_${ptag}_cap_${side}_${idx}`, 0.22, 0.055, (ct + 0.15), px, (pier_h + 0.029), fixed, mats.compound_cap, site_col, 1.0, comp_root, 0.005);
        }
      } else {
        for ([ptag, pz] of $it([['pA', c0], ['pB', c1]])) {
          ab$make_uv_box(`gate_${ptag}_${side}_${idx}`, (ct + 0.09), pier_h, 0.16, fixed, (pier_h * 0.5), pz, mats.stone_clad, site_col, 1.5, comp_root);
          ab$make_uv_box(`gate_${ptag}_cap_${side}_${idx}`, (ct + 0.15), 0.055, 0.22, fixed, (pier_h + 0.029), pz, mats.compound_cap, site_col, 1.0, comp_root, 0.005);
        }
      }
      for ([ptag, pu] of $it([['pA', c0], ['pB', c1]])) {
        ex$gate_lantern(`gate_lamp_${ptag}_${side}_${idx}`, ($t(is_h) ? pu : fixed), (pier_h + 0.058), ($t(is_h) ? fixed : pu), mats, site_col, comp_root);
      }
      ab$_build_slatted_gate(side, idx, is_h, c0, c1, gh, fixed, mats, site_col, comp_root);
    }
  };
  emit_comp_edge('north', true, (pb.minZM + (ct / 2)), pb.minXM, pb.maxXM, false);
  emit_comp_edge('south', true, (pb.maxZM - (ct / 2)), pb.minXM, pb.maxXM, false);
  emit_comp_edge('west', false, (pb.minXM + (ct / 2)), ($add(pb.minZM, ct) - 0.001), ((pb.maxZM - ct) + 0.001), true);
  emit_comp_edge('east', false, (pb.maxXM - (ct / 2)), ($add(pb.minZM, ct) - 0.001), ((pb.maxZM - ct) + 0.001), true);
  if ($t(pk)) {
    bb = pk.bayBounds;
    if ($t(bb)) {
      ab$make_uv_box('parking_paving', bb.wM, 0.078, bb.dM, bb.cxM, 0.019, bb.czM, mats.paving, site_col, 2.0, site_root);
    }
    if ($t($get(pk, 'pedestrianPath'))) {
      pp = pk.pedestrianPath;
      ab$make_uv_box('pedestrian_path', pp.wM, 0.092, pp.dM, pp.cxM, 0.026, pp.czM, mats.ped_path, site_col, 1.6, site_root);
    }
    for ([vi, v] of $it($enumerate(($t($get(pk, 'vehicles')) ? $get(pk, 'vehicles') : [])))) {
      fa$build_vehicle(v, mats, site_col, vi);
    }
  }
  rbath = $get(scene_data, 'rearCornerBath');
  if (($t(rbath) && $t($get(rbath, 'bounds')))) {
    b = rbath.bounds;
    [rh, rt] = [2.45, 0.15];
    base_top = 0.14;
    ab$make_uv_box('rbath_base', b.wM, base_top, b.dM, b.cxM, (base_top * 0.5), b.czM, mats.plinth, site_col, 1.0, site_root);
    ab$make_uv_box('rbath_wN', b.wM, rh, rt, b.cxM, ((base_top + 0.001) + (rh * 0.5)), (b.minZM + (rt * 0.5)), mats.wall_exterior, site_col, 2.2, site_root);
    ab$make_uv_box('rbath_wS', b.wM, rh, rt, b.cxM, ((base_top + 0.001) + (rh * 0.5)), (b.maxZM - (rt * 0.5)), mats.wall_exterior, site_col, 2.2, site_root);
    inner_d = Math.max(0.1, ((b.dM - (2 * rt)) - 0.002));
    ab$make_uv_box('rbath_wW', rt, rh, inner_d, (b.minXM + (rt * 0.5)), ((base_top + 0.001) + (rh * 0.5)), b.czM, mats.wall_exterior, site_col, 2.2, site_root);
    ab$make_uv_box('rbath_wE', rt, rh, inner_d, (b.maxXM - (rt * 0.5)), ((base_top + 0.001) + (rh * 0.5)), b.czM, mats.wall_exterior, site_col, 2.2, site_root);
    ab$make_uv_box('rbath_roof', (b.wM + 0.16), 0.13, (b.dM + 0.16), b.cxM, ($add(base_top, rh) + 0.068), b.czM, mats.roof, site_col, 1.6, site_root);
    ab$make_uv_box('rbath_fascia', (b.wM + 0.19), 0.055, (b.dM + 0.19), b.cxM, ($add(base_top, rh) + 0.162), b.czM, mats.compound_cap, site_col, 1.0, site_root, 0.005);
    in_z_sign = ((b.czM < pb.czM) ? 1.0 : (-1.0));
    d_z = ((in_z_sign > 0) ? (b.maxZM + 0.012) : (b.minZM - 0.012));
    ab$make_uv_box('rbath_door', Math.min(0.75, (b.wM * 0.55)), 1.98, 0.032, b.cxM, (base_top + 1.0), d_z, mats.door_panel, site_col, 1.0, site_root);
  }
  to_off = 2.95;
  tree_spots = $get(({ north: [[(pb.minXM - to_off), (pb.minZM + 1.0)], [$add(pb.maxXM, to_off), (pb.minZM + 1.0)]], south: [[(pb.minXM - to_off), (pb.maxZM - 1.0)], [$add(pb.maxXM, to_off), (pb.maxZM - 1.0)]], east: [[(pb.maxXM - 1.0), (pb.minZM - to_off)], [(pb.maxXM - 1.0), $add(pb.maxZM, to_off)]], west: [[(pb.minXM + 1.0), (pb.minZM - to_off)], [(pb.minXM + 1.0), $add(pb.maxZM, to_off)]] }), facing, []);
  for ([ti, [tx, tz]] of $it($enumerate(tree_spots))) {
    fa$build_tree(`tree_${ti}`, tx, tz, mats, site_col);
  }
  ob_env = env.outerBounds;
  pk_box = $get(($t(pk) ? pk : ({})), 'bayBounds');
  rb_box = $get(($t(rbath) ? rbath : ({})), 'bounds');
  planters = [];
  for ([ci, [cx_p, cz_p]] of $it($enumerate([[(pb.minXM + 0.58), (pb.minZM + 0.58)], [(pb.maxXM - 0.58), (pb.minZM + 0.58)], [(pb.minXM + 0.58), (pb.maxZM - 0.58)], [(pb.maxXM - 0.58), (pb.maxZM - 0.58)]]))) {
    hits_box = (bx, pad) => {
      return ($t(bx) ? (((bx.minXM - pad) <= cx_p && cx_p <= $add(bx.maxXM, pad)) ? ((bx.minZM - pad) <= cz_p && cz_p <= $add(bx.maxZM, pad)) : ((bx.minXM - pad) <= cx_p && cx_p <= $add(bx.maxXM, pad))) : bx);
    };
    if (($t(hits_box(pk_box, 0.9)) || $t(hits_box(rb_box, 0.8)) || $t(hits_box(ob_env, 0.55)))) {
      continue;
    }
    if (($any((() => { const $r = []; const $s70 = scene_data.floors; for (const fl of $it($s70)) { const $s71 = ($t($get(fl, 'passageSlabs')) ? $get(fl, 'passageSlabs') : []); for (const sl of $it($s71)) { $r.push(hits_box(sl, 0.3)); } } return $r; })()) || $t(hits_box($get(($t($get(scene_data, 'roofSteps')) ? $get(scene_data, 'roofSteps') : ({})), 'bounds'), 0.6)))) {
      continue;
    }
    fa$build_shrub_planter(`shrub_${ci}`, cx_p, cz_p, mats, site_col, ($mod(ci, 2) === 0));
    planters.push(({ minXM: (cx_p - 0.4), maxXM: (cx_p + 0.4), minZM: (cz_p - 0.4), maxZM: (cz_p + 0.4) }));
  }
  keep = (() => { const $r = []; const $s72 = [pk_box, $get(($t(pk) ? pk : ({})), 'pedestrianPath'), rb_box, ob_env, $get(env, 'frontWingOuterBounds'), $get(($t($get(scene_data, 'externalStair')) ? $get(scene_data, 'externalStair') : ({})), 'bounds'), ...gates, ...planters]; for (const bx of $it($s72)) { if (!$t(bx)) continue; $r.push(bx); } return $r; })();
  keep = $iadd(keep, (() => { const $r = []; const $s73 = ($t($get(($t($get(env, 'frontCeilingSlab')) ? $get(env, 'frontCeilingSlab') : ({})), 'columns')) ? $get(($t($get(env, 'frontCeilingSlab')) ? $get(env, 'frontCeilingSlab') : ({})), 'columns') : []); for (const c of $it($s73)) { $r.push(c.bounds); } return $r; })());
  keep = $iadd(keep, (() => { const $r = []; const $s74 = gates; for (const g of $it($s74)) { $r.push(({ minXM: (g.minXM - (($in(facing, ['north', 'south'])) ? 0 : 1.6)), maxXM: (g.maxXM + (($in(facing, ['north', 'south'])) ? 0 : 1.6)), minZM: (g.minZM - (($in(facing, ['north', 'south'])) ? 1.6 : 0)), maxZM: (g.maxZM + (($in(facing, ['north', 'south'])) ? 1.6 : 0)) })); } return $r; })());
  ex$planting_beds(pb, ct, facing, keep, mats, site_col, site_root);
  plinth_h = $float(env.plinthHeightM);
  plinth_root = fa$make_empty_group('building_plinth', [0, 0, 0], ext_col);
  plinth_plates = [ob_env];
  if ($t($get(env, 'frontWingOuterBounds'))) {
    plinth_plates.push(env.frontWingOuterBounds);
  }
  if ($t($get(env, 'footprintBounds'))) {
    plinth_plates = env.footprintBounds;
  }
  drip_bot = (plinth_h - 0.072);
  drip_h = 0.04;
  base_plinth_h = Math.max(0.08, (drip_bot + 0.018));
  for ([ui, u] of $it($enumerate(ab$disjoint_union_rects(plinth_plates)))) {
    ab$make_uv_box(`plinth_${ui}`, (u.wM + 0.14), base_plinth_h, (u.dM + 0.14), u.cxM, ((-0.02) + (base_plinth_h * 0.5)), u.czM, mats.plinth, ext_col, 1.8, plinth_root);
    ab$make_uv_box(`plinth_drip_${ui}`, (u.wM + 0.21), drip_h, (u.dM + 0.21), u.cxM, (drip_bot + (drip_h * 0.5)), u.czM, mats.skirting, ext_col, 1.6, plinth_root, 0.005);
  }
  ftf_m = $float(($t($get(scene_data.floors[0], 'floorToFloorM')) ? $get(scene_data.floors[0], 'floorToFloorM') : 3.048));
  es = $get(scene_data, 'externalStair');
  ab$_build_external_staircase(es, ftf_m, mats, stair_col, colliders, stair_walk_zones);
  for (fl of $it(scene_data.floors)) {
    fi = fl.floorIndex;
    fname = $get(({ [0]: 'GROUND_FLOOR', [1]: 'FIRST_FLOOR', [2]: 'SECOND_FLOOR' }), fi, `FLOOR_${fi}`);
    fl_col = ab$get_or_make_collection(fname, root_col);
    fl_root = fa$make_empty_group(`floor_${fi}`, [0, 0, 0], fl_col, undefined, ({ floorIndex: fi }));
    floor_groups[fi] = fl_root;
    slab_grp = fa$make_empty_group(`slab_f${fi}`, [0, 0, 0], fl_col, fl_root);
    surf_grp = fa$make_empty_group(`surfaces_f${fi}`, [0, 0, 0], fl_col, fl_root);
    walls_grp = fa$make_empty_group(`walls_f${fi}`, [0, 0, 0], fl_col, fl_root);
    furn_grp = fa$make_empty_group(`furniture_f${fi}`, [0, 0, 0], fl_col, fl_root);
    ceil_grp = fa$make_empty_group(`ceiling_f${fi}`, [0, 0, 0], fl_col, fl_root);
    roof_grp = fa$make_empty_group(`roof_f${fi}`, [0, 0, 0], fl_col, fl_root);
    y_top = $float(fl.baseElevM);
    slab_t = $float(fl.slabThicknessM);
    clear_h = $float(fl.clearWallHeightM);
    y_ceil = $add(y_top, clear_h);
    is_top = $t($get(fl, 'isTopFloor'));
    floor_parts_map = ({});
    for (p of $it($get(fl, 'parts', []))) {
      floor_parts_map[p.id] = p.type;
      floor_parts_map[`__bounds__${p.id}`] = p.bounds;
    }
    if ((fi > 0)) {
      slab_in = [];
      for (p of $it($get(fl, 'parts', []))) {
        if ($t($get(p, 'isFrontSlabTerrace'))) {
          continue;
        }
        slab_in.push(ab$_clamp_plate(p.bounds, 0.125, pb));
      }
      $extend(slab_in, ab$_front_slab_plates(env, fi));
      for (tb of $it($get(fl, 'terraceBridges', []))) {
        slab_in.push(ab$_clamp_plate(tb.bounds, 0.02, null));
      }
      s_h = Math.max(0.05, (slab_t - 0.004));
      s_cy = ((y_top - 0.002) - (s_h * 0.5));
      slab_bot = ((y_top - 0.002) - s_h);
      around = (() => { const $r = []; const $s75 = ($t($get(fl, 'passageSlabs')) ? $get(fl, 'passageSlabs') : []); for (const r of $it($s75)) { $r.push(ab$_clamp_plate(r, 0.125, pb)); } return $r; })();
      for ([ui, u] of $it($enumerate(ab$disjoint_union_rects($add(slab_in, around))))) {
        ab$make_uv_box(`slab_f${fi}_${ui}`, u.wM, s_h, u.dM, u.cxM, s_cy, u.czM, mats.slab, fl_col, 2.2, slab_grp);
      }
      if ((fi >= 1)) {
        ab$_add_upper_slab_supports(fl, $ix(scene_data.floors, (fi - 1)), slab_in, slab_bot, pb, env, mats, fl_col, slab_grp, colliders, undefined, ((fi === 1) ? ($t($get(($t($get(scene_data, 'parking')) ? $get(scene_data, 'parking') : ({})), 'vehicles')) ? $get(($t($get(scene_data, 'parking')) ? $get(scene_data, 'parking') : ({})), 'vehicles') : []) : []));
        ab$_build_passage(fl, $ix(scene_data.floors, (fi - 1)), y_top, slab_bot, mats, fl_col, slab_grp, walls_grp, colliders);
      }
    } else {
      s_h = 0.028;
      s_cy = ((y_top - 0.002) - (s_h * 0.5));
      for ([ui, u] of $it($enumerate(ab$disjoint_union_rects(plinth_plates)))) {
        ab$make_uv_box(`slab_f0_${ui}`, Math.max(0.1, (u.wM - 0.004)), s_h, Math.max(0.1, (u.dM - 0.004)), u.cxM, s_cy, u.czM, mats.slab, fl_col, 2.2, slab_grp);
      }
    }
    ab$_build_floor_tiles(fl, y_top, mats, fl_col, surf_grp);
    face_specs = fi$room_face_specs($get(fl, 'rooms', []));
    no_curtain_types = new Set(['kitchen', 'utility', 'attached_bath', 'common_bath', 'open_terrace']);
    for (w of $it($get(fl, 'walls', []))) {
      sk_sides = ab$_resolve_skirting_sides(w, floor_parts_map);
      w_types = (() => { const $r = []; const $s76 = ($t($get(w, 'roomIds')) ? $get(w, 'roomIds') : []); for (const rid of $it($s76)) { $r.push($get(floor_parts_map, rid)); } return $r; })();
      allow_cur = !$any((() => { const $r = []; const $s77 = w_types; for (const tp of $it($s77)) { if (!$t(tp)) continue; $r.push(($in(tp, no_curtain_types))); } return $r; })());
      ab$_build_wall_and_openings(w, y_top, mats, fl_col, colliders, doors_meta, windows_meta, fi, walls_grp, undefined, sk_sides, allow_cur, face_specs);
      fi$apply_facade(w, facing, y_top, mats, fl_col, walls_grp, ab$make_uv_box, face_specs);
    }
    for ([pi, cp] of $it($enumerate(($t($get(fl, 'cornerPillars')) ? $get(fl, 'cornerPillars') : [])))) {
      ab$make_uv_box(`cpil_f${fi}_${pi}`, cp.wM, clear_h, cp.dM, cp.cxM, (y_top + (clear_h * 0.5)), cp.czM, mats.wall_exterior, fl_col, 2.4, walls_grp);
      ab$make_uv_box(`cpil_band_f${fi}_${pi}`, (cp.wM + 0.028), 0.13, (cp.dM + 0.028), cp.cxM, ($add(y_top, clear_h) - 0.061), cp.czM, mats.wall_trim, fl_col, 1.2, walls_grp);
    }
    for ([pi, cp] of $it($enumerate(($t($get(fl, 'parapetCornerPillars')) ? $get(fl, 'parapetCornerPillars') : [])))) {
      ph = $float(fl.parapetHeightM);
      ab$make_uv_box(`pcpil_f${fi}_${pi}`, cp.wM, ph, cp.dM, cp.cxM, (y_top + (ph * 0.5)), cp.czM, mats.parapet, fl_col, 2.4, walls_grp);
      ab$make_uv_box(`pcpil_cap_f${fi}_${pi}`, (cp.wM + 0.056), 0.065, (cp.dM + 0.056), cp.cxM, ($add(y_top, ph) + 0.0335), cp.czM, mats.compound_cap, fl_col, 1.0, walls_grp, 0.006);
    }
    fcs = ($t($get(env, 'frontCeilingSlab')) ? $get(env, 'frontCeilingSlab') : ({}));
    front_outers = ((fi === 0) ? ($t($get(fcs, 'outerBoundsList')) ? $get(fcs, 'outerBoundsList') : []) : ab$_front_slab_plates(env, (fi + 1)));
    if ($t($get(fcs, 'columns'))) {
      ped_top = 0.22;
      cap_h = 0.12;
      ceil_bot = (y_ceil - 0.024);
      cap_bot = ((ceil_bot - cap_h) - 0.002);
      shaft_h = Math.max(0.5, (cap_bot - (ped_top + 0.032)));
      for ([ci, pc] of $it($enumerate(env.frontCeilingSlab.columns))) {
        b = pc.bounds;
        if ((fi > 0)) {
          c_bot = (y_top + 0.026);
          ab$make_uv_box(`pcol_sh_f${fi}_${ci}`, (b.wM + 0.012), (cap_bot - c_bot), (b.dM + 0.012), b.cxM, ($add(c_bot, cap_bot) * 0.5), b.czM, mats.wall_exterior, fl_col, 1.8, walls_grp);
          ab$make_uv_box(`pcol_cap_f${fi}_${ci}`, (b.wM + 0.06), cap_h, (b.dM + 0.06), b.cxM, (cap_bot + (cap_h * 0.5)), b.czM, mats.wall_trim, fl_col, 1.0, walls_grp, 0.006);
          colliders.push(({ minX: $round(b.minXM, 4), maxX: $round(b.maxXM, 4), minZ: $round(b.minZM, 4), maxZ: $round(b.maxZM, 4), minY: $round(y_top, 4), maxY: $round(y_ceil, 4), floorIndex: fi }));
          continue;
        }
        ab$make_uv_box(`pcol_ped_${ci}`, (b.wM + 0.08), ped_top, (b.dM + 0.08), b.cxM, (ped_top * 0.5), b.czM, mats.plinth, fl_col, 1.2, walls_grp);
        ab$make_uv_box(`pcol_pcap_${ci}`, (b.wM + 0.11), 0.03, (b.dM + 0.11), b.cxM, (ped_top + 0.016), b.czM, mats.skirting, fl_col, 1.0, walls_grp, 0.004);
        ab$make_uv_box(`pcol_sh_${ci}`, b.wM, shaft_h, b.dM, b.cxM, ((ped_top + 0.032) + (shaft_h * 0.5)), b.czM, mats.wall_exterior, fl_col, 1.8, walls_grp);
        ab$make_uv_box(`pcol_cap_${ci}`, (b.wM + 0.06), cap_h, (b.dM + 0.06), b.cxM, (cap_bot + (cap_h * 0.5)), b.czM, mats.wall_trim, fl_col, 1.0, walls_grp, 0.006);
        colliders.push(({ minX: $round(b.minXM, 4), maxX: $round(b.maxXM, 4), minZ: $round(b.minZM, 4), maxZ: $round(b.maxZM, 4), minY: 0, maxY: $round(y_ceil, 4), floorIndex: 0 }));
      }
      for ([bi, fb] of $it($enumerate(front_outers))) {
        ex$porch_lights(`porch_lt_f${fi}_${bi}`, fb, ceil_bot, $add((() => { const $r = []; const $s78 = $get(fl, 'parts', []); for (const p of $it($s78)) { if (!(p.type !== 'open_terrace')) continue; $r.push(p.bounds); } return $r; })(), (() => { const $r = []; const $s79 = fcs.columns; for (const c of $it($s79)) { $r.push(c.bounds); } return $r; })()), mats, fl_col, walls_grp);
      }
      if ($t(front_outers)) {
        beam_h = 0.16;
        beam_w = 0.2;
        beam_y = ((ceil_bot - (beam_h * 0.5)) - 0.002);
        for ([bi, fb] of $it($enumerate(front_outers))) {
          if ((facing === 'south')) {
            ab$make_uv_box(`pbeam_f_${bi}`, fb.wM, beam_h, beam_w, fb.cxM, beam_y, (fb.maxZM - (beam_w * 0.5)), mats.wall_exterior, fl_col, 1.8, walls_grp);
          } else if ((facing === 'north')) {
            ab$make_uv_box(`pbeam_f_${bi}`, fb.wM, beam_h, beam_w, fb.cxM, beam_y, (fb.minZM + (beam_w * 0.5)), mats.wall_exterior, fl_col, 1.8, walls_grp);
          } else if ((facing === 'east')) {
            ab$make_uv_box(`pbeam_f_${bi}`, beam_w, beam_h, fb.dM, (fb.maxXM - (beam_w * 0.5)), beam_y, fb.czM, mats.wall_exterior, fl_col, 1.8, walls_grp);
          } else if ((facing === 'west')) {
            ab$make_uv_box(`pbeam_f_${bi}`, beam_w, beam_h, fb.dM, (fb.minXM + (beam_w * 0.5)), beam_y, fb.czM, mats.wall_exterior, fl_col, 1.8, walls_grp);
          }
        }
      }
    }
    fl_walls = ($t($get(fl, 'walls')) ? $get(fl, 'walls') : []);
    for (rm of $it($get(fl, 'rooms', []))) {
      rm_walls = ($t($get(rm, 'walls')) ? $get(rm, 'walls') : fl_walls);
      for ([idx, item] of $it($enumerate(($t($get(rm, 'furniture')) ? $get(rm, 'furniture') : [])))) {
        fa$build_furniture_item(ab$_prepare_furniture_item(item, rm, rm_walls), y_top, mats, furn_col, furn_grp, idx);
      }
      rs$build_extras(rm, y_top, mats, furn_col, furn_grp);
      fi$build_cove_panel(rm, y_ceil, mats, fl_col, ceil_grp, ab$make_uv_box);
      fan_at = null;
      if ((($in($get(rm, 'type'), ab$FAN_ROOM_TYPES)) && $t($get(rm, 'hasCeiling')))) {
        prim = $next((() => { const $r = []; const $s80 = rm.parts; for (const p of $it($s80)) { if (!!$t($get(p, 'isExtension'))) continue; $r.push(p); } return $r; })(), rm.parts[0]);
        min_span = Math.min(prim.bounds.wM, prim.bounds.dM);
        if ((min_span >= 2.05)) {
          fan_at = [prim.bounds.cxM, prim.bounds.czM];
          fa$build_ceiling_fan(`fan_${rm.id}`, prim.bounds.cxM, (y_ceil - 0.025), prim.bounds.czM, min_span, mats, fl_col, ceil_grp);
        }
      }
      rs$build_pendants(rm, y_top, y_ceil, mats, fl_col, ceil_grp, fan_at);
    }
    ceil_in = (() => { const $r = []; const $s81 = $get(fl, 'parts', []); for (const p of $it($s81)) { if (!(p.type !== 'open_terrace')) continue; $r.push(ab$_clamp_plate(p.bounds, ($t($get(p, 'mergeGroup')) ? 0.12 : 0.11), pb)); } return $r; })();
    roof_in = ($t(is_top) ? (() => { const $r = []; const $s82 = ($t($get(fl, 'roofPlates')) ? $get(fl, 'roofPlates') : []); for (const r of $it($s82)) { $r.push(ab$_clamp_plate(r, 0.003, pb)); } return $r; })() : []);
    $extend(ceil_in, ($t(is_top) ? roof_in : front_outers));
    if (!$t(is_top)) {
      $extend(ceil_in, ($t($get($ix(scene_data.floors, (fi + 1)), 'passageSlabs')) ? $get($ix(scene_data.floors, (fi + 1)), 'passageSlabs') : []));
    }
    for ([ui, u] of $it($enumerate(ab$disjoint_union_rects(ceil_in)))) {
      ab$make_uv_box(`ceil_f${fi}_${ui}`, u.wM, 0.022, u.dM, u.cxM, (y_ceil - 0.013), u.czM, mats.ceiling, fl_col, 2.2, ceil_grp);
    }
    if ($t(is_top)) {
      roof_h = Math.max(0.05, (slab_t - 0.002));
      roof_cy = ((y_ceil + 0.002) + (roof_h * 0.5));
      for ([ui, u] of $it($enumerate(ab$disjoint_union_rects(roof_in)))) {
        ab$make_uv_box(`roof_f${fi}_${ui}`, u.wM, (roof_h - 0.012), u.dM, u.cxM, (roof_cy - 0.006), u.czM, mats.wall_trim, fl_col, 2.2, roof_grp);
      }
      for ([ui, u] of $it($enumerate(ab$disjoint_union_rects(roof_in)))) {
        ab$make_uv_box(`roof_tile_f${fi}_${ui}`, u.wM, 0.012, u.dM, u.cxM, ((roof_cy + (roof_h * 0.5)) - 0.006), u.czM, mats.roof, fl_col, 2.2, roof_grp);
      }
      if ($t(roof_in)) {
        ab$_add_upper_slab_supports(({ floorIndex: (fi + 1) }), fl, roof_in, (y_ceil - 0.024), pb, env, mats, fl_col, walls_grp, colliders, ($t(es) ? [es.outerBounds] : []));
        ab$_build_union_roof_parapets(roof_in, 0.85, 0.15, $add(y_ceil, slab_t), ($t($get(fl, 'roofGate')) ? [fl.roofGate] : []), mats, fl_col, colliders, fi, roof_grp);
        if (($t(include_water_tank) && $t($get(fl, 'enclosedSlabs')))) {
          tslab = $sorted(fl.enclosedSlabs, ((s) => [s.minZM, s.minXM]), false)[0];
          [tk_x, tk_z, tk_y] = [(tslab.minXM + 0.85), (tslab.minZM + 0.85), ($add(y_ceil, slab_t) + 0.002)];
          fa$make_cylinder(`water_tank_f${fi}`, 0.54, 1.02, fa$g2b(tk_x, (tk_y + 0.51), tk_z), mats.water_tank, fl_col, 24, undefined, roof_grp);
          for (rb_h of $it([0.28, 0.58, 0.86])) {
            fa$make_cylinder(`water_tank_rib_f${fi}_${$fix(rb_h, 2)}`, 0.565, 0.045, fa$g2b(tk_x, $add(tk_y, rb_h), tk_z), mats.water_tank, fl_col, 24, undefined, roof_grp);
          }
          fa$make_cylinder(`water_tank_lid_f${fi}`, 0.24, 0.08, fa$g2b(tk_x, (tk_y + 1.06), tk_z), mats.compound_cap, fl_col, 16, undefined, roof_grp);
        }
      }
    }
    steps = $get(scene_data, 'roofSteps');
    if (($t(steps) && ($int(steps.floorIndex) === fi))) {
      ab$_build_steel_steps(steps, mats, fl_col, walls_grp, colliders, stair_walk_zones);
    }
  }
  return ({ colliders: colliders, doors: doors_meta, windows: windows_meta, stairWalkZones: stair_walk_zones, floorGroups: floor_groups });
}

function ab$_resolve_isolated_room_skirting_sides(wall, room) {
  let b, gap, is_h, neg_hit, out, p, pb_m, pos_hit, r_mid, w_mid;
  if (($t($get(wall, 'isParapet')) || ($get(room, 'type') === 'open_terrace'))) {
    return [];
  }
  is_h = (wall.orientation === 'h');
  b = wall.bounds;
  w_mid = ($t(is_h) ? b.czM : b.cxM);
  neg_hit = false;
  pos_hit = false;
  for (p of $it(($t($get(room, 'parts')) ? $get(room, 'parts') : []))) {
    pb_m = p.bounds;
    r_mid = ($t(is_h) ? pb_m.czM : pb_m.cxM);
    if ($t(is_h)) {
      if (((Math.min(pb_m.maxXM, b.maxXM) - Math.max(pb_m.minXM, b.minXM)) < 0.05)) {
        continue;
      }
      gap = Math.min(Math.abs((pb_m.minZM - b.maxZM)), Math.abs((b.minZM - pb_m.maxZM)));
      if ((gap > 0.35)) {
        continue;
      }
    } else {
      if (((Math.min(pb_m.maxZM, b.maxZM) - Math.max(pb_m.minZM, b.minZM)) < 0.05)) {
        continue;
      }
      gap = Math.min(Math.abs((pb_m.minXM - b.maxXM)), Math.abs((b.minXM - pb_m.maxXM)));
      if ((gap > 0.35)) {
        continue;
      }
    }
    if ((r_mid < w_mid)) {
      neg_hit = true;
    } else {
      pos_hit = true;
    }
  }
  out = [];
  if ($t(neg_hit)) {
    out.push('neg');
  }
  if ($t(pos_hit)) {
    out.push('pos');
  }
  return $tuple(out);
}

function ab$build_isolated_room_scene(room, mats, col) {
  let b, ceil_grp, doors_meta, face_specs, fan_at, floor_grp, furn_grp, idx, item, min_span, no_curtain_room, off_x, off_y, off_z, p, prim, rm_walls, root, sk_sides, w, wall_entries, walls_grp, wg, windows_meta, y_ceil, y_top;
  off_x = (-$float(room.bbox.cxM));
  off_z = (-$float(room.bbox.czM));
  off_y = (-$float(room.baseElevM));
  root = fa$make_empty_group(`isolated_room_${room.id}`, fa$g2b(off_x, off_y, off_z), col);
  floor_grp = fa$make_empty_group('room_floor', [0, 0, 0], col, root);
  walls_grp = fa$make_empty_group('room_walls', [0, 0, 0], col, root);
  furn_grp = fa$make_empty_group('room_furniture', [0, 0, 0], col, root);
  ceil_grp = fa$make_empty_group('room_ceiling', [0, 0, 0], col, root);
  y_top = $float(room.baseElevM);
  for (p of $it(room.parts)) {
    b = p.bounds;
    ab$make_uv_box(`rm_sub_${p.id}`, (b.wM + 0.16), 0.14, (b.dM + 0.16), b.cxM, (y_top - 0.072), b.czM, mats.slab, col, 1.8, floor_grp);
    ab$make_uv_box(`rm_tile_${p.id}`, (b.wM + 0.04), 0.024, (b.dM + 0.04), b.cxM, (y_top + 0.013), b.czM, ml$floor_mat_for_room(room.type, mats), col, ml$tile_span_for_room(room.type), floor_grp);
  }
  wall_entries = [];
  doors_meta = [];
  windows_meta = [];
  face_specs = fi$room_face_specs([room]);
  no_curtain_room = ($in($get(room, 'type'), new Set(['kitchen', 'utility', 'attached_bath', 'common_bath', 'open_terrace'])));
  for (w of $it($get(room, 'walls', []))) {
    wg = fa$make_empty_group(`rm_wall_${w.id}`, [0, 0, 0], col, walls_grp, ({ wallId: w.id, isParapet: $t($get(w, 'isParapet')), relCx: $round(($float(w.bounds.cxM) + off_x), 4), relCz: $round(($float(w.bounds.czM) + off_z), 4) }));
    sk_sides = ab$_resolve_isolated_room_skirting_sides(w, room);
    ab$_build_wall_and_openings(w, y_top, mats, col, null, doors_meta, windows_meta, $int(room.floorIndex), wg, 'rm_', sk_sides, !$t(no_curtain_room), face_specs);
    wall_entries.push(({ nodeName: wg.name, isParapet: $t($get(w, 'isParapet')), cx: $round(($float(w.bounds.cxM) + off_x), 4), cz: $round(($float(w.bounds.czM) + off_z), 4) }));
  }
  rm_walls = ($t($get(room, 'walls')) ? $get(room, 'walls') : []);
  for ([idx, item] of $it($enumerate(($t($get(room, 'furniture')) ? $get(room, 'furniture') : [])))) {
    fa$build_furniture_item(ab$_prepare_furniture_item(item, room, rm_walls), y_top, mats, col, furn_grp, idx);
  }
  rs$build_extras(room, y_top, mats, col, furn_grp);
  if ($t($get(room, 'hasCeiling'))) {
    y_ceil = (y_top + $float(room.wallHeightM));
    for (p of $it(room.parts)) {
      b = p.bounds;
      ab$make_uv_box(`rm_ceil_${p.id}`, (b.wM + 0.22), 0.06, (b.dM + 0.22), b.cxM, (y_ceil + 0.022), b.czM, mats.ceiling, col, 1.8, ceil_grp);
    }
    fi$build_cove_panel(room, y_ceil, mats, col, ceil_grp, ab$make_uv_box, 'rm_');
    fan_at = null;
    if (($in(room.type, ab$FAN_ROOM_TYPES))) {
      prim = $next((() => { const $r = []; const $s83 = room.parts; for (const p of $it($s83)) { if (!!$t($get(p, 'isExtension'))) continue; $r.push(p); } return $r; })(), room.parts[0]);
      min_span = Math.min(prim.bounds.wM, prim.bounds.dM);
      if ((min_span >= 2.05)) {
        fan_at = [prim.bounds.cxM, prim.bounds.czM];
        fa$build_ceiling_fan(`fan_${room.id}`, prim.bounds.cxM, (y_ceil - 0.025), prim.bounds.czM, min_span, mats, col, ceil_grp);
      }
    }
    rs$build_pendants(room, y_top, y_ceil, mats, col, ceil_grp, fan_at, 'rm_');
  }
  prim = $next((() => { const $r = []; const $s84 = room.parts; for (const p of $it($s84)) { if (!!$t($get(p, 'isExtension'))) continue; $r.push(p); } return $r; })(), room.parts[0]);
  return ({ wallEntries: wall_entries, doors: doors_meta, windows: windows_meta, interiorAnchor: ({ x: $round(($float(prim.bounds.cxM) + off_x), 4), y: 1.62, z: $round(($float(prim.bounds.czM) + off_z), 4) }) });
}

const TEXTURES = {
 "asphalt_road": {
  "albedo": "/assets/textures/asphalt_road_albedo.jpg",
  "rough": "/assets/textures/asphalt_road_rough.jpg",
  "normal": "/assets/textures/asphalt_road_normal.jpg"
 },
 "bark_wood": {
  "albedo": "/assets/textures/bark_wood_albedo.jpg",
  "rough": "/assets/textures/bark_wood_rough.jpg",
  "normal": "/assets/textures/bark_wood_normal.jpg"
 },
 "bath_tile": {
  "albedo": "/assets/textures/bath_tile_albedo.jpg",
  "rough": "/assets/textures/bath_tile_rough.jpg",
  "normal": "/assets/textures/bath_tile_normal.jpg"
 },
 "ext_stucco": {
  "albedo": "/assets/textures/ext_stucco_albedo.jpg",
  "rough": "/assets/textures/ext_stucco_rough.jpg",
  "normal": "/assets/textures/ext_stucco_normal.jpg"
 },
 "fabric_weave": {
  "albedo": "/assets/textures/fabric_weave_albedo.jpg",
  "rough": "/assets/textures/fabric_weave_rough.jpg",
  "normal": "/assets/textures/fabric_weave_normal.jpg"
 },
 "granite_dark": {
  "albedo": "/assets/textures/granite_dark_albedo.jpg",
  "rough": "/assets/textures/granite_dark_rough.jpg",
  "normal": "/assets/textures/granite_dark_normal.jpg"
 },
 "granite_grey": {
  "albedo": "/assets/textures/granite_grey_albedo.jpg",
  "rough": "/assets/textures/granite_grey_rough.jpg",
  "normal": "/assets/textures/granite_grey_normal.jpg"
 },
 "int_plaster": {
  "albedo": "/assets/textures/int_plaster_albedo.jpg",
  "rough": "/assets/textures/int_plaster_rough.jpg",
  "normal": "/assets/textures/int_plaster_normal.jpg"
 },
 "kitchen_tile": {
  "albedo": "/assets/textures/kitchen_tile_albedo.jpg",
  "rough": "/assets/textures/kitchen_tile_rough.jpg",
  "normal": "/assets/textures/kitchen_tile_normal.jpg"
 },
 "lawn_grass": {
  "albedo": "/assets/textures/lawn_grass_albedo.jpg",
  "rough": "/assets/textures/lawn_grass_rough.jpg",
  "normal": "/assets/textures/lawn_grass_normal.jpg"
 },
 "ledge_stone": {
  "albedo": "/assets/textures/ledge_stone_albedo.jpg",
  "rough": "/assets/textures/ledge_stone_rough.jpg",
  "normal": "/assets/textures/ledge_stone_normal.jpg"
 },
 "marble_tile": {
  "albedo": "/assets/textures/marble_tile_albedo.jpg",
  "rough": "/assets/textures/marble_tile_rough.jpg",
  "normal": "/assets/textures/marble_tile_normal.jpg"
 },
 "metro_tile": {
  "albedo": "/assets/textures/metro_tile_albedo.jpg",
  "rough": "/assets/textures/metro_tile_rough.jpg",
  "normal": "/assets/textures/metro_tile_normal.jpg"
 },
 "oak_wood": {
  "albedo": "/assets/textures/oak_wood_albedo.jpg",
  "rough": "/assets/textures/oak_wood_rough.jpg",
  "normal": "/assets/textures/oak_wood_normal.jpg"
 },
 "paving_stone": {
  "albedo": "/assets/textures/paving_stone_albedo.jpg",
  "rough": "/assets/textures/paving_stone_rough.jpg",
  "normal": "/assets/textures/paving_stone_normal.jpg"
 },
 "roof_tile": {
  "albedo": "/assets/textures/roof_tile_albedo.jpg",
  "rough": "/assets/textures/roof_tile_rough.jpg",
  "normal": "/assets/textures/roof_tile_normal.jpg"
 },
 "teak_wood": {
  "albedo": "/assets/textures/teak_wood_albedo.jpg",
  "rough": "/assets/textures/teak_wood_rough.jpg",
  "normal": "/assets/textures/teak_wood_normal.jpg"
 },
 "terrace_tile": {
  "albedo": "/assets/textures/terrace_tile_albedo.jpg",
  "rough": "/assets/textures/terrace_tile_rough.jpg",
  "normal": "/assets/textures/terrace_tile_normal.jpg"
 },
 "wood_floor": {
  "albedo": "/assets/textures/wood_floor_albedo.jpg",
  "rough": "/assets/textures/wood_floor_rough.jpg",
  "normal": "/assets/textures/wood_floor_normal.jpg"
 },
 "hd_art_0": {
  "albedo": "/assets/textures/hd/art_0_albedo.jpg"
 },
 "hd_art_1": {
  "albedo": "/assets/textures/hd/art_1_albedo.jpg"
 },
 "hd_art_2": {
  "albedo": "/assets/textures/hd/art_2_albedo.jpg"
 },
 "hd_bath_slab": {
  "albedo": "/assets/textures/hd/bath_slab_albedo.jpg",
  "rough": "/assets/textures/hd/bath_slab_rough.jpg",
  "normal": "/assets/textures/hd/bath_slab_normal.jpg"
 },
 "hd_cladding": {
  "albedo": "/assets/textures/hd/cladding_albedo.jpg",
  "rough": "/assets/textures/hd/cladding_rough.jpg",
  "normal": "/assets/textures/hd/cladding_normal.jpg"
 },
 "hd_cotton": {
  "albedo": "/assets/textures/hd/cotton_albedo.jpg",
  "rough": "/assets/textures/hd/cotton_rough.jpg",
  "normal": "/assets/textures/hd/cotton_normal.jpg"
 },
 "hd_leather": {
  "albedo": "/assets/textures/hd/leather_albedo.jpg",
  "rough": "/assets/textures/hd/leather_rough.jpg",
  "normal": "/assets/textures/hd/leather_normal.jpg"
 },
 "hd_limestone": {
  "albedo": "/assets/textures/hd/limestone_albedo.jpg",
  "rough": "/assets/textures/hd/limestone_rough.jpg",
  "normal": "/assets/textures/hd/limestone_normal.jpg"
 },
 "hd_linen": {
  "albedo": "/assets/textures/hd/linen_albedo.jpg",
  "rough": "/assets/textures/hd/linen_rough.jpg",
  "normal": "/assets/textures/hd/linen_normal.jpg"
 },
 "hd_oak": {
  "albedo": "/assets/textures/hd/oak_albedo.jpg",
  "rough": "/assets/textures/hd/oak_rough.jpg",
  "normal": "/assets/textures/hd/oak_normal.jpg"
 },
 "hd_paver": {
  "albedo": "/assets/textures/hd/paver_albedo.jpg",
  "rough": "/assets/textures/hd/paver_rough.jpg",
  "normal": "/assets/textures/hd/paver_normal.jpg"
 },
 "hd_plank_floor": {
  "albedo": "/assets/textures/hd/plank_floor_albedo.jpg",
  "rough": "/assets/textures/hd/plank_floor_rough.jpg",
  "normal": "/assets/textures/hd/plank_floor_normal.jpg"
 },
 "hd_plaster": {
  "albedo": "/assets/textures/hd/plaster_albedo.jpg",
  "rough": "/assets/textures/hd/plaster_rough.jpg",
  "normal": "/assets/textures/hd/plaster_normal.jpg"
 },
 "hd_rug": {
  "albedo": "/assets/textures/hd/rug_albedo.jpg",
  "rough": "/assets/textures/hd/rug_rough.jpg",
  "normal": "/assets/textures/hd/rug_normal.jpg"
 },
 "hd_satin": {
  "albedo": "/assets/textures/hd/satin_albedo.jpg",
  "rough": "/assets/textures/hd/satin_rough.jpg",
  "normal": "/assets/textures/hd/satin_normal.jpg"
 },
 "hd_slab_dark": {
  "albedo": "/assets/textures/hd/slab_dark_albedo.jpg",
  "rough": "/assets/textures/hd/slab_dark_rough.jpg",
  "normal": "/assets/textures/hd/slab_dark_normal.jpg"
 },
 "hd_slab_white": {
  "albedo": "/assets/textures/hd/slab_white_albedo.jpg",
  "rough": "/assets/textures/hd/slab_white_rough.jpg",
  "normal": "/assets/textures/hd/slab_white_normal.jpg"
 },
 "hd_statuario": {
  "albedo": "/assets/textures/hd/statuario_albedo.jpg",
  "rough": "/assets/textures/hd/statuario_rough.jpg",
  "normal": "/assets/textures/hd/statuario_normal.jpg"
 },
 "hd_stone_wall": {
  "albedo": "/assets/textures/hd/stone_wall_albedo.jpg",
  "rough": "/assets/textures/hd/stone_wall_rough.jpg",
  "normal": "/assets/textures/hd/stone_wall_normal.jpg"
 },
 "hd_teak": {
  "albedo": "/assets/textures/hd/teak_albedo.jpg",
  "rough": "/assets/textures/hd/teak_rough.jpg",
  "normal": "/assets/textures/hd/teak_normal.jpg"
 },
 "hd_velvet": {
  "albedo": "/assets/textures/hd/velvet_albedo.jpg",
  "rough": "/assets/textures/hd/velvet_rough.jpg",
  "normal": "/assets/textures/hd/velvet_normal.jpg"
 },
 "hd_wall_paint": {
  "albedo": "/assets/textures/hd/wall_paint_albedo.jpg",
  "rough": "/assets/textures/hd/wall_paint_rough.jpg",
  "normal": "/assets/textures/hd/wall_paint_normal.jpg"
 },
 "hd_wall_render": {
  "albedo": "/assets/textures/hd/wall_render_albedo.jpg",
  "rough": "/assets/textures/hd/wall_render_rough.jpg",
  "normal": "/assets/textures/hd/wall_render_normal.jpg"
 },
 "hd_walnut": {
  "albedo": "/assets/textures/hd/walnut_albedo.jpg",
  "rough": "/assets/textures/hd/walnut_rough.jpg",
  "normal": "/assets/textures/hd/walnut_normal.jpg"
 },
 "hd_wool": {
  "albedo": "/assets/textures/hd/wool_albedo.jpg",
  "rough": "/assets/textures/hd/wool_rough.jpg",
  "normal": "/assets/textures/hd/wool_normal.jpg"
 }
};

const $ns_lf = {
  _handle: lf$_handle,
  _legs: lf$_legs,
  _books: lf$_books,
  sofa: lf$sofa,
  tv_unit: lf$tv_unit,
  console: lf$console,
  coffee_table: lf$coffee_table,
  side_table: lf$side_table,
  bed: lf$bed,
  wardrobe: lf$wardrobe,
  dressing_table: lf$dressing_table,
  _chair: lf$_chair,
  _place_setting: lf$_place_setting,
  dining: lf$dining,
  pendants: lf$pendants,
  _split: lf$_split,
  kitchen_counter: lf$kitchen_counter,
  stove: lf$stove,
  sink_cut: lf$sink_cut,
  sink: lf$sink,
  fridge: lf$fridge,
  washing_machine: lf$washing_machine,
  wc: lf$wc,
  washbasin: lf$washbasin,
  shower: lf$shower,
  pooja_altar: lf$pooja_altar,
  add_curtains: lf$add_curtains,
};

export {
  TEXTURES,
  ml$build_material_library as buildMaterialLibrary,
  wj$seal_wall_junctions as sealWallJunctions,
  rs$style_rooms as styleRooms,
  ab$build_house_scene as buildHouseScene,
  ab$build_isolated_room_scene as buildRoomScene,
};
