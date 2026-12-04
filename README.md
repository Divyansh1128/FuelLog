# FuelLog

A personal calorie and protein tracker with an AI diet coach.

- **Onboarding:** name, age, sex, height, weight, goal (cut / recomp / maintain / lean bulk / bulk), activity, diet type, allergies, wake/bed time. It works out your BMR, maintenance calories and daily calorie/protein/carb/fat targets (Mifflin-St Jeor; 1.6–2.2 g protein per kg depending on goal).
- **Log meals in plain words:** "3 rotis, dal and 2 eggs at 1pm". Claude estimates the macros for each item and you can edit them before saving. Quick add (built-in Indian and gym food list) and manual entry work too.
- **Plan my day:** looks at what you've eaten and the time, then suggests specific meals for the rest of the day to hit your protein and calorie targets.
- **AI coach chat** that knows your profile and today's log.
- **Progress:** 14-day calorie/protein chart, streak, weight trend with cut/bulk pace hints.
- Data is stored in your browser (localStorage). Use Profile → Export to back it up.

## Run locally

```bash
python3 -m venv .venv && .venv/bin/pip install -r requirements.txt
export ANTHROPIC_API_KEY=sk-ant-...      # optional; without it the app uses the built-in food list
.venv/bin/uvicorn server.app:app --reload --port 8000
```

Open http://localhost:8000

## Deploy on Render

1. Push this folder to a GitHub repo.
2. On Render: **New → Blueprint**, pick the repo (it reads `render.yaml`).
3. When asked, paste your `ANTHROPIC_API_KEY` (from console.anthropic.com → API keys).

The free plan sleeps after 15 minutes idle, so the first load after a break takes ~30–60 s.

AI model: `claude-opus-5-5` (change with the `FUELLOG_MODEL` env var). Server-side refusal fallbacks are enabled.
