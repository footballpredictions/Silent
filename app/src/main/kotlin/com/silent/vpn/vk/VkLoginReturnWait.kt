package com.silent.vpn.vk

import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

/** Bounds the time the login window can display its empty return page. */
internal class VkLoginReturnWait(
    private val scope: CoroutineScope,
    private val onTimeout: () -> Unit,
) {
    private var timer: Job? = null

    fun pageVisible(url: String?) {
        if (!VkOAuthRedirect.isBlankPage(url.orEmpty())) {
            cancel()
        } else if (timer == null) {
            timer = scope.launch {
                delay(4_000)
                onTimeout()
            }
        }
    }

    fun cancel() {
        timer?.cancel()
        timer = null
    }
}
