import CoreGraphics
import Foundation
import simd

// M9-1d A2: the detector no longer builds boxes for RoomPlan categories; it votes a sub-type label (wardrobe, TV unit,
// kitchen cabinet, sideboard) onto the RoomPlan box that the detection overlaps in the image. Pure (no RoomPlan, ARKit or
// UIKit) so the host-side runner tests it. Numbers only: no frame, pixel or buffer is read, kept or logged here.

enum RoomVote {
  static let minScore: Float = 0.5
  /// A RoomPlan-class detection at or above this score that matches no RoomPlan object is an orphan (logged, never a box here).
  static let orphanScore: Float = 0.7
  /// A mirror, frame or glass detection at or above this score vetoes votes whose centre lies inside it.
  static let vetoScore: Float = 0.7
  static let minCorners = 6
  static let minDistance: Float = 0.5
  static let maxDistance: Float = 6
  static let minVisibleShare: Float = 0.5
  static let minObjectHeight: Float = 0.1
  static let matchIoU: CGFloat = 0.35
  static let matchContainment: CGFloat = 0.75
  static let matchAreaRatio: ClosedRange<CGFloat> = 0.25...4
  static let minN = 3
  static let minBins = 2
  static let minShare: Float = 0.6
  static let minMeanScore: Float = 0.6
  static let highShare: Float = 0.75
  static let highN = 5
  static let highBins = 3
  static let maxOrphanRows = 20
  /// Mirror, frame and glass classes of the 2D veto (a reflection of furniture sits inside them).
  static let vetoClasses: Set<String> = ["mirror", "painting_frame", "glass_door"]
  static let televisionKey = "electronics.television"
  static var settingsJSON: [String: Any] {
    ["minScore": minScore, "orphanScore": orphanScore, "vetoScore": vetoScore, "minCorners": minCorners, "distance": [minDistance, maxDistance],
     "minVisibleShare": minVisibleShare, "minObjectHeight": minObjectHeight, "matchIoU": matchIoU, "matchContainment": matchContainment,
     "matchAreaRatio": [matchAreaRatio.lowerBound, matchAreaRatio.upperBound], "minN": minN, "minBins": minBins, "minShare": minShare,
     "minMeanScore": minMeanScore, "highShare": highShare, "highN": highN, "highBins": highBins]
  }
}

/// One RoomPlan-class detection of a frame, rect normalised by the sensor size (0...1).
struct RoomVoteDetection {
  let cls: String
  let key: String
  /// RoomPlan categories this class may label (`RoomDetectorClass.roomPlanCategories`).
  let categories: Set<String>
  let score: Float
  let rect: CGRect
}

struct RoomVoteInput {
  let t: Double
  let camera: RoomCropCamera
  /// Live RoomPlan objects (also the occluders), walls, and the doors/windows/openings as thin boxes.
  let objects: [RoomColorObject]
  let walls: [RoomColorWallPlane]
  let openings: [RoomColorObject]
  let votes: [RoomVoteDetection]
  /// Normalised rects of same-frame mirror/frame/glass detections with score >= 0.7.
  let vetoRects: [CGRect]
}

struct RoomVoteKeyTally {
  let compatible: Bool
  var n = 0
  var weight: Float = 0
  var maxScore: Float = 0
  var sumScore: Float = 0
  var bins = Set<Int>()
}

struct RoomObjectVoteState {
  var category: String
  /// Frames in which the object got at least one matched detection / passed the projection and visibility gates.
  var frames = 0
  var visibleFrames = 0
  var bins = Set<Int>()
  var tallies: [String: RoomVoteKeyTally] = [:]
}

struct RoomVoteWinner: Equatable {
  let key: String
  let share: Float
  let n: Int
  let bins: Int
  let meanScore: Float
  let tier: String
}

struct RoomVoteStats {
  var frames = 0
  /// Detections at or above the vote floor that reached matching (before veto).
  var detections = 0
  var vetoed = 0
  var unmatched = 0
  /// Matched, but the object already took a vote for that key in the frame.
  var claimed = 0
  var conflicts = 0
  var orphanFrames = 0
}

/// Normalised, clipped image rect of the object's box (>= 6 of 8 corners in front, camera 0.5 to 6 m away), or nil.
func roomVoteProjectedRect(_ object: RoomColorObject, camera: RoomCropCamera) -> CGRect? {
  let corners = roomCropProjectCorners(object, camera: camera).compactMap { $0 }
  guard corners.count >= RoomVote.minCorners, camera.resolution.x > 0, camera.resolution.y > 0 else { return nil }
  let distance = simd_distance(camera.position, object.centre)
  guard distance.isFinite, distance >= RoomVote.minDistance, distance <= RoomVote.maxDistance else { return nil }
  let xs = corners.map { $0.x / camera.resolution.x }, ys = corners.map { $0.y / camera.resolution.y }
  let box = CGRect(x: CGFloat(xs.min()!), y: CGFloat(ys.min()!), width: CGFloat(xs.max()! - xs.min()!), height: CGFloat(ys.max()! - ys.min()!))
  let clipped = box.intersection(CGRect(x: 0, y: 0, width: 1, height: 1))
  guard !clipped.isNull, clipped.width > 0, clipped.height > 0 else { return nil }
  return clipped
}

/// IoU and whether the pair matches: IoU >= 0.35, or the smaller rect is >= 75 % inside the larger with area ratio
/// (detection / object) within [0.25, 4].
func roomVoteMatch(detection: CGRect, object: CGRect) -> (iou: CGFloat, matched: Bool) {
  let inter = detection.intersection(object)
  guard !inter.isNull else { return (0, false) }
  let area = inter.width * inter.height, a = detection.width * detection.height, b = object.width * object.height
  guard a > 0, b > 0, area > 0 else { return (0, false) }
  let iou = area / (a + b - area)
  if iou >= RoomVote.matchIoU { return (iou, true) }
  let containment = area / min(a, b), ratio = a / b
  return (iou, containment >= RoomVote.matchContainment && RoomVote.matchAreaRatio.contains(ratio))
}

/// Label decision for one object: the compatible key with the most weight; `share` is its weight over all matched keys,
/// conflicting ones included, so a noisy object cannot win. Commits when n >= 3, bins >= 2, share >= 0.6, mean score >= 0.6;
/// `high` when share >= 0.75, n >= 5 and bins >= 3, else `low`. `reason` is `committed` or the first failing gate.
func roomVoteDecide(_ state: RoomObjectVoteState) -> (winner: RoomVoteWinner?, reason: String) {
  let total = state.tallies.values.reduce(Float(0)) { $0 + $1.weight }
  guard !state.tallies.isEmpty else { return (nil, state.visibleFrames > 0 ? "noSupport" : "notVisible") }
  guard let best = state.tallies.filter({ $0.value.compatible }).max(by: { $0.value.weight < $1.value.weight || ($0.value.weight == $1.value.weight && $0.key > $1.key) }) else {
    return (nil, "noCompatible")
  }
  let tally = best.value, share = total > 0 ? tally.weight / total : 0
  let mean = tally.n > 0 ? tally.sumScore / Float(tally.n) : 0
  if tally.n < RoomVote.minN { return (nil, "n") }
  if tally.bins.count < RoomVote.minBins { return (nil, "bins") }
  if share < RoomVote.minShare { return (nil, "share") }
  if mean < RoomVote.minMeanScore { return (nil, "score") }
  let high = share >= RoomVote.highShare && tally.n >= RoomVote.highN && tally.bins.count >= RoomVote.highBins
  return (RoomVoteWinner(key: best.key, share: share, n: tally.n, bins: tally.bins.count, meanScore: mean, tier: high ? "high" : "low"), "committed")
}

struct RoomObjectVoteBoard {
  private(set) var states: [String: RoomObjectVoteState] = [:]
  private(set) var stats = RoomVoteStats()
  private(set) var orphans: [[String: Any]] = []

  mutating func process(_ input: RoomVoteInput) {
    stats.frames += 1
    let camera = input.camera
    var views: [(object: RoomColorObject, rect: CGRect, share: Float, bin: Int)] = []
    for object in input.objects where object.size.y >= RoomVote.minObjectHeight {
      guard let rect = roomVoteProjectedRect(object, camera: camera) else { continue }
      let share = roomCropVisibleShare(roomCropFacePoints(object, camera: camera.position)) {
        roomColorOccluded($0, camera: camera.position, ownObject: object.id, skipObjects: false, objects: input.objects, walls: input.walls)
      }
      guard share >= RoomVote.minVisibleShare else { continue }
      states[object.id, default: RoomObjectVoteState(category: object.category)].visibleFrames += 1
      views.append((object, rect, share, roomCropAzimuthBin(object, camera: camera.position)))
    }
    guard !input.votes.isEmpty else { return }
    // Live doors, windows and openings: projected rect and the camera distance to the opening's centre.
    let openings: [(rect: CGRect, distance: Float)] = input.openings.compactMap { o in
      roomVoteProjectedRect(o, camera: camera).map { ($0, simd_distance(camera.position, o.centre)) }
    }
    let televisionRects = views.filter { $0.object.category == "television" }.map(\.rect)
    var claimed = Set<String>(), voted: [String: Int] = [:]
    for d in input.votes.sorted(by: { $0.score != $1.score ? $0.score > $1.score : $0.cls < $1.cls }) where d.score >= RoomVote.minScore {
      stats.detections += 1
      let centre = CGPoint(x: d.rect.midX, y: d.rect.midY)
      // Mirror/frame/glass detections veto. A RoomPlan television vetoes everything except a television or a storage label
      // (a TV unit stands under the TV, its box centre can sit inside the TV rect).
      if input.vetoRects.contains(where: { $0.contains(centre) })
        || (d.key != RoomVote.televisionKey && !d.key.hasPrefix("storage.") && televisionRects.contains(where: { $0.contains(centre) })) {
        stats.vetoed += 1; continue
      }
      var best: (index: Int, iou: CGFloat, quality: CGFloat)?
      for (index, view) in views.enumerated() {
        let m = roomVoteMatch(detection: d.rect, object: view.rect)
        guard m.matched else { continue }
        let quality = m.iou * CGFloat(view.share)
        if best == nil || quality > best!.quality { best = (index, m.iou, quality) }
      }
      // A reflection sits behind the glass: inside an opening's rect it only vetoes when the opening is nearer to the camera
      // than the matched object (a wardrobe in front of a window is real); with no matched object, the opening decides alone.
      let seenIn = openings.filter { $0.rect.contains(centre) }
      if !seenIn.isEmpty {
        let objectDistance = best.map { simd_distance(camera.position, views[$0.index].object.centre) }
        if objectDistance == nil || seenIn.contains(where: { $0.distance < objectDistance! }) { stats.vetoed += 1; continue }
      }
      guard let best else {
        stats.unmatched += 1
        if d.score >= RoomVote.orphanScore {
          stats.orphanFrames += 1
          // Deterministic reservoir sample: the 20 rows are spread over the whole scan, not its first seconds.
          let row: [String: Any] = ["t": input.t, "cls": d.cls, "score": d.score, "box": [d.rect.minX, d.rect.minY, d.rect.maxX, d.rect.maxY]]
          if orphans.count < RoomVote.maxOrphanRows { orphans.append(row) }
          else {
            var z = UInt64(stats.orphanFrames) &* 0x9E3779B97F4A7C15
            z = (z ^ (z >> 30)) &* 0xBF58476D1CE4E5B9; z = (z ^ (z >> 27)) &* 0x94D049BB133111EB; z ^= z >> 31
            let slot = Int(z % UInt64(stats.orphanFrames))
            if slot < RoomVote.maxOrphanRows { orphans[slot] = row }
          }
        }
        continue
      }
      let view = views[best.index], claim = view.object.id + "|" + d.key
      guard claimed.insert(claim).inserted else { stats.claimed += 1; continue }
      let compatible = d.categories.contains(view.object.category)
      if !compatible { stats.conflicts += 1 }
      var state = states[view.object.id] ?? RoomObjectVoteState(category: view.object.category)
      var tally = state.tallies[d.key] ?? RoomVoteKeyTally(compatible: compatible)
      tally.n += 1
      tally.weight += d.score * Float(max(best.iou, RoomVote.matchIoU)) * view.share
      tally.maxScore = max(tally.maxScore, d.score); tally.sumScore += d.score
      tally.bins.insert(view.bin)
      state.tallies[d.key] = tally
      state.bins.insert(view.bin)
      states[view.object.id] = state
      voted[view.object.id] = view.bin
    }
    for id in voted.keys { states[id]?.frames += 1 }
  }

  /// One row per live object (final frozen list plus any object seen earlier), in id order. `liveId` is rewritten to the
  /// processed identifier by `roomVoteRemap` at Done.
  func rows(final: [RoomColorObject]) -> [[String: Any]] {
    var all = states
    for object in final where all[object.id] == nil { all[object.id] = RoomObjectVoteState(category: object.category) }
    let small = Set(final.filter { $0.size.y < RoomVote.minObjectHeight }.map(\.id))
    return all.keys.sorted().map { id in
      let state = all[id]!
      let decision = small.contains(id) ? (winner: nil as RoomVoteWinner?, reason: "tooSmall") : roomVoteDecide(state)
      func tallyRows(_ compatible: Bool) -> [[String: Any]] {
        state.tallies.filter { $0.value.compatible == compatible }.sorted { $0.key < $1.key }.map { key, tally in
          var row: [String: Any] = ["key": key, "n": tally.n, "weight": tally.weight]
          if compatible { row["maxScore"] = tally.maxScore; row["bins"] = tally.bins.count }
          return row
        }
      }
      var row: [String: Any] = ["liveId": id, "category": state.category, "frames": state.frames, "bins": state.bins.count,
        "visibleFrames": state.visibleFrames, "keys": tallyRows(true), "conflicts": tallyRows(false), "reason": decision.reason]
      row["winner"] = decision.winner.map { ["key": $0.key, "share": $0.share, "n": $0.n, "bins": $0.bins, "tier": $0.tier] as [String: Any] } ?? NSNull()
      return row
    }
  }

  /// `stats.votes` of the raw scan (`unsupportedObjects` counts `noSupport` rows).
  func statsJSON(rows: [[String: Any]], suppressedRoomPlan: Int, costMs: [String: Any]) -> [String: Any] {
    ["frames": stats.frames, "detections": stats.detections, "vetoed": stats.vetoed, "unmatched": stats.unmatched, "claimed": stats.claimed,
     "conflicts": stats.conflicts, "suppressedRoomPlan": suppressedRoomPlan, "orphanFrames": stats.orphanFrames,
     "unsupportedObjects": rows.filter { ($0["reason"] as? String) == "noSupport" }.count,
     "committed": rows.filter { ($0["reason"] as? String) == "committed" }.count, "costMs": costMs]
  }
}

/// A3: adds the processed identifier (`id`, next to `liveId`) with the same live -> processed mapping the crop recorder uses at Done.
/// Rows of live objects that have no processed counterpart are dropped and counted.
func roomVoteRemap(rows: [[String: Any]], mapping: [String: String]) -> (rows: [[String: Any]], unmatched: Int) {
  var kept: [[String: Any]] = [], unmatched = 0
  for var row in rows {
    guard let live = row["liveId"] as? String, let processed = mapping[live] else { unmatched += 1; continue }
    row["id"] = processed  // `liveId` stays: liveObjects, roomPlanOverlaps and roomPlanOrphans use live ids, so a replay needs the map
    kept.append(row)
  }
  return (kept, unmatched)
}

/// Doors, windows and openings as thin boxes for the 2D veto (a reflection seen through them is not a RoomPlan object).
func roomVoteOpeningBox(id: String, transform: simd_float4x4, dimensions: SIMD3<Float>) -> RoomColorObject {
  RoomColorObject(id: id, category: "opening", transform: transform, size: SIMD3(dimensions.x, dimensions.y, max(dimensions.z, 0.1)))
}

/// A live RoomPlan object as a raw-scan row (A4 `liveObjects`): the column-major transform (16 numbers) and dimensions.
func roomVoteObjectRow(_ object: RoomColorObject) -> [String: Any] {
  let t = object.transform
  let matrix: [Float] = [t.columns.0, t.columns.1, t.columns.2, t.columns.3].flatMap { [$0.x, $0.y, $0.z, $0.w] }
  return ["id": object.id, "category": object.category, "transform": matrix, "dimensions": [object.size.x, object.size.y, object.size.z]]
}

/// M9-1d A1: pairs of live RoomPlan objects whose footprints (axis-aligned bounds of the box's horizontal corners) overlap by
/// IoU >= 0.8 (RoomPlan's own `oven` + `stove` at one spot). Logged only; RoomPlan geometry is never edited. At most 10 rows.
func detectorRoomPlanOverlaps(_ objects: [RoomColorObject]) -> [[String: Any]] {
  func bounds(_ o: RoomColorObject) -> CGRect? {
    let corners = roomCropCorners(o)
    guard corners.allSatisfy({ c in (0..<3).allSatisfy { c[$0].isFinite } }) else { return nil }
    let xs = corners.map(\.x), zs = corners.map(\.z)
    return CGRect(x: CGFloat(xs.min()!), y: CGFloat(zs.min()!), width: CGFloat(xs.max()! - xs.min()!), height: CGFloat(zs.max()! - zs.min()!))
  }
  let rects = objects.map(bounds)
  var rows: [[String: Any]] = []
  for i in objects.indices { for j in objects.indices where j > i {
    guard rows.count < 10, let a = rects[i], let b = rects[j] else { continue }
    let iou = detectorIoU(a, b)
    if iou >= 0.8 { rows.append(["a": objects[i].id, "b": objects[j].id, "categories": [objects[i].category, objects[j].category], "iou": iou]) }
  } }
  return rows
}

/// The Done-time step of the detector block (completeScan): rows that hold world points get their processed position
/// (`clusters`, `detections`, `observations`), `fit` records the match and the rigid fit itself (A4: poses and liveObjects stay in
/// the live frame and are moved offline with it), and `roomPlanVotes` gain their processed `id` next to `liveId` (A3); live
/// objects without a processed counterpart are dropped and counted in `stats.votes.votesUnmatched`.
func detectorFinishBlock(_ block: [String: Any], matches: [RoomWallMatch], fit: RoomRigidFit?, liveToProcessed: [String: String]) -> [String: Any] {
  var result = block
  for key in ["clusters", "detections", "observations", "depthTracks"] {
    if let rows = result[key] as? [[String: Any]] { result[key] = detectorApplyFit(rows: rows, fit: fit) }
  }
  var fitJSON: [String: Any] = ["matchedWalls": matches.count, "byIdentifier": matches.filter { $0.byIdentifier }.count, "applied": fit != nil]
  if let fit { fitJSON["yaw"] = fit.yaw; fitJSON["tx"] = fit.translationX; fitJSON["ty"] = fit.translationY; fitJSON["tz"] = fit.translationZ; fitJSON["rms"] = fit.rms }
  result["fit"] = fitJSON
  if let rows = result["roomPlanVotes"] as? [[String: Any]] {
    let remapped = roomVoteRemap(rows: rows, mapping: liveToProcessed)
    result["roomPlanVotes"] = remapped.rows
    var stats = result["stats"] as? [String: Any] ?? [:]
    var voteStats = stats["votes"] as? [String: Any] ?? [:]
    voteStats["votesUnmatched"] = remapped.unmatched
    stats["votes"] = voteStats; result["stats"] = stats
  }
  return result
}
