package com.silent.vpn.vk

import com.silent.vpn.util.DebugLog
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.withContext
import okhttp3.FormBody
import okhttp3.OkHttpClient
import okhttp3.Request
import org.json.JSONObject
import java.util.concurrent.TimeUnit

/**
 * VK API на устройстве: создание звонков через calls.start.
 * Для токена приложения звонков: POST + Bearer, в теле только v и параметры метода.
 */
object VkCallApi {
    private const val TAG = "VkCallApi"
    private const val API_VERSION = "5.199"
    private const val ERROR_INTERNAL = 10
    private const val MAX_ATTEMPTS = 3
    private val client = OkHttpClient.Builder()
        .connectTimeout(30, TimeUnit.SECONDS)
        .readTimeout(45, TimeUnit.SECONDS)
        .build()

    data class StartedCall(
        val callId: String,
        val hash: String,
        val joinLink: String,
        val okJoinLink: String = "",
    )

    fun formFields(extra: Map<String, String> = emptyMap()): List<Pair<String, String>> =
        listOf("v" to API_VERSION) + extra.filterKeys { it != "access_token" }.toList()

    suspend fun createCall(accessToken: String): Result<StartedCall> = withContext(Dispatchers.IO) {
        runCatching {
            val body = vkApiPost("calls.start", accessToken)
            if (body.has("error")) {
                val err = body.getJSONObject("error")
                val code = err.optInt("error_code", 0)
                val msg = err.optString("error_msg", "calls.start error")
                throw IllegalStateException(if (code > 0) "[$code] $msg" else msg)
            }
            val response = body.getJSONObject("response")
            val callId = response.optString("call_id")
            val joinLink = response.optString("join_link")
            val okJoinLink = response.optString("ok_join_link")
            val hash = HashParser.hashFromStartedCall(okJoinLink, joinLink)
                ?: throw IllegalStateException("join_link без хеша")
            if (callId.isBlank()) throw IllegalStateException("пустой call_id")
            StartedCall(callId = callId, hash = hash, joinLink = joinLink, okJoinLink = okJoinLink)
        }.onFailure { DebugLog.e(TAG, "createCall failed", it) }
    }

    suspend fun createCallHashes(accessToken: String, count: Int = VkLocalCallSet.TOTAL_COUNT): Result<List<String>> =
        withContext(Dispatchers.IO) {
            runCatching {
                require(count > 0)
                closeOpenCalls(accessToken)
                val hashes = ArrayList<String>(count)
                var attempts = 0
                val maxAttempts = count + 4
                while (hashes.size < count && attempts < maxAttempts) {
                    if (attempts > 0) delay(VkLocalCallSet.CREATE_DELAY_MS)
                    attempts++
                    val call = createCall(accessToken).getOrElse { err ->
                        DebugLog.w(TAG, "createCall ${hashes.size + 1}/$count: ${err.message}")
                        null
                    } ?: continue
                    VkCallLeave.leaveCreatedCall(accessToken, call).onFailure {
                        DebugLog.w(TAG, "leave after create: ${it.message}")
                    }
                    if (hashes.none { it == call.hash }) {
                        hashes.add(call.hash)
                        DebugLog.i(TAG, "created call ${hashes.size}/$count")
                    }
                }
                if (hashes.size < count) {
                    throw IllegalStateException("join_link без хеша")
                }
                hashes
            }
        }

    /**
     * Создать ещё [count] звонков, не закрывая открытые: так дополняется набор
     * аккаунта, не трогая звонки, которые уже работают. Повторяющийся хеш
     * (VK вернул тот же звонок) не считается — пробуем дальше.
     */
    suspend fun createMoreCallHashes(accessToken: String, count: Int): Result<List<String>> =
        withContext(Dispatchers.IO) {
            runCatching {
                require(count > 0)
                val hashes = ArrayList<String>(count)
                var attempts = 0
                val maxAttempts = count + 4
                while (hashes.size < count && attempts < maxAttempts) {
                    if (attempts > 0) delay(VkLocalCallSet.CREATE_DELAY_MS)
                    attempts++
                    val call = createCall(accessToken).getOrElse { err ->
                        DebugLog.w(TAG, "createCall extra ${hashes.size + 1}/$count: ${err.message}")
                        null
                    } ?: continue
                    VkCallLeave.leaveCreatedCall(accessToken, call).onFailure {
                        DebugLog.w(TAG, "leave after create: ${it.message}")
                    }
                    if (hashes.none { it == call.hash }) {
                        hashes.add(call.hash)
                        DebugLog.i(TAG, "created call extra ${hashes.size}/$count")
                    }
                }
                hashes
            }
        }

    suspend fun createCallHash(accessToken: String): Result<String> =
        createCall(accessToken).map { it.hash }

    suspend fun resolveUserId(accessToken: String): Result<Long> = withContext(Dispatchers.IO) {
        runCatching {
            val body = vkApiPost("users.get", accessToken)
            if (body.has("error")) {
                val err = body.getJSONObject("error")
                throw IllegalStateException(err.optString("error_msg", "users.get error"))
            }
            val arr = body.getJSONArray("response")
            if (arr.length() == 0) throw IllegalStateException("users.get пустой")
            arr.getJSONObject(0).getLong("id")
        }.onFailure { DebugLog.e(TAG, "resolveUserId failed", it) }
    }

    internal fun vkApiPost(method: String, token: String, extra: Map<String, String> = emptyMap()): JSONObject {
        var last: JSONObject? = null
        repeat(MAX_ATTEMPTS) { attempt ->
            val form = FormBody.Builder()
            formFields(extra).forEach { (key, value) -> form.add(key, value) }
            val req = Request.Builder()
                .url("https://api.vk.ru/method/$method")
                .post(form.build())
                .header("Authorization", "Bearer $token")
                .header("Content-Type", "application/x-www-form-urlencoded")
                .build()
            val parsed = client.newCall(req).execute().use { resp ->
                val text = resp.body?.string() ?: throw IllegalStateException("Пустой ответ VK API")
                if (!resp.isSuccessful) throw IllegalStateException("VK HTTP ${resp.code}")
                JSONObject(text)
            }
            last = parsed
            val code = parsed.optJSONObject("error")?.optInt("error_code", 0) ?: 0
            if (code != ERROR_INTERNAL || attempt == MAX_ATTEMPTS - 1) return parsed
            DebugLog.w(TAG, "$method retry after VK 10, attempt=${attempt + 1}")
            Thread.sleep(1000)
        }
        return last ?: throw IllegalStateException("Пустой ответ VK API")
    }

    fun parseCurrentCallIds(body: JSONObject): List<String> {
        val root = body.optJSONObject("response") ?: body
        val items = root.optJSONArray("items") ?: return emptyList()
        val ids = ArrayList<String>()
        for (i in 0 until items.length()) {
            val item = items.optJSONObject(i) ?: continue
            val call = item.optJSONObject("active_call") ?: item
            val id = sequenceOf(
                call.optString("call_id"),
                call.optString("id"),
                item.optString("call_id"),
            ).map { it.trim() }.firstOrNull { it.isNotBlank() }.orEmpty()
            if (id.isNotBlank()) ids.add(id)
        }
        return ids.distinct()
    }

    suspend fun listCurrentCallIds(accessToken: String): List<String> = withContext(Dispatchers.IO) {
        val body = vkApiPost("messages.getCurrentCalls", accessToken)
        if (body.has("error")) return@withContext emptyList()
        parseCurrentCallIds(body)
    }

    suspend fun forceFinishCall(accessToken: String, callId: String): Result<Unit> = withContext(Dispatchers.IO) {
        runCatching {
            val id = callId.trim()
            require(id.isNotBlank())
            val body = vkApiPost("calls.forceFinish", accessToken, mapOf("call_id" to id))
            if (body.has("error")) {
                val err = body.getJSONObject("error")
                throw IllegalStateException(err.optString("error_msg", "forceFinish"))
            }
        }
    }

    suspend fun closeOpenCalls(accessToken: String) {
        val ids = listCurrentCallIds(accessToken)
        if (ids.isEmpty()) return
        DebugLog.i(TAG, "closing ${ids.size} open calls before create")
        VkCallLeave.hangupOwnedCalls(accessToken, ids)
        val leftover = listCurrentCallIds(accessToken)
        leftover.forEachIndexed { index, id ->
            if (index > 0) delay(80)
            forceFinishCall(accessToken, id).onFailure {
                DebugLog.w(TAG, "forceFinish leftover $id: ${it.message}")
            }
        }
    }
}
