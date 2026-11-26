"""Settings rules of refresh-backend-cookie.py (no systemd, journal or network)."""

import importlib.util
import unittest
from pathlib import Path

SPEC = importlib.util.spec_from_file_location("refresh", Path(__file__).with_name("refresh-backend-cookie.py"))
refresh = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(refresh)

PERSON = "libaogang"


class Targets(unittest.TestCase):
    def test_central_settings_name_the_cloud_unit(self):
        rows = refresh.targets({
            "backendOrigin": "http://100.123.97.104:19490",
            "backendCookieFile": "/run/muse-central-web-auth/backend-cookie",
        })
        self.assertEqual([(unit, origin.port, str(path)) for unit, origin, path in rows],
                         [("muse-cloud.service", 19490, "/run/muse-central-web-auth/backend-cookie")])

    def test_person_settings_derive_unit_and_cookie_from_the_handle(self):
        rows = refresh.targets({"people": {PERSON: {
            "backendOrigin": "http://127.0.0.1:19801",
            "backendCookieFile": f"/run/muse-person-web-auth/{PERSON}",
        }}})
        self.assertEqual([(unit, origin.port, str(path)) for unit, origin, path in rows],
                         [(f"muse-person@{PERSON}.service", 19801, f"/run/muse-person-web-auth/{PERSON}")])

    def test_person_settings_refuse_other_paths_hosts_and_ids(self):
        good = {"backendOrigin": "http://127.0.0.1:19801", "backendCookieFile": f"/run/muse-person-web-auth/{PERSON}"}
        for people in (
            {},
            {"Not-a-handle": good},
            {"0123456789abcdef": good},
            {PERSON: {**good, "backendCookieFile": "/run/muse-central-web-auth/backend-cookie"}},
            {PERSON: {**good, "backendCookieFile": "/run/muse-person-web-auth/qiulinen"}},
            {PERSON: {**good, "backendOrigin": "http://100.123.97.104:19801"}},
            {PERSON: {**good, "backendOrigin": "https://127.0.0.1:19801"}},
            {PERSON: {**good, "backendOrigin": "http://127.0.0.1:19801/x"}},
        ):
            with self.subTest(people=people), self.assertRaises(ValueError):
                refresh.targets({"people": people})

    def test_central_settings_refuse_a_cookie_outside_the_central_directory(self):
        with self.assertRaises(ValueError):
            refresh.targets({"backendOrigin": "http://127.0.0.1:19490", "backendCookieFile": "/tmp/backend-cookie"})


if __name__ == "__main__":
    unittest.main()
