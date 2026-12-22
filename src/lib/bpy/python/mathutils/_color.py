"""The methods of Color that scripts seldom use"""
import colorsys

from . import Color


class Methods:
    @property
    def hsv(self):
        return colorsys.rgb_to_hsv(*self._v)

    def from_scene_linear_to_srgb(self):
        return Color._new([max(c, 0.0) * 12.92 if c < 0.0031308 else 1.055 * c ** (1 / 2.4) - 0.055 for c in self._v])

    def from_srgb_to_scene_linear(self):
        return Color._new([max(c, 0.0) / 12.92 if c < 0.04045 else ((c + 0.055) / 1.055) ** 2.4 for c in self._v])

    def from_scene_linear_to_rec709_linear(self):
        return self.copy()

    # Blender's scene linear space is Rec. 709's
    from_rec709_linear_to_scene_linear = from_scene_linear_to_rec709_linear
