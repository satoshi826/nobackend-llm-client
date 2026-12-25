"""How .blend files are packed: with zstd as Blender does, or with gzip as Blender before 3.0 did"""
from io import BytesIO


def pack(data):
    from compression import zstd

    return zstd.compress(data)


def unpack(data, most):
    """The bytes, or what is wrong with them. No more than one past most is unpacked"""
    import gzip
    import zlib
    from compression import zstd

    data = bytes(data)
    file = gzip.GzipFile(fileobj=BytesIO(data)) if data[:2] == b"\x1f\x8b" else zstd.ZstdFile(BytesIO(data))
    try:
        out = file.read(most + 1)
    except (OSError, EOFError, ValueError, zstd.ZstdError, zlib.error):
        return "it is packed, but not whole"
    return out if len(out) <= most else f"it holds more than {most // 2**20} MB unpacked"
