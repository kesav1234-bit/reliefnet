<<<<<<< HEAD
# ReliefNet — Multi-Agent Disaster Relief Coordination (Hackathon MVP)

ReliefNet coordinates emergency supply deliveries after a disaster using six specialised agents:
Situation Monitor, Needs & Inventory, Triage, Route Safety, Dispatch Coordinator, and Verification.
A human commander must approve every dispatch.

> **All shelter, road, vehicle and flood data is SIMULATED (Cyclone Vayu demo scenario).**
> The optional "Live Weather" button fetches real weather from Open-Meteo; everything else stays simulated.
> AI route suggestions are advisory only and do not guarantee road safety.

## Run

Requires Node.js 18+. No dependencies to install.

```bash
npm start      # http://localhost:3000 (falls back to the next free port)
npm test       # runs the agent pipeline tests
```

## Structure

- `src/data/scenario.mjs` – simulated scenario data and hazard events
- `src/agents/pipeline.mjs` – the six agents
- `src/server.mjs` – HTTP API (`/api/state`, `/api/replan`, `/api/approve`, `/api/inventory`, `/api/tick`, `/api/reset`)
- `public/` – dashboard (map, delivery queue, agent feed, operations console)
- `test/` – pipeline tests

## Demo flow

1. Review the baseline plan. 2. Click **Simulate Flash Flood** and watch the agents replan.
3. Approve the dispatches (human gate) and watch the trucks move.
=======
# reliefnet
>>>>>>> 3fa376b2ea98c7f26c0152ec5c73441764b1d48f
