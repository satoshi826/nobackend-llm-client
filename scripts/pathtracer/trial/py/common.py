import numpy as np, os
from PIL import Image
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))

def load(path, w=256, h=256):
    a = np.fromfile(path, dtype=np.float32)
    c = a.size // (w * h)
    return a.reshape(h, w, c)[..., :3].astype(np.float64)

def srgb(x):
    x = np.clip(x, 0, 1)
    return np.where(x <= 0.0031308, 12.92 * x, 1.055 * np.power(x, 1 / 2.4) - 0.055)

def save_png(img, path, exposure=1.0):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    Image.fromarray((srgb(img * exposure) * 255 + 0.5).astype(np.uint8)).save(path)

def relmse(x, ref, eps=1e-2):
    return float(np.mean((x - ref) ** 2 / (ref ** 2 + eps)))

def mape_mean(x, ref):
    return float(abs(x.mean() - ref.mean()) / ref.mean())
