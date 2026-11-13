import RoomPlan
import simd

/// M9-1d A2 adapter: the live RoomPlan room as the vote board's numeric scene. RoomPlan-only; the maths is in
/// `RoomObjectVoteMath.swift`. Built per tap frame on the detector queue from the COW room value; nothing of ARKit or the
/// camera sample survives it.
struct RoomVoteScene {
  let objects: [RoomColorObject]
  let walls: [RoomColorWallPlane]
  let openings: [RoomColorObject]
  init(_ room: CapturedRoom) {
    objects = roomCropObjects(room)
    walls = placementWalls(room).map(RoomColorWallPlane.init)
    openings = (room.doors + room.windows + room.openings).map {
      roomVoteOpeningBox(id: $0.identifier.uuidString, transform: $0.transform, dimensions: $0.dimensions)
    }
  }
}
