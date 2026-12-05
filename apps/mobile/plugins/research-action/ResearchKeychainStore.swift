import Foundation
import Security

struct ResearchExtensionTarget: Decodable, Equatable {
  let environmentId: String
  let environmentLabel: String
  let httpBaseUrl: String
  let bearerToken: String
}

enum ResearchKeychainStore {
  private static let serviceName = "com.browne.research-extension"
  private static let accountName = "targets.v1"

  static func loadTargets() -> [ResearchExtensionTarget] {
    if let accessGroup = resolvedAccessGroup(),
       let targets = readTargets(accessGroup: accessGroup) {
      return targets
    }
    return readTargets(accessGroup: nil) ?? []
  }

  private static func readTargets(accessGroup: String?) -> [ResearchExtensionTarget]? {
    var query: [String: Any] = [
      kSecClass as String: kSecClassGenericPassword,
      kSecAttrService as String: serviceName,
      kSecAttrAccount as String: accountName,
      kSecReturnData as String: true,
      kSecMatchLimit as String: kSecMatchLimitOne,
    ]
    if let accessGroup {
      query[kSecAttrAccessGroup as String] = accessGroup
    }

    var item: CFTypeRef?
    let status = SecItemCopyMatching(query as CFDictionary, &item)
    guard status == errSecSuccess, let data = item as? Data else {
      return nil
    }
    return try? JSONDecoder().decode([ResearchExtensionTarget].self, from: data)
  }

  private static func resolvedAccessGroup() -> String? {
    guard let raw = Bundle.main.object(forInfoDictionaryKey: "BrowneKeychainAccessGroup") as? String else {
      return nil
    }
    let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
    if trimmed.isEmpty || trimmed.contains("$(") {
      return nil
    }
    return trimmed
  }
}

enum ResearchUrlCleaner {
  private static let xHostnames: Set<String> = [
    "x.com",
    "www.x.com",
    "mobile.x.com",
    "twitter.com",
    "www.twitter.com",
    "mobile.twitter.com",
    "fxtwitter.com",
    "vxtwitter.com",
  ]

  private static let youtubeHostnames: Set<String> = [
    "youtube.com",
    "www.youtube.com",
    "m.youtube.com",
    "youtu.be",
  ]

  private static let redditHostnames: Set<String> = [
    "reddit.com",
    "www.reddit.com",
    "old.reddit.com",
    "m.reddit.com",
    "redd.it",
  ]

  private static let globalTrackingParams: Set<String> = [
    "fbclid",
    "gclid",
    "gbraid",
    "wbraid",
    "dclid",
    "mc_cid",
    "mc_eid",
    "mkt_tok",
    "igshid",
    "igsh",
    "si",
    "trk",
    "trkinfo",
    "trackingid",
    "lipi",
    "midtoken",
    "midsig",
    "ref_src",
    "ref_url",
    "share_id",
    "rdt",
    "twclid",
    "yclid",
    "_hsenc",
    "_hsmi",
    "hsctatracking",
    "spm",
    "pp",
    "ab_channel",
  ]

  private static let xTrackingParams: Set<String> = [
    "s",
    "t",
    "a",
    "src",
    "cxt",
    "cn",
    "reflog",
    "mx",
    "ref",
    "feature",
  ]

  private static let youtubePreservedParams: Set<String> = ["v", "t", "list", "index"]
  private static let youtubeTrackingParams: Set<String> = ["si", "pp", "feature", "ab_channel"]
  private static let redditTrackingParams: Set<String> = [
    "rdt",
    "share_id",
    "ref",
    "ref_source",
    "correlation_id",
  ]

  static func cleanSharedUrl(_ raw: String) -> String {
    let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
    guard
      !trimmed.isEmpty,
      var components = URLComponents(string: trimmed),
      let scheme = components.scheme?.lowercased(),
      scheme == "http" || scheme == "https",
      let hostLower = components.host?.lowercased()
    else {
      return trimmed
    }

    let isX = xHostnames.contains(hostLower)
    let isYouTube = youtubeHostnames.contains(hostLower)
    let isReddit = redditHostnames.contains(hostLower)

    if isX {
      components.host = "x.com"
      if components.path.contains("/status/") && components.path.hasSuffix("/") {
        while components.path.count > 1 && components.path.hasSuffix("/") {
          components.path.removeLast()
        }
      }
    }

    if let queryItems = components.queryItems {
      let filtered = queryItems.filter { item in
        let keyLower = item.name.lowercased()
        if isYouTube && youtubePreservedParams.contains(keyLower) {
          return true
        }
        if keyLower.hasPrefix("utm_") || globalTrackingParams.contains(keyLower) {
          return false
        }
        if isX && xTrackingParams.contains(keyLower) {
          return false
        }
        if isYouTube && youtubeTrackingParams.contains(keyLower) {
          return false
        }
        if isReddit && redditTrackingParams.contains(keyLower) {
          return false
        }
        return true
      }
      components.queryItems = filtered.isEmpty ? nil : filtered
    }

    return components.string ?? trimmed
  }

  static func firstHttpUrl(in text: String) -> String? {
    guard let detector = try? NSDataDetector(types: NSTextCheckingResult.CheckingType.link.rawValue) else {
      return nil
    }
    let range = NSRange(text.startIndex..<text.endIndex, in: text)
    let matches = detector.matches(in: text, options: [], range: range)
    for match in matches {
      guard
        let url = match.url,
        let scheme = url.scheme?.lowercased(),
        scheme == "http" || scheme == "https"
      else {
        continue
      }
      return cleanSharedUrl(url.absoluteString)
    }
    return nil
  }
}
