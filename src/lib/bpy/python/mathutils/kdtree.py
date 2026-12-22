"""mathutils.kdtree as Blender has it"""
import heapq
import math

from . import Vector


class KDTree:
    """Points to find the nearest of: insert them all, call balance(), then find"""

    __slots__ = ("_size", "_points", "_root", "_ready")

    def __init__(self, size):
        self._size = size
        self._points = []
        self._root = None
        self._ready = True

    def insert(self, co, index):
        if len(self._points) >= self._size:
            raise RuntimeError("KDTree.insert(): the tree is full: give KDTree() the number of points")
        co = Vector(co).to_3d()
        self._points.append((tuple(co), index))
        self._ready = False

    def balance(self):
        def build(items, axis):
            if not items:
                return None
            items.sort(key=lambda p: p[0][axis])
            m = len(items) // 2
            return (items[m], axis, build(items[:m], (axis + 1) % 3), build(items[m + 1:], (axis + 1) % 3))
        self._root = build(list(self._points), 0)
        self._ready = True

    def _near(self, co, n, limit, keep):
        """The n nearest within a distance, nearest first"""
        if not self._ready:
            raise RuntimeError("KDTree must be balanced before calling find()")
        co = tuple(Vector(co).to_3d())
        best = []  # a heap of the furthest first
        stack = [(self._root, 0.0)]
        while stack:
            node, gap = stack.pop()
            if node is None:
                continue
            reach = -best[0][0] if n is not None and len(best) == n else limit
            if gap > reach:
                continue
            (p, index), axis, low, high = node
            d = (p[0] - co[0]) ** 2 + (p[1] - co[1]) ** 2 + (p[2] - co[2]) ** 2
            if d <= limit and (keep is None or keep(index)):
                if n is None or len(best) < n:
                    heapq.heappush(best, (-d, -index, p))
                elif d < reach:
                    heapq.heapreplace(best, (-d, -index, p))
            side = co[axis] - p[axis]
            near, far = (low, high) if side < 0 else (high, low)
            stack.append((far, side * side))
            stack.append((near, 0.0))
        return [(Vector(p), -i, math.sqrt(-d)) for d, i, p in sorted(best, reverse=True)]

    def find(self, co, *, filter=None):
        found = self._near(co, 1, math.inf, filter)
        return found[0] if found else (None, None, None)

    def find_n(self, co, n):
        return self._near(co, n, math.inf, None)

    def find_range(self, co, radius):
        return self._near(co, None, radius * radius, None)
