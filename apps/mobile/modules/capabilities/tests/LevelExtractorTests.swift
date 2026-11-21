import Foundation

// Host checks for LevelExtractor.swift (LV-2b; docs/tasks/mobile/LV-2-floor-extractor.md section 9, gate G2-parity). Parity: the Python
// reference (lv2_floor.py) ran on SYNTHETIC grids of lv2_synth.py (LevelExtractorParityGen.py, scratch folder, nothing real, nothing in the
// repo); this test feeds the identical inputs to the Swift port and compares. Run through `tests/run-host-tests.sh levelextract`, or by hand:
//   python3 -I -B tests/LevelExtractorParityGen.py "$TMPDIR/lv2b" && xcrun swiftc -D DEBUG -swift-version 5 ios/LevelExtractor.swift \
//     tests/LevelExtractorTests.swift -o "$TMPDIR/lv2b-test" && "$TMPDIR/lv2b-test" "$TMPDIR/lv2b/lv2b-fixtures.json"

var failures: [String] = []
func check(_ condition: Bool, _ message: String, line: Int = #line) {
  if !condition { failures.append("line \(line): \(message)") }
}
func num(_ v: Any?) -> Double? { (v as? NSNumber).map { $0.doubleValue } }
func pt(_ v: Any?) -> LevelFloorPoint? {
  guard let a = v as? [Any], a.count == 2, let x = num(a[0]), let z = num(a[1]) else { return nil }
  return LevelFloorPoint(x, z)
}

// MARK: Tolerances (spec G2-parity: elevation 1 mm, vertices 1 cm; the task's looser numbers are 5 mm and 5 cm for edge length)
let elevationTol = 0.001, polygonTol = 0.01, edgeLengthTol = 0.05, edgeEndTol = 0.05, ratioTol = 0.01, areaRelTol = 0.01

struct Stats {
  var elevation = 0.0, polygon = 0.0, areaRel = 0.0, edgeLength = 0.0, edgeEnd = 0.0, ratio = 0.0, levelElev = 0.0
  var regions = 0, edges = 0, cases = 0
  var snapped = 0, obstacleEnds = 0, snapAngle = 0.0, snapShift = 0.0
}
var stats = Stats()

func segDist(_ p: LevelFloorPoint, _ a: LevelFloorPoint, _ b: LevelFloorPoint) -> Double {
  let vx = b.x - a.x, vz = b.z - a.z, d2 = vx * vx + vz * vz
  let t = d2 <= 1e-18 ? 0 : max(0, min(1, ((p.x - a.x) * vx + (p.z - a.z) * vz) / d2))
  return hypot(p.x - a.x - t * vx, p.z - a.z - t * vz)
}
func ringDist(_ p: LevelFloorPoint, _ ring: [LevelFloorPoint]) -> Double {
  ring.indices.map { segDist(p, ring[$0], ring[($0 + 1) % ring.count]) }.min() ?? .infinity
}
/// Symmetric vertex-to-outline distance (a bound of the Hausdorff distance of the outlines).
func hausdorff(_ a: [LevelFloorPoint], _ b: [LevelFloorPoint]) -> Double {
  max(a.map { ringDist($0, b) }.max() ?? 0, b.map { ringDist($0, a) }.max() ?? 0)
}
func ring(_ v: Any?) -> [LevelFloorPoint] { (v as? [Any] ?? []).compactMap(pt) }

// MARK: Fixture -> input

func parseInput(_ c: [String: Any]) -> LevelFloorInput {
  var input = LevelFloorInput()
  input.cell = num(c["cell"]) ?? 0.05
  func mode(_ v: Any?) -> LevelFloorMode? {
    guard let a = v as? [Any], a.count == 3, let m = num(a[0]), let d = num(a[1]), let n = num(a[2]) else { return nil }
    return LevelFloorMode(mm: m, mad: d, n: n)
  }
  for r in c["cells"] as! [[Any]] {
    input.cells.append(LevelFloorCell(ix: Int(num(r[0])!), iz: Int(num(r[1])!), upCount: num(r[2]), upMedianMm: num(r[3]), upMadMm: num(r[4]), low: mode(r[5]), high: mode(r[6])))
  }
  if let x = c["xf"] as? [String: Any] { input.xf = LevelFloorTransform(yaw: num(x["yaw"])!, tx: num(x["tx"])!, tz: num(x["tz"])!) }
  if let p = c["poly"] as? [Any] { input.floorPolygon = p.compactMap(pt) }
  for w in c["walls"] as! [[Any]] { input.walls.append((pt(w[0])!, pt(w[1])!)) }
  for o in c["objects"] as! [[String: Any]] {
    input.objects.append(LevelFloorObject(category: o["category"] as? String ?? "", centre: pt(o["centre"])!, height: num(o["height"]), rect: ring(o["rect"]),
                                          top: num(o["top"]), vetoed: o["vetoed"] as? Bool ?? false, suggested: o["suggested"] as? Bool ?? false))
  }
  let a = c["align"] as! [String: Any]
  var al = LevelFloorAlign()
  al.applied = a["applied"] as? String ?? "none"
  al.wallPeak = num(a["wallPeak"]) ?? 0; al.wallMad = num(a["wallMad"]) ?? 0; al.matchedFraction = num(a["matchedFraction"]) ?? 0
  al.degenerate = a["degenerate"] as? Bool ?? false
  al.floorY = num(a["floorY"]) ?? 0; al.floorYSession = num(a["floorYSession"]) ?? 0; al.liveToProcessedDy = num(a["liveToProcessedDy"]) ?? 0
  al.evidence = a["evidence"] as? String ?? "none"
  al.pointShare = num(a["pointShare"]) ?? 0; al.medianPeak = num(a["medianPeak"]) ?? 0; al.wallsUsed = Int(num(a["wallsUsed"]) ?? 0); al.normalSpan = num(a["normalSpan"]) ?? 0
  for e in a["wallsExcluded"] as? [[String: Any]] ?? [] {
    al.wallsExcluded.append(LevelFloorExcluded(id: Int(num(e["id"])!), reason: e["reason"] as! String, matched: Int(num(e["matched"]) ?? 0), peak: num(e["peak"]),
                                               partner: num(e["partner"]).map { Int($0) }))
  }
  for k in a["candidates"] as? [[String: Any]] ?? [] { al.candidates.append((k["evidence"] as? String ?? "", k["passed"] as? Bool ?? false, num(k["share"]) ?? 0)) }
  input.align = al
  let s = c["sampling"] as! [String: Any]
  input.sampling = LevelFloorSampling(cell: num(s["cell"]) ?? 0.05, stride: num(s["stride"]) ?? 0, frames: num(s["frames"]) ?? 0, seconds: num(s["seconds"]) ?? 0,
                                      reducedRateSeconds: num(s["reducedRateSeconds"]) ?? 0, segments: num(s["segments"]) ?? 1, cellCapHit: s["cellCapHit"] as? Bool ?? false)
  return input
}

// MARK: Comparison

func compare(_ name: String, _ got: [String: Any], _ want: [String: Any]) {
  func eq(_ what: String, _ a: Any?, _ b: Any?) {
    if let x = a as? String, let y = b as? String { check(x == y, "\(name): \(what) \(x) != \(y)"); return }
    if let x = a as? Bool, let y = b as? Bool, (a is Bool) { check(x == y, "\(name): \(what) \(x) != \(y)"); return }
    if a is NSNull || b is NSNull || a == nil || b == nil { check((a is NSNull || a == nil) && (b is NSNull || b == nil), "\(name): \(what) null mismatch \(String(describing: a)) / \(String(describing: b))"); return }
    if let x = num(a), let y = num(b) { check(abs(x - y) <= 1e-9, "\(name): \(what) \(x) != \(y)"); return }
    check(false, "\(name): \(what) type mismatch")
  }
  func near(_ what: String, _ a: Any?, _ b: Any?, _ tol: Double, _ track: inout Double) {
    guard let x = num(a), let y = num(b) else { check(false, "\(name): \(what) not a number (\(String(describing: a)) / \(String(describing: b)))"); return }
    track = max(track, abs(x - y))
    check(abs(x - y) <= tol, "\(name): \(what) \(x) vs \(y) (tol \(tol))")
  }
  check(Set(got.keys) == Set(want.keys), "\(name): block keys \(got.keys.sorted()) vs \(want.keys.sorted())")
  eq("version", got["version"], want["version"]); eq("frame", got["frame"], want["frame"])
  let gs = got["sampling"] as! [String: Any], ws = want["sampling"] as! [String: Any]
  for k in ws.keys { eq("sampling.\(k)", gs[k], ws[k]) }
  let ga = got["alignment"] as! [String: Any], wa = want["alignment"] as! [String: Any]
  check(Set(ga.keys) == Set(wa.keys), "\(name): alignment keys")
  for k in wa.keys where k != "wallsExcluded" && k != "candidates" {
    if k == "floorDelta" { var t = 0.0; if wa[k] is NSNull { eq("alignment.floorDelta", ga[k], wa[k]) } else { near("alignment.floorDelta", ga[k], wa[k], 1e-4, &t) } } else { eq("alignment.\(k)", ga[k], wa[k]) }
  }
  let gc = ga["candidates"] as? [[String: Any]] ?? [], wc = wa["candidates"] as? [[String: Any]] ?? []
  check(gc.count == wc.count, "\(name): candidates count")
  for (a, b) in zip(gc, wc) { for k in b.keys { eq("candidates.\(k)", a[k], b[k]) } }
  let gx = ga["wallsExcluded"] as! [[String: Any]], wx = wa["wallsExcluded"] as! [[String: Any]]
  check(gx.count == wx.count, "\(name): wallsExcluded count")
  for (a, b) in zip(gx, wx) { for k in b.keys { eq("wallsExcluded.\(k)", a[k], b[k]) } }
  guard let wf = want["floor"] as? [String: Any] else { check(got["floor"] == nil, "\(name): Swift has a floor, Python none"); return }
  guard let gf = got["floor"] as? [String: Any] else { check(false, "\(name): Swift has no floor"); return }
  check(Set(gf.keys) == Set(wf.keys), "\(name): floor keys \(gf.keys.sorted()) vs \(wf.keys.sorted())")
  for k in ["analysis", "unplaced", "belowResolution"] { eq("floor.\(k)", gf[k], wf[k]) }
  var scratch = 0.0
  for k in ["baseOffset", "noiseMad", "coverage", "coverageBaseAndTop"] { near("floor.\(k)", gf[k], wf[k], k.hasPrefix("coverage") ? ratioTol : 1e-3, &stats.ratio) }
  _ = scratch; scratch = 0
  let gl = gf["levels"] as! [[String: Any]], wl = wf["levels"] as! [[String: Any]]
  check(gl.count == wl.count, "\(name): level count \(gl.count) vs \(wl.count)")
  for (a, b) in zip(gl, wl) { near("level.elevation", a["elevation"], b["elevation"], elevationTol, &stats.levelElev); near("level.area", a["area"], b["area"], 0.05, &scratch) }
  let gr = gf["regions"] as! [[String: Any]], wr = wf["regions"] as! [[String: Any]]
  check(gr.count == wr.count, "\(name): region count \(gr.count) vs \(wr.count)")
  for (ri, (a, b)) in zip(gr, wr).enumerated() {
    stats.regions += 1
    let t = "\(name) region \(ri)"
    for k in ["kind", "confidence", "reachable"] { eq("\(t).\(k)", a[k], b[k]) }
    check(a["outlineFallback"] == nil ? b["outlineFallback"] == nil : b["outlineFallback"] != nil, "\(t): outlineFallback")
    near("\(t).elevation", a["elevation"], b["elevation"], elevationTol, &stats.elevation)
    let aa = num(a["area"])!, ba = num(b["area"])!
    let rel = abs(aa - ba) / max(ba, 1e-9)
    stats.areaRel = max(stats.areaRel, rel)
    check(rel <= areaRelTol || abs(aa - ba) < 0.02, "\(t): area \(aa) vs \(ba)")
    for k in ["mad", "coverage", "wallContact", "objectOverlap", "floorBeneath"] { near("\(t).\(k)", a[k], b[k], k == "mad" ? 1e-3 : ratioTol, &stats.ratio) }
    near("\(t).samples", a["samples"], b["samples"], 0, &scratch)
    let h = hausdorff(ring(a["polygon"]), ring(b["polygon"]))
    stats.polygon = max(stats.polygon, h)
    check(h <= polygonTol, "\(t): polygon distance \(h) m")
    let gh = a["holes"] as! [[Any]], wh = b["holes"] as! [[Any]]
    check(gh.count == wh.count, "\(t): hole count")
    for (x, y) in zip(gh, wh) { check(hausdorff(ring(x), ring(y)) <= polygonTol, "\(t): hole distance") }
    let ge = a["edges"] as! [[String: Any]], we = b["edges"] as! [[String: Any]]
    check(ge.count == we.count, "\(t): edge count \(ge.count) vs \(we.count)")
    for (ei, (x, y)) in zip(ge, we).enumerated() {
      stats.edges += 1
      let et = "\(t) edge \(ei)"
      let xa = pt(x["a"])!, xb = pt(x["b"])!, ya = pt(y["a"])!, yb = pt(y["b"])!
      let lx = hypot(xb.x - xa.x, xb.z - xa.z), ly = hypot(yb.x - ya.x, yb.z - ya.z)
      stats.edgeLength = max(stats.edgeLength, abs(lx - ly))
      check(abs(lx - ly) <= edgeLengthTol, "\(et): length \(lx) vs \(ly)")
      let end = max(hypot(xa.x - ya.x, xa.z - ya.z) + hypot(xb.x - yb.x, xb.z - yb.z), 0)
      let endSwapped = hypot(xa.x - yb.x, xa.z - yb.z) + hypot(xb.x - ya.x, xb.z - ya.z)
      let e = min(end, endSwapped) / 2
      stats.edgeEnd = max(stats.edgeEnd, e)
      check(e <= edgeEndTol, "\(et): end points differ by \(e) m")
      near("\(et).observed", x["observed"], y["observed"], ratioTol * 2, &stats.ratio)
      near("\(et).observedLength", x["observedLength"], y["observedLength"], edgeLengthTol, &scratch)
      near("\(et).inferredLength", x["inferredLength"], y["inferredLength"], edgeLengthTol, &scratch)
      near("\(et).toElevation", x["toElevation"], y["toElevation"], elevationTol, &scratch)
      check((x["endKinds"] as? [String]) == (y["endKinds"] as? [String]), "\(et): endKinds \(String(describing: x["endKinds"])) vs \(String(describing: y["endKinds"]))")
      check(x["riser"] is NSNull && y["riser"] is NSNull, "\(et): riser is null")
      // Rev 8: the snap and the obstacle ends: key presence, numbers and faces
      check(Set(x.keys) == Set(y.keys), "\(et): edge keys \(x.keys.sorted()) vs \(y.keys.sorted())")
      check((x["snapped"] as? Bool) == (y["snapped"] as? Bool), "\(et): snapped")
      if y["snapped"] != nil {
        stats.snapped += 1
        near("\(et).snapAngleDeg", x["snapAngleDeg"], y["snapAngleDeg"], 0.01, &stats.snapAngle)
        let sx = x["snapShifts"] as? [Any] ?? [], sy = y["snapShifts"] as? [Any] ?? []
        check(sx.count == sy.count, "\(et): snapShifts count")
        for (p, q) in zip(sx, sy) { near("\(et).snapShifts", p, q, 1e-3, &stats.snapShift) }
      }
      if let fy = y["obstacleFaces"] as? [Any] {
        let fx = x["obstacleFaces"] as? [Any] ?? []
        check(fx.count == fy.count, "\(et): obstacleFaces count")
        for (p, q) in zip(fx, fy) {
          if q is NSNull { check(p is NSNull, "\(et): obstacleFaces null"); continue }
          stats.obstacleEnds += 1
          let pp = ring(p), qq = ring(q)
          check(pp.count == 2 && qq.count == 2, "\(et): obstacleFaces points")
          if pp.count == 2 && qq.count == 2 { for (m, n) in zip(pp, qq) { stats.snapShift = max(stats.snapShift, hypot(m.x - n.x, m.z - n.z)); check(hypot(m.x - n.x, m.z - n.z) <= 1e-3, "\(et): obstacleFaces point \(m) vs \(n)") } }
        }
        let tx = (x["obstacleTypes"] as? [Any] ?? []).map { $0 as? String }, ty = (y["obstacleTypes"] as? [Any] ?? []).map { $0 as? String }
        check(tx == ty, "\(et): obstacleTypes \(tx) vs \(ty)")
        // TREAD_TOP_TOL_M 0.15 (provisional): a tread box 12 cm above the step is a tread (the edge ends on the wall stub), one 19 cm above is a flight
        if t.hasPrefix("stub_tread_in") { check(tx.contains("wall") && !tx.contains("stairs"), "\(et): tread box inside the tolerance ends on the wall \(tx)") }
        if t.hasPrefix("stub_tread_out") { check(tx.contains("stairs"), "\(et): box above the tolerance stops the edge \(tx)") }
      } else { check(x["obstacleFaces"] == nil, "\(et): Swift has obstacleFaces, Python none") }
    }
  }
  let gu = gf["unknown"] as! [[Any]], wu = wf["unknown"] as! [[Any]]
  check(gu.count == wu.count, "\(name): unknown count \(gu.count) vs \(wu.count)")
  for (x, y) in zip(gu, wu) { check(hausdorff(ring(x), ring(y)) <= polygonTol, "\(name): unknown patch distance") }
  let gp = gf["ramps"] as! [[String: Any]], wp = wf["ramps"] as! [[String: Any]]
  check(gp.count == wp.count, "\(name): ramp count \(gp.count) vs \(wp.count)")
  for (x, y) in zip(gp, wp) {
    check(hausdorff(ring(x["polygon"]), ring(y["polygon"])) <= polygonTol, "\(name): ramp polygon distance")
    near("ramp.low", x["low"], y["low"], elevationTol, &scratch); near("ramp.high", x["high"], y["high"], elevationTol, &scratch)
  }
  let gb = gf["boxChecks"] as! [[String: Any]], wb = wf["boxChecks"] as! [[String: Any]]
  check(gb.count == wb.count, "\(name): boxChecks count")
  for (x, y) in zip(gb, wb) {
    near("box.height", x["height"], y["height"], 1e-3, &scratch); near("box.observed", x["observed"], y["observed"], ratioTol, &scratch)
    for k in ["elevation", "spread"] { if y[k] is NSNull { check(x[k] is NSNull, "\(name): box.\(k) null") } else { near("box.\(k)", x[k], y[k], elevationTol, &scratch) } }
  }
}

// MARK: Tests

func testConstants(_ fx: [String: Any]) {
  let want = (fx["constants"] as! [String: Any]).mapValues { num($0)! }
  check(Set(want.keys) == Set(levelFloorConstants.keys), "constant names differ: python-only \(Set(want.keys).subtracting(levelFloorConstants.keys).sorted()) swift-only \(Set(levelFloorConstants.keys).subtracting(want.keys).sorted())")
  for (k, v) in want where levelFloorConstants[k] != nil { check(levelFloorConstants[k]! == v, "constant \(k): swift \(levelFloorConstants[k]!) python \(v)") }
}

func testGates(_ fx: [String: Any]) {
  var n = 0
  for g in fx["gates"] as! [[String: Any]] {
    n += 1
    let walls = (g["walls"] as! [[String: Any]]).map { LevelFloorGateWall(id: num($0["id"]).map { Int($0) }, matched: num($0["matched"]), peakCm: num($0["peakCm"]), madCm: num($0["madCm"])) }
    var geo: [Int: (LevelFloorPoint, LevelFloorPoint)]?
    if let m = g["geometry"] as? [String: Any] { geo = [:]; for (k, v) in m { let a = v as! [Any]; geo![Int(k)!] = (pt(a[0])!, pt(a[1])!) } }
    let got = levelFloorAlignmentGate(walls: walls, geometry: geo, matchedFraction: num(g["matched"]), normalSpan: num(g["span"]))
    let want = g["result"] as! [String: Any]
    let t = "gate \(n)"
    check(got.passed == (want["passed"] as! Bool), "\(t): passed \(got.passed) \(got.failed)")
    check(got.failed == (want["failed"] as! [String]), "\(t): failed \(got.failed) vs \(want["failed"]!)")
    for (k, v) in [("share", got.share), ("medianPeak", got.medianPeak), ("maxPeak", got.maxPeak), ("maxMad", got.maxMad), ("normalSpan", got.normalSpan)] { check(abs(v - num(want[k])!) < 1e-9, "\(t): \(k) \(v) vs \(want[k]!)") }
    check(got.used == (want["used"] as! [Int]), "\(t): used")
    let we = want["excluded"] as! [[String: Any]]
    check(got.excluded.count == we.count, "\(t): excluded count")
    for (a, b) in zip(got.excluded, we) {
      check(a.id == Int(num(b["id"])!) && a.reason == (b["reason"] as! String) && a.matched == Int(num(b["matched"])!), "\(t): excluded \(a.id)")
      check(a.peak == num(b["peak"]) && a.partner == num(b["partner"]).map { Int($0) }, "\(t): excluded peak/partner \(a.id)")
    }
  }
  check(n >= 20, "gate fixtures present (\(n))")
}

func testChooser() {
  // Candidates A (processed.before) fails, C (live.after) and B (processed.after) pass: the larger inlier share wins, a tie the smaller median.
  func walls(_ peaks: [Double], matched: Double = 800) -> [LevelFloorGateWall] { peaks.enumerated().map { LevelFloorGateWall(id: $0.offset, matched: matched, peakCm: $0.element, madCm: 1.0) } }
  let sq: [Int: (LevelFloorPoint, LevelFloorPoint)] = [0: (LevelFloorPoint(0, 0), LevelFloorPoint(5, 0)), 1: (LevelFloorPoint(5, 0), LevelFloorPoint(5, 3)),
                                                      2: (LevelFloorPoint(5, 3), LevelFloorPoint(0, 3)), 3: (LevelFloorPoint(0, 3), LevelFloorPoint(0, 0))]
  let xa = LevelFloorTransform(yaw: 0.1, tx: 1, tz: 2), xb = LevelFloorTransform(yaw: 0.2, tx: 3, tz: 4), xc = LevelFloorTransform(yaw: 0.3, tx: 5, tz: 6)
  let a = LevelFloorGateCandidate(applied: "live", evidence: "processed.before", xf: xa, walls: walls([40, 41, 38, 39]), geometry: sq, degenerate: false, matchedFraction: 0.8, normalSpan: 90)
  var c = LevelFloorGateCandidate(applied: "live", evidence: "live.after", xf: xb, walls: walls([1, 2, 1, 2]), geometry: nil, degenerate: false, matchedFraction: 0.8, normalSpan: 90)
  var b = LevelFloorGateCandidate(applied: "processed", evidence: "processed.after", xf: xc, walls: walls([1, 2, 1, 2]), geometry: sq, degenerate: false, matchedFraction: 0.8, normalSpan: 90)
  var r = levelFloorChooseAlignment([a, c, b], fallback: nil, floorY: 0.12, floorYSession: 0.11, liveToProcessedDy: 0.01)
  check(r.align.applied == "processed" && r.align.evidence == "processed.after" && r.xf?.tx == 5, "Rev 8: a passing processed candidate wins even at a tie: \(r.align.evidence)")
  check(r.align.candidates.map { $0.passed } == [false, true, true], "candidates passed flags")
  // live has the larger share (5 of 6) but processed passes (3 of 4): processed
  c.walls = (walls([1, 1, 1, 1, 1], matched: 400) + [LevelFloorGateWall(id: 9, matched: 400, peakCm: 130, madCm: 1.0)])
  b.walls = walls([1, 1, 1, 40], matched: 400)
  r = levelFloorChooseAlignment([a, c, b], fallback: nil, floorY: 0.12, floorYSession: 0.11, liveToProcessedDy: 0.01)
  check(r.align.applied == "processed" && r.xf?.tx == 5 && r.align.candidates.count == 3 && abs(r.align.candidates[1].share - 5.0 / 6.0) < 1e-3, "live has the larger share, processed passes: processed")
  // processed fails (1 of 4), live passes: live
  b.walls = walls([1, 40, 40, 40], matched: 400)
  r = levelFloorChooseAlignment([a, c, b], fallback: nil, floorY: 0.12, floorYSession: 0.11, liveToProcessedDy: 0.01)
  check(r.align.applied == "live" && r.align.evidence == "live.after" && r.xf?.tx == 3 && r.align.candidates.map { $0.passed } == [false, true, false], "processed fails: live")
  b.walls = walls([1, 2, 1, 2]); c.walls = walls([1, 2, 1, 2])
  c.applied = "live"
  r = levelFloorChooseAlignment([a], fallback: nil, floorY: 0.12, floorYSession: 0.11, liveToProcessedDy: 0.01)
  check(r.align.applied == "none" && r.xf?.tx == 1 && r.align.evidence == "processed.before" && r.align.wallsExcluded.count == 4, "none passing: applied none with the first candidate's numbers")
  r = levelFloorChooseAlignment([], fallback: xa, floorY: 0.12, floorYSession: 0.11, liveToProcessedDy: 0.01)
  check(r.align.applied == "none" && r.xf?.tx == 1 && r.align.evidence == "none", "no candidate: none, the fallback transform")
  check(r.align.floorY == 0.12 && r.align.floorYSession == 0.11 && r.align.liveToProcessedDy == 0.01, "floor numbers carried")
}

func testLargestFloor() {
  func rect(_ x0: Double, _ z0: Double, _ x1: Double, _ z1: Double) -> [LevelFloorPoint] { [LevelFloorPoint(x0, z0), LevelFloorPoint(x1, z0), LevelFloorPoint(x1, z1), LevelFloorPoint(x0, z1)] }
  // A long thin strip along the diagonal (10 m x 0.8 m = 8 m2, bounding box 7 x 7) against a compact 3 x 3 m floor (9 m2).
  let s = 0.5.squareRoot(), strip = [(0.0, 0.0), (10.0, 0.0), (10.0, 0.8), (0.0, 0.8)].map { LevelFloorPoint(($0.0 - $0.1) * s, ($0.0 + $0.1) * s) }
  check(levelFloorLargestPolygon([strip, rect(0, 0, 3, 3)]) == 1, "the compact larger floor wins over a long thin one")
  check(levelFloorLargestPolygon([rect(0, 0, 3, 3), strip]) == 0, "order does not matter")
  check(levelFloorLargestPolygon([rect(0, 0, 2, 2), rect(5, 5, 7, 7)]) == 0, "a tie keeps the first")
  check(levelFloorLargestPolygon([[LevelFloorPoint(0, 0), LevelFloorPoint(1, 0)], [LevelFloorPoint(.nan, 0), LevelFloorPoint(1, 0), LevelFloorPoint(1, 1)]]) == nil, "too few points or non-finite: none")
  check(levelFloorLargestPolygon([]) == nil, "no floors")
  // The deadline: an expired clock gives no block at all (never a half block).
  var input = LevelFloorInput()
  input.cells = (0..<400).map { LevelFloorCell(ix: $0 % 20, iz: $0 / 20, upCount: 10, upMedianMm: 0, upMadMm: 3, low: nil, high: nil) }
  input.xf = LevelFloorTransform(yaw: 0, tx: 0, tz: 0); input.floorPolygon = rect(0, 0, 1, 1)
  input.align.applied = "live"
  input.expired = { true }
  let out = levelFloorExtract(input)
  check(out.block == nil && out.error == "deadline", "expired: no block (\(String(describing: out.error)))")
  input.expired = { false }
  check(levelFloorExtract(input).block != nil, "not expired: a block")
}

func testRobustness() {
  var empty = LevelFloorInput()
  var out = levelFloorExtract(empty)
  check(out.block != nil && (out.block!["floor"] == nil) && out.notes == ["unplaced: no usable fit"] || out.notes.contains("no cells"), "empty input: a block without floor (\(out.notes))")
  empty.cells = [LevelFloorCell(ix: 0, iz: 0, upCount: .nan, upMedianMm: .infinity, upMadMm: nil, low: nil, high: nil)]
  out = levelFloorExtract(empty)
  check(out.block != nil && out.block!["floor"] == nil, "non-finite cells: no floor, no trap")
  var bad = LevelFloorInput()
  bad.align.floorY = .nan; bad.sampling.seconds = .infinity
  bad.cells = (0..<20).map { LevelFloorCell(ix: $0, iz: 0, upCount: 10, upMedianMm: 0, upMadMm: 3, low: nil, high: nil) }
  out = levelFloorExtract(bad)
  check(out.block != nil && JSONSerialization.isValidJSONObject(out.block!), "non-finite alignment numbers are replaced: the block is valid JSON")
}

@main
struct LevelExtractorTests {
  static func main() {
    guard CommandLine.arguments.count > 1, let data = FileManager.default.contents(atPath: CommandLine.arguments[1]),
          let fx = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] else {
      print("usage: LevelExtractorTests <lv2b-fixtures.json> (made by LevelExtractorParityGen.py)"); exit(2)
    }
    testConstants(fx)
    testGates(fx)
    testChooser()
    testLargestFloor()
    testRobustness()
    let cases = fx["cases"] as! [[String: Any]]
    var worst: (String, Double) = ("", 0)
    for c in cases {
      let name = c["name"] as! String
      let t0 = Date()
      let out = levelFloorExtract(parseInput(c))
      let ms = Date().timeIntervalSince(t0) * 1000
      if ms > worst.1 { worst = (name, ms) }
      stats.cases += 1
      guard let block = out.block, let want = c["block"] as? [String: Any] else { check(false, "\(name): block missing (swift \(out.block != nil), python \(c["block"] is [String: Any]))"); continue }
      compare(name, block, want)
      let d = c["diag"] as! [String: Any]
      let wl = (d["levelsMm"] as? [Any] ?? []).compactMap { num($0) }
      check(out.levelsMm == wl, "\(name): levels mm \(out.levelsMm) vs \(wl)")
      if let b = num(d["baseMm"]) { check(out.baseMm == b, "\(name): base mm \(String(describing: out.baseMm)) vs \(b)") }
      if let n = num(d["noiseMm"]) { check(abs((out.noiseMm ?? -1) - n) < 1e-9, "\(name): noise mm") }
      if let j = num(d["joinMm"]) { check(abs((out.joinMm ?? -1) - j) < 1e-9, "\(name): join mm") }
      check(out.regionLowRules == (d["lowRules"] as! [[String]]), "\(name): low rules \(out.regionLowRules) vs \(d["lowRules"]!)")
      check(out.regionCaps == (d["caps"] as! [[String]]), "\(name): caps \(out.regionCaps) vs \(d["caps"]!)")
      let wo = d["obstacles"] as? [[String: Any]] ?? []
      check(out.obstacles.count == wo.count, "\(name): obstacle faces \(out.obstacles.count) vs \(wo.count)")
      for (g, w) in zip(out.obstacles, wo) {
        let wa = (w["a"] as! [Any]).compactMap { num($0) }, wb = (w["b"] as! [Any]).compactMap { num($0) }
        check(g.type == (w["type"] as! String) && g.a == wa && g.b == wb, "\(name): obstacle face \(g) vs \(w)")
      }
    }
    print(String(format: "parity: %d cases, %d regions, %d edges: max elevation diff %.4f m (level %.4f), outline distance %.4f m, area rel %.4f, edge length diff %.4f m, edge end diff %.4f m, ratio diff %.4f; slowest case %@ %.0f ms",
                 stats.cases, stats.regions, stats.edges, stats.elevation, stats.levelElev, stats.polygon, stats.areaRel, stats.edgeLength, stats.edgeEnd, stats.ratio, worst.0, worst.1))
    print(String(format: "rev 8: %d snapped edges (max angle diff %.4f deg), %d obstacle ends (max shift / face point diff %.5f m)", stats.snapped, stats.snapAngle, stats.obstacleEnds, stats.snapShift))
    if cases.contains(where: { ($0["name"] as? String) == "stub_edge" }) { check(stats.snapped >= 8 && stats.obstacleEnds >= 6, "Rev 8 cases are present in the fixtures (snapped \(stats.snapped), obstacle ends \(stats.obstacleEnds))") }
    if !failures.isEmpty {
      for f in failures.prefix(60) { print("FAIL \(f)") }
      print("\(failures.count) failures")
      exit(1)
    }
    print("LevelExtractorTests: all checks passed")
  }
}
