# Tone-map a baked .npy for a quick look: python3 bake/fire/view.py name [exposure] -> bake/out/fire/name.png
import sys, numpy as np
from PIL import Image
n = sys.argv[1]; ex = float(sys.argv[2]) if len(sys.argv) > 2 else 1.0
a = np.load(f'bake/out/fire/{n}.npy').astype(np.float32) * ex
a = a / (1 + a)
Image.fromarray((np.clip(a, 0, 1) ** (1 / 2.2) * 255).astype(np.uint8)).save(f'bake/out/fire/{n}.png')
