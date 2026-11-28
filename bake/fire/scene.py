# Builds the hearth in Blender and renders everything the page needs to relight it in real time.
#
#   blender -b -P bake/fire/scene.py -- preview [--style=S]   quick look (all lights, 768 px)
#   blender -b -P bake/fire/scene.py -- all [--style=S]       full bake into bake/out/fire/<S>/*.npy + camera.json
#
# Styles share the firebox opening, grate, coal bed and light positions (the page's fire and logs
# are fitted to those); they differ in the surround, mantel, lining, hearth, wall and floor:
#   classic  painted wooden mantelpiece, slate slips, red brick firebox, parquet
#   stone    stacked stone chimney breast, rough oak beam, flagstone hearth, worn boards
#   marble   white marble Victorian surround, cast-iron slips, deep green walls
#   modern   plaster wall, thin black steel frame, long concrete plinth, dark brick firebox
#
# The fire itself is not in the bake. Instead the hearth is rendered once per light position
# ("light passes"); the page weights those passes by where the simulated flames are bright.
import bpy, bmesh, sys, os, json, math, random
import numpy as np
from mathutils import Vector, Matrix

HERE = os.path.dirname(os.path.abspath(__file__))
TEX = os.path.join(HERE, 'tex')
argv = sys.argv[sys.argv.index('--') + 1:] if '--' in sys.argv else ['preview']
STYLE = next((a.split('=', 1)[1] for a in argv if a.startswith('--style=')), 'classic')
argv = [a for a in argv if not a.startswith('--style=')] or ['preview']
assert STYLE in ('classic', 'stone', 'marble', 'modern'), STYLE
OUT = os.path.join(HERE, '..', 'out', 'fire', STYLE)
os.makedirs(OUT, exist_ok=True)
MODE = argv[0]
random.seed(7)

# ---------------------------------------------------------------- dimensions (metres, Z up, camera looks +Y)
OPEN_W, OPEN_H = 0.80, 0.66     # firebox opening
DEPTH = 0.44                    # firebox depth
BACK_W = 0.58                   # width of the back wall (sides are splayed)
GRATE_Z = 0.085
CAM_POS = (0.0, -3.2, 0.85)      # level camera: verticals stay vertical
CAM_AIM = (0.0, 0.20, 0.85)
CLOSE_Z = 0.37                  # height the close-up frame is centred on (rendered with lens shift)
# two nested square frames from the same viewpoint: width at the plane y = 0
FRAMES = {'c': 1.60, 'w': 3.9}   # close-up of the fire, and the living room around it
FLOOR_Z = -0.03                 # the room floor; the hearth slab is raised to z = 0
MODELS = os.path.join(HERE, 'models')

# light basis: (name, position, radius, colour temperature-ish rgb)
EMBER = (1.0, 0.36, 0.10)
FLAME = (1.0, 0.56, 0.22)
LIGHTS = [
    ('ember_l', (-0.17, 0.21, 0.10), 0.05, EMBER),
    ('ember_c', (0.00, 0.21, 0.10), 0.05, EMBER),
    ('ember_r', (0.17, 0.21, 0.10), 0.05, EMBER),
    ('low_l', (-0.17, 0.21, 0.27), 0.07, FLAME),
    ('low_c', (0.00, 0.21, 0.27), 0.07, FLAME),
    ('low_r', (0.17, 0.21, 0.27), 0.07, FLAME),
    ('high_l', (-0.14, 0.22, 0.46), 0.09, FLAME),
    ('high_c', (0.00, 0.22, 0.46), 0.09, FLAME),
    ('high_r', (0.14, 0.22, 0.46), 0.09, FLAME),
]

# ---------------------------------------------------------------- scene reset
bpy.ops.wm.read_factory_settings(use_empty=True)
scene = bpy.context.scene
col = scene.collection


def image(name, kind, colorspace):
    for ext in ('jpg', 'png'):
        p = os.path.join(TEX, f'{name}_{kind}.{ext}')
        if os.path.exists(p):
            img = bpy.data.images.load(p, check_existing=True)
            img.colorspace_settings.name = colorspace
            return img
    raise FileNotFoundError(f'{name}_{kind} (run python3 bake/fire/fetch.py)')


def pbr(name, tex, bump=1.0, tint=(1, 1, 1), value=1.0, sat=1.0, rough_add=0.0, soot=None, metallic=0.0):
    """Principled material from a Poly Haven set. soot: dict(center, radius, power) darkening by world position."""
    m = bpy.data.materials.new(name)
    m.use_nodes = True
    nt = m.node_tree
    N, L = nt.nodes, nt.links
    bsdf = N['Principled BSDF']
    uv = N.new('ShaderNodeTexCoord')
    d = N.new('ShaderNodeTexImage'); d.image = image(tex, 'Diffuse', 'sRGB')
    r = N.new('ShaderNodeTexImage'); r.image = image(tex, 'Rough', 'Non-Color')
    n = N.new('ShaderNodeTexImage'); n.image = image(tex, 'nor_gl', 'Non-Color')
    for t in (d, r, n):
        L.new(uv.outputs['UV'], t.inputs['Vector'])
    hsv = N.new('ShaderNodeHueSaturation')
    hsv.inputs['Saturation'].default_value = sat
    hsv.inputs['Value'].default_value = value
    L.new(d.outputs['Color'], hsv.inputs['Color'])
    mul = N.new('ShaderNodeMixRGB'); mul.blend_type = 'MULTIPLY'; mul.inputs['Fac'].default_value = 1.0
    mul.inputs['Color2'].default_value = (*tint, 1)
    L.new(hsv.outputs['Color'], mul.inputs['Color1'])
    out_col = mul.outputs['Color']
    rough_out = r.outputs['Color']
    if soot:
        geo = N.new('ShaderNodeNewGeometry')
        sub = N.new('ShaderNodeVectorMath'); sub.operation = 'SUBTRACT'
        sub.inputs[1].default_value = soot['center']
        L.new(geo.outputs['Position'], sub.inputs[0])
        scl = N.new('ShaderNodeVectorMath'); scl.operation = 'MULTIPLY'
        scl.inputs[1].default_value = soot.get('scale', (1, 1, 1))
        L.new(sub.outputs['Vector'], scl.inputs[0])
        ln = N.new('ShaderNodeVectorMath'); ln.operation = 'LENGTH'
        L.new(scl.outputs['Vector'], ln.inputs[0])
        noise = N.new('ShaderNodeTexNoise'); noise.inputs['Scale'].default_value = 5.0
        noise.inputs['Detail'].default_value = 6.0
        L.new(geo.outputs['Position'], noise.inputs['Vector'])
        add = N.new('ShaderNodeMath'); add.operation = 'MULTIPLY_ADD'
        add.inputs[1].default_value = soot.get('noise', 0.35); add.inputs[2].default_value = 0.0
        L.new(noise.outputs['Fac'], add.inputs[0])
        dist = N.new('ShaderNodeMath'); dist.operation = 'ADD'
        L.new(ln.outputs['Value'], dist.inputs[0]); L.new(add.outputs['Value'], dist.inputs[1])
        ramp = N.new('ShaderNodeMapRange')
        ramp.inputs['From Min'].default_value = soot['r0']; ramp.inputs['From Max'].default_value = soot['r1']
        ramp.inputs['To Min'].default_value = soot.get('dark', 0.12); ramp.inputs['To Max'].default_value = 1.0
        L.new(dist.outputs['Value'], ramp.inputs['Value'])
        sm = N.new('ShaderNodeMixRGB'); sm.blend_type = 'MULTIPLY'; sm.inputs['Fac'].default_value = 1.0
        L.new(out_col, sm.inputs['Color1']); L.new(ramp.outputs['Result'], sm.inputs['Color2'])
        # soot also desaturates
        desat = N.new('ShaderNodeHueSaturation')
        L.new(sm.outputs['Color'], desat.inputs['Color'])
        L.new(ramp.outputs['Result'], desat.inputs['Saturation'])
        out_col = desat.outputs['Color']
    L.new(out_col, bsdf.inputs['Base Color'])
    if rough_add:
        ra = N.new('ShaderNodeMath'); ra.operation = 'ADD'; ra.use_clamp = True
        ra.inputs[1].default_value = rough_add
        L.new(rough_out, ra.inputs[0]); rough_out = ra.outputs['Value']
    L.new(rough_out, bsdf.inputs['Roughness'])
    bsdf.inputs['Metallic'].default_value = metallic
    nm = N.new('ShaderNodeNormalMap'); nm.inputs['Strength'].default_value = bump
    L.new(n.outputs['Color'], nm.inputs['Color'])
    L.new(nm.outputs['Normal'], bsdf.inputs['Normal'])
    return m


def grid(name, origin, u, v, mat, size, res=0.004, disp=None, disp_h=0.0, uv_off=(0, 0), disp_mid=0.5):
    """Subdivided parallelogram origin + s*u + t*v with UVs in metres / size. Optional image displacement."""
    o, u, v = Vector(origin), Vector(u), Vector(v)
    nu = max(1, int(u.length / res)) if disp else 1
    nv = max(1, int(v.length / res)) if disp else 1
    bm = bmesh.new()
    uvl = bm.loops.layers.uv.new('UVMap')
    verts = [[bm.verts.new(o + u * (i / nu) + v * (j / nv)) for i in range(nu + 1)] for j in range(nv + 1)]
    for j in range(nv):
        for i in range(nu):
            f = bm.faces.new((verts[j][i], verts[j][i + 1], verts[j + 1][i + 1], verts[j + 1][i]))
            f.smooth = True
            for loop, (a, b) in zip(f.loops, ((i, j), (i + 1, j), (i + 1, j + 1), (i, j + 1))):
                loop[uvl].uv = (uv_off[0] + a / nu * u.length / size, uv_off[1] + b / nv * v.length / size)
    me = bpy.data.meshes.new(name)
    bm.to_mesh(me); bm.free()
    ob = bpy.data.objects.new(name, me)
    col.objects.link(ob)
    me.materials.append(mat)
    if disp:
        tx = bpy.data.textures.new(name + '_disp', 'IMAGE')
        tx.image = image(disp, 'Displacement', 'Non-Color')
        tx.extension = 'REPEAT'
        md = ob.modifiers.new('disp', 'DISPLACE')
        md.texture = tx; md.texture_coords = 'UV'; md.strength = disp_h; md.mid_level = disp_mid
    return ob


def box(name, lo, hi, mat, size=1.0):
    bpy.ops.mesh.primitive_cube_add(size=1)
    ob = bpy.context.active_object
    ob.name = name
    lo, hi = Vector(lo), Vector(hi)
    ob.scale = hi - lo
    ob.location = (lo + hi) / 2
    bpy.context.view_layer.update()
    bpy.ops.object.transform_apply(location=False, rotation=False, scale=True)
    bpy.ops.object.mode_set(mode='EDIT')
    bpy.ops.uv.cube_project(cube_size=size)
    bpy.ops.object.mode_set(mode='OBJECT')
    ob.data.materials.append(mat)
    return ob


def bar(name, a, b, r, mat, verts=12):
    a, b = Vector(a), Vector(b)
    d = b - a
    bpy.ops.mesh.primitive_cylinder_add(vertices=verts, radius=r, depth=d.length)
    ob = bpy.context.active_object
    ob.name = name
    ob.location = (a + b) / 2
    ob.rotation_euler = d.to_track_quat('Z', 'Y').to_euler()
    bpy.ops.object.shade_smooth()
    bpy.ops.object.mode_set(mode='EDIT')
    bpy.ops.uv.cube_project(cube_size=0.25)
    bpy.ops.object.mode_set(mode='OBJECT')
    ob.data.materials.append(mat)
    return ob


# ---------------------------------------------------------------- materials
SOOT = dict(center=(0.0, DEPTH, 0.30), scale=(1.25, 0.5, 0.55), r0=0.25, r1=0.95, dark=0.03, noise=0.45)
LINING = {   # firebox lining: texture set, material kwargs, uv size (m), displacement height
    'classic': ('medieval_red_brick', dict(bump=1.3, value=0.62, sat=0.75), 1.5, 0.012),
    'marble': ('medieval_red_brick', dict(bump=1.3, value=0.55, sat=0.7), 1.5, 0.012),
    'stone': ('stacked_stone_wall', dict(bump=1.4, value=0.55, sat=0.6), 1.6, 0.02),
    'modern': ('dark_brick_wall', dict(bump=1.1, value=0.5, sat=0.4), 1.3, 0.008),
}[STYLE]
m_brick = pbr('firebrick', LINING[0], soot=SOOT, **LINING[1])
m_slate = pbr('slate', 'slate_floor', bump=1.0, value=0.8, rough_add=0.2)
m_ash = pbr('ash', 'burned_ground_01', bump=0.7, value=0.95, sat=0.10, tint=(1.0, 0.97, 0.93), rough_add=0.3)
m_iron = pbr('iron', 'rusty_metal_04', bump=0.6, value=0.22, sat=0.5, metallic=0.6, rough_add=0.1)
if STYLE == 'marble':     # a deep green drawing room
    m_wall = pbr('wall', 'beige_wall_001', bump=0.6, value=0.55, sat=0.0, tint=(0.30, 0.42, 0.36))
elif STYLE == 'modern':
    m_wall = pbr('wall', 'grey_plaster', bump=0.5, value=0.95, sat=0.4)
else:
    m_wall = pbr('wall', 'beige_wall_001', bump=0.6, value=0.9, sat=0.7)
if STYLE == 'stone':
    m_floor = pbr('floor', 'wood_floor_worn', bump=0.9, value=0.7, rough_add=0.05)
elif STYLE == 'modern':
    m_floor = pbr('floor', 'herringbone_parquet', bump=0.6, value=0.95, sat=0.55, rough_add=0.05)
else:
    m_floor = pbr('floor', 'herringbone_parquet', bump=0.8, value=0.75, rough_add=0.05)
m_marble = pbr('marble', 'marble_01', bump=0.3, value=1.0, sat=0.6)
m_stone = pbr('stone', 'stacked_stone_wall', bump=1.4, value=0.75, sat=0.75)
m_beam = pbr('beam', 'rough_wood', bump=1.2, value=0.55, sat=0.8)
m_concrete = pbr('concrete', 'brushed_concrete', bump=0.6, value=0.85, sat=0.3)
m_steel = bpy.data.materials.new('steel'); m_steel.use_nodes = True
_s = m_steel.node_tree.nodes['Principled BSDF']
_s.inputs['Base Color'].default_value = (0.02, 0.02, 0.022, 1); _s.inputs['Metallic'].default_value = 0.8
_s.inputs['Roughness'].default_value = 0.45
m_bark = pbr('bark', 'pine_bark', bump=1.0, value=0.8)
m_paint = bpy.data.materials.new('paint'); m_paint.use_nodes = True
_b = m_paint.node_tree.nodes['Principled BSDF']
_b.inputs['Base Color'].default_value = (0.74, 0.71, 0.66, 1); _b.inputs['Roughness'].default_value = 0.38
_n = m_paint.node_tree.nodes.new('ShaderNodeTexNoise'); _n.inputs['Scale'].default_value = 60.0
_bm = m_paint.node_tree.nodes.new('ShaderNodeBump'); _bm.inputs['Strength'].default_value = 0.08
m_paint.node_tree.links.new(_n.outputs['Fac'], _bm.inputs['Height'])
m_paint.node_tree.links.new(_bm.outputs['Normal'], _b.inputs['Normal'])

m_black = bpy.data.materials.new('sootblack'); m_black.use_nodes = True
m_black.node_tree.nodes['Principled BSDF'].inputs['Base Color'].default_value = (0.012, 0.011, 0.010, 1)
m_black.node_tree.nodes['Principled BSDF'].inputs['Roughness'].default_value = 0.95


def coal_material():
    m = bpy.data.materials.new('coal'); m.use_nodes = True
    N, L = m.node_tree.nodes, m.node_tree.links
    bsdf = N['Principled BSDF']
    tc = N.new('ShaderNodeTexCoord')
    info = N.new('ShaderNodeObjectInfo')
    off = N.new('ShaderNodeVectorMath'); off.operation = 'ADD'
    L.new(tc.outputs['Object'], off.inputs[0]); L.new(info.outputs['Random'], off.inputs[1])
    noise = N.new('ShaderNodeTexNoise'); noise.inputs['Scale'].default_value = 3.0; noise.inputs['Detail'].default_value = 8.0
    L.new(off.outputs['Vector'], noise.inputs['Vector'])
    geo = N.new('ShaderNodeNewGeometry')
    sep = N.new('ShaderNodeSeparateXYZ'); L.new(geo.outputs['Normal'], sep.inputs[0])
    # ash settles on up-facing parts
    up = N.new('ShaderNodeMath'); up.operation = 'MULTIPLY_ADD'
    up.inputs[1].default_value = 0.9; up.inputs[2].default_value = -0.25
    L.new(sep.outputs['Z'], up.inputs[0])
    am = N.new('ShaderNodeMath'); am.operation = 'ADD'; am.use_clamp = True
    L.new(up.outputs['Value'], am.inputs[0]); L.new(noise.outputs['Fac'], am.inputs[1])
    ramp = N.new('ShaderNodeMapRange'); ramp.inputs['From Min'].default_value = 0.75; ramp.inputs['From Max'].default_value = 1.25
    L.new(am.outputs['Value'], ramp.inputs['Value'])
    mix = N.new('ShaderNodeMixRGB')
    mix.inputs['Color1'].default_value = (0.012, 0.011, 0.010, 1)
    mix.inputs['Color2'].default_value = (0.33, 0.31, 0.29, 1)
    L.new(ramp.outputs['Result'], mix.inputs['Fac'])
    L.new(mix.outputs['Color'], bsdf.inputs['Base Color'])
    bsdf.inputs['Roughness'].default_value = 0.85
    bump = N.new('ShaderNodeBump'); bump.inputs['Strength'].default_value = 0.6; bump.inputs['Distance'].default_value = 0.004
    n2 = N.new('ShaderNodeTexNoise'); n2.inputs['Scale'].default_value = 14.0; n2.inputs['Detail'].default_value = 6.0
    L.new(off.outputs['Vector'], n2.inputs['Vector'])
    L.new(n2.outputs['Fac'], bump.inputs['Height'])
    L.new(bump.outputs['Normal'], bsdf.inputs['Normal'])
    return m


def coal_mask_material():
    """R: crack pattern (where a coal glows first), G: per-lump random, B: how sheltered the point is."""
    m = bpy.data.materials.new('coal_mask'); m.use_nodes = True
    N, L = m.node_tree.nodes, m.node_tree.links
    N.remove(N['Principled BSDF'])
    tc = N.new('ShaderNodeTexCoord')
    info = N.new('ShaderNodeObjectInfo')
    off = N.new('ShaderNodeVectorMath'); off.operation = 'ADD'
    L.new(tc.outputs['Object'], off.inputs[0]); L.new(info.outputs['Random'], off.inputs[1])
    vor = N.new('ShaderNodeTexVoronoi'); vor.feature = 'DISTANCE_TO_EDGE'; vor.inputs['Scale'].default_value = 1.4
    L.new(off.outputs['Vector'], vor.inputs['Vector'])
    crack = N.new('ShaderNodeMapRange'); crack.inputs['From Min'].default_value = 0.0; crack.inputs['From Max'].default_value = 0.28
    crack.inputs['To Min'].default_value = 1.0; crack.inputs['To Max'].default_value = 0.0
    L.new(vor.outputs['Distance'], crack.inputs['Value'])
    ao = N.new('ShaderNodeAmbientOcclusion'); ao.inputs['Distance'].default_value = 0.035; ao.samples = 16
    inv = N.new('ShaderNodeMath'); inv.operation = 'SUBTRACT'; inv.inputs[0].default_value = 1.0
    L.new(ao.outputs['AO'], inv.inputs[1])
    comb = N.new('ShaderNodeCombineXYZ')
    L.new(crack.outputs['Result'], comb.inputs[0]); L.new(info.outputs['Random'], comb.inputs[1]); L.new(inv.outputs['Value'], comb.inputs[2])
    em = N.new('ShaderNodeEmission')
    L.new(comb.outputs['Vector'], em.inputs['Color'])
    L.new(em.outputs['Emission'], N['Material Output'].inputs['Surface'])
    return m


def flat_emission(name, build):
    m = bpy.data.materials.new(name); m.use_nodes = True
    N, L = m.node_tree.nodes, m.node_tree.links
    N.remove(N['Principled BSDF'])
    em = N.new('ShaderNodeEmission')
    build(N, L, em)
    L.new(em.outputs['Emission'], N['Material Output'].inputs['Surface'])
    return m


m_coal = coal_material()
m_coalmask = coal_mask_material()
m_zero = flat_emission('zero', lambda N, L, em: em.inputs['Color'].__setattr__('default_value', (0, 0, 0, 1)))
Z_NEAR, Z_FAR = 2.4, 4.4


def _depth(N, L, em):
    cam = N.new('ShaderNodeCameraData')
    mr = N.new('ShaderNodeMapRange')
    mr.inputs['From Min'].default_value = Z_NEAR; mr.inputs['From Max'].default_value = Z_FAR
    L.new(cam.outputs['View Z Depth'], mr.inputs['Value'])
    L.new(mr.outputs['Result'], em.inputs['Color'])


m_depth = flat_emission('depth', _depth)

# ---------------------------------------------------------------- geometry
hw, bw = OPEN_W / 2, BACK_W / 2
WALL_H = 1.0
side_len = math.hypot(hw - bw, DEPTH)
LT, LS, LH = LINING[0], LINING[2], LINING[3]
grid('back', (-bw, DEPTH, 0), (BACK_W, 0, 0), (0, 0, WALL_H), m_brick, LS, disp=LT, disp_h=LH, uv_off=(0.13, 0.02))
grid('left', (-hw, 0, 0), (hw - bw, DEPTH, 0), (0, 0, WALL_H), m_brick, LS, disp=LT, disp_h=LH, uv_off=(0.55, 0.02))
grid('right', (bw, DEPTH, 0), (hw - bw, -DEPTH, 0), (0, 0, WALL_H), m_brick, LS, disp=LT, disp_h=LH, uv_off=(0.31, 0.02))
grid('throat', (-hw, 0, WALL_H), (OPEN_W, 0, 0), (0, DEPTH, 0), m_black, 1.0)
grid('underfloor', (-hw, 0, -0.002), (OPEN_W, 0, 0), (0, DEPTH, 0), m_brick, LS, uv_off=(0.2, 0.4))

WX, WZ, S = 3.6, 3.0, 2.0


def wall_around(x0, x1, mat, size, top=OPEN_H, y=0.0, disp=None, disp_h=0.0):
    """A wall face at depth y over x0..x1, floor to ceiling, with the firebox opening cut out."""
    grid('wall_l', (x0, y, FLOOR_Z), (-hw - x0, 0, 0), (0, 0, WZ), mat, size, disp=disp, disp_h=disp_h)
    grid('wall_r', (hw, y, FLOOR_Z), (x1 - hw, 0, 0), (0, 0, WZ), mat, size, uv_off=(0.37, 0.0), disp=disp, disp_h=disp_h)
    grid('wall_t', (-hw, y, top), (OPEN_W, 0, 0), (0, 0, WZ - top + FLOOR_Z), mat, size, uv_off=(0.11, 0.4), disp=disp, disp_h=disp_h)


def bevelled(name, lo, hi, mat, w=0.005, size=1.0):
    ob = box(name, lo, hi, mat, size)
    bv = ob.modifiers.new('bevel', 'BEVEL'); bv.width = w; bv.segments = 3
    return ob


def slab_hearth(mat, x, depth=0.46, tex='slate_floor', disp_h=0.004, size=1.6):
    """A raised hearth slab in front of the opening (its top at z = 0)."""
    grid('hearth', (-x, -depth, 0), (2 * x, 0, 0), (0, depth, 0), mat, size, disp=tex, disp_h=disp_h, res=0.004, uv_off=(0.1, 0.3))
    box('hearth_edge', (-x, -depth, FLOOR_Z), (x, -depth + 0.005, -0.001), mat, 0.9)
    box('hearth_side_l', (-x, -depth, FLOOR_Z), (-x + 0.005, 0, -0.001), mat, 0.9)
    box('hearth_side_r', (x - 0.005, -depth, FLOOR_Z), (x, 0, -0.001), mat, 0.9)


SL = 0.13
if STYLE in ('classic', 'marble'):
    # slips framing the opening (slate, or cast iron), then a mantelpiece (painted wood, or marble)
    slip = m_slate if STYLE == 'classic' else m_steel
    trim = m_paint if STYLE == 'classic' else m_marble
    wall_around(-WX, WX, m_wall, S)
    box('slip_l', (-hw - SL, -0.022, 0), (-hw, 0.03, OPEN_H + SL), slip, 0.9)
    box('slip_r', (hw, -0.022, 0), (hw + SL, 0.03, OPEN_H + SL), slip, 0.9)
    box('slip_t', (-hw, -0.022, OPEN_H), (hw, 0.03, OPEN_H + SL), slip, 0.9)
    box('lintel', (-hw, -0.03, OPEN_H - 0.01), (hw, 0.05, OPEN_H + 0.003), m_iron, 0.5)
    LEG0, LEG1, MT = hw + SL, hw + SL + (0.17 if STYLE == 'classic' else 0.21), OPEN_H + SL
    if STYLE == 'marble':   # Victorian: corbels under a deeper shelf, a raised keystone panel
        for sx in (-1, 1):
            bevelled(f'corbel{sx}', (min(sx * LEG0, sx * LEG1) - 0.01, -0.11, MT + 0.10), (max(sx * LEG0, sx * LEG1) + 0.01, 0, MT + 0.24), trim)
    for name, lo, hi in (
            ('leg_l', (-LEG1, -0.075, FLOOR_Z), (-LEG0, 0, MT + 0.24)), ('leg_r', (LEG0, -0.075, FLOOR_Z), (LEG1, 0, MT + 0.24)),
            ('plinth_l', (-LEG1 - 0.012, -0.09, FLOOR_Z), (-LEG0 + 0.012, 0, 0.11)), ('plinth_r', (LEG0 - 0.012, -0.09, FLOOR_Z), (LEG1 + 0.012, 0, 0.11)),
            ('header', (-LEG0, -0.075, MT), (LEG0, 0, MT + 0.24)),
            ('panel', (-LEG0 + 0.06, -0.088, MT + 0.05), (LEG0 - 0.06, 0, MT + 0.19)),
            ('mould', (-LEG1 - 0.02, -0.12, MT + 0.24), (LEG1 + 0.02, 0, MT + 0.275)),
            ('shelf', (-LEG1 - 0.07, -0.21 - (0.03 if STYLE == 'marble' else 0), MT + 0.275), (LEG1 + 0.07, 0, MT + 0.315))):
        bevelled(name, lo, hi, trim)
    SHELF_Z = MT + 0.315
    box('skirt_l', (-WX, -0.016, FLOOR_Z), (-LEG1 - 0.012, 0, FLOOR_Z + 0.12), m_paint)
    box('skirt_r', (LEG1 + 0.012, -0.016, FLOOR_Z), (WX, 0, FLOOR_Z + 0.12), m_paint)
    if STYLE == 'classic':
        slab_hearth(m_slate, LEG1 + 0.08)
    else:
        slab_hearth(m_marble, LEG1 + 0.08, tex='marble_01', disp_h=0.001, size=1.2)
    PIC_Z = SHELF_Z + 0.52
elif STYLE == 'stone':
    # a stacked-stone chimney breast in the plaster wall, an oak beam over the opening
    BX = 0.95                                 # half width of the stone
    wall_around(-BX, BX, m_stone, 1.8, disp='stacked_stone_wall', disp_h=0.035)
    grid('plaster_l', (-WX, 0, FLOOR_Z), (WX - BX, 0, 0), (0, 0, WZ), m_wall, S)
    grid('plaster_r', (BX, 0, FLOOR_Z), (WX - BX, 0, 0), (0, 0, WZ), m_wall, S, uv_off=(0.37, 0.0))
    beam = box('beam', (-0.80, -0.16, OPEN_H - 0.01), (0.80, 0.02, OPEN_H + 0.21), m_beam, 1.4)
    bv = beam.modifiers.new('bevel', 'BEVEL'); bv.width = 0.012; bv.segments = 2
    SHELF_Z = OPEN_H + 0.21
    box('skirt_l', (-WX, -0.016, FLOOR_Z), (-BX, 0, FLOOR_Z + 0.12), m_paint)
    box('skirt_r', (BX, -0.016, FLOOR_Z), (WX, 0, FLOOR_Z + 0.12), m_paint)
    slab_hearth(m_slate, BX, depth=0.52, disp_h=0.008)
    PIC_Z = SHELF_Z + 0.55
else:  # modern
    wall_around(-WX, WX, m_wall, 2.2)
    F = 0.035                                 # a thin blackened-steel frame around the opening
    box('frame_l', (-hw - F, -0.012, 0), (-hw, 0.02, OPEN_H + F), m_steel, 0.5)
    box('frame_r', (hw, -0.012, 0), (hw + F, 0.02, OPEN_H + F), m_steel, 0.5)
    box('frame_t', (-hw, -0.012, OPEN_H), (hw, 0.02, OPEN_H + F), m_steel, 0.5)
    # a long, low concrete plinth the firebox sits on, with a shadow gap at the floor
    PL = 1.45
    plinth = box('plinth', (-PL, -0.42, FLOOR_Z + 0.012), (PL, 0.0, 0.0), m_concrete, 1.2)
    bv = plinth.modifiers.new('bevel', 'BEVEL'); bv.width = 0.003; bv.segments = 2
    box('plinth_gap', (-PL + 0.02, -0.40, FLOOR_Z), (PL - 0.02, 0.0, FLOOR_Z + 0.012), m_black, 0.5)
    SHELF_Z = None
    PIC_Z = OPEN_H + 0.62
grid('floor', (-4.0, -6.0, FLOOR_Z), (8.0, 0, 0), (0, 6.0, 0), m_floor, 1.8, uv_off=(0.1, 0.2))


def prop(name, loc, rot=0.0, scale=1.0):
    before = set(bpy.data.objects)
    bpy.ops.import_scene.gltf(filepath=os.path.join(MODELS, name, name + '.gltf'))
    new = [o for o in bpy.data.objects if o not in before]
    M = Matrix.Translation(loc) @ Matrix.Rotation(rot, 4, 'Z') @ Matrix.Scale(scale, 4)
    for o in new:
        if o.parent is None:
            o.matrix_world = M @ o.matrix_world
    bpy.context.view_layer.update()
    return [o for o in new if o.type == 'MESH']


# the room
prop('ArmChair_01', (1.30, -1.25, FLOOR_Z), rot=math.radians(205))
prop('Ottoman_01', (-1.62, -1.35, FLOOR_Z), rot=math.radians(20))
prop('side_table_01', (-1.50, -0.34, FLOOR_Z), rot=0.2)
prop('ceramic_vase_01', (-1.52, -0.36, FLOOR_Z + 0.548), scale=0.75)
prop('potted_plant_02', (1.72, -0.40, FLOOR_Z), rot=1.0, scale=1.25)
if SHELF_Z is not None:
    prop('mantel_clock_01', (0.0, -0.08, SHELF_Z))
else:
    prop('mantel_clock_01', (0.95, -0.16, 0.0), rot=-0.25)        # on the plinth, off to the side
for o in prop('hanging_picture_frame_01', (0.0, -0.002, PIC_Z)):      # hung landscape
    o.matrix_world = Matrix.Translation((0, 0, PIC_Z)) @ Matrix.Rotation(math.pi / 2, 4, 'Y') @ Matrix.Translation((0, 0, -PIC_Z)) @ o.matrix_world
# the picture: the blue-hour square from the fog window next door
m_pic = bpy.data.materials.new('picture'); m_pic.use_nodes = True
_t = m_pic.node_tree.nodes.new('ShaderNodeTexImage')
_t.image = bpy.data.images.load(os.path.join(HERE, '..', '..', 'assets', 'photo', 'outside_1600.webp'))
m_pic.node_tree.links.new(_t.outputs['Color'], m_pic.node_tree.nodes['Principled BSDF'].inputs['Base Color'])
m_pic.node_tree.nodes['Principled BSDF'].inputs['Roughness'].default_value = 0.25
pic = grid('picture', (-0.38, -0.019, PIC_Z - 0.214), (0.76, 0, 0), (0, 0, 0.428), m_pic, 1.0)
for l, uv in zip(pic.data.uv_layers[0].data, ((0, 0), (1, 0), (1, 1), (0, 1))):
    l.uv = uv
prop('wicker_basket_01', (-0.98, -0.62, FLOOR_Z), rot=0.3, scale=1.25)
for i, (dx, dz, a) in enumerate(((-0.05, 0.05, 0.1), (0.05, 0.055, -0.05), (0.0, 0.125, 0.3))):
    c, sn = math.cos(a + 0.3) * 0.17, math.sin(a + 0.3) * 0.17
    lg = bar(f'spare{i}', (-0.98 + dx - c, -0.62 - sn, FLOOR_Z + dz + 0.02), (-0.98 + dx + c, -0.62 + sn, FLOOR_Z + dz + 0.02), 0.04, m_bark, 24)


# ash bed: a low mound under the grate
ash = grid('ash', (-hw + 0.005, 0.035, 0.0), (OPEN_W - 0.01, 0, 0), (0, DEPTH - 0.04, 0), m_ash, 0.45, disp='burned_ground_01', disp_h=0.012, res=0.003, uv_off=(0.2, 0.1), disp_mid=0.5)


def mound(x, y):
    edge = min(1.0, (hw - abs(x)) / 0.07, y / 0.07)        # thins out to bare brick at the edges
    return 0.05 * math.exp(-((x / 0.24) ** 2 + ((y - 0.22) / 0.13) ** 2)) + 0.012 * edge - 0.008


for v in ash.data.vertices:
    v.co.z += mound(v.co.x, v.co.y)

# grate: tines front to back, two cross bars, legs, upturned front
for i in range(8):
    x = -0.28 + i * 0.08
    bar(f'tine{i}', (x, 0.085, GRATE_Z), (x, 0.37, GRATE_Z), 0.0085, m_iron)
    bar(f'tip{i}', (x, 0.085, GRATE_Z), (x, 0.062, GRATE_Z + 0.085), 0.0085, m_iron)
    bpy.ops.mesh.primitive_uv_sphere_add(radius=0.0085, segments=12, ring_count=8, location=(x, 0.085, GRATE_Z))
    bpy.context.active_object.data.materials.append(m_iron); bpy.ops.object.shade_smooth()
bar('cross_f', (-0.30, 0.11, GRATE_Z - 0.016), (0.30, 0.11, GRATE_Z - 0.016), 0.009, m_iron)
bar('cross_b', (-0.30, 0.34, GRATE_Z - 0.016), (0.30, 0.34, GRATE_Z - 0.016), 0.009, m_iron)
for x in (-0.29, 0.29):
    for y in (0.11, 0.34):
        bar('leg', (x, y, 0.0), (x, y, GRATE_Z - 0.01), 0.010, m_iron)

# coals: lumps on the ash under and around the grate
coals = []
clouds = bpy.data.textures.new('lump', 'CLOUDS'); clouds.noise_scale = 0.6
for i in range(900):
    x = random.gauss(0, 0.14); y = 0.22 + random.gauss(0, 0.075)
    if abs(x) > 0.34 or not 0.04 < y < 0.41:
        continue
    r = random.uniform(0.005, 0.017) * (1.6 if random.random() < 0.08 else 1.0)
    # heaped: more than one layer in the middle
    lift = random.random() * 0.03 * math.exp(-((x / 0.2) ** 2 + ((y - 0.22) / 0.1) ** 2))
    bpy.ops.mesh.primitive_ico_sphere_add(subdivisions=1, radius=1.0, location=(x, y, mound(x, y) + 0.008 + r * 0.4 + lift))
    ob = bpy.context.active_object
    ob.name = f'coal{i}'
    ob.scale = (r * random.uniform(0.8, 1.9), r * random.uniform(0.7, 1.3), r * random.uniform(0.6, 1.0))
    ob.rotation_euler = (random.uniform(0, 6.3), random.uniform(0, 6.3), random.uniform(0, 6.3))
    for v in ob.data.vertices:              # broken, faceted lumps
        v.co *= random.uniform(0.7, 1.25)
    ob.data.materials.append(m_coal)
    coals.append(ob)

# stand-in logs: they only cast shadows (the real logs are drawn by the page)
m_proxy = bpy.data.materials.new('proxy'); m_proxy.use_nodes = True
m_proxy.node_tree.nodes['Principled BSDF'].inputs['Base Color'].default_value = (0.03, 0.025, 0.02, 1)
proxies = [
    bar('proxy0', (-0.25, 0.17, GRATE_Z + 0.055), (0.24, 0.15, GRATE_Z + 0.055), 0.045, m_proxy, 24),
    bar('proxy1', (-0.23, 0.29, GRATE_Z + 0.055), (0.26, 0.30, GRATE_Z + 0.055), 0.045, m_proxy, 24),
    bar('proxy2', (-0.21, 0.26, GRATE_Z + 0.135), (0.20, 0.19, GRATE_Z + 0.150), 0.040, m_proxy, 24),
]
for p in proxies:
    p.visible_camera = False

# ---------------------------------------------------------------- lights
lights = {}
for name, pos, rad, rgb in LIGHTS:
    ld = bpy.data.lights.new(name, 'POINT')
    ld.energy = 30.0; ld.color = rgb; ld.shadow_soft_size = rad
    ob = bpy.data.objects.new(name, ld); ob.location = pos
    col.objects.link(ob)
    lights[name] = ob
# the room: blue-hour window light from the left, a little warm bounce from behind the viewer
room = []
for name, pos, size, energy, rgb in (
        ('window', (-3.4, -2.6, 1.7), 1.6, 70.0, (0.50, 0.66, 1.0)),
        ('bounce', (1.5, -4.6, 2.2), 2.5, 22.0, (1.0, 0.84, 0.68))):
    ld = bpy.data.lights.new(name, 'AREA')
    ld.energy = energy; ld.color = rgb; ld.size = size
    ob = bpy.data.objects.new(name, ld); ob.location = pos
    ob.rotation_euler = (Vector((0, -0.3, 0.7)) - Vector(pos)).to_track_quat('-Z', 'Y').to_euler()
    col.objects.link(ob)
    room.append(ob)
world = bpy.data.worlds.new('w'); scene.world = world; world.use_nodes = True
world.node_tree.nodes['Background'].inputs['Color'].default_value = (0, 0, 0, 1)

# ---------------------------------------------------------------- camera
cd = bpy.data.cameras.new('cam')
cam = bpy.data.objects.new('cam', cd); col.objects.link(cam)
cam.location = CAM_POS
aim = Vector(CAM_AIM) - Vector(CAM_POS)
cam.rotation_euler = aim.to_track_quat('-Z', 'Y').to_euler()
dist0 = -CAM_POS[1]
cd.sensor_width = 36.0; cd.sensor_fit = 'HORIZONTAL'
cd.clip_start = 0.1; cd.clip_end = 30
cd.dof.use_dof = True; cd.dof.focus_distance = aim.length


def frame(key):
    cd.lens = 36.0 * dist0 / FRAMES[key]
    cd.shift_y = (CLOSE_Z - CAM_POS[2]) / FRAMES[key] if key == 'c' else 0.0
    cd.dof.aperture_fstop = cd.lens / 9.0        # the same 9 mm aperture for both, so the blur matches


frame('c')
scene.camera = cam

# ---------------------------------------------------------------- render settings
scene.render.engine = 'CYCLES'
try:
    prefs = bpy.context.preferences.addons['cycles'].preferences
    prefs.compute_device_type = 'METAL'
    prefs.get_devices()
    for d in prefs.devices:
        d.use = True
    scene.cycles.device = 'GPU'
except Exception as e:
    print('GPU setup failed, using CPU:', e)
scene.cycles.use_denoising = True
scene.cycles.max_bounces = 6
scene.cycles.sample_clamp_indirect = 8.0
scene.view_settings.view_transform = 'Raw'
scene.view_settings.look = 'None'
scene.render.film_transparent = False
try:
    scene.render.image_settings.media_type = 'IMAGE'
except Exception:
    pass
scene.render.image_settings.file_format = 'OPEN_EXR'
scene.render.image_settings.color_depth = '32'
scene.render.image_settings.exr_codec = 'ZIP'


def render(name, res, samples, keep_exr=False):
    scene.render.resolution_x = scene.render.resolution_y = res
    scene.render.resolution_percentage = 100
    scene.cycles.samples = samples
    path = os.path.join(OUT, name + '.exr')
    scene.render.filepath = path
    bpy.ops.render.render(write_still=True)
    img = bpy.data.images.load(path)
    a = np.empty(res * res * 4, dtype=np.float32)
    img.pixels.foreach_get(a)
    bpy.data.images.remove(img)
    a = a.reshape(res, res, 4)[::-1, :, :3]     # top row first
    np.save(os.path.join(OUT, name + '.npy'), a.astype(np.float16))
    if not keep_exr:
        os.remove(path)
    print(f'[bake] {name}: {res}px {samples}spp mean {a.mean():.4f} p99.9 {np.percentile(a, 99.9):.3f}', flush=True)


def only(names):
    for n, ob in lights.items():
        ob.hide_render = n not in names
    for ob in room:
        ob.hide_render = 'room' not in names


def with_materials(assign, fn):
    saved = []
    for ob in scene.objects:
        if ob.type != 'MESH':
            continue
        saved.append((ob, [s.material for s in ob.material_slots]))
        for s in ob.material_slots:
            s.material = assign(ob)
    fn()
    for ob, mats in saved:
        for s, m in zip(ob.material_slots, mats):
            s.material = m


def write_camera():
    bpy.context.view_layer.update()
    mw = cam.matrix_world
    info = {
        'cam_pos': list(mw.translation),
        'cam_to_world': [list(r) for r in mw],
        'tan_half': FRAMES['w'] / (2 * dist0), 'tan_half_close': FRAMES['c'] / (2 * dist0),
        'close_center': [0.5, 0.5 + (CAM_POS[2] - CLOSE_Z) / FRAMES['w']],
        'z_near': Z_NEAR, 'z_far': Z_FAR,
        'lights': [dict(name=n, pos=p, radius=r) for n, p, r, c in LIGHTS],
        'opening': dict(w=OPEN_W, h=OPEN_H, depth=DEPTH, back_w=BACK_W), 'grate_z': GRATE_Z,
    }
    json.dump(info, open(os.path.join(OUT, 'camera.json'), 'w'), indent=1)


write_camera()
ALL = [n for n, *_ in LIGHTS]
if MODE == 'preview':
    R = int(argv[1]) if len(argv) > 1 else 768
    for k in FRAMES:
        frame(k)
        only(ALL); render(f'preview_{k}_fire', R, 48)
        only(['room']); render(f'preview_{k}_room', R, 48)
elif MODE == 'all':
    FULL = int(argv[1]) if len(argv) > 1 else 3072
    HALF = FULL // 2
    for k in FRAMES:
        frame(k)
        only(ALL); render(f'{k}_base', FULL, 320)
        only(['room']); render(f'{k}_room', FULL, 256)
        for n in ALL:
            only([n]); render(f'{k}_pass_' + n, HALF if k == 'c' else HALF // 2, 160)
    # data passes for the close frame: no denoising, no depth of field blur for depth
    frame('c')
    scene.cycles.use_denoising = False
    only([])
    with_materials(lambda ob: m_coalmask if ob in coals else m_zero, lambda: render('coalmask', HALF, 24))
    cd.dof.use_dof = False
    for p in proxies:
        p.hide_render = True
    with_materials(lambda ob: m_depth, lambda: render('depth', HALF, 8))
print('[bake] done', flush=True)
