import UIKit

/// Child panel, not a presented controller: the host always remains the dismissal owner.
@MainActor
final class RoomMarkPicker: UIView, UITableViewDataSource, UITableViewDelegate, UISearchBarDelegate {
  private let keys: [RoomMarkKey]
  private var results: [RoomMarkKey]
  private let table = UITableView()
  private let search = UISearchBar()
  private let pick: (RoomMarkKey) -> Void
  init(keys: [RoomMarkKey], labels: [String: String], pick: @escaping (RoomMarkKey) -> Void, close: @escaping () -> Void) {
    self.keys = keys; results = Array(keys.prefix(8)); self.pick = pick
    super.init(frame: .zero)
    backgroundColor = .systemBackground
    // A missing label falls back to its key, so a placeholder, a title or a VoiceOver label is never empty (home labels are shipped by JS).
    accessibilityLabel = labels["addItem"] ?? "addItem"
    accessibilityViewIsModal = true
    search.placeholder = labels["searchItems"] ?? "searchItems"
    search.accessibilityLabel = labels["searchItems"] ?? "searchItems"
    search.searchTextField.font = UIFontMetrics(forTextStyle: .body).scaledFont(for: .systemFont(ofSize: 17), maximumPointSize: 27.2)
    search.delegate = self
    search.autocapitalizationType = .none
    table.dataSource = self; table.delegate = self
    table.rowHeight = UITableView.automaticDimension; table.estimatedRowHeight = 52
    let cancel = UIButton(type: .system)
    cancel.setTitle(labels["cancel"] ?? "cancel", for: .normal)
    cancel.accessibilityLabel = labels["cancel"] ?? "cancel"
    cancel.titleLabel?.font = UIFontMetrics(forTextStyle: .body).scaledFont(for: .systemFont(ofSize: 17), maximumPointSize: 27.2)
    cancel.addAction(UIAction { _ in close() }, for: .touchUpInside)
    let stack = UIStackView(arrangedSubviews: [search, table, cancel])
    stack.axis = .vertical; stack.translatesAutoresizingMaskIntoConstraints = false
    addSubview(stack)
    NSLayoutConstraint.activate([stack.topAnchor.constraint(equalTo: topAnchor), stack.bottomAnchor.constraint(equalTo: bottomAnchor),
      stack.leadingAnchor.constraint(equalTo: leadingAnchor), stack.trailingAnchor.constraint(equalTo: trailingAnchor),
      cancel.heightAnchor.constraint(greaterThanOrEqualToConstant: 44)])
  }
  required init?(coder: NSCoder) { return nil }
  func tableView(_ tableView: UITableView, numberOfRowsInSection section: Int) -> Int { results.count }
  func tableView(_ tableView: UITableView, cellForRowAt indexPath: IndexPath) -> UITableViewCell {
    let cell = UITableViewCell(style: .default, reuseIdentifier: nil)
    cell.textLabel?.text = results[indexPath.row].name
    cell.textLabel?.numberOfLines = 0
    cell.textLabel?.font = UIFontMetrics(forTextStyle: .body).scaledFont(for: .systemFont(ofSize: 17), maximumPointSize: 27.2)
    cell.contentView.heightAnchor.constraint(greaterThanOrEqualToConstant: 44).isActive = true
    cell.accessibilityLabel = results[indexPath.row].name
    cell.accessibilityTraits = .button
    return cell
  }
  func tableView(_ tableView: UITableView, didSelectRowAt indexPath: IndexPath) { pick(results[indexPath.row]) }
  func searchBar(_ searchBar: UISearchBar, textDidChange searchText: String) {
    let query = foldPlacementText(searchText.trimmingCharacters(in: .whitespacesAndNewlines))
    if query.isEmpty { results = Array(keys.prefix(8)) }
    else {
      results = keys.enumerated().compactMap { index, key -> (Int, Int, RoomMarkKey)? in
        let rank = foldPlacementText(key.name) == query ? 0 : key.terms.contains(where: { $0.hasPrefix(query) }) ? 1 : key.terms.contains(where: { $0.contains(query) }) ? 2 : 3
        return rank < 3 ? (rank, index, key) : nil
      }.sorted { $0.0 == $1.0 ? $0.1 < $1.1 : $0.0 < $1.0 }.map { $0.2 }
    }
    table.reloadData()
  }
}
