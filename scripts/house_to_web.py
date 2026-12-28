"""
house_to_web.py — turns the house-building scripts in blender/ into JavaScript, so any phone or
computer can build the same 3D house in its own browser with nothing installed.

  python scripts/house_to_web.py           writes src/viewer3d/webhouse/houseRules.js
  python scripts/house_to_web.py --check   only reports whether that file is up to date

Run it after changing any script listed in MODULES. The few functions that talk to Blender
directly (NATIVE) are written by hand in src/viewer3d/webhouse/parts.js with the same arguments.
Needs nothing but Python itself.
"""

import ast
import hashlib
import json
import os
import re
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SRC = os.path.join(ROOT, "blender")
OUT = os.path.join(ROOT, "src", "viewer3d", "webhouse", "houseRules.js")

MODULES = ["shapes", "foliage", "furniture_assets", "material_library", "luxury_furniture", "finishes",
           "exterior", "room_styling", "wall_junctions", "architectural_builder"]
SHORT = {"shapes": "sh", "foliage": "fo", "furniture_assets": "fa", "material_library": "ml", "luxury_furniture": "lf",
         "finishes": "fi", "exterior": "ex", "room_styling": "rs", "wall_junctions": "wj", "architectural_builder": "ab"}
NATIVE = {
    "shapes": ["_finish", "mesh_from_arrays", "box", "loft", "tube", "soft", "bedding", "curtain", "decor"],
    "foliage": ["build_leaf_cloud"],
    "furniture_assets": ["make_beveled_box", "make_cylinder", "_make_tapered_cyl", "make_uv_sphere", "make_empty_group"],
    "material_library": ["_create_pbr_mat"],
    "architectural_builder": ["get_or_make_collection", "make_uv_box", "make_inclined_slab", "_add_rail_bar"],
}
# Blender-only helpers that no converted function may call.
DROP = {
    "shapes": ["_soft_data", "_grid_faces", "MODELS_DIR", "_soft", "GRAIN_MATS"],
    "furniture_assets": ["link_obj", "_assign_box_uvs", "_assign_cyl_uvs", "_assign_sphere_uvs"],
    "material_library": ["_jpeg_variant", "_load_image_cached", "_set_input"],
    "architectural_builder": ["_assign_box_uvs", "_setup_sky_and_lighting", "_compute_hero_camera_pose"],
}
# Statements about Blender's own lights and camera inside otherwise shared functions.
SKIP_STATEMENT = re.compile(r"\b(cam_data|cam_obj|cam_g|target_g|_setup_sky_and_lighting)\b")
# Builder functions handed over as arguments.
PARAM_IS = {"make_box": "ab$make_uv_box"}

RESERVED = set("abstract arguments await boolean break byte case catch char class const continue debugger default delete do double else enum eval export extends "
               "final finally float for function goto if implements import in instanceof int interface let long native new null package private protected public "
               "return short static super switch synchronized this throw throws transient try typeof var void volatile while with yield".split())
METHODS = {"append": "push", "startswith": "startsWith", "endswith": "endsWith", "lower": "toLowerCase", "replace": "replaceAll", "pop": "pop", "add": "add"}
HELPED = {"get", "items", "values", "keys", "setdefault", "extend", "sort", "join"}
FIELDS = {"name", "x", "y", "z", "location", "rotation_euler"}
BUILTINS = {"range", "enumerate", "zip", "len", "sorted", "sum", "any", "all", "next", "tuple", "list", "set", "dict", "reversed", "map", "round", "int", "float", "str", "bool", "abs", "min", "max", "ord"}
NUMERIC_CALLS = {"float", "int", "abs", "round", "len", "ord"}
BOOL_CALLS = {"bool", "any", "all"}


class Unsupported(Exception):
    pass


class Module:
    def __init__(self, name, signatures):
        self.mod = name
        self.tree = ast.parse(open(os.path.join(SRC, name + ".py"), encoding="utf-8").read())
        self.names = {}      # module-level name -> JavaScript name
        self.modules = {}    # alias -> converted module
        self.sig = signatures
        self.scopes = []
        self.tmp = 0

    def fail(self, node, why):
        raise Unsupported(f"{self.mod}.py:{getattr(node, 'lineno', '?')}: {why}: {ast.unparse(node)[:120]}")

    # ---- names ---------------------------------------------------------------------------
    def collect(self):
        pre = SHORT[self.mod]
        for n in self.tree.body:
            if isinstance(n, (ast.FunctionDef, ast.ClassDef)):
                self.names[n.name] = f"{pre}${n.name}"
                if isinstance(n, ast.FunctionDef):
                    self.sig[f"{pre}${n.name}"] = n.args
            elif isinstance(n, ast.Assign):
                for t in n.targets:
                    if isinstance(t, ast.Name):
                        self.names[t.id] = f"{pre}${t.id}"
        for n in ast.walk(self.tree):
            self.imports(n)

    def imports(self, n):
        if isinstance(n, ast.ImportFrom) and n.module in SHORT:
            for a in n.names:
                self.names[a.asname or a.name] = f"{SHORT[n.module]}${a.name}"
        elif isinstance(n, ast.Import):
            for a in n.names:
                if a.name in SHORT:
                    self.modules[a.asname or a.name] = SHORT[a.name]

    def local(self, name):
        return name + "_" if name in RESERVED else name

    def name(self, id_, node):
        if any(id_ in s for s in self.scopes):
            return self.local(id_)
        if id_ in self.names:
            return self.names[id_]
        if id_ == "self":
            return "this"
        if id_ in BUILTINS:
            return "$" + id_
        self.fail(node, "unknown name")

    # ---- expressions ---------------------------------------------------------------------
    def numeric(self, n):
        if isinstance(n, ast.Constant):
            return isinstance(n.value, (int, float)) and not isinstance(n.value, bool)
        if isinstance(n, ast.UnaryOp):
            return isinstance(n.op, ast.USub)
        if isinstance(n, ast.BinOp):
            if isinstance(n.op, ast.Add):
                return self.numeric(n.left) or self.numeric(n.right)
            if isinstance(n.op, ast.Mult):
                return not any(isinstance(s, (ast.List, ast.Tuple)) for s in (n.left, n.right))
            return isinstance(n.op, (ast.Sub, ast.Div, ast.FloorDiv, ast.Mod, ast.Pow))
        if isinstance(n, ast.Call):
            f = n.func
            if isinstance(f, ast.Attribute) and isinstance(f.value, ast.Name) and f.value.id == "math":
                return True
            return isinstance(f, ast.Name) and f.id in NUMERIC_CALLS
        if isinstance(n, ast.IfExp):
            return self.numeric(n.body) and self.numeric(n.orelse)
        return False

    def boolean(self, n):
        if isinstance(n, ast.Compare):
            return True
        if isinstance(n, ast.BoolOp):
            return all(self.boolean(v) for v in n.values)
        if isinstance(n, ast.UnaryOp):
            return isinstance(n.op, ast.Not)
        if isinstance(n, ast.Constant):
            return isinstance(n.value, bool)
        return isinstance(n, ast.Call) and isinstance(n.func, ast.Name) and n.func.id in BOOL_CALLS

    def test(self, n):
        """Python truth: empty lists and dicts count as false."""
        if isinstance(n, ast.BoolOp):
            return "(" + (" && " if isinstance(n.op, ast.And) else " || ").join(self.test(v) for v in n.values) + ")"
        if isinstance(n, ast.UnaryOp) and isinstance(n.op, ast.Not):
            return "!" + self.test(n.operand)
        return self.ex(n) if self.boolean(n) else f"$t({self.ex(n)})"

    def const(self, v, node):
        if v is None:
            return "null"
        if v is True or v is False:
            return str(v).lower()
        if isinstance(v, (int, float)):
            return repr(v)
        if isinstance(v, str):
            return quote(v)
        self.fail(node, "constant")

    def ex(self, n):
        m = getattr(self, "e_" + type(n).__name__, None)
        if m is None:
            self.fail(n, f"expression {type(n).__name__}")
        return m(n)

    def e_Constant(self, n):
        return self.const(n.value, n)

    def e_Name(self, n):
        return self.name(n.id, n)

    def e_Tuple(self, n):
        return "[" + ", ".join(self.ex(e) for e in n.elts) + "]"

    e_List = e_Tuple

    def e_Starred(self, n):
        return "..." + self.ex(n.value)

    def e_Set(self, n):
        return "new Set([" + ", ".join(self.ex(e) for e in n.elts) + "])"

    def e_Dict(self, n):
        out = []
        for k, v in zip(n.keys, n.values):
            if k is None:
                out.append("..." + self.ex(v))
            elif isinstance(k, ast.Constant) and isinstance(k.value, str) and re.fullmatch(r"[A-Za-z_]\w*", k.value):
                out.append(f"{k.value}: {self.ex(v)}")
            else:
                out.append(f"[{self.ex(k)}]: {self.ex(v)}")
        return "({ " + ", ".join(out) + " })" if out else "({})"

    def e_JoinedStr(self, n):
        out = ""
        for p in n.values:
            if isinstance(p, ast.Constant):
                out += p.value.replace("\\", "\\\\").replace("`", "\\`").replace("${", "\\${")
            else:
                spec = ast.unparse(p.format_spec)[2:-1] if p.format_spec else ""
                if p.conversion != -1 or (spec and not re.fullmatch(r"\.\df", spec)):
                    self.fail(n, "format")
                out += "${" + (f"$fix({self.ex(p.value)}, {spec[1]})" if spec else self.ex(p.value)) + "}"
        return "`" + out + "`"

    def e_UnaryOp(self, n):
        if isinstance(n.op, ast.Not):
            return "!" + self.test(n.operand)
        if isinstance(n.op, ast.USub):
            return f"(-{self.ex(n.operand)})"
        self.fail(n, "operator")

    def e_BinOp(self, n):
        a, b, op = self.ex(n.left), self.ex(n.right), type(n.op)
        if op is ast.Add:
            return f"({a} + {b})" if self.numeric(n) else f"$add({a}, {b})"
        if op is ast.Mult:
            for lst, k in ((n.left, b), (n.right, a)):
                if isinstance(lst, (ast.List, ast.Tuple)):
                    return f"$rep({self.ex(lst)}, {k})"
            return f"({a} * {b})"
        if op is ast.FloorDiv:
            return f"Math.floor({a} / {b})"
        if op is ast.Mod:
            return f"$mod({a}, {b})"
        sym = {ast.Sub: "-", ast.Div: "/", ast.Pow: "**"}.get(op) or self.fail(n, "operator")
        return f"({a} {sym} {b})"

    def pure(self, n):
        return not any(isinstance(c, ast.Call) and not (isinstance(c.func, ast.Attribute) and c.func.attr == "get") for c in ast.walk(n))

    def e_BoolOp(self, n):
        if self.boolean(n):
            return self.test(n)
        *first, out = n.values
        out = self.ex(out)
        for v in reversed(first):
            if not self.pure(v):
                out = f"${'or' if isinstance(n.op, ast.Or) else 'and'}({self.ex(v)}, () => {out})"
                continue
            out = f"({self.test(v)} ? {self.ex(v)} : {out})" if isinstance(n.op, ast.Or) else f"({self.test(v)} ? {out} : {self.ex(v)})"
        return out

    def e_IfExp(self, n):
        return f"({self.test(n.test)} ? {self.ex(n.body)} : {self.ex(n.orelse)})"

    def e_Compare(self, n):
        parts, left = [], n.left
        for op, right in zip(n.ops, n.comparators):
            a, b = self.ex(left), self.ex(right)
            if isinstance(op, (ast.Is, ast.IsNot)):
                parts.append(f"{a} {'==' if isinstance(op, ast.Is) else '!='} null" if b == "null" else f"{a} {'===' if isinstance(op, ast.Is) else '!=='} {b}")
            elif isinstance(op, (ast.In, ast.NotIn)):
                parts.append(f"{'!' if isinstance(op, ast.NotIn) else ''}$in({a}, {b})")
            elif isinstance(op, (ast.Eq, ast.NotEq)) and self.boolean(left) != self.boolean(right):
                parts.append(f"Number({a}) {'===' if isinstance(op, ast.Eq) else '!=='} Number({b})")  # True == 1
            elif isinstance(op, (ast.Eq, ast.NotEq)):
                simple = any(isinstance(s, ast.Constant) or self.numeric(s) for s in (left, right))
                same = f"{a} === {b}" if simple else f"$eq({a}, {b})"
                parts.append(same if isinstance(op, ast.Eq) else (f"{a} !== {b}" if simple else f"!{same}"))
            else:
                sym = {ast.Lt: "<", ast.LtE: "<=", ast.Gt: ">", ast.GtE: ">="}[type(op)]
                parts.append(f"{a} {sym} {b}")
            left = right
        return "(" + " && ".join(parts) + ")"

    def e_Subscript(self, n):
        v, s = self.ex(n.value), n.slice
        if isinstance(s, ast.Slice):
            return f"$slice({v}, " + ", ".join(self.ex(p) if p else "null" for p in (s.lower, s.upper, s.step)) + ")"
        if isinstance(s, ast.Constant) and isinstance(s.value, str):
            return f"{v}.{s.value}" if re.fullmatch(r"[A-Za-z_]\w*", s.value) else f"{v}[{quote(s.value)}]"
        if isinstance(s, ast.Constant):
            return f"{v}[{s.value}]"
        return f"$ix({v}, {self.ex(s)})"

    def e_Attribute(self, n):
        if isinstance(n.value, ast.Name):
            if n.value.id == "math":
                return {"pi": "Math.PI", "tau": "$TAU"}.get(n.attr) or self.fail(n, "math")
            if n.value.id in self.modules:
                return f"{self.modules[n.value.id]}${n.attr}"
            if n.value.id == "self":
                return f"this.{n.attr}"
        if n.attr not in FIELDS and not (isinstance(n.value, ast.Name) and n.value.id == "R"):
            self.fail(n, "attribute")
        return f"{self.ex(n.value)}.{n.attr}"

    def e_Lambda(self, n):
        self.scopes.append({a.arg for a in n.args.args})
        out = f"(({self.params(n.args)}) => {self.ex(n.body)})"
        self.scopes.pop()
        return out

    def comp(self, n, body):
        """A list built by nested loops; every source is read before its loop name exists."""
        self.scopes.append(set())
        out, close = "(() => { const $r = [];", ""
        for g in n.generators:
            self.tmp += 1
            src = self.ex(g.iter)
            self.scopes[-1] |= {t.id for t in ast.walk(g.target) if isinstance(t, ast.Name)}
            out += f" const $s{self.tmp} = {src}; for (const {self.target(g.target)} of $it($s{self.tmp})) {{"
            for c in g.ifs:
                out += f" if (!{self.test(c)}) continue;"
            close += " }"
        out += f" $r.push({body()});" + close + " return $r; })()"
        self.scopes.pop()
        return out

    def e_ListComp(self, n):
        return self.comp(n, lambda: self.ex(n.elt))

    e_GeneratorExp = e_ListComp

    def e_DictComp(self, n):
        return "Object.fromEntries(" + self.comp(n, lambda: f"[{self.ex(n.key)}, {self.ex(n.value)}]") + ")"

    def keywords(self, n, js):
        """Named arguments become positional ones, `undefined` where the default applies."""
        args = [self.ex(a) for a in n.args]
        if not n.keywords:
            return args
        sig = self.sig.get(js) or self.fail(n, "named arguments for an unknown function")
        names = [a.arg for a in sig.args if a.arg != "self"]
        given = {k.arg: self.ex(k.value) for k in n.keywords}
        rest = {k: v for k, v in given.items() if k not in names}
        if rest and not sig.kwarg:
            self.fail(n, "no such argument")
        if any(a.startswith("...") for a in args):
            self.fail(n, "spread with named arguments")
        last = max([names.index(k) for k in given if k in names], default=-1)
        for i in range(len(args), last + 1):
            args.append(given.get(names[i], "undefined"))
        if rest:
            args += ["undefined"] * (len(names) - len(args))
            args.append("{ " + ", ".join(f"{k}: {v}" for k, v in rest.items()) + " }")
        return args

    def e_Call(self, n):
        f = n.func
        if isinstance(f, ast.Attribute):
            if isinstance(f.value, ast.Name) and f.value.id == "math":
                a = ", ".join(self.ex(x) for x in n.args)
                return {"copysign": f"$copysign({a})", "radians": f"({a} * Math.PI / 180)"}.get(f.attr, f"Math.{f.attr}({a})")
            if isinstance(f.value, ast.Name) and (f.value.id in self.modules or f.value.id in ("self", "R")):
                js = self.e_Attribute(f) if f.value.id != "R" else f"R.{f.attr}"
                key = js if f.value.id in self.modules else f"Room.{f.attr}"
                return f"{js}({', '.join(self.keywords(n, key))})"
            obj, args = self.ex(f.value), [self.ex(a) for a in n.args]
            if f.attr == "sort":
                return f"$sort({obj}, {self.ex(n.keywords[0].value) if n.keywords else 'null'})"
            if n.keywords:
                self.fail(n, "named arguments on a method")
            if f.attr in HELPED:
                return f"${f.attr}({', '.join([obj] + args)})"
            return f"{obj}.{METHODS.get(f.attr) or self.fail(n, 'method')}({', '.join(args)})"
        if isinstance(f, ast.Call) and isinstance(f.func, ast.Name) and f.func.id == "getattr":
            return f"$ns_{self.modules[f.args[0].id]}[{self.ex(f.args[1])}]({', '.join(self.ex(a) for a in n.args)})"
        if not isinstance(f, ast.Name):
            self.fail(n, "call")
        if f.id == "Vector":
            return f"$vec({self.ex(n.args[0])})"
        local = any(f.id in s for s in self.scopes)
        if f.id in BUILTINS and not local and f.id not in self.names:
            return self.builtin(n, f.id)
        js = self.name(f.id, f)
        out = f"{js}({', '.join(self.keywords(n, PARAM_IS.get(f.id, js) if local else js))})"
        return "new " + out if js.endswith("$Room") else out

    def builtin(self, n, name):
        args = [self.ex(a) for a in n.args]
        kw = {k.arg: self.ex(k.value) for k in n.keywords}
        if name in ("min", "max"):
            if len(args) > 1 and not kw and not any(a.startswith("...") for a in args):
                return f"Math.{name}({', '.join(args)})"
            src = args[0] if len(args) == 1 else "[" + ", ".join(args) + "]"
            return f"${name}({src}, {kw.pop('key', 'null')}" + (f", {kw.pop('default')})" if "default" in kw else ")") if set(kw) <= {"key", "default"} else self.fail(n, name)
        if name == "sorted":
            return f"$sorted({args[0]}, {kw.get('key', 'null')}, {kw.get('reverse', 'false')})"
        if kw:
            self.fail(n, "named arguments")
        if name == "float" and self.numeric(n.args[0]):
            return args[0]
        if name == "abs":
            return f"Math.abs({args[0]})"
        if name == "bool":
            return self.test(n.args[0])
        return f"${name}({', '.join(args)})"

    # ---- statements ----------------------------------------------------------------------
    def target(self, t):
        if isinstance(t, ast.Name):
            return self.local(t.id)
        if isinstance(t, (ast.Tuple, ast.List)):
            return "[" + ", ".join("" if isinstance(e, ast.Name) and e.id == "_" else self.target(e) for e in t.elts) + "]"
        if isinstance(t, ast.Attribute):
            return self.e_Attribute(t)
        if isinstance(t, ast.Subscript):
            s = t.slice
            if isinstance(s, (ast.Slice, ast.UnaryOp)):
                self.fail(t, "assignment target")
            return f"{self.ex(t.value)}[{self.ex(s)}]"
        self.fail(t, "assignment target")

    def params(self, args):
        if args.vararg or args.kwonlyargs or args.posonlyargs:
            raise Unsupported("argument kinds")
        names = [a.arg for a in args.args]
        gap = len(names) - len(args.defaults)
        out = [self.local(a) + (f" = {self.ex(args.defaults[i - gap])}" if i >= gap else "") for i, a in enumerate(names) if a != "self"]
        if args.kwarg:
            out.append(f"{args.kwarg.arg} = {{}}")
        return ", ".join(out)

    def assigned(self, fn):
        """Names a function sets itself (not those of functions, lambdas or lists inside it)."""
        out, todo = set(), list(fn.body)
        while todo:
            n = todo.pop()
            if isinstance(n, ast.FunctionDef):
                out.add(n.name)
                continue
            if isinstance(n, (ast.Lambda, ast.ListComp, ast.GeneratorExp, ast.DictComp, ast.SetComp)):
                continue
            if isinstance(n, ast.Name) and isinstance(n.ctx, ast.Store):
                out.add(n.id)
            todo.extend(ast.iter_child_nodes(n))
        return out

    def function(self, fn, head, tail="}"):
        args = {a.arg for a in fn.args.args if a.arg != "self"} | ({fn.args.kwarg.arg} if fn.args.kwarg else set())
        sig = self.params(fn.args)
        own = self.assigned(fn)
        self.scopes.append(args | own)
        for n in fn.body:
            if isinstance(n, ast.FunctionDef):
                self.sig[self.local(n.name)] = n.args
        body = self.block([s for s in fn.body if not SKIP_STATEMENT.search(ast.unparse(s).split("\n")[0])])
        names = sorted(self.local(x) for x in own - args)
        self.scopes.pop()
        lead = [f"  let {', '.join(names)};"] if names else []
        return [head.replace("()", f"({sig})", 1)] + lead + body + [tail]

    def block(self, stmts):
        out = []
        for s in stmts:
            m = getattr(self, "s_" + type(s).__name__, None)
            if m is None:
                self.fail(s, f"statement {type(s).__name__}")
            out += ["  " + ln for ln in m(s)]
        return out

    def s_Expr(self, n):
        return [] if isinstance(n.value, ast.Constant) else [self.ex(n.value) + ";"]

    def s_Pass(self, n):
        return []

    s_Import = s_ImportFrom = s_Pass

    def s_Return(self, n):
        return [f"return {self.ex(n.value) if n.value else 'null'};"]

    def s_Continue(self, n):
        return ["continue;"]

    def s_Break(self, n):
        return ["break;"]

    def s_Assign(self, n):
        v = self.ex(n.value)
        if len(n.targets) != 1:
            self.fail(n, "chained assignment")
        t = n.targets[0]
        return [f"{self.target(t)} = {'$arr(' + v + ')' if isinstance(t, ast.Tuple) and isinstance(n.value, ast.Set) else v};"]

    def s_AugAssign(self, n):
        t, v = self.target(n.target), self.ex(n.value)
        if isinstance(n.op, ast.Add):
            return [f"{t} += {v};" if self.numeric(n.value) else f"{t} = $iadd({t}, {v});"]
        if isinstance(n.op, ast.BitOr):
            return [f"{t} = $union({t}, {v});"]
        sym = {ast.Sub: "-", ast.Mult: "*", ast.Div: "/"}.get(type(n.op)) or self.fail(n, "operator")
        return [f"{t} {sym}= {v};"]

    def s_If(self, n):
        out = [f"if ({self.test(n.test)}) {{"] + self.block(n.body)
        if n.orelse:
            rest = self.s_If(n.orelse[0]) if len(n.orelse) == 1 and isinstance(n.orelse[0], ast.If) else None
            if rest:
                return out + ["} else " + rest[0]] + rest[1:]
            return out + ["} else {"] + self.block(n.orelse) + ["}"]
        return out + ["}"]

    def s_For(self, n):
        if n.orelse:
            self.fail(n, "for/else")
        return [f"for ({self.target(n.target)} of $it({self.ex(n.iter)})) {{"] + self.block(n.body) + ["}"]

    def s_While(self, n):
        return [f"while ({self.test(n.test)}) {{"] + self.block(n.body) + ["}"]

    def s_FunctionDef(self, n):
        return self.function(n, f"{self.local(n.name)} = () => {{", "};")

    # ---- whole file ----------------------------------------------------------------------
    def convert(self, native):
        pre, out = SHORT[self.mod], []
        gone = set(DROP.get(self.mod, [])) | set(NATIVE.get(self.mod, []))
        for n in self.tree.body:
            if isinstance(n, (ast.Import, ast.ImportFrom, ast.Expr)):
                continue
            if isinstance(n, ast.FunctionDef):
                if n.name not in gone:
                    out += self.function(n, f"function {pre}${n.name}() {{") + [""]
            elif isinstance(n, ast.ClassDef):
                out.append(f"class {pre}${n.name} {{")
                for m in n.body:
                    if not isinstance(m, ast.FunctionDef):
                        continue
                    self.sig[f"{n.name}.{m.name}"] = m.args
                for m in n.body:
                    if isinstance(m, ast.FunctionDef):
                        out += ["  " + ln for ln in self.function(m, ("constructor" if m.name == "__init__" else m.name) + "() {")]
                out += ["}", ""]
            elif isinstance(n, ast.Assign):
                name = n.targets[0].id
                if name not in gone:
                    out += [f"const {pre}${name} = {self.ex(n.value)};", ""]
            else:
                self.fail(n, "top-level statement")
        return out


def quote(s):
    return "'" + s.replace("\\", "\\\\").replace("'", "\\'").replace("\n", "\\n") + "'"


def fingerprint():
    h = hashlib.sha256()
    for m in MODULES:
        h.update(open(os.path.join(SRC, m + ".py"), "rb").read().replace(b"\r\n", b"\n"))
    h.update(open(os.path.abspath(__file__), "rb").read().replace(b"\r\n", b"\n"))
    return h.hexdigest()[:16]


def textures():
    """The picture sets generate_textures.py hands to the material library, as web addresses."""
    out, base = {}, os.path.join(ROOT, "assets", "textures")
    for folder, pre in ((base, ""), (os.path.join(base, "hd"), "hd_")):
        files = set(os.listdir(folder))
        for f in sorted(files):
            if f.endswith("_albedo.jpg"):
                url = "/assets/textures/" + ("hd/" if pre else "")
                out[pre + f[:-11]] = {k: f"{url}{f[:-11]}_{k}.jpg" for k in ("albedo", "rough", "normal") if f"{f[:-11]}_{k}.jpg" in files}
    return out


def generate():
    sig = {}
    mods = [Module(m, sig) for m in MODULES]
    for m in mods:
        m.collect()
    native = [f"{SHORT[m]}${n}" for m in MODULES for n in NATIVE.get(m, [])]
    body = []
    for m in mods:
        body += [f"// ---- blender/{m.mod}.py " + "-" * (60 - len(m.mod))] + m.convert(native)
    text = "\n".join(body)
    helpers = sorted(set(re.findall(r"(?<![\w$])\$[A-Za-z]\w*", text)) - set(re.findall(r"(?<![\w$])(\$s\d+|\$r|\$ns_\w+)\b", text)))
    used = [n for n in native if re.search(re.escape(n) + r"\b", text)]
    ns = [f"  {n}: lf${n}," for n in [x.name for x in mods[MODULES.index("luxury_furniture")].tree.body if isinstance(x, ast.FunctionDef)]]
    return "\n".join([
        "/* eslint-disable */",
        "// Written by scripts/house_to_web.py from the scripts in blender/. Do not edit: change those and run it again.",
        f"// source {fingerprint()}",
        "",
        "import {",
        *[f"  {h}," for h in helpers],
        "} from './pythonLike.js';",
        "import {",
        *[f"  {n.split('$')[1]} as {n}," for n in used],
        "} from './parts.js';",
        "",
        text,
        "const TEXTURES = " + json.dumps(textures(), indent=1) + ";",
        "",
        "const $ns_lf = {",
        *ns,
        "};",
        "",
        "export {",
        "  TEXTURES,",
        "  ml$build_material_library as buildMaterialLibrary,",
        "  wj$seal_wall_junctions as sealWallJunctions,",
        "  rs$style_rooms as styleRooms,",
        "  ab$build_house_scene as buildHouseScene,",
        "  ab$build_isolated_room_scene as buildRoomScene,",
        "};",
        "",
    ])


if __name__ == "__main__":
    if "--check" in sys.argv:
        old = open(OUT, encoding="utf-8").read() if os.path.exists(OUT) else ""
        ok = f"// source {fingerprint()}\n" in old
        print("up to date" if ok else "out of date: run  python scripts/house_to_web.py")
        sys.exit(0 if ok else 1)
    js = generate()
    os.makedirs(os.path.dirname(OUT), exist_ok=True)
    with open(OUT, "w", encoding="utf-8", newline="\n") as f:
        f.write(js)
    print(f"{os.path.relpath(OUT, ROOT)}: {js.count(chr(10))} lines")
