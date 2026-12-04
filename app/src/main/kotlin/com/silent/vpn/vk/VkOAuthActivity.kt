package com.silent.vpn.vk

import android.annotation.SuppressLint
import android.app.Activity
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.graphics.Color
import android.webkit.CookieManager
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.activity.ComponentActivity
import androidx.lifecycle.lifecycleScope
import com.silent.vpn.util.DebugLog
import java.io.ByteArrayInputStream
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicBoolean

/**
 * Вход VK в WebView: токен перехватывается из редиректа, страница «не копируйте» не показывается.
 */
class VkOAuthActivity : ComponentActivity() {

    private val finished = AtomicBoolean(false)
    private val scraping = AtomicBoolean(false)
    private val mainHandler = Handler(Looper.getMainLooper())
    private val io = Executors.newSingleThreadExecutor()
    private var authUrl: String = ""
    private var webView: WebView? = null
    private val returnWait by lazy {
        VkLoginReturnWait(lifecycleScope) {
            if (!isFinishing && !isDestroyed && finished.compareAndSet(false, true)) {
                mainHandler.removeCallbacks(monitor)
                DebugLog.i(TAG, "login window closed: local result timeout")
                setResult(
                    Activity.RESULT_CANCELED,
                    Intent().putExtra(EXTRA_ERROR, "Приложение завершило ожидание, не получив результат входа."),
                )
                finish()
            }
        }
    }

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        authUrl = intent.getStringExtra(EXTRA_AUTH_URL).orEmpty()
            .ifBlank { VkOAuthUrls.scrapeAuthorizeUrl() }

        val view = WebView(this)
        webView = view
        view.setBackgroundColor(Color.WHITE)
        setContentView(view)
        CookieManager.getInstance().setAcceptCookie(true)
        CookieManager.getInstance().setAcceptThirdPartyCookies(view, true)
        view.settings.javaScriptEnabled = true
        view.settings.domStorageEnabled = true
        view.settings.userAgentString = VkOAuthConfig.OAUTH_WEB_USER_AGENT
        view.webViewClient = object : WebViewClient() {
            override fun shouldOverrideUrlLoading(view: WebView?, request: WebResourceRequest?): Boolean {
                val url = request?.url?.toString() ?: return false
                if (openExternalBlocked(url)) return true
                if (tryFinish(url)) return true
                if (bounceSiteHome(view, url)) return true
                return false
            }

            @Deprecated("Deprecated in Java")
            override fun shouldOverrideUrlLoading(view: WebView?, url: String?): Boolean {
                if (url == null) return false
                if (openExternalBlocked(url)) return true
                if (tryFinish(url)) return true
                return bounceSiteHome(view, url)
            }

            override fun shouldInterceptRequest(view: WebView?, request: WebResourceRequest?): WebResourceResponse? {
                val url = request?.url?.toString().orEmpty()
                if (tryFinish(url)) {
                    return waitingResponse()
                }
                if (VkOAuthRedirect.isBlankPage(url)) {
                    return waitingResponse()
                }
                return null
            }

            override fun onReceivedError(view: WebView?, request: WebResourceRequest?, error: WebResourceError?) {
                if (request?.isForMainFrame != true) return
                DebugLog.w(TAG, "WebView error ${error?.errorCode} ${error?.description}")
            }

            override fun onPageCommitVisible(view: WebView?, url: String?) {
                returnWait.pageVisible(url)
            }

            override fun onPageFinished(view: WebView?, url: String?) {
                if (finished.get() || isFinishing) return
                if (url == view?.url && VkOAuthRedirect.isBlankPage(url.orEmpty())) {
                    returnWait.pageVisible(url)
                }
                DebugLog.i(TAG, "page finished")
                if (tryFinish(url.orEmpty())) return
                if (bounceSiteHome(view, url.orEmpty())) return
                view?.evaluateJavascript("(function(){return location.href;})();") { href ->
                    val cleaned = href?.trim()?.trim('"')?.replace("\\u0026", "&")?.replace("\\/", "/")
                    if (!cleaned.isNullOrBlank()) tryFinish(cleaned)
                }
                maybeScrapeFromCookies()
            }
        }
        DebugLog.i(TAG, "load VK oauth")
        view.loadUrl(authUrl)
        mainHandler.postDelayed(monitor, 400L)
    }

    private val monitor = object : Runnable {
        override fun run() {
            if (finished.get() || isFinishing) return
            val url = webView?.url.orEmpty()
            tryFinish(url)
            maybeScrapeFromCookies()
            mainHandler.postDelayed(this, 400L)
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

    private fun bounceSiteHome(view: WebView?, url: String): Boolean {
        if (!VkOAuthUrls.isLoggedInSitePage(url)) return false
        val oauth = authUrl.ifBlank { VkOAuthUrls.scrapeAuthorizeUrl() }
        DebugLog.i(TAG, "skip VK site, continue oauth")
        view?.loadUrl(oauth)
        return true
    }

    private fun openExternalBlocked(url: String): Boolean {
        val scheme = Uri.parse(url).scheme?.lowercase() ?: return false
        if (scheme !in EXTERNAL_SCHEMES) return false
        DebugLog.i(TAG, "skip external scheme $scheme")
        return true
    }

    private fun tryFinish(url: String): Boolean {
        val parsed = VkOAuthToken.parse(url) ?: return false
        succeed(parsed.accessToken, parsed.userId)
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

    private fun maybeScrapeFromCookies() {
        if (finished.get() || scraping.get() || !remixsidPresent()) return
        if (!scraping.compareAndSet(false, true)) return
        DebugLog.i(TAG, "VK session cookie seen, intercepting token")
        val cookies = cookieHeader()
        val ua = webView?.settings?.userAgentString ?: VkOAuthConfig.OAUTH_WEB_USER_AGENT
        val url = VkOAuthUrls.scrapeAuthorizeUrl()
        io.execute {
            val result = VkAccountTokenScraper.scrape(cookies, ua, url)
            mainHandler.post {
                if (finished.get() || isFinishing || isDestroyed) return@post
                result.onSuccess { succeed(it.accessToken, it.userId) }
                    .onFailure {
                        scraping.set(false)
                        DebugLog.w(TAG, "token scrape: ${it.message}")
                        if (webView?.url?.contains("oauth.vk") != true) {
                            webView?.loadUrl(url)
                        }
                    }
            }
        }
    }

    private fun succeed(token: String, userId: Long) {
        if (!finished.compareAndSet(false, true)) return
        mainHandler.removeCallbacks(monitor)
        DebugLog.i(TAG, "OAuth ok userId=$userId")
        setResult(
            Activity.RESULT_OK,
            Intent()
                .putExtra(EXTRA_ACCESS_TOKEN, token)
                .putExtra(EXTRA_USER_ID, userId),
        )
        finish()
    }

    override fun onDestroy() {
        returnWait.cancel()
        mainHandler.removeCallbacks(monitor)
        io.shutdownNow()
        super.onDestroy()
    }

    companion object {
        private const val TAG = "VkOAuthActivity"
        private val EXTERNAL_SCHEMES = setOf("vkontakte", "intent", "market")
        private val COOKIE_DOMAINS = listOf(
            "https://vk.com/", "https://vk.ru/", "https://id.vk.ru/", "https://id.vk.com/",
            "https://login.vk.com/", "https://login.vk.ru/", "https://m.vk.com/", "https://m.vk.ru/",
            "https://oauth.vk.ru/", "https://oauth.vk.com/",
        )
        private const val WAITING_HTML =
            "<html><body style=\"background:#fff;color:#333;font-family:sans-serif;padding:24px\">Вход…</body></html>"

        const val EXTRA_AUTH_URL = "auth_url"
        const val EXTRA_ACCESS_TOKEN = "access_token"
        const val EXTRA_USER_ID = "user_id"
        const val EXTRA_ERROR = "error"

        fun intent(context: Context, authUrl: String): Intent =
            Intent(context, VkOAuthActivity::class.java).putExtra(EXTRA_AUTH_URL, authUrl)
    }
}
