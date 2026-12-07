package com.silent.vpn.vk

import com.silent.vpn.util.DebugLog
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.withContext
import okhttp3.FormBody
import okhttp3.OkHttpClient
import okhttp3.Request
import org.json.JSONObject
import java.util.UUID
import java.util.concurrent.TimeUnit

/** Выход владельца без calls.forceFinish — ссылка остаётся живой. */
object VkCallLeave {
    private const val TAG = "VkCallLeave"
    private const val CALLS_HOST = "https://calls.okcdn.ru"
    private const val APP_KEY = "CGMMEJLGDIHBABABA"
    private val client = OkHttpClient.Builder()
        .connectTimeout(20, TimeUnit.SECONDS)
        .readTimeout(20, TimeUnit.SECONDS)
        .build()

    suspend fun leaveCreatedCall(accessToken: String, call: VkCallApi.StartedCall): Result<Unit> =
        hangup(accessToken, call.callId, call.okJoinLink.ifBlank { call.joinLink })

    /** Выход владельца из уже открытых комнат без join — хеши старых комнат не нужны. */
    suspend fun hangupOwnedCalls(accessToken: String, callIds: List<String>): Unit =
        withContext(Dispatchers.IO) {
            val ids = callIds.map { it.trim() }.filter { it.isNotBlank() }.distinct()
            if (ids.isEmpty()) return@withContext
            runCatching {
                val sessionKey = sessionKey(accessToken)
                ids.forEach { id ->
                    runCatching { hangupConversation(sessionKey, id) }
                        .onFailure { DebugLog.w(TAG, "hangup owned $id: ${it.message}") }
                }
            }.onFailure { DebugLog.w(TAG, "hangup owned batch: ${it.message}") }
        }

    suspend fun hangup(accessToken: String, callId: String, joinLink: String): Result<Unit> =
        withContext(Dispatchers.IO) {
            runCatching {
                val id = callId.trim()
                require(id.isNotBlank())
                val sessionKey = sessionKey(accessToken)
                val joinCode = HashParser.hashFromStartedCall(joinLink, joinLink).orEmpty()
                if (joinCode.isNotBlank()) {
                    runCatching {
                        okPost(
                            "vchat.joinConversationByLink",
                            mapOf(
                                "session_key" to sessionKey,
                                "joinLink" to joinCode,
                                "isVideo" to "false",
                                "protocolVersion" to "5",
                                "capabilities" to "2F7F",
                            ),
                        )
                    }.onFailure { DebugLog.w(TAG, "join before leave: ${it.message}") }
                }
                hangupConversation(sessionKey, id)
                delay(400)
                DebugLog.i(TAG, "left call")
            }.onFailure { DebugLog.w(TAG, "hangup: ${it.message}") }
        }

    private fun sessionKey(accessToken: String): String {
        val tokenBody = VkCallApi.vkApiPost(
            "messages.getCallToken",
            accessToken,
            mapOf("env" to "production"),
        )
        if (tokenBody.has("error")) throw IllegalStateException("getCallToken")
        val issued = tokenBody.optJSONObject("response") ?: tokenBody
        val callToken = issued.optString("token")
        if (callToken.isBlank()) throw IllegalStateException("пустой token звонка")
        val session = okPost(
            "auth.anonymLogin",
            mapOf(
                "session_data" to JSONObject()
                    .put("version", 3)
                    .put("device_id", UUID.randomUUID().toString())
                    .put("client_version", "2.8.12")
                    .put("client_type", "SDK_JS")
                    .put("auth_token", callToken)
                    .toString(),
            ),
        )
        val sessionKey = session.optString("session_key")
        if (sessionKey.isBlank()) throw IllegalStateException("нет session_key")
        return sessionKey
    }

    private fun hangupConversation(sessionKey: String, callId: String) {
        okPost(
            "vchat.hangupConversation",
            mapOf(
                "session_key" to sessionKey,
                "conversationId" to callId,
                "reason" to "HUNGUP",
            ),
        )
    }

    private fun okPost(method: String, fields: Map<String, String>): JSONObject {
        val form = FormBody.Builder()
            .add("method", method)
            .add("format", "JSON")
            .add("application_key", APP_KEY)
        fields.forEach { (k, v) -> form.add(k, v) }
        val req = Request.Builder()
            .url("$CALLS_HOST/fb.do")
            .post(form.build())
            .header("Content-Type", "application/x-www-form-urlencoded")
            .build()
        return client.newCall(req).execute().use { resp ->
            val text = resp.body?.string().orEmpty()
            if (!resp.isSuccessful) throw IllegalStateException("OK HTTP ${resp.code}")
            JSONObject(text.ifBlank { "{}" })
        }.also { payload ->
            if (payload.optInt("error_code", 0) != 0) {
                throw IllegalStateException(payload.optString("error_msg", method))
            }
        }
    }
}
