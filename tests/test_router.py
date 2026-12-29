import io
import os
import unittest
from unittest.mock import patch

import httpx
from atomic_router import AtomicRouter, router_http_client
from atomic_router.__main__ import main

CONFIG = {
    "app": "example-search",
    "base_url": "https://router.example/v1",
    "api_key": "ar_test",
}


class RouterTests(unittest.TestCase):
    def test_cli_checks_error_status_before_reading_body(self):
        class Interrupted(httpx.SyncByteStream):
            def __iter__(self):
                yield b"x"
                raise httpx.RemoteProtocolError("incomplete body")

        def send(request):
            return httpx.Response(429, stream=Interrupted())

        for command in ("doctor", "models"):
            client = router_http_client(**CONFIG, transport=httpx.MockTransport(send))
            with (
                self.subTest(command=command),
                patch("atomic_router.__main__.router_http_client", return_value=client),
                patch("sys.argv", ["atomic_router", command, "--app", "test"]),
                patch("sys.stderr", new_callable=io.StringIO) as errors,
            ):
                self.assertEqual(main(), 1)
                self.assertEqual(errors.getvalue(), "Router HTTP 429\n")
                self.assertTrue(client.is_closed)

    def test_invalid(self):
        for url in [
            "https://secret@example.org/v1",
            "http://example.org/v1",
            "https://example.org/v1?secret",
            "https://example.org/v1//",
        ]:
            with self.assertRaises(ValueError) as exc:
                router_http_client(app="test", base_url=url, api_key="ar_test")
            self.assertNotIn("secret", str(exc.exception))

    def test_transport(self):
        seen = []

        def send(req):
            seen.append(req)
            return httpx.Response(307, headers={"location": "https://other.example"})

        with router_http_client(
            **CONFIG, transport=httpx.MockTransport(send)
        ) as client:
            with self.assertRaises(ValueError):
                client.get("https://other.example")
            self.assertEqual(client.get("models").status_code, 307)
        self.assertEqual(len(seen), 1)

    @patch.dict(os.environ, {"OPENAI_CUSTOM_HEADERS": ""})
    def test_chat(self):
        def send(req):
            self.assertEqual(str(req.url), "https://router.example/v1/chat/completions")
            self.assertEqual(req.headers["authorization"], "Bearer ar_test")
            self.assertEqual(req.headers["x-ar-app"], "example-search")
            self.assertEqual(req.headers["x-ar-stage"], "reader")
            self.assertEqual(req.headers["x-request-id"], "req-1")
            return httpx.Response(
                200,
                json={
                    "id": "test",
                    "model": "future",
                    "created": 1,
                    "object": "chat.completion",
                    "choices": [
                        {
                            "index": 0,
                            "finish_reason": "stop",
                            "message": {"role": "assistant", "content": "ok"},
                        }
                    ],
                },
            )

        with AtomicRouter(
            **CONFIG, stage="reader", transport=httpx.MockTransport(send)
        ) as client:
            self.assertEqual(client.max_retries, 0)
            result = client.chat.completions.create(
                model="future",
                messages=[{"role": "user", "content": "Hi"}],
                extra_headers={"x-request-id": "req-1"},
            )
            self.assertEqual(result.choices[0].message.content, "ok")

    @unittest.skipUnless(os.getenv("AR_SDK_FIXTURE") == "1", "requires Router fixture")
    def test_fixture(self):
        with AtomicRouter(app="sdk-python") as client:
            model = "gpt-4o-mini-fixture"
            self.assertIn(model, [m.id for m in client.models.list().data])
            options = {"model": model, "messages": [{"role": "user", "content": "Hi"}]}
            self.assertEqual(
                client.chat.completions.create(**options).usage.total_tokens, 60
            )
            with client.chat.completions.create(**options, stream=True) as stream:
                self.assertEqual(
                    "".join(
                        c.choices[0].delta.content or "" for c in stream if c.choices
                    ),
                    "fixture response",
                )
            batch = client.embeddings.create(
                model="text-embedding-3-small-fixture", input=["one", "two"]
            )
            self.assertEqual(len(batch.data), 2)
