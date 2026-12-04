package com.silent.vpn.ui.screens

import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.layout.wrapContentWidth
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.silent.vpn.ui.theme.LoginUi
import com.silent.vpn.ui.tv.TvPrimaryButton

@Composable
fun VkLoginSection(
    ui: LoginUi,
    vkBusy: Boolean,
    vkMsg: String,
    onLinkVk: () -> Unit,
    buttonHeight: Dp = 48.dp,
) {
    TvPrimaryButton(
        onClick = onLinkVk,
        enabled = !vkBusy,
        modifier = Modifier
            .fillMaxWidth()
            .wrapContentWidth()
            .widthIn(min = 144.dp)
            .height(buttonHeight),
        shape = RoundedCornerShape(12.dp),
        colors = ButtonDefaults.buttonColors(
            containerColor = ui.primaryBtnBg,
            contentColor = ui.primaryBtnFg,
        ),
    ) {
        if (vkBusy) {
            CircularProgressIndicator(
                modifier = Modifier.size(20.dp),
                color = ui.primaryBtnFg,
                strokeWidth = 2.dp,
            )
        } else {
            Text("Вход в ВК", fontWeight = FontWeight.SemiBold, fontSize = 14.sp)
        }
    }
    Spacer(modifier = Modifier.height(12.dp))
    if (vkMsg.isNotBlank()) {
        Text(
            vkMsg,
            fontSize = 12.sp,
            color = ui.red,
            modifier = Modifier.padding(bottom = 12.dp),
        )
    }
}
