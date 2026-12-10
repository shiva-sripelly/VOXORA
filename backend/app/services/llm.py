"""LLM provider abstraction with Google Gemini (primary), OpenAI, and Anthropic adapters."""
from __future__ import annotations

import json
import time
from dataclasses import dataclass, field
from typing import Any, Callable, Protocol

import httpx

from ..config import Settings, settings

try:
    from google import genai
    from google.genai import errors as genai_errors
    from google.genai import types as genai_types
except ImportError:  # pragma: no cover - verified installed via requirements.txt
    genai = None  # type: ignore
    genai_errors = None  # type: ignore
    genai_types = None  # type: ignore


class LLMError(Exception):
    pass


class LLMUnavailableError(LLMError):
    pass


class LLMTimeoutError(LLMError):
    pass


class LLMRateLimitError(LLMError):
    pass


class LLMInvalidResponseError(LLMError):
    pass


@dataclass
class ToolCall:
    id: str
    name: str
    arguments: dict[str, Any] = field(default_factory=dict)


@dataclass
class LLMResponse:
    content: str | None
    tool_calls: list[ToolCall] = field(default_factory=list)
    provider: str = ""
    model: str = ""
    provider_content: Any = field(default=None, repr=False)


class LLMProvider(Protocol):
    provider_name: str
    model_name: str

    def complete(
        self,
        messages: list[dict[str, Any]],
        tools: list[dict[str, Any]],
        *,
        temperature: float,
        max_output_tokens: int,
        timeout_seconds: float,
        max_retries: int = 0,
    ) -> LLMResponse: ...


def _is_retryable(exc: LLMError) -> bool:
    if isinstance(exc, (LLMTimeoutError, LLMRateLimitError)):
        return True
    if isinstance(exc, LLMUnavailableError):
        msg = str(exc).lower()
        return "not configured" not in msg and "authentication failed" not in msg
    return False


def _run_with_retries(fn: Callable[[], LLMResponse], max_retries: int) -> LLMResponse:
    attempts = max(0, min(max_retries, 5)) + 1
    last_exc: LLMError | None = None
    for idx in range(attempts):
        try:
            return fn()
        except LLMError as exc:
            last_exc = exc
            if idx == attempts - 1 or not _is_retryable(exc):
                raise
            time.sleep(min(1.0, 0.25 * (2**idx)))
    assert last_exc is not None
    raise last_exc


def _map_http_status(status: int, detail: str, provider: str) -> LLMError:
    if status == 429:
        return LLMRateLimitError(f"{provider} rate limit exceeded")
    if status in (401, 403):
        return LLMUnavailableError(f"{provider} authentication failed ({status})")
    if status >= 500:
        return LLMUnavailableError(f"{provider} upstream unavailable ({status})")
    return LLMInvalidResponseError(f"{provider} rejected request ({status}): {detail[:200]}")


class GeminiProvider:
    """Google Gemini provider powered by the official google-genai SDK."""

    provider_name = "gemini"

    def __init__(
        self,
        api_key: str,
        model: str = "gemini-2.5-flash",
        client_factory: Callable[..., Any] | None = None,
    ):
        self.api_key = (api_key or "").strip()
        self.model_name = (model or "gemini-2.5-flash").strip()
        self._client_factory = client_factory

    def _build_client(self, timeout_seconds: float):
        if self._client_factory is not None:
            return self._client_factory(api_key=self.api_key, timeout_seconds=timeout_seconds)
        if genai is None or genai_types is None:  # pragma: no cover
            raise LLMUnavailableError("google-genai SDK is not installed")
        timeout_ms = max(1000, int(timeout_seconds * 1000))
        return genai.Client(
            api_key=self.api_key,
            http_options=genai_types.HttpOptions(
                timeout=timeout_ms, retry_options=genai_types.HttpRetryOptions(attempts=1),
            ),
        )

    def _to_gemini_inputs(
        self,
        messages: list[dict[str, Any]],
        tools: list[dict[str, Any]],
    ) -> tuple[str | None, list[Any], list[Any]]:
        if genai_types is None:  # pragma: no cover
            raise LLMUnavailableError("google-genai SDK is not installed")

        system_parts: list[str] = []
        contents: list[Any] = []
        pending_tool_parts: list[Any] = []
        tc_id_to_name: dict[str, str] = {}

        def _flush_tool_parts():
            if pending_tool_parts:
                contents.append(genai_types.Content(role="user", parts=list(pending_tool_parts)))
                pending_tool_parts.clear()

        for m in messages:
            role = m.get("role")
            if role == "system":
                _flush_tool_parts()
                if m.get("content"):
                    system_parts.append(str(m["content"]))
            elif role == "assistant":
                _flush_tool_parts()
                if isinstance(m.get("provider_content"), genai_types.Content):
                    contents.append(m["provider_content"])
                    continue
                parts = []
                if m.get("content"):
                    parts.append(genai_types.Part.from_text(text=str(m["content"])))
                for tc in m.get("tool_calls") or []:
                    fn = tc.get("function", {})
                    name = str(fn.get("name", ""))
                    if tc.get("id") and name:
                        tc_id_to_name[str(tc["id"])] = name
                    raw_args = fn.get("arguments", "{}")
                    args = json.loads(raw_args) if isinstance(raw_args, str) else raw_args
                    if not isinstance(args, dict):
                        args = {}
                    parts.append(genai_types.Part.from_function_call(name=name, args=args))
                if parts:
                    contents.append(genai_types.Content(role="model", parts=parts))
            elif role == "tool":
                fn_name = str(m.get("name") or tc_id_to_name.get(str(m.get("tool_call_id", "")), ""))
                raw_content = m.get("content", "{}")
                try:
                    parsed = json.loads(raw_content) if isinstance(raw_content, str) else raw_content
                except Exception:
                    parsed = {"result": str(raw_content)}
                if not isinstance(parsed, dict):
                    parsed = {"result": parsed}
                pending_tool_parts.append(genai_types.Part.from_function_response(name=fn_name, response=parsed))
            else:
                _flush_tool_parts()
                contents.append(genai_types.Content(role="user", parts=[genai_types.Part.from_text(text=str(m.get("content", "")))]))

        _flush_tool_parts()

        declarations = [
            genai_types.FunctionDeclaration(
                name=t["function"]["name"],
                description=t["function"].get("description", ""),
                parameters_json_schema=t["function"].get("parameters", {"type": "object", "properties": {}}),
            )
            for t in tools
        ]
        gemini_tools = [genai_types.Tool(function_declarations=declarations)] if declarations else []
        system_instruction = "\n\n".join(system_parts) if system_parts else None
        return system_instruction, contents, gemini_tools

    def _invoke_once(
        self,
        messages: list[dict[str, Any]],
        tools: list[dict[str, Any]],
        *,
        temperature: float,
        max_output_tokens: int,
        timeout_seconds: float,
    ) -> LLMResponse:
        client = self._build_client(timeout_seconds)
        system_instruction, contents, gemini_tools = self._to_gemini_inputs(messages, tools)

        config_kwargs: dict[str, Any] = {
            "temperature": temperature,
            "max_output_tokens": max_output_tokens,
            "automatic_function_calling": genai_types.AutomaticFunctionCallingConfig(disable=True),
        }
        if system_instruction:
            config_kwargs["system_instruction"] = system_instruction
        if gemini_tools:
            config_kwargs["tools"] = gemini_tools

        config = genai_types.GenerateContentConfig(**config_kwargs)

        try:
            resp = client.models.generate_content(
                model=self.model_name,
                contents=contents,
                config=config,
            )
        except Exception as exc:
            if isinstance(exc, LLMError):
                raise
            if isinstance(exc, (TimeoutError, httpx.TimeoutException)) or "timeout" in type(exc).__name__.lower():
                raise LLMTimeoutError("Gemini request timed out") from exc
            if genai_errors is not None and isinstance(exc, genai_errors.APIError):
                code = int(getattr(exc, "code", 0) or 0)
                raise _map_http_status(code, str(getattr(exc, "message", "") or ""), "gemini") from exc
            raise LLMUnavailableError(f"Gemini request failed: {type(exc).__name__}") from exc

        candidates = getattr(resp, "candidates", None) or []
        if not candidates:
            raise LLMInvalidResponseError("Gemini returned no candidates")
        content_obj = getattr(candidates[0], "content", None)
        parts = getattr(content_obj, "parts", None) or []
        if not parts:
            raise LLMInvalidResponseError("Gemini candidate returned no parts")

        text_chunks: list[str] = []
        parsed_calls: list[ToolCall] = []
        for idx, part in enumerate(parts):
            fc = getattr(part, "function_call", None)
            if fc is not None:
                name = str(getattr(fc, "name", "") or "").strip()
                if not name:
                    raise LLMInvalidResponseError("Gemini function_call missing name")
                raw_args = getattr(fc, "args", None)
                if raw_args is None:
                    args: dict[str, Any] = {}
                elif isinstance(raw_args, dict):
                    args = dict(raw_args)
                else:
                    try:
                        args = dict(raw_args)
                    except Exception as exc:
                        raise LLMInvalidResponseError("Gemini function_call args must be a mapping") from exc
                fc_id = str(getattr(fc, "id", None) or f"{name}_{idx}")
                parsed_calls.append(ToolCall(id=fc_id, name=name, arguments=args))
                continue

            if getattr(part, "thought", False):
                continue
            pt_text = getattr(part, "text", None)
            if pt_text is not None:
                if not isinstance(pt_text, str):
                    raise LLMInvalidResponseError("Gemini part text must be a string")
                if pt_text.strip():
                    text_chunks.append(pt_text)

        text_out = "\n".join(text_chunks).strip() or None
        if text_out is None and not parsed_calls:
            raise LLMInvalidResponseError("Gemini returned neither text nor function calls")

        return LLMResponse(content=text_out, tool_calls=parsed_calls, provider=self.provider_name,
                           model=self.model_name, provider_content=content_obj)

    def complete(
        self,
        messages: list[dict[str, Any]],
        tools: list[dict[str, Any]],
        *,
        temperature: float,
        max_output_tokens: int,
        timeout_seconds: float,
        max_retries: int = 0,
    ) -> LLMResponse:
        if not self.api_key:
            raise LLMUnavailableError("GEMINI_API_KEY is not configured")
        return _run_with_retries(
            lambda: self._invoke_once(
                messages,
                tools,
                temperature=temperature,
                max_output_tokens=max_output_tokens,
                timeout_seconds=timeout_seconds,
            ),
            max_retries=max_retries,
        )


class OpenAIProvider:
    provider_name = "openai"

    def __init__(
        self,
        api_key: str,
        model: str = "gpt-4o-mini",
        base_url: str = "https://api.openai.com/v1",
    ):
        self.api_key = (api_key or "").strip()
        self.model_name = (model or "gpt-4o-mini").strip()
        self.base_url = (base_url or "https://api.openai.com/v1").rstrip("/")

    def _invoke_once(
        self,
        messages: list[dict[str, Any]],
        tools: list[dict[str, Any]],
        *,
        temperature: float,
        max_output_tokens: int,
        timeout_seconds: float,
    ) -> LLMResponse:
        payload: dict[str, Any] = {
            "model": self.model_name,
            "messages": messages,
            "temperature": temperature,
            "max_tokens": max_output_tokens,
        }
        if tools:
            payload["tools"] = tools
            payload["tool_choice"] = "auto"

        try:
            resp = httpx.post(
                f"{self.base_url}/chat/completions",
                headers={
                    "Authorization": f"Bearer {self.api_key}",
                    "Content-Type": "application/json",
                },
                json=payload,
                timeout=timeout_seconds,
            )
        except httpx.TimeoutException as exc:
            raise LLMTimeoutError("OpenAI request timed out") from exc
        except httpx.RequestError as exc:
            raise LLMUnavailableError(f"OpenAI connection failed: {type(exc).__name__}") from exc

        if resp.status_code >= 400:
            raise _map_http_status(resp.status_code, resp.text, "openai")

        try:
            data = resp.json()
            choices = data["choices"]
            if not isinstance(choices, list) or not choices:
                raise ValueError("Empty choices")
            msg = choices[0]["message"]
            if not isinstance(msg, dict):
                raise ValueError("Invalid message object")
        except Exception as exc:
            raise LLMInvalidResponseError(f"Malformed OpenAI response: {exc}") from exc

        parsed_calls: list[ToolCall] = []
        raw_calls = msg.get("tool_calls") or []
        if not isinstance(raw_calls, list):
            raise LLMInvalidResponseError("Malformed tool_calls field")
        for tc in raw_calls:
            try:
                fn = tc["function"]
                name = str(fn["name"])
                raw_args = fn.get("arguments", "{}")
                args = json.loads(raw_args) if isinstance(raw_args, str) else raw_args
                if not isinstance(args, dict):
                    raise ValueError("Tool arguments must be a JSON object")
                parsed_calls.append(ToolCall(id=str(tc.get("id") or name), name=name, arguments=args))
            except Exception as exc:
                raise LLMInvalidResponseError(f"Malformed OpenAI tool call: {exc}") from exc

        content = msg.get("content")
        if content is not None and not isinstance(content, str):
            raise LLMInvalidResponseError("OpenAI message content must be a string")
        if content is None and not parsed_calls:
            raise LLMInvalidResponseError("OpenAI returned neither content nor tool calls")

        return LLMResponse(content=content, tool_calls=parsed_calls, provider=self.provider_name, model=self.model_name)

    def complete(
        self,
        messages: list[dict[str, Any]],
        tools: list[dict[str, Any]],
        *,
        temperature: float,
        max_output_tokens: int,
        timeout_seconds: float,
        max_retries: int = 0,
    ) -> LLMResponse:
        if not self.api_key:
            raise LLMUnavailableError("LLM API key is not configured")
        return _run_with_retries(
            lambda: self._invoke_once(
                messages,
                tools,
                temperature=temperature,
                max_output_tokens=max_output_tokens,
                timeout_seconds=timeout_seconds,
            ),
            max_retries=max_retries,
        )


class AnthropicProvider:
    provider_name = "anthropic"

    def __init__(
        self,
        api_key: str,
        model: str = "claude-3-5-haiku-latest",
        base_url: str = "https://api.anthropic.com",
    ):
        self.api_key = (api_key or "").strip()
        self.model_name = (model or "claude-3-5-haiku-latest").strip()
        self.base_url = (base_url or "https://api.anthropic.com").rstrip("/")

    def _invoke_once(
        self,
        messages: list[dict[str, Any]],
        tools: list[dict[str, Any]],
        *,
        temperature: float,
        max_output_tokens: int,
        timeout_seconds: float,
    ) -> LLMResponse:
        system_parts: list[str] = []
        anth_msgs: list[dict[str, Any]] = []
        for m in messages:
            role = m.get("role")
            if role == "system":
                if m.get("content"):
                    system_parts.append(str(m["content"]))
            elif role == "assistant" and m.get("tool_calls"):
                blocks = []
                if m.get("content"):
                    blocks.append({"type": "text", "text": str(m["content"])})
                for tc in m["tool_calls"]:
                    fn = tc.get("function", {})
                    raw_args = fn.get("arguments", "{}")
                    args = json.loads(raw_args) if isinstance(raw_args, str) else raw_args
                    blocks.append({"type": "tool_use", "id": tc["id"], "name": fn["name"], "input": args})
                anth_msgs.append({"role": "assistant", "content": blocks})
            elif role == "tool":
                anth_msgs.append(
                    {
                        "role": "user",
                        "content": [
                            {
                                "type": "tool_result",
                                "tool_use_id": m.get("tool_call_id", ""),
                                "content": str(m.get("content", "")),
                            }
                        ],
                    }
                )
            else:
                anth_msgs.append({"role": "assistant" if role == "assistant" else "user", "content": str(m.get("content", ""))})

        anth_tools = [
            {
                "name": t["function"]["name"],
                "description": t["function"].get("description", ""),
                "input_schema": t["function"].get("parameters", {"type": "object", "properties": {}}),
            }
            for t in tools
        ]

        payload: dict[str, Any] = {
            "model": self.model_name,
            "max_tokens": max_output_tokens,
            "temperature": temperature,
            "messages": anth_msgs,
        }
        if system_parts:
            payload["system"] = "\n\n".join(system_parts)
        if anth_tools:
            payload["tools"] = anth_tools

        try:
            resp = httpx.post(
                f"{self.base_url}/v1/messages",
                headers={
                    "x-api-key": self.api_key,
                    "anthropic-version": "2023-06-01",
                    "Content-Type": "application/json",
                },
                json=payload,
                timeout=timeout_seconds,
            )
        except httpx.TimeoutException as exc:
            raise LLMTimeoutError("Anthropic request timed out") from exc
        except httpx.RequestError as exc:
            raise LLMUnavailableError(f"Anthropic connection failed: {type(exc).__name__}") from exc

        if resp.status_code >= 400:
            raise _map_http_status(resp.status_code, resp.text, "anthropic")

        try:
            data = resp.json()
            blocks = data["content"]
            if not isinstance(blocks, list):
                raise ValueError("Invalid content blocks")
        except Exception as exc:
            raise LLMInvalidResponseError(f"Malformed Anthropic response: {exc}") from exc

        text_chunks: list[str] = []
        parsed_calls: list[ToolCall] = []
        for blk in blocks:
            if not isinstance(blk, dict):
                raise LLMInvalidResponseError("Malformed Anthropic content block")
            btype = blk.get("type")
            if btype == "text":
                text_chunks.append(str(blk.get("text", "")))
            elif btype == "tool_use":
                args = blk.get("input")
                if not isinstance(args, dict):
                    raise LLMInvalidResponseError("Anthropic tool_use input must be an object")
                parsed_calls.append(
                    ToolCall(
                        id=str(blk.get("id") or blk.get("name")),
                        name=str(blk.get("name")),
                        arguments=args,
                    )
                )

        content = "\n".join(c for c in text_chunks if c).strip() or None
        if content is None and not parsed_calls:
            raise LLMInvalidResponseError("Anthropic returned neither text nor tool_use blocks")

        return LLMResponse(content=content, tool_calls=parsed_calls, provider=self.provider_name, model=self.model_name)

    def complete(
        self,
        messages: list[dict[str, Any]],
        tools: list[dict[str, Any]],
        *,
        temperature: float,
        max_output_tokens: int,
        timeout_seconds: float,
        max_retries: int = 0,
    ) -> LLMResponse:
        if not self.api_key:
            raise LLMUnavailableError("LLM API key is not configured")
        return _run_with_retries(
            lambda: self._invoke_once(
                messages,
                tools,
                temperature=temperature,
                max_output_tokens=max_output_tokens,
                timeout_seconds=timeout_seconds,
            ),
            max_retries=max_retries,
        )


def build_llm_provider(cfg: Settings | None = None) -> LLMProvider:
    s = cfg or settings
    provider = (s.llm_provider or "gemini").strip().lower()
    if provider == "gemini":
        api_key = (s.llm_api_key or s.gemini_api_key or "").strip()
        model = (s.llm_model or s.gemini_model or "gemini-2.5-flash").strip()
        return GeminiProvider(api_key=api_key, model=model)
    if provider == "openai":
        api_key = (s.llm_api_key or s.openai_api_key or "").strip()
        model = (s.llm_model or s.openai_model or "gpt-4o-mini").strip()
        base_url = (s.llm_base_url or "https://api.openai.com/v1").strip()
        return OpenAIProvider(api_key=api_key, model=model, base_url=base_url)
    if provider == "anthropic":
        api_key = (s.llm_api_key or "").strip()
        model = (s.llm_model or "claude-3-5-haiku-latest").strip()
        base_url = (s.llm_base_url or "https://api.anthropic.com").strip()
        return AnthropicProvider(api_key=api_key, model=model, base_url=base_url)
    raise LLMUnavailableError(f"Unsupported LLM provider: {provider}")
