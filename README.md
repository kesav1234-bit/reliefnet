# ReliefNet — Multi-Agent Disaster Relief Coordination

ReliefNet coordinates emergency supply deliveries using six specialised agents: Situation Monitor, Needs & Inventory, Triage, Route Safety, Dispatch Coordinator, and Verification. A human commander must approve every dispatch.

> All shelter, road, vehicle, and flood data is simulated for the Cyclone Vayu demo scenario. The optional Live Weather action fetches current conditions from Open-Meteo. Route suggestions are advisory and do not guarantee road safety.

## Run locally

Requires Node.js 18+. No package installation is needed.

```bash
npm start
```

Open the local URL printed by the server (normally `http://localhost:3000`).

## Deploy on Vercel

The dashboard is served from `public/`. Vercel API Functions in `api/command.mjs` handle the existing `/api/*` calls through the rewrite in `vercel.json`.

1. Import `kesav1234-bit/reliefnet` in Vercel.
2. Use the repository root as the project root. Leave the framework preset as **Other**, and leave build and output directory fields blank.
3. Deploy the project. Vercel will also create preview and production deployments for GitHub pushes when the repository is connected.

The API keeps scenario state in memory for the demo. Serverless instances can restart or run separately, so state is not durable or shared like a production database.

## Project structure

- `src/data/scenario.mjs` — simulated scenario data and hazard events
- `src/agents/pipeline.mjs` — the six agents
- `src/server.mjs` — local HTTP server and shared state logic
- `api/command.mjs` — Vercel serverless API adapter
- `public/` — dashboard assets
- `test/` — agent pipeline tests

## Demo flow

1. Review the baseline plan.
2. Click **Simulate Flash Flood** and watch the agents replan.
3. Review and approve dispatches, then watch the simulated vehicles move.
