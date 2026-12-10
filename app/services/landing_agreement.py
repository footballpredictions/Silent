"""Публикация пункта 4 пользовательского соглашения на лендинг.

Сайт статический. Кнопка соглашения в админке переписывает index.html и отправляет
его в репозиторий страницы. Способ оплаты эту страницу не меняет. Секретов в тексте нет.
"""
from __future__ import annotations

import json
import logging
import re

log = logging.getLogger(__name__)

MARKER_START = "<!-- payment-terms:start -->"
MARKER_END = "<!-- payment-terms:end -->"

YUMONEY_TERMS = """<h3>4. Платежи и пожертвования</h3>
          <ul class="guide-bullets">
            <li>Денежные переводы в интерфейсе оплаты рассматриваются как добровольное пожертвование на развитие и поддержку сервиса.</li>
            <li>Факт успешного платежа подтверждается оператором платежного сервиса и отражается в учётной записи после синхронизации.</li>
            <li>По вопросам спорных операций, статуса платежа и ручной проверки пользователь может обратиться в поддержку с кодом операции.</li>
          </ul>"""

ROLLYPAY_TERMS = """<h3>4. Пробный период и подписка</h3>
          <ul class="guide-bullets">
            <li>Новому аккаунту открывается пробный доступ на 3 дня без оплаты. Оплачивая подписку, пользователь принимает эти условия оплаты.</li>
            <li>Подписка: месяц, 2 месяца или 3 месяца, на 3 или 5 устройств. Цена в рублях показана до оплаты и берётся на момент платежа.</li>
            <li>Оплата — полная предоплата через платёжный сервис в приложении: карты Visa, Mastercard и МИР, электронные кошельки, счёт мобильного оператора и другие способы этого сервиса.</li>
            <li>Платёж прошёл, когда деньги зачислены платёжным сервисом. В тот же день пробный период заканчивается, подписка начинается и видна в учётной записи. Подтверждение — уведомление платёжного сервиса и запись в учётной записи.</li>
            <li>Новая цена сообщается не меньше чем за 7 дней и не меняет уже оплаченный срок.</li>
            <li>Задержка банка или платёжного сервиса от сервиса не зависит. Если платёж не отметился, напишите в поддержку и укажите код операции.</li>
          </ul>"""

_TRANSLATIONS = {
    "4. Пробный период и подписка": "4. Trial period and subscription",
    "Новому аккаунту открывается пробный доступ на 3 дня без оплаты. Оплачивая подписку, пользователь принимает эти условия оплаты.": "A new account gets 3 days of trial access without payment. Paying for a subscription accepts these payment terms.",
    "Подписка: месяц, 2 месяца или 3 месяца, на 3 или 5 устройств. Цена в рублях показана до оплаты и берётся на момент платежа.": "The subscription is one month, two months, or three months, for 3 or 5 devices. The price is in rubles, shown before payment, and applies at the moment of payment.",
    "Оплата — полная предоплата через платёжный сервис в приложении: карты Visa, Mastercard и МИР, электронные кошельки, счёт мобильного оператора и другие способы этого сервиса.": "Payment is made in full in advance through the payment service in the app: Visa, Mastercard, and MIR cards, e-wallets, a mobile operator account, and other methods that service offers.",
    "Платёж прошёл, когда деньги зачислены платёжным сервисом. В тот же день пробный период заканчивается, подписка начинается и видна в учётной записи. Подтверждение — уведомление платёжного сервиса и запись в учётной записи.": "The payment is complete when the payment service credits the money. The same day the trial ends, the subscription starts, and it appears in the account. Confirmation is the payment service notice and the account record.",
    "Новая цена сообщается не меньше чем за 7 дней и не меняет уже оплаченный срок.": "A new price is announced at least 7 days ahead and does not change a period that is already paid.",
    "Задержка банка или платёжного сервиса от сервиса не зависит. Если платёж не отметился, напишите в поддержку и укажите код операции.": "A delay at the bank or the payment service is outside the service's control. If a payment is missing, contact support and include the operation code.",
}

_FETCH_START = 'const termsYumoney = document.getElementById("terms-yumoney");'
_FETCH_NEXT = 'const GITHUB_REPO = "silentvpn3/silentvpn3.github.io";'


def _ensure_translations(html: str) -> str:
    anchor = '"5. Ответственность сторон":'
    if anchor not in html:
        return html
    missing = []
    for russian, english in _TRANSLATIONS.items():
        key = json.dumps(russian, ensure_ascii=False)
        if key in html:
            continue
        missing.append(f"        {key}: {json.dumps(english, ensure_ascii=False)},")
    if not missing:
        return html
    return html.replace(anchor, "\n".join(missing) + "\n        " + anchor, 1)


def agreement_html(provider: str) -> str:
    if provider == "rollypay":
        return ROLLYPAY_TERMS
    return YUMONEY_TERMS


def render_landing_agreement(html: str, provider: str) -> str:
    """Оставляет в файле только текст выбранного способа и метку для ролика."""
    newline = "\r\n" if "\r\n" in html else "\n"
    html = html.replace("\r\n", "\n").replace("\r", "\n")
    chosen = "rollypay" if provider == "rollypay" else "yumoney"
    block = f"{MARKER_START}\n          {agreement_html(chosen)}\n          {MARKER_END}"
    if MARKER_START in html and MARKER_END in html:
        pre, rest = html.split(MARKER_START, 1)
        _, post = rest.split(MARKER_END, 1)
        # Сохраняем перевод строки перед следующим заголовком.
        html = pre + block + post
    else:
        start = html.find('<div id="terms-yumoney">')
        end = html.find("<h3>5. Ответственность сторон</h3>")
        if start < 0 or end < 0 or end < start:
            raise ValueError("В соглашении нет пункта 4.")
        html = html[:start] + block + "\n          " + html[end:]
    if 'data-payment-provider="' in html:
        html = re.sub(
            r'data-payment-provider="[^"]*"',
            f'data-payment-provider="{chosen}"',
            html,
            count=1,
        )
    else:
        html = html.replace("<html lang=\"ru\">", f'<html lang="ru" data-payment-provider="{chosen}">', 1)
    fetch_at = html.find(_FETCH_START)
    next_at = html.find(_FETCH_NEXT, fetch_at if fetch_at >= 0 else 0)
    if fetch_at >= 0 and next_at > fetch_at:
        html = html[:fetch_at] + html[next_at:]
    html = _ensure_translations(html)
    if newline != "\n":
        html = html.replace("\n", newline)
    return html


async def publish_landing_agreement(provider: str) -> None:
    from app.services.github_release_service import (
        GitHubReleaseError,
        _read_repo_text,
        _token,
        _write_repo_file,
    )

    chosen = "rollypay" if provider == "rollypay" else "yumoney"
    token = _token()
    html, sha = await _read_repo_text(token, "index.html")
    if not html or not sha:
        raise GitHubReleaseError("index.html missing")
    updated = render_landing_agreement(html, chosen)
    if updated == html:
        return
    message = (
        "Publish the RollyPay user agreement"
        if chosen == "rollypay"
        else "Restore the YuMoney user agreement"
    )
    try:
        await _write_repo_file(token, "index.html", updated, sha, message)
    except GitHubReleaseError:
        log.warning("landing agreement publish failed")
        raise
