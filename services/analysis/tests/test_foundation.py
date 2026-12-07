import io
import json
import unittest
from pathlib import Path
from uuid import UUID

from httpx import ASGITransport, AsyncClient

from textora_analysis.app import create_app
from textora_analysis.config import ConfigurationError, Settings, load_settings
from textora_analysis.logging import create_logger

CONTRACT = json.loads(
    (Path(__file__).resolve().parents[3] / "tests/fixtures/service-contract.json").read_text(
        encoding="utf-8"
    )
)


class SettingsTests(unittest.TestCase):
    def test_defaults_and_valid_overrides(self):
        self.assertEqual(load_settings({}), Settings("127.0.0.1", 8000, "info"))
        self.assertEqual(
            load_settings(
                {"ANALYSIS_HOST": "::1", "ANALYSIS_PORT": "65535", "TEXTORA_LOG_LEVEL": "warn"}
            ),
            Settings("::1", 65535, "warn"),
        )

    def test_invalid_settings_report_only_field_names(self):
        for port in ("", "0", "65536", "3.0", "3e3", "3\n", " 8000"):
            with self.subTest(port=port), self.assertRaises(ConfigurationError) as failure:
                load_settings({"ANALYSIS_PORT": port})
            self.assertEqual(failure.exception.fields, ["ANALYSIS_PORT"])
        with self.assertRaises(ConfigurationError) as failure:
            load_settings({"ANALYSIS_HOST": "example.invalid", "TEXTORA_LOG_LEVEL": "verbose"})
        self.assertEqual(failure.exception.fields, ["ANALYSIS_HOST", "TEXTORA_LOG_LEVEL"])


class ServiceTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.logs = io.StringIO()
        self.app = create_app(create_logger(stream=self.logs))
        self.client = AsyncClient(
            transport=ASGITransport(app=self.app), base_url="http://testserver"
        )
        self.addAsyncCleanup(self.client.aclose)

    def assert_error(self, response, status):
        self.assertEqual(response.status_code, status)
        request_id = response.headers["x-request-id"]
        self.assertEqual(UUID(request_id).version, 4)
        self.assertEqual(
            response.json(), {"error": {**CONTRACT["errors"][str(status)], "requestId": request_id}}
        )

    async def test_health_routes_match_fixture_and_internal_openapi(self):
        openapi = (await self.client.get("/openapi.json")).json()
        request_ids = set()

        for path, body in CONTRACT["health"].items():
            with self.subTest(path=path):
                response = await self.client.get(path)
                self.assertEqual(response.status_code, 200)
                self.assertEqual(response.json(), body)
                self.assertEqual(response.headers["cache-control"], "no-store")
                request_id = response.headers["x-request-id"]
                self.assertEqual(UUID(request_id).version, 4)
                request_ids.add(request_id)
                self.assertIn("get", openapi["paths"][path])
                self.assertEqual((await self.client.head(path)).status_code, 200)

        self.assertEqual(len(request_ids), 2)

    async def test_route_errors_and_logs_use_a_server_generated_request_id(self):
        response = await self.client.get(
            "/missing?draft=unpublished-note", headers={"X-Request-ID": "client-provided"}
        )
        self.assert_error(response, 404)
        method = await self.client.post("/health/live")
        self.assert_error(method, 405)
        self.assertEqual(method.headers["allow"], "GET, HEAD")
        self.assertNotIn("client-provided", self.logs.getvalue())
        self.assertNotIn("unpublished-note", self.logs.getvalue())

    async def test_invalid_inputs_and_unexpected_errors_do_not_expose_details(self):
        @self.app.get("/validate")
        async def validate(count: int):
            return {"count": count}

        @self.app.get("/unexpected")
        async def unexpected():
            raise RuntimeError("synthetic internal detail")

        invalid = await self.client.get("/validate?count=synthetic-input")
        self.assert_error(invalid, 422)
        response = await self.client.get("/unexpected")
        self.assert_error(response, 500)
        self.assertNotIn("synthetic-input", invalid.text + self.logs.getvalue())
        self.assertNotIn("synthetic internal detail", response.text + self.logs.getvalue())

        logs = [json.loads(line) for line in self.logs.getvalue().splitlines()]
        self.assertTrue(
            any(
                line["msg"] == "request_failed"
                and line["level"] == "error"
                and line["requestId"] == response.headers["x-request-id"]
                for line in logs
            )
        )
