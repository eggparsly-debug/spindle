#!/usr/bin/env bash
# Build CDP8 to WebAssembly for Spindle.
#   1. install emsdk (https://emscripten.org/docs/getting_started/downloads.html) and `source emsdk_env.sh`
#   2. git clone https://github.com/ComposersDesktop/CDP8.git
#   3. ./build-cdp-wasm.sh path/to/CDP8            (builds every program, ~4 min on 2 cores)
#   4. node package-cdp.js path/to/CDP8/NewRelease ../spindle/cdp [families...]
# Each CDP program family (distort, modify, blur…) becomes one self-contained JS file with the
# wasm embedded, so it runs offline from a local folder and inside a Web Worker.
set -euo pipefail
CDP="${1:?usage: build-cdp-wasm.sh path/to/CDP8}"
HERE="$(cd "$(dirname "$0")" && pwd)"
python3 "$HERE/patch-cdp8.py" "$CDP"
LDF="-sMODULARIZE=1 -sEXPORT_NAME=CDPModule -sINVOKE_RUN=0 -sEXPORTED_RUNTIME_METHODS=FS,callMain \
 -sALLOW_MEMORY_GROWTH=1 -sSINGLE_FILE=1 -sENVIRONMENT=web,worker,node -sFORCE_FILESYSTEM=1 \
 -sSTACK_SIZE=4MB -sEXIT_RUNTIME=1"
mkdir -p "$CDP/build-wasm" && cd "$CDP/build-wasm"
emcmake cmake .. -DCMAKE_BUILD_TYPE=Release -DCMAKE_EXE_LINKER_FLAGS="$LDF" -DCMAKE_C_FLAGS="-Wno-everything -fcommon -Dunix"
# -k: keep going. Only the external portsf library fails (multichannel extras); everything else builds.
make -k -j"$(nproc)" || true
ls "$CDP/NewRelease" | wc -l
