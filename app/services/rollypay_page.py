"""Страница возврата в приложение. Картинки-заглушки нет."""

def open_app_script() -> str:
    """Окно ЮMoney — это WebView: silentvpn:// оно рисует как ошибку схемы.

    Оттуда ту же https-страницу открываем в Chrome, где изначально была RollyPay.
    Уже в обычном браузере открываем приложение. Неудачный intent не подменяет
    документ: в WebView он уходит в скрытый iframe, а запасной адрес — #stay.
    """
    return """<script>
(function(){
  if (location.hash === "#stay") return;
  var scheme = "silentvpn://payment";
  var page = location.href.split("#")[0];
  var stay = page + "#stay";
  var intent = "intent://payment#Intent;scheme=silentvpn;package=com.silent.vpn;S.browser_fallback_url=" + encodeURIComponent(stay) + ";end";
  var browser = "intent://" + page.replace(/^https?:\\/\\//, "") + "#Intent;scheme=https;package=com.android.chrome;S.browser_fallback_url=" + encodeURIComponent(stay) + ";end";
  var ua = navigator.userAgent || "";
  var android = /Android/i.test(ua);
  var webview = /; wv\\)/.test(ua) || /Version\\/4\\.0/.test(ua) || /YooMoney|YuMoney|Yoomoney/i.test(ua);
  var btn = document.getElementById("openApp");
  var hint = document.getElementById("hint");
  if (webview) {
    if (btn) {
      btn.setAttribute("href", browser);
      btn.textContent = "Открыть в браузере";
    }
    if (hint) hint.textContent = "ЮMoney оставляет возврат у себя. Открываем браузер, где была оплата — оттуда приложение откроется само.";
    var frame = document.createElement("iframe");
    frame.style.display = "none";
    frame.src = browser;
    document.body.appendChild(frame);
    return;
  }
  if (btn) btn.setAttribute("href", android ? intent : scheme);
  var open = android ? intent : scheme;
  setTimeout(function(){ window.location.href = open; }, 700);
})();
</script>"""


def browser_page(*, heading: str, lead: str) -> str:
    return f"""<!DOCTYPE html>
<html lang="ru">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>Silent VPN</title>
<style>
  *{{margin:0;padding:0;box-sizing:border-box}}
  body{{background:#0a0a0a;font-family:Arial,sans-serif;display:flex;align-items:center;justify-content:center;min-height:100vh;padding:16px}}
  .card{{background:#111;border:1px solid #222;border-radius:16px;padding:48px 40px;max-width:480px;width:100%;text-align:center}}
  .brand{{color:#fff;font-size:13px;font-weight:700;letter-spacing:3px;margin-bottom:32px;opacity:0.5}}
  h1{{color:#fff;font-size:22px;font-weight:700;margin-bottom:16px}}
  p{{color:#888;font-size:15px;line-height:1.7}}
  a.btn{{color:#fff;text-decoration:none;font-size:16px;display:inline-block;margin-top:28px;padding:12px 24px;border:1px solid #22c55e;border-radius:12px;background:#22c55e22}}
  .hint{{margin-top:24px;color:#555;font-size:13px}}
</style>
</head>
<body>
<div class="card">
  <div class="brand">SILENT VPN</div>
  <h1>{heading}</h1>
  <p>{lead}</p>
  <a class="btn" href="silentvpn://payment" id="openApp">Вернуться в Silent VPN</a>
  <p class="hint" id="hint">Если приложение не открылось — нажмите кнопку выше.</p>
</div>
{open_app_script()}
</body>
</html>"""


PAGE = browser_page(
    heading="Оплата отменена",
    lead="Деньги не списаны. Можно вернуться в приложение.",
)
