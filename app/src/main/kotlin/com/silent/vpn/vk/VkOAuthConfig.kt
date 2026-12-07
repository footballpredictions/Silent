package com.silent.vpn.vk

object VkOAuthConfig {
    /** Клиент VK Звонков для входа с телефона (implicit token). */
    const val CLIENT_ID = 7793118
    const val CLIENT_SECRET = ""
    const val SCOPE = "1073737727"
    const val API_VERSION = "5.199"
    const val REDIRECT_URI = "https://oauth.vk.ru/blank.html"

    /** Обычный Chrome Mobile — иначе VK предлагает «войти через приложение». */
    const val OAUTH_WEB_USER_AGENT =
        "Mozilla/5.0 (Linux; Android 14; Mobile) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36"

    const val VK_API_USER_AGENT =
        "VKAndroidApp/8.10-17765 (Android 14; SDK 34; arm64-v8a; Google Pixel 8; ru; 2560x1080)"
}
