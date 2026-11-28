# Downloads the CC0 Poly Haven texture sets the hearth bake uses into bake/fire/tex/ (not committed).
#   python3 bake/fire/fetch.py
import json, os, urllib.request, concurrent.futures as cf

HERE = os.path.dirname(os.path.abspath(__file__))
DST = os.path.join(HERE, 'tex')
os.makedirs(DST, exist_ok=True)
SETS = ['medieval_red_brick', 'slate_floor', 'burned_ground_01', 'pine_bark', 'rusty_metal_04',
        'herringbone_parquet', 'beige_wall_001',
        # other fireplace styles (scene.py --style): stone, marble, modern
        'stacked_stone_wall', 'rough_wood', 'wood_floor_worn', 'marble_01', 'dark_brick_wall', 'grey_plaster',
        'brushed_concrete']
# furniture and props (glTF, 2k textures) for the living room
MODELS = ['ArmChair_01', 'side_table_01', 'potted_plant_02', 'wicker_basket_01', 'mantel_clock_01',
          'hanging_picture_frame_01', 'ceramic_vase_01', 'Ottoman_01']
MAPS = ['Diffuse', 'nor_gl', 'Rough', 'Displacement']
H = {'User-Agent': 'fire-bake/1.0'}


def get(url):
    return urllib.request.urlopen(urllib.request.Request(url, headers=H), timeout=120).read()


jobs = []
for a in SETS:
    files = json.loads(get(f'https://api.polyhaven.com/files/{a}'))
    for m in MAPS:
        r = files[m]['2k']
        fmt = 'jpg' if 'jpg' in r else next(iter(r))
        jobs.append((r[fmt]['url'], os.path.join(DST, f'{a}_{m}.{fmt}')))
for a in MODELS:
    g = json.loads(get(f'https://api.polyhaven.com/files/{a}')).get('gltf')
    if not g:
        print('no glTF for', a)
        continue
    g = (g.get('2k') or g[sorted(g)[0]])['gltf']
    root = os.path.join(HERE, 'models', a)
    jobs.append((g['url'], os.path.join(root, a + '.gltf')))
    for rel, f in g.get('include', {}).items():
        jobs.append((f['url'], os.path.join(root, rel)))


def dl(job):
    url, path = job
    os.makedirs(os.path.dirname(path), exist_ok=True)
    if not os.path.exists(path):
        open(path, 'wb').write(get(url))
    return path


with cf.ThreadPoolExecutor(8) as ex:
    for p in ex.map(dl, jobs):
        print(os.path.basename(p))
