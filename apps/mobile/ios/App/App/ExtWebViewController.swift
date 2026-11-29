import Foundation
import UIKit
import WebKit

/// The extension WebView (J7.1): a third kind of WKWebView, separate from the Capacitor one. Non-persistent data store,
/// no script message handlers (no bridge to the app), navigation limited by `ExtWebPolicy` (host names only: a known
/// residual risk, J7.3). It solves one bot-protection challenge: load the page with the HTTP client's exact User-Agent,
/// wait until a normal page loads with a clearance cookie for the host, then hand the host-matching cookies back.
/// **Needs device**: not yet built into a running app or tested on hardware.
final class ExtWebViewController: UIViewController, WKNavigationDelegate {
    struct Result { let outcome: ChallengeOutcome; let cookies: [ExtCookie] }

    private let url: URL
    private let host: String
    private let userAgent: String
    private let timeout: TimeInterval
    private let completion: (Result) -> Void
    private var webView: WKWebView!
    private var timer: Timer?
    private var finished = false

    /// Returns nil when the URL or the User-Agent is not acceptable; nothing is loaded then.
    init?(url: String, userAgent: String, timeoutMs: Int, completion: @escaping (Result) -> Void) {
        guard ExtWebPolicy.allowsNavigation(to: url), ExtWebPolicy.isUsableUserAgent(userAgent),
              let u = URL(string: url), let h = u.host?.lowercased() else { return nil }
        self.url = u; self.host = h; self.userAgent = userAgent
        self.timeout = TimeInterval(min(max(timeoutMs, 1), HostFrameHandler.maxTimeoutMs)) / 1000
        self.completion = completion
        super.init(nibName: nil, bundle: nil)
    }

    required init?(coder: NSCoder) { nil }

    override func loadView() {
        let config = WKWebViewConfiguration()
        config.websiteDataStore = .nonPersistent()
        config.preferences.javaScriptCanOpenWindowsAutomatically = false
        config.allowsInlineMediaPlayback = false
        webView = WKWebView(frame: .zero, configuration: config)
        webView.customUserAgent = userAgent
        webView.navigationDelegate = self
        webView.allowsBackForwardNavigationGestures = false
        view = webView
    }

    override func viewDidLoad() {
        super.viewDidLoad()
        navigationItem.rightBarButtonItem = UIBarButtonItem(barButtonSystemItem: .cancel, target: self, action: #selector(userClosed))
        timer = Timer.scheduledTimer(withTimeInterval: timeout, repeats: false) { [weak self] _ in self?.finish(.failed(code: "timeout")) }
        webView.load(URLRequest(url: url))
    }

    @objc private func userClosed() { finish(.failed(code: "aborted")) }

    // MARK: WKNavigationDelegate

    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction, decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        let target = action.request.url?.absoluteString ?? ""
        decisionHandler(ExtWebPolicy.allowsNavigation(to: target) ? .allow : .cancel)
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        webView.configuration.websiteDataStore.httpCookieStore.getAllCookies { [weak self] all in
            guard let self, !self.finished else { return }
            let cookies = ExtCookieFilter.filter(all.map(Self.convert), forHost: self.host)
            if ExtCookieFilter.hasClearance(cookies, forHost: self.host) { self.finish(.solved, cookies: cookies) }
            // else: the challenge page itself loaded; keep waiting for the redirect to the real page.
        }
    }

    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) { finish(.failed(code: "internal")) }
    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) { finish(.failed(code: "internal")) }

    // MARK: Result

    private func finish(_ outcome: ChallengeOutcome, cookies: [ExtCookie] = []) {
        guard !finished else { return }
        finished = true
        timer?.invalidate()
        webView.stopLoading()
        webView.navigationDelegate = nil
        completion(Result(outcome: outcome, cookies: outcome == .solved ? cookies : []))
    }

    private static func convert(_ c: HTTPCookie) -> ExtCookie {
        ExtCookie(name: c.name, value: c.value, domain: c.domain, path: c.path, secure: c.isSecure, httpOnly: c.isHTTPOnly,
                  expires: c.expiresDate?.timeIntervalSince1970)
    }
}
