import SwiftUI
import UIKit
import WebKit

struct VkLoginSheet: View {
    let onFinish: (Result<VkGrant.Accepted, Error>) -> Void
    @Environment(\.dismiss) private var dismiss
    @State private var failed = false

    var body: some View {
        NavigationStack {
            VkLoginWebView(authorizeURL: VkOAuthUrls.authorizeURL()) { result in
                onFinish(result)
                dismiss()
            }
            .ignoresSafeArea(edges: .bottom)
            .navigationTitle("Вход")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Закрыть") {
                        if !failed {
                            onFinish(.failure(VkCallError("Вход в VK отменён")))
                        }
                        dismiss()
                    }
                }
            }
        }
    }
}

private struct VkLoginWebView: UIViewRepresentable {
    let authorizeURL: String
    let onFinish: (Result<VkGrant.Accepted, Error>) -> Void

    func makeCoordinator() -> Coordinator { Coordinator(authorizeURL: authorizeURL, onFinish: onFinish) }

    func makeUIView(context: Context) -> WKWebView {
        let configuration = WKWebViewConfiguration()
        configuration.preferences.javaScriptCanOpenWindowsAutomatically = true
        let view = WKWebView(frame: .zero, configuration: configuration)
        view.navigationDelegate = context.coordinator
        view.uiDelegate = context.coordinator
        context.coordinator.attach(view)
        return view
    }

    func updateUIView(_ uiView: WKWebView, context: Context) {}

    final class Coordinator: NSObject, WKNavigationDelegate, WKUIDelegate {
        let authorizeURL: String
        let onFinish: (Result<VkGrant.Accepted, Error>) -> Void
        weak var webView: WKWebView?
        private weak var rootWebView: WKWebView?
        private var popupStack: [WKWebView] = []
        private var finished = false
        private var accountShown = false
        private var scrapeAttempts = 0
        private let started = Date()

        init(authorizeURL: String, onFinish: @escaping (Result<VkGrant.Accepted, Error>) -> Void) {
            self.authorizeURL = authorizeURL
            self.onFinish = onFinish
        }

        func attach(_ view: WKWebView) {
            guard webView == nil else { return }
            rootWebView = view
            webView = view
            view.customUserAgent = Self.mobileBrowserAgent()
            guard let page = URL(string: VkOAuthUrls.siteLogin) else { return }
            var request = URLRequest(url: page)
            request.setValue("ru-RU,ru;q=0.9", forHTTPHeaderField: "Accept-Language")
            view.load(request)
            startWatching()
        }

        private static func mobileBrowserAgent() -> String {
            let system = UIDevice.current.systemVersion
            let os = system.replacingOccurrences(of: ".", with: "_")
            return "Mozilla/5.0 (iPhone; CPU iPhone OS \(os) like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/\(system) Mobile/15E148 Safari/604.1"
        }

        func startWatching() {
            Task { @MainActor in
                while !finished {
                    try? await Task.sleep(nanoseconds: 500_000_000)
                    if Date().timeIntervalSince(started) > 180 {
                        fail("Не удалось получить доступ VK")
                        return
                    }
                    guard let url = webView?.url?.absoluteString else { continue }
                    if apply(url) { return }
                    if await sessionReady(url) { await openAccountPage() }
                }
            }
        }

        func webView(_ webView: WKWebView, decidePolicyFor navigationAction: WKNavigationAction, decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
            if navigationAction.targetFrame?.isMainFrame == false {
                decisionHandler(.allow)
                return
            }
            let url = navigationAction.request.url?.absoluteString ?? ""
            let scheme = navigationAction.request.url?.scheme?.lowercased() ?? ""
            if ["vkontakte", "intent", "market"].contains(scheme) {
                if accountShown { Task { await openAccountPage() } }
                decisionHandler(.cancel)
                return
            }
            if apply(url) {
                decisionHandler(.cancel)
                return
            }
            decisionHandler(.allow)
        }

        func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
            guard let url = webView.url?.absoluteString, !finished else { return }
            if apply(url) { return }
            Task { if await sessionReady(url) { await openAccountPage() } }
        }

        func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration, for navigationAction: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
            let scheme = navigationAction.request.url?.scheme?.lowercased() ?? ""
            if ["vkontakte", "intent", "market"].contains(scheme) {
                if accountShown { Task { await openAccountPage() } }
                return nil
            }
            configuration.preferences.javaScriptCanOpenWindowsAutomatically = true
            let anchor = rootWebView ?? webView
            let popup = WKWebView(frame: anchor.bounds, configuration: configuration)
            popup.navigationDelegate = self
            popup.uiDelegate = self
            popup.customUserAgent = webView.customUserAgent ?? Self.mobileBrowserAgent()
            popup.isOpaque = true
            popup.backgroundColor = .white
            popup.scrollView.backgroundColor = .white
            popup.translatesAutoresizingMaskIntoConstraints = false
            let container = anchor.superview ?? anchor
            container.addSubview(popup)
            NSLayoutConstraint.activate([
                popup.leadingAnchor.constraint(equalTo: anchor.leadingAnchor),
                popup.trailingAnchor.constraint(equalTo: anchor.trailingAnchor),
                popup.topAnchor.constraint(equalTo: anchor.topAnchor),
                popup.bottomAnchor.constraint(equalTo: anchor.bottomAnchor),
            ])
            container.bringSubviewToFront(popup)
            popupStack.append(popup)
            self.webView = popup
            return popup
        }

        func webViewDidClose(_ webView: WKWebView) {
            webView.removeFromSuperview()
            popupStack.removeAll { $0 === webView }
            if self.webView === webView {
                self.webView = popupStack.last ?? rootWebView
            }
        }

        private func sessionReady(_ url: String) async -> Bool {
            guard !VkOAuthUrls.isAuthChallenge(url) else { return false }
            return await remixsidPresent()
        }

        private func remixsidPresent() async -> Bool {
            let cookies = await webView?.configuration.websiteDataStore.httpCookieStore.allCookies() ?? []
            return cookies.contains { $0.name == "remixsid" && !$0.value.isEmpty && $0.value.count >= 8 }
        }

        @MainActor
        private func openAccountPage() async {
            guard !finished, !accountShown, let webView else { return }
            let current = webView.url?.absoluteString ?? ""
            guard !VkOAuthUrls.isAuthChallenge(current) else { return }
            accountShown = true
            if let url = URL(string: VkOAuthUrls.interactiveAuthorizeURL(authorizeURL)) {
                webView.load(URLRequest(url: url))
            }
            await scrape()
        }

        @MainActor
        private func scrape() async {
            guard !finished, scrapeAttempts < 4 else { return }
            scrapeAttempts += 1
            let cookies = await webView?.configuration.websiteDataStore.httpCookieStore.allCookies() ?? []
            let header = cookies.map { "\($0.name)=\($0.value)" }.joined(separator: "; ")
            let agent = webView?.customUserAgent ?? ""
            if let accepted = try? await VkTokenScraper.scrape(cookies: header, userAgent: agent, authorizeURL: authorizeURL) {
                succeed(accepted)
                return
            }
            try? await Task.sleep(nanoseconds: 1_600_000_000)
            await scrape()
        }

        private func apply(_ url: String) -> Bool {
            guard !finished else { return true }
            switch VkGrant.read(url) {
            case .accept(let grant):
                succeed(grant)
                return true
            case .retry, .hold:
                if VkOAuthUrls.isAuthChallenge(url) { return false }
                Task { await openAccountPage() }
                return true
            case .reject(let message):
                fail(message)
                return true
            case .ignore:
                return false
            }
        }

        private func succeed(_ grant: VkGrant.Accepted) {
            guard !finished else { return }
            finished = true
            onFinish(.success(grant))
        }

        private func fail(_ message: String) {
            guard !finished else { return }
            finished = true
            onFinish(.failure(VkCallError(message)))
        }
    }
}

private enum VkTokenScraper {
    private static let session: URLSession = {
        let config = URLSessionConfiguration.ephemeral
        config.httpShouldSetCookies = false
        return URLSession(configuration: config, delegate: RedirectStop(), delegateQueue: nil)
    }()

    static func scrape(cookies: String, userAgent: String, authorizeURL: String) async throws -> VkGrant.Accepted {
        var endpoint = authorizeURL
        for _ in 0..<15 {
            var request = URLRequest(url: URL(string: endpoint)!)
            request.httpMethod = "GET"
            request.timeoutInterval = 15
            if VkOAuthUrls.isAuthChallenge(endpoint) { throw VkCallError("Страница входа VK ещё открыта") }
            request.setValue(cookies, forHTTPHeaderField: "Cookie")
            if !userAgent.isEmpty { request.setValue(userAgent, forHTTPHeaderField: "User-Agent") }
            let (data, response) = try await Self.session.data(for: request)
            guard let http = response as? HTTPURLResponse else { throw VkCallError("OAuth") }
            if (300..<400).contains(http.statusCode) {
                let next = http.value(forHTTPHeaderField: "Location") ?? ""
                endpoint = resolve(endpoint, next)
                if case .accept(let grant) = VkGrant.read(endpoint) { return grant }
                continue
            }
            guard http.statusCode == 200 else { throw VkCallError("OAuth HTTP \(http.statusCode)") }
            let html = String(data: data, encoding: .utf8) ?? ""
            if let target = first(html, #"location\.href\s*=\s*[\"']([^\"']+)[\"']"#) {
                endpoint = resolve(endpoint, target)
                if case .accept(let grant) = VkGrant.read(endpoint) { return grant }
                continue
            }
            if let grant = first(html, #"(https://login\.vk\.(?:com|ru)/\?act=grant_access[^"'\\\s<]+)"#) {
                endpoint = resolve(endpoint, grant)
                continue
            }
            throw VkCallError("не удалось перехватить access_token")
        }
        throw VkCallError("не удалось перехватить access_token")
    }

    private static func resolve(_ base: String, _ location: String) -> String {
        let cleaned = location.replacingOccurrences(of: "&amp;", with: "&")
        if cleaned.hasPrefix("https://") || cleaned.hasPrefix("http://") { return cleaned }
        return URL(string: cleaned, relativeTo: URL(string: base))?.absoluteString ?? cleaned
    }

    private static func first(_ text: String, _ pattern: String) -> String? {
        guard let regex = try? NSRegularExpression(pattern: pattern),
              let match = regex.firstMatch(in: text, range: NSRange(text.startIndex..., in: text)),
              match.numberOfRanges > 1, let range = Range(match.range(at: 1), in: text) else { return nil }
        return String(text[range])
    }
}

private final class RedirectStop: NSObject, URLSessionTaskDelegate {
    func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse, newRequest request: URLRequest) async -> URLRequest? {
        nil
    }
}

private extension WKHTTPCookieStore {
    func allCookies() async -> [HTTPCookie] {
        await withCheckedContinuation { continuation in
            getAllCookies { continuation.resume(returning: $0) }
        }
    }
}
