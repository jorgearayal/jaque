#!/bin/sh
# Requiere: pip install ziglang
cd "$(dirname "$0")" && python3 -m ziglang cc --target=wasm32-freestanding -msimd128 -O3 -ffast-math -nostdlib -Wl,--no-entry -Wl,--strip-all red.c -o ../../vendor/libros/red.wasm
