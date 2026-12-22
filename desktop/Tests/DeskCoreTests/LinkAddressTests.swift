import Foundation
import Testing

@testable import DeskCore

/// "before|host|after", or nil for a link that can't be opened.
private func parts(_ address: String) -> String? {
  URL(string: address).flatMap(LinkAddress.init).map { "\($0.before)|\($0.host)|\($0.after)" }
}

@Test(arguments: [
  ("https://example.com", "https://|example.com|"),
  ("https://example.com/a?b=c#d", "https://|example.com|/a?b=c#d"),
  ("http://example.com:8080/a", "http://|example.com|:8080/a"),
  ("http://example.com?next=https://b.com", "http://|example.com|?next=https://b.com"),
  ("HTTPS://Apple.com.evil.com/apple.com", "HTTPS://|Apple.com.evil.com|/apple.com"),
  ("http://[::1]:80/x", "http://|[::1]|:80/x"),
])
func `an address is cut in three, so its host can stand out`(address: String, cut: String) {
  #expect(parts(address) == cut)
}

@Test func `letters that look like others show as the browser will name the site`() {
  // The first letter is a Cyrillic one.
  #expect(parts("https://аpple.com/ä") == "https://|xn--pple-43d.com|/%C3%A4")
}

@Test(arguments: [
  "file:///etc/passwd", "javascript:alert(1)", "https:///nohost", "relative.html",
  "https://apple.com@evil.com/", "http://a%E2%80%AEb.com/", "http://a%20b.com/",
])
func `an address that can't be opened has no parts`(address: String) {
  #expect(parts(address) == nil)
}
