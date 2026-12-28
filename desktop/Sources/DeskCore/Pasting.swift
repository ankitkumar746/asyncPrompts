import Foundation

/// Pictures pasted beside an answer, or beside a message (`messageField`). Each goes
/// to the hub at once, and the draft holds only its id: so it outlives the app, and
/// takes no memory here.
extension Desk {
  /// In one answer; the hub's limit too.
  static let mostPictures = 6
  static let pictureRefused =
    "This can't be sent as it is. A picture may no longer be saved: remove it and paste it again."

  /// How many are still on their way to the hub. Sending waits for them.
  public func adding(to id: String) -> Int {
    guard !pasted.isEmpty, let key = key(of: id) else { return 0 }
    return pasted.count { $0.key == key }
  }

  public func paste(_ pictures: [PastedPicture], on id: String) async {
    guard !pictures.isEmpty, let key = key(of: id), !isClosed(key) else { return }
    let room = Self.mostPictures - drafts[key.project, key.item].pictures.count - adding(to: id)
    let taken = pictures.prefix(max(0, room))
    failed[key] =
      taken.count < pictures.count
      ? "One message can have up to \(Self.mostPictures) pictures. The rest were left out." : nil
    let isAdding = !pasted.isEmpty
    pasted += taken.map { (key, $0) }
    // One after the other: each may take a lot of memory for a moment.
    if !isAdding { await addPasted() }
  }

  private func addPasted() async {
    while let (key, picture) = pasted.first {
      do {
        let (name, file) = try await picture.packed()
        let added = try await hub.send(
          .addImage(name: name, base64: file.base64EncodedString()), in: key.project)
        let ref = try JSONDecoder().decode(AddedImage.self, from: added).attachment
        if isClosed(key) {
          giveBack([ref], to: key.project)
        } else {
          drafts[key.project, key.item].pictures.append(ref)
        }
      } catch {
        if !isClosed(key) { failed[key] = Self.whyNotAdded(error) }
      }
      pasted.removeFirst()
    }
  }

  private static func whyNotAdded(_ error: any Error) -> String {
    if let problem = error as? PictureNotAdded { return problem.words }
    let error = error as? HubError ?? .unreadable
    switch error.code {
    case "gone": return "Could not reach asyncPrompts, so the picture was not added. Paste it again."
    // A hub from before there were pictures refuses them like that too.
    case "invalid":
      return error.message.contains("MB of pictures") ? error.message : TabStatus(hub: .hubTooOld).note ?? ""
    default: return error.inPlainWords
    }
  }

  public func removePicture(_ picture: String, from id: String) {
    guard let key = key(of: id) else { return }
    failed[key] = nil
    let held = drafts[key.project, key.item].pictures
    drafts[key.project, key.item].pictures.removeAll { $0.id == picture }
    giveBack(held.filter { $0.id == picture }, to: key.project)
  }

  /// The hub no longer has it: it lets go of what was not sent for a week.
  public func lostPicture(_ picture: String, from id: String) {
    guard let key = key(of: id),
      drafts[key.project, key.item].pictures.contains(where: { $0.id == picture })
    else { return }
    drafts[key.project, key.item].pictures.removeAll { $0.id == picture }
    failed[key] = "A picture you pasted is no longer saved. Paste it again."
  }

  /// They will not be sent. One that was sent stays, whatever is asked here, and one
  /// the hub doesn't hear of goes after a week.
  func giveBack(_ pictures: [AttachmentRef], to project: String) {
    guard !pictures.isEmpty else { return }
    Task { [hub] in
      for picture in pictures {
        _ = try? await hub.send(.removeImage(attachment: picture.id), in: project)
      }
    }
  }

  private func isClosed(_ key: CardKey) -> Bool {
    guard key.item != Drafts.message, let id = id(of: key.item, in: key.project) else { return false }
    return status(of: id) == .resolved
  }
}
