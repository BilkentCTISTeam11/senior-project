import Foundation

// OC-12 §19 (device test 1, 2026-11-26): the guided host's bottom buttons. Five in one row broke their labels by syllable
// on an iPhone 17 Pro ("Çe kil me di", "De kla nşö r", "Biti r"). Now two rows: Çekilmedi · Ara ver · Vazgeç on top, a
// wide Deklanşör and Bitir below; one line each, shrinking to at most `minimumScale` before anything is cut. This pure
// layout gives the rows' widths and the one title size for a screen width and the user's text size; the host
// (ProductDepthCapture.swift) uses exactly it. Host-tested at 320 pt and the largest accessibility size
// (tests/ProductCaptureMathTests.swift); UIKit's own rendering is not tested on the host.

enum ProductCaptureControlLimits {
  /// The button rows' margin to the safe area's sides and the gap between buttons (pt).
  static let sideMargin = 12.0
  static let spacing = 8.0
  /// Each button's title inset on either side (pt), set on the button's configuration.
  static let titleInset = 8.0
  static let minimumScale = 0.7
  /// A conservative average advance of the semibold system font per point of size (wide Turkish capitals included).
  static let glyphWidthShare = 0.62
  /// Labels are at most this long: 10 characters keep 17 pt (the default text size) in a top-row button at 320 pt.
  static let maxLabelLength = 10
  static let minFontSize = 11.0
  static let topRow = ["notShot", "pause", "cancel"]
  static let bottomRow = ["shutter", "finish"]
}

struct ProductCaptureButtonSlot: Equatable {
  let key: String
  let width: Double
}

struct ProductCaptureButtonLayout: Equatable {
  let rows: [[ProductCaptureButtonSlot]]
  /// The titles' point size, before UIKit's shrink to fit (at most to `minimumScale` of it).
  let fontSize: Double
}

/// The rows for a safe-area width (pt), the preferred title size (pt, from the user's text size) and the labels by key.
/// The bottom row's shutter is twice the finish button. The title size is the preferred one, lowered until every label
/// fits its button at `minimumScale` (never below `minFontSize`).
func productCaptureButtonLayout(width: Double, preferredFontSize: Double, labels: [String: String]) -> ProductCaptureButtonLayout {
  let l = ProductCaptureControlLimits.self
  let inner = max(0, width - 2 * l.sideMargin)
  let third = max(0, (inner - 2 * l.spacing) / 3)
  let bottom = max(0, inner - l.spacing)
  let rows = [l.topRow.map { ProductCaptureButtonSlot(key: $0, width: third) },
              [ProductCaptureButtonSlot(key: "shutter", width: bottom * 2 / 3), ProductCaptureButtonSlot(key: "finish", width: bottom / 3)]]
  var size = preferredFontSize.isFinite && preferredFontSize > 0 ? preferredFontSize : 17
  for slot in rows.joined() {
    let characters = Double(max(1, (labels[slot.key] ?? "").count))
    let fit = max(0, slot.width - 2 * l.titleInset) / (l.minimumScale * l.glyphWidthShare * characters)
    size = min(size, fit)
  }
  return ProductCaptureButtonLayout(rows: rows, fontSize: max(l.minFontSize, size))
}

/// Whether a label fits its slot at the layout's size shrunk to `minimumScale` (the test's and the review's check).
func productCaptureButtonFits(_ label: String, slot: ProductCaptureButtonSlot, fontSize: Double) -> Bool {
  let l = ProductCaptureControlLimits.self
  return Double(label.count) * l.glyphWidthShare * fontSize * l.minimumScale <= slot.width - 2 * l.titleInset + 1e-9
}

/// OC-12 §20.1: a row of equal buttons across the safe area (the measure lines' "Yeniden ölç" · "Doğru"), as the host
/// lays it out above the two rows; its labels may be longer than `maxLabelLength` because each button is half the width.
func productCaptureEqualRow(width: Double, keys: [String]) -> [ProductCaptureButtonSlot] {
  let l = ProductCaptureControlLimits.self
  guard !keys.isEmpty else { return [] }
  let inner = max(0, width - 2 * l.sideMargin)
  let each = max(0, (inner - Double(keys.count - 1) * l.spacing) / Double(keys.count))
  return keys.map { ProductCaptureButtonSlot(key: $0, width: each) }
}

/// The title size for such a row: the two rows' size, lowered until each label fits its slot at `minimumScale` (never
/// below `minFontSize`).
func productCaptureRowFontSize(_ slots: [ProductCaptureButtonSlot], labels: [String: String], fontSize: Double) -> Double {
  let l = ProductCaptureControlLimits.self
  var size = fontSize
  for slot in slots {
    let characters = Double(max(1, (labels[slot.key] ?? "").count))
    size = min(size, max(0, slot.width - 2 * l.titleInset) / (l.minimumScale * l.glyphWidthShare * characters))
  }
  return max(l.minFontSize, size)
}
