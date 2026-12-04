# FuelLog

A personal calorie and protein tracker with an AI diet coach.

- **Onboarding:** name, age, sex, height, weight, goal (cut / recomp / maintain / lean bulk / bulk), activity, diet type, allergies, wake/bed time. It works out your BMR, maintenance calories and daily calorie/protein/carb/fat targets (Mifflin-St Jeor; 1.6–2.2 g protein per kg depending on goal).
- **Log meals in plain words:** "3 rotis, dal and 2 eggs at 1pm". The AI estimates the macros for each item and you can edit them before saving. Quick add (built-in Indian and gym food list) and manual entry work too.
- **Plan my day:** looks at what you've eaten and the time, then suggests specific meals for the rest of the day to hit your protein and calorie targets.
- **AI coach chat** that knows your profile and today's log.
- **Progress:** 14-day calorie/protein chart, streak, weight trend with cut/bulk pace hints.
- Data is stored in your browser (localStorage). Use Profile → Export to back it up.

## Run locally

```bash
python3 -m venv .venv && .venv/bin/pip install -r requirements.txt
export GEMINI_API_KEY=...      # free from aistudio.google.com; without a key the app uses the built-in food list
.venv/bin/uvicorn server.app:app --reload --port 8000
```

Open http://localhost:8000

## Deploy on Render

1. Push this folder to a GitHub repo.
2. On Render: **New → Blueprint**, pick the repo (it reads `render.yaml`).
3. When asked, paste your `GEMINI_API_KEY` (free: aistudio.google.com → Get API key).

The free plan sleeps after 15 minutes idle, so the first load after a break takes ~30–60 s.

## AI providers

- **Gemini (default, free tier):** set `GEMINI_API_KEY`. Meal estimates use `gemini-3.5-flash-lite` for speed (`GEMINI_FAST_MODEL`); day plans and chat use `gemini-3.8-flash` (`GEMINI_MODEL`). If one is busy it falls back to the other free models. Free-tier prompts may be used by Google to improve its products.
- **Claude:** set `ANTHROPIC_API_KEY` instead (paid). Model `claude-opus-5-5`; change it with `FUELLOG_MODEL`. Server-side refusal fallbacks are on.

If both keys are set, Gemini is used.
