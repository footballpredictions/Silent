package com.silent.vpn.vpn

import android.content.Context
import org.json.JSONArray
import org.json.JSONObject

internal object PaymentBankDomains {
    private fun domains(context: Context, asset: String): List<String> =
        context.assets.open(asset).bufferedReader().useLines { lines ->
            lines.map(String::trim).filter { it.isNotEmpty() && !it.startsWith('#') }.toList()
        }

    fun policy(context: Context): JSONObject =
        JSONObject()
            .put("enabled", true)
            .put("revision", "payment-banks")
            .put("direct_domains", JSONArray(domains(context, "payment-bank-domains.txt")))
            .put("vpn_domains", JSONArray(listOf("rollypay.io", "153-52-117-159.nip.io")))
            .put("vpn_exact_domains", JSONArray(domains(context, "payment-vpn-domains.txt")))
}
