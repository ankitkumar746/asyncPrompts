import Testing

@testable import DeskCore

@Test(arguments: [
  ("/Users/me/git/proj-A", ".../git/proj-A"),
  ("/Users/me/Documents/proj-B", ".../proj-B"),
  ("/Users/me/git/a-big-grand-project", ".../a-big-gran*"),
  ("/tmp/x", "/tmp/x"),
])
func `a path is shortened to whole folder names`(path: String, short: String) {
  #expect(shortPath(path) == short)
  #expect(shortPath(path).count <= shortPathLimit)
}
