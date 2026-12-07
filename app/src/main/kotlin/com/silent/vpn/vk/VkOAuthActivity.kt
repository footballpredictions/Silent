package com.silent.vpn.vk

import android.annotation.SuppressLint
import android.app.Activity
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.view.KeyEvent
import android.graphics.Color
import android.os.Message
import android.webkit.CookieManager
import android.webkit.WebChromeClient
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import com.silent.vpn.util.DebugLog
import com.silent.vpn.util.DevicePlatform
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicBoolean

/**
 * Вход VK: сначала страница сайта, после сессии — отдельный запрос постоянного доступа.
 * Пустая страница возврата не закрывает окно.
 */
class VkOAuthActivity : Activity() {

    private val finished = AtomicBoolean(false)
    private val mainHandler = Handler(Looper.getMainLooper())
    private val io = Executors.newSingleThreadExecutor()
    private var grantUrl: String = ""
    private var grantRequested = false
    private var webView: WebView? = null
    private val startedAt = System.currentTimeMillis()

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        grantUrl = intent.getStringExtra(EXTRA_AUTH_URL).orEmpty()
            .ifBlank { VkOAuthUrls.scrapeAuthorizeUrl() }

        val view = WebView(this)
        webView = view
        view.setBackgroundColor(Color.WHITE)
        setContentView(view)
        CookieManager.getInstance().setAcceptCookie(true)
        CookieManager.getInstance().setAcceptThirdPartyCookies(view, true)
        view.settings.javaScriptEnabled = true
        view.settings.domStorageEnabled = true
        view.settings.databaseEnabled = true
        view.settings.mediaPlaybackRequiresUserGesture = false
        view.settings.useWideViewPort = true
        view.settings.loadWithOverviewMode = true
        view.settings.javaScriptCanOpenWindowsAutomatically = true
        view.settings.setSupportMultipleWindows(true)
        view.settings.mixedContentMode = WebSettings.MIXED_CONTENT_COMPATIBILITY_MODE
        view.settings.userAgentString = WebSettings.getDefaultUserAgent(this)
        view.webChromeClient = object : WebChromeClient() {
            override fun onCreateWindow(
                view: WebView,
                isDialog: Boolean,
                isUserGesture: Boolean,
                resultMsg: Message,
            ): Boolean {
                // Контракт Android: для нового окна нужна НОВАЯ WebView. ВК открывает
                // подтверждение аккаунта через window.open; если вернуть ту же WebView
                // или отменить её навигацию, вход срывается и возвращается на логин.
                val popup = WebView(this@VkOAuthActivity)
                popup.settings.javaScriptEnabled = true
                popup.settings.domStorageEnabled = true
                popup.settings.userAgentString = view.settings.userAgentString
                CookieManager.getInstance().setAcceptThirdPartyCookies(popup, true)
                popup.webViewClient = object : WebViewClient() {
                    // Попап грузится сам: здесь ВК делает переход к токену.
                    override fun shouldOverrideUrlLoading(v: WebView?, request: WebResourceRequest?): Boolean =
                        handleNavigation(v, request?.url?.toString().orEmpty())

                    override fun onPageFinished(v: WebView?, url: String?) {
                        val current = url.orEmpty()
                        tokenFromUrl(current)?.let { (token, userId) ->
                            v?.destroy()
                            succeed(token, userId)
                        }
                    }
                }
                val transport = resultMsg.obj as? WebView.WebViewTransport ?: run {
                    popup.destroy()
                    return false
                }
                transport.webView = popup
                resultMsg.sendToTarget()
                return true
            }

            override fun onCloseWindow(window: WebView?) {
                window?.destroy()
            }
        }
        view.webViewClient = object : WebViewClient() {
            override fun shouldOverrideUrlLoading(view: WebView?, request: WebResourceRequest?): Boolean {
                val url = request?.url?.toString() ?: return false
                return handleNavigation(view, url)
            }

            @Deprecated("Deprecated in Java")
            override fun shouldOverrideUrlLoading(view: WebView?, url: String?): Boolean {
                if (url == null) return false
                return handleNavigation(view, url)
            }

            override fun shouldInterceptRequest(view: WebView?, request: WebResourceRequest?): WebResourceResponse? {
                val url = request?.url?.toString().orEmpty()
                // Страница ВК blank.html с токеном: её нельзя показывать (это белая
                // страница «не копируйте данные»). Отдаём пустышку и завершаем вход.
                if (VkOAuthRedirect.isBlankPage(url)) {
                    val token = tokenFromUrl(url)
                    if (token != null) {
                        view?.stopLoading()
                        mainHandler.post { succeed(token.first, token.second) }
                        return blankResponse()
                    }
                    if (VkGrant.read(url) is VkGrant.Step.Reject) {
                        val step = VkGrant.read(url) as VkGrant.Step.Reject
                        view?.stopLoading()
                        mainHandler.post { fail(step.message) }
                        return blankResponse()
                    }
                }
                return null
            }

            override fun onReceivedError(view: WebView?, request: WebResourceRequest?, error: WebResourceError?) {
                if (finished.get()) return
                // Диагностика: host и код ошибки (без параметров URL).
                val host = request?.url?.host.orEmpty()
                DebugLog.w(TAG, "WebView error ${error?.errorCode} ${error?.description} host=$host main=${request?.isForMainFrame}")
            }

            override fun onPageStarted(view: WebView?, url: String?, favicon: android.graphics.Bitmap?) {
                url.orEmpty().takeIf { it.isNotBlank() }?.let { u ->
                    runCatching { Uri.parse(u) }.getOrNull()?.let { DebugLog.i(TAG, "start ${it.host}${it.path}") }
                }
            }

            override fun onReceivedHttpError(view: WebView?, request: WebResourceRequest?, response: WebResourceResponse?) {
                if (finished.get()) return
                DebugLog.w(TAG, "http ${response?.statusCode} host=${request?.url?.host.orEmpty()}")
            }

            override fun onPageFinished(view: WebView?, url: String?) {
                // Диагностика без секретов: какой host/path загрузился (токен не пишем).
                url.orEmpty().takeIf { it.isNotBlank() }?.let { u ->
                    runCatching { Uri.parse(u) }.getOrNull()?.let { parsed ->
                        DebugLog.i(TAG, "page ${parsed.host}${parsed.path}")
                    }
                }
                if (finished.get() || isFinishing) return
                val current = url.orEmpty()
                // WebView дошла до redirect с токеном: достаём access_token и закрываем экран.
                tokenFromUrl(current)?.let { (token, userId) ->
                    succeed(token, userId)
                    return
                }
                // blank.html без токена: ВК не отдал доступ (нет сессии или отзыв).
                // Страницу с предупреждением не показываем — возвращаемся на форму входа ВК.
                if (VkOAuthRedirect.isBlankPage(current)) {
                    DebugLog.i(TAG, "blank page without token, back to VK site login")
                    // Доступ отозван или сессии нет: возвращаемся на форму входа ВК.
                    // remixsid при этом убираем, иначе монитор снова уведёт на OAuth.
                    grantRequested = false
                    runCatching {
                        CookieManager.getInstance().setCookie(
                            "https://login.vk.ru/", "remixsid=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path=/",
                        )
                        CookieManager.getInstance().setCookie(
                            "https://vk.ru/", "remixsid=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path=/",
                        )
                    }
                    view?.loadUrl(VkOAuthUrls.SITE_LOGIN)
                }
            }
        }
        // Вход в одном окне WebView: сначала сайт ВК (надёжная форма логина),
        // после появления сессии — OAuth клиента звонков, который отдаёт токен
        // в redirect на blank.html. Второй экран не открывается, страницы не подменяются.
        DebugLog.i(TAG, "load VK site login")
        webView?.settings?.userAgentString = VkOAuthConfig.OAUTH_WEB_USER_AGENT
        if (remixsidPresent()) {
            // Сессия сайта уже есть: сразу идём за токеном по явному адресу.
            openGrantPage()
        } else {
            runCatching { webView?.loadUrl(VkOAuthUrls.SITE_LOGIN) }
                .onFailure { DebugLog.w(TAG, "loadUrl failed: ${it.message}") }
        }
        mainHandler.postDelayed(monitor, 500L)
    }

    private val monitor = object : Runnable {
        override fun run() {
            if (finished.get() || isFinishing) return
            if (System.currentTimeMillis() - startedAt > AUTH_TIMEOUT_MS) {
                fail("Не удалось получить доступ VK")
                return
            }
            val current = webView?.url.orEmpty()
            tokenFromUrl(current)?.let { (token, userId) -> succeed(token, userId); return }
            // OAuth запускаем только при настоящей сессии сайта ВК и вне формы входа.
            // Иначе ВК уводит на blank.html с предупреждением вместо токена.
            if (!grantRequested && sessionReadyForGrant(current)) requestGrant()
            mainHandler.postDelayed(this, 500L)
        }
    }

    private fun handleNavigation(view: WebView?, url: String): Boolean {
        if (openExternalBlocked(url)) return true
        // Токен приходит в redirect на blank.html: завершаем вход сразу,
        // не дожидаясь загрузки страницы и ничего не подменяя.
        tokenFromUrl(url)?.let { (token, userId) ->
            succeed(token, userId)
            return true
        }
        when (val step = VkGrant.read(url)) {
            is VkGrant.Step.Reject -> {
                fail(step.message)
                return true
            }
            else -> Unit
        }
        return false
    }

    // Один экран входа — ВК Звонок. WebView сам показывает форму входа VK ID,
    // затем подтверждение аккаунта и уходит на blank.html с токеном; там вход
    // завершается. Отдельный вход на сайт ВК и фоновый обмен токена не нужны.

    /** Пустой ответ вместо страницы ВК blank.html: экран тут же закрывается. */
    private fun blankResponse(): WebResourceResponse =
        WebResourceResponse("text/html", "utf-8", 200, "OK", mapOf("Cache-Control" to "no-store"), null)

    /** Сессия сайта ВК появилась — можно идти за токеном клиента звонков. */
    private fun sessionReadyForGrant(url: String): Boolean =
        remixsidPresent() &&
            url.isNotBlank() &&
            !VkOAuthUrls.isAuthChallenge(url) &&
            !VkOAuthRedirect.isBlankPage(url)

    /** Вызывается монитором, когда сессия сайта появилась уже в процессе входа. */
    private fun requestGrant() {
        if (finished.get() || grantRequested) return
        val current = webView?.url.orEmpty()
        // Ещё на форме входа или на blank.html без токена — не время для OAuth.
        if (current.isBlank() || VkOAuthUrls.isAuthChallenge(current) || VkOAuthRedirect.isBlankPage(current)) return
        openGrantPage()
    }

    /** Открыть OAuth клиента звонков по явному адресу, не полагаясь на текущий URL. */
    private fun openGrantPage() {
        if (finished.get() || grantRequested) return
        grantRequested = true
        DebugLog.i(TAG, "open VK Calls OAuth")
        runCatching {
            webView?.loadUrl(VkOAuthUrls.interactiveAuthorizeUrl(grantUrl))
        }.onFailure {
            grantRequested = false
            DebugLog.w(TAG, "grant loadUrl failed: ${it.message}")
        }
    }

    private fun remixsidPresent(): Boolean {
        val manager = CookieManager.getInstance()
        return COOKIE_DOMAINS.any { domain ->
            runCatching { manager.getCookie(domain) }.getOrNull()?.contains("remixsid") == true
        }
    }

    /** Достать access_token (и user_id) из URL redirect'а. */
    private fun tokenFromUrl(url: String): Pair<String, Long>? {
        val parsed = VkOAuthToken.parse(url) ?: return null
        if (parsed.accessToken.isBlank()) return null
        return parsed.accessToken to parsed.userId
    }

    private fun openExternalBlocked(url: String): Boolean {
        val scheme = Uri.parse(url).scheme?.lowercase() ?: return false
        if (scheme !in EXTERNAL_SCHEMES) return false
        DebugLog.i(TAG, "skip external scheme $scheme")
        return true
    }

    private fun succeed(token: String, userId: Long) {
        if (!finished.compareAndSet(false, true)) return
        mainHandler.removeCallbacksAndMessages(null)
        DebugLog.i(TAG, "OAuth ok userId=$userId")
        setResult(
            Activity.RESULT_OK,
            Intent()
                .putExtra(EXTRA_ACCESS_TOKEN, token)
                .putExtra(EXTRA_USER_ID, userId),
        )
        finish()
    }

    private fun fail(message: String) {
        if (!finished.compareAndSet(false, true)) return
        mainHandler.removeCallbacksAndMessages(null)
        DebugLog.w(TAG, "VK login failed")
        setResult(Activity.RESULT_CANCELED, Intent().putExtra(EXTRA_ERROR, message))
        finish()
    }

    override fun onDestroy() {
        mainHandler.removeCallbacksAndMessages(null)
        io.shutdownNow()
        webView?.destroy()
        super.onDestroy()
    }

    companion object {
        private const val TAG = "VkOAuthActivity"
        private const val AUTH_TIMEOUT_MS = 180_000L
        private val EXTERNAL_SCHEMES = setOf("vkontakte", "intent", "market")
        private val COOKIE_DOMAINS = listOf(
            "https://vk.com/", "https://vk.ru/", "https://id.vk.ru/", "https://id.vk.com/",
            "https://login.vk.com/", "https://login.vk.ru/", "https://m.vk.com/", "https://m.vk.ru/",
            "https://oauth.vk.ru/", "https://oauth.vk.com/",
        )

        /**
         * Полный выход из ВК: все куки WebView и его хранилище.
         * Сессия ВК держится не только на remixsid, поэтому снимаем все куки.
         * WebView в приложении используется только для ВК. Вызывается при
         * выключении CALL IN, когда экран входа уже закрыт.
         */
        fun signOutVk() {
            val manager = CookieManager.getInstance()
            runCatching { manager.removeAllCookies(null) }
            runCatching { manager.flush() }
            runCatching { android.webkit.WebStorage.getInstance().deleteAllData() }
            DebugLog.i(TAG, "VK signed out: cookies and web storage removed")
        }

        const val EXTRA_AUTH_URL = "auth_url"
        const val EXTRA_ACCESS_TOKEN = "access_token"
        const val EXTRA_USER_ID = "user_id"
        const val EXTRA_ERROR = "error"

        fun intent(context: Context, authUrl: String): Intent =
            Intent(context, VkOAuthActivity::class.java).putExtra(EXTRA_AUTH_URL, authUrl)

        private fun tvMoveJs(move: Int): String = """
            (function(){
              var nodes = Array.prototype.filter.call(
                document.querySelectorAll('a,button,input,select,textarea'),
                function(node){ return !node.disabled && node.offsetParent !== null; }
              );
              if (!nodes.length) return;
              var index = nodes.indexOf(document.activeElement);
              if ($move === 0) {
                var target = index >= 0 ? nodes[index] : nodes[0];
                target.click();
                return;
              }
              var next = index < 0 ? 0 : (index + $move + nodes.length) % nodes.length;
              nodes[next].focus();
            })();
        """.trimIndent()
    }

}
