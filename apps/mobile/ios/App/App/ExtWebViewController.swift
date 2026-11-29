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
    private var navStarts = 0
    private var navFinishes = 0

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
        navigationItem.title = host // a visible view always says which site it is for
        navigationItem.rightBarButtonItem = UIBarButtonItem(barButtonSystemItem: .cancel, target: self, action: #selector(userClosed))
        timer = Timer.scheduledTimer(withTimeInterval: timeout, repeats: false) { [weak self] _ in
            guard let self else { return }
            jvmLog(WebFlowLog.timeout(ms: Int(self.timeout * 1000)))
            self.finish(.failed(code: "timeout"))
        }
        // Plain http, websockets, IP literals and local names are blocked for everything the page loads, not only for navigations.
        // If the list cannot be compiled the web view is not used at all (it fails closed).
        WKContentRuleListStore.default().compileContentRuleList(forIdentifier: ExtWebRules.identifier, encodedContentRuleList: ExtWebRules.json) { [weak self] list, error in
            DispatchQueue.main.async {
                guard let self, !self.finished else { return }
                guard let list else {
                    jvmLog("[JvmServer] web.rules failed to compile: \(error == nil ? "no list" : "error")")
                    return self.finish(.failed(code: "internal"))
                }
                self.webView.configuration.userContentController.add(list)
                self.webView.load(URLRequest(url: self.url))
            }
        }
    }

    @objc private func userClosed() { finish(.failed(code: "aborted")) }

    // MARK: WKNavigationDelegate

    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction, decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        let target = action.request.url?.absoluteString ?? ""
        if let reason = ExtWebPolicy.refusalReason(for: target) {
            jvmLog(WebFlowLog.navCancel(reason: reason)) // the reason only, never the address
            decisionHandler(.cancel)
        } else {
            navStarts += 1
            jvmLog(WebFlowLog.navStart(count: navStarts))
            decisionHandler(.allow)
        }
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        navFinishes += 1
        jvmLog(WebFlowLog.navFinish(count: navFinishes))
        webView.configuration.websiteDataStore.httpCookieStore.getAllCookies { [weak self] all in
            guard let self, !self.finished else { return }
            let cookies = ExtCookieFilter.filter(all.map(Self.convert), forHost: self.host)
            let clearance = ExtCookieFilter.hasClearance(cookies, forHost: self.host)
            jvmLog(WebFlowLog.cookies(total: all.count, kept: cookies.count, clearance: clearance))
            if clearance { self.finish(.solved, cookies: cookies) }
            // else: the challenge page itself loaded; keep waiting for the redirect to the real page.
        }
    }

    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
        jvmLog(WebFlowLog.navFail)
        finish(.failed(code: "internal"))
    }
    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        jvmLog(WebFlowLog.navFail)
        finish(.failed(code: "internal"))
    }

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
