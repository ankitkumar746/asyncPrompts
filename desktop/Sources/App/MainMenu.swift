import AppKit

/// Never seen, as the app has no menu bar; but Command+C and the like come from it.
func mainMenu() -> NSMenu {
  let main = NSMenu()
  func add(_ title: String, _ items: [(title: String, action: Selector, key: String)]) {
    let menu = NSMenu(title: title)
    for item in items {
      menu.addItem(withTitle: item.title, action: item.action, keyEquivalent: item.key)
    }
    let holder = NSMenuItem()
    holder.submenu = menu
    main.addItem(holder)
  }
  add("asyncPrompts", [("Quit", #selector(NSApplication.terminate(_:)), "q")])
  add(
    "Edit",
    [
      ("Undo", Selector(("undo:")), "z"), ("Redo", Selector(("redo:")), "Z"),
      ("Cut", #selector(NSText.cut(_:)), "x"), ("Copy", #selector(NSText.copy(_:)), "c"),
      ("Paste", #selector(NSText.paste(_:)), "v"),
      ("Select All", #selector(NSText.selectAll(_:)), "a"),
    ])
  return main
}
