import Foundation

/// The real transport. One ephemeral session per request, with everything that could hide or reorder the truth
/// switched off: no cache (so the metrics always describe a real network load, docs/SPIKE_RESULTS.md E6), no
/// cookie storage (core owns cookies), no credential storage, and redirects are handed back, never followed.
final class URLSessionTransport: Transport, @unchecked Sendable {
    private let lock = NSLock()
    private var tasks: [String: URLSessionTask] = [:]

    func send(_ request: TransportRequest) async throws -> TransportResponse {
        let config = URLSessionConfiguration.ephemeral
        config.urlCache = nil
        config.requestCachePolicy = .reloadIgnoringLocalCacheData
        config.httpCookieStorage = nil
        config.httpShouldSetCookies = false
        config.urlCredentialStorage = nil
        config.waitsForConnectivity = false
        config.timeoutIntervalForRequest = request.timeout
        config.timeoutIntervalForResource = request.timeout

        var urlRequest = URLRequest(url: request.url, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: request.timeout)
        urlRequest.httpMethod = request.method
        urlRequest.httpShouldHandleCookies = false
        urlRequest.httpBody = request.body
        for (name, value) in request.headers { urlRequest.setValue(value, forHTTPHeaderField: name) }

        let collector = try Collector(sink: request.sink)
        let session = URLSession(configuration: config, delegate: collector, delegateQueue: nil)
        let task = session.dataTask(with: urlRequest)
        lock.withLock { tasks[request.id] = task }
        defer {
            lock.withLock { tasks[request.id] = nil }
            session.finishTasksAndInvalidate()
        }

        return try await withTaskCancellationHandler {
            try await withCheckedThrowingContinuation { continuation in
                collector.onFinish = { continuation.resume(with: $0) }
                if Task.isCancelled { collector.markAborted() }
                task.resume()
            }
        } onCancel: {
            collector.markAborted()
            task.cancel()
        }
    }

    func cancel(id: String) {
        let task = lock.withLock { tasks[id] }
        task?.cancel()
    }
}

/// Collects one response: status, headers, the body (memory or file, capped), and the address that answered.
private final class Collector: NSObject, URLSessionDataDelegate, @unchecked Sendable {
    var onFinish: ((Result<TransportResponse, Error>) -> Void)?
    private let sink: TransportSink
    private var buffer = Data()
    private var handle: FileHandle?
    private var received = 0
    private var status = 0
    private var headers: [String: [String]] = [:]
    private var remoteAddress: String?
    private var tooLarge = false
    private var aborted = false
    private var writeError: Error?
    private let lock = NSLock()

    init(sink: TransportSink) throws {
        self.sink = sink
        super.init()
        if case .file(let url, _) = sink {
            FileManager.default.createFile(atPath: url.path, contents: nil)
            handle = try FileHandle(forWritingTo: url)
        }
    }

    func markAborted() { lock.withLock { aborted = true } }

    private var limit: Int {
        switch sink {
        case .memory(let l): return l
        case .file(_, let l): return l
        }
    }

    // A redirect is a result like any other: answer "do not follow" and the 30x response is delivered as is.
    func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse, newRequest request: URLRequest, completionHandler: @escaping (URLRequest?) -> Void) {
        completionHandler(nil)
    }

    func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive response: URLResponse, completionHandler: @escaping (URLSession.ResponseDisposition) -> Void) {
        guard let http = response as? HTTPURLResponse else {
            completionHandler(.cancel)
            return
        }
        status = http.statusCode
        var map: [String: [String]] = [:]
        for (k, v) in http.allHeaderFields {
            guard let name = (k as? String)?.lowercased(), let value = v as? String else { continue }
            map[name] = name == "set-cookie" ? SetCookieSplitter.split(value) : [value]
        }
        headers = map
        if let declared = http.value(forHTTPHeaderField: "Content-Length").flatMap(Int.init), declared > limit, http.value(forHTTPHeaderField: "Content-Encoding") == nil {
            tooLarge = true
            completionHandler(.cancel)
            return
        }
        completionHandler(.allow)
    }

    func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive data: Data) {
        received += data.count
        if received > limit {
            tooLarge = true
            dataTask.cancel()
            return
        }
        if let handle {
            // A failed write (typically a full disk) must fail the request, never leave a silently short file.
            do { try handle.write(contentsOf: data) } catch {
                lock.withLock { writeError = error }
                dataTask.cancel()
            }
        } else {
            buffer.append(data)
        }
    }

    func urlSession(_ session: URLSession, task: URLSessionTask, didFinishCollecting metrics: URLSessionTaskMetrics) {
        // Only a real network load says who answered; a cache hit or a missing record leaves it nil (fail closed).
        if let last = metrics.transactionMetrics.last, last.resourceFetchType == .networkLoad {
            remoteAddress = last.remoteAddress
        }
    }

    func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
        try? handle?.close()
        let wasAborted = lock.withLock { aborted }
        func fail(_ e: NetError) {
            if case .file(let url, _) = sink { try? FileManager.default.removeItem(at: url) }
            onFinish?(.failure(e))
        }
        if let writeError = lock.withLock({ self.writeError }) { return fail(TransportFailureMapper.failure(forWriteError: writeError)) }
        if tooLarge { return fail(NetError(.bodyTooLarge, "the response is larger than \(limit) bytes")) }
        if let error {
            if wasAborted { return fail(NetError(.aborted, "the request was aborted")) }
            let code = (error as? URLError)?.code
            if code == .timedOut { return fail(NetError(.timeout, "the request timed out")) }
            if code == .cancelled { return fail(NetError(.aborted, "the request was aborted")) }
            return fail(NetError(.network, error.localizedDescription))
        }
        onFinish?(.success(TransportResponse(status: status, headers: headers, body: buffer, remoteAddress: remoteAddress)))
    }
}
