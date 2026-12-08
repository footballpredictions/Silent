package com.silent.vpn.policy

import kotlinx.coroutines.withContext
import kotlin.coroutines.CoroutineContext
import kotlinx.coroutines.NonCancellable

/**
 * Переход от экрана входа к основному VPN после успешного входа.
 *
 * Пока пользователь вводил пароль, работал временный VPN экрана входа, а тумблер
 * на главном экране мог уже ждать конфиг. Если основной VPN запустить, пока
 * временный ещё жив, сервис отклоняет запуск («already connected»), и приложение
 * остаётся на временном: 9 воркеров и один хеш вместо основного набора.
 *
 * Поэтому порядок строгий: погасить всё, что ждало конфиг; остановить временный
 * VPN и дождаться, пока сервис реально уйдёт; сбросить состояние; открыть главный
 * экран; запустить основной VPN. Окно сохранения пароля показывается последним:
 * на некоторых прошивках оно перезапускает приложение, и к этому моменту
 * основной VPN уже должен быть запущен.
 */
internal class LoginVpnHandoff(
    private val stopMainWaiter: () -> Unit,
    private val stopTemporary: suspend () -> Unit,
    private val isServiceDown: () -> Boolean,
    private val resetState: () -> Unit,
    private val openMain: () -> Unit,
    private val startMain: suspend () -> Unit,
    private val offerSavedPassword: suspend () -> Unit,
    private val log: (String) -> Unit = {},
    private val settleDelayMs: Long = 0,
) {
    /** Шаги, которые реально выполнены, — для журнала и теста. */
    internal val performed = mutableListOf<String>()

    suspend fun run(
        cancelPendingConnect: suspend () -> Unit,
        serviceStopsWithinMs: Long = SERVICE_STOP_WAIT_MS,
    ) = withContext(NonCancellable as CoroutineContext) {
        cancelPendingConnect()
        stopMainWaiter()
        performed += "stop-main-waiter"
        stopTemporary()
        performed += "stop-temporary"
        val waited = awaitServiceDown(serviceStopsWithinMs)
        performed += if (waited) "service-down" else "service-down-timeout"
        resetState()
        performed += "reset-state"
        openMain()
        performed += "open-main"
        startMain()
        performed += "start-main"
        offerSavedPassword()
        performed += "offer-password"
    }

    /**
     * Сервис уходит не сразу: флаг «работает» снимается в onDestroy. Без этого
     * ожидания новый CONNECT приходит к ещё живому сервису и отклоняется.
     */
    private suspend fun awaitServiceDown(withinMs: Long): Boolean {
        val deadline = withinMs
        var waited = 0L
        while (!isServiceDown()) {
            if (waited >= deadline) {
                log("temporary VPN service did not stop within ${withinMs}ms")
                return false
            }
            kotlinx.coroutines.delay(POLL_MS)
            waited += POLL_MS
        }
        if (settleDelayMs > 0) kotlinx.coroutines.delay(settleDelayMs)
        return true
    }

    private companion object {
        const val POLL_MS = 100L
        const val SERVICE_STOP_WAIT_MS = 4_000L
    }
}
