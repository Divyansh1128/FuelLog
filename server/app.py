"""FuelLog — calorie & protein tracker with an AI diet coach.

User data (profile, meals, weight) lives in the browser's localStorage, so the free
Render instance can restart without losing anything. The server only serves the app
and proxies AI calls so the Anthropic API key never reaches the browser.
"""
from __future__ import annotations

import logging
import os
import re
from pathlib import Path
from typing import List, Literal, Optional

import anthropic
from fastapi import FastAPI, HTTPException
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

from .foods import as_dicts

log = logging.getLogger("fuellog")
MODEL = os.environ.get("FUELLOG_MODEL", "claude-opus-5-5")
WEB_DIR = Path(__file__).resolve().parent.parent / "web"

_client: Optional[anthropic.Anthropic] = None


def ai_enabled() -> bool:
    return bool(os.environ.get("ANTHROPIC_API_KEY"))


def client() -> anthropic.Anthropic:
    global _client
    if _client is None:
        _client = anthropic.Anthropic(timeout=90.0)
    return _client


app = FastAPI(title="FuelLog")

# ---------------------------------------------------------------- schemas


class Profile(BaseModel):
    name: str = ""
    age: int = 25
    sex: Literal["male", "female"] = "male"
    height_cm: float = 170
    weight_kg: float = 70
    goal: str = "maintain"
    activity: str = "moderate"
    diet: str = "nonveg"
    allergies: str = ""
    notes: str = ""


class Targets(BaseModel):
    kcal: float
    protein: float
    carbs: float
    fat: float


class LoggedItem(BaseModel):
    name: str
    kcal: float
    protein: float
    carbs: float = 0
    fat: float = 0
    time: str = ""
    meal: str = ""


class FoodItem(BaseModel):
    name: str = Field(description="Food name with the amount, e.g. '2 rotis'")
    quantity: str = Field(description="Amount eaten, e.g. '2 medium', '150 g'")
    kcal: float
    protein: float = Field(description="grams")
    carbs: float = Field(description="grams")
    fat: float = Field(description="grams")


class ParsedMeal(BaseModel):
    items: List[FoodItem]
    note: str = Field(description="One short sentence on assumptions made, or empty")


class MealIdea(BaseModel):
    when: str = Field(description="Time or slot, e.g. '5 pm snack' or 'Dinner (~8:30 pm)'")
    title: str
    foods: str = Field(description="Exact foods with quantities")
    kcal: float
    protein: float
    carbs: float
    fat: float


class DayPlan(BaseModel):
    summary: str = Field(description="2-3 sentences on where the day stands")
    meals: List[MealIdea]
    tips: List[str] = Field(description="Up to 3 short, specific tips")


class ParseRequest(BaseModel):
    text: str
    profile: Optional[Profile] = None


class SuggestRequest(BaseModel):
    profile: Profile
    targets: Targets
    eaten: List[LoggedItem]
    now: str  # local time "HH:MM"
    bedtime: str = "23:00"


class ChatTurn(BaseModel):
    role: Literal["user", "assistant"]
    content: str


class ChatRequest(BaseModel):
    profile: Profile
    targets: Targets
    eaten: List[LoggedItem]
    now: str
    history: List[ChatTurn]


# ---------------------------------------------------------------- AI helpers

SYSTEM = (
    "You are FuelLog's nutrition coach: a practical sports nutritionist who knows "
    "Indian home food, hostel/mess food and common gym foods well. Use realistic Indian "
    "portion sizes (katori, roti, plate) unless the user gives grams. Respect the user's "
    "diet type and allergies strictly. Be concise and concrete: name foods and amounts, "
    "not general advice. You are not a doctor; for medical conditions, suggest seeing one."
)


def profile_text(p: Profile) -> str:
    return (
        f"Name: {p.name}; age {p.age}; {p.sex}; {p.height_cm} cm; {p.weight_kg} kg; "
        f"goal: {p.goal}; activity: {p.activity}; diet: {p.diet}; "
        f"allergies/avoid: {p.allergies or 'none'}; notes: {p.notes or 'none'}"
    )


def day_text(t: Targets, eaten: List[LoggedItem], now: str) -> str:
    tot = {k: sum(getattr(i, k) for i in eaten) for k in ("kcal", "protein", "carbs", "fat")}
    lines = [f"- {i.time or '?'} {i.name}: {i.kcal:.0f} kcal, {i.protein:.0f}P/{i.carbs:.0f}C/{i.fat:.0f}F"
             for i in eaten] or ["- nothing logged yet"]
    rem = {k: getattr(t, k) - tot[k] for k in tot}
    return (
        f"Current local time: {now}\n"
        f"Daily targets: {t.kcal:.0f} kcal, {t.protein:.0f} g protein, {t.carbs:.0f} g carbs, {t.fat:.0f} g fat\n"
        f"Eaten so far:\n" + "\n".join(lines) + "\n"
        f"Totals: {tot['kcal']:.0f} kcal, {tot['protein']:.0f} P, {tot['carbs']:.0f} C, {tot['fat']:.0f} F\n"
        f"Remaining: {rem['kcal']:.0f} kcal, {rem['protein']:.0f} g protein, {rem['carbs']:.0f} g carbs, {rem['fat']:.0f} g fat"
    )


def ai_parse(output_model, prompt: str, effort: str = "low"):
    """Structured-output call. Server-side fallbacks re-run a declined request on
    another model automatically."""
    resp = client().beta.messages.parse(
        model=MODEL,
        max_tokens=8000,
        system=SYSTEM,
        betas=["server-side-fallback-2026-07-01"],
        fallbacks="default",
        output_config={"effort": effort},
        messages=[{"role": "user", "content": prompt}],
        output_format=output_model,
    )
    if resp.stop_reason == "refusal" or resp.parsed_output is None:
        raise HTTPException(502, "The AI couldn't answer that one. Try rephrasing.")
    return resp.parsed_output


def ai_error(e: Exception) -> HTTPException:
    if isinstance(e, HTTPException):
        return e
    if isinstance(e, anthropic.AuthenticationError):
        return HTTPException(503, "AI key is invalid. Check ANTHROPIC_API_KEY on the server.")
    if isinstance(e, anthropic.RateLimitError):
        return HTTPException(429, "AI is rate limited right now. Try again in a minute.")
    if isinstance(e, anthropic.APIStatusError):
        log.warning("Anthropic error %s: %s", e.status_code, e.message)
        return HTTPException(502, f"AI error ({e.status_code}). Try again.")
    if isinstance(e, anthropic.APIConnectionError):
        return HTTPException(502, "Couldn't reach the AI service. Try again.")
    log.exception("unexpected AI failure")
    return HTTPException(500, "Something went wrong with the AI request.")


# ---------------------------------------------------------------- offline fallbacks

_FOODS = as_dicts()
_NUM = {"a": 1, "an": 1, "one": 1, "two": 2, "three": 3, "four": 4, "five": 5, "half": 0.5}


def _words(t: str) -> set:
    return {w.rstrip("s") for w in re.findall(r"[a-z]+", t.lower()) if len(w) > 2}


def offline_parse(text: str) -> ParsedMeal:
    items, missed = [], []
    for chunk in re.split(r",|\band\b|\+|\n|;", text.lower()):
        chunk = chunk.strip()
        if not chunk:
            continue
        qty = 1.0
        m = re.match(r"^(\d+(?:\.\d+)?|a|an|one|two|three|four|five|half)\s+(.*)", chunk)
        if m:
            qty = float(_NUM.get(m.group(1), m.group(1)))
            chunk = m.group(2)
        best, score = None, 0
        words = _words(chunk)
        for f in _FOODS:
            fw = _words(f["name"])
            s = len(words & fw)
            if s > score:
                best, score = f, s
        if best:
            items.append(FoodItem(name=best["name"], quantity=f"{qty:g} × {best['serving']}",
                                  kcal=best["kcal"] * qty, protein=best["protein"] * qty,
                                  carbs=best["carbs"] * qty, fat=best["fat"] * qty))
        else:
            missed.append(chunk)
    note = "Matched against the built-in food list (AI is off)."
    if missed:
        note += " Not recognised: " + ", ".join(missed) + " — add these manually."
    return ParsedMeal(items=items, note=note)


def offline_suggest(r: SuggestRequest) -> DayPlan:
    tot = {k: sum(getattr(i, k) for i in r.eaten) for k in ("kcal", "protein")}
    kcal_left = max(0, r.targets.kcal - tot["kcal"])
    prot_left = max(0, r.targets.protein - tot["protein"])
    diet = r.profile.diet
    ok = lambda f: (diet == "nonveg") or (diet == "egg" and "nonveg" not in f["tags"]) or \
        (diet == "veg" and not ({"nonveg", "egg"} & set(f["tags"]))) or \
        (diet == "vegan" and "vegan" in f["tags"])
    proteins = sorted([f for f in _FOODS if "protein" in f["tags"] and ok(f) and f["protein"] >= 10],
                      key=lambda f: -f["protein"] / max(f["kcal"], 1))
    meals = []
    budget_k, budget_p = kcal_left, prot_left
    for f in proteins:
        if budget_p <= 5 or len(meals) >= 3:
            break
        if f["kcal"] <= budget_k:
            meals.append(MealIdea(when="Next meal" if not meals else "Later", title=f["name"],
                                  foods=f"{f['name']} — {f['serving']}", kcal=f["kcal"],
                                  protein=f["protein"], carbs=f["carbs"], fat=f["fat"]))
            budget_k -= f["kcal"]
            budget_p -= f["protein"]
    if budget_k > 250:
        carbs = [f for f in _FOODS if "carb" in f["tags"] and ok(f)]
        c = carbs[0]
        n = max(1, min(3, int(budget_k // c["kcal"])))
        meals.append(MealIdea(when="With dinner", title="Fill remaining calories",
                              foods=f"{n} × {c['name']} ({c['serving']})", kcal=c["kcal"] * n,
                              protein=c["protein"] * n, carbs=c["carbs"] * n, fat=c["fat"] * n))
    return DayPlan(
        summary=f"You have about {kcal_left:.0f} kcal and {prot_left:.0f} g protein left today. "
                "These are simple picks from the built-in list (AI is off).",
        meals=meals,
        tips=["Prioritise protein first, then fill calories with carbs.",
              "Set ANTHROPIC_API_KEY on the server for personalised AI plans."],
    )


# ---------------------------------------------------------------- routes


@app.get("/api/health")
def health():
    return {"ok": True}


@app.get("/api/config")
def config():
    return {"ai": ai_enabled(), "model": MODEL if ai_enabled() else None}


@app.get("/api/foods")
def foods():
    return _FOODS


@app.post("/api/parse-meal", response_model=ParsedMeal)
def parse_meal(r: ParseRequest):
    text = r.text.strip()[:1000]
    if not text:
        raise HTTPException(400, "Describe what you ate.")
    if not ai_enabled():
        return offline_parse(text)
    prompt = (
        "Estimate the nutrition of this meal. Split it into separate food items and give "
        "kcal, protein, carbs and fat for the amount actually eaten. If no amount is given, "
        "assume one typical Indian serving.\n"
        + (f"User profile: {profile_text(r.profile)}\n" if r.profile else "")
        + f"Meal: {text}"
    )
    try:
        return ai_parse(ParsedMeal, prompt, effort="low")
    except Exception as e:  # noqa: BLE001
        raise ai_error(e)


@app.post("/api/suggest", response_model=DayPlan)
def suggest(r: SuggestRequest):
    if not ai_enabled():
        return offline_suggest(r)
    prompt = (
        f"User profile: {profile_text(r.profile)}\n{day_text(r.targets, r.eaten, r.now)}\n"
        f"They usually sleep around {r.bedtime}.\n\n"
        "Plan the REST of today so they finish close to their targets — protein matters most, "
        "then calories. Only plan meals between now and bedtime (1-4 meals depending on time "
        "left). Use foods that fit their diet and are easy to get in India. If they've already "
        "gone over, say so plainly and suggest how to keep the rest of the day light. "
        "Make the meal macros add up to roughly what is remaining."
    )
    try:
        return ai_parse(DayPlan, prompt, effort="medium")
    except Exception as e:  # noqa: BLE001
        raise ai_error(e)


@app.post("/api/chat")
def chat(r: ChatRequest):
    if not ai_enabled():
        return {"reply": "The AI coach is off because the server has no ANTHROPIC_API_KEY. "
                         "Tracking and quick-add still work."}
    history = [t for t in r.history if t.content.strip()][-20:]
    if not history or history[-1].role != "user":
        raise HTTPException(400, "Send a message first.")
    context = (f"Context for this conversation — user profile: {profile_text(r.profile)}\n"
               f"{day_text(r.targets, r.eaten, r.now)}")
    msgs = [{"role": "user", "content": context}, {"role": "assistant", "content": "Got it."}]
    msgs += [{"role": t.role, "content": t.content[:4000]} for t in history]
    try:
        resp = client().beta.messages.create(
            model=MODEL,
            max_tokens=4000,
            system=SYSTEM + " Keep replies under 150 words unless asked for detail. Plain text, short bullet lists are fine.",
            betas=["server-side-fallback-2026-07-01"],
            fallbacks="default",
            output_config={"effort": "low"},
            messages=msgs,
        )
    except Exception as e:  # noqa: BLE001
        raise ai_error(e)
    if resp.stop_reason == "refusal":
        return {"reply": "I can't help with that one — ask me something about your diet or training."}
    text = "".join(b.text for b in resp.content if b.type == "text").strip()
    return {"reply": text or "(no reply)"}


app.mount("/static", StaticFiles(directory=WEB_DIR), name="static")


@app.get("/")
def index():
    return FileResponse(WEB_DIR / "index.html")
