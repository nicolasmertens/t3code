import AppKit
import Foundation
import UniformTypeIdentifiers

@MainActor
final class ShareViewController: NSViewController {
  private enum ShareExtensionError: Error {
    case emptyPayload
  }

  private var didStartHandling = false
  private var activeTask: Task<Void, Never>?

  override func loadView() {
    // Provide an explicit empty root view so AppKit never searches for a missing NIB.
    view = NSView(frame: NSRect(x: 0, y: 0, width: 1, height: 1))
  }

  override func viewDidAppear() {
    super.viewDidAppear()
    guard didStartHandling == false else {
      return
    }
    didStartHandling = true
    activeTask = Task { [weak self] in
      await self?.handleIncomingShare()
    }
  }

  override func viewWillDisappear() {
    super.viewWillDisappear()
    activeTask?.cancel()
    activeTask = nil
  }

  private func handleIncomingShare() async {
    guard let context = extensionContext else {
      return
    }
    let items = (context.inputItems as? [NSExtensionItem]) ?? []
    let payload = await Self.extractPayload(from: items)
    guard Task.isCancelled == false else {
      return
    }
    guard let shareURL = ShareURLBuilder.buildURL(scheme: "browne", payload: payload) else {
      context.cancelRequest(withError: ShareExtensionError.emptyPayload)
      return
    }

    do {
      let config = NSWorkspace.OpenConfiguration()
      config.activates = true
      _ = try await NSWorkspace.shared.open(shareURL, configuration: config)
      context.completeRequest(returningItems: nil, completionHandler: nil)
    } catch {
      context.cancelRequest(withError: error)
    }
  }

  private static func extractPayload(from items: [NSExtensionItem]) async -> SharePayload {
    var payload = SharePayload()

    for item in items {
      if payload.title == nil {
        payload.title = ShareURLBuilder.normalizeText(item.attributedTitle?.string, maxLength: 512)
      }
      if payload.text == nil {
        payload.text = ShareURLBuilder.normalizeText(item.attributedContentText?.string)
      }

      let providers = item.attachments ?? []
      for provider in providers {
        if Task.isCancelled {
          return payload
        }

        // Check public.file-url before public.url because public.file-url conforms to public.url.
        if provider.hasItemConformingToTypeIdentifier(UTType.fileURL.identifier) {
          if let fileURL = await loadFileURL(from: provider), fileURL.isFileURL {
            payload.filePaths.append(fileURL.path)
            continue
          }
        }

        if provider.hasItemConformingToTypeIdentifier(UTType.url.identifier) {
          if let webURL = await loadWebURL(from: provider), payload.url == nil {
            payload.url = webURL
            continue
          }
        }

        if provider.hasItemConformingToTypeIdentifier(UTType.image.identifier) {
          if let imageFileURL = await loadImageFileURL(from: provider) {
            payload.filePaths.append(imageFileURL.path)
            continue
          }
        }

        if provider.hasItemConformingToTypeIdentifier(UTType.plainText.identifier) {
          if let text = await loadPlainText(from: provider), payload.text == nil {
            payload.text = text
          }
        }
      }
    }

    return payload
  }

  private static func loadFileURL(from provider: NSItemProvider) async -> URL? {
    await withCheckedContinuation { continuation in
      provider.loadItem(forTypeIdentifier: UTType.fileURL.identifier, options: nil) { item, _ in
        continuation.resume(returning: coerceFileURL(from: item))
      }
    }
  }

  private static func loadWebURL(from provider: NSItemProvider) async -> URL? {
    await withCheckedContinuation { continuation in
      provider.loadItem(forTypeIdentifier: UTType.url.identifier, options: nil) { item, _ in
        continuation.resume(returning: coerceWebURL(from: item))
      }
    }
  }

  private static func loadPlainText(from provider: NSItemProvider) async -> String? {
    await withCheckedContinuation { continuation in
      provider.loadItem(forTypeIdentifier: UTType.plainText.identifier, options: nil) { item, _ in
        continuation.resume(returning: coercePlainText(from: item))
      }
    }
  }

  private static func loadImageFileURL(from provider: NSItemProvider) async -> URL? {
    await withCheckedContinuation { continuation in
      provider.loadItem(forTypeIdentifier: UTType.image.identifier, options: nil) { item, _ in
        continuation.resume(returning: coerceImageFileURL(from: item))
      }
    }
  }

  nonisolated private static func coerceFileURL(from item: NSSecureCoding?) -> URL? {
    if let url = item as? URL, url.isFileURL {
      return url
    }
    if let data = item as? Data {
      if let url = URL(dataRepresentation: data, relativeTo: nil), url.isFileURL {
        return url
      }
      if let raw = String(data: data, encoding: .utf8)?.trimmingCharacters(in: .whitespacesAndNewlines) {
        return coerceFileURL(from: raw as NSString)
      }
    }
    if let raw = item as? String {
      let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
      if trimmed.hasPrefix("file://"), let url = URL(string: trimmed), url.isFileURL {
        return url
      }
      if trimmed.hasPrefix("/") {
        return URL(fileURLWithPath: trimmed)
      }
    }
    return nil
  }

  nonisolated private static func coerceWebURL(from item: NSSecureCoding?) -> URL? {
    if let url = item as? URL, ShareURLBuilder.isSupportedWebURL(url) {
      return url
    }
    if let raw = item as? String {
      let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
      if let url = URL(string: trimmed), ShareURLBuilder.isSupportedWebURL(url) {
        return url
      }
    }
    if let data = item as? Data {
      if let raw = String(data: data, encoding: .utf8)?.trimmingCharacters(in: .whitespacesAndNewlines),
        let url = URL(string: raw),
        ShareURLBuilder.isSupportedWebURL(url)
      {
        return url
      }
      if let plist = try? PropertyListSerialization.propertyList(from: data, options: [], format: nil) {
        if let list = plist as? [Any] {
          for element in list {
            if let raw = element as? String,
              let url = URL(string: raw.trimmingCharacters(in: .whitespacesAndNewlines)),
              ShareURLBuilder.isSupportedWebURL(url)
            {
              return url
            }
          }
        } else if let raw = plist as? String,
          let url = URL(string: raw.trimmingCharacters(in: .whitespacesAndNewlines)),
          ShareURLBuilder.isSupportedWebURL(url)
        {
          return url
        }
      }
    }
    return nil
  }

  nonisolated private static func coercePlainText(from item: NSSecureCoding?) -> String? {
    if let text = item as? String {
      return ShareURLBuilder.normalizeText(text)
    }
    if let attributed = item as? NSAttributedString {
      return ShareURLBuilder.normalizeText(attributed.string)
    }
    if let data = item as? Data, let text = String(data: data, encoding: .utf8) {
      return ShareURLBuilder.normalizeText(text)
    }
    return nil
  }

  nonisolated private static func coerceImageFileURL(from item: NSSecureCoding?) -> URL? {
    if let fileURL = coerceFileURL(from: item) {
      return fileURL
    }
    if let data = item as? Data, data.isEmpty == false {
      return writeTemporaryImage(data: data)
    }
    if let image = item as? NSImage,
      let tiffData = image.tiffRepresentation,
      let bitmap = NSBitmapImageRep(data: tiffData),
      let pngData = bitmap.representation(using: .png, properties: [:])
    {
      return writeTemporaryImage(data: pngData, fileExtension: "png")
    }
    return nil
  }

  nonisolated private static func writeTemporaryImage(data: Data, fileExtension: String? = nil) -> URL? {
    let ext = fileExtension ?? inferImageExtension(from: data)
    let target = FileManager.default.temporaryDirectory.appendingPathComponent(
      "browne-shared-\(UUID().uuidString).\(ext)"
    )
    do {
      try data.write(to: target, options: .atomic)
      return target
    } catch {
      return nil
    }
  }

  nonisolated private static func inferImageExtension(from data: Data) -> String {
    let bytes = [UInt8](data.prefix(12))
    if bytes.starts(with: [0x89, 0x50, 0x4E, 0x47]) {
      return "png"
    }
    if bytes.starts(with: [0xFF, 0xD8, 0xFF]) {
      return "jpg"
    }
    if bytes.starts(with: [0x47, 0x49, 0x46, 0x38]) {
      return "gif"
    }
    if bytes.count >= 12,
      bytes[0...3] == [0x52, 0x49, 0x46, 0x46],
      bytes[8...11] == [0x57, 0x45, 0x42, 0x50]
    {
      return "webp"
    }
    return "png"
  }
}
