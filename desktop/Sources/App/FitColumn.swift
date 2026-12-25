import SwiftUI

/// Views one below the other. When there is too little room, the one that
/// `givesWay` gets less, so the others can all be seen.
struct FitColumn: Layout {
  /// How tall it may get; nil: as tall as the place it is put in.
  var room: CGFloat?

  /// Enough to see that there is more.
  private static let least: CGFloat = 90

  func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout Void) -> CGSize {
    let width = proposal.width ?? subviews.map { $0.sizeThatFits(.unspecified).width }.max() ?? 0
    let heights = heights(of: subviews, width: width, room: room ?? proposal.height)
    return CGSize(width: width, height: heights.reduce(0, +))
  }

  func placeSubviews(
    in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout Void
  ) {
    let heights = heights(of: subviews, width: bounds.width, room: bounds.height)
    var y = bounds.minY
    for (view, height) in zip(subviews, heights) {
      view.place(
        at: CGPoint(x: bounds.minX, y: y),
        proposal: ProposedViewSize(width: bounds.width, height: height))
      y += height
    }
  }

  private func heights(of subviews: Subviews, width: CGFloat, room: CGFloat?) -> [CGFloat] {
    func height(_ view: LayoutSubview, in height: CGFloat?) -> CGFloat {
      view.sizeThatFits(ProposedViewSize(width: width, height: height)).height
    }
    var heights = subviews.map { height($0, in: nil) }
    guard let room, let place = subviews.firstIndex(where: { $0[GivesWay.self] }) else {
      return heights
    }
    let excess = heights.reduce(0, +) - room
    if excess > 0 {
      let less = max(min(Self.least, heights[place]), heights[place] - excess)
      heights[place] = height(subviews[place], in: less)
    }
    return heights
  }
}

private nonisolated struct GivesWay: LayoutValueKey { static let defaultValue = false }
extension View {
  func givesWay() -> some View { layoutValue(key: GivesWay.self, value: true) }
}
