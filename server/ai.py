"""AI providers. Gemini (free tier) is used when GEMINI_API_KEY is set; otherwise Claude
when ANTHROPIC_API_KEY is set; otherwise the app runs on its built-in food list."""
from __future__ import annotations

import logging
import os
from concurrent.futures import FIRST_COMPLETED, ThreadPoolExecutor, wait
from typing import List, Optional, Type, TypeVar

from fastapi import HTTPException
from pydantic import BaseModel, ValidationError

log = logging.getLogger("fuellog.ai")
T = TypeVar("T", bound=BaseModel)

GEMINI_MODEL = os.environ.get("GEMINI_MODEL", "gemini-3.8-flash")
# Other free-tier models to try when the first one is overloaded or unavailable.
GEMINI_BACKUPS = [m for m in ("gemini-3.6-flash", "gemini-3.5-flash-lite") if m != GEMINI_MODEL]
# Fastest free model, used for quick jobs like estimating a meal's macros.
GEMINI_FAST_MODEL = os.environ.get("GEMINI_FAST_MODEL", "gemini-3.5-flash-lite")
_RETRYABLE = {404, 429, 500, 503, 504}
CLAUDE_MODEL = os.environ.get("FUELLOG_MODEL", "claude-opus-5-5")


def provider() -> Optional[str]:
    if os.environ.get("GEMINI_API_KEY"):
        return "gemini"
    if os.environ.get("ANTHROPIC_API_KEY"):
        return "claude"
    return None


def model_name() -> Optional[str]:
    return {"gemini": GEMINI_MODEL, "claude": CLAUDE_MODEL}.get(provider() or "")


# ------------------------------------------------------------------ Gemini

_gemini = None


def _gemini_client():
    global _gemini
    if _gemini is None:
        from google import genai
        from google.genai import types
        # Our own loop retries across models, so stop the SDK from retrying one busy
        # model for minutes. 30 s per attempt keeps the worst case around 90 s.
        _gemini = genai.Client(
            api_key=os.environ["GEMINI_API_KEY"],
            http_options=types.HttpOptions(timeout=30_000, retry_options=types.HttpRetryOptions(attempts=1)),
        )
    return _gemini


def _call_model(model, contents, config):
    from google.genai import errors
    try:
        return _gemini_client().models.generate_content(model=model, contents=contents, config=config)
    except errors.APIError as e:
        # A model that doesn't accept our thinking setting: retry it once without.
        if getattr(e, "code", 0) == 400 and "think" in str(e).lower() and config.thinking_config:
            log.warning("Gemini %s rejected thinking_config; retrying without", model)
            return _gemini_client().models.generate_content(
                model=model, contents=contents,
                config=config.model_copy(update={"thinking_config": None}))
        raise


def _retryable(e: Exception) -> bool:
    from google.genai import errors
    if isinstance(e, errors.APIError):
        return (getattr(e, "code", 0) or 0) in _RETRYABLE
    return True  # timeouts / dropped connections


HEDGE_AFTER_S = 4.0
_pool = ThreadPoolExecutor(max_workers=8)


def _gemini_generate(contents, config, fast: bool = False):
    """generate_content with fallback across free models on overload/quota errors.

    With fast=True the request is "hedged": if the first model hasn't answered after
    HEDGE_AFTER_S seconds, the second model gets the same request and the first good
    answer wins. The free tier sometimes queues a request for 10-20 s; this hides that."""
    order = [GEMINI_MODEL, *GEMINI_BACKUPS]
    if fast:
        order = [GEMINI_FAST_MODEL] + [m for m in order if m != GEMINI_FAST_MODEL]
    last = None

    if fast and len(order) >= 2:
        pending = {_pool.submit(_call_model, order[0], contents, config): order[0]}
        done, _ = wait(pending, timeout=HEDGE_AFTER_S)
        if not done or next(iter(done)).exception() is not None:
            pending[_pool.submit(_call_model, order[1], contents, config)] = order[1]
        while pending:
            done, _ = wait(pending, return_when=FIRST_COMPLETED)
            for f in done:
                model = pending.pop(f)
                e = f.exception()
                if e is None:
                    return f.result()
                if not _retryable(e):
                    raise e
                log.warning("Gemini %s failed (%s), trying next model", model, type(e).__name__)
                last = e
        order = order[2:]

    for model in order:
        try:
            return _call_model(model, contents, config)
        except Exception as e:  # noqa: BLE001
            if not _retryable(e):
                raise
            log.warning("Gemini %s failed (%s), trying next model", model, type(e).__name__)
            last = e
    raise last


def _gemini_error(e: Exception) -> HTTPException:
    from google.genai import errors
    if isinstance(e, errors.APIError):
        code = getattr(e, "code", 0) or 0
        log.warning("Gemini error %s: %s", code, e)
        if code in (401, 403) or (code == 400 and "API key" in str(e)):
            return HTTPException(503, "Gemini key is invalid. Check GEMINI_API_KEY on the server.")
        if code == 429:
            return HTTPException(429, "Free Gemini limit reached for now. Wait a minute and try again.")
        msg = (getattr(e, "message", None) or str(e))[:160]
        return HTTPException(502, f"Gemini error {code}: {msg}")
    log.warning("Gemini unreachable: %r", e)
    return HTTPException(504, "Gemini is busy or slow right now. Try again in a minute.")


# ------------------------------------------------------------------ Claude

_claude = None


def _claude_client():
    global _claude
    if _claude is None:
        import anthropic
        _claude = anthropic.Anthropic(timeout=90.0)
    return _claude


def _claude_error(e: Exception) -> HTTPException:
    import anthropic
    if isinstance(e, anthropic.AuthenticationError):
        return HTTPException(503, "AI key is invalid. Check ANTHROPIC_API_KEY on the server.")
    if isinstance(e, anthropic.RateLimitError):
        return HTTPException(429, "AI is rate limited right now. Try again in a minute.")
    if isinstance(e, anthropic.APIStatusError):
        log.warning("Anthropic error %s: %s", e.status_code, e.message)
        return HTTPException(502, f"AI error ({e.status_code}). Try again.")
    if isinstance(e, anthropic.APIConnectionError):
        return HTTPException(502, "Couldn't reach the AI service. Try again.")
    log.exception("unexpected Claude failure")
    return HTTPException(500, "Something went wrong with the AI request.")


# ------------------------------------------------------------------ public API


def structured(system: str, prompt: str, schema: Type[T], effort: str = "low", fast: bool = False) -> T:
    """One request that must return JSON matching `schema`."""
    p = provider()
    try:
        if p == "gemini":
            from google.genai import types
            resp = _gemini_generate(
                prompt,
                types.GenerateContentConfig(
                    system_instruction=system,
                    response_mime_type="application/json",
                    response_json_schema=schema.model_json_schema(),
                    # Macro estimates don't need deep reasoning; minimal thinking is much faster.
                    thinking_config=types.ThinkingConfig(thinking_level="MINIMAL") if fast else None,
                ),
                fast=fast,
            )
            if not resp.text:
                raise HTTPException(502, "The AI returned nothing. Try rephrasing.")
            return schema.model_validate_json(resp.text)

        resp = _claude_client().beta.messages.parse(
            model=CLAUDE_MODEL,
            max_tokens=8000,
            system=system,
            betas=["server-side-fallback-2026-07-01"],
            fallbacks="default",
            output_config={"effort": effort},
            messages=[{"role": "user", "content": prompt}],
            output_format=schema,
        )
        if resp.stop_reason == "refusal" or resp.parsed_output is None:
            raise HTTPException(502, "The AI couldn't answer that one. Try rephrasing.")
        return resp.parsed_output
    except HTTPException:
        raise
    except ValidationError:
        log.warning("AI returned JSON that didn't match %s", schema.__name__)
        raise HTTPException(502, "The AI gave a malformed answer. Try again.")
    except Exception as e:  # noqa: BLE001
        raise (_gemini_error(e) if p == "gemini" else _claude_error(e))


def chat(system: str, messages: List[dict]) -> str:
    """messages: [{"role": "user"|"assistant", "content": str}, ...] ending with a user turn."""
    p = provider()
    try:
        if p == "gemini":
            from google.genai import types
            contents = [
                types.Content(role="model" if m["role"] == "assistant" else "user",
                              parts=[types.Part(text=m["content"])])
                for m in messages
            ]
            resp = _gemini_generate(contents, types.GenerateContentConfig(system_instruction=system))
            return (resp.text or "").strip()

        resp = _claude_client().beta.messages.create(
            model=CLAUDE_MODEL,
            max_tokens=4000,
            system=system,
            betas=["server-side-fallback-2026-07-01"],
            fallbacks="default",
            output_config={"effort": "low"},
            messages=messages,
        )
        if resp.stop_reason == "refusal":
            return "I can't help with that one — ask me something about your diet or training."
        return "".join(b.text for b in resp.content if b.type == "text").strip()
    except HTTPException:
        raise
    except Exception as e:  # noqa: BLE001
        raise (_gemini_error(e) if p == "gemini" else _claude_error(e))
