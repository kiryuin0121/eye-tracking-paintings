"""比較画像の、壁の下部と床の明るさを測る（段階 5a の作り直し 2、床の比較用）。

使い方: python -I -X utf8 tools/review/measure_floor.py <画像> [<画像> ...]
奥の壁を正面から撮った構図（A: ?eye=0,-5,600&at=0,-15,0）を前提に、
画面の比率で決めた範囲（台座と絵を避けた、巾木のすぐ上の壁と、すぐ下の床）の平均を出す。
明るさは相対輝度 Y（線形）と、知覚の明るさ L*（CIE）の両方。
"""

import sys

import numpy as np
from PIL import Image

# (左, 上, 右, 下) を画面の比率で
WALL = (0.15, 0.72, 0.38, 0.82)
FLOOR = (0.15, 0.91, 0.38, 0.98)


def srgb_to_linear(c: np.ndarray) -> np.ndarray:
    return np.where(c <= 0.04045, c / 12.92, ((c + 0.055) / 1.055) ** 2.4)


def measure(image: np.ndarray, box: tuple[float, float, float, float]):
    h, w, _ = image.shape
    region = image[int(box[1] * h) : int(box[3] * h), int(box[0] * w) : int(box[2] * w)]
    lin = srgb_to_linear(region / 255)
    y = (lin @ np.array([0.2126, 0.7152, 0.0722])).mean()
    lstar = 116 * np.cbrt(y) - 16 if y > 0.008856 else 903.3 * y
    rgb = region.reshape(-1, 3).mean(0)
    return y, lstar, rgb


def main() -> None:
    for path in sys.argv[1:]:
        image = np.asarray(Image.open(path).convert("RGB"), dtype=np.float64)
        wy, wl, wrgb = measure(image, WALL)
        fy, fl, frgb = measure(image, FLOOR)
        print(
            f"{path}\n  壁 Y={wy:.4f} L*={wl:.1f} RGB={wrgb.round()}"
            f"\n  床 Y={fy:.4f} L*={fl:.1f} RGB={frgb.round()}"
            f"\n  床/壁 Y={fy / wy:.2f}  L* の差={fl - wl:+.1f}"
        )


if __name__ == "__main__":
    main()
