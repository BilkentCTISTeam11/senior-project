import RoomPlan
import simd

/// Explicit whitelist for CaptureResult v1. Never encode CapturedRoom or export USDZ/media.
enum RoomCaptureSerializer {
  static func serialize(_ room: CapturedRoom) -> [String: Any] {
    [
      "version": 1,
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
        return value
      },
      "floors": room.floors.map { floor in
        ["transform": matrix(floor.transform), "polygonCorners": floor.polygonCorners.map(vector)] as [String: Any]
      },
    ]
  }

  private static func surface(_ surface: CapturedRoom.Surface) -> [String: Any] {
    element(surface.identifier, surface.parentIdentifier, surface.transform, surface.dimensions)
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
