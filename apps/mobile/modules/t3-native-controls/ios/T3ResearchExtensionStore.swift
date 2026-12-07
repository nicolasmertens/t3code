import Foundation
import Security

struct T3ResearchExtensionTarget: Codable, Equatable {
  let environmentId: String
  let environmentLabel: String
  let httpBaseUrl: String
  let bearerToken: String
}

enum T3ResearchExtensionStore {
  private static let serviceName = "com.browne.research-extension"
  private static let accountName = "targets.v1"

  static func saveTargets(_ rawTargets: [[String: String]]) -> Bool {
    let targets = rawTargets.compactMap { entry -> T3ResearchExtensionTarget? in
      guard
        let environmentId = entry["environmentId"]?.trimmingCharacters(in: .whitespacesAndNewlines),
        let httpBaseUrl = entry["httpBaseUrl"]?.trimmingCharacters(in: .whitespacesAndNewlines),
        let bearerToken = entry["bearerToken"]?.trimmingCharacters(in: .whitespacesAndNewlines),
        !environmentId.isEmpty,
        !httpBaseUrl.isEmpty,
        !bearerToken.isEmpty
      else {
        return nil
      }
      let rawLabel = entry["environmentLabel"]?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
      let environmentLabel = rawLabel.isEmpty ? environmentId : rawLabel
      return T3ResearchExtensionTarget(
        environmentId: environmentId,
        environmentLabel: environmentLabel,
        httpBaseUrl: httpBaseUrl,
        bearerToken: bearerToken
      )
    }

    if targets.isEmpty {
      return clearTargets()
    }

    guard let payload = try? JSONEncoder().encode(targets) else {
      return false
    }

    var deleteQuery = baseQuery()
    if let accessGroup = resolvedAccessGroup() {
      deleteQuery[kSecAttrAccessGroup as String] = accessGroup
    }
    SecItemDelete(deleteQuery as CFDictionary)

    var addQuery = deleteQuery
    addQuery[kSecValueData as String] = payload
    addQuery[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlock

    let status = SecItemAdd(addQuery as CFDictionary, nil)
    if status == errSecSuccess {
      return true
    }

    // Fallback without explicit access group if Info.plist omits BrowneKeychainAccessGroup.
    if deleteQuery[kSecAttrAccessGroup as String] != nil {
      var fallbackDelete = baseQuery()
      SecItemDelete(fallbackDelete as CFDictionary)
      fallbackDelete[kSecValueData as String] = payload
      fallbackDelete[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlock
      return SecItemAdd(fallbackDelete as CFDictionary, nil) == errSecSuccess
    }
    return false
  }

  @discardableResult
  static func clearTargets() -> Bool {
    var query = baseQuery()
    if let accessGroup = resolvedAccessGroup() {
      query[kSecAttrAccessGroup as String] = accessGroup
    }
    let status = SecItemDelete(query as CFDictionary)
    return status == errSecSuccess || status == errSecItemNotFound
  }

  private static func baseQuery() -> [String: Any] {
    [
      kSecClass as String: kSecClassGenericPassword,
      kSecAttrService as String: serviceName,
      kSecAttrAccount as String: accountName,
    ]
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
