"""Comprehensive FastAPI + Model B + Firebase Google Auth tests for CampusArena."""

from __future__ import annotations

import os
import tempfile
import unittest

from fastapi.testclient import TestClient

from backend.config import Settings
from backend.main import create_app
from backend.store import SUPPORTED_SPORTS


def make_test_settings(db_path: str) -> Settings:
    return Settings(
        host="127.0.0.1",
        port=8000,
        db_path=db_path,
        secret="test-secret-key-for-campusarena",
        allowed_origins=["http://localhost:8000"],
        operator_handle="operator",
        operator_password="TestOpPassword#99",
        firebase_api_key="test-api-key",
        firebase_auth_domain="campusarena-test.firebaseapp.com",
        firebase_project_id="campusarena-test",
        firebase_storage_bucket="",
        firebase_messaging_sender_id="",
        firebase_app_id="1:123:web:abc",
        firebase_measurement_id="",
        firebase_service_account_path="",
        allow_local_auth=True,
    )


def fake_firebase_verifier(token: str) -> dict:
    if token == "good-google-token-priya":
        return {
            "uid": "fb_uid_priya",
            "email": "priya.nair@adityalabs.online",
            "name": "Priya Nair",
            "picture": "https://example.com/priya.png",
            "email_verified": True,
        }
    if token == "good-google-token-vikram":
        return {
            "uid": "fb_uid_vikram",
            "email": "vikram.rao@adityalabs.online",
            "name": "Vikram Rao",
            "picture": "",
            "email_verified": True,
        }
    raise ValueError("Invalid Firebase token")


class CampusArenaFastApiTests(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp = tempfile.NamedTemporaryFile(suffix=".db", delete=False)
        self.tmp.close()
        self.settings = make_test_settings(self.tmp.name)
        self.app = create_app(
            settings=self.settings,
            db_path=self.tmp.name,
            seed_demo=True,
            token_verifier=fake_firebase_verifier,
        )
        self.client = TestClient(self.app)

    def tearDown(self) -> None:
        if os.path.exists(self.tmp.name):
            os.unlink(self.tmp.name)

    def test_public_site_hides_admin_and_serves_8_sports(self) -> None:
        r_home = self.client.get("/")
        self.assertEqual(r_home.status_code, 200)
        self.assertNotIn("/admin", r_home.text.lower())
        self.assertNotIn("operator", r_home.text.lower())
        self.assertNotIn("auction", r_home.text.lower())

        r_js = self.client.get("/static/app.js")
        self.assertEqual(r_js.status_code, 200)
        self.assertNotIn("/admin", r_js.text.lower())
        self.assertNotIn("operator", r_js.text.lower())
        self.assertNotIn("auction", r_js.text.lower())

        r_admin = self.client.get("/admin")
        self.assertEqual(r_admin.status_code, 200)
        self.assertIn("CampusArena Control", r_admin.text)

        cfg = self.client.get("/api/public-config").json()
        self.assertTrue(cfg["firebase_enabled"])
        self.assertEqual(len(cfg["sports"]), 8)
        self.assertEqual(set(cfg["sports"]), set(SUPPORTED_SPORTS))
        self.assertNotIn("operator_password", cfg)
        self.assertNotIn("secret", cfg)

    def test_firebase_google_login_and_returning_user(self) -> None:
        r1 = self.client.post("/api/auth/firebase", json={"id_token": "good-google-token-priya"})
        self.assertEqual(r1.status_code, 200)
        data1 = r1.json()
        self.assertTrue(data1["is_new_user"])
        self.assertEqual(data1["user"]["points"], 1000.0)
        self.assertEqual(data1["user"]["role"], "student")

        # Place a 100-pt bet, then sign in again via Google: balance must persist at 900.0
        tok = data1["token"]
        pred = self.client.post(
            "/api/predictions",
            json={"market_id": "mkt_cric_chase", "side": "YES", "stake": 100},
            headers={"Authorization": f"Bearer {tok}"},
        )
        self.assertEqual(pred.status_code, 201)

        r2 = self.client.post("/api/auth/firebase", json={"id_token": "good-google-token-priya"})
        self.assertEqual(r2.status_code, 200)
        data2 = r2.json()
        self.assertFalse(data2["is_new_user"])
        self.assertEqual(data2["user"]["points"], 900.0)

    def test_asymmetric_locking_and_admin_isolation(self) -> None:
        priya = self.client.post("/api/auth/firebase", json={"id_token": "good-google-token-priya"}).json()
        tok = priya["token"]

        pred = self.client.post(
            "/api/predictions",
            json={"market_id": "mkt_foot_goal", "side": "NO", "stake": 50},
            headers={"Authorization": f"Bearer {tok}"},
        )
        self.assertEqual(pred.status_code, 201)
        pid = pred.json()["prediction"]["id"]

        for method in ("put", "patch"):
            res = getattr(self.client, method)(
                f"/api/predictions/{pid}",
                json={"stake": 10},
                headers={"Authorization": f"Bearer {tok}"},
            )
            self.assertEqual(res.status_code, 403)
        res_del = self.client.delete(
            f"/api/predictions/{pid}",
            headers={"Authorization": f"Bearer {tok}"},
        )
        self.assertEqual(res_del.status_code, 403)

        # Student cannot hit /api/admin/*
        r_adm = self.client.get("/api/admin/state", headers={"Authorization": f"Bearer {tok}"})
        self.assertEqual(r_adm.status_code, 403)

        # Operator cannot log in on public student /api/auth/login
        r_stu_login = self.client.post(
            "/api/auth/login",
            json={"handle": "operator", "password": "TestOpPassword#99"},
        )
        self.assertEqual(r_stu_login.status_code, 403)

    def test_model_b_settlement_and_atomic_rollback(self) -> None:
        priya = self.client.post("/api/auth/firebase", json={"id_token": "good-google-token-priya"}).json()
        vikram = self.client.post("/api/auth/firebase", json={"id_token": "good-google-token-vikram"}).json()
        op = self.client.post(
            "/api/admin/login",
            json={"handle": "operator", "password": "TestOpPassword#99"},
        ).json()
        op_h = {"Authorization": f"Bearer {op['token']}"}

        mkt = self.client.post(
            "/api/admin/markets",
            json={"sport": "Chess", "question": "Will White win on Board 2?"},
            headers=op_h,
        ).json()["market"]

        # Priya bets 200 YES, Vikram bets 100 NO
        self.client.post(
            "/api/predictions",
            json={"market_id": mkt["id"], "side": "YES", "stake": 200},
            headers={"Authorization": f"Bearer {priya['token']}"},
        )
        self.client.post(
            "/api/predictions",
            json={"market_id": mkt["id"], "side": "NO", "stake": 100},
            headers={"Authorization": f"Bearer {vikram['token']}"},
        )

        # Settle YES -> Priya gets 200 + (200/200)*100 = 300 -> balance 1100.0
        s1 = self.client.post(
            f"/api/admin/markets/{mkt['id']}/settle",
            json={"outcome": "YES", "note": "Checkmate"},
            headers=op_h,
        )
        self.assertEqual(s1.status_code, 200)
        priya_state = self.client.get(
            "/api/state", headers={"Authorization": f"Bearer {priya['token']}"}
        ).json()
        self.assertEqual(priya_state["user"]["points"], 1100.0)

        # Reverse mistaken settlement & reopen -> Priya returns to 800.0
        rev = self.client.post(
            f"/api/admin/markets/{mkt['id']}/reverse",
            json={"reopen": True, "reason": "Wrong board"},
            headers=op_h,
        )
        self.assertEqual(rev.status_code, 200)
        self.assertEqual(rev.json()["market"]["status"], "OPEN")
        priya_after_rb = self.client.get(
            "/api/state", headers={"Authorization": f"Bearer {priya['token']}"}
        ).json()
        self.assertEqual(priya_after_rb["user"]["points"], 800.0)

        # Void -> 1.0x refund to both (back to 1000.0)
        v = self.client.post(
            f"/api/admin/markets/{mkt['id']}/settle",
            json={"outcome": "VOID", "note": "Arbiter voided"},
            headers=op_h,
        )
        self.assertEqual(v.status_code, 200)
        priya_final = self.client.get(
            "/api/state", headers={"Authorization": f"Bearer {priya['token']}"}
        ).json()
        vikram_final = self.client.get(
            "/api/state", headers={"Authorization": f"Bearer {vikram['token']}"}
        ).json()
        self.assertEqual(priya_final["user"]["points"], 1000.0)
        self.assertEqual(vikram_final["user"]["points"], 1000.0)

    def test_mcq_market_creation_betting_settlement_and_edit_guard(self) -> None:
        priya = self.client.post("/api/auth/firebase", json={"id_token": "good-google-token-priya"}).json()
        vikram = self.client.post("/api/auth/firebase", json={"id_token": "good-google-token-vikram"}).json()
        op = self.client.post(
            "/api/admin/login",
            json={"handle": "operator", "password": "TestOpPassword#99"},
        ).json()
        op_h = {"Authorization": f"Bearer {op['token']}"}

        # Create 3-option MCQ market
        mkt_res = self.client.post(
            "/api/admin/markets",
            json={
                "sport": "Cricket",
                "question": "Who will be Player of the Match?",
                "options": ["V. Deshmukh", "R. Malhotra", "S. Iyer"],
            },
            headers=op_h,
        )
        self.assertEqual(mkt_res.status_code, 201)
        mkt = mkt_res.json()["market"]
        self.assertFalse(mkt["is_binary_yes_no"])
        self.assertEqual([o["label"] for o in mkt["options"]], ["V. Deshmukh", "R. Malhotra", "S. Iyer"])

        # Priya bets 100 on V. Deshmukh; Vikram bets 200 on R. Malhotra
        self.client.post(
            "/api/predictions",
            json={"market_id": mkt["id"], "side": "V. Deshmukh", "stake": 100},
            headers={"Authorization": f"Bearer {priya['token']}"},
        )
        self.client.post(
            "/api/predictions",
            json={"market_id": mkt["id"], "side": "R. Malhotra", "stake": 200},
            headers={"Authorization": f"Bearer {vikram['token']}"},
        )

        # Operator cannot remove an option with locked stakes, but CAN add a 4th option
        bad_edit = self.client.patch(
            f"/api/admin/markets/{mkt['id']}",
            json={
                "question": "Who will be Player of the Match?",
                "context_note": "",
                "options": ["R. Malhotra", "S. Iyer"],
            },
            headers=op_h,
        )
        self.assertEqual(bad_edit.status_code, 400)

        good_edit = self.client.patch(
            f"/api/admin/markets/{mkt['id']}",
            json={
                "question": "Who will be Player of the Match?",
                "context_note": "Official jury pick",
                "options": ["V. Deshmukh", "R. Malhotra", "S. Iyer", "Field / Other"],
            },
            headers=op_h,
        )
        self.assertEqual(good_edit.status_code, 200)
        self.assertEqual(len(good_edit.json()["market"]["options"]), 4)

        # Settle MCQ on V. Deshmukh -> Priya wins 100 + 200 = 300 -> balance 1200.0
        settled = self.client.post(
            f"/api/admin/markets/{mkt['id']}/settle",
            json={"outcome": "V. Deshmukh", "note": "68* off 41"},
            headers=op_h,
        )
        self.assertEqual(settled.status_code, 200)
        self.assertEqual(settled.json()["market"]["outcome"], "V. Deshmukh")
        priya_state = self.client.get(
            "/api/state", headers={"Authorization": f"Bearer {priya['token']}"}
        ).json()
        self.assertEqual(priya_state["user"]["points"], 1200.0)

        # Verify admin.js includes 3-dot kebab menu, popstate, sport separation, and MCQ presets
        r_adm_js = self.client.get("/static/admin.js")
        self.assertEqual(r_adm_js.status_code, 200)
        self.assertIn("kebab-btn", r_adm_js.text)
        self.assertIn("Void (1.0x)", r_adm_js.text)
        self.assertIn("openNewMarketModal", r_adm_js.text)
        self.assertIn("sport-group-head", r_adm_js.text)
        self.assertIn("applyOptionPreset", r_adm_js.text)
        self.assertIn("popstate", r_adm_js.text)

        r_app_js = self.client.get("/static/app.js")
        self.assertEqual(r_app_js.status_code, 200)
        self.assertIn("popstate", r_app_js.text)


if __name__ == "__main__":
    unittest.main(verbosity=2)
