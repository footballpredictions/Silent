"""The payment switch stays on YuMoney unless RollyPay is chosen."""
import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from app.services.payment_provider import (
    AGREEMENT_KEY, PROVIDER_KEY, normalize_mode, normalize_provider, payment_options, provider_for_client,
)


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

    def test_mixed_mode_is_stored_but_is_not_a_client_provider(self):
        self.assertEqual(normalize_mode("mixed"), "mixed")
        self.assertEqual(normalize_provider("mixed"), "yumoney")

    def test_mixed_gives_rollypay_only_to_new_builds(self):
        self.assertEqual(provider_for_client("mixed", "1.0.179"), "rollypay")
        self.assertEqual(provider_for_client("mixed", "1.0.180"), "rollypay")
        self.assertEqual(provider_for_client("mixed", "1.0.171"), "yumoney")
        self.assertEqual(provider_for_client("mixed", "1.0.178"), "yumoney")
        self.assertEqual(provider_for_client("mixed", None), "yumoney")
        self.assertEqual(provider_for_client("mixed", ""), "yumoney")

    def test_single_mode_ignores_the_client_version(self):
        self.assertEqual(provider_for_client("rollypay", "1.0.171"), "rollypay")
        self.assertEqual(provider_for_client("yumoney", "1.0.179"), "yumoney")

    def test_choice_is_offered_only_to_supported_builds_in_mixed_mode(self):
        self.assertEqual(payment_options("mixed", "1.0.178"), {"provider": "yumoney"})
        self.assertEqual(payment_options("mixed", "1.0.179"), {"provider": "rollypay"})
        self.assertEqual(payment_options("mixed", "1.0.180"), {
            "provider": "rollypay", "providers": ["yumoney", "rollypay"],
        })
        for provider in ("yumoney", "rollypay"):
            self.assertEqual(payment_options(provider, "1.0.180"), {"provider": provider})

    def test_choice_does_not_override_legacy_or_disabled_methods(self):
        self.assertEqual(provider_for_client("mixed", "1.0.179", "yumoney"), "rollypay")
        self.assertEqual(provider_for_client("mixed", "1.0.178", "rollypay"), "yumoney")
        self.assertEqual(provider_for_client("mixed", "1.0.180", "yumoney"), "yumoney")
        self.assertEqual(provider_for_client("mixed", "1.0.180", "rollypay"), "rollypay")
        with self.assertRaisesRegex(ValueError, "Способ оплаты изменился"):
            provider_for_client("rollypay", "1.0.180", "yumoney")


if __name__ == "__main__":
    unittest.main()
