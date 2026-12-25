import DeskCore
import Foundation

/// `--self-test <port> <file> <saved cards>`: tries what the app may do (reach
/// the hub) and what macOS must refuse, and prints one line. The port is one of
/// 127.0.0.1 where something listens, and the files are there: anything but
/// macOS's own refusal counts as "unclear", not as "no". True when all is right.
func selfTest(_ arguments: [String], socket: String?) -> Bool {
  guard arguments.count == 3, let port = UInt16(arguments[0]) else {
    print("usage: --self-test <port> <file> <saved cards>")
    return false
  }
  let line = [
    "socket \(isWelcome(at: socket ?? "") ? "yes" : "no")",
    "network \(canConnect(to: port))",
    "home file \(canOpen(arguments[1]))",
    "saved cards \(canOpen(arguments[2]))",
  ].joined(separator: ", ")
  print(line)
  return line == "socket yes, network no, home file no, saved cards no"
}

/// Does the hub itself answer, and agree to talk to this app?
private func isWelcome(at socket: String) -> Bool {
  let link = HubLink(socket: socket, folder: (socket as NSString).deletingLastPathComponent)
  link.start()
  let deadline = Date.now + 5
  while link.state == .connecting, Date.now < deadline {
    RunLoop.main.run(mode: .default, before: deadline)
  }
  return link.state == .live
}

/// Opens a file and closes it again; nothing is read. Doesn't wait, should it be a named pipe.
private func canOpen(_ path: String) -> String {
  let file = open(path, O_RDONLY | O_NONBLOCK | O_CLOEXEC)
  defer { if file >= 0 { close(file) } }
  return answer(file >= 0)
}

private func canConnect(to port: UInt16) -> String {
  let descriptor = socket(AF_INET, SOCK_STREAM, 0)
  defer { if descriptor >= 0 { close(descriptor) } }
  var address = sockaddr_in()
  address.sin_family = sa_family_t(AF_INET)
  address.sin_port = port.bigEndian
  address.sin_addr.s_addr = INADDR_LOOPBACK.bigEndian
  let result = withUnsafePointer(to: &address) {
    $0.withMemoryRebound(to: sockaddr.self, capacity: 1) {
      connect(descriptor, $0, socklen_t(MemoryLayout<sockaddr_in>.size))
    }
  }
  return answer(result == 0)
}

/// Right after a try: did it work, did macOS's sandbox refuse it, or neither?
private func answer(_ worked: Bool) -> String {
  if worked { return "yes" }
  return errno == EPERM ? "no" : "unclear (\(String(cString: strerror(errno))))"
}
