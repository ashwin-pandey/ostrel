import Foundation
import UIKit
import WebKit

/// The extension WebView (J7.1): a third kind of WKWebView, separate from the Capacitor one. Non-persistent data store,
/// no script message handlers (no bridge to the app), navigation limited by `ExtWebPolicy` (host names only: a known
/// residual risk, J7.3), and every request the page makes limited by a content rule list (S-02). It solves one bot-protection
/// challenge: load the page with the HTTP client's exact User-Agent and wait until a clearance cookie for the host exists (it looks
/// every half second, not only when a page finishes), or until the page the solve started from loads with no challenge in front of it.
/// A view that was hidden shows itself to the person as a sheet if that has not happened after a few seconds, so an interactive
/// challenge can be completed.
final class ExtWebViewController: UIViewController, WKNavigationDelegate {
    struct Result { let outcome: ChallengeOutcome; let cookies: [ExtCookie]; var passed = false }

    private let url: URL
    private let host: String
    private let userAgent: String
    private let timeout: TimeInterval
    private let escalateAfter: TimeInterval?
    private let onEscalate: (ExtWebViewController) -> Void
    private let completion: (Result) -> Void
    private var webView: WKWebView!
    private var timer: Timer?
    private var escalateTimer: Timer?
    private var pollTimer: Timer?
    private var polling = false
    private var lastPoll: (cookies: Int, clearance: Bool)?
    private var finished = false
    private var navStarts = 0
    private var navFinishes = 0
    private let spinner = UIActivityIndicatorView(style: .medium)

    /// Returns nil when the URL or the User-Agent is not acceptable; nothing is loaded then.
    init?(url: String, userAgent: String, timeoutMs: Int, escalateAfter: TimeInterval?, onEscalate: @escaping (ExtWebViewController) -> Void,
          completion: @escaping (Result) -> Void) {
        guard ExtWebPolicy.allowsNavigation(to: url), ExtWebPolicy.isUsableUserAgent(userAgent),
              let u = URL(string: url), let h = u.host?.lowercased() else { return nil }
        self.url = u; self.host = h; self.userAgent = userAgent
        self.timeout = TimeInterval(min(max(timeoutMs, 1), HostFrameHandler.maxTimeoutMs)) / 1000
        self.escalateAfter = escalateAfter
        self.onEscalate = onEscalate
        self.completion = completion
        super.init(nibName: nil, bundle: nil)
    }

    required init?(coder: NSCoder) { nil }

    override func loadView() {
        let config = WKWebViewConfiguration()
        config.websiteDataStore = .nonPersistent()
        config.preferences.javaScriptCanOpenWindowsAutomatically = false
        config.allowsInlineMediaPlayback = false
        webView = WKWebView(frame: UIScreen.main.bounds, configuration: config)
        webView.customUserAgent = userAgent
        webView.navigationDelegate = self
        webView.allowsBackForwardNavigationGestures = false
        webView.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        view = webView
    }

    override func viewDidLoad() {
        super.viewDidLoad()
        // A sheet always says which site it is for.
        navigationItem.title = "Verifying \(LogScrub.domain(of: host))"
        navigationItem.rightBarButtonItem = UIBarButtonItem(barButtonSystemItem: .cancel, target: self, action: #selector(userClosed))
        spinner.startAnimating()
        navigationItem.leftBarButtonItem = UIBarButtonItem(customView: spinner)
        timer = Timer.scheduledTimer(withTimeInterval: timeout, repeats: false) { [weak self] _ in
            guard let self else { return }
            jvmLog(WebFlowLog.timeout(ms: Int(self.timeout * 1000)))
            self.finish(.failed(code: "timeout"))
        }
        if let after = escalateAfter, after < timeout {
            escalateTimer = Timer.scheduledTimer(withTimeInterval: after, repeats: false) { [weak self] _ in
                guard let self, !self.finished else { return }
                jvmLog(WebFlowLog.escalate(afterSeconds: after))
                self.onEscalate(self)
            }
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
                self.startPolling()
            }
        }
    }

    @objc private func userClosed() { finish(.failed(code: "aborted")) }

    // MARK: Cookies: look every half second while the view lives

    private func startPolling() {
        pollTimer = Timer.scheduledTimer(withTimeInterval: 0.5, repeats: true) { [weak self] _ in self?.pollCookies() }
    }

    private func pollCookies() {
        guard !finished, !polling else { return }
        polling = true
        webView.configuration.websiteDataStore.httpCookieStore.getAllCookies { [weak self] all in
            guard let self else { return }
            self.polling = false
            guard !self.finished else { return }
            let cookies = ExtCookieFilter.filter(all.map(Self.convert), forHost: self.host)
            let clearance = ExtCookieFilter.hasClearance(cookies, forHost: self.host)
            if self.lastPoll?.cookies != cookies.count || self.lastPoll?.clearance != clearance { // only a change is worth a line
                self.lastPoll = (cookies.count, clearance)
                jvmLog(WebFlowLog.poll(cookies: cookies.count, clearance: clearance))
            }
            if clearance { self.finish(.solved, cookies: cookies) }
        }
    }

    // MARK: WKNavigationDelegate

    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction, decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        let target = action.request.url?.absoluteString ?? ""
        // A challenge builds sub-frames and workers from about:, blob: and data: addresses; they never reach the network, so they are
        // allowed there. The main frame stays https only. A navigation with no frame (a new window) is not wanted at all.
        let mainFrame = action.targetFrame?.isMainFrame ?? false
        let reason = action.targetFrame == nil ? "new-window" : (mainFrame ? ExtWebPolicy.refusalReason(for: target) : ExtWebPolicy.refusalReason(forSubframe: target))
        if let reason {
            jvmLog(WebFlowLog.navCancel(reason: reason, scheme: ExtWebPolicy.schemeWord(of: target), mainFrame: mainFrame)) // never the address
            decisionHandler(.cancel)
        } else {
            navStarts += 1
            jvmLog(WebFlowLog.navStart(count: navStarts, mainFrame: mainFrame))
            decisionHandler(.allow)
        }
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        navFinishes += 1
        jvmLog(WebFlowLog.navFinish(count: navFinishes))
        pollCookies()
        // The page the solve started from loading with a real title means nothing stood in front of it (or the challenge is done and the
        // redirect landed): that ends the solve too, with whatever cookies the view holds.
        guard let current = webView.url?.absoluteString, ChallengePage.isOriginalPage(current, original: url.absoluteString) else { return }
        webView.evaluateJavaScript("document.title") { [weak self] title, _ in
            guard let self, !self.finished, ChallengePage.isPassed(title: title as? String) else { return }
            self.webView.configuration.websiteDataStore.httpCookieStore.getAllCookies { all in
                guard !self.finished else { return }
                let cookies = ExtCookieFilter.filter(all.map(Self.convert), forHost: self.host)
                self.finish(.solved, cookies: cookies, passed: !ExtCookieFilter.hasClearance(cookies, forHost: self.host))
            }
        }
    }

    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) { failed(error) }
    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) { failed(error) }

    /// A failed navigation ends the solve, with the error domain and code in the log (no address).
    private func failed(_ error: Error) {
        let e = error as NSError
        jvmLog(WebFlowLog.navFail(domain: e.domain, code: e.code, mainFrame: true))
        // A navigation that was replaced by another one (a challenge redirects itself) reports "cancelled" or "frame load interrupted":
        // that is the page moving on, not a failure.
        if (e.domain == NSURLErrorDomain && e.code == NSURLErrorCancelled) || (e.domain == "WebKitErrorDomain" && e.code == 102) { return }
        finish(.failed(code: "internal"))
    }

    // MARK: Result

    private func finish(_ outcome: ChallengeOutcome, cookies: [ExtCookie] = [], passed: Bool = false) {
        guard !finished else { return }
        finished = true
        timer?.invalidate(); escalateTimer?.invalidate(); pollTimer?.invalidate()
        webView.stopLoading()
        webView.navigationDelegate = nil
        completion(Result(outcome: outcome, cookies: outcome == .solved ? cookies : [], passed: passed))
    }

    private static func convert(_ c: HTTPCookie) -> ExtCookie {
        ExtCookie(name: c.name, value: c.value, domain: c.domain, path: c.path, secure: c.isSecure, httpOnly: c.isHTTPOnly,
                  expires: c.expiresDate?.timeIntervalSince1970)
    }
}
