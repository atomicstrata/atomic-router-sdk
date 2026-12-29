"""Server-side Router transports. Keep retry and budgeting policy with the caller."""

import os
import re
from typing import TYPE_CHECKING

import httpx

if TYPE_CHECKING:
    from openai import OpenAI


def _slug(value: str) -> str:
    if not re.fullmatch(r"[!-~]+", value):
        raise ValueError("Expected a visible ASCII identifier")
    return value


def _endpoint(value: str) -> httpx.URL:
    try:
        url = httpx.URL(value)
    except (httpx.InvalidURL, ValueError):
        raise ValueError("Invalid Router URL") from None
    local = url.scheme == "http" and url.host in ("localhost", "127.0.0.1", "::1")
    if (
        not url.host
        or (url.scheme != "https" and not local)
        or url.userinfo
        or "?" in value
        or "#" in value
        or not url.path.endswith(("/v1", "/v1/"))
    ):
        raise ValueError("Expected a private Router endpoint ending in /v1")
    return url


def router_http_client(
    *,
    app: str,
    stage: str | None = None,
    base_url: str | None = None,
    api_key: str | None = None,
    timeout: float = 60,
    transport: httpx.BaseTransport | None = None,
) -> httpx.Client:
    """A synchronous HTTP client for applications that own the HTTP response."""
    url = _endpoint(
        os.environ.get("AR_RUNTIME_URL", "") if base_url is None else base_url
    )
    key = os.environ.get("AR_API_KEY", "") if api_key is None else api_key
    if not re.fullmatch(r"ar_[!-~]+", key):
        raise ValueError("Invalid Router application key")
    headers = {"Authorization": f"Bearer {key}", "x-ar-app": _slug(app)}
    if stage is not None:
        headers["x-ar-stage"] = _slug(stage)

    def guard(request: httpx.Request) -> None:
        if not str(request.url).startswith(str(url).rstrip("/") + "/"):
            raise ValueError("Unexpected Router URL")

    return httpx.Client(
        base_url=url,
        headers=headers,
        follow_redirects=False,
        timeout=timeout,
        transport=transport,
        event_hooks={"request": [guard]},
    )


def AtomicRouter(
    *,
    app: str,
    stage: str | None = None,
    base_url: str | None = None,
    api_key: str | None = None,
    timeout: float = 60,
    max_retries: int = 0,
    transport: httpx.BaseTransport | None = None,
) -> "OpenAI":
    """Build an OpenAI client using the Router endpoint and application identity."""
    from openai import OpenAI

    if os.environ.get("OPENAI_CUSTOM_HEADERS"):
        raise ValueError("Unset OPENAI_CUSTOM_HEADERS before using Router")
    client = router_http_client(
        app=app,
        stage=stage,
        base_url=base_url,
        api_key=api_key,
        timeout=timeout,
        transport=transport,
    )
    try:
        return OpenAI(
            organization="",
            project="",
            base_url=str(client.base_url),
            api_key=client.headers["Authorization"].removeprefix("Bearer "),
            http_client=client,
            timeout=timeout,
            max_retries=max_retries,
        )
    except Exception:
        client.close()
        raise
