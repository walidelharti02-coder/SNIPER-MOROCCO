"""Offline LOD for heavy CC0 props: vertex-clustering decimation of a glTF's
single-buffer meshes. Writes <id>/lod.gltf + lod.bin (textures shared).
Distant scope props don't need 30-50k vertices.
    python3 scripts/decimate-models.py"""
import json, struct, numpy as np, os

COMP = {5126: ("f", 4), 5125: ("I", 4), 5123: ("H", 2), 5121: ("B", 1)}
NCOMP = {"SCALAR": 1, "VEC2": 2, "VEC3": 3, "VEC4": 4}

def read(g, buf, acc_i):
    a = g["accessors"][acc_i]
    bv = g["bufferViews"][a["bufferView"]]
    fmt, size = COMP[a["componentType"]]
    n = NCOMP[a["type"]]
    off = bv.get("byteOffset", 0) + a.get("byteOffset", 0)
    stride = bv.get("byteStride", size * n)
    dt = np.dtype("<" + fmt)
    if stride == size * n:
        out = np.frombuffer(buf, dtype=dt, count=a["count"] * n, offset=off).reshape(-1, n)
    else:
        rows = [np.frombuffer(buf, dtype=dt, count=n, offset=off + i * stride) for i in range(a["count"])]
        out = np.array(rows)
    return out.astype(np.float64 if fmt == "f" else np.int64)

def decimate(pos, nor, uv, idx, cells):
    lo, hi = pos.min(0), pos.max(0)
    cell = (hi - lo).max() / cells
    key = np.floor((pos - lo) / cell).astype(np.int64)
    # keep UV islands apart: include a coarse uv bucket in the cluster key
    uvk = np.floor(uv * 8).astype(np.int64)
    k = key[:, 0] * 73856093 ^ key[:, 1] * 19349663 ^ key[:, 2] * 83492791 ^ uvk[:, 0] * 2654435761 ^ uvk[:, 1] * 97531
    _, cl, counts = np.unique(k, return_inverse=True, return_counts=True)
    m = counts.size
    P = np.zeros((m, 3)); N = np.zeros((m, 3)); U = np.zeros((m, 2))
    np.add.at(P, cl, pos); np.add.at(N, cl, nor); np.add.at(U, cl, uv)
    P /= counts[:, None]; U /= counts[:, None]
    N /= np.maximum(np.linalg.norm(N, axis=1, keepdims=True), 1e-9)
    tri = cl[idx.reshape(-1, 3)]
    good = (tri[:, 0] != tri[:, 1]) & (tri[:, 1] != tri[:, 2]) & (tri[:, 0] != tri[:, 2])
    return P, N, U, tri[good]

def run(model, cells):
    d = f"public/assets/models/{model}"
    g = json.load(open(f"{d}/{model}.gltf"))
    buf = open(f"{d}/{g['buffers'][0]['uri']}", "rb").read()
    blob = bytearray(); views = []; accs = []
    def push(arr, fmt, typ, ctype, target):
        nonlocal blob
        while len(blob) % 4: blob += b"\0"
        data = arr.astype(fmt).tobytes()
        views.append({"buffer": 0, "byteOffset": len(blob), "byteLength": len(data), "target": target})
        blob += data
        acc = {"bufferView": len(views) - 1, "componentType": ctype, "count": int(arr.shape[0]), "type": typ}
        if typ == "VEC3" and fmt == "<f4":
            acc["min"] = arr.min(0).tolist(); acc["max"] = arr.max(0).tolist()
        accs.append(acc)
        return len(accs) - 1
    total = 0
    for mesh in g["meshes"]:
        for p in mesh["primitives"]:
            a = p["attributes"]
            pos = read(g, buf, a["POSITION"]); nor = read(g, buf, a["NORMAL"]); uv = read(g, buf, a["TEXCOORD_0"])
            idx = read(g, buf, p["indices"]).reshape(-1)
            P, N, U, T = decimate(pos, nor, uv, idx, cells)
            total += len(P)
            p["attributes"] = {
                "POSITION": push(P, "<f4", "VEC3", 5126, 34962),
                "NORMAL": push(N, "<f4", "VEC3", 5126, 34962),
                "TEXCOORD_0": push(U, "<f4", "VEC2", 5126, 34962),
            }
            p["indices"] = push(T.reshape(-1, 1), "<u4", "SCALAR", 5125, 34963)
    g["accessors"] = accs; g["bufferViews"] = views
    g["buffers"] = [{"uri": "lod.bin", "byteLength": len(blob)}]
    open(f"{d}/lod.bin", "wb").write(blob)
    json.dump(g, open(f"{d}/lod.gltf", "w"))
    print(model, "->", total, "verts", len(blob) // 1024, "KB")

import sys
JOBS = [("namaqualand_boulder_02", 10), ("concrete_road_barrier", 14), ("wooden_military_crate", 40), ("portable_searchlight", 48), ("barrel_03", 64),
        ("rock_face_01", 110), ("boulder_01", 44), ("shrub_04", 13)]
only = sys.argv[1:]
for model, cells in JOBS:
    if not only or model in only:
        run(model, cells)
