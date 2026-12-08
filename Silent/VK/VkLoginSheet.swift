import SwiftUI
import UIKit
import WebKit

/// Вход через аккаунт VK для запасного пути (CALL IN), в одном окне:
/// сначала сайт VK (надёжная форма логина), после появления сессии — OAuth
/// клиента ВК Звонка. Токен приходит в redirect на blank.html, там вход
/// завершается. Страницу-предупреждение VK не показываем.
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

    /// Полный выход из сайта VK: куки и хранилище WebView. Вызывается при
    /// выключении CALL IN, когда окно входа уже закрыт, — следующий вход идёт
    /// как первый раз. Сессия VK держится не только на remixsid, поэтому
    /// снимаем всё; WebView в приложении используется только для VK.
    static func signOutVkSite() {
        let types = WKWebsiteDataStore.allWebsiteDataTypes()
        WKWebsiteDataStore.default().fetchDataRecords(ofTypes: types) { records in
            WKWebsiteDataStore.default().removeData(ofTypes: types, for: records) {}
        }
    }
}

private struct VkLoginWebView: UIViewRepresentable {
    let authorizeURL: String
    let onFinish: (Result<VkGrant.Accepted, Error>) -> Void

    func makeCoordinator() -> Coordinator { Coordinator(authorizeURL: authorizeURL, onFinish: onFinish) }

    func makeUIView(context: Context) -> UIView {
        // SwiftUI владеет только контейнером. Страница пароля — его дочернее
        // окно, а не сосед WKWebView: иначе форма телефона со спиннером
        // остаётся сверху.
        let container = UIView()
        container.backgroundColor = .systemBackground
        let configuration = WKWebViewConfiguration()
        configuration.preferences.javaScriptCanOpenWindowsAutomatically = true
        configuration.defaultWebpagePreferences.allowsContentJavaScript = true
        let view = WKWebView(frame: container.bounds, configuration: configuration)
        view.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        view.navigationDelegate = context.coordinator
        view.uiDelegate = context.coordinator
        container.addSubview(view)
        context.coordinator.attach(view)
        return container
    }

    func updateUIView(_ uiView: UIView, context: Context) {
        context.coordinator.layout(in: uiView.bounds)
    }

    final class Coordinator: NSObject, WKNavigationDelegate, WKUIDelegate {
        let authorizeURL: String
        let onFinish: (Result<VkGrant.Accepted, Error>) -> Void
        weak var webView: WKWebView?
        private weak var rootWebView: WKWebView?
        private var popupStack: [WKWebView] = []
        private var finished = false
        private var grantRequested = false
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
                    if let url = webView?.url?.absoluteString {
                        if apply(url) { return }
                        // Пароль, about:blank и blank.html не подменяем OAuth.
                        if !grantRequested, VkOAuthUrls.shouldOpenGrant(url: url, hasSession: await remixsidPresent()) {
                            openGrantPage()
                        }
                    }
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
                decisionHandler(.cancel)
                return
            }
            // Токен приходит в redirect: завершаем вход сразу, не дожидаясь загрузки.
            if apply(url) {
                decisionHandler(.cancel)
                return
            }
            // blank.html без токена — белая страница VK. Её не показываем.
            if VkOAuthUrls.isBlankPage(url) {
                decisionHandler(.cancel)
                let page = webView
                Task { @MainActor in self.retreatFromBlank(page) }
                return
            }
            decisionHandler(.allow)
        }

        func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
            guard let url = webView.url?.absoluteString, !finished else { return }
            if apply(url) { return }
            // blank.html без токена: доступ не выдан. Страницу-предупреждение не
            // показываем — возвращаемся на форму входа VK.
            if VkOAuthUrls.isBlankPage(url) {
                let page = webView
                Task { @MainActor in self.retreatFromBlank(page) }
            }
        }

        /// Подтверждение аккаунта VK открывается через window.open. Попап грузится
        /// сам: в нём VK делает переход к токену. Если его отменить, вход
        /// срывается и возвращается на ввод телефона.
        func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration, for navigationAction: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
            let scheme = navigationAction.request.url?.scheme?.lowercased() ?? ""
            if ["vkontakte", "intent", "market"].contains(scheme) { return nil }
            configuration.preferences.javaScriptCanOpenWindowsAutomatically = true
            let anchor = rootWebView ?? webView
            let container = anchor.superview ?? anchor
            let popup = WKWebView(frame: container.bounds, configuration: configuration)
            popup.autoresizingMask = [.flexibleWidth, .flexibleHeight]
            popup.navigationDelegate = self
            popup.uiDelegate = self
            popup.customUserAgent = webView.customUserAgent ?? Self.mobileBrowserAgent()
            popup.isOpaque = true
            popup.backgroundColor = .white
            popup.scrollView.backgroundColor = .white
            container.addSubview(popup)
            popupStack.append(popup)
            self.webView = popup
            revealTop()
            return popup
        }

        func layout(in bounds: CGRect) {
            rootWebView?.frame = bounds
            for popup in popupStack { popup.frame = bounds }
            revealTop()
        }

        /// Верхнее окно — единственное видимое. Форма телефона со спиннером
        /// под ним не рисуется.
        private func revealTop() {
            let top = popupStack.last ?? rootWebView
            rootWebView?.isHidden = top !== rootWebView
            for popup in popupStack { popup.isHidden = popup !== top }
            if let top { top.superview?.bringSubviewToFront(top) }
        }

        func webViewDidClose(_ webView: WKWebView) {
            webView.removeFromSuperview()
            popupStack.removeAll { $0 === webView }
            if self.webView === webView {
                self.webView = popupStack.last ?? rootWebView
            }
            revealTop()
        }

        /// blank.html без токена. Попап закрываем и оставляем форму под ним.
        /// В корневом окне возвращаемся на вход и снимаем remixsid, иначе
        /// монитор сразу снова откроет OAuth и останется белый спиннер.
        private func retreatFromBlank(_ webView: WKWebView) {
            guard !finished else { return }
            if webView !== rootWebView {
                webViewDidClose(webView)
                return
            }
            grantRequested = false
            if let login = URL(string: VkOAuthUrls.siteLogin) {
                webView.load(URLRequest(url: login))
            }
            Task { await clearRemixsid() }
        }

        private func clearRemixsid() async {
            let store = rootWebView?.configuration.websiteDataStore.httpCookieStore
            let cookies = await store?.allCookies() ?? []
            for cookie in cookies where cookie.name == "remixsid" {
                await withCheckedContinuation { (continuation: CheckedContinuation<Void, Never>) in
                    store?.delete(cookie) { continuation.resume() }
                }
            }
        }

        private func remixsidPresent() async -> Bool {
            let cookies = await webView?.configuration.websiteDataStore.httpCookieStore.allCookies() ?? []
            return cookies.contains { $0.name == "remixsid" && !$0.value.isEmpty && $0.value.count >= 8 }
        }

        /// Открыть OAuth клиента звонков по явному адресу, не полагаясь на текущий URL.
        @MainActor
        private func openGrantPage() {
            guard !finished, !grantRequested, let webView else { return }
            grantRequested = true
            if let url = URL(string: VkOAuthUrls.interactiveAuthorizeURL(authorizeURL)) {
                webView.load(URLRequest(url: url))
            }
        }

        private func apply(_ url: String) -> Bool {
            guard !finished else { return true }
            switch VkGrant.read(url) {
            case .accept(let grant):
                succeed(grant)
                return true
            case .hold:
                // Промежуточный шаг: WebView проходит подтверждение доступа сама.
                return false
            case .reject(let message):
                fail(message)
                return true
            case .retry, .ignore:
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

private extension WKHTTPCookieStore {
    func allCookies() async -> [HTTPCookie] {
        await withCheckedContinuation { continuation in
            getAllCookies { continuation.resume(returning: $0) }
        }
    }
}
