import Foundation
import UIKit
import UniformTypeIdentifiers

private struct SharedResearchPayload {
  let url: String?
  let text: String?
  let title: String?
}

private struct BringResearchRequestBody: Encodable {
  let url: String?
  let text: String?
  let title: String?
  let source: String
}

private struct BringResearchResponseBody: Decodable {
  let title: String
  let projectTitle: String
  let tags: [String]
  let created: Bool
}

@objc(ResearchActionViewController)
final class ResearchActionViewController: UIViewController {
  private let iconView = UIImageView()
  private let spinner = UIActivityIndicatorView(style: .medium)
  private let titleLabel = UILabel()
  private let subtitleLabel = UILabel()
  private let buttonStack = UIStackView()
  private let retryButton = UIButton(type: .system)
  private let doneButton = UIButton(type: .system)

  private var didStartSubmission = false
  private var activeTask: Task<Void, Never>?

  override func viewDidLoad() {
    super.viewDidLoad()
    configureSheetPresentation()
    configureViews()
  }

  override func viewDidAppear(_ animated: Bool) {
    super.viewDidAppear(animated)
    guard !didStartSubmission else {
      return
    }
    didStartSubmission = true
    startSubmission()
  }

  override func viewWillDisappear(_ animated: Bool) {
    super.viewWillDisappear(animated)
    activeTask?.cancel()
  }

  private func configureSheetPresentation() {
    preferredContentSize = CGSize(width: 0, height: 176)
    guard let sheet = sheetPresentationController else {
      return
    }
    let compactDetent = UISheetPresentationController.Detent.custom(
      identifier: UISheetPresentationController.Detent.Identifier("compact")
    ) { _ in
      176
    }
    sheet.detents = [compactDetent]
    sheet.selectedDetentIdentifier = UISheetPresentationController.Detent.Identifier("compact")
    sheet.prefersGrabberVisible = true
    sheet.preferredCornerRadius = 20
  }

  private func configureViews() {
    view.backgroundColor = .systemBackground

    let statusBadge = UIView()
    statusBadge.translatesAutoresizingMaskIntoConstraints = false
    statusBadge.widthAnchor.constraint(equalToConstant: 36).isActive = true
    statusBadge.heightAnchor.constraint(equalToConstant: 36).isActive = true

    spinner.translatesAutoresizingMaskIntoConstraints = false
    spinner.hidesWhenStopped = true
    statusBadge.addSubview(spinner)

    iconView.translatesAutoresizingMaskIntoConstraints = false
    iconView.contentMode = .scaleAspectFit
    iconView.isHidden = true
    statusBadge.addSubview(iconView)

    NSLayoutConstraint.activate([
      spinner.centerXAnchor.constraint(equalTo: statusBadge.centerXAnchor),
      spinner.centerYAnchor.constraint(equalTo: statusBadge.centerYAnchor),
      iconView.centerXAnchor.constraint(equalTo: statusBadge.centerXAnchor),
      iconView.centerYAnchor.constraint(equalTo: statusBadge.centerYAnchor),
      iconView.widthAnchor.constraint(equalToConstant: 28),
      iconView.heightAnchor.constraint(equalToConstant: 28),
    ])

    titleLabel.font = .preferredFont(forTextStyle: .headline)
    titleLabel.textColor = .label
    titleLabel.numberOfLines = 1
    titleLabel.adjustsFontForContentSizeCategory = true

    subtitleLabel.font = .preferredFont(forTextStyle: .subheadline)
    subtitleLabel.textColor = .secondaryLabel
    subtitleLabel.numberOfLines = 2
    subtitleLabel.adjustsFontForContentSizeCategory = true

    let textStack = UIStackView(arrangedSubviews: [titleLabel, subtitleLabel])
    textStack.axis = .vertical
    textStack.spacing = 4
    textStack.alignment = .fill

    let headerRow = UIStackView(arrangedSubviews: [statusBadge, textStack])
    headerRow.axis = .horizontal
    headerRow.spacing = 12
    headerRow.alignment = .center

    var retryConfig = UIButton.Configuration.filled()
    retryConfig.title = "Retry"
    retryConfig.cornerStyle = .capsule
    retryConfig.baseBackgroundColor = .label
    retryConfig.baseForegroundColor = .systemBackground
    retryButton.configuration = retryConfig
    retryButton.addTarget(self, action: #selector(handleRetry), for: .touchUpInside)

    var doneConfig = UIButton.Configuration.tinted()
    doneConfig.title = "Done"
    doneConfig.cornerStyle = .capsule
    doneConfig.baseBackgroundColor = .secondarySystemFill
    doneConfig.baseForegroundColor = .label
    doneButton.configuration = doneConfig
    doneButton.addTarget(self, action: #selector(handleDone), for: .touchUpInside)

    buttonStack.axis = .horizontal
    buttonStack.spacing = 10
    buttonStack.distribution = .fillEqually
    buttonStack.addArrangedSubview(retryButton)
    buttonStack.addArrangedSubview(doneButton)
    buttonStack.isHidden = true

    let containerStack = UIStackView(arrangedSubviews: [headerRow, buttonStack])
    containerStack.translatesAutoresizingMaskIntoConstraints = false
    containerStack.axis = .vertical
    containerStack.spacing = 16
    containerStack.alignment = .fill
    view.addSubview(containerStack)

    NSLayoutConstraint.activate([
      containerStack.leadingAnchor.constraint(equalTo: view.safeAreaLayoutGuide.leadingAnchor, constant: 20),
      containerStack.trailingAnchor.constraint(equalTo: view.safeAreaLayoutGuide.trailingAnchor, constant: -20),
      containerStack.topAnchor.constraint(equalTo: view.safeAreaLayoutGuide.topAnchor, constant: 24),
      containerStack.bottomAnchor.constraint(lessThanOrEqualTo: view.safeAreaLayoutGuide.bottomAnchor, constant: -16),
    ])
  }

  private func showLoading() {
    iconView.isHidden = true
    spinner.startAnimating()
    titleLabel.text = "Sending to Browne..."
    subtitleLabel.text = "Creating No project research thread"
    buttonStack.isHidden = true
  }

  private func showSuccess(_ response: BringResearchResponseBody) {
    spinner.stopAnimating()
    let config = UIImage.SymbolConfiguration(pointSize: 24, weight: .semibold)
    iconView.image = UIImage(systemName: "checkmark.circle.fill", withConfiguration: config)
    iconView.tintColor = .systemGreen
    iconView.isHidden = false

    titleLabel.text = response.created ? "Researching in Browne" : "Already in Browne"
    let tagSuffix = response.tags.map { "#\($0)" }.joined(separator: " ")
    subtitleLabel.text = tagSuffix.isEmpty
      ? response.projectTitle
      : "\(response.projectTitle) · \(tagSuffix)"
    buttonStack.isHidden = true

    UINotificationFeedbackGenerator().notificationOccurred(.success)
    DispatchQueue.main.asyncAfter(deadline: .now() + 0.95) { [weak self] in
      self?.finishExtension()
    }
  }

  private func showFailure(_ message: String, allowRetry: Bool) {
    spinner.stopAnimating()
    let config = UIImage.SymbolConfiguration(pointSize: 24, weight: .semibold)
    iconView.image = UIImage(systemName: "exclamationmark.circle.fill", withConfiguration: config)
    iconView.tintColor = .systemOrange
    iconView.isHidden = false

    titleLabel.text = "Could not send to Browne"
    subtitleLabel.text = message
    retryButton.isHidden = !allowRetry
    buttonStack.isHidden = false

    UINotificationFeedbackGenerator().notificationOccurred(.error)
  }

  private func startSubmission() {
    showLoading()
    activeTask?.cancel()
    activeTask = Task { @MainActor [weak self] in
      guard let self else {
        return
      }
      await self.performSubmission()
    }
  }

  @MainActor
  private func performSubmission() async {
    let targets = ResearchKeychainStore.loadTargets()
    guard !targets.isEmpty else {
      showFailure("Open Browne once to connect your server.", allowRetry: false)
      return
    }

    let payload = await extractSharedPayload()
    guard payload.url != nil || (payload.text?.isEmpty == false) else {
      showFailure("Nothing shareable was found in this item.", allowRetry: false)
      return
    }

    let body = BringResearchRequestBody(
      url: payload.url,
      text: payload.text,
      title: payload.title,
      source: "ios-action-extension"
    )
    guard let bodyData = try? JSONEncoder().encode(body) else {
      showFailure("Could not encode research request.", allowRetry: false)
      return
    }

    var sawAuthError = false
    var lastErrorMessage = "Check your connection to Browne and try again."

    for target in targets {
      if Task.isCancelled {
        return
      }
      do {
        let outcome = try await sendResearchRequest(to: target, body: bodyData)
        switch outcome {
        case .success(let response):
          showSuccess(response)
          return
        case .unauthorized:
          sawAuthError = true
          lastErrorMessage = "Session expired - open Browne to reconnect."
        case .serverError(let detail):
          lastErrorMessage = detail
        }
      } catch {
        lastErrorMessage = error.localizedDescription
      }
    }

    showFailure(lastErrorMessage, allowRetry: !sawAuthError)
  }

  private enum SendOutcome {
    case success(BringResearchResponseBody)
    case unauthorized
    case serverError(String)
  }

  private func sendResearchRequest(
    to target: ResearchExtensionTarget,
    body: Data
  ) async throws -> SendOutcome {
    let base = target.httpBaseUrl.trimmingCharacters(in: CharacterSet(charactersIn: "/"))
    guard let endpointUrl = URL(string: "\(base)/api/fleet/bring-research") else {
      return .serverError("Invalid Browne server URL.")
    }

    var request = URLRequest(url: endpointUrl)
    request.httpMethod = "POST"
    request.timeoutInterval = 12
    request.setValue("application/json", forHTTPHeaderField: "Content-Type")
    request.setValue("Bearer \(target.bearerToken)", forHTTPHeaderField: "Authorization")
    request.httpBody = body

    let config = URLSessionConfiguration.ephemeral
    config.timeoutIntervalForRequest = 12
    config.timeoutIntervalForResource = 15
    let session = URLSession(configuration: config)
    defer { session.finishTasksAndInvalidate() }

    let (data, response) = try await session.data(for: request)
    guard let httpResponse = response as? HTTPURLResponse else {
      return .serverError("Unexpected server response.")
    }

    if (200...299).contains(httpResponse.statusCode) {
      guard let decoded = try? JSONDecoder().decode(BringResearchResponseBody.self, from: data) else {
        return .serverError("Invalid response from Browne server.")
      }
      return .success(decoded)
    }

    if httpResponse.statusCode == 401 || httpResponse.statusCode == 403 {
      return .unauthorized
    }

    return .serverError("Browne server returned HTTP \(httpResponse.statusCode).")
  }

  private func extractSharedPayload() async -> SharedResearchPayload {
    let items = extensionContext?.inputItems as? [NSExtensionItem] ?? []
    var extractedUrl: String?
    var extractedText: String?
    var extractedTitle: String?

    for item in items {
      let itemTitle = item.attributedTitle?.string.trimmingCharacters(in: .whitespacesAndNewlines)
      if extractedTitle == nil, let itemTitle, !itemTitle.isEmpty {
        extractedTitle = itemTitle
      }
      let providers = item.attachments ?? []
      for provider in providers {
        if provider.hasItemConformingToTypeIdentifier(UTType.propertyList.identifier),
           let plistResult = await loadItem(from: provider, typeIdentifier: UTType.propertyList.identifier) as? [String: Any],
           let jsResults = plistResult[NSExtensionJavaScriptPreprocessingResultsKey] as? [String: Any] {
          if extractedUrl == nil, let rawUrl = jsResults["URL"] as? String {
            let cleaned = ResearchUrlCleaner.cleanSharedUrl(rawUrl)
            if let parsed = URL(string: cleaned), let scheme = parsed.scheme?.lowercased(),
               scheme == "http" || scheme == "https" {
              extractedUrl = cleaned
            }
          }
          if extractedTitle == nil, let rawTitle = jsResults["title"] as? String {
            let trimmed = rawTitle.trimmingCharacters(in: .whitespacesAndNewlines)
            if !trimmed.isEmpty {
              extractedTitle = trimmed
            }
          }
        }

        if extractedUrl == nil, provider.hasItemConformingToTypeIdentifier(UTType.url.identifier) {
          let loaded = await loadItem(from: provider, typeIdentifier: UTType.url.identifier)
          if let url = loaded as? URL,
             let scheme = url.scheme?.lowercased(),
             scheme == "http" || scheme == "https" {
            extractedUrl = ResearchUrlCleaner.cleanSharedUrl(url.absoluteString)
          } else if let textUrl = loaded as? String,
                    let firstUrl = ResearchUrlCleaner.firstHttpUrl(in: textUrl) {
            extractedUrl = firstUrl
          }
        }

        if extractedText == nil, provider.hasItemConformingToTypeIdentifier(UTType.plainText.identifier) {
          if let text = await loadItem(from: provider, typeIdentifier: UTType.plainText.identifier) as? String {
            let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
            if !trimmed.isEmpty {
              extractedText = trimmed
              if extractedUrl == nil {
                extractedUrl = ResearchUrlCleaner.firstHttpUrl(in: trimmed)
              }
            }
          }
        }
      }
    }

    return SharedResearchPayload(
      url: extractedUrl,
      text: extractedText,
      title: extractedTitle
    )
  }

  private func loadItem(from provider: NSItemProvider, typeIdentifier: String) async -> NSSecureCoding? {
    await withCheckedContinuation { continuation in
      provider.loadItem(forTypeIdentifier: typeIdentifier, options: nil) { item, _ in
        continuation.resume(returning: item)
      }
    }
  }

  @objc
  private func handleRetry() {
    startSubmission()
  }

  @objc
  private func handleDone() {
    finishExtension()
  }

  private func finishExtension() {
    extensionContext?.completeRequest(returningItems: nil)
  }
}
