# Reordena los pesos de los dos modelos ONNX de fenshot para red.c y los guarda en float16 (vendor/libros/red.bin).
# Uso: python3 pesos.py chess-tiles-v2.onnx chess-tiles-print-v1.onnx salida.bin   (requiere onnx y numpy)
import sys, numpy as np, onnx
from onnx import numpy_helper
partes = []
for f in sys.argv[1:3]:
    w = {t.name: numpy_helper.to_array(t) for t in onnx.load(f).graph.initializer}
    for i in (1, 2, 3):
        partes += [w[f'net.conv{i}.weight'].transpose(2, 3, 1, 0), w[f'net.conv{i}.bias']]     # ky kx in out
    f1 = w['net.fc1.weight'].reshape(256, 64, 4, 4).transpose(2, 3, 1, 0).reshape(1024, 256)   # el aplanado original es canal-alto-ancho
    f2 = np.pad(w['net.fc2.weight'], ((0, 3), (0, 0))).T
    partes += [f1, w['net.fc1.bias'], f2, np.pad(w['net.fc2.bias'], (0, 3))]
np.concatenate([p.ravel() for p in partes]).astype('<f2').tofile(sys.argv[3])
