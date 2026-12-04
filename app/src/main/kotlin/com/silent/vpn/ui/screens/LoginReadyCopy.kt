package com.silent.vpn.ui.screens

/** Единственная штатная подпись над формой входа. */
fun loginReadyLine(secondsLeft: Int?): String {
    if (secondsLeft == null) return "Канал готов"
    val mm = secondsLeft.coerceAtLeast(0) / 60
    val ss = secondsLeft.coerceAtLeast(0) % 60
    return "Канал готов. Осталось %d:%02d".format(mm, ss)
}
