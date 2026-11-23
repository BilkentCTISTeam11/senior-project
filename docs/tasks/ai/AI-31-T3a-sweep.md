# AI-31 T3a D1 sweep (dining.servingPath vs centring)

Run 2026-11-23 before the fully-chaired fallback fix (rows with "no route" for 6-8 chair tables are out of date; the conclusion is unchanged).
Reading: in a 3.6x4.2 m room the edge-to-source walk is <= ~1.7 m everywhere, so at a 1.5 m free allowance the rule is 0 on the centring plateau and acts as a guard (far end, wrong side, blocked). No weight moves the optimum; the nearest allowed position toward the door is a 0.25-0.4 m shift. Owner decision D1 pending.

```
Room 3.6 x 4.2 m, centring zone (1.75, 2.13); table 1.6 x 0.9 long side along z; step 0.25 m; swing = door arc x1.056 overlap (4 pts in the generator).

case 1: door centred on the short wall z=0; 4 chairs (2+2); table centre x = 1.8, source (1.80, 0.30)
     z   dist  width  cross  serving  centring     sum  swing  sum+swing
  1.00  -1.00   0.00      0     9.00      1.75   10.75      4      14.75
  1.25  -1.00   0.00      0     9.00      1.25   10.25      4      14.25
  1.50   0.00   0.70      0     0.00      0.75    0.75      4       4.75
  1.75   0.20   0.90      0     0.00      0.26    0.26      0       0.26
  2.00   0.44   0.90      0     0.00      0.00    0.00      0       0.00
  2.25   0.70   0.90      0     0.00      0.00    0.00      0       0.00
  2.50   0.94   0.90      0     0.00      0.26    0.26      0       0.26
  2.75   1.20   0.90      0     0.00      0.75    0.75      0       0.75
  3.00   1.44   0.90      0     0.00      1.25    1.25      0       1.25
  3.25   1.70   0.90      0     0.40      1.75    2.15      0       2.15
  centring only: z = 2 (dist 0.44)
  weight 1: optimum z = 2 (shift 0 m, dist 0.44, swing 0); with the door-swing term: z = 2 (swing 0)
  weight 1.5: optimum z = 2 (shift 0 m, dist 0.44, swing 0); with the door-swing term: z = 2 (swing 0)
  weight 2: optimum z = 2 (shift 0 m, dist 0.44, swing 0); with the door-swing term: z = 2 (swing 0)
  weight 3: optimum z = 2 (shift 0 m, dist 0.44, swing 0); with the door-swing term: z = 2 (swing 0)
  sensitivity: free distance t (cost = 2 * (d - t), cap 6, +9 no route) x weight, door-swing term included; optimum (x, z) and its distance to the zone centre
    t=1.5: w1: (1.8, 2) d=0.44 shift 0.13 | w2: (1.8, 2) d=0.44 shift 0.13 | w3: (1.8, 2) d=0.44 shift 0.13
    t=1: w1: (1.8, 2) d=0.44 shift 0.13 | w2: (1.8, 2) d=0.44 shift 0.13 | w3: (1.8, 2) d=0.44 shift 0.13
    t=0.75: w1: (1.8, 2) d=0.44 shift 0.13 | w2: (1.8, 2) d=0.44 shift 0.13 | w3: (1.8, 2) d=0.44 shift 0.13
    t=0.5: w1: (1.8, 2) d=0.44 shift 0.13 | w2: (1.8, 2) d=0.44 shift 0.13 | w3: (1.8, 2) d=0.44 shift 0.13
    t=0.25: w1: (1.8, 1.75) d=0.2 shift 0.38 | w2: (1.8, 1.75) d=0.2 shift 0.38 | w3: (1.8, 1.75) d=0.2 shift 0.38

case 1: door centred on the short wall z=0; 5 chairs (2+2+1 far end); table centre x = 1.8, source (1.80, 0.30)
     z   dist  width  cross  serving  centring     sum  swing  sum+swing
  1.00  -1.00   0.00      0     9.00      1.75   10.75      4      14.75
  1.25  -1.00   0.00      0     9.00      1.25   10.25      4      14.25
  1.50   0.00   0.70      0     0.00      0.75    0.75      4       4.75
  1.75   0.20   0.90      0     0.00      0.26    0.26      0       0.26
  2.00   0.44   0.90      0     0.00      0.00    0.00      0       0.00
  centring only: z = 2 (dist 0.44)
  weight 1: optimum z = 2 (shift 0 m, dist 0.44, swing 0); with the door-swing term: z = 2 (swing 0)
  weight 1.5: optimum z = 2 (shift 0 m, dist 0.44, swing 0); with the door-swing term: z = 2 (swing 0)
  weight 2: optimum z = 2 (shift 0 m, dist 0.44, swing 0); with the door-swing term: z = 2 (swing 0)
  weight 3: optimum z = 2 (shift 0 m, dist 0.44, swing 0); with the door-swing term: z = 2 (swing 0)
  sensitivity: free distance t (cost = 2 * (d - t), cap 6, +9 no route) x weight, door-swing term included; optimum (x, z) and its distance to the zone centre
    t=1.5: w1: (1.8, 2) d=0.44 shift 0.13 | w2: (1.8, 2) d=0.44 shift 0.13 | w3: (1.8, 2) d=0.44 shift 0.13
    t=1: w1: (1.8, 2) d=0.44 shift 0.13 | w2: (1.8, 2) d=0.44 shift 0.13 | w3: (1.8, 2) d=0.44 shift 0.13
    t=0.75: w1: (1.8, 2) d=0.44 shift 0.13 | w2: (1.8, 2) d=0.44 shift 0.13 | w3: (1.8, 2) d=0.44 shift 0.13
    t=0.5: w1: (1.8, 2) d=0.44 shift 0.13 | w2: (1.8, 2) d=0.44 shift 0.13 | w3: (1.8, 2) d=0.44 shift 0.13
    t=0.25: w1: (1.8, 1.75) d=0.2 shift 0.38 | w2: (1.8, 1.75) d=0.2 shift 0.38 | w3: (1.8, 1.75) d=0.2 shift 0.38

case 1: door centred on the short wall z=0; 6 chairs (3+3); table centre x = 1.8, source (1.80, 0.30)
     z   dist  width  cross  serving  centring     sum  swing  sum+swing
  1.00  -1.00   0.00      0     9.00      1.75   10.75      4      14.75
  1.25  -1.00   0.00      0     9.00      1.25   10.25      4      14.25
  1.50   0.00   0.70      0     0.00      0.75    0.75      4       4.75
  1.75   0.20   0.90      0     0.00      0.26    0.26      0       0.26
  2.00   0.44   0.90      0     0.00      0.00    0.00      0       0.00
  2.25   0.70   0.90      0     0.00      0.00    0.00      0       0.00
  2.50   0.94   0.90      0     0.00      0.26    0.26      0       0.26
  2.75   1.20   0.90      0     0.00      0.75    0.75      0       0.75
  3.00   1.44   0.90      0     0.00      1.25    1.25      0       1.25
  3.25   1.70   0.90      0     0.40      1.75    2.15      0       2.15
  centring only: z = 2 (dist 0.44)
  weight 1: optimum z = 2 (shift 0 m, dist 0.44, swing 0); with the door-swing term: z = 2 (swing 0)
  weight 1.5: optimum z = 2 (shift 0 m, dist 0.44, swing 0); with the door-swing term: z = 2 (swing 0)
  weight 2: optimum z = 2 (shift 0 m, dist 0.44, swing 0); with the door-swing term: z = 2 (swing 0)
  weight 3: optimum z = 2 (shift 0 m, dist 0.44, swing 0); with the door-swing term: z = 2 (swing 0)
  sensitivity: free distance t (cost = 2 * (d - t), cap 6, +9 no route) x weight, door-swing term included; optimum (x, z) and its distance to the zone centre
    t=1.5: w1: (1.8, 2) d=0.44 shift 0.13 | w2: (1.8, 2) d=0.44 shift 0.13 | w3: (1.8, 2) d=0.44 shift 0.13
    t=1: w1: (1.8, 2) d=0.44 shift 0.13 | w2: (1.8, 2) d=0.44 shift 0.13 | w3: (1.8, 2) d=0.44 shift 0.13
    t=0.75: w1: (1.8, 2) d=0.44 shift 0.13 | w2: (1.8, 2) d=0.44 shift 0.13 | w3: (1.8, 2) d=0.44 shift 0.13
    t=0.5: w1: (1.8, 2) d=0.44 shift 0.13 | w2: (1.8, 2) d=0.44 shift 0.13 | w3: (1.8, 2) d=0.44 shift 0.13
    t=0.25: w1: (1.8, 1.75) d=0.2 shift 0.38 | w2: (1.8, 1.75) d=0.2 shift 0.38 | w3: (1.8, 1.75) d=0.2 shift 0.38

case 2: door on the long wall x=3.6 near the corner z=0; 4 chairs (2+2); long side along z; source (3.30, 0.75)
  servingDistanceM (rows z, columns x = 0.5 0.75 1 1.25 1.5 1.75 2 2.25 2.5 2.75 3)
   0.50      .     .     .     .     .     .     .     .     .     .     .
   0.75      .     .     .     .     .     .     .     .     .     .     .
   1.00      .     .     .     .     .  1.84     .     .     .     .     .
   1.25      .     .     .     .     .  2.14     .     .     .     .     .
   1.50      .     .     .     .     .  0.84     .     .     .     .     .
   1.75      .     .     .     .     .  0.70     .     .     .     .     .
   2.00      .     .     .     .     .  0.78     .     .     .     .     .
   2.25      .     .     .     .     .  0.91     .     .     .     .     .
   2.50      .     .     .     .     .  0.99     .     .     .     .     .
   2.75      .     .     .     .     .  1.23     .     .     .     .     .
   3.00      .     .     .     .     .  1.43     .     .     .     .     .
   3.25      .     .     .     .     .  1.67     .     .     .     .     .
   3.50      .     .     .     .     .     .     .     .     .     .     .
  serving cost (rows z, columns x = 0.5 0.75 1 1.25 1.5 1.75 2 2.25 2.5 2.75 3)
   0.50      .     .     .     .     .     .     .     .     .     .     .
   0.75      .     .     .     .     .     .     .     .     .     .     .
   1.00      .     .     .     .     .  0.68     .     .     .     .     .
   1.25      .     .     .     .     .  1.28     .     .     .     .     .
   1.50      .     .     .     .     .  0.00     .     .     .     .     .
   1.75      .     .     .     .     .  0.00     .     .     .     .     .
   2.00      .     .     .     .     .  0.00     .     .     .     .     .
   2.25      .     .     .     .     .  0.00     .     .     .     .     .
   2.50      .     .     .     .     .  0.00     .     .     .     .     .
   2.75      .     .     .     .     .  0.00     .     .     .     .     .
   3.00      .     .     .     .     .  0.00     .     .     .     .     .
   3.25      .     .     .     .     .  0.35     .     .     .     .     .
   3.50      .     .     .     .     .     .     .     .     .     .     .
  centring + serving (rows z, columns x = 0.5 0.75 1 1.25 1.5 1.75 2 2.25 2.5 2.75 3)
   0.50      .     .     .     .     .     .     .     .     .     .     .
   0.75      .     .     .     .     .     .     .     .     .     .     .
   1.00      .     .     .     .     .  2.43     .     .     .     .     .
   1.25      .     .     .     .     .  2.53     .     .     .     .     .
   1.50      .     .     .     .     .  0.75     .     .     .     .     .
   1.75      .     .     .     .     .  0.25     .     .     .     .     .
   2.00      .     .     .     .     .  0.00     .     .     .     .     .
   2.25      .     .     .     .     .  0.00     .     .     .     .     .
   2.50      .     .     .     .     .  0.25     .     .     .     .     .
   2.75      .     .     .     .     .  0.75     .     .     .     .     .
   3.00      .     .     .     .     .  1.25     .     .     .     .     .
   3.25      .     .     .     .     .  2.10     .     .     .     .     .
   3.50      .     .     .     .     .     .     .     .     .     .     .
  centring only: (1.75, 2) dist 0.78 swing 0
  sensitivity: free distance t (cost = 2 * (d - t), cap 6, +9 no route) x weight, door-swing term included; optimum (x, z) and its distance to the zone centre
    t=1.5: w1: (1.75, 2) d=0.78 shift 0.13 | w2: (1.75, 2) d=0.78 shift 0.13 | w3: (1.75, 2) d=0.78 shift 0.13
    t=1: w1: (1.75, 2) d=0.78 shift 0.13 | w2: (1.75, 2) d=0.78 shift 0.13 | w3: (1.75, 2) d=0.78 shift 0.13
    t=0.75: w1: (1.75, 2) d=0.78 shift 0.13 | w2: (1.75, 2) d=0.78 shift 0.13 | w3: (1.75, 2) d=0.78 shift 0.13
    t=0.5: w1: (1.75, 2) d=0.78 shift 0.13 | w2: (1.75, 1.75) d=0.7 shift 0.38 | w3: (1.75, 1.75) d=0.7 shift 0.38
    t=0.25: w1: (1.75, 2) d=0.78 shift 0.13 | w2: (1.75, 1.75) d=0.7 shift 0.38 | w3: (1.75, 1.75) d=0.7 shift 0.38
  weight 1: optimum (1.75, 2) shift 0 m, dist 0.78, swing 0; with swing term (1.75, 2) swing 0
  weight 1.5: optimum (1.75, 2) shift 0 m, dist 0.78, swing 0; with swing term (1.75, 2) swing 0
  weight 2: optimum (1.75, 2) shift 0 m, dist 0.78, swing 0; with swing term (1.75, 2) swing 0
  weight 3: optimum (1.75, 2) shift 0 m, dist 0.78, swing 0; with swing term (1.75, 2) swing 0

case 2: door on the long wall x=3.6 near the corner z=0; 4 chairs (2+2); long side along x (axis cost 0.5 in the centring column); source (3.30, 0.75)
  servingDistanceM (rows z, columns x = 0.5 0.75 1 1.25 1.5 1.75 2 2.25 2.5 2.75 3)
   0.50      .     .     .     .     .     .     .     .     .     .     .
   0.75      .     .     .     .     .     .     .     .     .     .     .
   1.00      .     .     .     .     .     .     .     .     .     .     .
   1.25      .     .     .     .     .     .     .     .     .     .     .
   1.50      .     .     .     .     .     .     .     .     .     .     .
   1.75      .     .  1.22  0.97  0.72  0.52  0.28  0.20  2.30  2.10     .
   2.00      .     .  1.33  1.05  0.85  0.67  0.52  0.40  2.20  2.00     .
   2.25      .     .  1.43  1.23  0.99  0.91  0.78  0.70  2.34  2.14     .
   2.50      .     .  1.56  1.37  1.23  1.11  1.02  0.90  2.37  2.17     .
   2.75      .     .     .     .     .     .     .     .     .     .     .
   3.00      .     .     .     .     .     .     .     .     .     .     .
   3.25      .     .     .     .     .     .     .     .     .     .     .
   3.50      .     .     .     .     .     .     .     .     .     .     .
  serving cost (rows z, columns x = 0.5 0.75 1 1.25 1.5 1.75 2 2.25 2.5 2.75 3)
   0.50      .     .     .     .     .     .     .     .     .     .     .
   0.75      .     .     .     .     .     .     .     .     .     .     .
   1.00      .     .     .     .     .     .     .     .     .     .     .
   1.25      .     .     .     .     .     .     .     .     .     .     .
   1.50      .     .     .     .     .     .     .     .     .     .     .
   1.75      .     .  0.00  0.00  0.00  0.00  0.00  0.00  1.60  1.20     .
   2.00      .     .  0.00  0.00  0.00  0.00  0.00  0.00  1.40  1.00     .
   2.25      .     .  0.00  0.00  0.00  0.00  0.00  0.00  1.68  1.28     .
   2.50      .     .  0.11  0.00  0.00  0.00  0.00  0.00  1.73  1.33     .
   2.75      .     .     .     .     .     .     .     .     .     .     .
   3.00      .     .     .     .     .     .     .     .     .     .     .
   3.25      .     .     .     .     .     .     .     .     .     .     .
   3.50      .     .     .     .     .     .     .     .     .     .     .
  centring + serving (rows z, columns x = 0.5 0.75 1 1.25 1.5 1.75 2 2.25 2.5 2.75 3)
   0.50      .     .     .     .     .     .     .     .     .     .     .
   0.75      .     .     .     .     .     .     .     .     .     .     .
   1.00      .     .     .     .     .     .     .     .     .     .     .
   1.25      .     .     .     .     .     .     .     .     .     .     .
   1.50      .     .     .     .     .     .     .     .     .     .     .
   1.75      .     .  1.68  1.25  0.90  0.75  0.90  1.25  3.28  3.34     .
   2.00      .     .  1.52  1.03  0.56  0.50  0.56  1.03  2.92  3.02     .
   2.25      .     .  1.52  1.03  0.56  0.50  0.56  1.03  3.20  3.30     .
   2.50      .     .  1.79  1.25  0.90  0.75  0.90  1.25  3.41  3.47     .
   2.75      .     .     .     .     .     .     .     .     .     .     .
   3.00      .     .     .     .     .     .     .     .     .     .     .
   3.25      .     .     .     .     .     .     .     .     .     .     .
   3.50      .     .     .     .     .     .     .     .     .     .     .
  centring only: (1.75, 2) dist 0.67 swing 0
  sensitivity: free distance t (cost = 2 * (d - t), cap 6, +9 no route) x weight, door-swing term included; optimum (x, z) and its distance to the zone centre
    t=1.5: w1: (1.75, 2) d=0.67 shift 0.13 | w2: (1.75, 2) d=0.67 shift 0.13 | w3: (1.75, 2) d=0.67 shift 0.13
    t=1: w1: (1.75, 2) d=0.67 shift 0.13 | w2: (1.75, 2) d=0.67 shift 0.13 | w3: (1.75, 2) d=0.67 shift 0.13
    t=0.75: w1: (1.75, 2) d=0.67 shift 0.13 | w2: (1.75, 2) d=0.67 shift 0.13 | w3: (1.75, 2) d=0.67 shift 0.13
    t=0.5: w1: (2, 2) d=0.52 shift 0.28 | w2: (2, 2) d=0.52 shift 0.28 | w3: (2, 2) d=0.52 shift 0.28
    t=0.25: w1: (2, 1.75) d=0.28 shift 0.45 | w2: (2, 1.75) d=0.28 shift 0.45 | w3: (2, 1.75) d=0.28 shift 0.45
  weight 1: optimum (1.75, 2) shift 0 m, dist 0.67, swing 0; with swing term (1.75, 2) swing 0
  weight 1.5: optimum (1.75, 2) shift 0 m, dist 0.67, swing 0; with swing term (1.75, 2) swing 0
  weight 2: optimum (1.75, 2) shift 0 m, dist 0.67, swing 0; with swing term (1.75, 2) swing 0
  weight 3: optimum (1.75, 2) shift 0 m, dist 0.67, swing 0; with swing term (1.75, 2) swing 0

case 2: door on the long wall x=3.6 near the corner z=0; 5 chairs (2+2+1 far end); long side along z; source (3.30, 0.75)
  servingDistanceM (rows z, columns x = 0.5 0.75 1 1.25 1.5 1.75 2 2.25 2.5 2.75 3)
   0.50      .     .     .     .     .     .     .     .     .     .     .
   0.75      .     .     .     .     .     .     .     .     .     .     .
   1.00      .     .     .     .     . -1.00     .     .     .     .     .
   1.25      .     .     .     .     . -1.00     .     .     .     .     .
   1.50      .     .     .     .     .  0.84     .     .     .     .     .
   1.75      .     .     .     .     .  0.70     .     .     .     .     .
   2.00      .     .     .     .     .  0.78     .     .     .     .     .
   2.25      .     .     .     .     .     .     .     .     .     .     .
   2.50      .     .     .     .     .     .     .     .     .     .     .
   2.75      .     .     .     .     .     .     .     .     .     .     .
   3.00      .     .     .     .     .     .     .     .     .     .     .
   3.25      .     .     .     .     .     .     .     .     .     .     .
   3.50      .     .     .     .     .     .     .     .     .     .     .
  serving cost (rows z, columns x = 0.5 0.75 1 1.25 1.5 1.75 2 2.25 2.5 2.75 3)
   0.50      .     .     .     .     .     .     .     .     .     .     .
   0.75      .     .     .     .     .     .     .     .     .     .     .
   1.00      .     .     .     .     .  9.00     .     .     .     .     .
   1.25      .     .     .     .     .  9.00     .     .     .     .     .
   1.50      .     .     .     .     .  0.00     .     .     .     .     .
   1.75      .     .     .     .     .  0.00     .     .     .     .     .
   2.00      .     .     .     .     .  0.00     .     .     .     .     .
   2.25      .     .     .     .     .     .     .     .     .     .     .
   2.50      .     .     .     .     .     .     .     .     .     .     .
   2.75      .     .     .     .     .     .     .     .     .     .     .
   3.00      .     .     .     .     .     .     .     .     .     .     .
   3.25      .     .     .     .     .     .     .     .     .     .     .
   3.50      .     .     .     .     .     .     .     .     .     .     .
  centring + serving (rows z, columns x = 0.5 0.75 1 1.25 1.5 1.75 2 2.25 2.5 2.75 3)
   0.50      .     .     .     .     .     .     .     .     .     .     .
   0.75      .     .     .     .     .     .     .     .     .     .     .
   1.00      .     .     .     .     . 10.75     .     .     .     .     .
   1.25      .     .     .     .     . 10.25     .     .     .     .     .
   1.50      .     .     .     .     .  0.75     .     .     .     .     .
   1.75      .     .     .     .     .  0.25     .     .     .     .     .
   2.00      .     .     .     .     .  0.00     .     .     .     .     .
   2.25      .     .     .     .     .     .     .     .     .     .     .
   2.50      .     .     .     .     .     .     .     .     .     .     .
   2.75      .     .     .     .     .     .     .     .     .     .     .
   3.00      .     .     .     .     .     .     .     .     .     .     .
   3.25      .     .     .     .     .     .     .     .     .     .     .
   3.50      .     .     .     .     .     .     .     .     .     .     .
  centring only: (1.75, 2) dist 0.78 swing 0
  sensitivity: free distance t (cost = 2 * (d - t), cap 6, +9 no route) x weight, door-swing term included; optimum (x, z) and its distance to the zone centre
    t=1.5: w1: (1.75, 2) d=0.78 shift 0.13 | w2: (1.75, 2) d=0.78 shift 0.13 | w3: (1.75, 2) d=0.78 shift 0.13
    t=1: w1: (1.75, 2) d=0.78 shift 0.13 | w2: (1.75, 2) d=0.78 shift 0.13 | w3: (1.75, 2) d=0.78 shift 0.13
    t=0.75: w1: (1.75, 2) d=0.78 shift 0.13 | w2: (1.75, 2) d=0.78 shift 0.13 | w3: (1.75, 2) d=0.78 shift 0.13
    t=0.5: w1: (1.75, 2) d=0.78 shift 0.13 | w2: (1.75, 1.75) d=0.7 shift 0.38 | w3: (1.75, 1.75) d=0.7 shift 0.38
    t=0.25: w1: (1.75, 2) d=0.78 shift 0.13 | w2: (1.75, 1.75) d=0.7 shift 0.38 | w3: (1.75, 1.75) d=0.7 shift 0.38
  weight 1: optimum (1.75, 2) shift 0 m, dist 0.78, swing 0; with swing term (1.75, 2) swing 0
  weight 1.5: optimum (1.75, 2) shift 0 m, dist 0.78, swing 0; with swing term (1.75, 2) swing 0
  weight 2: optimum (1.75, 2) shift 0 m, dist 0.78, swing 0; with swing term (1.75, 2) swing 0
  weight 3: optimum (1.75, 2) shift 0 m, dist 0.78, swing 0; with swing term (1.75, 2) swing 0

case 2: door on the long wall x=3.6 near the corner z=0; 5 chairs (2+2+1 far end); long side along x (axis cost 0.5 in the centring column); source (3.30, 0.75)
  servingDistanceM (rows z, columns x = 0.5 0.75 1 1.25 1.5 1.75 2 2.25 2.5 2.75 3)
   0.50      .     .     .     .     .     .     .     .     .     .     .
   0.75      .     .     .     .     .     .     .     .     .     .     .
   1.00      .     .     .     .     .     .     .     .     .     .     .
   1.25      .     .     .     .     .     .     .     .     .     .     .
   1.50      .     .     .     .     .     .     .     .     .     .     .
   1.75      .     .     .     .     .     .  0.28  0.20 -1.00 -1.00     .
   2.00      .     .     .     .     .     .  0.52  0.40 -1.00 -1.00     .
   2.25      .     .     .     .     .     .  0.78  0.70 -1.00 -1.00     .
   2.50      .     .     .     .     .     .  1.02  0.90 -1.00 -1.00     .
   2.75      .     .     .     .     .     .     .     .     .     .     .
   3.00      .     .     .     .     .     .     .     .     .     .     .
   3.25      .     .     .     .     .     .     .     .     .     .     .
   3.50      .     .     .     .     .     .     .     .     .     .     .
  serving cost (rows z, columns x = 0.5 0.75 1 1.25 1.5 1.75 2 2.25 2.5 2.75 3)
   0.50      .     .     .     .     .     .     .     .     .     .     .
   0.75      .     .     .     .     .     .     .     .     .     .     .
   1.00      .     .     .     .     .     .     .     .     .     .     .
   1.25      .     .     .     .     .     .     .     .     .     .     .
   1.50      .     .     .     .     .     .     .     .     .     .     .
   1.75      .     .     .     .     .     .  0.00  0.00  9.00  9.00     .
   2.00      .     .     .     .     .     .  0.00  0.00  9.00  9.00     .
   2.25      .     .     .     .     .     .  0.00  0.00  9.00  9.00     .
   2.50      .     .     .     .     .     .  0.00  0.00  9.00  9.00     .
   2.75      .     .     .     .     .     .     .     .     .     .     .
   3.00      .     .     .     .     .     .     .     .     .     .     .
   3.25      .     .     .     .     .     .     .     .     .     .     .
   3.50      .     .     .     .     .     .     .     .     .     .     .
  centring + serving (rows z, columns x = 0.5 0.75 1 1.25 1.5 1.75 2 2.25 2.5 2.75 3)
   0.50      .     .     .     .     .     .     .     .     .     .     .
   0.75      .     .     .     .     .     .     .     .     .     .     .
   1.00      .     .     .     .     .     .     .     .     .     .     .
   1.25      .     .     .     .     .     .     .     .     .     .     .
   1.50      .     .     .     .     .     .     .     .     .     .     .
   1.75      .     .     .     .     .     .  0.90  1.25 10.68 11.14     .
   2.00      .     .     .     .     .     .  0.56  1.03 10.52 11.02     .
   2.25      .     .     .     .     .     .  0.56  1.03 10.52 11.02     .
   2.50      .     .     .     .     .     .  0.90  1.25 10.68 11.14     .
   2.75      .     .     .     .     .     .     .     .     .     .     .
   3.00      .     .     .     .     .     .     .     .     .     .     .
   3.25      .     .     .     .     .     .     .     .     .     .     .
   3.50      .     .     .     .     .     .     .     .     .     .     .
  centring only: (2, 2) dist 0.52 swing 0
  sensitivity: free distance t (cost = 2 * (d - t), cap 6, +9 no route) x weight, door-swing term included; optimum (x, z) and its distance to the zone centre
    t=1.5: w1: (2, 2) d=0.52 shift 0.28 | w2: (2, 2) d=0.52 shift 0.28 | w3: (2, 2) d=0.52 shift 0.28
    t=1: w1: (2, 2) d=0.52 shift 0.28 | w2: (2, 2) d=0.52 shift 0.28 | w3: (2, 2) d=0.52 shift 0.28
    t=0.75: w1: (2, 2) d=0.52 shift 0.28 | w2: (2, 2) d=0.52 shift 0.28 | w3: (2, 2) d=0.52 shift 0.28
    t=0.5: w1: (2, 2) d=0.52 shift 0.28 | w2: (2, 2) d=0.52 shift 0.28 | w3: (2, 2) d=0.52 shift 0.28
    t=0.25: w1: (2, 1.75) d=0.28 shift 0.45 | w2: (2, 1.75) d=0.28 shift 0.45 | w3: (2, 1.75) d=0.28 shift 0.45
  weight 1: optimum (2, 2) shift 0 m, dist 0.52, swing 0; with swing term (2, 2) swing 0
  weight 1.5: optimum (2, 2) shift 0 m, dist 0.52, swing 0; with swing term (2, 2) swing 0
  weight 2: optimum (2, 2) shift 0 m, dist 0.52, swing 0; with swing term (2, 2) swing 0
  weight 3: optimum (2, 2) shift 0 m, dist 0.52, swing 0; with swing term (2, 2) swing 0

case 2: door on the long wall x=3.6 near the corner z=0; 6 chairs (3+3); long side along z; source (3.30, 0.75)
  servingDistanceM (rows z, columns x = 0.5 0.75 1 1.25 1.5 1.75 2 2.25 2.5 2.75 3)
   0.50      .     .     .     .     .     .     .     .     .     .     .
   0.75      .     .     .     .     .     .     .     .     .     .     .
   1.00      .     .     .     .     .  2.14     .     .     .     .     .
   1.25      .     .     .     .     .  2.34     .     .     .     .     .
   1.50      .     .     .     .     .  1.14     .     .     .     .     .
   1.75      .     .     .     .     .  0.84     .     .     .     .     .
   2.00      .     .     .     .     .  0.84     .     .     .     .     .
   2.25      .     .     .     .     .  0.97     .     .     .     .     .
   2.50      .     .     .     .     .  1.05     .     .     .     .     .
   2.75      .     .     .     .     .  1.23     .     .     .     .     .
   3.00      .     .     .     .     .  1.43     .     .     .     .     .
   3.25      .     .     .     .     .  1.67     .     .     .     .     .
   3.50      .     .     .     .     .     .     .     .     .     .     .
  serving cost (rows z, columns x = 0.5 0.75 1 1.25 1.5 1.75 2 2.25 2.5 2.75 3)
   0.50      .     .     .     .     .     .     .     .     .     .     .
   0.75      .     .     .     .     .     .     .     .     .     .     .
   1.00      .     .     .     .     .  1.28     .     .     .     .     .
   1.25      .     .     .     .     .  1.68     .     .     .     .     .
   1.50      .     .     .     .     .  0.00     .     .     .     .     .
   1.75      .     .     .     .     .  0.00     .     .     .     .     .
   2.00      .     .     .     .     .  0.00     .     .     .     .     .
   2.25      .     .     .     .     .  0.00     .     .     .     .     .
   2.50      .     .     .     .     .  0.00     .     .     .     .     .
   2.75      .     .     .     .     .  0.00     .     .     .     .     .
   3.00      .     .     .     .     .  0.00     .     .     .     .     .
   3.25      .     .     .     .     .  0.35     .     .     .     .     .
   3.50      .     .     .     .     .     .     .     .     .     .     .
  centring + serving (rows z, columns x = 0.5 0.75 1 1.25 1.5 1.75 2 2.25 2.5 2.75 3)
   0.50      .     .     .     .     .     .     .     .     .     .     .
   0.75      .     .     .     .     .     .     .     .     .     .     .
   1.00      .     .     .     .     .  3.03     .     .     .     .     .
   1.25      .     .     .     .     .  2.93     .     .     .     .     .
   1.50      .     .     .     .     .  0.75     .     .     .     .     .
   1.75      .     .     .     .     .  0.25     .     .     .     .     .
   2.00      .     .     .     .     .  0.00     .     .     .     .     .
   2.25      .     .     .     .     .  0.00     .     .     .     .     .
   2.50      .     .     .     .     .  0.25     .     .     .     .     .
   2.75      .     .     .     .     .  0.75     .     .     .     .     .
   3.00      .     .     .     .     .  1.25     .     .     .     .     .
   3.25      .     .     .     .     .  2.10     .     .     .     .     .
   3.50      .     .     .     .     .     .     .     .     .     .     .
  centring only: (1.75, 2) dist 0.84 swing 0
  sensitivity: free distance t (cost = 2 * (d - t), cap 6, +9 no route) x weight, door-swing term included; optimum (x, z) and its distance to the zone centre
    t=1.5: w1: (1.75, 2) d=0.84 shift 0.13 | w2: (1.75, 2) d=0.84 shift 0.13 | w3: (1.75, 2) d=0.84 shift 0.13
    t=1: w1: (1.75, 2) d=0.84 shift 0.13 | w2: (1.75, 2) d=0.84 shift 0.13 | w3: (1.75, 2) d=0.84 shift 0.13
    t=0.75: w1: (1.75, 2) d=0.84 shift 0.13 | w2: (1.75, 2) d=0.84 shift 0.13 | w3: (1.75, 2) d=0.84 shift 0.13
    t=0.5: w1: (1.75, 2) d=0.84 shift 0.13 | w2: (1.75, 2) d=0.84 shift 0.13 | w3: (1.75, 2) d=0.84 shift 0.13
    t=0.25: w1: (1.75, 2) d=0.84 shift 0.13 | w2: (1.75, 2) d=0.84 shift 0.13 | w3: (1.75, 2) d=0.84 shift 0.13
  weight 1: optimum (1.75, 2) shift 0 m, dist 0.84, swing 0; with swing term (1.75, 2) swing 0
  weight 1.5: optimum (1.75, 2) shift 0 m, dist 0.84, swing 0; with swing term (1.75, 2) swing 0
  weight 2: optimum (1.75, 2) shift 0 m, dist 0.84, swing 0; with swing term (1.75, 2) swing 0
  weight 3: optimum (1.75, 2) shift 0 m, dist 0.84, swing 0; with swing term (1.75, 2) swing 0

case 2: door on the long wall x=3.6 near the corner z=0; 6 chairs (3+3); long side along x (axis cost 0.5 in the centring column); source (3.30, 0.75)
  servingDistanceM (rows z, columns x = 0.5 0.75 1 1.25 1.5 1.75 2 2.25 2.5 2.75 3)
   0.50      .     .     .     .     .     .     .     .     .     .     .
   0.75      .     .     .     .     .     .     .     .     .     .     .
   1.00      .     .     .     .     .     .     .     .     .     .     .
   1.25      .     .     .     .     .     .     .     .     .     .     .
   1.50      .     .     .     .     .     .     .     .     .     .     .
   1.75      .     .  1.22  0.97  0.72  0.52  0.34  2.80  2.60  2.30     .
   2.00      .     .  1.33  1.05  0.85  0.67  0.64  2.70  2.60  2.20     .
   2.25      .     .  1.43  1.23  1.05  0.97  0.84  2.84  2.64  2.34     .
   2.50      .     .  1.56  1.37  1.35  1.17  1.14  2.87  2.77  2.37     .
   2.75      .     .     .     .     .     .     .     .     .     .     .
   3.00      .     .     .     .     .     .     .     .     .     .     .
   3.25      .     .     .     .     .     .     .     .     .     .     .
   3.50      .     .     .     .     .     .     .     .     .     .     .
  serving cost (rows z, columns x = 0.5 0.75 1 1.25 1.5 1.75 2 2.25 2.5 2.75 3)
   0.50      .     .     .     .     .     .     .     .     .     .     .
   0.75      .     .     .     .     .     .     .     .     .     .     .
   1.00      .     .     .     .     .     .     .     .     .     .     .
   1.25      .     .     .     .     .     .     .     .     .     .     .
   1.50      .     .     .     .     .     .     .     .     .     .     .
   1.75      .     .  0.00  0.00  0.00  0.00  0.00  2.60  2.20  1.60     .
   2.00      .     .  0.00  0.00  0.00  0.00  0.00  2.40  2.20  1.40     .
   2.25      .     .  0.00  0.00  0.00  0.00  0.00  2.68  2.28  1.68     .
   2.50      .     .  0.11  0.00  0.00  0.00  0.00  2.73  2.53  1.73     .
   2.75      .     .     .     .     .     .     .     .     .     .     .
   3.00      .     .     .     .     .     .     .     .     .     .     .
   3.25      .     .     .     .     .     .     .     .     .     .     .
   3.50      .     .     .     .     .     .     .     .     .     .     .
  centring + serving (rows z, columns x = 0.5 0.75 1 1.25 1.5 1.75 2 2.25 2.5 2.75 3)
   0.50      .     .     .     .     .     .     .     .     .     .     .
   0.75      .     .     .     .     .     .     .     .     .     .     .
   1.00      .     .     .     .     .     .     .     .     .     .     .
   1.25      .     .     .     .     .     .     .     .     .     .     .
   1.50      .     .     .     .     .     .     .     .     .     .     .
   1.75      .     .  1.68  1.25  0.90  0.75  0.90  3.85  3.88  3.74     .
   2.00      .     .  1.52  1.03  0.56  0.50  0.56  3.43  3.72  3.42     .
   2.25      .     .  1.52  1.03  0.56  0.50  0.56  3.71  3.80  3.70     .
   2.50      .     .  1.79  1.25  0.90  0.75  0.90  3.98  4.21  3.87     .
   2.75      .     .     .     .     .     .     .     .     .     .     .
   3.00      .     .     .     .     .     .     .     .     .     .     .
   3.25      .     .     .     .     .     .     .     .     .     .     .
   3.50      .     .     .     .     .     .     .     .     .     .     .
  centring only: (1.75, 2) dist 0.67 swing 0
  sensitivity: free distance t (cost = 2 * (d - t), cap 6, +9 no route) x weight, door-swing term included; optimum (x, z) and its distance to the zone centre
    t=1.5: w1: (1.75, 2) d=0.67 shift 0.13 | w2: (1.75, 2) d=0.67 shift 0.13 | w3: (1.75, 2) d=0.67 shift 0.13
    t=1: w1: (1.75, 2) d=0.67 shift 0.13 | w2: (1.75, 2) d=0.67 shift 0.13 | w3: (1.75, 2) d=0.67 shift 0.13
    t=0.75: w1: (1.75, 2) d=0.67 shift 0.13 | w2: (1.75, 2) d=0.67 shift 0.13 | w3: (1.75, 2) d=0.67 shift 0.13
    t=0.5: w1: (1.75, 1.75) d=0.52 shift 0.38 | w2: (1.75, 1.75) d=0.52 shift 0.38 | w3: (1.75, 1.75) d=0.52 shift 0.38
    t=0.25: w1: (2, 1.75) d=0.34 shift 0.45 | w2: (2, 1.75) d=0.34 shift 0.45 | w3: (2, 1.75) d=0.34 shift 0.45
  weight 1: optimum (1.75, 2) shift 0 m, dist 0.67, swing 0; with swing term (1.75, 2) swing 0
  weight 1.5: optimum (1.75, 2) shift 0 m, dist 0.67, swing 0; with swing term (1.75, 2) swing 0
  weight 2: optimum (1.75, 2) shift 0 m, dist 0.67, swing 0; with swing term (1.75, 2) swing 0
  weight 3: optimum (1.75, 2) shift 0 m, dist 0.67, swing 0; with swing term (1.75, 2) swing 0
```
