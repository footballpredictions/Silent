"""The payment switch stays on YuMoney unless RollyPay is chosen."""
import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from app.services.payment_provider import AGREEMENT_KEY, PROVIDER_KEY, normalize_provider


class PaymentProviderTests(unittest.TestCase):
    def test_unknown_stays_yumoney(self):
        self.assertEqual(normalize_provider(None), "yumoney")
        self.assertEqual(normalize_provider(""), "yumoney")
        self.assertEqual(normalize_provider("stripe"), "yumoney")

    def test_known_names(self):
        self.assertEqual(normalize_provider("yumoney"), "yumoney")
        self.assertEqual(normalize_provider(" RollyPay "), "rollypay")

    def test_agreement_is_stored_apart_from_the_provider(self):
        self.assertNotEqual(AGREEMENT_KEY, PROVIDER_KEY)
        self.assertEqual(AGREEMENT_KEY, "payment_agreement")


if __name__ == "__main__":
    unittest.main()
