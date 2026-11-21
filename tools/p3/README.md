# tools/p3

`exterior_analysis.py` is the Mac analysis for the P3-1c exterior capture probe
(`docs/tasks/mobile/P3-1c-exterior-probe.md` §8). It reads a v3 multi-room run file. It prints the §13 metrics table and
can write a JSON report holding lengths, angles, residuals, counts and pass flags only, never per-point coordinates.
It uses the Python 3 standard library only.

Run it from outside the repository, with the run file and `--out` both outside the git work tree (the script refuses
paths inside it):

```
cd ~/p3-runs
python3 -I /path/to/repo/tools/p3/exterior_analysis.py run.json --out report.json \
  --baseline-m 7.5 --overhang-cm 120 --garden-cm 640,410 --reveal-cm 18 \
  --step-street-cm 15 --step-garden-cm 20 --carport-cm 260
```

If the glazed porch was not labelled `entrance` on the phone, pass its rooms[] index with `--porch-room N`.

Tests use synthetic data only: `python3 -I tools/p3/test_exterior_analysis.py -v`.

Run files are never committed: they hold the owner's home geometry.
