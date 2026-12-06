import ExpoModulesCore
import Foundation

public final class T3VoiceCallModule: Module {
  private static let maxInFlightAudioSends = 25
  private static let heartbeatFrame = "{\"_tag\":\"Pong\"}"

  private let lock = NSLock()
  private let audio = VoiceCallAudioEngine()
  private var session: URLSession?
  private var task: URLSessionWebSocketTask?
  private var pingTimer: DispatchSourceTimer?
  private var pingTimeoutTimer: DispatchSourceTimer?
  private var initialConfigJson: String?
  private var intentionalStop = false
  private var inFlightAudioSends = 0
  private var currentRouteName = "Speaker"

  private let delegateQueue: OperationQueue = {
    let queue = OperationQueue()
    queue.maxConcurrentOperationCount = 1
    return queue
  }()

  public func definition() -> ModuleDefinition {
    Name("T3VoiceCall")
    Events("onState", "onEvent", "onLevel", "onRoute", "onError", "onOfflineLimit")

    AsyncFunction("start") { (urlString: String, configJson: String, speaker: Bool) in
      guard let url = URL(string: urlString) else {
        throw NSError(domain: "T3VoiceCall", code: 1, userInfo: [NSLocalizedDescriptionKey: "Invalid WebSocket URL"])
      }
      self.teardownSession(intentional: true)

      self.audio.onUplinkPcm16k = { [weak self] pcm in
        self?.sendAudioFrame(pcm)
      }
      self.audio.onLevel = { [weak self] level in
        self?.sendEvent("onLevel", ["level": level])
      }
      self.audio.onRouteChange = { [weak self] route in
        self?.withLock { self?.currentRouteName = route }
        self?.sendEvent("onRoute", ["route": route])
      }
      self.audio.onSpeakingChange = { [weak self] speaking in
        self?.sendPlaybackState(speaking: speaking)
      }
      self.audio.onError = { [weak self] message in
        self?.sendEvent("onError", ["message": message])
      }
      self.audio.onOfflineRecordingLimitReached = { [weak self] in
        self?.sendEvent("onOfflineLimit", [:])
      }

      try self.audio.start(speaker: speaker)

      let urlSession = self.makeSession()
      let socketTask = urlSession.webSocketTask(with: url)
      socketTask.maximumMessageSize = 8 * 1024 * 1024

      self.withLock {
        self.intentionalStop = false
        self.session = urlSession
        self.task = socketTask
        self.initialConfigJson = configJson
      }

      self.sendEvent("onState", ["state": "connecting"])
      socketTask.resume()
      self.receiveLoop(task: socketTask)
    }

    Function("stop") {
      self.teardownSession(intentional: true)
      self.audio.stop()
      self.sendEvent("onState", ["state": "ended"])
    }

    Function("setMuted") { (muted: Bool) in
      self.audio.setMuted(muted)
    }

    Function("setSpeaker") { (speaker: Bool) in
      try self.audio.setSpeaker(speaker)
    }

    Function("interruptPlayback") {
      self.audio.interruptPlayback()
    }

    Function("sendControl") { (json: String) in
      guard let socketTask = self.withLock({ self.task }) else { return }
      socketTask.send(.string(json)) { [weak self] error in
        if let error {
          self?.sendEvent("onError", ["message": error.localizedDescription])
        }
      }
    }

    Function("playCue") { (cue: String) in
      self.audio.playCue(cue)
    }

    AsyncFunction("startOfflineRecording") { () throws in
      self.audio.onOfflineRecordingLimitReached = { [weak self] in
        self?.sendEvent("onOfflineLimit", [:])
      }
      try self.audio.startOfflineRecording()
    }

    AsyncFunction("stopOfflineRecording") { () throws -> String? in
      return try self.audio.stopOfflineRecording()
    }

    Function("cancelOfflineRecording") {
      self.audio.cancelOfflineRecording()
    }

    Function("deleteTempRecording") { (uriString: String) in
      guard let url = URL(string: uriString), url.isFileURL else { return }
      let standardized = url.standardizedFileURL
      let tempRoot = FileManager.default.temporaryDirectory.standardizedFileURL
      let prefix = tempRoot.path.hasSuffix("/") ? tempRoot.path : "\(tempRoot.path)/"
      guard standardized.path.hasPrefix(prefix),
        standardized.lastPathComponent.hasPrefix("t3-offline-note-"),
        standardized.pathExtension == "wav"
      else {
        return
      }
      try? FileManager.default.removeItem(at: standardized)
    }

    OnDestroy {
      self.teardownSession(intentional: true)
      self.audio.stop()
    }
  }

  private func makeSession() -> URLSession {
    let configuration = URLSessionConfiguration.default
    // Dev clients register URLProtocol classes that intercept WebSocket upgrades.
    configuration.protocolClasses = []
    configuration.waitsForConnectivity = false
    configuration.timeoutIntervalForRequest = 20
    return URLSession(configuration: configuration, delegate: VoiceCallSocketDelegate(module: self), delegateQueue: delegateQueue)
  }

  private func sendPlaybackState(speaking: Bool) {
    let (socketTask, route) = withLock { (self.task, self.currentRouteName) }
    guard let socketTask, socketTask.state == .running else { return }
    let payload: [String: Any] = [
      "type": "playback_state",
      "speaking": speaking,
      "route": route,
    ]
    guard let data = try? JSONSerialization.data(withJSONObject: payload),
      let json = String(data: data, encoding: .utf8)
    else { return }
    socketTask.send(.string(json)) { _ in }
  }

  private func sendAudioFrame(_ pcm: Data) {
    let socketTask = withLock { () -> URLSessionWebSocketTask? in
      guard let currentTask = self.task, currentTask.state == .running, !self.intentionalStop else {
        return nil
      }
      if self.inFlightAudioSends >= Self.maxInFlightAudioSends {
        return nil
      }
      self.inFlightAudioSends += 1
      return currentTask
    }
    guard let socketTask else { return }
    var frame = Data(capacity: 5 + pcm.count)
    frame.append(0x01)
    var zeroTurnId = UInt32(0).bigEndian
    withUnsafeBytes(of: &zeroTurnId) { frame.append(contentsOf: $0) }
    frame.append(pcm)
    socketTask.send(.data(frame)) { [weak self] error in
      guard let self else { return }
      let shouldFail = self.withLock { () -> Bool in
        if self.inFlightAudioSends > 0 {
          self.inFlightAudioSends -= 1
        }
        guard error != nil else { return false }
        return self.task === socketTask && !self.intentionalStop
      }
      if shouldFail, let error {
        self.sendEvent("onError", ["message": error.localizedDescription])
        self.sendEvent("onState", ["state": "disconnected"])
        self.teardownSession(intentional: false)
      }
    }
  }

  private func receiveLoop(task socketTask: URLSessionWebSocketTask) {
    socketTask.receive { [weak self] result in
      guard let self else { return }
      switch result {
      case .success(.data(let data)):
        if data.count >= 5 && data[0] == 0x02 {
          let turnId = data.withUnsafeBytes { raw -> UInt32 in
            let b1 = UInt32(raw[1]) << 24
            let b2 = UInt32(raw[2]) << 16
            let b3 = UInt32(raw[3]) << 8
            let b4 = UInt32(raw[4])
            return b1 | b2 | b3 | b4
          }
          let pcm = data.subdata(in: 5..<data.count)
          self.audio.enqueue(pcm24k: pcm, turnId: turnId)
        }
        self.receiveLoop(task: socketTask)

      case .success(.string(let text)):
        if text == Self.heartbeatFrame {
          self.receiveLoop(task: socketTask)
          return
        }
        if let data = text.data(using: .utf8),
          let parsed = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
          let type = parsed["type"] as? String,
          type == "interrupt",
          let turnIdNum = parsed["turnId"] as? NSNumber {
          self.audio.flush(throughTurnId: turnIdNum.uint32Value)
        }
        self.sendEvent("onEvent", ["json": text])
        self.receiveLoop(task: socketTask)

      case .success:
        self.receiveLoop(task: socketTask)

      case .failure(let error):
        let isActive = self.withLock { self.task === socketTask && !self.intentionalStop }
        if isActive {
          self.sendEvent("onError", ["message": error.localizedDescription])
          self.sendEvent("onState", ["state": "disconnected"])
          self.teardownSession(intentional: false)
        }
      }
    }
  }

  private func startPingWatchdog(task socketTask: URLSessionWebSocketTask) {
    let pingQueue = DispatchQueue.global(qos: .utility)
    let timer = DispatchSource.makeTimerSource(queue: pingQueue)
    timer.schedule(deadline: .now() + 4, repeating: 4)
    timer.setEventHandler { [weak self] in
      guard let self else { return }
      let isCurrent = self.withLock { self.task === socketTask && !self.intentionalStop }
      guard isCurrent else {
        timer.cancel()
        return
      }

      let deadlineTimer = DispatchSource.makeTimerSource(queue: pingQueue)
      deadlineTimer.schedule(deadline: .now() + 3)
      deadlineTimer.setEventHandler { [weak self] in
        guard let self else { return }
        let timedOut = self.withLock { () -> Bool in
          guard self.pingTimeoutTimer === deadlineTimer, self.task === socketTask, !self.intentionalStop else {
            return false
          }
          self.pingTimeoutTimer = nil
          return true
        }
        if timedOut {
          self.sendEvent("onError", ["message": "Voice connection lost (ping timeout)"])
          self.sendEvent("onState", ["state": "disconnected"])
          self.teardownSession(intentional: false)
        }
      }
      self.withLock {
        self.pingTimeoutTimer?.cancel()
        self.pingTimeoutTimer = deadlineTimer
      }
      deadlineTimer.resume()

      socketTask.sendPing { [weak self] error in
        deadlineTimer.cancel()
        guard let self else { return }
        self.withLock {
          if self.pingTimeoutTimer === deadlineTimer {
            self.pingTimeoutTimer = nil
          }
        }
        guard let error else { return }
        let stillCurrent = self.withLock { self.task === socketTask && !self.intentionalStop }
        if stillCurrent {
          self.sendEvent("onError", ["message": "Voice connection ping timeout: \(error.localizedDescription)"])
          self.sendEvent("onState", ["state": "disconnected"])
          self.teardownSession(intentional: false)
        }
      }
    }
    withLock {
      pingTimer?.cancel()
      pingTimer = timer
    }
    timer.resume()
  }

  fileprivate func didOpen(task socketTask: URLSessionWebSocketTask) {
    let configJson = withLock { () -> String? in
      guard self.task === socketTask else { return nil }
      return self.initialConfigJson
    }
    guard let configJson else { return }
    sendEvent("onState", ["state": "connected"])
    startPingWatchdog(task: socketTask)
    socketTask.send(.string(configJson)) { [weak self] error in
      if let error {
        self?.sendEvent("onError", ["message": error.localizedDescription])
      }
    }
  }

  fileprivate func didClose(task socketTask: URLSessionWebSocketTask, code: URLSessionWebSocketTask.CloseCode) {
    let outcome = withLock { () -> (isCurrent: Bool, wasExpected: Bool) in
      guard self.task === socketTask else { return (false, true) }
      return (true, self.intentionalStop || code == .normalClosure)
    }
    guard outcome.isCurrent else { return }
    teardownSession(intentional: false)
    sendEvent("onState", ["state": outcome.wasExpected ? "ended" : "disconnected"])
  }

  fileprivate func didComplete(task socketTask: URLSessionTask, error: Error?) {
    let shouldNotify = withLock { () -> Bool in
      guard self.task === socketTask, !self.intentionalStop else { return false }
      return true
    }
    guard shouldNotify else { return }
    teardownSession(intentional: false)
    if let error {
      sendEvent("onError", ["message": error.localizedDescription])
    }
    sendEvent("onState", ["state": "disconnected"])
  }

  private func teardownSession(intentional: Bool) {
    let (timer, timeoutTimer, currentTask, currentSession) = withLock { () -> (DispatchSourceTimer?, DispatchSourceTimer?, URLSessionWebSocketTask?, URLSession?) in
      intentionalStop = intentional
      inFlightAudioSends = 0
      let t = pingTimer
      pingTimer = nil
      let tt = pingTimeoutTimer
      pingTimeoutTimer = nil
      let wt = task
      task = nil
      let s = session
      session = nil
      return (t, tt, wt, s)
    }
    timer?.cancel()
    timeoutTimer?.cancel()
    if intentional {
      currentTask?.cancel(with: .normalClosure, reason: nil)
    } else {
      currentTask?.cancel()
    }
    currentSession?.invalidateAndCancel()
  }

  private func withLock<T>(_ body: () -> T) -> T {
    lock.lock()
    defer { lock.unlock() }
    return body()
  }
}

private final class VoiceCallSocketDelegate: NSObject, URLSessionWebSocketDelegate {
  weak var module: T3VoiceCallModule?

  init(module: T3VoiceCallModule) {
    self.module = module
  }

  func urlSession(_ session: URLSession, webSocketTask: URLSessionWebSocketTask, didOpenWithProtocol protocol: String?) {
    module?.didOpen(task: webSocketTask)
  }

  func urlSession(_ session: URLSession, webSocketTask: URLSessionWebSocketTask, didCloseWith closeCode: URLSessionWebSocketTask.CloseCode, reason: Data?) {
    module?.didClose(task: webSocketTask, code: closeCode)
  }

  func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
    module?.didComplete(task: task, error: error)
  }
}
