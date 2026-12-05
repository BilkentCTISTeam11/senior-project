#!/bin/bash
# runs one pipeline job: name [key=value]
cd ~/work/oc-spike
name=$1; shift; args=()
for kv in "$@"; do args+=(--set "$kv"); done
OMP_NUM_THREADS=1 OPENBLAS_NUM_THREADS=1 ./venv/bin/python -I scripts/pipeline.py --cap "$(cat out/.cap)" --rec "$(cat out/.rec)" --out out/sw_$name "${args[@]}" > out/sw_$name.log 2>&1
