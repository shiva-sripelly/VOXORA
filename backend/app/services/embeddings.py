"""Validated text embeddings for tenant-scoped retrieval."""
from __future__ import annotations

import math
import time
from dataclasses import dataclass
from typing import Protocol, Sequence

import httpx

from ..config import Settings, settings

GEMINI_EMBEDDING_ENDPOINT = "https://generativelanguage.googleapis.com/v1beta/models"
GEMINI_TEXT_MODELS = {"gemini-embedding-001", "gemini-embedding-2"}
GEMINI_DIMENSIONS = {768, 1536, 3072}
MAX_DOCUMENT_CHUNK_BYTES = 1800


class EmbeddingError(Exception):
    """Safe to show as a generic provider availability error."""


class EmbeddingInputError(ValueError):
    pass


@dataclass(frozen=True)
class EmbeddingProfile:
    provider: str
    model: str
    dimensions: int


class EmbeddingProvider(Protocol):
    profile: EmbeddingProfile

    def embed_documents(self, texts: Sequence[str], *, title: str) -> list[list[float]]: ...

    def embed_query(self, text: str) -> list[float]: ...


def embedding_profile(config: Settings = settings) -> EmbeddingProfile:
    provider = config.embedding_provider.strip().lower()
    model = config.embedding_model.strip().removeprefix("models/")
    if provider != "gemini" or model not in GEMINI_TEXT_MODELS:
        raise RuntimeError("Unsupported embedding provider or model")
    if config.embedding_dimensions not in GEMINI_DIMENSIONS:
        raise RuntimeError("EMBEDDING_DIMENSIONS must be 768, 1536, or 3072 for this provider")
    return EmbeddingProfile(provider, model, config.embedding_dimensions)


def normalize_vector(values: object, dimensions: int) -> list[float]:
    if not isinstance(values, list) or len(values) != dimensions:
        raise EmbeddingError("Embedding dimension mismatch")
    if any(type(value) not in (float, int) for value in values):
        raise EmbeddingError("Invalid embedding vector")
    try:
        vector = [float(value) for value in values]
        norm = math.hypot(*vector)
    except (ValueError, OverflowError):
        raise EmbeddingError("Invalid embedding vector") from None
    if not math.isfinite(norm) or not norm:
        raise EmbeddingError("Invalid embedding vector")
    return [value / norm for value in vector]


class GeminiEmbeddingProvider:
    def __init__(self, config: Settings, *, transport: httpx.BaseTransport | None = None):
        self.profile = embedding_profile(config)
        self.api_key = config.embedding_api_key.strip() or config.gemini_api_key.strip()
        self.timeout = config.embedding_timeout_seconds
        self.retries = config.embedding_max_retries
        self.batch_size = config.embedding_batch_size
        self.transport = transport
        if not self.api_key:
            raise EmbeddingError("Embedding provider is not configured")

    def _request(self, text: str, title: str, *, query: bool) -> dict:
        if self.profile.model == "gemini-embedding-2":
            prefix = "task: search result | query: " if query else f"title: {title or 'none'} | text: "
            text = prefix + text
        request = {
            "model": "models/" + self.profile.model,
            "content": {"parts": [{"text": text}]},
            "outputDimensionality": self.profile.dimensions,
        }
        if self.profile.model == "gemini-embedding-001":
            request["taskType"] = "RETRIEVAL_QUERY" if query else "RETRIEVAL_DOCUMENT"
            if title and not query:
                request["title"] = title
        return request

    def _batch(self, client: httpx.Client, requests: list[dict]) -> list[list[float]]:
        url = f"{GEMINI_EMBEDDING_ENDPOINT}/{self.profile.model}:batchEmbedContents"
        for attempt in range(self.retries + 1):
            delay = min(2.0, 0.25 * 2 ** attempt)
            try:
                response = client.post(url, json={"requests": requests})
            except httpx.RequestError:
                if attempt == self.retries:
                    raise EmbeddingError("Embedding provider is unavailable") from None
            else:
                if response.status_code == 200:
                    try:
                        data = response.json()["embeddings"]
                        if not isinstance(data, list) or len(data) != len(requests):
                            raise ValueError()
                        return [normalize_vector(item["values"], self.profile.dimensions) for item in data]
                    except (ValueError, KeyError, TypeError):
                        raise EmbeddingError("Invalid embedding provider response") from None
                status = response.status_code
                if status != 429 and status < 500:
                    raise EmbeddingError("Embedding provider rejected the request")
                if attempt == self.retries:
                    raise EmbeddingError("Embedding provider rate limited the request" if status == 429 else "Embedding provider is unavailable")
                retry_after = response.headers.get("Retry-After", "").strip()
                if retry_after.isdecimal() and len(retry_after) < 8:
                    seconds = int(retry_after)
                    if seconds > 5:
                        raise EmbeddingError("Embedding provider asked to retry later")
                    delay = max(delay, seconds)
                elif retry_after:
                    raise EmbeddingError("Embedding provider asked to retry later")
            time.sleep(delay)
        raise AssertionError("Unreachable embedding retry path")

    def _embed(self, texts: Sequence[str], *, title: str = "", query: bool = False) -> list[list[float]]:
        if any(not text.strip() or len(text.encode("utf-8")) > MAX_DOCUMENT_CHUNK_BYTES for text in texts):
            raise EmbeddingInputError("Embedding input is blank or too large; shorten it or re-upload the document")
        out: list[list[float]] = []
        with httpx.Client(timeout=self.timeout, headers={"x-goog-api-key": self.api_key}, transport=self.transport) as client:
            for offset in range(0, len(texts), self.batch_size):
                batch = texts[offset:offset + self.batch_size]
                out.extend(self._batch(client, [self._request(text, title, query=query) for text in batch]))
        return out

    def embed_documents(self, texts: Sequence[str], *, title: str) -> list[list[float]]:
        return self._embed(texts, title=title)

    def embed_query(self, text: str) -> list[float]:
        return self._embed([text], query=True)[0]


def build_embedding_provider(config: Settings = settings) -> EmbeddingProvider:
    return GeminiEmbeddingProvider(config)
