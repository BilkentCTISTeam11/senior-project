import RoomPlan
import simd

/// Explicit whitelist for CaptureResult v2. Never encode CapturedRoom or export USDZ/media.
enum RoomCaptureSerializer {
  static func serialize(_ room: CapturedRoom, session: [String: Any]) -> [String: Any] {
    [
      "version": 2,
      "story": room.story,
      "sections": room.sections.compactMap { section -> [String: Any]? in
        guard isFinite(section.center) else { return nil }
        return ["label": sectionLabel(section.label), "center": vector(section.center), "story": section.story]
      },
      "session": session,
      "walls": room.walls.map(surface),
      "doors": room.doors.map { door in
        var value = surface(door)
        if case .door(let isOpen) = door.category { value["isOpen"] = isOpen }
        return value
      },
      "windows": room.windows.map(surface),
      "openings": room.openings.map(surface),
      "objects": room.objects.map { object in
        var value = element(object.identifier, object.parentIdentifier, object.transform, object.dimensions)
        value["category"] = category(object.category)
        value["confidence"] = confidence(object.confidence)
        value["story"] = object.story
        let attributes = attributes(object)
        if !attributes.isEmpty { value["attributes"] = attributes }
        return value
      },
      "floors": room.floors.map { floor in
        [
          "transform": matrix(floor.transform), "polygonCorners": floor.polygonCorners.map(vector),
          "confidence": confidence(floor.confidence), "story": floor.story,
        ] as [String: Any]
      },
    ]
  }

  private static func surface(_ surface: CapturedRoom.Surface) -> [String: Any] {
    var value = element(surface.identifier, surface.parentIdentifier, surface.transform, surface.dimensions)
    value["confidence"] = confidence(surface.confidence)
    value["story"] = surface.story
    value["completedEdges"] = surface.completedEdges.compactMap(edge).sorted()
    if !surface.polygonCorners.isEmpty && surface.polygonCorners.allSatisfy(isFinite) {
      value["polygonCorners"] = surface.polygonCorners.map(vector)
    }
    if let source = surface.curve, let mapped = curve(source) { value["curve"] = mapped }
    return value
  }

  private static func confidence(_ value: CapturedRoom.Confidence) -> String {
    switch value {
    case .high: return "high"
    case .medium: return "medium"
    case .low: return "low"
    @unknown default: return "low"
    }
  }

  private static func edge(_ value: CapturedRoom.Surface.Edge) -> String? {
    switch value {
    case .top: return "top"
    case .right: return "right"
    case .bottom: return "bottom"
    case .left: return "left"
    @unknown default: return nil
    }
  }

  private static func sectionLabel(_ value: CapturedRoom.Section.Label) -> String {
    switch value {
    case .livingRoom: return "livingRoom"
    case .bedroom: return "bedroom"
    case .bathroom: return "bathroom"
    case .kitchen: return "kitchen"
    case .diningRoom: return "diningRoom"
    case .unidentified: return "unidentified"
    @unknown default: return "unidentified"
    }
  }

  private static func attributes(_ object: CapturedRoom.Object) -> [String: String] {
    var value: [String: String] = [:]
    value["chairType"] = object.attribute(of: ChairType.self).flatMap(attribute)
    value["chairLegType"] = object.attribute(of: ChairLegType.self).flatMap(attribute)
    value["chairArmType"] = object.attribute(of: ChairArmType.self).flatMap(attribute)
    value["chairBackType"] = object.attribute(of: ChairBackType.self).flatMap(attribute)
    value["sofaType"] = object.attribute(of: SofaType.self).flatMap(attribute)
    value["tableType"] = object.attribute(of: TableType.self).flatMap(attribute)
    value["tableShapeType"] = object.attribute(of: TableShapeType.self).flatMap(attribute)
    value["storageType"] = object.attribute(of: StorageType.self).flatMap(attribute)
    return value
  }

  private static func attribute(_ value: ChairType) -> String? {
    switch value {
    case .dining: return "dining"
    case .stool: return "stool"
    case .swivel: return "swivel"
    case .unidentified: return "unidentified"
    @unknown default: return nil
    }
  }

  private static func attribute(_ value: ChairLegType) -> String? {
    switch value {
    case .four: return "four"
    case .star: return "star"
    case .unidentified: return "unidentified"
    @unknown default: return nil
    }
  }

  private static func attribute(_ value: ChairArmType) -> String? {
    switch value {
    case .existing: return "existing"
    case .missing: return "missing"
    @unknown default: return nil
    }
  }

  private static func attribute(_ value: ChairBackType) -> String? {
    switch value {
    case .existing: return "existing"
    case .missing: return "missing"
    @unknown default: return nil
    }
  }

  private static func attribute(_ value: SofaType) -> String? {
    switch value {
    case .rectangular: return "rectangular"
    case .lShaped: return "lShaped"
    case .lShapedExtension: return "lShapedExtension"
    case .singleSeat: return "singleSeat"
    case .unidentified: return "unidentified"
    @unknown default: return nil
    }
  }

  private static func attribute(_ value: TableType) -> String? {
    switch value {
    case .coffee: return "coffee"
    case .dining: return "dining"
    case .unidentified: return "unidentified"
    @unknown default: return nil
    }
  }

  private static func attribute(_ value: TableShapeType) -> String? {
    switch value {
    case .rectangular: return "rectangular"
    case .circularElliptic: return "circularElliptic"
    case .lShaped: return "lShaped"
    case .unidentified: return "unidentified"
    @unknown default: return nil
    }
  }

  private static func attribute(_ value: StorageType) -> String? {
    switch value {
    case .cabinet: return "cabinet"
    case .shelf: return "shelf"
    @unknown default: return nil
    }
  }

  private static func curve(_ value: CapturedRoom.Surface.Curve) -> [String: Double]? {
    let mapped = [
      "centerX": Double(value.center.x), "centerY": Double(value.center.y), "radius": Double(value.radius),
      "startAngle": value.startAngle.converted(to: .radians).value,
      "endAngle": value.endAngle.converted(to: .radians).value,
    ]
    return mapped.values.allSatisfy { $0.isFinite } ? mapped : nil
  }

  private static func element(_ id: UUID, _ parent: UUID?, _ transform: simd_float4x4, _ dimensions: SIMD3<Float>) -> [String: Any] {
    var value: [String: Any] = [
      "identifier": id.uuidString,
      "transform": matrix(transform),
      "dimensions": vector(dimensions),
    ]
    if let parent { value["parentIdentifier"] = parent.uuidString }
    return value
  }

  static func matrix(_ value: simd_float4x4) -> [Float] {
    (0..<4).flatMap { column in (0..<4).map { row in value[column][row] } }
  }

  private static func vector(_ value: SIMD3<Float>) -> [String: Float] {
    ["x": value.x, "y": value.y, "z": value.z]
  }

  private static func isFinite(_ value: SIMD3<Float>) -> Bool {
    value.x.isFinite && value.y.isFinite && value.z.isFinite
  }

  static func category(_ value: CapturedRoom.Object.Category) -> String {
    switch value {
    case .storage: return "storage"
    case .refrigerator: return "refrigerator"
    case .stove: return "stove"
    case .bed: return "bed"
    case .sink: return "sink"
    case .washerDryer: return "washerdryer"
    case .toilet: return "toilet"
    case .bathtub: return "bathtub"
    case .oven: return "oven"
    case .dishwasher: return "dishwasher"
    case .table: return "table"
    case .sofa: return "sofa"
    case .chair: return "chair"
    case .fireplace: return "fireplace"
    case .television: return "television"
    case .stairs: return "stairs"
    @unknown default: return "unknown"
    }
  }
}

#if DEBUG
// P3-1 multi-room probe only. Kept in this file so it reuses the private element encoders unchanged.
extension RoomCaptureSerializer {
  /// Whitelisted StructureBuilder output: the same element encoders plus `story` and the room/section
  /// membership. No USDZ, mesh or texture export.
  static func serializeStructure(_ structure: CapturedStructure) -> [String: Any] {
    func sections(_ values: [CapturedRoom.Section]) -> [[String: Any]] {
      values.compactMap { section -> [String: Any]? in
        guard isFinite(section.center) else { return nil }
        return ["label": sectionLabel(section.label), "center": vector(section.center), "story": section.story]
      }
    }
    func object(_ object: CapturedRoom.Object) -> [String: Any] {
      var value = element(object.identifier, object.parentIdentifier, object.transform, object.dimensions)
      value["category"] = category(object.category)
      value["confidence"] = confidence(object.confidence)
      value["story"] = object.story
      let attributes = attributes(object)
      if !attributes.isEmpty { value["attributes"] = attributes }
      return value
    }
    // Run 2 (P3-1 results §3c): one non-finite element made JSONSerialization refuse the whole structure.
    // Drop such elements and count them instead.
    var dropped = 0
    func finite(_ transform: simd_float4x4, _ dimensions: SIMD3<Float>) -> Bool {
      let columns = [transform.columns.0, transform.columns.1, transform.columns.2, transform.columns.3]
      let ok = isFinite(dimensions) && columns.allSatisfy { $0.x.isFinite && $0.y.isFinite && $0.z.isFinite && $0.w.isFinite }
      if !ok { dropped += 1 }
      return ok
    }
    let walls = structure.walls.filter { finite($0.transform, $0.dimensions) }.map(surface)
    let doors = structure.doors.filter { finite($0.transform, $0.dimensions) }.map { door -> [String: Any] in
      var value = surface(door)
      if case .door(let isOpen) = door.category { value["isOpen"] = isOpen }
      return value
    }
    let windows = structure.windows.filter { finite($0.transform, $0.dimensions) }.map(surface)
    let openings = structure.openings.filter { finite($0.transform, $0.dimensions) }.map(surface)
    let objects = structure.objects.filter { finite($0.transform, $0.dimensions) }.map(object)
    let floors = structure.floors.filter { finite($0.transform, $0.dimensions) }.map(surface)
    return [
      "version": structure.version,
      "identifier": structure.identifier.uuidString,
      "droppedNonFinite": dropped,
      "walls": walls,
      "doors": doors,
      "windows": windows,
      "openings": openings,
      "objects": objects,
      "floors": floors,
      "sections": sections(structure.sections),
      "rooms": structure.rooms.map { room in
        [
          "identifier": room.identifier.uuidString,
          "story": room.story,
          "walls": room.walls.map { $0.identifier.uuidString },
          "doors": room.doors.map { $0.identifier.uuidString },
          "windows": room.windows.map { $0.identifier.uuidString },
          "openings": room.openings.map { $0.identifier.uuidString },
          "objects": room.objects.map { $0.identifier.uuidString },
          "floors": room.floors.map { $0.identifier.uuidString },
          "sections": sections(room.sections),
        ] as [String: Any]
      },
    ]
  }
}
#endif
