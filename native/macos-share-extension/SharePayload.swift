import Foundation

public struct SharePayload: Sendable, Equatable {
  public var url: URL?
  public var text: String?
  public var title: String?
  public var filePaths: [String]
  public var source: String

  public init(
    url: URL? = nil,
    text: String? = nil,
    title: String? = nil,
    filePaths: [String] = [],
    source: String = "macos-share-extension"
  ) {
    self.url = url
    self.text = text
    self.title = title
    self.filePaths = filePaths
    self.source = source
  }
}

public enum ShareURLBuilder {
  public static let maxFileCount = 10
  public static let maxTextLength = 16_000

  private static let queryValueAllowedCharacterSet: CharacterSet = {
    var allowed = CharacterSet.urlQueryAllowed
    allowed.remove(charactersIn: "+&=;")
    return allowed
  }()

  public static func isSupportedWebURL(_ url: URL) -> Bool {
    guard let scheme = url.scheme?.lowercased(), scheme == "http" || scheme == "https" else {
      return false
    }
    guard let host = url.host, host.isEmpty == false else {
      return false
    }
    return true
  }

  public static func normalizeText(_ raw: String?, maxLength: Int = maxTextLength) -> String? {
    guard let raw else { return nil }
    let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
    guard trimmed.isEmpty == false else { return nil }
    if trimmed.count <= maxLength {
      return trimmed
    }
    return String(trimmed.prefix(maxLength))
  }

  public static func normalizeFilePaths(_ rawPaths: [String]) -> [String] {
    var seen = Set<String>()
    var result: [String] = []
    for raw in rawPaths {
      let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
      guard trimmed.hasPrefix("/") else { continue }
      if seen.insert(trimmed).inserted {
        result.append(trimmed)
        if result.count >= maxFileCount {
          break
        }
      }
    }
    return result
  }

  public static func buildURL(scheme: String = "browne", payload: SharePayload) -> URL? {
    let validURL = payload.url.flatMap { isSupportedWebURL($0) ? $0 : nil }
    let normalizedTitle = normalizeText(payload.title, maxLength: 512)
    var normalizedText = normalizeText(payload.text)

    if let validURL, let text = normalizedText, text == validURL.absoluteString {
      normalizedText = nil
    }
    if validURL != nil, let normalizedTitle, let text = normalizedText, text == normalizedTitle {
      normalizedText = nil
    }

    let normalizedFiles = normalizeFilePaths(payload.filePaths)
    if validURL == nil && normalizedText == nil && normalizedTitle == nil && normalizedFiles.isEmpty {
      return nil
    }

    var pairs: [(String, String)] = []
    if let validURL {
      pairs.append(("url", validURL.absoluteString))
    }
    if let normalizedTitle {
      pairs.append(("title", normalizedTitle))
    }
    if let normalizedText {
      pairs.append(("text", normalizedText))
    }
    for filePath in normalizedFiles {
      pairs.append(("file", filePath))
    }
    let normalizedSource = payload.source.trimmingCharacters(in: .whitespacesAndNewlines)
    if normalizedSource.isEmpty == false {
      pairs.append(("source", normalizedSource))
    }

    var components = URLComponents()
    components.scheme = scheme
    components.host = "share"
    components.percentEncodedQuery = pairs
      .map { key, value in
        let encodedKey = encodeQueryComponent(key)
        let encodedValue = encodeQueryComponent(value)
        return "\(encodedKey)=\(encodedValue)"
      }
      .joined(separator: "&")

    return components.url
  }

  private static func encodeQueryComponent(_ value: String) -> String {
    value.addingPercentEncoding(withAllowedCharacters: queryValueAllowedCharacterSet) ?? ""
  }
}
