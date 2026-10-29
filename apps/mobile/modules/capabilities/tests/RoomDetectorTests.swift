import Foundation
import CoreGraphics
import CoreML
import CoreVideo
import simd

@main
struct RoomDetectorTests {
  static func main() throws {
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
    if CommandLine.arguments.count > 1 {
      let config = MLModelConfiguration(); config.computeUnits = .cpuOnly
      let model = try MLModel(contentsOf: URL(fileURLWithPath: CommandLine.arguments[1]), configuration: config)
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
    print("RoomDetector tests passed (geometry/render, decode/NMS, contract, fusion/gates, statistics, bounded JSON, strided tensors)")
  }
}
