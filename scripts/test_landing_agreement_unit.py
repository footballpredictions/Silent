"""Switching the payment provider rewrites agreement item 4 and nothing else."""
import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from app.services.landing_agreement import render_landing_agreement

SAMPLE = """<!DOCTYPE html>
<html lang="ru">
<body>
          <div id="terms-yumoney">
            <h3>4. Платежи и пожертвования</h3>
            <ul class="guide-bullets">
              <li>старый текст</li>
            </ul>
          </div>
          <div id="terms-rollypay" hidden>
            <h3>4. Пробный период и подписка</h3>
          </div>
          <h3>5. Ответственность сторон</h3>
  <script>
    const API_BASE = "https://example.invalid";
    const termsYumoney = document.getElementById("terms-yumoney");
    async function applyPaymentTerms() { document.documentElement.dataset.paymentProvider = "yumoney"; }
    applyPaymentTerms();
    const GITHUB_REPO = "silentvpn3/silentvpn3.github.io";
  </script>
</body>
</html>
"""


class LandingAgreementTests(unittest.TestCase):
    def test_rollypay_replaces_item_four_and_drops_the_browser_override(self):
        page = render_landing_agreement(SAMPLE, "rollypay")
        self.assertIn("4. Пробный период и подписка", page)
        self.assertIn("полная предоплата", page)
        self.assertIn("не меньше чем за 7 дней", page)
        self.assertNotIn("Telegram", page)
        self.assertNotIn("бот", page)
        self.assertNotIn("Tochno", page)
        self.assertNotIn("4. Платежи и пожертвования", page)
        self.assertNotIn("terms-yumoney", page)
        self.assertNotIn("applyPaymentTerms", page)
        self.assertIn('data-payment-provider="rollypay"', page)
        self.assertIn("5. Ответственность сторон", page)
        self.assertIn('const GITHUB_REPO = "silentvpn3/silentvpn3.github.io";', page)

    def test_yumoney_comes_back(self):
        page = render_landing_agreement(render_landing_agreement(SAMPLE, "rollypay"), "yumoney")
        self.assertIn("4. Платежи и пожертвования", page)
        self.assertNotIn("4. Пробный период и подписка", page)
        self.assertIn('data-payment-provider="yumoney"', page)
        self.assertNotIn("полная предоплата", page)

    def test_english_payment_lines_join_the_dictionary(self):
        page = render_landing_agreement(SAMPLE + '\n"5. Ответственность сторон": "Liability",\n', "rollypay")
        self.assertIn("Payment is made in full in advance", page)

    def test_unknown_provider_stays_on_yumoney(self):
        page = render_landing_agreement(SAMPLE, "stripe")
        self.assertIn("4. Платежи и пожертвования", page)
        self.assertIn('data-payment-provider="yumoney"', page)


if __name__ == "__main__":
    unittest.main()
