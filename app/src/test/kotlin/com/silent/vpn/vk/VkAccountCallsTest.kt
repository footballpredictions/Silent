package com.silent.vpn.vk

import android.content.SharedPreferences
import com.silent.vpn.data.HashChannelHelper
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import java.lang.reflect.Proxy

/**
 * После входа через CALL IN основной VPN идёт по звонкам аккаунта — по одному
 * на слот, как слоты VK Teams. Один звонок на весь основной VPN набирал 27
 * воркеров вместо 63.
 */
class VkAccountCallsTest {
    private fun preferences(): SharedPreferences {
        val data = mutableMapOf<String, Any?>()
        return Proxy.newProxyInstance(SharedPreferences::class.java.classLoader, arrayOf(SharedPreferences::class.java)) { _, method, args ->
            when (method.name) {
                "getString" -> if (data.containsKey(args[0])) data[args[0]] else args[1]
                "contains" -> data.containsKey(args[0])
                "edit" -> {
                    val pending = mutableMapOf<String, Any?>()
                    lateinit var editor: SharedPreferences.Editor
                    editor = Proxy.newProxyInstance(SharedPreferences::class.java.classLoader, arrayOf(SharedPreferences.Editor::class.java)) { _, operation, values ->
                        when (operation.name) {
                            "putString" -> { pending[values[0] as String] = values[1]; editor }
                            "remove" -> { pending[values[0] as String] = null; editor }
                            "apply", "commit" -> {
                                pending.forEach { (k, v) -> if (v == null) data.remove(k) else data[k] = v }
                                pending.clear()
                                if (operation.name == "commit") true else Unit
                            }
                            else -> error("Unexpected editor call ${operation.name}")
                        }
                    } as SharedPreferences.Editor
                    editor
                }
                else -> error("Unexpected preferences call ${method.name}")
            }
        } as SharedPreferences
    }

    private val six = (1..6).map { "AccountCallHash0$it" }

    @Test
    fun `all account calls are stored and read back`() {
        val prefs = preferences()
        VkAccountCalls.save(prefs, six)
        assertEquals(six, VkAccountCalls.load(prefs))
    }

    @Test
    fun `one call is enough for the main vpn to run on a quarter of the workers`() {
        val prefs = preferences()
        VkAccountCalls.save(prefs, six.take(1))
        assertEquals(1, VkAccountCalls.load(prefs).size)
        assertEquals(5, VkAccountCalls.missing(1))
        assertEquals(0, VkAccountCalls.missing(6))
        assertEquals(0, VkAccountCalls.missing(9))
    }

    /** Устройство, где аккаунт привязан в версии с одним звонком: запись читается без потери. */
    @Test
    fun `a single call saved by the previous version is still found`() {
        val prefs = preferences()
        prefs.edit().putString(VkAccountCalls.FIRST_KEY, six[0]).commit()
        assertEquals(listOf(six[0]), VkAccountCalls.load(prefs))
        assertEquals(5, VkAccountCalls.missing(VkAccountCalls.load(prefs).size))
    }

    /** Дополнение набора не теряет и не дублирует уже созданные звонки. */
    @Test
    fun `topping up the set keeps the calls that already work`() {
        val prefs = preferences()
        VkAccountCalls.save(prefs, six.take(1))
        val have = VkAccountCalls.load(prefs)
        VkAccountCalls.save(prefs, have + six.drop(1))
        assertEquals(six, VkAccountCalls.load(prefs))
        VkAccountCalls.save(prefs, VkAccountCalls.load(prefs) + six.take(2))
        assertEquals(six, VkAccountCalls.load(prefs))
    }

    @Test
    fun `the first call stays readable for the build that knows only one`() {
        val prefs = preferences()
        VkAccountCalls.save(prefs, six)
        assertEquals(six[0], prefs.getString(VkAccountCalls.FIRST_KEY, null))
    }

    @Test
    fun `signing out of vk removes every account call`() {
        val prefs = preferences()
        VkAccountCalls.save(prefs, six)
        VkAccountCalls.clear(prefs)
        assertTrue(VkAccountCalls.load(prefs).isEmpty())
        assertEquals(null, prefs.getString(VkAccountCalls.FIRST_KEY, null))
        assertEquals(null, prefs.getString(VkAccountCalls.HASHES_KEY, null))
    }

    /** Главная проверка: шесть звонков дают движку шесть слотов и 63 воркера, как VK Teams. */
    @Test
    fun `six account calls give the main vpn the same 63 workers as vk teams`() {
        assertEquals(HashChannelHelper.MAX_HASHES, VkAccountCalls.TARGET)
        val hashes = HashChannelHelper.hashesForLibclient(six, HashChannelHelper.DEFAULT_TOTAL_WORKERS)
        assertEquals(6, hashes.size)
        val workers = HashChannelHelper.workersForLibclient(HashChannelHelper.DEFAULT_TOTAL_WORKERS, hashes.size)
        assertEquals(63, workers)

        // А один звонок — только 27: поэтому набора из одного звонка мало.
        val one = HashChannelHelper.hashesForLibclient(six.take(1), HashChannelHelper.DEFAULT_TOTAL_WORKERS)
        assertEquals(27, HashChannelHelper.workersForLibclient(HashChannelHelper.DEFAULT_TOTAL_WORKERS, one.size))
    }

    @Test
    fun `links and bare tokens are both accepted`() {
        val prefs = preferences()
        VkAccountCalls.save(prefs, listOf("https://vk.ru/call/join/${six[0]}", six[1]))
        assertEquals(listOf(six[0], six[1]), VkAccountCalls.load(prefs))
    }
}
