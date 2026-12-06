import Foundation
import Testing
@testable import BrowneSharePayload

struct SharePayloadTests {
  @Test func buildsURLWithEncodedPlusAmpersandEqualsAndUnicode() throws {
    let webURL = try #require(URL(string: "https://x.com/dhh/status/123?s=12&a=xyz"))
    let payload = SharePayload(
      url: webURL,
      text: "C++ & Swift = great!",
      title: "Post Title: Café & Draft",
      filePaths: ["/Users/nico/Downloads/shot.png"],
      source: "macos-share-extension"
    )

    let shareURL = try #require(ShareURLBuilder.buildURL(scheme: "browne", payload: payload))
    #expect(shareURL.scheme == "browne")
    #expect(shareURL.host == "share")

    let query = try #require(shareURL.query)
    // '+' must remain percent-encoded so JS URLSearchParams does not decode it as space.
    #expect(query.contains("%2B%2B"))

    let components = try #require(URLComponents(url: shareURL, resolvingAgainstBaseURL: false))
    let items = components.queryItems ?? []
    #expect(items.first(where: { $0.name == "url" })?.value == "https://x.com/dhh/status/123?s=12&a=xyz")
    #expect(items.first(where: { $0.name == "text" })?.value == "C++ & Swift = great!")
    #expect(items.first(where: { $0.name == "title" })?.value == "Post Title: Café & Draft")
    #expect(items.filter({ $0.name == "file" }).map(\.value) == ["/Users/nico/Downloads/shot.png"])
    #expect(items.first(where: { $0.name == "source" })?.value == "macos-share-extension")
  }

  @Test func omitsDuplicateTextMatchingURLOrTitle() throws {
    let webURL = try #require(URL(string: "https://example.com/article?id=1"))
    let matchingURLPayload = SharePayload(
      url: webURL,
      text: "https://example.com/article?id=1",
      title: "Article"
    )
    let urlOnly = try #require(ShareURLBuilder.buildURL(payload: matchingURLPayload))
    let urlComponents = try #require(URLComponents(url: urlOnly, resolvingAgainstBaseURL: false))
    #expect(urlComponents.queryItems?.contains(where: { $0.name == "text" }) == false)

    let matchingTitlePayload = SharePayload(
      url: webURL,
      text: "Article",
      title: "Article"
    )
    let titleAndURL = try #require(ShareURLBuilder.buildURL(payload: matchingTitlePayload))
    let titleComponents = try #require(URLComponents(url: titleAndURL, resolvingAgainstBaseURL: false))
    #expect(titleComponents.queryItems?.contains(where: { $0.name == "text" }) == false)
  }

  @Test func deduplicatesFilesFiltersRelativePathsAndCapsAtMaxFileCount() throws {
    let extraPaths = (0..<15).map { "/tmp/file-\($0).png" }
    let payload = SharePayload(
      filePaths: ["relative/file.txt", "", "/tmp/file-0.png"] + extraPaths
    )

    let shareURL = try #require(ShareURLBuilder.buildURL(payload: payload))
    let components = try #require(URLComponents(url: shareURL, resolvingAgainstBaseURL: false))
    let files = (components.queryItems ?? []).filter { $0.name == "file" }.compactMap(\.value)
    #expect(files.count == ShareURLBuilder.maxFileCount)
    #expect(files.first == "/tmp/file-0.png")
    #expect(files.last == "/tmp/file-9.png")
  }

  @Test func rejectsUnsupportedURLSchemesAndEmptyPayloads() {
    let jsURL = URL(string: "javascript:alert(1)")
    #expect(ShareURLBuilder.buildURL(payload: SharePayload(url: jsURL)) == nil)
    #expect(ShareURLBuilder.buildURL(payload: SharePayload()) == nil)
    #expect(ShareURLBuilder.buildURL(payload: SharePayload(text: "   \n  ")) == nil)
  }
}
