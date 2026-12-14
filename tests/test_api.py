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
        operator_password="",
        firebase_api_key="test-api-key",
        firebase_auth_domain="campusarena-test.firebaseapp.com",
        firebase_project_id="campusarena-test",
        firebase_storage_bucket="",
        firebase_messaging_sender_id="",
        firebase_app_id="1:123:web:abc",
        firebase_measurement_id="",
        firebase_service_account_path="",
        allow_local_auth=False,
        operator_email="bholeaditya11@gmail.com",
    )


def fake_firebase_verifier(token: str) -> dict:
    if token == "good-google-token-operator":
        return {
            "uid": "fb_uid_operator",
            "email": "Bholeaditya11@gmail.com",
            "name": "Aditya Bhole",
            "picture": "https://example.com/aditya.png",
            "email_verified": True,
        }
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
    if token == "unverified-email-token":
        return {
            "uid": "fb_uid_attacker",
            "email": "priya.nair@adityalabs.online",
            "name": "Spoofed",
            "picture": "javascript:alert(1)",
            "email_verified": False,
        }
    if token == "unverified-operator-token":
        return {
            "uid": "fb_uid_operator_unverified",
            "email": "bholeaditya11@gmail.com",
            "name": "Spoofed Operator",
            "picture": "",
            "email_verified": False,
        }
    if token.startswith("stu-token-"):
        idx = token.split("stu-token-", 1)[1]
        return {
            "uid": f"fb_uid_stu_{idx}",
            "email": f"student{idx}@adityalabs.online",
            "name": f"Student {idx}",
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

    def _admin_login(self) -> dict:
        res = self.client.post("/api/admin/firebase", json={"id_token": "good-google-token-operator"})
        self.assertEqual(res.status_code, 200)
        return res.json()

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
        self.assertIn("GMC Hingoli Sports Control", r_admin.text)
        self.assertIn("GMC Hingoli Sports", r_home.text)
        self.assertNotIn("CampusArena", r_home.text)
        self.assertNotIn("CampusArena", r_admin.text)

        health = self.client.get("/api/health").json()
        self.assertEqual(health["service"], "GMC Hingoli Sports")

        cfg = self.client.get("/api/public-config").json()
        self.assertTrue(cfg["firebase_enabled"])
        self.assertFalse(cfg["allow_local_auth"])
        self.assertEqual(len(cfg["sports"]), 8)
        self.assertEqual(set(cfg["sports"]), set(SUPPORTED_SPORTS))
        self.assertNotIn("operator_password", cfg)
        self.assertNotIn("operator_email", cfg)
        self.assertNotIn("secret", cfg)

    def test_google_only_auth_and_admin_email_restriction(self) -> None:
        # Password-based user/admin login and registration endpoints are completely removed
        for path, payload in (
            ("/api/auth/login", {"handle": "23cs041", "password": "demo123"}),
            ("/api/auth/register", {"handle": "newuser", "display_name": "New", "password": "Password123"}),
            ("/api/admin/login", {"handle": "operator", "password": "any"}),
        ):
            res = self.client.post(path, json=payload)
            self.assertIn(res.status_code, (404, 405))

        # Non-authorized verified Google account cannot access admin panel
        r_other = self.client.post("/api/admin/firebase", json={"id_token": "good-google-token-priya"})
        self.assertEqual(r_other.status_code, 403)

        # Unverified operator email is rejected
        r_unv = self.client.post("/api/admin/firebase", json={"id_token": "unverified-operator-token"})
        self.assertEqual(r_unv.status_code, 403)

        # Authorized email (Bholeaditya11@gmail.com, case-insensitive) succeeds on /api/admin/firebase
        op = self._admin_login()
        self.assertEqual(op["user"]["role"], "operator")
        self.assertEqual(op["user"]["email"], "bholeaditya11@gmail.com")

        # Signing in with the same Google account on public /api/auth/firebase creates a separate student role
        # without colliding on firebase_uid or granting operator access
        stu = self.client.post("/api/auth/firebase", json={"id_token": "good-google-token-operator"})
        self.assertEqual(stu.status_code, 200)
        self.assertEqual(stu.json()["user"]["role"], "student")
        r_adm = self.client.get("/api/admin/state", headers={"Authorization": f"Bearer {stu.json()['token']}"})
        self.assertEqual(r_adm.status_code, 403)

        # Operator token still works on /api/admin/state
        r_adm_ok = self.client.get("/api/admin/state", headers={"Authorization": f"Bearer {op['token']}"})
        self.assertEqual(r_adm_ok.status_code, 200)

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

    def test_model_b_settlement_and_atomic_rollback(self) -> None:
        priya = self.client.post("/api/auth/firebase", json={"id_token": "good-google-token-priya"}).json()
        vikram = self.client.post("/api/auth/firebase", json={"id_token": "good-google-token-vikram"}).json()
        op = self._admin_login()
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
        op = self._admin_login()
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

        # Verify admin.js includes Google-only login, 3-dot kebab menu, popstate, sport separation, and MCQ presets
        r_adm_js = self.client.get("/static/admin.js")
        self.assertEqual(r_adm_js.status_code, 200)
        self.assertIn("kebab-btn", r_adm_js.text)
        self.assertIn("Void (1.0x)", r_adm_js.text)
        self.assertIn("openNewMarketModal", r_adm_js.text)
        self.assertIn("sport-group-head", r_adm_js.text)
        self.assertIn("applyOptionPreset", r_adm_js.text)
        self.assertIn("popstate", r_adm_js.text)
        self.assertIn("/api/admin/firebase", r_adm_js.text)
        self.assertNotIn("/api/admin/login", r_adm_js.text)

        r_app_js = self.client.get("/static/app.js")
        self.assertEqual(r_app_js.status_code, 200)
        self.assertIn("popstate", r_app_js.text)
        self.assertNotIn("/api/auth/login", r_app_js.text)
        self.assertNotIn("/api/auth/register", r_app_js.text)

    def test_security_hardening_tokens_pii_headers_and_rate_limit(self) -> None:
        # 1. Security headers present and CSP has no unsafe-inline scripts
        r_home = self.client.get("/")
        self.assertEqual(r_home.headers.get("x-frame-options"), "DENY")
        self.assertEqual(r_home.headers.get("x-content-type-options"), "nosniff")
        csp = r_home.headers.get("content-security-policy", "")
        self.assertIn("script-src 'self'", csp)
        self.assertNotIn("'unsafe-inline' https://www.gstatic.com", csp)

        # 2. Zero inline event handlers in HTML/JS
        for path in ("/", "/admin", "/static/app.js", "/static/admin.js"):
            txt = self.client.get(path).text
            self.assertNotIn("onclick=", txt)
            self.assertNotIn("oninput=", txt)
            self.assertNotIn("onsubmit=", txt)

        # 3. Unauthenticated /api/state hides email PII on leaderboard
        priya = self.client.post("/api/auth/firebase", json={"id_token": "good-google-token-priya"}).json()
        public_state = self.client.get("/api/state").json()
        self.assertTrue(len(public_state["leaderboard"]) > 0)
        for row in public_state["leaderboard"]:
            self.assertNotIn("email", row)
            self.assertNotIn("handle", row)

        # 4. Unverified email Firebase token cannot link or sign in
        bad_fb = self.client.post("/api/auth/firebase", json={"id_token": "unverified-email-token"})
        self.assertEqual(bad_fb.status_code, 403)

        # 5. Query-string ?token= is ignored/rejected on authenticated endpoints
        tok = priya["token"]
        r_q = self.client.patch(
            f"/api/me/preferences?token={tok}",
            json={"favorite_sport": "Chess"},
        )
        self.assertEqual(r_q.status_code, 401)

        # 6. Logout revokes active token via token_version
        r_out = self.client.post("/api/auth/logout", headers={"Authorization": f"Bearer {tok}"})
        self.assertEqual(r_out.status_code, 200)
        r_after = self.client.post(
            "/api/predictions",
            json={"market_id": "mkt_cric_chase", "side": "YES", "stake": 20},
            headers={"Authorization": f"Bearer {tok}"},
        )
        self.assertEqual(r_after.status_code, 401)

        # 7. Operator cannot place predictions on student pools
        op = self._admin_login()
        op_h = {"Authorization": f"Bearer {op['token']}"}
        r_op_bet = self.client.post(
            "/api/predictions",
            json={"market_id": "mkt_cric_chase", "side": "YES", "stake": 20},
            headers=op_h,
        )
        self.assertEqual(r_op_bet.status_code, 403)

        # 8. Rate limiter triggers 429 on repeated failed admin Google auth attempts
        for _ in range(19):
            r_fail = self.client.post(
                "/api/admin/firebase",
                json={"id_token": "good-google-token-priya"},
            )
            self.assertEqual(r_fail.status_code, 403)
        r_429 = self.client.post(
            "/api/admin/firebase",
            json={"id_token": "good-google-token-priya"},
        )
        self.assertEqual(r_429.status_code, 429)

    def test_exact_cent_split_negative_rollback_and_edit_guards(self) -> None:
        op = self._admin_login()
        op_h = {"Authorization": f"Bearer {op['token']}"}

        # Sign in 4 students via Firebase Google Auth to test exact 3-way 10-pt split (no rounding dust)
        students = []
        for i in range(4):
            r = self.client.post("/api/auth/firebase", json={"id_token": f"stu-token-{i}"})
            self.assertEqual(r.status_code, 200)
            students.append(r.json())

        mkt = self.client.post(
            "/api/admin/markets",
            json={
                "sport": "Badminton",
                "question": "St. Mary's vs Dean's XI — Who takes Set 1?",
                "options": ["St. Mary's", "Dean's XI"],
            },
            headers=op_h,
        ).json()["market"]

        # 3 winners bet 10 each (30 total), 1 loser bets 10 -> total pool 40.00
        for i in range(3):
            res = self.client.post(
                "/api/predictions",
                json={"market_id": mkt["id"], "side": "St. Mary's", "stake": 10},
                headers={"Authorization": f"Bearer {students[i]['token']}"},
            )
            self.assertEqual(res.status_code, 201)
        self.client.post(
            "/api/predictions",
            json={"market_id": mkt["id"], "side": "Dean's XI", "stake": 10},
            headers={"Authorization": f"Bearer {students[3]['token']}"},
        )

        # Case-only option rename succeeds and syncs predictions.side
        r_case = self.client.patch(
            f"/api/admin/markets/{mkt['id']}",
            json={
                "question": "St. Mary's vs Dean's XI — Who takes Set 1?",
                "context_note": "",
                "options": ["St. Mary's", "Dean's xi"],
            },
            headers=op_h,
        )
        self.assertEqual(r_case.status_code, 200)

        # Settle -> payouts must sum to exact 40.00 (13.34 + 13.33 + 13.33)
        s = self.client.post(
            f"/api/admin/markets/{mkt['id']}/settle",
            json={"outcome": "St. Mary's", "note": "21-18"},
            headers=op_h,
        )
        self.assertEqual(s.status_code, 200)
        balances = [
            self.client.get("/api/state", headers={"Authorization": f"Bearer {students[i]['token']}"}).json()["user"]["points"]
            for i in range(3)
        ]
        self.assertEqual(sorted(balances), [1003.33, 1003.33, 1003.34])

        # Cannot edit a settled market
        r_bad_edit = self.client.patch(
            f"/api/admin/markets/{mkt['id']}",
            json={"question": "Changed", "context_note": "", "options": ["St. Mary's", "Dean's xi"]},
            headers=op_h,
        )
        self.assertEqual(r_bad_edit.status_code, 400)

        # Student 0 bets 1003 on another market, then operator reverses first market -> negative balance + warning
        mkt2 = self.client.post(
            "/api/admin/markets",
            json={"sport": "Chess", "question": "Board 3 result?"},
            headers=op_h,
        ).json()["market"]
        self.client.post(
            "/api/predictions",
            json={"market_id": mkt2["id"], "side": "YES", "stake": 1003},
            headers={"Authorization": f"Bearer {students[0]['token']}"},
        )

        rev = self.client.post(
            f"/api/admin/markets/{mkt['id']}/reverse",
            json={"reopen": False, "reason": "Score dispute"},
            headers=op_h,
        )
        self.assertEqual(rev.status_code, 200)
        rev_data = rev.json()
        self.assertEqual(rev_data["market"]["status"], "LOCKED")
        self.assertEqual(len(rev_data["negative_balance_users"]), 1)
        self.assertLess(rev_data["negative_balance_users"][0]["balance"], 0)

        # Student with negative balance cannot bet >= 10
        r_neg_bet = self.client.post(
            "/api/predictions",
            json={"market_id": mkt2["id"], "side": "NO", "stake": 10},
            headers={"Authorization": f"Bearer {students[0]['token']}"},
        )
        self.assertEqual(r_neg_bet.status_code, 400)

        # Whitespace-only team_a rejected in update_match
        r_bad_match = self.client.patch(
            "/api/admin/matches/mat_cricket_1",
            json={"team_a": "   "},
            headers=op_h,
        )
        self.assertEqual(r_bad_match.status_code, 400)

    def test_house_cup_includes_all_students_beyond_top_30(self) -> None:
        store = self.app.state.store
        for i in range(32):
            res = store.upsert_firebase_google_user(
                firebase_uid=f"fb_house32_{i}",
                email=f"house32_{i}@adityalabs.online",
                display_name=f"House Student {i}",
                email_verified=True,
            )
            store.update_preferences(
                res["user"]["id"],
                favorite_sport="Cricket",
                house="Himalaya House",
            )

        state = self.client.get("/api/state").json()
        self.assertEqual(len(state["leaderboard"]), 30)
        himalaya = next((h for h in state["house_standings"] if h["house"] == "Himalaya House"), None)
        self.assertIsNotNone(himalaya)
        self.assertEqual(himalaya["count"], 32)
        self.assertEqual(himalaya["points"], 32000.0)

    def test_streak_recomputation_across_multiple_markets(self) -> None:
        priya = self.client.post("/api/auth/firebase", json={"id_token": "good-google-token-priya"}).json()
        vikram = self.client.post("/api/auth/firebase", json={"id_token": "good-google-token-vikram"}).json()
        op = self._admin_login()
        op_h = {"Authorization": f"Bearer {op['token']}"}

        m1 = self.client.post(
            "/api/admin/markets",
            json={"sport": "Chess", "question": "M1"},
            headers=op_h,
        ).json()["market"]
        m2 = self.client.post(
            "/api/admin/markets",
            json={"sport": "Chess", "question": "M2"},
            headers=op_h,
        ).json()["market"]

        for _ in range(2):
            self.client.post(
                "/api/predictions",
                json={"market_id": m1["id"], "side": "YES", "stake": 25},
                headers={"Authorization": f"Bearer {priya['token']}"},
            )
        self.client.post(
            "/api/predictions",
            json={"market_id": m1["id"], "side": "NO", "stake": 50},
            headers={"Authorization": f"Bearer {vikram['token']}"},
        )
        self.client.post(
            "/api/predictions",
            json={"market_id": m2["id"], "side": "YES", "stake": 50},
            headers={"Authorization": f"Bearer {priya['token']}"},
        )
        self.client.post(
            "/api/predictions",
            json={"market_id": m2["id"], "side": "NO", "stake": 50},
            headers={"Authorization": f"Bearer {vikram['token']}"},
        )

        # Settle M1 YES (Priya streak=2), then M2 YES (Priya streak=3)
        self.client.post(f"/api/admin/markets/{m1['id']}/settle", json={"outcome": "YES"}, headers=op_h)
        self.client.post(f"/api/admin/markets/{m2['id']}/settle", json={"outcome": "YES"}, headers=op_h)
        st = self.client.get("/api/state", headers={"Authorization": f"Bearer {priya['token']}"}).json()
        self.assertEqual(st["user"]["current_streak"], 3)
        self.assertEqual(st["user"]["best_streak"], 3)

        # Reverse M1: Priya's streak must recompute to 1 (from M2), NOT 0!
        self.client.post(f"/api/admin/markets/{m1['id']}/reverse", json={"reopen": False}, headers=op_h)
        st2 = self.client.get("/api/state", headers={"Authorization": f"Bearer {priya['token']}"}).json()
        self.assertEqual(st2["user"]["current_streak"], 1)
        self.assertEqual(st2["user"]["best_streak"], 1)

    def test_admin_test_users_and_delete_user(self) -> None:
        op = self._admin_login()
        op_h = {"Authorization": f"Bearer {op['token']}"}

        # Sign in a student via Google and set a unique house
        reg = self.client.post("/api/auth/firebase", json={"id_token": "stu-token-qa"})
        self.assertEqual(reg.status_code, 200)
        qa_user = reg.json()["user"]
        qa_tok = reg.json()["token"]
        self.client.patch(
            "/api/me/preferences",
            json={"favorite_sport": "Chess", "house": "QA House"},
            headers={"Authorization": f"Bearer {qa_tok}"},
        )

        # Boost QA Tester to #1 so they'd definitely be in top 30 leaderboard if not hidden
        self.client.post(
            f"/api/admin/users/{qa_user['id']}/adjust",
            json={"delta": 5000, "reason": "QA boost"},
            headers=op_h,
        )

        st_before = self.client.get("/api/state", headers={"Authorization": f"Bearer {qa_tok}"}).json()
        self.assertTrue(any(u["id"] == qa_user["id"] for u in st_before["leaderboard"]))
        self.assertTrue(any(h["house"] == "QA House" for h in st_before["house_standings"]))
        self.assertEqual(st_before["user_rank"], 1)

        # Mark as test user -> hidden from leaderboard, house_standings, and user_rank,
        # yet still appears in /api/admin/state and can place predictions normally
        mark = self.client.post(
            f"/api/admin/users/{qa_user['id']}/test-status",
            json={"is_test_user": True},
            headers=op_h,
        )
        self.assertEqual(mark.status_code, 200)
        self.assertTrue(mark.json()["user"]["is_test_user"])

        st_hidden = self.client.get("/api/state", headers={"Authorization": f"Bearer {qa_tok}"}).json()
        self.assertFalse(any(u["id"] == qa_user["id"] for u in st_hidden["leaderboard"]))
        self.assertFalse(any(h["house"] == "QA House" for h in st_hidden["house_standings"]))
        self.assertIsNone(st_hidden["user_rank"])
        self.assertEqual(st_hidden["user"]["points"], 6000.0)

        # Test user can still place predictions normally
        mkt = self.client.post(
            "/api/admin/markets",
            json={"sport": "Chess", "question": "QA test market?"},
            headers=op_h,
        ).json()["market"]
        bet = self.client.post(
            "/api/predictions",
            json={"market_id": mkt["id"], "side": "YES", "stake": 250},
            headers={"Authorization": f"Bearer {qa_tok}"},
        )
        self.assertEqual(bet.status_code, 201)
        self.assertEqual(bet.json()["market"]["yes_pool"], 250.0)

        # Still visible in admin users list
        adm_state = self.client.get("/api/admin/state", headers=op_h).json()
        adm_qa = next((u for u in adm_state["operator"]["users"] if u["id"] == qa_user["id"]), None)
        self.assertIsNotNone(adm_qa)
        self.assertTrue(adm_qa["is_test_user"])

        # Unmark restores them to public standings
        unmark = self.client.post(
            f"/api/admin/users/{qa_user['id']}/test-status",
            json={"is_test_user": False},
            headers=op_h,
        )
        self.assertEqual(unmark.status_code, 200)
        st_restored = self.client.get("/api/state").json()
        self.assertTrue(any(u["id"] == qa_user["id"] for u in st_restored["leaderboard"]))

        # Cannot delete operator account
        del_op = self.client.delete(f"/api/admin/users/{op['user']['id']}", headers=op_h)
        self.assertEqual(del_op.status_code, 400)

        # Delete QA user -> removes user, invalidates token, and recomputes affected market pool to 0.0
        del_qa = self.client.delete(f"/api/admin/users/{qa_user['id']}", headers=op_h)
        self.assertEqual(del_qa.status_code, 200)
        self.assertIn(mkt["id"], del_qa.json()["affected_markets"])

        # Deleted user's token is now rejected
        r_dead = self.client.post(
            "/api/predictions",
            json={"market_id": mkt["id"], "side": "NO", "stake": 20},
            headers={"Authorization": f"Bearer {qa_tok}"},
        )
        self.assertEqual(r_dead.status_code, 401)

        # Market pool recomputed accurately back to 0.0
        st_after_del = self.client.get("/api/state").json()
        self.assertFalse(any(u["id"] == qa_user["id"] for u in st_after_del["leaderboard"]))
        mkt_after = next(m for m in st_after_del["markets"] if m["id"] == mkt["id"])
        self.assertEqual(mkt_after["yes_pool"], 0.0)
        self.assertEqual(mkt_after["total_pool"], 0.0)

    def test_persistent_secret_across_workers_and_bearer_case_and_frontend_guards(self) -> None:
        # 1. Two independent app instances sharing SQLite without explicit secret share session_secret
        tmp_shared = tempfile.NamedTemporaryFile(suffix=".db", delete=False)
        tmp_shared.close()
        try:
            shared_settings = Settings(
                host="127.0.0.1",
                port=8000,
                db_path=tmp_shared.name,
                secret="",
                allowed_origins=["http://localhost:8000"],
                operator_handle="operator",
                operator_password="",
                firebase_api_key="test-api-key",
                firebase_auth_domain="campusarena-test.firebaseapp.com",
                firebase_project_id="campusarena-test",
                firebase_storage_bucket="",
                firebase_messaging_sender_id="",
                firebase_app_id="1:123:web:abc",
                firebase_measurement_id="",
                firebase_service_account_path="",
                allow_local_auth=False,
                operator_email="bholeaditya11@gmail.com",
            )
            app_worker_1 = create_app(
                settings=shared_settings,
                db_path=tmp_shared.name,
                seed_demo=True,
                token_verifier=fake_firebase_verifier,
            )
            app_worker_2 = create_app(
                settings=shared_settings,
                db_path=tmp_shared.name,
                seed_demo=False,
                token_verifier=fake_firebase_verifier,
            )
            c1 = TestClient(app_worker_1)
            c2 = TestClient(app_worker_2)

            login = c1.post("/api/auth/firebase", json={"id_token": "good-google-token-priya"})
            self.assertEqual(login.status_code, 200)
            tok = login.json()["token"]

            # Voting on worker 2 with lowercase 'bearer' scheme must succeed (201)
            vote = c2.post(
                "/api/predictions",
                json={"market_id": "mkt_cric_chase", "side": "YES", "stake": 50},
                headers={"Authorization": f"bearer {tok}"},
            )
            self.assertEqual(vote.status_code, 201)
            self.assertEqual(vote.json()["user"]["points"], 950.0)
        finally:
            if os.path.exists(tmp_shared.name):
                os.unlink(tmp_shared.name)

        # 2. Static assets include Cache-Control: no-cache and race-safe frontend guards
        r_js = self.client.get("/static/app.js")
        self.assertEqual(r_js.status_code, 200)
        self.assertEqual(r_js.headers.get("cache-control"), "no-cache")
        self.assertIn("_refreshSeq", r_js.text)
        self.assertIn("sentToken !== this.token", r_js.text)
        self.assertIn("err.status = res.status", r_js.text)
        self.assertIn("Session expired. Please sign in with Google again.", r_js.text)

    def test_firebase_verifier_maps_invalid_and_transport_errors(self) -> None:
        from unittest.mock import patch
        from google.auth import exceptions as google_exceptions
        from backend.firebase_auth import FirebaseTokenVerifier

        verifier = FirebaseTokenVerifier(self.settings)
        with patch("backend.firebase_auth.google_id_token.verify_firebase_token", side_effect=google_exceptions.InvalidValue("bad token")):
            with self.assertRaises(ValueError):
                verifier.verify("fake.jwt.token")

        with patch("backend.firebase_auth.google_id_token.verify_firebase_token", side_effect=google_exceptions.TransportError("network down")):
            with self.assertRaises(RuntimeError):
                verifier.verify("fake.jwt.token")

    def test_match_scheduling_auto_live_manual_end_and_no_live_scores(self) -> None:
        from datetime import datetime, timedelta, timezone

        op = self._admin_login()
        op_h = {"Authorization": f"Bearer {op['token']}"}

        # 1. Public state matches have no score/commentary/player_stats fields
        st = self.client.get("/api/state").json()
        self.assertTrue(len(st["matches"]) > 0)
        for m in st["matches"]:
            for removed_key in ("score_a", "score_b", "period_info", "commentary", "player_stats"):
                self.assertNotIn(removed_key, m)
            self.assertIn(m["status"], ("UPCOMING", "LIVE", "PAST"))

        # 2. Frontend UI checks: no live score UI, no adityalabs.online, Leaderboard naming, no House on profile, dedicated Profile menu, surgical toggles
        index_html = self.client.get("/").text
        app_js = self.client.get("/static/app.js").text
        admin_js = self.client.get("/static/admin.js").text
        self.assertNotIn("adityalabs.online", index_html)
        self.assertIn("Leaderboard", index_html)
        self.assertNotIn("Standings", index_html)
        self.assertNotIn("renderScores", app_js)
        self.assertNotIn("Backed by Me", app_js)
        self.assertNotIn("sharePoll", app_js)
        self.assertNotIn("share-poll", app_js)
        self.assertNotIn("profHouse", app_js)
        self.assertNotIn("Tonight", app_js)
        self.assertIn("<span>Profile</span>", app_js)
        self.assertIn("renderLeaderboard", app_js)
        self.assertIn("toggleSettledInPlace", app_js)
        self.assertIn("slip-detail-host", app_js)
        self.assertIn("ledger-detail-host", app_js)
        self.assertIn("menu-dropdown", app_js)
        self.assertIn('label: "Closed"', app_js)
        self.assertIn('label: "Cancelled"', app_js)
        self.assertIn("coinSvg", app_js)
        self.assertIn("renderLedger", app_js)
        self.assertIn("wa.me/919307865271", app_js)
        self.assertIn("1-Sided", app_js)
        self.assertIn("payout-hero", app_js)
        self.assertIn("Live Sports", app_js)
        self.assertNotIn("stepMatchScore", admin_js)
        self.assertNotIn("Quick Score", admin_js)
        self.assertIn("End Match", admin_js)

        # 3. Schedule a future match -> stays UPCOMING
        now = datetime.now(timezone.utc).replace(microsecond=0)
        future_iso = (now + timedelta(hours=2)).isoformat()
        res_future = self.client.post(
            "/api/admin/matches",
            json={
                "sport": "Cricket",
                "title": "GMC Finals",
                "team_a": "Batch 2023",
                "team_b": "Batch 2024",
                "venue": "GMC Main Ground",
                "scheduled_at": future_iso,
            },
            headers=op_h,
        )
        self.assertEqual(res_future.status_code, 201)
        m_future = res_future.json()["match"]
        self.assertEqual(m_future["status"], "UPCOMING")

        # 4. Schedule a match whose start time already passed -> auto-LIVE immediately
        past_start_iso = (now - timedelta(hours=3)).isoformat()
        res_due = self.client.post(
            "/api/admin/matches",
            json={
                "sport": "Football",
                "title": "Evening Friendly",
                "team_a": "Interns XI",
                "team_b": "Residents FC",
                "venue": "Turf Ground",
                "scheduled_at": past_start_iso,
            },
            headers=op_h,
        )
        self.assertEqual(res_due.status_code, 201)
        m_due = res_due.json()["match"]
        self.assertEqual(m_due["status"], "LIVE")

        # 5. Simulate scheduled time arriving for m_future via DB update + sync_due_matches -> transitions to LIVE
        store = self.app.state.store
        with store.db_lock:
            conn = store._connect()
            try:
                conn.execute(
                    "UPDATE matches SET scheduled_at = ? WHERE id = ?",
                    ((now - timedelta(hours=5)).isoformat(), m_future["id"]),
                )
            finally:
                conn.close()

        due_ids = store.sync_due_matches()
        self.assertIn(m_future["id"], due_ids)

        # Even 5 hours after start, match does NOT auto-end; remains LIVE until operator manually ends it
        st_after = self.client.get("/api/state").json()
        m_future_after = next(x for x in st_after["matches"] if x["id"] == m_future["id"])
        self.assertEqual(m_future_after["status"], "LIVE")
        self.assertEqual(m_future_after["ended_at"], "")

        # 6. Operator manually ends match -> moves to PAST with ended_at
        res_end = self.client.post(f"/api/admin/matches/{m_future['id']}/end", headers=op_h)
        self.assertEqual(res_end.status_code, 200)
        ended_match = res_end.json()["match"]
        self.assertEqual(ended_match["status"], "PAST")
        self.assertNotEqual(ended_match["ended_at"], "")

    def test_legacy_matches_schema_migration(self) -> None:
        import sqlite3
        from backend.store import CampusArenaStore

        tmp_mig = tempfile.NamedTemporaryFile(suffix=".db", delete=False)
        tmp_mig.close()
        try:
            conn = sqlite3.connect(tmp_mig.name)
            conn.executescript(
                """
                CREATE TABLE matches (
                    id TEXT PRIMARY KEY,
                    sport TEXT NOT NULL,
                    title TEXT NOT NULL,
                    team_a TEXT NOT NULL,
                    team_b TEXT NOT NULL,
                    score_a TEXT NOT NULL DEFAULT '0',
                    score_b TEXT NOT NULL DEFAULT '0',
                    status TEXT NOT NULL DEFAULT 'UPCOMING',
                    period_info TEXT NOT NULL DEFAULT '',
                    venue TEXT NOT NULL DEFAULT '',
                    start_time TEXT NOT NULL DEFAULT '',
                    commentary TEXT NOT NULL DEFAULT '',
                    player_stats_json TEXT NOT NULL DEFAULT '[]',
                    updated_at TEXT NOT NULL
                );
                INSERT INTO matches (id, sport, title, team_a, team_b, score_a, score_b, status, venue, updated_at)
                VALUES ('m_old_1', 'Cricket', 'Final', 'A', 'B', '120/2', '90/4', 'COMPLETED', 'Oval', '2026-01-01T10:00:00+00:00');
                INSERT INTO matches (id, sport, title, team_a, team_b, score_a, score_b, status, venue, updated_at)
                VALUES ('m_old_2', 'Football', 'Semi', 'C', 'D', '1', '1', 'BREAK', 'Turf', '2026-01-01T11:00:00+00:00');
                """
            )
            conn.commit()
            conn.close()

            store = CampusArenaStore(make_test_settings(tmp_mig.name), db_path=tmp_mig.name, seed_demo=False)
            snap = store.get_state_snapshot()
            by_id = {m["id"]: m for m in snap["matches"]}
            self.assertEqual(by_id["m_old_1"]["status"], "PAST")
            self.assertEqual(by_id["m_old_2"]["status"], "LIVE")
            self.assertNotIn("score_a", by_id["m_old_1"])
        finally:
            if os.path.exists(tmp_mig.name):
                os.unlink(tmp_mig.name)

    def test_profile_slips_and_ledger_enriched_details(self) -> None:
        priya = self.client.post("/api/auth/firebase", json={"id_token": "good-google-token-priya"}).json()
        op = self._admin_login()
        op_h = {"Authorization": f"Bearer {op['token']}"}

        mkt = self.client.post(
            "/api/admin/markets",
            json={
                "sport": "Cricket",
                "match_id": "mat_cricket_1",
                "question": "Who wins the toss?",
                "context_note": "Official toss call",
                "options": ["Team A", "Team B"],
            },
            headers=op_h,
        ).json()["market"]

        bet = self.client.post(
            "/api/predictions",
            json={"market_id": mkt["id"], "side": "Team A", "stake": 250},
            headers={"Authorization": f"Bearer {priya['token']}"},
        )
        self.assertEqual(bet.status_code, 201)

        # Settle 1-sided -> refund 1.0x
        self.client.post(
            f"/api/admin/markets/{mkt['id']}/settle",
            json={"outcome": "Team A", "note": ""},
            headers=op_h,
        )

        st = self.client.get("/api/state", headers={"Authorization": f"Bearer {priya['token']}"}).json()
        slip = next(p for p in st["user_predictions"] if p["market_id"] == mkt["id"])
        self.assertEqual(slip["question"], "Who wins the toss?")
        self.assertEqual(slip["context_note"], "Official toss call")
        self.assertEqual(slip["total_pool"], 250.0)
        self.assertEqual([o["label"] for o in slip["options"]], ["Team A", "Team B"])
        self.assertIsNotNone(slip["match"])
        self.assertEqual(slip["match"]["id"], "mat_cricket_1")

        refund_entry = next(
            l for l in st["user_ledger"] if l["market_id"] == mkt["id"] and l["tx_type"] == "UNOPPOSED_REFUND"
        )
        self.assertEqual(refund_entry["balance_before"], 750.0)
        self.assertEqual(refund_entry["balance_after"], 1000.0)
        self.assertEqual(refund_entry["market"]["question"], "Who wins the toss?")
        self.assertEqual(len(refund_entry["market"]["options"]), 2)
        self.assertEqual(refund_entry["prediction"]["side"], "Team A")
        self.assertEqual(refund_entry["prediction"]["stake"], 250.0)
        self.assertEqual(refund_entry["match"]["id"], "mat_cricket_1")

        app_js = self.client.get("/static/app.js").text
        self.assertIn("toggle-slip", app_js)
        self.assertIn("toggle-ledger", app_js)
        self.assertIn("renderCleanOptionsHtml", app_js)
        self.assertIn("renderSlipDetailHtml", app_js)
        self.assertIn("renderLedgerDetailHtml", app_js)

    def test_performance_caching_versioning_gzip_and_fast_fonts(self) -> None:
        # 1. HTML entry injects app-version meta + ?v=<hash> and serves no-store + fast fonts
        r_home = self.client.get("/")
        self.assertEqual(r_home.status_code, 200)
        self.assertEqual(r_home.headers.get("cache-control"), "no-store")
        cfg = self.client.get("/api/public-config").json()
        ver = cfg.get("app_version")
        self.assertTrue(ver and len(ver) == 12)
        self.assertIn(f'<meta name="app-version" content="{ver}" />', r_home.text)
        self.assertIn(f'/static/styles.css?v={ver}', r_home.text)
        self.assertIn(f'/static/app.js?v={ver}', r_home.text)
        self.assertIn("Outfit", r_home.text)
        self.assertIn("Inter", r_home.text)
        self.assertNotIn("Fraunces", r_home.text)

        # 2. Versioned static assets are immutable; unversioned fallback stays no-cache
        r_ver_js = self.client.get(f"/static/app.js?v={ver}")
        self.assertEqual(r_ver_js.status_code, 200)
        self.assertEqual(r_ver_js.headers.get("cache-control"), "public, max-age=31536000, immutable")
        self.assertIn("ca_cached_state_v2", r_ver_js.text)
        self.assertIn("checkAppVersion", r_ver_js.text)
        self.assertIn("applyMarketDelta", r_ver_js.text)
        self.assertIn("ensureFirebaseReady", r_ver_js.text)

        # 3. GZip middleware compresses large JSON payloads cleanly
        r_state = self.client.get("/api/state", headers={"Accept-Encoding": "gzip"})
        self.assertEqual(r_state.status_code, 200)
        self.assertEqual(r_state.headers.get("content-encoding"), "gzip")
        st1 = r_state.json()
        self.assertEqual(st1["app_version"], ver)

        # 4. Public cache warms and invalidates immediately on bet placement
        store = self.app.state.store
        self.assertIsNotNone(store._public_cache)
        priya = self.client.post("/api/auth/firebase", json={"id_token": "good-google-token-priya"}).json()
        open_mkt = next(m for m in st1["markets"] if m["status"] == "OPEN")
        first_opt = open_mkt["options"][0]["label"]
        before_total = open_mkt["total_pool"]
        res_bet = self.client.post(
            "/api/predictions",
            json={"market_id": open_mkt["id"], "side": first_opt, "stake": 100},
            headers={"Authorization": f"Bearer {priya['token']}"},
        )
        self.assertEqual(res_bet.status_code, 201)
        self.assertEqual(res_bet.json()["market"]["total_pool"], before_total + 100)
        st2 = self.client.get("/api/state").json()
        updated_mkt = next(m for m in st2["markets"] if m["id"] == open_mkt["id"])
        self.assertEqual(updated_mkt["total_pool"], before_total + 100)

    def test_ux_polish_404_favicon_and_frontend_guards(self) -> None:
        r_fav = self.client.get("/favicon.ico")
        self.assertEqual(r_fav.status_code, 200)
        self.assertIn("image/svg+xml", r_fav.headers.get("content-type", ""))

        r_html_404 = self.client.get("/nonexistent-page", headers={"Accept": "text/html"})
        self.assertEqual(r_html_404.status_code, 404)
        self.assertIn("text/html", r_html_404.headers.get("content-type", ""))
        self.assertIn("Page not found", r_html_404.text)

        r_api_404 = self.client.get("/api/nonexistent-endpoint", headers={"Accept": "application/json"})
        self.assertEqual(r_api_404.status_code, 404)
        self.assertIn("application/json", r_api_404.headers.get("content-type", ""))

        app_js = self.client.get("/static/app.js").text
        admin_js = self.client.get("/static/admin.js").text
        styles_css = self.client.get("/static/styles.css").text
        self.assertIn("Schedule TBD", app_js)
        self.assertIn("No picks yet", app_js)
        self.assertIn("retry-sync", app_js)
        self.assertIn("No users yet.", admin_js)
        self.assertIn("No audit entries yet.", admin_js)
        self.assertIn("focus-visible", styles_css)


if __name__ == "__main__":
    unittest.main(verbosity=2)
