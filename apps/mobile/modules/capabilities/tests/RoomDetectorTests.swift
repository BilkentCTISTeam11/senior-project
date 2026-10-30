import Foundation
import AppleArchive
import CoreGraphics
import CoreML
import CoreVideo
import System
import simd

@main
struct RoomDetectorTests {
  static func main() async throws {
    func near(_ a: CGPoint, _ b: CGPoint) { assert(abs(a.x - b.x) < 0.001 && abs(a.y - b.y) < 0.001) }
    let expected = [CGPoint(x: 240, y: 80), CGPoint(x: 80, y: 560), CGPoint(x: 80, y: 80), CGPoint(x: 560, y: 240)]
    for (index, orientation) in DetectorOrientation.allCases.enumerated() {
      let g = DetectorGeometry(width: 8, height: 4, orientation: orientation)
      let marker = CGPoint(x: 1, y: 1)
      near(marker.applying(g.transform), expected[index])
      near(marker.applying(g.transform).applying(g.transform.inverted()), marker)
      let box = CGRect(x: 20, y: 40, width: 60, height: 100)
      near(g.sensorAnchor(box, key: "lighting.chandelier", anchor: "CEILING").applying(g.transform), CGPoint(x: 50, y: 40))
      near(g.sensorAnchor(box, key: "seating.chair", anchor: "FLOOR").applying(g.transform), CGPoint(x: 50, y: 140))
      near(g.sensorAnchor(box, key: "decor.mirror", anchor: "WALL").applying(g.transform), CGPoint(x: 50, y: 90))
      for key in ["lighting.ceiling", "lighting.spotlight", "lighting.track", "textiles.rug"] {
        near(g.sensorAnchor(box, key: key, anchor: "CEILING").applying(g.transform), CGPoint(x: 50, y: 90))
      }
    }
    assert(detectorResultFresh(timestamp: 10, now: 10.5))
    assert(!detectorResultFresh(timestamp: 10, now: 12))
    assert(!detectorResultFresh(timestamp: .nan, now: 12))
    assert(detectorFreshness(effectiveRate: 2) == 1)
    assert(detectorFreshness(effectiveRate: 1) == 1.5)
    assert(detectorFreshness(effectiveRate: 0) == 1)
    assert(detectorResultFresh(timestamp: 10, now: 11.25, effectiveRate: 1))
    assert(!detectorResultFresh(timestamp: 10, now: 11.25, effectiveRate: 2))
    assert(!detectorResultFresh(timestamp: 10, now: 11.6, effectiveRate: 1))
    assert(detectorClassesFromJSON(nil) == nil)
    assert(detectorClassesFromJSON("not json") == nil)
    assert(detectorClassesFromJSON(String(repeating: " ", count: 65537)) == nil)
    assert(detectorClassesFromJSON("[]")?.count == 0)
    assert(detectorClassesFromJSON("[{\"cls\":\"spotlight\",\"key\":\"lighting.spotlight\",\"name\":\"Spot\",\"anchors\":[\"CEILING\"],\"roomPlanDuplicate\":false}]")?.count == 1)
    // Non-square box + asymmetric intrinsics/resolution catch swapped sensor-axis sizes.
    for orientation in DetectorOrientation.allCases {
      let g = DetectorGeometry(width: 800,height: 400,orientation: orientation)
      let fx: Float = 1000, fy: Float = 600
      let box = CGRect(x: 0,y: 0,width: 80,height: 160)
      let size = g.uprightSize(box, distance: 2, resolution: CGSize(width: 1600,height: 800),fx: fx,fy: fy)
      let expected = g.swapsAxes ? SIMD2<Float>(2.0 / 3, 0.8) : SIMD2<Float>(0.4, 4.0 / 3)
      assert(simd_length(size - expected) < 0.0001)
    }
    // Adaptive frame sampling must retain late rows far beyond the caps, with exact drop counts.
    for (capacity, batchSize) in [(16,1), (60,7), (1500,1), (3000,20)] {
      var log = DetectorRowLog(capacity: capacity)
      let totalFrames = 20000
      for frame in 1...totalFrames {
        log.append(frame: frame, rows: (0..<batchSize).map { ["t": frame, "n": $0, "post": 2.5] })
        assert(log.rows.count <= capacity)
        if frame < capacity / (2 * batchSize) { assert(log.interval == 1 && log.rowsDropped == 0) }
      }
      let rows = log.rows
      let times = rows.map { $0["t"] as! Int }
      assert(log.interval > 1 && times.min()! < totalFrames / 2 && times.max()! > totalFrames * 3 / 4)
      assert(log.rowsDropped == totalFrames * batchSize - rows.count)
      assert(rows.allSatisfy { $0["post"] as? Double == 2.5 })
    }
    // Optional arguments: a compiled model path, and `--bundle <dir>` holding a real `.aar` + model.json (read-only).
    let arguments = Array(CommandLine.arguments.dropFirst())
    let bundleIndex = arguments.firstIndex(of: "--bundle")
    let bundle = bundleIndex.flatMap { arguments.indices.contains($0 + 1) ? arguments[$0 + 1] : nil }
    if let modelPath = arguments.first, !modelPath.hasPrefix("--") {
      let config = MLModelConfiguration(); config.computeUnits = .cpuOnly
      let model = try MLModel(contentsOf: URL(fileURLWithPath: modelPath), configuration: config)
      guard let names = detectorModelLabels(model.modelDescription) else { fatalError("MODEL_CONTRACT") }
      print("Local model contract passed; class count: \(names.count)")
    }
    assert(!detectorContract(labels: ["chair"], inputSize: "640x640", letterbox: nil, image: [640,640], boxes: [1,1,4], scores: [1,1,1]))
    let contractLabels = ["chair", "table"]
    assert(detectorContract(labels: contractLabels, inputSize: "640x640", letterbox: "bottom-right, padding 114", image: [640, 640], boxes: [1, 8400, 4], scores: [1, 8400, 2]))
    for (labels, input, image, boxes, scores) in [([], "640x640", [640,640], [1,8400,4], [1,8400,2]),
      (contractLabels,"320x320",[640,640],[1,8400,4],[1,8400,2]), (contractLabels,"640x640",[],[1,8400,4],[1,8400,2]),
      (contractLabels,"640x640",[640,640],[],[1,8400,2]), (contractLabels,"640x640",[640,640],[1,8400,4],[1,8400,3]),
      (contractLabels,"640x640",[640,640],[1,8400,4],[1,8401,2])] {
      assert(!detectorContract(labels: labels, inputSize: input, letterbox: "bottom-right, padding 114", image: image, boxes: boxes, scores: scores))
    }
    assert(detectorPercentile([], 0.95) == nil)
    assert(detectorPercentile([.nan, .infinity], 0.5) == nil)
    assert(detectorPercentile((1...100).map(Double.init), 0.95) == 95)
    let rawBoxes: [[Float]] = [[50,50,40,40],[51,50,40,40],[50,50,40,40],[500,500,10,10],[20,20,-1,10]]
    let rawScores: [[Float]] = [[0.9,0.8],[0.8,0.2],[0.1,0.7],[0.9,0.1],[0.9,0.1]]
    let decoded = detectorDecode(anchors: 5, classes: 2, image: CGRect(x: 0,y: 0,width: 640,height: 320), box: { rawBoxes[$0][$1] }, score: { rawScores[$0][$1] })
    assert(decoded.count == 2 && decoded.map(\.cls) == [0,1])
    assert(detectorNMS((0..<30).map { DetectorBox(cls: $0, score: 1, rect: CGRect(x: 0,y: 0,width: 1,height: 1)) }).count == 20)
    let entry = RoomDetectorClass(cls: "chandelier", key: "lighting.chandelier", name: "Avize", anchors: ["CEILING"], roomPlanDuplicate: false)
    for (surface, radius) in [("ceiling", Float(0.35)), ("wall",0.4),("floor",0.6)] {
      var c: [DetectorCluster] = []
      detectorFuse(&c, cls: entry.cls, entry: entry, point: .zero, size: SIMD2(1,2), score: 0.6, surface: surface, surfaceId: "wall-id")
      detectorFuse(&c, cls: entry.cls, entry: entry, point: SIMD3(radius - 0.01,0,0), size: SIMD2(3,4), score: 0.8, surface: surface, surfaceId: "wall-id")
      assert(c.count == 1 && c[0].n == 2 && c[0].size == SIMD2(2,3))
      detectorFuse(&c, cls: entry.cls, entry: entry, point: SIMD3(2 * radius,0,0), size: .zero, score: 0.7, surface: surface, surfaceId: nil)
      assert(c.count == 2)
    }
    var c = DetectorCluster(cls: entry.cls, entry: entry, surface: "ceiling", surfaceId: nil)
    c.add(point: .zero,size: .zero,score: 0.8)
    assert(c.reason(manual: [],slots: 40) == "observations")
    c.add(point: .zero,size: .zero,score: 0.4); c.add(point: .zero,size: .zero,score: 0.4)
    assert(c.reason(manual: [],slots: 40) == "eligible")
    assert(c.reason(manual: [],slots: 0) == "limit")
    assert(c.reason(manual: [DetectorManualPoint(key: entry.key!,position: SIMD3(0.49,0,0))],slots: 40) == "manualProximity")
    assert(c.reason(manual: [DetectorManualPoint(key: entry.key!,position: SIMD3(0.51,0,0))],slots: 40) == "eligible")
    c.maxScore = 0.69; assert(c.reason(manual: [],slots: 40) == "score"); c.maxScore = 0.8
    let duplicate = RoomDetectorClass(cls: "chair", key: "seating.chair", name: "Chair", anchors: ["FLOOR"], roomPlanDuplicate: true)
    var d = DetectorCluster(cls: "chair",entry: duplicate,surface: "floor",surfaceId: nil)
    for _ in 0..<40 { d.add(point: .zero,size: .zero,score: 0.9) }
    assert(d.points.count == 30 && d.n == 40 && d.reason(manual: [],slots: 40) == "roomPlanDuplicate")
    let wrongSurface = DetectorCluster(cls: entry.cls,entry: entry,surface: "floor",surfaceId: nil,n: 3,maxScore: 0.8)
    assert(wrongSurface.reason(manual: [],slots: 40) == "surface")
    // Only synthetic buffers: never a camera sample. Inspect assertions only; no pixel output/artifacts.
    var source: CVPixelBuffer?
    assert(CVPixelBufferCreate(nil, 8, 4, kCVPixelFormatType_32BGRA, [kCVPixelBufferIOSurfacePropertiesKey: [:]] as CFDictionary, &source) == kCVReturnSuccess)
    let input = source!
    CVPixelBufferLockBaseAddress(input, [])
    let bytes = CVPixelBufferGetBaseAddress(input)!.assumingMemoryBound(to: UInt8.self), stride = CVPixelBufferGetBytesPerRow(input)
    for y in 0..<4 { for x in 0..<8 {
      let offset = y * stride + 4 * x
      bytes[offset] = 0; bytes[offset+1] = 0; bytes[offset+2] = x == 1 && y == 1 ? 255 : 0; bytes[offset+3] = 255
    } }
    CVPixelBufferUnlockBaseAddress(input, [])
    let renderer = DetectorRenderer()
    for orientation in DetectorOrientation.allCases {
      let geometry = DetectorGeometry(width: 8,height: 4,orientation: orientation)
      let output = renderer.render(input,geometry: geometry)!
      CVPixelBufferLockBaseAddress(output, .readOnly)
      let p = CVPixelBufferGetBaseAddress(output)!.assumingMemoryBound(to: UInt8.self), rowStride = CVPixelBufferGetBytesPerRow(output)
      let marker = CGPoint(x: 1.5,y: 1.5).applying(geometry.transform)
      let offset = Int(marker.y) * rowStride + Int(marker.x) * 4
      assert(p[offset+2] > 240 && p[offset] < 5)
      let padding = 600 * rowStride + 600 * 4
      for channel in 0..<3 { assert(abs(Int(p[padding+channel]) - 114) <= 1) }
      CVPixelBufferUnlockBaseAddress(output, .readOnly)
    }
    // Live floors can exist with no usable corners. Exercise the production geometry on the host.
    let corners: [simd_float3] = [SIMD3(-2,-1.5,-2), SIMD3(2,-1.5,-2), SIMD3(2,-1.5,2), SIMD3(-2,-1.5,2)]
    let polygon = corners.map { SIMD2($0.x, $0.z) }
    let edges = placementPolygonEdges(polygon)
    assert(placementPolygonArea(polygon) == 16 && placementPolygonUsable(polygon))
    assert(placementPolygonArea(polygon.reversed()) == 16)
    assert(placementPolygonContains(.zero, edges: edges))
    assert(!placementPolygonContains(SIMD2(2.2,0), edges: edges))
    assert(abs(placementPolygonEdgeDistance(SIMD2(2.2,0), edges: edges) - 0.2) < 0.0001)
    assert(placementPolygonEdgeDistance(SIMD2(3,0), edges: edges) == 1)
    assert(!placementPolygonContains(.zero, edges: []))
    assert(placementPolygonEdgeDistance(.zero, edges: []).isInfinite)
    assert(placementPolygonEdgeDistance(SIMD2(1,0), edges: [(.zero,.zero)]) == 1)
    for invalid in [Array(polygon.prefix(2)), [SIMD2<Float>(0,0),SIMD2(1,0),SIMD2(2,0)],
                    [SIMD2<Float>(0,0),SIMD2(0.4,0),SIMD2(0,0.4)],
                    [SIMD2<Float>(.nan,0),SIMD2(1,0),SIMD2(0,1)]] {
      assert(!placementPolygonUsable(invalid))
    }
    assert(placementPolygonUsable([SIMD2<Float>(0,0),SIMD2(1,0),SIMD2(0,1)])) // Exactly 0.5 m².
    let walls = [(0.0,-2.0,0.0), (2.0,0.0,Double.pi / 2), (0.0,2.0,0.0), (-2.0,0.0,Double.pi / 2)].map { x,z,yaw in
      RoomWallSnapshot(identifier: UUID().uuidString, x: x, y: 0, z: z, yaw: yaw, width: 4, height: 3, depth: 0.1)
    }
    let validRoom = PlacementRoom(walls: walls, floorCorners: corners, floors: 1)
    for invalid in [[], Array(corners.prefix(1)), Array(corners.prefix(2)),
                    [SIMD3<Float>(0,-8,0),SIMD3(0.4,-8,0),SIMD3(0,-8,0.4)]] {
      let room = PlacementRoom(walls: walls, floorCorners: invalid, floors: 1)
      assert(room.polygonSource == "walls" && room.edges.count == 4 && room.wallEdges.count == 4)
      assert(room.floor == -1.5 && room.ceiling == 1.5 && room.contains(.zero))
      for direction: Float in [-1,1] {
        let hits = room.planes(PlacementRay(origin: .zero, direction: SIMD3(0,direction,0)))
        assert(hits.count == 1 && hits[0].kind == (direction < 0 ? .floor : .ceiling))
        assert(room.planeIntersections(PlacementRay(origin: .zero, direction: SIMD3(0,direction,0)))[0].acceptedBy == .walls)
      }
    }
    let smallRoom = PlacementRoom(walls: walls, floorCorners: corners.map { SIMD3($0.x / 2,$0.y,$0.z / 2) }, floors: 1)
    assert(smallRoom.polygonSource == "floor" && smallRoom.wallEdges.count == 4)
    func vertical(_ x: Float, _ up: Bool = false) -> PlacementRay {
      PlacementRay(origin: SIMD3(x,0,0), direction: SIMD3(0,up ? 1 : -1,0))
    }
    assert(validRoom.planeIntersections(vertical(0))[0].acceptedBy == .polygon)
    assert(smallRoom.planeIntersections(vertical(1.5))[0].acceptedBy == .walls)
    for up in [false,true] {
      assert(validRoom.planeIntersections(vertical(2.2,up))[0].acceptedBy == .margin)
      assert(validRoom.planes(vertical(3,up)).isEmpty)
      assert(PlacementRoom(walls: []).planes(vertical(0,up)).isEmpty)
    }
    // snap still requires the primary polygon and its existing 0.25 m tolerance.
    assert(validRoom.snap(SIMD3(0,-1.4,0), origin: .zero)?.kind == .floor)
    assert(smallRoom.snap(SIMD3(1.5,-1.4,0), origin: .zero) == nil)
    assert(validRoom.snap(SIMD3(0,-1.2,0), origin: .zero) == nil)
    var debug = DetectorPlacementDebug()
    for t in 0..<1000 { debug.sample(validRoom, t: Double(t)) }
    assert(debug.liveRooms.count == 40)
    assert(debug.liveRooms.first!["t"] as! Double == 0 && debug.liveRooms.last!["t"] as! Double == 390)
    for pair in zip(debug.liveRooms,debug.liveRooms.dropFirst()) {
      assert((pair.1["t"] as! Double) - (pair.0["t"] as! Double) >= 10)
    }
    for (room,x,up) in [(validRoom,Float(0),false),(smallRoom,1.5,false),(validRoom,2.2,true)] {
      let intersections = room.planeIntersections(vertical(x,up))
      debug.record(t: 1, cls: "chair", intersections: intersections, wallHits: 1, selected: intersections[0].hit)
    }
    for t in 0..<100 {
      debug.record(t: Double(t), cls: "chair", intersections: validRoom.planeIntersections(vertical(3,t % 2 == 0)), wallHits: 0, selected: nil)
    }
    assert(debug.rays == 103 && debug.floorPlaneHits == 52 && debug.ceilingPlaneHits == 51)
    assert(debug.floorAccepted == 2 && debug.ceilingAccepted == 1 && debug.wallHits == 3 && debug.noHit == 100)
    assert(debug.acceptedBy == ["polygon":1,"walls":1,"margin":1] && debug.rejectedRays.count == 40)
    assert(debug.rejectedRays.first!["edgeDistance"] as! Float == 1)
    assert(JSONSerialization.isValidJSONObject(detectorBoundedJSON(["placementDebug": debug.json])!))
    // Synthetic tensors only: independent dtypes, padded strides and IOSurface backing.
    func tensor(_ values: [[Float]], type: MLMultiArrayDataType, pixelBacked: Bool = false) throws -> MLMultiArray {
      let array: MLMultiArray
      if pixelBacked {
        var buffer: CVPixelBuffer?
        assert(CVPixelBufferCreate(nil,values[0].count,values.count,kCVPixelFormatType_OneComponent16Half,
          [kCVPixelBufferIOSurfacePropertiesKey: [:]] as CFDictionary,&buffer) == kCVReturnSuccess)
        array = MLMultiArray(pixelBuffer: buffer!,shape: [1,NSNumber(value: values.count),NSNumber(value: values[0].count)])
      } else {
        let storage = UnsafeMutableRawPointer.allocate(byteCount: 512, alignment: 8)
        storage.initializeMemory(as: UInt8.self, repeating: 0, count: 512)
        array = try MLMultiArray(dataPointer: storage, shape: [1,NSNumber(value: values.count),NSNumber(value: values[0].count)],dataType: type,strides: [64,16,3],deallocator: { $0.deallocate() })
      }
      array.withUnsafeMutableBytes { bytes, strides in
        for a in values.indices { for c in values[a].indices {
          let offset = a * strides[1] + c * strides[2]
          if type == .float16 { bytes.baseAddress!.assumingMemoryBound(to: UInt16.self)[offset] = Float16(values[a][c]).bitPattern }
          else { bytes.baseAddress!.assumingMemoryBound(to: Float.self)[offset] = values[a][c] }
        } }
      }
      return array
    }
    for boxType in [MLMultiArrayDataType.float16,.float32] { for scoreType in [MLMultiArrayDataType.float16,.float32] {
      let b = try tensor([[50,50,40,40],[51,50,40,40]],type: boxType)
      let s = try tensor([[0.2,0.75],[0.1,0.6]],type: scoreType)
      let result = detectorDecodeArrays(boxes: b,scores: s,classes: 2,image: CGRect(x: 0,y: 0,width: 640,height: 320))
      assert(result.count == 1 && result[0].cls == 1 && result[0].score == 0.75)
    } }
    let pixelBoxes = try tensor([[50,50,40,40],[51,50,40,40]],type: .float16,pixelBacked: true)
    let pixelScores = try tensor([[0.2,0.75],[0.1,0.6]],type: .float16,pixelBacked: true)
    let pixelDecoded = detectorDecodeArrays(boxes: pixelBoxes,scores: pixelScores,classes: 2,image: CGRect(x: 0,y: 0,width: 640,height: 320))
    assert(pixelDecoded.count == 1 && pixelDecoded[0].score == 0.75)
    // Contiguous vector path must match the scalar decoder, including ties/nonfinite scores.
    func contiguous(_ values: [[Float]], type: MLMultiArrayDataType) throws -> MLMultiArray {
      let result = try MLMultiArray(shape: [1,NSNumber(value: values.count),NSNumber(value: values[0].count)], dataType: type)
      result.withUnsafeMutableBytes { bytes, strides in
        for a in values.indices { for c in values[a].indices {
          let i = a * strides[1] + c * strides[2]
          if type == .float16 { bytes.baseAddress!.assumingMemoryBound(to: UInt16.self)[i] = Float16(values[a][c]).bitPattern }
          else { bytes.baseAddress!.assumingMemoryBound(to: Float.self)[i] = values[a][c] }
        } }
      }
      return result
    }
    let decodeImage = CGRect(x: 0,y: 0,width: 640,height: 320)
    let decoder = DetectorArrayDecoder()
    for type in [MLMultiArrayDataType.float16,.float32] {
      for scoreRows: [[Float]] in [rawScores, [[0.75,0.75],[0.5,0.25],[0.25,0.25],[0.9,0.1],[0.9,0.1]],
        [[.nan,0.75],[.infinity,0.5],[0.25,-.infinity],[.nan,.nan],[0.9,0.1]]] {
        let b = try contiguous(rawBoxes,type: type), s = try contiguous(scoreRows,type: type)
        let reference = detectorDecode(anchors: 5,classes: 2,image: decodeImage,box: { rawBoxes[$0][$1] },score: { scoreRows[$0][$1] })
        let actual = detectorDecodeArrays(boxes: b,scores: s,classes: 2,image: decodeImage,decoder: decoder)
        assert(actual.count == reference.count)
        for (a,b) in zip(actual,reference) { assert(a.cls == b.cls && a.rect == b.rect && abs(a.score - b.score) < 0.001) }
      }
    }
    // Timing excludes synthetic tensor creation and includes bulk Float16 conversion + NMS.
    let largeBoxes = (0..<8400).map { a -> [Float] in [Float(a % 32) * 20 + 10,Float(a / 32 % 16) * 20 + 10,8,8] }
    let largeScores = (0..<8400).map { a -> [Float] in
      var row = [Float](repeating: 0.125, count: 61)
      if a % 37 == 0 { row[a % 61] = 0.75 }
      return row
    }
    let timingBoxes = try contiguous(largeBoxes,type: .float16), timingScores = try contiguous(largeScores,type: .float16)
    let expectedLarge = detectorDecode(anchors: 8400,classes: 61,image: decodeImage,box: { largeBoxes[$0][$1] },score: { largeScores[$0][$1] })
    var timings: [Double] = []
    for _ in 0..<10 {
      let start = ProcessInfo.processInfo.systemUptime
      let actual = detectorDecodeArrays(boxes: timingBoxes,scores: timingScores,classes: 61,image: decodeImage,decoder: decoder)
      timings.append((ProcessInfo.processInfo.systemUptime - start) * 1000)
      assert(actual.count == 20 && actual.map(\.cls) == expectedLarge.map(\.cls))
    }
    let maximumMs = timings.max()!
    print(String(format: "Synthetic Float16 1×8400×61 decode, -Onone: max %.3f ms (10 runs; limit 15 ms)", maximumMs))
    assert(maximumMs <= 15)
    // Different detector classes sharing a taxonomy key must remain separate.
    var spots: [DetectorCluster] = []
    let spotlight = RoomDetectorClass(cls: "spotlight",key: "lighting.spotlight",name: "Spot",anchors: ["CEILING"],roomPlanDuplicate: false)
    let surfaceSpotlight = RoomDetectorClass(cls: "surface_spotlight",key: "lighting.spotlight",name: "Spot",anchors: ["CEILING"],roomPlanDuplicate: false)
    for e in [spotlight,surfaceSpotlight,spotlight] {
      detectorFuse(&spots,cls: e.cls,entry: e,point: .zero,size: SIMD2(1,2),score: 0.8,surface: "ceiling",surfaceId: nil)
    }
    assert(spots.count == 2 && spots[0].n == 2 && spots[1].n == 1)
    // Live -> processed positions reuse the real mark fit, for clusters and placed detections.
    let fit = RoomRigidFit(yaw: .pi / 2, translationX: 10, translationY: 2, translationZ: -3, rms: 0)
    let liveRows: [[String: Any]] = [
      ["cls": "spotlight", "position": [Float(1), 2, 3]],
      ["t": 1, "placed": ["surface": "ceiling", "position": [Double(1), 2, 3]]],
      ["position": [NSNumber(value: 1), NSNumber(value: 2), NSNumber(value: 3)]],
      ["cls": "unplaced"], ["position": [1, 2]], ["position": [true, false, true]],
    ]
    let fitted = detectorApplyFit(rows: liveRows, fit: fit)
    for row in [fitted[0], fitted[1]["placed"] as! [String: Any], fitted[2]] {
      let processed = row["processedPosition"] as! [Float]
      assert(simd_length(SIMD3(processed[0], processed[1], processed[2]) - SIMD3(13, 4, -4)) < 0.0001)
      assert((row["position"] as! [NSNumber]).map(\.intValue) == [1, 2, 3])
    }
    assert(fitted[0]["cls"] as? String == "spotlight")
    assert((fitted[1]["placed"] as! [String: Any])["surface"] as? String == "ceiling")
    for row in fitted.suffix(3) { assert(row["processedPosition"] == nil) }
    let unfitted = detectorApplyFit(rows: liveRows, fit: nil)
    assert(unfitted[0]["processedPosition"] is NSNull)
    assert((unfitted[1]["placed"] as! [String: Any])["processedPosition"] is NSNull)
    for bad in [Double.nan, Double.infinity, -Double.infinity, Double.greatestFiniteMagnitude] {
      let rows = detectorApplyFit(rows: [["position": [1, bad, 3],
        "placed": ["position": [bad, 2, 3]], "processedPosition": [1, 2, 3]]], fit: fit)
      assert(rows[0]["position"] == nil && rows[0]["processedPosition"] == nil)
      let placed = rows[0]["placed"] as! [String: Any]
      assert(placed["position"] == nil && placed["processedPosition"] == nil)
      assert(JSONSerialization.isValidJSONObject(rows))
    }
    let overflowFit = RoomRigidFit(yaw: 0, translationX: Double(Float.greatestFiniteMagnitude),
      translationY: 0, translationZ: 0, rms: 0)
    let overflow = detectorApplyFit(rows: [["position": [Float.greatestFiniteMagnitude, 0, 0]]], fit: overflowFit)
    assert(overflow[0]["position"] != nil && overflow[0]["processedPosition"] == nil)
    let processedBlock = detectorBoundedJSON(["clusters": fitted, "detections": unfitted, "bad": Double.nan])!
    assert(processedBlock["bad"] == nil && JSONSerialization.isValidJSONObject(processedBlock))
    let bounded = detectorBoundedJSON(["frames": Array(repeating: ["t": 1], count: 2000), "detections": Array(repeating: ["cls": String(repeating: "x",count: 256)],count: 4000), "bad": Double.nan, "stats": ["p95": NSNull()]])!
    assert(bounded["bad"] == nil && (bounded["frames"] as! [Any]).count <= 1500)
    let sampled = detectorBoundedJSON(["frames": (1...2000).map { ["t": $0] },"stats": ["frameRowsDropped": 7]])!
    let sampledRows = sampled["frames"] as! [[String: Any]]
    assert(sampledRows.first!["t"] as! Int == 1 && sampledRows.last!["t"] as! Int == 2000)
    assert((sampled["stats"] as! [String: Any])["frameRowsDropped"] as! Int == 507)
    assert((bounded["stats"] as! [String: Any])["detectionRowsDropped"] as! Int >= 1000)
    let boundedData = try JSONSerialization.data(withJSONObject: bounded)
    assert(boundedData.count < 1_000_000)
    #if DEBUG
    assert(RoomDetectorMode(option: "gpu") == .gpu)
    #else
    assert(RoomDetectorMode(option: "gpu") == .ane) // The GPU switch is DEBUG-only; Release runs compute units .all.
    #endif
    assert(RoomDetectorMode(option: "ane") == .ane && RoomDetectorMode(option: nil) == .off && RoomDetectorMode(option: "x") == .off)
    print("RoomDetector tests passed (geometry/render, decode/NMS, contract, fusion/gates, statistics, bounded JSON, strided tensors)")
    try await modelStoreTests(bundle: bundle)
  }
}

/// M9-1a Part 2: the downloaded-model store. Only temporary folders under /tmp; never Application Support or the network.
extension RoomDetectorTests {
  final class Counter: @unchecked Sendable {
    private let lock = NSLock(); private var value = 0
    func next() -> Int { lock.lock(); defer { lock.unlock() }; value += 1; return value }
    var count: Int { lock.lock(); defer { lock.unlock() }; return value }
  }
  struct Entry { let type: UInt32; let path: String; var data: Data? = nil; var link: String? = nil; var xattrs: Data? = nil }
  static let D = ArchiveHeader.EntryType.directory.rawValue, F = ArchiveHeader.EntryType.regularFile.rawValue

  /// Writes an lzfse Apple Archive with arbitrary (also hostile) headers, as `aa archive` would encode them.
  static func makeArchive(_ entries: [Entry], at url: URL) throws {
    guard let file = ArchiveByteStream.fileStream(path: FilePath(url.path), mode: .writeOnly, options: [.create, .truncate],
        permissions: FilePermissions(rawValue: 0o644)),
      let compressed = ArchiveByteStream.compressionStream(using: .lzfse, writingTo: file),
      let encoder = ArchiveStream.encodeStream(writingTo: compressed) else { fatalError("archive streams") }
    for entry in entries {
      let header = ArchiveHeader()
      header.append(.uint(key: ArchiveHeader.FieldKey("TYP"), value: UInt64(entry.type)))
      header.append(.string(key: ArchiveHeader.FieldKey("PAT"), value: entry.path))
      if let link = entry.link { header.append(.string(key: ArchiveHeader.FieldKey("LNK"), value: link)) }
      if let data = entry.data { header.append(.blob(key: ArchiveHeader.FieldKey("DAT"), size: UInt64(data.count))) }
      if let xattrs = entry.xattrs { header.append(.blob(key: ArchiveHeader.FieldKey("XAT"), size: UInt64(xattrs.count))) }
      try encoder.writeHeader(header)
      // Blobs follow the header in field order.
      if let data = entry.data { try data.withUnsafeBytes { try encoder.writeBlob(key: ArchiveHeader.FieldKey("DAT"), from: $0) } }
      if let xattrs = entry.xattrs { try xattrs.withUnsafeBytes { try encoder.writeBlob(key: ArchiveHeader.FieldKey("XAT"), from: $0) } }
    }
    try encoder.close(); try compressed.close(); try file.close()
  }
  static func digest(_ url: URL) throws -> String { try detectorFileSha256(url) }
  static func request(version: String = "m9-test", sha256: String, bytes: Int64, classOrder: String = String(repeating: "c", count: 64)) -> DetectorModelRequest {
    DetectorModelRequest(["version": version, "sha256": sha256, "bytes": NSNumber(value: bytes), "classOrderSha256": classOrder,
      "url": "https://bucket.example.test/models/detector/\(version).aar?X-Amz-Signature=secret"], httpOrigin: nil)!
  }

  static func modelStoreTests(bundle: String?) async throws {
    let scratch = URL(fileURLWithPath: "/tmp/keyif-m9-1a-store-" + UUID().uuidString, isDirectory: true)
    try FileManager.default.createDirectory(at: scratch, withIntermediateDirectories: true)
    defer { try? FileManager.default.removeItem(at: scratch) }
    let sha = String(repeating: "a", count: 64), classOrder = String(repeating: "b", count: 64)
    let valid: [String: Any] = ["version": "m42-2026-10-30", "sha256": sha, "bytes": 16_598_384, "classOrderSha256": classOrder,
      "url": "https://account.r2.cloudflarestorage.com/renoda-private/models/detector/m42-2026-10-30.aar?X-Amz-Signature=x"]

    // 1. Input validation runs before any path: sha, version, bytes, https (http only for the Debug dev origin).
    assert(DetectorModelRequest(valid, httpOrigin: nil)?.bytes == 16_598_384)
    func with(_ key: String, _ value: Any?) -> [String: Any] { var copy = valid; copy[key] = value; return copy }
    for bad in ["A" + String(repeating: "a", count: 63), String(repeating: "a", count: 63), String(repeating: "a", count: 65),
                String(repeating: "g", count: 64), "../" + String(repeating: "a", count: 61), ""] {
      assert(DetectorModelRequest(with("sha256", bad), httpOrigin: nil) == nil)
      assert(DetectorModelRequest(with("classOrderSha256", bad), httpOrigin: nil) == nil)
    }
    for bad in ["", "M42", "-m42", ".m42", "m42/x", "m42 x", "m42\n", "ä", String(repeating: "a", count: 65), "../m42"] {
      assert(DetectorModelRequest(with("version", bad), httpOrigin: nil) == nil)
    }
    for good in ["a", "m42-2026-10-30", "m9.yolox-s.e150", String(repeating: "a", count: 64)] {
      assert(DetectorModelRequest(with("version", good), httpOrigin: nil) != nil)
    }
    for bad: Any? in [0, -1, 1.5, Double(DetectorModelRequest.maxBytes) + 1, Double.nan, Double.infinity, NSNumber(value: true), "10", nil] {
      assert(DetectorModelRequest(with("bytes", bad), httpOrigin: nil) == nil)
    }
    assert(DetectorModelRequest(with("bytes", NSNumber(value: DetectorModelRequest.maxBytes)), httpOrigin: nil) != nil)
    for bad in ["http://account.r2.cloudflarestorage.com/x.aar", "file:///tmp/x.aar", "https://user:pass@host.test/x.aar",
                "ftp://host.test/x.aar", "https:///x.aar", "not a url", "/tmp/x.aar"] {
      assert(DetectorModelRequest(with("url", bad), httpOrigin: nil) == nil)
    }
    assert(DetectorModelRequest(with("url", nil), httpOrigin: nil) == nil && DetectorModelRequest(with("version", nil), httpOrigin: nil) == nil)
    let origin = URL(string: "http://192.168.1.20:9000")!
    assert(DetectorModelRequest(with("url", "http://192.168.1.20:9000/keyif-m9-private/x.aar"), httpOrigin: origin) != nil)
    assert(DetectorModelRequest(with("url", "http://192.168.1.20:9001/x.aar"), httpOrigin: origin) == nil)
    assert(DetectorModelRequest(with("url", "http://192.168.1.21:9000/x.aar"), httpOrigin: origin) == nil)
    assert(!detectorDownloadAllowed(URL(string: "http://192.168.1.20:9000/x")!, httpOrigin: URL(string: "https://192.168.1.20:9000")!))
    assert(detectorDebugHTTPOrigin() == nil) // No Info.plist origin on the host; Release never reads it.

    // 2. Archive decoding: only D/F entries under the package root, no traversal, caps before reading.
    let defaults = DetectorArchiveLimits()
    assert(defaults.entries == 200 && defaults.totalBytes == 128 * 1024 * 1024 && defaults.fileBytes == 64 * 1024 * 1024)
    let root = "RenodaDetector.mlpackage"
    let good: [Entry] = [Entry(type: D, path: root), Entry(type: D, path: root + "/Data"),
      Entry(type: F, path: root + "/Data/weight.bin", data: Data([1, 2, 3, 4, 5])), Entry(type: F, path: root + "/Manifest.json", data: Data("{}".utf8)),
      Entry(type: F, path: root + "/Data/empty.bin")]
    func unpack(_ entries: [Entry], limits: DetectorArchiveLimits = DetectorArchiveLimits()) throws -> (URL, URL) {
      let folder = scratch.appendingPathComponent(UUID().uuidString, isDirectory: true)
      let destination = folder.appendingPathComponent("package", isDirectory: true)
      try FileManager.default.createDirectory(at: destination, withIntermediateDirectories: true)
      let archive = folder.appendingPathComponent("model.aar")
      try makeArchive(entries, at: archive)
      return (try detectorUnpackArchive(archive, into: destination, limits: limits), folder)
    }
    let (package, _) = try unpack(good)
    assert(package.lastPathComponent == root)
    let weights = try Data(contentsOf: package.appendingPathComponent("Data/weight.bin"))
    let empty = try Data(contentsOf: package.appendingPathComponent("Data/empty.bin"))
    assert(weights == Data([1, 2, 3, 4, 5]) && empty.isEmpty)
    let permissions = try FileManager.default.attributesOfItem(atPath: package.appendingPathComponent("Manifest.json").path)[.posixPermissions] as! NSNumber
    assert(permissions.intValue == 0o644)
    func refused(_ entries: [Entry], limits: DetectorArchiveLimits = DetectorArchiveLimits(), _ label: String) {
      do { _ = try unpack(entries, limits: limits); fatalError("accepted hostile archive: \(label)") }
      catch let failure as DetectorModelFailure { assert(failure.code == "ARCHIVE_INVALID", label) }
      catch { fatalError("unexpected error for \(label): \(error)") }
    }
    // The path rule itself; AppleArchive's decoder already refuses most of these before our checks run.
    assert(detectorArchivePathComponents(root + "/Data/weight.bin") == [root, "Data", "weight.bin"])
    assert(detectorArchivePathComponents(root) == [root])
    for bad in [root + "/../evil", root + "/Data/../../evil", root + "/..", "/" + root, root + "//x", root + "/./x", root + "/x/",
                "Other.mlpackage/x", "", "..", root + "/a\0b", root + "/" + String(repeating: "a", count: 1024),
                ([root] + Array(repeating: "a", count: 32)).joined(separator: "/")] {
      assert(detectorArchivePathComponents(bad) == nil, bad)
    }
    let base = Array(good.prefix(2))
    refused(base + [Entry(type: F, path: root + "/../evil", data: Data([1]))], "traversal")
    refused(base + [Entry(type: F, path: root + "/Data/../../evil", data: Data([1]))], "dotdot component")
    refused(base + [Entry(type: D, path: root + "/..")], "dotdot directory")
    refused(base + [Entry(type: F, path: "/tmp/keyif-m9-1a-evil", data: Data([1]))], "absolute path")
    refused(base + [Entry(type: F, path: root + "//x", data: Data([1]))], "empty component")
    refused(base + [Entry(type: F, path: root + "/./x", data: Data([1]))], "dot component")
    refused(base + [Entry(type: F, path: root + "/x/", data: Data([1]))], "trailing slash")
    refused(base + [Entry(type: F, path: "Other.mlpackage/x", data: Data([1]))], "foreign root")
    refused([Entry(type: F, path: root + "/x", data: Data([1]))], "file before root")
    refused([Entry(type: D, path: root + "/Data")], "root not first")
    refused(base + [Entry(type: ArchiveHeader.EntryType.link.rawValue, path: root + "/link", link: "/etc/passwd")], "symlink")
    refused(base + [Entry(type: 72, path: root + "/hard", link: root + "/Data")], "hard link")
    refused(base + [Entry(type: ArchiveHeader.EntryType.fifo.rawValue, path: root + "/fifo")], "unknown type")
    refused(base + [Entry(type: D, path: root + "/withData", data: Data([1]))], "directory with data")
    // Security review #2: only DAT may carry bytes (the reviewer's probe declared a 512 MB XAT on the root entry).
    refused([Entry(type: D, path: root, xattrs: Data(repeating: 0, count: 64))] + Array(good.dropFirst()), "xattr blob on the root")
    refused(base + [Entry(type: F, path: root + "/Data/x", data: Data([1]), xattrs: Data([0]))], "xattr blob on a file")
    refused(base + [Entry(type: F, path: root + "/Data/a", data: Data([1])), Entry(type: F, path: root + "/Data/a", data: Data([2]))], "duplicate")
    refused(base + [Entry(type: F, path: root + "/Missing/a", data: Data([1]))], "missing parent")
    refused(good, limits: DetectorArchiveLimits(entries: 4, totalBytes: 1 << 20, fileBytes: 1 << 20), "entry cap")
    _ = try unpack(good, limits: DetectorArchiveLimits(entries: 5, totalBytes: 7, fileBytes: 5)) // Exactly at every cap.
    refused(good, limits: DetectorArchiveLimits(entries: 5, totalBytes: 1 << 20, fileBytes: 4), "per-file cap")
    refused(good, limits: DetectorArchiveLimits(entries: 5, totalBytes: 6, fileBytes: 5), "total cap")
    refused([], "empty archive")
    let garbage = scratch.appendingPathComponent("garbage.aar")
    try Data((0..<4096).map { UInt8(truncatingIfNeeded: $0 &* 31) }).write(to: garbage)
    let garbageDestination = scratch.appendingPathComponent("garbage", isDirectory: true)
    try FileManager.default.createDirectory(at: garbageDestination, withIntermediateDirectories: true)
    do { _ = try detectorUnpackArchive(garbage, into: garbageDestination); fatalError("garbage accepted") }
    catch let failure as DetectorModelFailure { assert(failure.code == "ARCHIVE_INVALID") }
    assert(!FileManager.default.fileExists(atPath: scratch.appendingPathComponent("evil").path))
    assert(!FileManager.default.fileExists(atPath: "/tmp/keyif-m9-1a-evil"))

    // 3. Fetch, size and sha are checked before a single header is decoded.
    let hostile = scratch.appendingPathComponent("hostile.aar")
    try makeArchive(base + [Entry(type: F, path: root + "/../evil", data: Data([1]))], at: hostile)
    let hostileBytes = try (FileManager.default.attributesOfItem(atPath: hostile.path)[.size] as! NSNumber).int64Value
    func copying(_ source: URL, counter: Counter, delay: UInt64 = 0) -> DetectorModelFetch {
      { _, destination in
        _ = counter.next()
        if delay > 0 { try? await Task.sleep(nanoseconds: delay) }
        do { try FileManager.default.copyItem(at: source, to: destination); return nil } catch { return "DOWNLOAD_FAILED" }
      }
    }
    func storeRoot() -> URL { scratch.appendingPathComponent("store-" + UUID().uuidString, isDirectory: true) }
    func store(_ root: URL, _ fetch: @escaping DetectorModelFetch) -> DetectorModelStore {
      DetectorModelStore(root: { try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true); return root },
        fetch: fetch, computeUnits: .cpuOnly)
    }
    func leftovers(_ root: URL) -> [String] { (try? FileManager.default.contentsOfDirectory(atPath: root.path)) ?? [] }
    var counter = Counter()
    var folder = storeRoot()
    var subject = store(folder, copying(hostile, counter: counter))
    var status = await subject.ensure(request(sha256: String(repeating: "0", count: 64), bytes: hostileBytes))
    assert(status == DetectorModelStatus(state: .error, version: "m9-test", code: "SHA_MISMATCH") && counter.count == 1)
    assert(leftovers(folder).isEmpty && !FileManager.default.fileExists(atPath: folder.deletingLastPathComponent().appendingPathComponent("evil").path))
    let shaStatus = await subject.status()
    assert(shaStatus == DetectorModelStatus(state: .error, version: "m9-test", code: "SHA_MISMATCH"))
    status = await subject.ensure(request(sha256: try digest(hostile), bytes: hostileBytes + 1))
    assert(status.code == "SIZE_MISMATCH" && leftovers(folder).isEmpty)
    status = await subject.ensure(request(sha256: try digest(hostile), bytes: hostileBytes))
    assert(status.code == "ARCHIVE_INVALID" && leftovers(folder).isEmpty) // Correct digest: only now are headers decoded.
    subject = store(folder, { _, _ in "DOWNLOAD_FAILED" })
    let fetchCode = await subject.ensure(request(sha256: sha, bytes: 10)).code
    assert(fetchCode == "DOWNLOAD_FAILED")

    // 4. Single flight: concurrent callers share one download; clear() cancels it and removes the cache.
    counter = Counter()
    folder = storeRoot()
    let single = store(folder, copying(hostile, counter: counter, delay: 300_000_000))
    let shared = request(sha256: try digest(hostile), bytes: hostileBytes)
    let relinked = DetectorModelRequest(["version": shared.version, "sha256": shared.sha256, "bytes": NSNumber(value: shared.bytes),
      "classOrderSha256": shared.classOrderSha256, "url": "https://bucket.example.test/fresh-link.aar"], httpOrigin: nil)!
    assert(relinked != shared && relinked.sameModel(shared))
    async let first = single.ensure(shared)
    async let second = single.ensure(relinked) // A fresh link for the same model joins the running flight.
    try await Task.sleep(nanoseconds: 100_000_000)
    let inFlight = await single.status()
    assert(inFlight == DetectorModelStatus(state: .downloading, version: "m9-test"))
    let results = await [first, second]
    assert(counter.count == 1 && results[0] == results[1] && results[0].code == "ARCHIVE_INVALID")
    counter = Counter()
    let cancelling = store(folder, copying(hostile, counter: counter, delay: 500_000_000))
    async let cancelled = cancelling.ensure(shared)
    try await Task.sleep(nanoseconds: 100_000_000)
    await cancelling.clear()
    let cancelledCode = await cancelled.code
    assert(cancelledCode == "CANCELLED" && counter.count == 1)
    let afterClear = await cancelling.status()
    assert(afterClear == DetectorModelStatus(state: .missing))
    assert(!FileManager.default.fileExists(atPath: folder.path) || leftovers(folder).isEmpty)
    // Review fix 2: archive failures are remembered per model identity for the process; a new sha256 tries again.
    counter = Counter()
    folder = storeRoot()
    let remembering = store(folder, copying(hostile, counter: counter))
    let broken = request(sha256: try digest(hostile), bytes: hostileBytes)
    for _ in 0..<3 {
      let again = await remembering.ensure(broken)
      assert(again == DetectorModelStatus(state: .error, version: "m9-test", code: "ARCHIVE_INVALID"))
    }
    assert(counter.count == 1)
    await remembering.clear() // Sign-out does not forget a broken archive either.
    let afterSignOut = await remembering.ensure(broken)
    assert(afterSignOut.code == "ARCHIVE_INVALID" && counter.count == 1)
    let rememberedStatus = await remembering.status()
    assert(rememberedStatus == DetectorModelStatus(state: .error, version: "m9-test", code: "ARCHIVE_INVALID"))
    let fixedEntry = await remembering.ensure(request(version: "m9-fixed", sha256: String(repeating: "1", count: 64), bytes: hostileBytes))
    assert(fixedEntry.code == "SHA_MISMATCH" && counter.count == 2)
    let fetchFailure = store(folder, { _, _ in "DOWNLOAD_FAILED" })
    for _ in 0..<2 { _ = await fetchFailure.ensure(broken) } // Network failures are not terminal: both calls try.
    // Review fix 4: a cached model that fails to load is LOAD_FAILED and kept; it is not MODEL_CONTRACT.
    folder = storeRoot()
    let unloadable = folder.appendingPathComponent(String(repeating: "d", count: 64), isDirectory: true)
    try FileManager.default.createDirectory(at: unloadable.appendingPathComponent("RenodaDetector.mlmodelc"), withIntermediateDirectories: true)
    try JSONSerialization.data(withJSONObject: ["version": "m9-test", "sha256": unloadable.lastPathComponent, "classOrderSha256": classOrder])
      .write(to: unloadable.appendingPathComponent("model.json"))
    counter = Counter()
    let loading = store(folder, copying(hostile, counter: counter))
    let loadFailed = await loading.ensure(request(sha256: unloadable.lastPathComponent, bytes: 10, classOrder: classOrder))
    assert(loadFailed.code == "LOAD_FAILED" && counter.count == 0)
    assert(DetectorModelStore.cachedModel(in: folder)?.sha256 == unloadable.lastPathComponent)
    // Security review #5: a crash's staging folder is removed when the store starts.
    try FileManager.default.createDirectory(at: folder.appendingPathComponent(".staging-crashed/package"), withIntermediateDirectories: true)
    _ = store(folder, copying(hostile, counter: counter))
    assert(leftovers(folder) == [unloadable.lastPathComponent])
    print("DetectorModelStore tests passed (validation, archive decoding/caps, sha before unpack, single flight, clear, terminal failures, LOAD_FAILED, staging cleanup)")
    try downloadDelegateTests(scratch)

    // 5. End to end with the real bundle (read-only source): download → sha → unpack → compile → pin → ready.
    guard let bundle else { print("DetectorModelStore real-bundle test skipped (no --bundle)"); return }
    let bundleFolder = URL(fileURLWithPath: bundle, isDirectory: true)
    let sidecar = try JSONSerialization.jsonObject(with: Data(contentsOf: bundleFolder.appendingPathComponent("model.json"))) as! [String: Any]
    let archiveName = try FileManager.default.contentsOfDirectory(atPath: bundle).first { $0.hasSuffix(".aar") }!
    let archive = bundleFolder.appendingPathComponent(archiveName)
    let real = DetectorModelRequest(["version": sidecar["version"]!, "sha256": sidecar["archiveSha256"]!, "bytes": sidecar["bytes"]!,
      "classOrderSha256": sidecar["classOrderSha256"]!, "url": "https://bucket.example.test/x.aar"], httpOrigin: nil)!
    let archiveDigest = try digest(archive)
    assert(archiveDigest == real.sha256)
    // A wrong class-order pin is MODEL_CONTRACT, and nothing is cached.
    counter = Counter()
    folder = storeRoot()
    subject = store(folder, copying(archive, counter: counter))
    let wrongPin = request(version: real.version, sha256: real.sha256, bytes: real.bytes, classOrder: String(repeating: "f", count: 64))
    status = await subject.ensure(wrongPin)
    assert(status == DetectorModelStatus(state: .error, version: real.version, code: "MODEL_CONTRACT") && leftovers(folder).isEmpty)
    assert(DetectorModelStore.cachedModel(in: folder) == nil)
    // An older version and a stale staging folder are removed once the new model is published.
    let older = folder.appendingPathComponent(String(repeating: "e", count: 64), isDirectory: true)
    try FileManager.default.createDirectory(at: older.appendingPathComponent("RenodaDetector.mlmodelc"), withIntermediateDirectories: true)
    try JSONSerialization.data(withJSONObject: ["version": "m1-old", "sha256": older.lastPathComponent, "classOrderSha256": real.classOrderSha256])
      .write(to: older.appendingPathComponent("model.json"))
    try FileManager.default.createDirectory(at: folder.appendingPathComponent(".staging-stale"), withIntermediateDirectories: true)
    assert(DetectorModelStore.cachedModel(in: folder)?.version == "m1-old")
    let started = Date()
    status = await subject.ensure(real)
    print(String(format: "Real bundle %@: unpack + compile + contract load %.1f s", real.version, Date().timeIntervalSince(started)))
    assert(status == DetectorModelStatus(state: .ready, version: real.version) && counter.count == 2)
    assert(leftovers(folder) == [real.sha256])
    let cached = DetectorModelStore.cachedModel(in: folder, version: real.version)!
    assert(cached.sha256 == real.sha256 && cached.classOrderSha256 == real.classOrderSha256)
    assert(DetectorModelStore.cachedModel(in: folder, version: "m1-old") == nil)
    let versionFolder = cached.url.deletingLastPathComponent()
    let backup = try versionFolder.resourceValues(forKeys: [.isExcludedFromBackupKey])
    assert(backup.isExcludedFromBackup == true)
    assert(Set(leftovers(versionFolder)) == ["RenodaDetector.mlmodelc", "model.json"])
    let configuration = MLModelConfiguration(); configuration.computeUnits = .cpuOnly
    let loaded = try MLModel(contentsOf: cached.url, configuration: configuration)
    assert(detectorModelLabels(loaded.modelDescription)?.count == (sidecar["labels"] as! [String]).count)
    assert(detectorClassOrderMatches(loaded.modelDescription, pin: real.classOrderSha256))
    assert(!detectorClassOrderMatches(loaded.modelDescription, pin: String(repeating: "f", count: 64)))
    assert(!detectorClassOrderMatches(loaded.modelDescription, pin: "not-a-sha"))
    // Review fix 3: a leased (in-use) folder survives a publish and is removed by a later sync once released.
    let inUse = folder.appendingPathComponent(String(repeating: "9", count: 64), isDirectory: true)
    try FileManager.default.createDirectory(at: inUse.appendingPathComponent("RenodaDetector.mlmodelc"), withIntermediateDirectories: true)
    try JSONSerialization.data(withJSONObject: ["version": "m2-scan", "sha256": inUse.lastPathComponent, "classOrderSha256": real.classOrderSha256])
      .write(to: inUse.appendingPathComponent("model.json"))
    let lease = DetectorModelLease.acquire(in: folder, version: "m2-scan")
    assert(lease?.sha256 == inUse.lastPathComponent && DetectorModelLease.acquire(in: folder, version: "absent") == nil)
    _ = await subject.ensure(real)
    assert(Set(leftovers(folder)) == [real.sha256, inUse.lastPathComponent])
    DetectorModelLease.release(inUse.lastPathComponent)
    _ = await subject.ensure(real)
    assert(leftovers(folder) == [real.sha256])
    // Ready again from the cache without a download; status reports the pinned version.
    status = await subject.ensure(real)
    assert(status.state == .ready && counter.count == 2)
    let readyStatus = await subject.status()
    assert(readyStatus == DetectorModelStatus(state: .ready, version: real.version))
    // A pin that no longer matches the cached copy is rebuilt (here: refused) and the stale copy removed.
    subject = store(folder, copying(archive, counter: counter))
    status = await subject.ensure(wrongPin)
    assert(status.code == "MODEL_CONTRACT" && DetectorModelStore.cachedModel(in: folder) == nil)
    let rememberedPin = await subject.ensure(wrongPin) // Remembered: no second download of a refused model.
    let fetches = counter.count
    assert(rememberedPin.code == "MODEL_CONTRACT")
    _ = await subject.ensure(wrongPin)
    assert(counter.count == fetches)
    status = await subject.ensure(real)
    assert(status.state == .ready)
    await subject.clear()
    assert(!FileManager.default.fileExists(atPath: folder.path) && DetectorModelStore.cachedModel(in: folder) == nil)
    let clearedStatus = await subject.status()
    assert(clearedStatus == DetectorModelStatus(state: .missing))
    print("DetectorModelStore real-bundle test passed (\(real.version), \(real.bytes) bytes)")
  }

  /// Review nit and security #3: the URLSession delegate, driven directly (no network, no resumed task).
  static func downloadDelegateTests(_ scratch: URL) throws {
    let original = request(sha256: String(repeating: "a", count: 64), bytes: 100)
    let session = URLSession(configuration: .ephemeral)
    defer { session.invalidateAndCancel() }
    let task = session.downloadTask(with: original.url)
    let response = HTTPURLResponse(url: original.url, statusCode: 302, httpVersion: nil, headerFields: nil)!
    func run(_ body: (DetectorModelDownload) -> Void, error: Error? = URLError(.cancelled)) -> String? {
      let download = DetectorModelDownload(request: original, destination: scratch.appendingPathComponent(UUID().uuidString), httpOrigin: nil)
      var result: String?? = .none
      assert(download.attach({ result = .some($0) }, session: nil))
      body(download)
      download.urlSession(session, task: task, didCompleteWithError: error)
      download.urlSession(session, task: task, didCompleteWithError: nil) // A second completion is ignored.
      guard case .some(let code) = result else { fatalError("no completion") }
      return code
    }
    func redirect(_ target: String) -> Bool {
      var followed = false
      _ = run { download in
        download.urlSession(session, task: task, willPerformHTTPRedirection: response,
          newRequest: URLRequest(url: URL(string: target)!)) { followed = $0 != nil }
      }
      return followed
    }
    assert(redirect("https://bucket.example.test/models/detector/other.aar"))
    assert(!redirect("https://evil.example.test/x.aar"))
    assert(!redirect("https://bucket.example.test:8443/x.aar"))
    assert(!redirect("http://bucket.example.test/x.aar"))
    assert(run { download in
      download.urlSession(session, task: task, willPerformHTTPRedirection: response,
        newRequest: URLRequest(url: URL(string: "https://evil.example.test/x.aar")!)) { _ in }
    } == "DOWNLOAD_FAILED")
    assert(detectorRedirectAllowed(URL(string: "http://192.168.1.20:9000/x")!, original: original.url, httpOrigin: URL(string: "http://192.168.1.20:9000")!))
    assert(!detectorRedirectAllowed(URL(string: "http://192.168.1.20:9000/x")!, original: original.url, httpOrigin: nil))
    // The byte cap applies while bytes arrive, before any file exists.
    assert(run { $0.urlSession(session, downloadTask: task, didWriteData: 1, totalBytesWritten: 101, totalBytesExpectedToWrite: -1) } == "SIZE_MISMATCH")
    assert(run { $0.urlSession(session, downloadTask: task, didWriteData: 1, totalBytesWritten: 1, totalBytesExpectedToWrite: 101) } == "SIZE_MISMATCH")
    assert(run({ $0.urlSession(session, downloadTask: task, didWriteData: 100, totalBytesWritten: 100, totalBytesExpectedToWrite: 100) }) == "DOWNLOAD_FAILED")
    let constrained = URLError(.notConnectedToInternet, userInfo: [NSURLErrorNetworkUnavailableReasonKey: URLError.NetworkUnavailableReason.constrained.rawValue])
    assert(run({ _ in }, error: constrained) == "NETWORK_CONSTRAINED")
    // Low Data Mode never downloads; ordinary cellular may.
    let configuration = DetectorModelDownload.configuration()
    assert(!configuration.allowsConstrainedNetworkAccess && configuration.allowsExpensiveNetworkAccess && configuration.urlCache == nil)
    // cancel() completes once; a start after cancel never touches the network.
    let cancelled = DetectorModelDownload(request: original, destination: scratch.appendingPathComponent("never"), httpOrigin: nil)
    var codes: [String?] = []
    assert(cancelled.attach({ codes.append($0) }, session: nil))
    cancelled.cancel(); cancelled.cancel()
    cancelled.start { codes.append($0) }
    assert(codes == ["CANCELLED", "CANCELLED"])
    print("DetectorModelDownload delegate tests passed (redirect host rule, byte cap, Low Data Mode, cancel)")
  }
}
