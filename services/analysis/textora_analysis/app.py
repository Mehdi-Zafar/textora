import asyncio
import hmac
import json
import logging
import os
import subprocess
import sys
from collections.abc import Awaitable, Callable
from pathlib import Path
from time import perf_counter
from uuid import uuid4

from fastapi import FastAPI, Request, Response
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from starlette.exceptions import HTTPException

from .assessment_worker import MAX_ASSESSMENT_BODY
from .embedding_worker import MAX_EMBED_BODY
from .exact import MAX_EXACT_BODY
from .extraction import JATS, MAX_BYTES, MAX_JATS_BYTES, MEDIA_TYPES, outcome

ERRORS = {
    401: ("UNAUTHORIZED", "Authentication required."),
    404: ("NOT_FOUND", "Route not found."),
    405: ("METHOD_NOT_ALLOWED", "Method not allowed."),
    413: ("PAYLOAD_TOO_LARGE", "The request body is too large."),
    415: ("UNSUPPORTED_MEDIA_TYPE", "The input format is unsupported."),
    422: ("INVALID_REQUEST", "Request validation failed."),
    500: ("INTERNAL_ERROR", "An internal error occurred."),
    503: ("SERVICE_UNAVAILABLE", "The service is unavailable."),
}
LIVE_PATH = "/health/live"
READY_PATH = "/health/ready"


def error_response(
    request: Request, status: int, headers: dict[str, str] | None = None
) -> JSONResponse:
    code, message = ERRORS.get(status, ("HTTP_ERROR", "The request could not be completed."))
    return JSONResponse(
        {"error": {"code": code, "message": message, "requestId": request.state.request_id}},
        status_code=status,
        headers=headers,
    )


def run_worker(module: str, data: bytes, *arguments: str) -> dict | None:
    environment = {key: os.environ[key] for key in ("SYSTEMROOT", "WINDIR") if key in os.environ}
    try:
        result = subprocess.run(
            [sys.executable, "-B", "-m", module, *arguments],
            input=data,
            stdout=subprocess.PIPE,
            stderr=subprocess.DEVNULL,
            env=environment,
            cwd=Path(__file__).resolve().parents[1],
            timeout=12,
            check=True,
        )
    except subprocess.TimeoutExpired:
        return None
    except subprocess.CalledProcessError as error:
        if error.returncode < 0:
            return None
        raise
    return json.loads(result.stdout)


def create_app(
    logger: logging.Logger,
    extraction_token: str = "",
    embedding_directory: Path | None = None,
    assessment_directory: Path | None = None,
) -> FastAPI:
    app = FastAPI(
        title="Textora Analysis",
        version="0.0.0",
        docs_url=None,
        redoc_url=None,
        openapi_url=None,
        redirect_slashes=False,
    )

    @app.middleware("http")
    async def log_request(
        request: Request, call_next: Callable[[Request], Awaitable[Response]]
    ) -> Response:
        request_id = str(uuid4())
        request.state.request_id = request_id
        started_at = perf_counter()

        try:
            response = await call_next(request)
        except Exception:
            logger.error(
                "request_failed",
                extra={"fields": {"requestId": request_id, "code": "INTERNAL_ERROR"}},
            )
            response = error_response(request, 500)

        response.headers["X-Request-ID"] = request_id
        response.headers["Cache-Control"] = "no-store"
        logger.info(
            "request_completed",
            extra={
                "fields": {
                    "requestId": request_id,
                    "statusCode": response.status_code,
                    "durationMs": round((perf_counter() - started_at) * 1000),
                }
            },
        )
        return response

    @app.exception_handler(HTTPException)
    async def http_error(request: Request, error: HTTPException) -> JSONResponse:
        if error.status_code == 405 and request.url.path in {LIVE_PATH, READY_PATH}:
            return error_response(request, 405, {"Allow": "GET, HEAD"})
        return error_response(request, error.status_code, error.headers)

    @app.exception_handler(RequestValidationError)
    async def validation_error(request: Request, _error: RequestValidationError) -> JSONResponse:
        return error_response(request, 422)

    @app.head(LIVE_PATH, include_in_schema=False)
    @app.get(LIVE_PATH, tags=["Health"])
    async def live() -> dict[str, str]:
        return {"status": "ok"}

    @app.head(READY_PATH, include_in_schema=False)
    @app.get(READY_PATH, tags=["Health"])
    async def ready() -> dict[str, str]:
        return {"status": "ready"}

    analysis_in_progress = False

    async def analyze(
        request: Request,
        media_types: set[str],
        limit: int,
        operation: Callable[[str, bytes], Response],
    ) -> Response:
        nonlocal analysis_in_progress
        if not extraction_token:
            return error_response(request, 503)
        credentials = request.headers.get("authorization", "").encode("utf-8")
        if not hmac.compare_digest(credentials, f"Bearer {extraction_token}".encode("utf-8")):
            return error_response(request, 401)
        media_type = request.headers.get("content-type", "").partition(";")[0].strip().lower()
        if (
            media_type not in media_types
            or request.headers.get("content-encoding", "identity") != "identity"
        ):
            return error_response(request, 415)
        if analysis_in_progress:
            return error_response(request, 503, {"Retry-After": "2"})
        if media_type == JATS:
            limit = MAX_JATS_BYTES

        analysis_in_progress = True
        try:
            data = bytearray()
            try:
                async with asyncio.timeout(15):
                    async for chunk in request.stream():
                        if len(chunk) + len(data) > limit:
                            return error_response(request, 413)
                        data.extend(chunk)
            except TimeoutError:
                return error_response(request, 503)
            return await asyncio.to_thread(operation, media_type, bytes(data))
        finally:
            analysis_in_progress = False

    @app.post(
        "/v1/extract",
        tags=["Internal extraction"],
        openapi_extra={
            "requestBody": {
                "required": True,
                "content": {
                    media: {"schema": {"type": "string", "format": "binary"}}
                    for media in sorted(MEDIA_TYPES)
                },
            }
        },
    )
    async def extract(request: Request) -> Response:
        def run_extractor(media: str, data: bytes) -> Response:
            result = run_worker("textora_analysis.extraction_worker", data, media)
            return JSONResponse(result if result is not None else outcome("limit"))

        return await analyze(request, MEDIA_TYPES, MAX_BYTES, run_extractor)

    async def match_texts(request: Request, mode: str) -> Response:
        def run_comparison(_media: str, data: bytes) -> Response:
            result = run_worker("textora_analysis.comparison_worker", data, mode)
            if result is None:
                return error_response(request, 503)
            if result.get("status") == "invalid":
                return error_response(request, 422)
            if result.get("status") == "limit":
                return error_response(request, 413)
            return JSONResponse(result)

        return await analyze(request, {"application/json"}, MAX_EXACT_BODY, run_comparison)

    @app.post("/v1/exact", tags=["Internal matching"])
    async def match_exact(request: Request) -> Response:
        return await match_texts(request, "exact")

    @app.post("/v1/near-exact", tags=["Internal matching"])
    async def match_near_exact(request: Request) -> Response:
        return await match_texts(request, "near-exact")

    @app.post("/v1/word-ranges", tags=["Internal matching"])
    async def word_ranges(request: Request) -> Response:
        return await match_texts(request, "word-ranges")

    @app.post("/v1/embeddings", tags=["Internal matching"])
    async def embeddings(request: Request) -> Response:
        def run_embeddings(_media: str, data: bytes) -> Response:
            if embedding_directory is None:
                return error_response(request, 503)
            result = run_worker("textora_analysis.embedding_worker", data, str(embedding_directory))
            if result is None or result.get("status") == "unavailable":
                return error_response(request, 503)
            if result.get("status") == "invalid":
                return error_response(request, 422)
            if result.get("status") == "limit":
                return error_response(request, 413)
            return JSONResponse(result)

        return await analyze(request, {"application/json"}, MAX_EMBED_BODY, run_embeddings)

    @app.post("/v1/ai-assessment", tags=["Internal experimental assessment"])
    async def ai_assessment(request: Request) -> Response:
        def run_assessment(_media: str, data: bytes) -> Response:
            if assessment_directory is None:
                return error_response(request, 503)
            result = run_worker(
                "textora_analysis.assessment_worker", data, str(assessment_directory)
            )
            if result is None or result.get("status") == "unavailable":
                return error_response(request, 503)
            if result.get("status") == "invalid":
                return error_response(request, 422)
            if result.get("status") == "limit":
                return error_response(request, 413)
            return JSONResponse(result)

        return await analyze(request, {"application/json"}, MAX_ASSESSMENT_BODY, run_assessment)

    return app
