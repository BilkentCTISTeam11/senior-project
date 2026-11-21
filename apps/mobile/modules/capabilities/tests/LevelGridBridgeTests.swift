import Foundation
import simd

// Host checks for the LV-1b helpers in LevelGridMath.swift: surfaces -> walls, interruption rule, bridge split,
// sanitizing, histograms/levels/coverage and the Done assembly (docs/tasks/mobile/LV-1-calibration-capture.md §3.3-3.5).
//   xcrun swiftc -D DEBUG -swift-version 5 -warnings-as-errors ios/LevelProbeMath.swift ios/LevelGridMath.swift tests/LevelGridBridgeTests.swift -o "$TMPDIR/lv1b" && "$TMPDIR/lv1b"

func check(_ condition: Bool, _ message: String, line: Int = #line) {
  if !condition { fatalError("FAIL line \(line): \(message)") }
}
func near(_ a: Double, _ b: Double, _ tolerance: Double = 1e-6) -> Bool { abs(a - b) <= tolerance }

struct Rng {
  var state: UInt64
  mutating func next() -> Double {
    state = state &+ 0x9E37_79B9_7F4A_7C15
    var z = state
    z = (z ^ (z >> 30)) &* 0xBF58_476D_1CE4_E5B9
    z = (z ^ (z >> 27)) &* 0x94D0_49BB_1331_11EB
    return Double(z ^ (z >> 31)) / Double(UInt64.max)
  }
}

/// RoomPlan-like surface: X axis along the surface, Y up, centre at `centre`.
func surface(_ id: String, from a: SIMD2<Float>, to b: SIMD2<Float>, floorY: Float = 0, height: Float = 2.5, parent: String? = nil,
             curved: Bool = false) -> LevelSurfaceInput {
  let d = simd_normalize(b - a), length = simd_length(b - a), mid = (a + b) / 2
  let t = simd_float4x4(columns: (SIMD4(d.x, 0, d.y, 0), SIMD4(0, 1, 0, 0), SIMD4(-d.y, 0, d.x, 0), SIMD4(mid.x, floorY + height / 2, mid.y, 1)))
  return LevelSurfaceInput(identifier: id, parentIdentifier: parent, transform: t, dimensions: SIMD3(length, height, 0), curved: curved)
}

/// A door/window: centre (cx, cz) on the wall line, `bottom` above the floor, `width` along `d`.
func opening(_ id: String, cx: Float, cz: Float, d: SIMD2<Float>, width: Float, bottom: Float, height: Float, parent: String? = nil) -> LevelSurfaceInput {
  let t = simd_float4x4(columns: (SIMD4(d.x, 0, d.y, 0), SIMD4(0, 1, 0, 0), SIMD4(-d.y, 0, d.x, 0), SIMD4(cx, bottom + height / 2, cz, 1)))
  return LevelSurfaceInput(identifier: id, parentIdentifier: parent, transform: t, dimensions: SIMD3(width, height, 0), curved: false)
}

func box(x0: Float, z0: Float, w: Float = 4, l: Float = 3) -> [LevelSurfaceInput] {
  let c = [SIMD2(x0, z0), SIMD2(x0 + w, z0), SIMD2(x0 + w, z0 + l), SIMD2(x0, z0 + l)]
  return (0..<4).map { surface("w\($0)", from: c[$0], to: c[($0 + 1) % 4]) }
}

func testSurfacesToWalls() {
  var surfaces = box(x0: 1, z0: -2)
  surfaces.append(surface("curved", from: SIMD2(0, 0), to: SIMD2(1, 1), curved: true))
  var broken = surface("nan", from: SIMD2(0, 0), to: SIMD2(1, 0)); broken.transform.columns.3.x = .nan
  surfaces.append(broken)
  // A door in wall w0 (z = -2, x 1...5) found by parent, a window in w1 (x = 5) found geometrically (no parent), and a
  // door 2 m from every wall (ignored).
  let door = opening("door", cx: 2, cz: -2, d: SIMD2(1, 0), width: 0.9, bottom: 0, height: 2.0, parent: "w0")
  let window = opening("win", cx: 5.05, cz: -0.5, d: SIMD2(0, 1), width: 1.2, bottom: 0.9, height: 1.2)
  let stray = opening("stray", cx: 3, cz: -0.5, d: SIMD2(1, 0), width: 1, bottom: 0, height: 2)
  let result = levelWalls(walls: surfaces, openings: [door, window, stray])
  check(result.walls.count == 5 && result.identifiers == ["w0", "w1", "w2", "w3", "curved"], "non-finite wall dropped: \(result.identifiers)")
  check(result.walls.enumerated().allSatisfy { $0.element.id == $0.offset }, "id is the index")
  let w0 = result.walls[0]
  check(near(w0.a.x, 1, 1e-5) && near(w0.b.x, 5, 1e-5) && near(w0.a.y, -2, 1e-5) && near(w0.floorY, 0) && near(w0.height, 2.5), "w0 segment \(w0)")
  check(result.walls[4].curved && !w0.curved, "curved flag")
  check(w0.openings.count == 1 && near(w0.openings[0].from, 0.55, 1e-5) && near(w0.openings[0].to, 1.45, 1e-5)
        && near(w0.openings[0].bottom, 0, 1e-5) && near(w0.openings[0].top, 2.0, 1e-5), "door interval \(w0.openings)")
  let w1 = result.walls[1]
  check(w1.openings.count == 1 && near(w1.openings[0].bottom, 0.9, 1e-5) && near(w1.openings[0].top, 2.1, 1e-5)
        && near(w1.openings[0].to - w1.openings[0].from, 1.2, 1e-5), "window interval \(w1.openings)")
  check(result.walls[2].openings.isEmpty && result.walls[3].openings.isEmpty, "stray opening is not attached")
  // A wall whose floor is above 0: floorY and the vertical interval follow it.
  let raised = levelWalls(walls: [surface("r", from: SIMD2(0, 0), to: SIMD2(3, 0), floorY: 0.3, height: 2.5)],
                          openings: [opening("d", cx: 1.5, cz: 0, d: SIMD2(1, 0), width: 1, bottom: 0.3, height: 2)])
  check(near(raised.walls[0].floorY, 0.3, 1e-5) && near(raised.walls[0].openings[0].bottom, 0, 1e-5), "relative to the wall floor: \(raised.walls[0])")
  print("surfaces -> walls ok")
}

func testInterruption() {
  var t = LevelInterruptionTracker()
  t.observe(trackingNormal: true, timestamp: 10, second: 1)
  t.observe(trackingNormal: false, timestamp: 11, second: 2)
  t.observe(trackingNormal: false, timestamp: 12.5, second: 3)
  t.observe(trackingNormal: true, timestamp: 13, second: 4)
  check(!t.interrupted, "a 2 s loss that ends in 2 s is not an interruption")
  var u = LevelInterruptionTracker()
  u.observe(trackingNormal: true, timestamp: 19, second: 4)
  u.observe(trackingNormal: false, timestamp: 20, second: 5)
  u.observe(trackingNormal: false, timestamp: 22.5, second: 7)
  check(u.interrupted && u.atSecond == 7 && u.reasonCode == LevelInterruptionTracker.reasonTracking, "loss over 2 s: \(u)")
  // Initialising at scan start: 5 s of non-normal tracking before the first normal sample is not a loss.
  var init0 = LevelInterruptionTracker()
  for (i, t) in [0.0, 1, 2, 3, 4, 5].enumerated() { init0.observe(trackingNormal: false, timestamp: t, second: i) }
  init0.observe(trackingNormal: true, timestamp: 5.5, second: 5)
  init0.observe(trackingNormal: true, timestamp: 6, second: 6)
  check(!init0.interrupted && init0.reasonCode == 0 && init0.atSecond == nil, "initialising before the first normal sample is ignored")
  init0.observe(trackingNormal: false, timestamp: 7, second: 7); init0.observe(trackingNormal: false, timestamp: 9.5, second: 9)
  check(init0.interrupted && init0.atSecond == 9, "a real loss after the first normal sample still counts")
  var v = LevelInterruptionTracker()
  v.observe(trackingNormal: true, timestamp: 29, second: 0)
  v.observe(trackingNormal: false, timestamp: 30, second: 1)
  v.observe(trackingNormal: true, timestamp: 33, second: 3)
  check(v.interrupted && v.atSecond == 3, "recovery after 3 s counts")
  var w = LevelInterruptionTracker()
  w.observe(trackingNormal: true, timestamp: .nan, second: 1); w.observe(trackingNormal: false, timestamp: .infinity, second: 1)
  check(!w.interrupted, "non-finite timestamps are ignored")
  w.restart(second: 9); w.restart(second: 12)
  check(w.interrupted && w.atSecond == 9 && w.reasonCode == LevelInterruptionTracker.reasonRestart && w.restarts == 2, "first interruption wins, restarts counted")
  var x = u; x.restart(second: 99)
  check(x.atSecond == 7 && x.reasonCode == LevelInterruptionTracker.reasonTracking, "a later restart does not overwrite")
  print("interruption ok")
}

func testBridgeSplit() {
  let grid: [String: Any] = ["cells": 3, "ix": [0, 1, 2]]
  let level: [String: Any] = ["version": 1, "gridBytes": 40, "grid": grid, "registration": ["rmsCm": 1.5]]
  let result: [String: Any] = ["walls": [], "probe": ["setup": 5, "level": level], "detector": ["clusters": []]]
  let copy = levelBridgeCopy(result)
  let probe = copy["probe"] as! [String: Any], bridgedLevel = probe["level"] as! [String: Any]
  check(bridgedLevel["grid"] == nil && bridgedLevel["gridBytes"] as? Int == 40 && bridgedLevel["registration"] != nil, "grid stripped, summary stays")
  check(probe["setup"] as? Int == 5 && copy["detector"] != nil && copy["walls"] != nil, "everything else stays")
  check(((result["probe"] as! [String: Any])["level"] as! [String: Any])["grid"] != nil, "the stored result keeps the grid")
  check(JSONSerialization.isValidJSONObject(copy), "copy is JSON")
  check((levelBridgeCopy(["walls": []])).count == 1 && levelBridgeCopy(["probe": ["setup": 1]]).count == 1, "no probe/level: unchanged")

  // Valid input: nothing removed.
  let ok = levelScanResultForStorage(result)
  check(ok.removed.isEmpty && ok.result.count == 3, "valid result untouched")
  // Invalid probe (NaN): probe removed, the scan stays (detector is valid and stays).
  var bad = result
  bad["probe"] = ["setup": 5, "level": ["x": Double.nan]]
  check(!JSONSerialization.isValidJSONObject(bad), "fixture is invalid")
  let fixed = levelScanResultForStorage(bad)
  check(fixed.removed == ["probe"] && fixed.result["probe"] == nil && fixed.result["detector"] != nil && JSONSerialization.isValidJSONObject(fixed.result), "invalid probe removed alone: \(fixed.removed)")
  // Invalid detector keeps the probe (today's behaviour of dropping the detector).
  var badDetector = result
  badDetector["detector"] = ["x": Double.infinity]
  let fixed2 = levelScanResultForStorage(badDetector)
  check(fixed2.removed == ["detector"] && fixed2.result["probe"] != nil, "invalid detector removed alone")
  // Both invalid.
  var both = bad; both["detector"] = ["x": Double.nan]
  let fixed3 = levelScanResultForStorage(both)
  check(Set(fixed3.removed) == ["probe", "detector"] && JSONSerialization.isValidJSONObject(fixed3.result), "both removed")
  // Invalid outside the debug keys: nothing is removed; the caller's own validity guard then fails the scan.
  var elsewhere = result
  elsewhere["walls"] = [Double.nan]
  let fixed4 = levelScanResultForStorage(elsewhere)
  check(!JSONSerialization.isValidJSONObject(fixed4.result), "invalid elsewhere is not repaired (the caller then fails the scan)")
  print("bridge split ok")
}

/// True when no value anywhere in `value` is a String or NSNull (keys excepted): numbers and booleans only.
func numbersAndBooleansOnly(_ value: Any) -> Bool {
  switch value {
  case is String, is NSNull: return false
  case let dict as [String: Any]: return dict.values.allSatisfy(numbersAndBooleansOnly)
  case let list as [Any]: return list.allSatisfy(numbersAndBooleansOnly)
  default: return true
  }
}

func testSanitize() {
  var replaced = 0
  let value: [String: Any] = ["a": Double.nan, "b": [1.5, Double.infinity, 2], "c": ["d": Float.nan, "e": 3, "f": "x", "g": true], "i": [1.5, 2.5]]
  let clean = levelSanitize(value, replaced: &replaced) as! [String: Any]
  check(replaced == 3 && JSONSerialization.isValidJSONObject(clean), "three non-finite counted, valid JSON: \(replaced)")
  check(clean["a"] == nil && clean["b"] == nil, "a key with a non-finite value, or an array holding one, is omitted")
  check((clean["c"] as! [String: Any])["d"] == nil && (clean["c"] as! [String: Any])["e"] as? Int == 3 && clean["i"] as? [Double] == [1.5, 2.5], "others unchanged")
  check(!clean.values.contains { $0 is NSNull }, "no NSNull is introduced")
  print("sanitize ok")
}

func testStorageValidityGridSetAside() {
  // The grid is validated where it is built; the main-thread check does not walk it (and says so through `valid`).
  let result: [String: Any] = ["walls": [], "probe": ["level": ["version": 1, "grid": ["ix": [Double.nan]]]]]
  let checked = levelScanResultForStorage(result)
  check(checked.valid && checked.removed.isEmpty && checked.result["probe"] != nil, "grid set aside for the validity check")
  var bad = result; bad["probe"] = ["level": ["version": 1, "x": Double.nan, "grid": ["ix": [1]]]]
  let fixed = levelScanResultForStorage(bad)
  check(fixed.valid && fixed.removed == ["probe"], "an invalid summary is still caught")
  var elsewhere = result; elsewhere["walls"] = [Double.nan]
  check(!levelScanResultForStorage(elsewhere).valid, "invalid outside the debug keys: valid is false")
  print("storage validity ok")
}

// MARK: - Assembly on a synthetic room

/// A 4 x 3 m room at (1, -2); floor at y = 0 with a 30 cm raised part x in 3...5 (a quarter of... half the room),
/// ceiling at 2.5 m. The session frame equals the processed frame displaced by `shift` (x) and `dy`.
func syntheticGrid(sessionShiftX: Double, sessionDy: Double) -> (LevelGrid, [LevelWall], [LevelWall]) {
  var rng = Rng(state: 3)
  var grid = LevelGrid()
  // Session-frame cells: processed point p is seen at p - shift. First sample sets originY = camera-like 1.4 + dy.
  _ = grid.addSample(x: 0, z: 0, y: 1.4 + sessionDy, up: true, rangeM: 1, incidenceDeg: 0, tiltDeg: 0, tick: 0)
  for ix in 0..<80 { for iz in 0..<60 {
    let px = 1.0 + (Double(ix) + 0.5) * 0.05, pz = -2.0 + (Double(iz) + 0.5) * 0.05
    let raised = px >= 3.0
    for k in 0..<6 {
      let noise = (rng.next() - 0.5) * 0.006
      grid.addSample(x: px - sessionShiftX, z: pz, y: (raised ? 0.3 : 0) + sessionDy + noise, up: true, rangeM: 2.5, incidenceDeg: 30, tiltDeg: 0, tick: 10 + k)
      grid.addSample(x: px - sessionShiftX, z: pz, y: 2.5 + sessionDy + noise, up: false, rangeM: 2.6, incidenceDeg: 30, tiltDeg: 3, tick: 10 + k)
    }
  } }
  // Wall points in the session frame.
  let processed = levelWalls(walls: box(x0: 1, z0: -2), openings: []).walls
  var counter = 0
  for w in processed {
    let v = w.b - w.a, length = simd_length(v), d = v / length, n = SIMD2(-d.y, d.x)
    for along in stride(from: 0.1, through: length - 0.1, by: 0.06) { for h in stride(from: 1.05, through: 2.15, by: 0.06) {
      counter += 1
      let p = w.a + d * along + n * ((rng.next() - 0.5) * 0.01) - SIMD2(sessionShiftX, 0)
      grid.walls.add(SIMD3(p.x, h + sessionDy, p.y), normal: SIMD3(n.x, 0, n.y), seconds: Double(counter % 100), angularSpeed: Double(counter % 3) * 30)
    } }
  }
  let live = levelWalls(walls: box(x0: 1, z0: -2).map { var s = $0; s.transform.columns.3.x -= Float(sessionShiftX); s.transform.columns.3.y += Float(sessionDy); return s }, openings: []).walls
  return (grid, live, processed)
}

func testAssemble() {
  // Session frame = processed - 0.25 m in X and + 0.10 m in Y. The live walls are in the session frame (so the live
  // registration needs no fit), the processed ones are 25 cm / 10 cm away: the app's live -> processed fit is the
  // identity rotation with translation (0.25, dy -0.10, 0).
  let (grid, live, processed) = syntheticGrid(sessionShiftX: 0.25, sessionDy: 0.10)
  var input = LevelBuildInput()
  input.liveWalls = live
  input.processedWalls = processed
  input.liveToProcessed = LevelRigid2D(yaw: 0, pivot: SIMD2(0, 0), translation: SIMD2(0.25, 0))
  input.liveToProcessedDy = -0.10
  input.liveToProcessedInfo = ["available": true, "matchedWalls": 4, "yawDeg": 0.0]
  input.floorY = 0; input.floorAreaM2 = 12; input.floorPolygonSource = 1
  input.insideProcessed = { x, z in x >= 1 && x <= 5 && z >= -2 && z <= 1 }
  let out = levelAssemble(grid: grid, input: input)
  check(JSONSerialization.isValidJSONObject(out), "assembled output is valid JSON")
  let reg = out["registration"] as! [String: Any]
  let live1 = reg["live"] as! [String: Any], liveAfter = live1["after"] as! [String: Any]
  for w in (liveAfter["walls"] as! [[String: Any]]) {
    check(abs(w["peakCm"] as! Double) < 1.0 && (w["matchedFraction"] as! Double) > 0.9, "live wall registered: \(w["peakCm"]!)")
    check((w["byTime"] as! [[String: Any]]).count == 4 && (w["bySpeed"] as! [[String: Any]]).count == 3, "buckets listed")
  }
  check((liveAfter["byTime"] as! [[String: Any]]).count == 4 && (liveAfter["bySpeed"] as! [[String: Any]]).count == 3, "whole-room buckets")
  let proc = reg["processed"] as! [String: Any]
  let before = proc["before"] as! [String: Any], after = proc["after"] as! [String: Any]
  check((before["rmsCm"] as! Double) < 1.0, "the live -> processed fit already registers the processed walls: \(before["rmsCm"]!)")
  check((after["rmsCm"] as! Double) < 1.0 && proc["fitDegenerate"] as? Bool == false, "fit after")
  check((proc["liveToProcessed"] as! [String: Any])["available"] as? Bool == true, "fit info passed through")
  check((proc["originTranslationCm"] as! [Double]).allSatisfy { abs($0) < 1 } && abs(proc["yawDeg"] as! Double) < 0.1, "depth fit on top of the chained fit stays near zero: \(proc["originTranslationCm"]!)")
  check((reg["liveWalls"] as! [[String: Any]]).count == 4, "wall lists")
  // Heights are relative to the processed floor: floor cells at 0, raised cells at +300.
  let g = out["grid"] as! [String: Any]
  let counts = g["upCount"] as! [Int], medians = g["upMedianMm"] as! [Int]
  let good = zip(counts, medians).filter { $0.0 >= 3 }.map { $0.1 }
  check(good.count > 4000 && good.allSatisfy { abs($0) < 10 || abs($0 - 300) < 10 }, "grid heights relative to processed floor: \(Set(good).sorted().prefix(6))")
  check(out["gridDropped"] as? Bool == false && (out["gridBytes"] as! Int) > 0 && out["gridBytesMeasured"] as? Bool == true, "grid kept and measured")
  let coverage = out["coverage"] as! [String: Any]
  let floor = coverage["floor"] as! [String: Any], ceiling = coverage["ceiling"] as! [String: Any]
  check((floor["fraction"] as! Double) > 0.95 && (floor["levelsCm"] as! [Double]).count == 2, "floor coverage \(floor)")
  check((ceiling["fraction"] as! Double) > 0.95, "ceiling coverage \(ceiling)")
  let delta = (out["verticalCheck"] as! [String: Any])["floorDeltaCm"] as? Double
  check(delta != nil && abs(delta!) <= 1.5, "vertical check \(String(describing: delta))")
  let hist = out["histograms"] as! [String: Any]
  let up = hist["upHeights"] as! [[String: Any]]
  check(up.contains { abs(($0["cm"] as! Double) - 30) <= 2 } && up.contains { abs(($0["cm"] as! Double)) <= 2 }, "up histogram has both levels")
  check(!(hist["range"] as! [[String: Any]]).isEmpty && !(hist["downTilt"] as! [[String: Any]]).isEmpty, "range and tilt histograms")
  let wall = out["wallStore"] as! [String: Any]
  check((wall["capHitByBucket"] as! [Int]).count == 4 && wall["unknownSpeedCount"] as? Int == 0, "wall store stats")
  check(out["nonFiniteSummary"] as? Int == 0 && out["gridNonFinite"] as? Int == 0, "no non-finite values")
  check((out["placement"] as! [String: Any])["floorPolygonSource"] as? Int == 1, "polygon source code recorded")
  // The summary (everything but the grid) is numbers and booleans only: no String, no NSNull anywhere.
  var summary = out; summary.removeValue(forKey: "grid")
  check(numbersAndBooleansOnly(summary), "summary is numbers and booleans only")
  check((reg["liveWalls"] as! [[String: Any]]).allSatisfy { $0["identifier"] == nil }, "no wall identifier strings")
  // Wall-edge fallback: no area, so no coverage fraction (the cells are still counted).
  var fallback = input; fallback.floorAreaM2 = 0; fallback.floorPolygonSource = 2
  let fb = levelAssemble(grid: grid, input: fallback)
  let fbFloor = (fb["coverage"] as! [String: Any])["floor"] as! [String: Any]
  check(fbFloor["fraction"] == nil && (fbFloor["cells"] as! Int) > 4000 && ((fb["placement"] as! [String: Any])["floorPolygonSource"] as? Int) == 2, "no fraction without a floor polygon area")

  // The bridge copy of a result carrying this output has no grid; the summary stays.
  let scan: [String: Any] = ["probe": ["level": out]]
  let copy = levelBridgeCopy(scan)
  let bridgedLevel = (copy["probe"] as! [String: Any])["level"] as! [String: Any]
  check(bridgedLevel["grid"] == nil && bridgedLevel["registration"] != nil && JSONSerialization.isValidJSONObject(copy), "bridge copy")
  check(numbersAndBooleansOnly(copy), "the bridge copy has no String and no NSNull anywhere")

  // Size cap: a tiny cap drops the grid and keeps the summary.
  var tiny = input; tiny.maxGridBytes = 2_000
  let dropped = levelAssemble(grid: grid, input: tiny)
  check(dropped["gridDropped"] as? Bool == true && dropped["grid"] == nil && dropped["registration"] != nil, "grid dropped, summary stays")
  print("assemble ok: grid \(out["gridBytes"]!) bytes, coverage \(String(format: "%.2f", floor["fraction"] as! Double))/\(String(format: "%.2f", ceiling["fraction"] as! Double))")
}

func testLv1cSummary() {
  // LV-1c: the JS summary gains two numbers (mixedCells, slopeCells); the sparse sections stay in the grid.
  var (grid, live, processed) = syntheticGrid(sessionShiftX: 0.25, sessionDy: 0.10)
  for k in 0..<24 {   // a mixed cell outside the room: 12 samples at the floor and 12 at +30 cm
    grid.addSample(x: -5.02, z: -5.02, y: 0.10 + (k % 2 == 0 ? 0 : 0.3), up: true, rangeM: 2, incidenceDeg: 5, tiltDeg: 0, tick: 20 + k)
  }
  for cell in 0..<3 { for k in 0..<5 {   // three slope-only cells with 5 samples, one with 2
    grid.addSlopeSample(x: -6.02 + Double(cell) * 0.05, z: -6.02, y: 2.3 + 0.01 * Double(k), rangeM: 2.4, incidenceDeg: 30, tiltDeg: 35, nx: 1, nz: 0, tick: 30 + k)
  } }
  for _ in 0..<2 { grid.addSlopeSample(x: -6.02, z: -6.07, y: 2.3, rangeM: 2.4, incidenceDeg: 30, tiltDeg: 35, nx: 1, nz: 0, tick: 40) }
  var input = LevelBuildInput()
  input.liveWalls = live; input.processedWalls = processed
  input.liveToProcessed = LevelRigid2D(yaw: 0, pivot: SIMD2(0, 0), translation: SIMD2(0.25, 0))
  input.liveToProcessedDy = -0.10
  input.floorY = 0; input.floorAreaM2 = 12; input.floorPolygonSource = 1
  input.insideProcessed = { x, z in x >= 1 && x <= 5 && z >= -2 && z <= 1 }
  let out = levelAssemble(grid: grid, input: input)
  check(JSONSerialization.isValidJSONObject(out) && out["mixedCells"] as? Int == 1 && out["slopeCells"] as? Int == 3, "summary numbers: \(String(describing: out["mixedCells"])), \(String(describing: out["slopeCells"]))")
  check((out["gridStats"] as! [String: Any])["slopeSamples"] as? Int == 0 && (out["gridStats"] as! [String: Any])["slopeSamplesRefused"] as? Int == 0, "gridStats carries slopeSamples")
  let g = out["grid"] as! [String: Any]
  check((g["mixedUp"] as! [String: [Int]])["row"]!.count == 1 && (g["slope"] as! [String: [Int]])["row"]!.count == 3 && out["gridDropped"] as? Bool == false, "sections in the grid")
  // The summary is numbers only; the bridge copy keeps the two numbers, loses the grid and with it every section.
  var summary = out; summary.removeValue(forKey: "grid")
  check(numbersAndBooleansOnly(summary) && !summary.keys.contains("mixedUp") && !summary.keys.contains("slope"), "summary: numbers, no sections")
  let copy = levelBridgeCopy(["probe": ["level": out]])
  let bridged = (copy["probe"] as! [String: Any])["level"] as! [String: Any]
  check(bridged["grid"] == nil && bridged["mixedCells"] as? Int == 1 && bridged["slopeCells"] as? Int == 3 && numbersAndBooleansOnly(copy) && JSONSerialization.isValidJSONObject(copy), "bridge copy keeps the numbers only")
  check(Set(bridged.keys) == Set(summary.keys), "the bridge copy is exactly the summary")
  let stored = levelScanResultForStorage(["probe": ["level": out]])
  check(stored.valid && stored.removed.isEmpty, "stored result is valid")
  // Sanitising: a non-finite value in the summary is dropped and counted; the integer numbers pass untouched.
  var replaced = 0
  let value: [String: Any] = ["mixedCells": 1, "slopeCells": 3, "x": Double.nan]
  let clean = levelSanitize(value, replaced: &replaced) as! [String: Any]
  check(replaced == 1 && clean["mixedCells"] as? Int == 1 && clean["slopeCells"] as? Int == 3 && clean["x"] == nil, "sanitising keeps mixedCells and slopeCells")
  check(out["gridSectionsDropped"] as? Bool == false, "sections kept: gridSectionsDropped false")
  // Under a shrinking cap the sections go before the grid: a boolean in the summary, mixedCells 0, slopeCells still counted.
  var sawEmptied = false, cap = (out["gridBytes"] as! Int)
  while cap > 2_000 {
    var capped = input; capped.maxGridBytes = cap
    let r = levelAssemble(grid: grid, input: capped)
    if r["gridDropped"] as? Bool == true { check(r["gridSectionsDropped"] as? Bool == false && r["mixedCells"] as? Int == 0, "dropped grid: no sections flag"); break }
    if r["gridSectionsDropped"] as? Bool == true {
      sawEmptied = true
      let rg = r["grid"] as! [String: Any]
      check(r["mixedCells"] as? Int == 0 && r["slopeCells"] as? Int == 3 && (rg["mixedUp"] as! [String: [Int]])["row"]!.isEmpty && (rg["slope"] as! [String: [Int]])["row"]!.isEmpty, "sections emptied: mixedCells 0, slopeCells \(String(describing: r["slopeCells"]))")
      check(numbersAndBooleansOnly(r.filter { $0.key != "grid" }) && JSONSerialization.isValidJSONObject(r), "summary stays numbers and booleans")
    }
    cap -= 20
  }
  check(sawEmptied, "a cap between the emptied and the full size exists")
  // A dropped grid reports no mixed cells; the slope prevalence is still measured on the cells.
  var tiny = input; tiny.maxGridBytes = 2_000
  let dropped = levelAssemble(grid: grid, input: tiny)
  check(dropped["gridDropped"] as? Bool == true && dropped["mixedCells"] as? Int == 0 && dropped["slopeCells"] as? Int == 3, "dropped grid: mixedCells 0, slopeCells measured")
  // Slope-only cells do not make zero-weight range bins.
  check((out["histograms"] as! [String: Any])["range"] is [[String: Any]] && ((out["histograms"] as! [String: Any])["range"] as! [[String: Any]]).allSatisfy { ($0["count"] as! Int) > 0 }, "no empty range bins")
  print("lv1c summary ok")
}

func testAssembleDegenerateInputs() {
  // No walls, no fit, no grid: everything is reported as unavailable, nothing crashes, JSON stays valid.
  let out = levelAssemble(grid: LevelGrid(), input: LevelBuildInput())
  check(JSONSerialization.isValidJSONObject(out), "empty assembly is JSON")
  let reg = out["registration"] as! [String: Any]
  check((reg["live"] as! [String: Any])["available"] as? Bool == false && (reg["processed"] as! [String: Any])["available"] as? Bool == false, "unavailable flags")
  check(out["cellsTotal"] as? Int == 0 && out["gridDropped"] != nil, "empty grid")
  check((out["verticalCheck"] as! [String: Any])["floorDeltaCm"] == nil, "no vertical check key without cells")
  check(numbersAndBooleansOnly(out), "empty assembly: numbers and booleans only")
  // Non-finite numbers in the registration inputs are omitted (and counted), never invalid JSON.
  var input = LevelBuildInput(); input.floorY = .nan; input.floorAreaM2 = .nan
  let nan = levelAssemble(grid: LevelGrid(), input: input)
  check(JSONSerialization.isValidJSONObject(nan) && (nan["nonFiniteSummary"] as! Int) > 0 && numbersAndBooleansOnly(nan), "non-finite summary values omitted")
  check(((nan["placement"] as! [String: Any])["floorYProcessed"]) == nil, "the non-finite key is omitted, not null")
  print("degenerate ok")
}

func testLevelsAndCoverage() {
  func cell(_ ix: Int, _ iz: Int, up: Double?, down: Double? = nil, count: Int = 5) -> LevelCellSummary {
    LevelCellSummary(ix: ix, iz: iz, upCount: up == nil ? 0 : count, downCount: down == nil ? 0 : count, upMedianMm: up, downMedianMm: down, rangeCm: 250, downTiltDeg: 2)
  }
  var cells: [LevelCellSummary] = []
  for ix in 0..<40 { for iz in 0..<20 { cells.append(cell(ix, iz, up: ix < 20 ? 0 : 300)) } }          // two floor levels, 400 cells each
  for ix in 0..<12 { for iz in 0..<12 { cells.append(cell(100 + ix, iz, up: 750)) } }                    // a sofa top at 75 cm
  for ix in 0..<10 { for iz in 0..<10 { cells.append(cell(200 + ix, iz, up: 3)) } }                      // a cell with too few samples
  cells[0].upCount = 2
  let levels = levelPickLevels(cells, up: true, range: -100...600)
  check(levels.count == 2 && levels.contains { abs($0) < 15 } && levels.contains { abs($0 - 300) < 15 }, "floor levels, sofa top excluded: \(levels)")
  let coverage = levelCoverage(cells, up: true, levels: levels, areaM2: 2.0, inside: { x, z in x < 40 * 0.05 })
  check(coverage.cells == 799, "799 cells (one has 2 samples): \(coverage.cells)")
  check(near(coverage.fraction, 799 * 0.0025 / 2.0, 1e-9), "fraction \(coverage.fraction)")
  check(levelCoverage(cells, up: true, levels: [], areaM2: 2, inside: { _, _ in true }).cells == 0, "no levels, no coverage")
  check(levelCoverage(cells, up: true, levels: levels, areaM2: 0, inside: { _, _ in true }).fraction == 0, "zero area")
  let ceiling = levelPickLevels((0..<400).map { cell($0 % 20, $0 / 20, up: nil, down: $0 < 300 ? 2500 : 2390) }, up: false, range: 1800...4500)
  check(ceiling.count == 2 && abs(ceiling[0] - 2500) < 15 && abs(ceiling[1] - 2390) < 15, "ceiling and frame level: \(ceiling)")
  print("levels and coverage ok")
}

// MARK: - LV-2b: the architecture block beside probe.level

func testArchitectureBridge() {
  let level: [String: Any] = ["version": 1, "gridBytes": 40, "grid": ["cells": 1, "ix": [0]]]
  let architecture: [String: Any] = ["version": 1, "frame": "processed", "alignment": ["applied": "live", "evidence": "live.after"],
                                     "floor": ["analysis": "lv2-1", "regions": [["kind": "raised", "polygon": [[0.0, 0.0], [1.0, 0.0], [1.0, 1.0]]]]]]
  // LV-2 4: the block is the TOP-LEVEL `architecture` key. The bridge copy keeps it (JS types declare it) and strips only the grid; the stored scan is unchanged.
  let result: [String: Any] = ["walls": [], "probe": ["setup": 5, "level": level], "architecture": architecture]
  let copy = levelBridgeCopy(result)
  check(NSDictionary(dictionary: copy["architecture"] as! [String: Any]).isEqual(to: architecture), "bridge copy keeps architecture")
  check((((copy["probe"] as! [String: Any])["level"]) as! [String: Any])["grid"] == nil, "grid still stripped")
  check(NSDictionary(dictionary: result["architecture"] as! [String: Any]).isEqual(to: architecture), "the stored result is unchanged")
  let stored = levelScanResultForStorage(result)
  check(stored.valid && stored.removed.isEmpty && stored.result["architecture"] != nil, "valid result: the block is stored")
  // An invalid block is removed on its own: the scan and the probe stay.
  var bad = result
  bad["architecture"] = ["version": 1, "x": Double.nan]
  let fixed = levelScanResultForStorage(bad)
  check(fixed.valid && fixed.removed == ["architecture"] && fixed.result["probe"] != nil && fixed.result["architecture"] == nil, "an invalid block is dropped alone: \(fixed.removed)")
  print("architecture bridge ok")
}

func testArchitectureEndToEnd() {
  // The synthetic room of testAssemble: 4 x 3 m, a 30 cm raised half at x in 3...5; session = processed - 0.25 m in X, + 0.10 m in Y.
  let (grid, live, processed) = syntheticGrid(sessionShiftX: 0.25, sessionDy: 0.10)
  var input = LevelBuildInput()
  input.liveWalls = live; input.processedWalls = processed
  input.liveToProcessed = LevelRigid2D(yaw: 0, pivot: SIMD2(0, 0), translation: SIMD2(0.25, 0))
  input.liveToProcessedDy = -0.10
  input.liveToProcessedInfo = ["available": true, "matchedWalls": 4, "yawDeg": 0.0]
  input.floorY = 0; input.floorAreaM2 = 12; input.floorPolygonSource = 1
  input.floorPolygon = [SIMD2(1, -2), SIMD2(5, -2), SIMD2(5, 1), SIMD2(1, 1)]
  input.insideProcessed = { x, z in x >= 1 && x <= 5 && z >= -2 && z <= 1 }
  let assembled = levelAssembleFull(grid: grid, input: input)
  check(assembled.liveFit != nil && assembled.processedFit != nil && abs(assembled.sessionFloorY - 0.10) < 1e-9, "fits and the session floor Y are returned")
  // floorCells reads the grid like the serialized columns do (shift, Int rounding, the mode split).
  let rows = grid.floorCells(floorY: assembled.sessionFloorY)
  let g = assembled.level["grid"] as! [String: Any]
  let ix0 = (g["origin"] as! [Int])[0], iz0 = (g["origin"] as! [Int])[1]
  let ix = g["ix"] as! [Int], iz = g["iz"] as! [Int], counts = g["upCount"] as! [Int], med = g["upMedianMm"] as! [Int], mad = g["upMadMm"] as! [Int]
  var serialized: [String: (Int, Int, Int)] = [:]
  for i in 0..<ix.count where counts[i] >= 3 { serialized["\(ix[i] + ix0),\(iz[i] + iz0)"] = (counts[i], med[i], mad[i]) }
  check(rows.count == serialized.count && rows.count > 4000, "floorCells holds the same cells as the serialized grid: \(rows.count) vs \(serialized.count)")
  for r in rows {
    let s = serialized["\(r.ix),\(r.iz)"]
    check(s != nil && Double(s!.0) == r.upCount && Double(s!.1) == r.upMedianMm && Double(s!.2) == r.upMadMm, "row \(r.ix),\(r.iz) equals the serialized one")
  }
  var sampling = LevelFloorSampling(); sampling.cell = levelGridCell; sampling.stride = 2; sampling.frames = 10; sampling.seconds = 60
  let built = levelArchitecture(grid: grid, input: input, assembled: assembled, sampling: sampling)
  guard let block = built.block else { check(false, "block built: \(String(describing: built.note))"); return }
  check(JSONSerialization.isValidJSONObject(block) && built.ms < levelFloorBudgetSeconds * 1000, "valid JSON inside the time budget (\(built.ms) ms)")
  let alignment = block["alignment"] as! [String: Any]
  check(alignment["applied"] as? String != "none" && abs((alignment["floorY"] as! Double)) < 1e-9 && abs((alignment["floorYSession"] as! Double) - 0.10) < 1e-9
        && abs((alignment["liveToProcessedDy"] as! Double) + 0.10) < 1e-9, "alignment accepted, floor numbers carried: \(alignment)")
  let floor = block["floor"] as! [String: Any]
  check(floor["unplaced"] as? Bool == false, "placed")
  let regions = floor["regions"] as! [[String: Any]]
  check(regions.count == 1, "one raised region: \(regions.count)")
  if let r = regions.first {
    check(abs((r["elevation"] as! Double) - 0.30) < 0.01, "elevation 30 cm: \(r["elevation"]!)")
    check(abs((r["area"] as! Double) - 6.0) < 0.3, "area about 6 m2: \(r["area"]!)")
    check((r["confidence"] as! String) != "LOW" && r["reachable"] as? Bool == true, "offered and reachable")
    let e = (r["edges"] as! [[String: Any]]).first
    check(e != nil, "the step edge was found")
    if let e = e {
      let a = e["a"] as! [Double], b = e["b"] as! [Double]
      check(abs(a[0] - 3) < 0.1 && abs(b[0] - 3) < 0.1 && abs(hypot(a[0] - b[0], a[1] - b[1]) - 3) < 0.3, "edge on x = 3, about 3 m long: \(a) \(b)")
    }
  }
  // Without the real polygon (wall-edge fallback): unplaced, levels only, no regions.
  var fallback = input; fallback.floorPolygonSource = 2; fallback.floorPolygon = []
  let unplaced = levelArchitecture(grid: grid, input: fallback, assembled: assembled, sampling: sampling).block!["floor"] as! [String: Any]
  check(unplaced["unplaced"] as? Bool == true && (unplaced["regions"] as! [Any]).isEmpty && (unplaced["levels"] as! [Any]).count == 2, "no floor polygon: unplaced with levels")
  // No fit at all (no live -> processed): alignment none, still no trap.
  var noFit = input; noFit.liveToProcessed = nil
  let none = levelArchitecture(grid: grid, input: noFit, assembled: levelAssembleFull(grid: grid, input: noFit), sampling: sampling).block!
  check((none["alignment"] as! [String: Any])["applied"] as? String == "none" && (none["floor"] as? [String: Any])?["unplaced"] as? Bool == true, "no placement: applied none, unplaced")
  // An empty grid and empty input: a block without floor.
  let empty = levelArchitecture(grid: LevelGrid(), input: LevelBuildInput(), assembled: levelAssembleFull(grid: LevelGrid(), input: LevelBuildInput()), sampling: sampling)
  check(empty.block != nil && empty.block!["floor"] == nil, "empty input: block without floor")
  print("architecture end to end ok")
}

@main
struct LevelGridBridgeTests {
  static func main() {
    testSurfacesToWalls(); testInterruption(); testBridgeSplit(); testSanitize(); testStorageValidityGridSetAside()
    testAssemble(); testLv1cSummary(); testAssembleDegenerateInputs(); testLevelsAndCoverage()
    testArchitectureBridge(); testArchitectureEndToEnd()
    print("LevelGridBridgeTests: all checks passed")
  }
}
