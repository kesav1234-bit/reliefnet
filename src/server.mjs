import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  createBaselineScenarioState,
  HAZARD_EVENTS,
  SUPPLY_SPECS
} from "./data/scenario.mjs";
import { runAgentPipeline } from "./agents/pipeline.mjs";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PUBLIC_DIR = path.resolve(__dirname, "../public");

const MIME_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml"
};

export function createReliefNetStore() {
  let scenarioState = createBaselineScenarioState();
  let pipelineResult = runAgentPipeline(scenarioState, null);
  let approvalHistory = [];
  let liveTelemetry = {
    tickCount: 0,
    lastHeartbeatIso: new Date().toISOString(),
    vehicleProgressByDeliveryId: {}
  };

  function resetLiveProgress() {
    liveTelemetry.vehicleProgressByDeliveryId = {};
    for (const a of pipelineResult.plan.assignments) {
      liveTelemetry.vehicleProgressByDeliveryId[a.deliveryId] = 0;
    }
    liveTelemetry.lastHeartbeatIso = new Date().toISOString();
  }

  function syncVehicleStatusFromPlan() {
    for (const v of scenarioState.vehicles) {
      const assigned = pipelineResult.plan.assignments.filter((a) => a.vehicleId === v.id);
      if (assigned.length === 0) {
        v.status = "READY";
      } else if (assigned.every((a) => a.approvalStatus === "APPROVED_DISPATCHED")) {
        v.status = "DISPATCH_AUTHORIZED";
      } else if (assigned.some((a) => a.approvalStatus === "APPROVED_DISPATCHED")) {
        v.status = "PARTIAL_AUTHORIZED";
      } else {
        v.status = "AWAITING_COMMANDER_SIGN_OFF";
      }
    }
  }

  resetLiveProgress();
  syncVehicleStatusFromPlan();

  function getFullState() {
    return {
      simulationMeta: scenarioState.simulationMeta,
      supplySpecs: SUPPLY_SPECS,
      clock: scenarioState.clock,
      hazardStage: scenarioState.hazardStage,
      activeHazards: scenarioState.activeHazards,
      weather: scenarioState.weather,
      shelters: scenarioState.shelters,
      inventory: scenarioState.inventory,
      vehicles: scenarioState.vehicles,
      roads: scenarioState.roads,
      nodes: scenarioState.nodes,
      situationReport: pipelineResult.situationReport,
      plan: pipelineResult.plan,
      planDiff: pipelineResult.plan.planDiff,
      agentFeed: pipelineResult.agentFeed,
      alerts: pipelineResult.alerts,
      verificationReport: pipelineResult.verificationReport,
      inventoryAssessment: pipelineResult.inventoryAssessment,
      triageQueue: pipelineResult.triageQueue,
      routeMatrix: pipelineResult.routeMatrix,
      safetyDisclaimer: pipelineResult.routeMatrix.safetyDisclaimer,
      approvalHistory,
      liveTelemetry
    };
  }

  function applyHazardAndReplan({ hazardType = "FLASH_FLOOD_SURGE", customMutation = null } = {}) {
    const previousPlan = pipelineResult.plan;

    if (hazardType === "CUSTOM" && customMutation) {
      const nowLabel = new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
      scenarioState.clock = customMutation.clock || `LIVE ${nowLabel}`;
      scenarioState.hazardStage = "FIELD_OPERATOR_REPLAN";
      if (!scenarioState.activeHazards.includes("CUSTOM_HAZARD")) {
        scenarioState.activeHazards.push("CUSTOM_HAZARD");
      }
      if (customMutation.roadId) {
        const road = scenarioState.roads.find((r) => r.id === customMutation.roadId);
        if (road) {
          const patch = customMutation.roadPatch || {};
          Object.assign(road, patch, {
            freshnessMinutes: 0,
            isStale: false,
            confidence: patch.status === "CLOSED" ? 0.98 : 0.91
          });
        }
      }
      if (customMutation.shelterId) {
        const shelter = scenarioState.shelters.find((s) => s.id === customMutation.shelterId);
        if (shelter) {
          if (customMutation.urgency !== undefined) shelter.urgency = Number(customMutation.urgency);
          if (customMutation.requested) {
            for (const [k, v] of Object.entries(customMutation.requested)) {
              if (Number.isFinite(Number(v)) && Number(v) >= 0) {
                shelter.requested[k] = Number(v);
              }
            }
          }
          if (customMutation.hazardAlert !== undefined) shelter.hazardAlert = customMutation.hazardAlert;
          shelter.freshness = {
            ageMinutes: 0,
            status: "FRESH",
            source: "EOC Field Operator Update",
            isStale: false,
            isMissing: false
          };
        }
      }
      if (customMutation.weatherUpdate) {
        scenarioState.weather = {
          summary: String(customMutation.weatherUpdate.summary || scenarioState.weather.summary),
          updatedMinutesAgo: 0,
          source: String(customMutation.weatherUpdate.source || "Live Open-Meteo API")
        };
      }
    } else {
      const event = HAZARD_EVENTS[hazardType] || HAZARD_EVENTS.FLASH_FLOOD_SURGE;
      scenarioState.clock = event.clock;
      scenarioState.hazardStage = event.id;
      if (!scenarioState.activeHazards.includes(event.id)) {
        scenarioState.activeHazards.push(event.id);
      }
      if (event.weatherUpdate) {
        scenarioState.weather = structuredClone(event.weatherUpdate);
      }
      for (const [roadId, patch] of Object.entries(event.roadMutations || {})) {
        const road = scenarioState.roads.find((r) => r.id === roadId);
        if (road) {
          Object.assign(road, structuredClone(patch));
        }
      }
      for (const [shelterId, patch] of Object.entries(event.shelterMutations || {})) {
        const shelter = scenarioState.shelters.find((s) => s.id === shelterId);
        if (shelter) {
          if (patch.urgency !== undefined) shelter.urgency = patch.urgency;
          if (patch.survivalWindowHours !== undefined) shelter.survivalWindowHours = patch.survivalWindowHours;
          if (patch.requested) Object.assign(shelter.requested, patch.requested);
          if (patch.freshness) shelter.freshness = structuredClone(patch.freshness);
          if (patch.hazardAlert) shelter.hazardAlert = patch.hazardAlert;
        }
      }
    }

    pipelineResult = runAgentPipeline(scenarioState, previousPlan);
    resetLiveProgress();
    syncVehicleStatusFromPlan();
    return getFullState();
  }

  function approveDispatch({
    deliveryId = "ALL",
    operatorName = "Commander K. Rao",
    notes = "",
    acknowledgedWarnings = false
  } = {}) {
    const cleanOperator = String(operatorName || "").trim() || "Incident Commander";
    const targets =
      deliveryId === "ALL"
        ? pipelineResult.plan.assignments
        : pipelineResult.plan.assignments.filter((a) => a.deliveryId === deliveryId);

    if (targets.length === 0) {
      const err = new Error(`Delivery '${deliveryId}' not found.`);
      err.statusCode = 404;
      throw err;
    }

    const needsAck = targets.some((t) => t.requiresAcknowledgement);
    if (needsAck && !acknowledgedWarnings) {
      const err = new Error(
        "Human review requires acknowledging route uncertainty / stale telemetry warnings before dispatch authorization."
      );
      err.statusCode = 400;
      throw err;
    }

    const approvedAt = new Date().toISOString();
    for (const item of targets) {
      item.approvalStatus = "APPROVED_DISPATCHED";
      item.approvalMeta = {
        operatorName: cleanOperator,
        notes: String(notes || "").trim() || "Verified route advisories & stock limits.",
        acknowledgedWarnings: Boolean(acknowledgedWarnings),
        approvedAt
      };
    }

    approvalHistory.unshift({
      deliveryId,
      count: targets.length,
      operatorName: cleanOperator,
      notes: String(notes || "").trim() || "Authorized after advisory check",
      clock: scenarioState.clock,
      approvedAt
    });

    syncVehicleStatusFromPlan();
    return getFullState();
  }

  function resetScenario() {
    scenarioState = createBaselineScenarioState();
    pipelineResult = runAgentPipeline(scenarioState, null);
    approvalHistory = [];
    liveTelemetry.tickCount = 0;
    resetLiveProgress();
    syncVehicleStatusFromPlan();
    return getFullState();
  }

  function tickTelemetry() {
    liveTelemetry.tickCount += 1;
    liveTelemetry.lastHeartbeatIso = new Date().toISOString();

    for (const dlv of pipelineResult.plan.assignments) {
      const current = liveTelemetry.vehicleProgressByDeliveryId[dlv.deliveryId] ?? 0;
      if (dlv.approvalStatus === "APPROVED_DISPATCHED") {
        // Authorized trucks travel smoothly along the corridor toward 100% arrival
        liveTelemetry.vehicleProgressByDeliveryId[dlv.deliveryId] = current >= 100 ? 100 : Math.min(100, current + 12);
      } else {
        // Staging vehicles at depot stay ready near 0–5% waiting for commander authorization
        liveTelemetry.vehicleProgressByDeliveryId[dlv.deliveryId] = current < 5 ? 5 : 0;
      }
    }

    return getFullState();
  }

  function updateInventory({ mode = "ADD", items = {} } = {}) {
    const previousPlan = pipelineResult.plan;
    for (const key of Object.keys(SUPPLY_SPECS)) {
      const delta = Number(items[key] || 0);
      if (!Number.isFinite(delta) || delta === 0) continue;
      if (mode === "SET") {
        scenarioState.inventory[key] = Math.max(0, Math.round(delta));
      } else {
        scenarioState.inventory[key] = Math.max(0, Math.round((scenarioState.inventory[key] || 0) + delta));
      }
    }
    const nowLabel = new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
    scenarioState.clock = `LIVE ${nowLabel}`;
    scenarioState.hazardStage = "RESUPPLY_REPLAN";
    pipelineResult = runAgentPipeline(scenarioState, previousPlan);
    resetLiveProgress();
    syncVehicleStatusFromPlan();
    return getFullState();
  }

  return {
    getFullState,
    applyHazardAndReplan,
    approveDispatch,
    resetScenario,
    tickTelemetry,
    updateInventory
  };
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let raw = "";
    req.on("data", (chunk) => {
      raw += chunk;
      if (raw.length > 1_000_000) {
        reject(new Error("Payload too large"));
      }
    });
    req.on("end", () => {
      if (!raw.trim()) return resolve({});
      try {
        resolve(JSON.parse(raw));
      } catch {
        const err = new Error("Invalid JSON body");
        err.statusCode = 400;
        reject(err);
      }
    });
    req.on("error", reject);
  });
}

function sendJson(res, statusCode, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store"
  });
  res.end(body);
}

export function createAppServer() {
  const store = createReliefNetStore();

  const server = http.createServer(async (req, res) => {
    const reqUrl = new URL(req.url || "/", "http://localhost");
    const pathname = reqUrl.pathname;

    try {
      if (req.method === "GET" && pathname === "/api/state") {
        return sendJson(res, 200, store.getFullState());
      }

      if (req.method === "POST" && pathname === "/api/replan") {
        const body = await readJsonBody(req);
        const state = store.applyHazardAndReplan(body);
        return sendJson(res, 200, state);
      }

      if (req.method === "POST" && pathname === "/api/approve") {
        const body = await readJsonBody(req);
        const state = store.approveDispatch(body);
        return sendJson(res, 200, state);
      }

      if (req.method === "POST" && pathname === "/api/reset") {
        const state = store.resetScenario();
        return sendJson(res, 200, state);
      }

      if (req.method === "POST" && pathname === "/api/tick") {
        const state = store.tickTelemetry();
        return sendJson(res, 200, state);
      }

      if (req.method === "POST" && pathname === "/api/inventory") {
        const body = await readJsonBody(req);
        const state = store.updateInventory(body);
        return sendJson(res, 200, state);
      }

      if (req.method === "GET") {
        const safePath = pathname === "/" ? "/index.html" : pathname;
        const resolved = path.resolve(PUBLIC_DIR, `.${safePath}`);
        if (!resolved.startsWith(PUBLIC_DIR)) {
          res.writeHead(403);
          return res.end("Forbidden");
        }
        if (fs.existsSync(resolved) && fs.statSync(resolved).isFile()) {
          const ext = path.extname(resolved);
          res.writeHead(200, {
            "Content-Type": MIME_TYPES[ext] || "application/octet-stream",
            "Cache-Control": "no-store, no-cache, must-revalidate"
          });
          fs.createReadStream(resolved).pipe(res);
          return;
        }
      }

      res.writeHead(404, { "Content-Type": "application/json; charset=utf-8" });
      res.end(JSON.stringify({ error: "Not Found" }));
    } catch (err) {
      const code = err.statusCode || 500;
      sendJson(res, code, { error: err.message || "Internal Server Error" });
    }
  });

  return server;
}

export function startServerWithFallback(initialPort, maxRetries = 10) {
  return new Promise((resolve, reject) => {
    function tryListen(port, attemptsLeft) {
      const server = createAppServer();
      server.once("error", (err) => {
        if (err.code === "EADDRINUSE" && attemptsLeft > 0) {
          console.log(
            `Port ${port} is already in use (your existing server may still be running at http://localhost:${port}). Retrying on port ${port + 1}...`
          );
          tryListen(port + 1, attemptsLeft - 1);
          return;
        }
        reject(err);
      });
      server.listen(port, () => {
        console.log(`ReliefNet Command Center listening on http://localhost:${port}`);
        resolve({ server, port });
      });
    }
    tryListen(initialPort, maxRetries);
  });
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const port = Number(process.env.PORT || 3000);
  startServerWithFallback(port).catch((err) => {
    console.error("Failed to start ReliefNet server:", err.message);
    process.exit(1);
  });
}
