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
        def build(items):
            """A node: its point's place and index, the axis its points are parted along, and the parts below and above it"""
            if not items:
                return None
            spread = [max(c) - min(c) for c in zip(*(p for p, _ in items))]
            axis = spread.index(max(spread))
            items.sort(key=lambda p: p[0][axis])
            m = len(items) // 2
            (x, y, z), index = items[m]
            return (x, y, z, index, axis, build(items[:m]), build(items[m + 1:]))
        self._root = build(list(self._points))
        self._ready = True

    def _near(self, co, n, limit, keep):
        """The n nearest at most this far (squared), nearest first"""
        if not self._ready:
            raise RuntimeError("KDTree must be balanced before calling find()")
        co = x, y, z = tuple(Vector(co).to_3d())
        best = []  # a heap of the furthest first
        # What is as far as this is too far
        reach = math.nextafter(limit, math.inf)
        stack = [(self._root, 0.0)]
        while stack:
            node, gap = stack.pop()
            if gap >= reach:
                continue
            while node is not None:
                px, py, pz, index, axis, low, high = node
                d = (px - x) ** 2 + (py - y) ** 2 + (pz - z) ** 2
                if d < reach and (keep is None or keep(index)):
                    if len(best) == n:
                        heapq.heapreplace(best, (-d, -index, (px, py, pz)))
                    else:
                        heapq.heappush(best, (-d, -index, (px, py, pz)))
                    if len(best) == n:
                        reach = -best[0][0]
                side = co[axis] - node[axis]
                node, far = (low, high) if side < 0 else (high, low)
                if far is not None and side * side < reach:
                    stack.append((far, side * side))
        return [(Vector(p), -i, math.sqrt(-d)) for d, i, p in sorted(best, reverse=True)]

    def find(self, co, *, filter=None):
        found = self._near(co, 1, math.inf, filter)
        return found[0] if found else (None, None, None)

    def find_n(self, co, n):
        return self._near(co, n, math.inf, None)

    def find_range(self, co, radius):
        return self._near(co, None, radius * radius, None)
