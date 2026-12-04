package com.silent.vpn.ui.screens

import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.silent.vpn.ui.theme.LoginUi
import com.silent.vpn.ui.tv.TvPrimaryButton

@Composable
fun VkLoginSection(
    ui: LoginUi,
    vkReady: Boolean,
    vkBusy: Boolean,
    vkUserId: Long?,
    bootstrapHash: String?,
    vkMsg: String,
    mainHashCount: Int = 0,
    onLinkVk: () -> Unit,
) {
    TvPrimaryButton(
        onClick = onLinkVk,
        enabled = !vkBusy,
        modifier = Modifier.fillMaxWidth().padding(bottom = 16.dp),
    ) {
        Text(
            if (vkBusy) "Вход…" else "Войти в VK",
            fontSize = 14.sp,
        )
    }
    Text(
        "На телефоне: временный канал ${if (bootstrapHash.isNullOrBlank()) "нет" else "есть"}, основных $mainHashCount",
        fontSize = 11.sp,
        color = ui.hint,
        modifier = Modifier.padding(bottom = 8.dp),
    )
    if (vkMsg.isNotBlank()) {
        Text(
            vkMsg,
            fontSize = 11.sp,
            color = ui.red,
            modifier = Modifier.padding(bottom = 12.dp),
        )
    }
}
