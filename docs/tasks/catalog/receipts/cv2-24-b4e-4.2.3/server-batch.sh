#!/bin/bash
# CV2-24 B4e server validation batch on the pinned renoda/blender:4.2.3 (read-only inputs, writes only under cloth-bake/).
cd "$HOME/catalog-gen/cv216-24b" || exit 1
for job in yorgan-nevresim:90 yorgan-nevresim:100 yorgan-nevresim:120 yorgan-nevresim:140 yorgan-nevresim:180 yatak-ortusu:90 yatak-ortusu:100 yatak-ortusu:120 yatak-ortusu:140 yatak-ortusu:160 yatak-ortusu:180; do
  leaf=${job%%:*}; m=${job##*:}; out=/work/cloth-bake/$leaf-$m
  echo "START $leaf $m $(date +%T)"
  docker run --rm --network none --user "$(id -u):$(id -g)" -e HOME=/tmp -v "$HOME/catalog-gen/cv216-24b:/work" renoda/blender:4.2.3 \
    env PYTHONHASHSEED=0 blender -b --factory-startup -t 1 -P /work/cloth_drape/gen_cloth_drape.py -- \
    --leaf "$leaf" --member "$m" --out "$out" --runs 2 --render-dir /work/cloth-bake/renders > "cloth-bake/$leaf-$m.log" 2>&1
  echo "END $leaf $m rc=$? $(python3 -c "import json;r=json.load(open('cloth-bake/$leaf-$m/report.json'));print('gatesOk',r['gatesOk'],'identical',r['identicalInProcess'])" 2>&1 | tail -1)"
done
echo BATCH_END
