import os
from pathlib import Path

import pytest
from httpx import ASGITransport, AsyncClient

from textora_analysis.app import create_app, run_worker
from textora_analysis.embedding_worker import MAX_EMBED_BODY
from textora_analysis.logging import create_logger


@pytest.mark.anyio
@pytest.mark.parametrize("anyio_backend", ["asyncio"])
async def test_embedding_route_requires_auth_and_bounds_json(tmp_path, monkeypatch):
    def fake_worker(module, data, directory):
        assert module == "textora_analysis.embedding_worker"
        assert directory == str(tmp_path)
        assert data == b'{"passages":["Wetland observations"]}'
        return {"profile": "test", "passages": []}

    monkeypatch.setattr("textora_analysis.app.run_worker", fake_worker)
    app = create_app(create_logger("error"), "test-token", tmp_path)
    headers = {"Authorization": "Bearer test-token", "Content-Type": "application/json"}
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        denied = await client.post("/v1/embeddings", json={"passages": ["Private"]})
        assert denied.status_code == 401
        oversized = await client.post(
            "/v1/embeddings", headers=headers, content=b"x" * (MAX_EMBED_BODY + 1)
        )
        assert oversized.status_code == 413
        accepted = await client.post(
            "/v1/embeddings", headers=headers, json={"passages": ["Wetland observations"]}
        )
        assert accepted.status_code == 200
        assert accepted.headers["cache-control"] == "no-store"


@pytest.mark.skipif(
    not os.getenv("TEXTORA_EMBEDDING_TEST_ARTIFACTS"),
    reason="requires opt-in pinned model artifacts",
)
def test_embedding_subprocess_returns_vector_and_original_utf16_prefix():
    directory = Path(os.environ["TEXTORA_EMBEDDING_TEST_ARTIFACTS"])
    text = "Study 📚 measurements."
    data = ('{"passages":["' + text + '"]}').encode()
    result = run_worker("textora_analysis.embedding_worker", data, str(directory))
    assert result is not None
    [passage] = result["passages"]
    assert len(passage["vector"]) == 384
    assert passage["endUtf16"] == len(text.encode("utf-16-le")) // 2
    assert not passage["truncated"]
