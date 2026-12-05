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
import java.io.ByteArrayInputStream
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicBoolean

/**
 * Вход VK: сначала страница сайта, после сессии — отдельный запрос постоянного доступа.
 * Пустая страница возврата не закрывает окно.
 */
class VkOAuthActivity : Activity() {

    private val finished = AtomicBoolean(false)
    private val scraping = AtomicBoolean(false)
    private val mainHandler = Handler(Looper.getMainLooper())
    private val io = Executors.newSingleThreadExecutor()
    private var grantUrl: String = ""
    private var webView: WebView? = null
    private var phase = Phase.LOGIN
    private var accountPageShown = false
    private var scrapeAttempts = 0
    private var scrapeScheduled = false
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
                val transport = resultMsg.obj as? WebView.WebViewTransport ?: return false
                transport.webView = view
                resultMsg.sendToTarget()
                return true
            }
        }
        if (DevicePlatform.isTv(this)) {
            view.isFocusable = true
            view.isFocusableInTouchMode = true
            view.setOnKeyListener { _, keyCode, event ->
                if (event.action != KeyEvent.ACTION_DOWN) return@setOnKeyListener false
                val move = when (keyCode) {
                    KeyEvent.KEYCODE_DPAD_DOWN, KeyEvent.KEYCODE_DPAD_RIGHT -> 1
                    KeyEvent.KEYCODE_DPAD_UP, KeyEvent.KEYCODE_DPAD_LEFT -> -1
                    KeyEvent.KEYCODE_DPAD_CENTER, KeyEvent.KEYCODE_ENTER -> 0
                    else -> return@setOnKeyListener false
                }
                view.evaluateJavascript(tvMoveJs(move), null)
                true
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
                if (VkOAuthRedirect.isBlankPage(url) && VkGrant.read(url) is VkGrant.Step.Accept) {
                    return waitingResponse()
                }
                return null
            }

            override fun onReceivedError(view: WebView?, request: WebResourceRequest?, error: WebResourceError?) {
                if (request?.isForMainFrame != true || finished.get()) return
                DebugLog.w(TAG, "WebView error ${error?.errorCode} ${error?.description}")
            }

            override fun onPageFinished(view: WebView?, url: String?) {
                if (finished.get() || isFinishing) return
                val current = url.orEmpty()
                if (applyGrant(current)) return
                if (phase == Phase.LOGIN && sessionReadyForGrant(current)) {
                    requestGrant()
                }
            }
        }
        if (remixsidPresent()) {
            requestGrant()
        } else {
            DebugLog.i(TAG, "load VK site login")
            view.loadUrl(VkOAuthUrls.SITE_LOGIN, mapOf("Accept-Language" to "ru-RU,ru;q=0.9"))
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
            val url = webView?.url.orEmpty()
            if (applyGrant(url)) return
            if (phase == Phase.LOGIN && sessionReadyForGrant(url)) requestGrant()
            mainHandler.postDelayed(this, 500L)
        }
    }

    private fun handleNavigation(view: WebView?, url: String): Boolean {
        if (openExternalBlocked(url)) return true
        if (applyGrant(url)) return true
        if (phase == Phase.LOGIN && sessionReadyForGrant(url)) {
            requestGrant()
            return true
        }
        return false
    }

    private fun sessionReadyForGrant(url: String): Boolean =
        remixsidPresent() && !VkOAuthUrls.isAuthChallenge(url)

    private fun requestGrant() {
        if (finished.get()) return
        phase = Phase.GRANT
        showAccountPage()
        runScrape()
    }

    private fun showAccountPage() {
        if (finished.get() || accountPageShown) return
        accountPageShown = true
        phase = Phase.GRANT
        CookieManager.getInstance().flush()
        DebugLog.i(TAG, "open VK account page")
        webView?.loadUrl(VkOAuthUrls.interactiveAuthorizeUrl(grantUrl))
    }

    private fun runScrape() {
        if (finished.get() || !scraping.compareAndSet(false, true)) return
        scrapeAttempts++
        CookieManager.getInstance().flush()
        val cookies = cookieHeader()
        val ua = webView?.settings?.userAgentString ?: VkOAuthConfig.OAUTH_WEB_USER_AGENT
        io.execute {
            val result = VkAccountTokenScraper.scrape(cookies, ua, grantUrl)
            mainHandler.post {
                if (finished.get() || isFinishing || isDestroyed) return@post
                scraping.set(false)
                result.onSuccess { parsed ->
                    val synthetic = "https://oauth.vk.ru/blank.html#access_token=${parsed.accessToken}" +
                        "&expires_in=${parsed.expiresIn}&user_id=${parsed.userId}"
                    val step = VkGrant.read(synthetic)
                    if (step is VkGrant.Step.Accept) {
                        succeed(step.grant.accessToken, step.grant.userId)
                    } else {
                        scheduleScrape()
                    }
                }.onFailure {
                    DebugLog.w(TAG, "grant request: ${it.message}")
                    scheduleScrape()
                }
            }
        }
    }

    private fun scheduleScrape() {
        if (finished.get() || scrapeAttempts >= 4 || scrapeScheduled) return
        scrapeScheduled = true
        mainHandler.postDelayed({
            scrapeScheduled = false
            runScrape()
        }, 1_600L)
    }

    private fun applyGrant(url: String): Boolean {
        if (finished.get() || url.isBlank()) return false
        return when (val step = VkGrant.read(url)) {
            is VkGrant.Step.Accept -> {
                succeed(step.grant.accessToken, step.grant.userId)
                true
            }
            VkGrant.Step.Retry, VkGrant.Step.Hold -> {
                showAccountPage()
                scheduleScrape()
                true
            }
            is VkGrant.Step.Reject -> {
                fail(step.message)
                true
            }
            VkGrant.Step.Ignore -> false
        }
    }

    private fun waitingResponse(): WebResourceResponse =
        WebResourceResponse(
            "text/html",
            "utf-8",
            200,
            "OK",
            mapOf("Cache-Control" to "no-store"),
            ByteArrayInputStream(WAITING_HTML.toByteArray(Charsets.UTF_8)),
        )

    private fun openExternalBlocked(url: String): Boolean {
        val scheme = Uri.parse(url).scheme?.lowercase() ?: return false
        if (scheme !in EXTERNAL_SCHEMES) return false
        DebugLog.i(TAG, "skip external scheme $scheme")
        if (phase == Phase.GRANT) showAccountPage()
        return true
    }

    private fun remixsidPresent(): Boolean {
        val manager = CookieManager.getInstance()
        return COOKIE_DOMAINS.any { domain ->
            runCatching { manager.getCookie(domain) }.getOrNull()?.contains("remixsid") == true
        }
    }

    private fun cookieHeader(): String {
        val manager = CookieManager.getInstance()
        return COOKIE_DOMAINS.mapNotNull { domain ->
            runCatching { manager.getCookie(domain) }.getOrNull()?.takeIf { it.isNotBlank() }
        }.distinct().joinToString("; ")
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
        private const val WAITING_HTML =
            "<html><body style=\"margin:0;background:#fff;color:#333;font-family:sans-serif;display:flex;align-items:center;justify-content:center;height:100%\">Вход…</body></html>"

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

    private enum class Phase { LOGIN, GRANT }
}
