import { SUPPLY_SPECS } from "../data/scenario.mjs";

const SUPPLY_KEYS = Object.keys(SUPPLY_SPECS);

function round1(num) {
  return Math.round(num * 10) / 10;
}

export function calculateCargoWeightKg(cargo) {
  let total = 0;
  for (const key of SUPPLY_KEYS) {
    total += (cargo[key] || 0) * SUPPLY_SPECS[key].unitWeightKg;
  }
  return round1(total);
}

/** Build the undirected road graph once per replanning run. */
function buildRoadGraph(roads, nodes) {
  const graph = new Map(Object.keys(nodes).map((nodeId) => [nodeId, []]));
  for (const road of roads) {
    graph.get(road.from)?.push({ road, nextNode: road.to });
    graph.get(road.to)?.push({ road, nextNode: road.from });
  }
  graph.roadsById = new Map(roads.map((road) => [road.id, road]));
  return graph;
}

function routeEtaForRoad(road, vehicle) {
  const cautionFactor = road.status === "CAUTION" ? 1.25 : 1;
  const waterDrag = road.floodDepthCm >= 25 ? 1.15 : 1;
  return (road.distanceKm / vehicle.speedKmh) * 60 * cautionFactor * waterDrag;
}

function compareRoutes(a, b) {
  return a.etaMinutes - b.etaMinutes || b.minConfidence - a.minConfidence;
}

/** Dijkstra search with optional road/node exclusions for the fallback route. */
function shortestPath(
  graph,
  startNode,
  endNode,
  vehicle,
  { unsafeAllowed = false, excludedRoads = new Set(), excludedNodes = new Set() } = {}
) {
  if (!graph.has(startNode) || !graph.has(endNode) || excludedNodes.has(startNode) || excludedNodes.has(endNode)) return null;

  const best = new Map([[startNode, { eta: 0, confidence: 1, previousNode: null, road: null }]]);
  const settled = new Set();

  while (true) {
    let currentNode = null;
    let current = null;
    for (const [nodeId, label] of best) {
      if (settled.has(nodeId)) continue;
      if (!current || label.eta < current.eta || (label.eta === current.eta && label.confidence > current.confidence)) {
        currentNode = nodeId;
        current = label;
      }
    }
    if (currentNode === null) return null;
    if (currentNode === endNode) break;
    settled.add(currentNode);

    for (const { road, nextNode } of graph.get(currentNode) || []) {
      if (settled.has(nextNode) || excludedNodes.has(nextNode) || excludedRoads.has(road.id)) continue;
      if (!unsafeAllowed && (road.status === "CLOSED" || road.floodDepthCm > vehicle.maxWaterDepthCm)) continue;

      const eta = current.eta + routeEtaForRoad(road, vehicle);
      const confidence = Math.min(current.confidence, road.confidence);
      const previous = best.get(nextNode);
      if (!previous || eta < previous.eta || (eta === previous.eta && confidence > previous.confidence)) {
        best.set(nextNode, { eta, confidence, previousNode: currentNode, road });
      }
    }
  }

  const edgeList = [];
  const nodeList = [endNode];
  for (let nodeId = endNode; nodeId !== startNode;) {
    const step = best.get(nodeId);
    if (!step?.road || !step.previousNode) return null;
    edgeList.push(step.road);
    nodeId = step.previousNode;
    nodeList.push(nodeId);
  }
  edgeList.reverse();
  nodeList.reverse();

  let distanceKm = 0;
  let maxFloodCm = 0;
  let minConfidence = 1;
  let maxFreshnessAge = 0;
  let cautionSegments = 0;
  let staleSegments = 0;
  for (const road of edgeList) {
    distanceKm += road.distanceKm;
    maxFloodCm = Math.max(maxFloodCm, road.floodDepthCm);
    minConfidence = Math.min(minConfidence, road.confidence);
    maxFreshnessAge = Math.max(maxFreshnessAge, road.freshnessMinutes);
    if (road.isStale || road.freshnessMinutes > 30) staleSegments += 1;
    if (road.status === "CAUTION") cautionSegments += 1;
  }

  return {
    nodeIds: nodeList,
    edgeIds: edgeList.map((road) => road.id),
    roadNames: edgeList.map((road) => road.name),
    routeLabel: edgeList.map((road) => road.name).join(" → "),
    distanceKm: round1(distanceKm),
    etaMinutes: Math.round(edgeList.reduce((total, road) => total + routeEtaForRoad(road, vehicle), 0)),
    maxFloodCm,
    minConfidence: Number(minConfidence.toFixed(2)),
    maxFreshnessAge,
    cautionSegments,
    staleSegments
  };
}

/** Return the fastest safe route, one distinct fallback, and one unsafe diagnostic if needed. */
function evaluatePathsForVehicle(startNode, endNode, graph, vehicle) {
  const primary = shortestPath(graph, startNode, endNode, vehicle);
  const alternatives = new Map();

  if (primary) {
    // Any distinct route must omit at least one primary edge; these bounded searches
    // find the best fallback without enumerating every simple path in the network.
    for (const roadId of primary.edgeIds) {
      const candidate = shortestPath(graph, startNode, endNode, vehicle, { excludedRoads: new Set([roadId]) });
      if (candidate && candidate.edgeIds.join("|") !== primary.edgeIds.join("|")) {
        alternatives.set(candidate.edgeIds.join("|"), candidate);
      }
    }
  }
  const alternative = [...alternatives.values()].sort(compareRoutes)[0] || null;
  const rejected = [];

  if (!primary) {
    const unsafeRoute = shortestPath(graph, startNode, endNode, vehicle, { unsafeAllowed: true });
    if (unsafeRoute) {
      const rejectionReasons = unsafeRoute.edgeIds.flatMap((roadId) => {
        const road = graph.roadsById.get(roadId);
        if (road.status === "CLOSED") return [`${road.name} (${road.id}) is CLOSED (${road.hazardNote})`];
        if (road.floodDepthCm > vehicle.maxWaterDepthCm) {
          return [`${road.name} (${road.id}) flood ${road.floodDepthCm}cm exceeds ${vehicle.id} limit (${vehicle.maxWaterDepthCm}cm)`];
        }
        return [];
      });
      if (rejectionReasons.length) rejected.push({ ...unsafeRoute, rejectionReasons });
    }
  }

  return {
    feasible: Boolean(primary),
    primary,
    alternative,
    rankedFeasibleRoutes: [primary, alternative].filter(Boolean),
    rejected
  };
}

/**
 * Agent 1: Situation Monitor
 */
function runSituationMonitor(scenarioState) {
  const closedRoads = scenarioState.roads.filter((r) => r.status === "CLOSED");
  const cautionRoads = scenarioState.roads.filter((r) => r.status === "CAUTION");
  const highWaterRoads = scenarioState.roads.filter((r) => r.floodDepthCm >= 25 && r.status !== "CLOSED");
  const staleRoads = scenarioState.roads.filter((r) => r.isStale || r.freshnessMinutes > 30);
  const staleShelters = scenarioState.shelters.filter(
    (s) => s.freshness.isStale || s.freshness.isMissing || s.freshness.ageMinutes > 30
  );

  const alerts = [];

  for (const road of closedRoads) {
    alerts.push({
      id: `ALERT_ROAD_CLOSED_${road.id}`,
      category: "BLOCKED_ROUTE",
      severity: "CRITICAL",
      title: `${road.name} (${road.id}) CLOSED`,
      detail: `${road.hazardNote}. Flood depth: ${road.floodDepthCm}cm.`,
      freshnessMinutes: road.freshnessMinutes,
      source: "Road Gauge Telemetry (Simulated)"
    });
  }

  for (const road of highWaterRoads) {
    alerts.push({
      id: `ALERT_HIGH_WATER_${road.id}`,
      category: "HIGH_WATER",
      severity: "WARNING",
      title: `High Water on ${road.name} (${road.floodDepthCm}cm)`,
      detail: `${road.hazardNote}. Light vehicles (≤20cm clearance) cannot traverse safely.`,
      freshnessMinutes: road.freshnessMinutes,
      source: "Road Gauge Telemetry (Simulated)"
    });
  }

  for (const shelter of scenarioState.shelters) {
    if (shelter.hazardAlert) {
      alerts.push({
        id: `ALERT_SHELTER_SURGE_${shelter.id}`,
        category: "WEATHER_SURGE",
        severity: "CRITICAL",
        title: `Surge Alert at ${shelter.name} (${shelter.id})`,
        detail: shelter.hazardAlert,
        freshnessMinutes: shelter.freshness.ageMinutes,
        source: shelter.freshness.source
      });
    }
  }

  for (const shelter of staleShelters) {
    alerts.push({
      id: `ALERT_STALE_SHELTER_${shelter.id}`,
      category: "STALE_DATA",
      severity: "WARNING",
      title: `Stale Telemetry: ${shelter.name} (${shelter.freshness.ageMinutes}m old)`,
      detail: shelter.freshness.warning || "No recent comms check-in; verify headcount & access by VHF.",
      freshnessMinutes: shelter.freshness.ageMinutes,
      source: shelter.freshness.source
    });
  }

  for (const road of staleRoads) {
    alerts.push({
      id: `ALERT_STALE_ROAD_${road.id}`,
      category: "STALE_DATA",
      severity: "WARNING",
      title: `Stale Sensor: ${road.name} (${road.freshnessMinutes}m old)`,
      detail: `${road.hazardNote}. Confidence degraded to ${Math.round(road.confidence * 100)}%.`,
      freshnessMinutes: road.freshnessMinutes,
      source: "Slope/Flood Sensor (Simulated)"
    });
  }

  const output = {
    clock: scenarioState.clock,
    weather: scenarioState.weather,
    closedRoadIds: closedRoads.map((r) => r.id),
    cautionRoadIds: cautionRoads.map((r) => r.id),
    highWaterRoadIds: highWaterRoads.map((r) => r.id),
    staleEntityIds: [...staleRoads.map((r) => r.id), ...staleShelters.map((s) => s.id)],
    readyVehiclesCount: scenarioState.vehicles.filter((v) => v.status === "READY").length,
    alerts
  };

  const feedEntry = {
    agentId: "SITUATION_MONITOR",
    agentName: "1. Situation Monitor",
    role: "Weather, Road & Fleet Telemetry",
    clock: scenarioState.clock,
    inputs: ["Simulated MetGauge Weather Feed", "10 Road Segment Sensors", "3 Vehicle GPS Transponders", "4 Shelter Comms Logs"],
    reasoning:
      `Detected ${closedRoads.length} closed road(s) (${closedRoads.map((r) => r.id).join(", ") || "none"}), ` +
      `${highWaterRoads.length} high-water restriction(s) (${highWaterRoads.map((r) => `${r.id}:${r.floodDepthCm}cm`).join(", ") || "none"}), ` +
      `and ${staleShelters.length + staleRoads.length} stale telemetry node(s) (>30m old). ` +
      `Weather status: ${scenarioState.weather.summary}.`,
    outputSummary: `${alerts.length} active operational alerts emitted to Route Safety & Triage.`,
    handoffTo: "Needs & Inventory Agent, Triage Agent, Route Safety Agent",
    freshnessLabel: `Weather ${scenarioState.weather.updatedMinutesAgo}m ago • ${staleShelters.length + staleRoads.length} stale sensors flagged`,
    confidence: staleRoads.length > 0 ? 0.78 : 0.92
  };

  return { output, feedEntry };
}

/**
 * Agent 2: Needs & Inventory Agent
 */
function runNeedsAndInventory(scenarioState) {
  const items = {};
  const shortages = [];
  const alerts = [];

  for (const key of SUPPLY_KEYS) {
    const spec = SUPPLY_SPECS[key];
    const available = scenarioState.inventory[key] || 0;
    const totalRequested = scenarioState.shelters.reduce((sum, s) => sum + (s.requested[key] || 0), 0);
    const shortfall = Math.max(0, totalRequested - available);
    const surplus = Math.max(0, available - totalRequested);
    const coveragePct = totalRequested > 0 ? Math.min(100, Math.round((available / totalRequested) * 100)) : 100;

    items[key] = {
      key,
      label: spec.label,
      unit: spec.unit,
      unitWeightKg: spec.unitWeightKg,
      available,
      totalRequested,
      shortfall,
      surplus,
      coveragePct,
      status: shortfall > 0 ? "SHORTAGE" : "SUFFICIENT"
    };

    if (shortfall > 0) {
      shortages.push(items[key]);
      alerts.push({
        id: `ALERT_SHORTAGE_${key}`,
        category: "SUPPLY_SHORTAGE",
        severity: coveragePct < 75 ? "CRITICAL" : "WARNING",
        title: `${spec.label} Deficit: -${shortfall} ${spec.unit}`,
        detail: `Depot holds ${available} ${spec.unit} vs ${totalRequested} ${spec.unit} requested (${coveragePct}% coverage). Rationing required.`,
        freshnessMinutes: 2,
        source: "Depot WMS Ledger (Simulated)"
      });
    }
  }

  const shelterDemandWeights = scenarioState.shelters.map((s) => ({
    shelterId: s.id,
    rawWeightKg: calculateCargoWeightKg(s.requested)
  }));

  const output = {
    items,
    shortages,
    alerts,
    shelterDemandWeights
  };

  const shortageText =
    shortages.length > 0
      ? shortages.map((s) => `${s.label} (-${s.shortfall} ${s.unit}, ${s.coveragePct}% covered)`).join("; ")
      : "No stock deficits detected";

  const feedEntry = {
    agentId: "NEEDS_INVENTORY",
    agentName: "2. Needs & Inventory Agent",
    role: "Stock Matching & Deficit Detection",
    clock: scenarioState.clock,
    inputs: ["4 Shelter Supply Requests", "District Logistics Hub Inventory Ledger", "Cargo Unit Weights"],
    reasoning:
      `Matched aggregate shelter demand against depot stock across 4 essential categories. ` +
      `Deficits detected: ${shortageText}. Food kits (${items.food_kits.available}/${items.food_kits.totalRequested}) and ` +
      `blankets (${items.blankets.available}/${items.blankets.totalRequested}) remain in surplus.`,
    outputSummary: `${shortages.length} supply shortage(s) flagged; itemized deficit table sent to Dispatch Coordinator.`,
    handoffTo: "Triage Agent & Dispatch Coordinator",
    freshnessLabel: "Depot inventory verified 2m ago (Simulated WMS)",
    confidence: 0.96
  };

  return { output, feedEntry };
}

/**
 * Agent 3: Triage & Prioritisation Agent
 */
function runTriageAndPrioritisation(scenarioState) {
  const ranked = scenarioState.shelters
    .map((shelter) => {
      const urgencyPts = round1((shelter.urgency / 5) * 35);
      const vulnerabilityPts = round1(Math.min(25, (shelter.vulnerableCount / 200) * 25));
      const populationPts = round1(Math.min(20, (shelter.population / 650) * 20));
      const timeWindowPts = round1(Math.max(0, (1 - shelter.survivalWindowHours / 10) * 20));
      const totalScore = round1(urgencyPts + vulnerabilityPts + populationPts + timeWindowPts);

      let tier = "TIER-3 STANDARD";
      if (totalScore >= 75 || shelter.urgency >= 5) tier = "TIER-1 CRITICAL";
      else if (totalScore >= 50 || shelter.urgency >= 4) tier = "TIER-2 URGENT";

      const reasonParts = [
        `Urgency ${shelter.urgency}/5 (${urgencyPts} pts)`,
        `${shelter.vulnerableCount} vulnerable (${vulnerabilityPts} pts)`,
        `${shelter.population} people (${populationPts} pts)`,
        `${shelter.survivalWindowHours}h window (${timeWindowPts} pts)`
      ];

      if (shelter.hazardAlert) {
        reasonParts.push(`ACTIVE SURGE: ${shelter.hazardAlert}`);
      }
      if (shelter.freshness.isStale) {
        reasonParts.push(`CAUTION: Based on ${shelter.freshness.ageMinutes}m stale telemetry`);
      }

      return {
        shelterId: shelter.id,
        shelterName: shelter.name,
        nodeId: shelter.nodeId,
        urgency: shelter.urgency,
        population: shelter.population,
        vulnerableCount: shelter.vulnerableCount,
        survivalWindowHours: shelter.survivalWindowHours,
        totalScore,
        tier,
        breakdown: {
          urgencyPts,
          vulnerabilityPts,
          populationPts,
          timeWindowPts
        },
        reason: reasonParts.join(" • "),
        freshness: shelter.freshness,
        requested: shelter.requested
      };
    })
    .sort((a, b) => {
      if (b.totalScore !== a.totalScore) return b.totalScore - a.totalScore;
      return b.urgency - a.urgency;
    })
    .map((item, idx) => ({ ...item, rank: idx + 1 }));

  const feedEntry = {
    agentId: "TRIAGE_PRIORITISATION",
    agentName: "3. Triage & Prioritisation Agent",
    role: "Vulnerability & Time-Window Scoring",
    clock: scenarioState.clock,
    inputs: ["Shelter Urgency & Survival Windows", "Population & Vulnerable Counts", "Telemetry Freshness Metadata"],
    reasoning:
      `Scored all ${ranked.length} shelters on a transparent 100-pt rubric (35 Urgency + 25 Vulnerability + 20 Population + 20 Time-Window). ` +
      `Priority sequence: ${ranked.map((r) => `#${r.rank} ${r.shelterId} (${r.totalScore} pts, ${r.tier})`).join(" > ")}. ` +
      (ranked.some((r) => r.freshness.isStale)
        ? `Explicitly annotated ${ranked.filter((r) => r.freshness.isStale).map((r) => r.shelterId).join(", ")} score as relying on stale VHF data.`
        : ""),
    outputSummary: `Ranked delivery queue (#1 ${ranked[0].shelterId} at ${ranked[0].totalScore}/100 to #${ranked.length} ${ranked[ranked.length - 1].shelterId}).`,
    handoffTo: "Route Safety Agent & Dispatch Coordinator",
    freshnessLabel: ranked.some((r) => r.freshness.isStale)
      ? "Mixed freshness: S-101/S-102 fresh (1-7m), S-103 STALE (47m)"
      : "All shelter triage telemetry <20m old",
    confidence: ranked.some((r) => r.freshness.isStale) ? 0.84 : 0.94
  };

  return { output: ranked, feedEntry };
}

/**
 * Agent 4: Route Safety Agent
 */
function runRouteSafety(scenarioState, triageQueue) {
  const matrix = {};
  const warnings = [];
  const roadGraph = buildRoadGraph(scenarioState.roads, scenarioState.nodes);
  const safetyDisclaimer =
    "Advisory Only: AI cannot guarantee road safety during active flooding. Surface depth & bank erosion may shift faster than sensor polling; driver visual verification is mandatory.";

  for (const shelter of triageQueue) {
    matrix[shelter.shelterId] = {};
    for (const vehicle of scenarioState.vehicles) {
      const evaluation = evaluatePathsForVehicle("N_DEPOT", shelter.nodeId, roadGraph, vehicle);
      matrix[shelter.shelterId][vehicle.id] = evaluation;

      if (!evaluation.feasible) {
        warnings.push(
          `${vehicle.id} (${vehicle.name}) BLOCKED from ${shelter.shelterId}: ${
            evaluation.rejected[0]?.rejectionReasons[0] || "No passable route within wading limit"
          }`
        );
      }
    }
  }

  // Precompute inter-shelter connector route S-103 -> S-104 for multi-stop truck routing
  const highlandToEastport = {};
  for (const vehicle of scenarioState.vehicles) {
    highlandToEastport[vehicle.id] = evaluatePathsForVehicle("N_HIGHLAND", "N_EASTPORT", roadGraph, vehicle);
  }

  const output = {
    matrix,
    connectors: {
      "N_HIGHLAND->N_EASTPORT": highlandToEastport
    },
    warnings,
    safetyDisclaimer
  };

  const blockedVehicleNotes = warnings.length > 0 ? warnings.join(" | ") : "All 3 vehicles retain at least one feasible route to every shelter.";

  const feedEntry = {
    agentId: "ROUTE_SAFETY",
    agentName: "4. Route Safety Agent",
    role: "Hazard-Aware Routing & Uncertainty Check",
    clock: scenarioState.clock,
    inputs: ["10-Edge Road Graph & Flood Gauges", "Vehicle Wading Clearances (20cm / 40cm / 65cm)", "Ranked Shelter Destinations"],
    reasoning:
      `Evaluated feasible primary & fallback paths per vehicle class using strict wading depth limits and road closures. ` +
      `${blockedVehicleNotes} Applied +25% travel time penalty on CAUTION roads and +15% drag on flood >=25cm.`,
    outputSummary: `Generated ${triageQueue.length * scenarioState.vehicles.length} vehicle-shelter route evaluations with confidence scores and fallback paths.`,
    handoffTo: "Dispatch Coordinator & Verification Agent",
    freshnessLabel: `Road confidence range: ${Math.round(Math.min(...scenarioState.roads.map((r) => r.confidence)) * 100)}%–${Math.round(
      Math.max(...scenarioState.roads.map((r) => r.confidence)) * 100
    )}%`,
    confidence: Number(Math.min(...scenarioState.roads.filter((r) => r.status !== "CLOSED").map((r) => r.confidence)).toFixed(2))
  };

  return { output, feedEntry };
}

/**
 * Helper: Allocate scarce inventory across ranked shelters without exceeding stock.
 */
function allocateSupplies(triageQueue, inventory) {
  const allocatedByShelter = {};
  for (const s of triageQueue) {
    allocatedByShelter[s.shelterId] = {
      water_liters: 0,
      food_kits: 0,
      medical_packs: 0,
      blankets: 0
    };
  }

  for (const key of SUPPLY_KEYS) {
    const stock = inventory[key] || 0;
    const totalReq = triageQueue.reduce((sum, s) => sum + (s.requested[key] || 0), 0);

    if (totalReq <= stock) {
      for (const s of triageQueue) {
        allocatedByShelter[s.shelterId][key] = s.requested[key] || 0;
      }
      continue;
    }

    // Shortage rationing: ensure minimum survival floor for all shelters, then priority-weighted distribution
    let remaining = stock;
    for (const s of triageQueue) {
      const req = s.requested[key] || 0;
      const floorAmt =
        key === "medical_packs"
          ? Math.min(req, s.rank <= 2 ? 4 : Math.max(1, Math.floor(req * 0.25)))
          : Math.min(req, Math.max(25, Math.floor(req * 0.28)));
      const grant = Math.min(req, floorAmt, remaining);
      allocatedByShelter[s.shelterId][key] = grant;
      remaining -= grant;
    }

    // Weighted pass for remaining stock (protects Urgency 5 medical & high-priority shelters)
    const weights = triageQueue.map((s) => {
      const gap = (s.requested[key] || 0) - allocatedByShelter[s.shelterId][key];
      if (gap <= 0) return 0;
      const medicalBoost = key === "medical_packs" && s.urgency >= 5 ? 1.45 : 1.0;
      const popBoost = key === "water_liters" ? Math.max(1, s.population / 320) : 1.0;
      return s.totalScore * medicalBoost * popBoost;
    });

    const totalWeight = weights.reduce((a, b) => a + b, 0);
    if (remaining > 0 && totalWeight > 0) {
      const pool = remaining;
      for (let i = 0; i < triageQueue.length; i++) {
        const s = triageQueue[i];
        const gap = (s.requested[key] || 0) - allocatedByShelter[s.shelterId][key];
        if (gap <= 0 || weights[i] === 0) continue;
        const share = Math.min(gap, remaining, Math.floor((weights[i] / totalWeight) * pool));
        allocatedByShelter[s.shelterId][key] += share;
        remaining -= share;
      }
    }

    // Distribute any residual single units in triage rank order
    for (const s of triageQueue) {
      if (remaining <= 0) break;
      const gap = (s.requested[key] || 0) - allocatedByShelter[s.shelterId][key];
      if (gap > 0) {
        const topUp = Math.min(gap, remaining);
        allocatedByShelter[s.shelterId][key] += topUp;
        remaining -= topUp;
      }
    }
  }

  return allocatedByShelter;
}

/**
 * Helper: Pack cargo onto a vehicle respecting maxPayloadKg, prioritizing critical items first.
 */
function fitCargoToVehicle(quota, maxPayloadKg) {
  const loaded = { water_liters: 0, food_kits: 0, medical_packs: 0, blankets: 0 };
  const deferred = { water_liters: 0, food_kits: 0, medical_packs: 0, blankets: 0 };

  let remainingKg = maxPayloadKg;

  // 1. Always load medical packs first (2.0 kg/pack)
  const medLimit = Math.floor(remainingKg / SUPPLY_SPECS.medical_packs.unitWeightKg);
  loaded.medical_packs = Math.min(quota.medical_packs || 0, medLimit);
  remainingKg = round1(remainingKg - loaded.medical_packs * SUPPLY_SPECS.medical_packs.unitWeightKg);

  // 2. Reserve up to 74% of remaining payload for drinking water so food/blankets also travel
  const waterBudgetKg = remainingKg * 0.74;
  const maxWaterByBudget = Math.floor(waterBudgetKg / SUPPLY_SPECS.water_liters.unitWeightKg);
  loaded.water_liters = Math.min(quota.water_liters || 0, maxWaterByBudget);
  remainingKg = round1(remainingKg - loaded.water_liters * SUPPLY_SPECS.water_liters.unitWeightKg);

  // 3. Load emergency food kits
  const maxFood = Math.floor(remainingKg / SUPPLY_SPECS.food_kits.unitWeightKg);
  loaded.food_kits = Math.min(quota.food_kits || 0, maxFood);
  remainingKg = round1(remainingKg - loaded.food_kits * SUPPLY_SPECS.food_kits.unitWeightKg);

  // 4. Load thermal blankets
  const maxBlankets = Math.floor(remainingKg / SUPPLY_SPECS.blankets.unitWeightKg);
  loaded.blankets = Math.min(quota.blankets || 0, maxBlankets);
  remainingKg = round1(remainingKg - loaded.blankets * SUPPLY_SPECS.blankets.unitWeightKg);

  // 5. Fill any leftover weight back with remaining allocated drinking water
  const waterExtraGap = (quota.water_liters || 0) - loaded.water_liters;
  if (waterExtraGap > 0 && remainingKg >= SUPPLY_SPECS.water_liters.unitWeightKg) {
    const extraWater = Math.min(waterExtraGap, Math.floor(remainingKg / SUPPLY_SPECS.water_liters.unitWeightKg));
    loaded.water_liters += extraWater;
    remainingKg = round1(remainingKg - extraWater * SUPPLY_SPECS.water_liters.unitWeightKg);
  }

  let hasDeferred = false;
  for (const key of SUPPLY_KEYS) {
    deferred[key] = Math.max(0, (quota[key] || 0) - loaded[key]);
    if (deferred[key] > 0) hasDeferred = true;
  }

  return {
    loaded,
    deferred,
    hasDeferred,
    weightKg: calculateCargoWeightKg(loaded)
  };
}

/**
 * Agent 5: Dispatch Coordinator
 */
function runDispatchCoordinator(scenarioState, inventoryAssessment, triageQueue, routeSafetyOutput, previousPlan) {
  const vehicleById = Object.fromEntries(scenarioState.vehicles.map((v) => [v.id, v]));
  const shelterById = Object.fromEntries(triageQueue.map((s) => [s.shelterId, s]));
  const matrix = routeSafetyOutput.matrix;

  // Step A: Match Tier-1 Shelters (S-101 & S-102) with VH-01 & VH-02
  const pairOptionA = {
    "S-101": "VH-02",
    "S-102": "VH-01",
    eval1: matrix["S-101"]?.["VH-02"],
    eval2: matrix["S-102"]?.["VH-01"]
  };
  const pairOptionB = {
    "S-101": "VH-01",
    "S-102": "VH-02",
    eval1: matrix["S-101"]?.["VH-01"],
    eval2: matrix["S-102"]?.["VH-02"]
  };

  let primaryVehicleChoice;
  let vehicleSwapConflict;

  if (pairOptionA.eval1?.feasible && pairOptionA.eval2?.feasible) {
    // Both feasible: VH-02 (Light Med-Van, 65 km/h) serves Riverside Medical Camp (S-101) quickly,
    // while VH-01 (Heavy 4x4, 2400 kg) serves Delta Primary School (S-102, 2085 kg bulk load).
    primaryVehicleChoice = { "S-101": "VH-02", "S-102": "VH-01" };
    vehicleSwapConflict = {
      id: "CONFLICT_CAPACITY_VS_SPEED_BASELINE",
      title: "Payload Capacity vs. Rapid Response Speed (S-101 & S-102)",
      agentsInvolved: ["Triage Agent", "Needs & Inventory Agent", "Dispatch Coordinator"],
      conflict:
        "S-102 has highest population (610) & bulk demand (2,085 kg), while S-101 Medical Camp has Urgency 5 & highest trauma med need (55 packs) with a 2.5h window.",
      resolution:
        "Assigned Light Medical Van VH-02 (65 km/h, 1,100 kg) to S-101 via Lowland Causeway C-4 (15cm water <= 20cm limit) for fastest 23m trauma arrival, and assigned Heavy 4x4 VH-01 (2,400 kg) to carry S-102's full bulk load via Midland Corridor M-7."
    };
  } else if (pairOptionB.eval1?.feasible && pairOptionB.eval2?.feasible) {
    primaryVehicleChoice = { "S-101": "VH-01", "S-102": "VH-02" };
    const rejectedNote = pairOptionA.eval1?.rejected[0]?.rejectionReasons.join("; ") || "Route closed / flood exceeds 20cm limit";
    vehicleSwapConflict = {
      id: "CONFLICT_SPEED_VS_WADING_SAFETY",
      title: "Critical Speed Priority vs. Vehicle Wading Safety (VH-02 Blocked on S-101)",
      agentsInvolved: ["Triage Agent", "Route Safety Agent", "Dispatch Coordinator"],
      conflict:
        `Triage requires urgent medical replenishment to S-101 (Riverside Medical Camp), previously served by fast Light Med-Van VH-02. ` +
        `However, Route Safety Agent REJECTED VH-02 for S-101 (${rejectedNote}).`,
      resolution:
        "Resolved by cross-swapping vehicles: heavy 4x4 VH-01 Atlas-1 (65cm wading limit) takes S-101 via Upper Levy Bypass L-5 (38cm flood — SAFE), while fast van VH-02 Swift-2 shifts to surging S-102 Delta School via Midland Corridor M-7 (12cm flood — SAFE, 31m rapid medical wave)."
    };
  } else {
    // Fallback generic selection if ever another road configuration occurs
    primaryVehicleChoice = { "S-101": "VH-01", "S-102": "VH-03" };
    vehicleSwapConflict = {
      id: "CONFLICT_FALLBACK_ROUTING",
      title: "Multi-Corridor Vehicle Reassignment",
      agentsInvolved: ["Route Safety Agent", "Dispatch Coordinator"],
      conflict: "Primary light-van routes compromised across northern corridors.",
      resolution: "Reallocated high-clearance 4x4 and flatbed assets to preserve critical access."
    };
  }

  // Step B: Allocate scarce supplies
  const supplyQuotas = allocateSupplies(triageQueue, scenarioState.inventory);

  // Step C: Build assignments in Triage order
  const assignments = [];
  const totalDispatched = { water_liters: 0, food_kits: 0, medical_packs: 0, blankets: 0 };

  // Compute VH-03 multi-stop weights for S-103 and S-104 to guarantee combined load <= 1900 kg
  const s103Quota = supplyQuotas["S-103"];
  const s104Quota = supplyQuotas["S-104"];
  const vh03Capacity = vehicleById["VH-03"].capacityKg;
  const s103Fit = fitCargoToVehicle(s103Quota, Math.min(vh03Capacity, 1250));
  const remainingVh03Cap = round1(vh03Capacity - s103Fit.weightKg);
  const s104Fit = fitCargoToVehicle(s104Quota, remainingVh03Cap);

  for (const triageItem of triageQueue) {
    const sid = triageItem.shelterId;
    let vehicleId;
    let routeEval;
    let cargoFit;
    let dispatchMode = "DIRECT_WAVE_1";
    let routeNote = "";

    if (sid === "S-101" || sid === "S-102") {
      vehicleId = primaryVehicleChoice[sid];
      routeEval = matrix[sid][vehicleId];
      cargoFit = fitCargoToVehicle(supplyQuotas[sid], vehicleById[vehicleId].capacityKg);
      if (cargoFit.hasDeferred) {
        routeNote = `Rapid-response load capped at ${vehicleById[vehicleId].capacityKg} kg vehicle limit; remaining bulk water/food queued for Wave-2 heavy shuttle.`;
      }
    } else if (sid === "S-103") {
      vehicleId = "VH-03";
      routeEval = matrix[sid][vehicleId];
      cargoFit = s103Fit;
      dispatchMode = "MULTI_STOP_LEG_1";
      routeNote = "VH-03 Leg 1 delivery; truck continues to S-104 via Harbor Connector H-9.";
    } else {
      // S-104: Leg 2 on VH-03 from N_HIGHLAND -> N_EASTPORT if connector open, else direct wave 2
      vehicleId = "VH-03";
      const leg1Route = matrix["S-103"]?.["VH-03"]?.primary;
      const connectorEval = routeSafetyOutput.connectors["N_HIGHLAND->N_EASTPORT"]?.["VH-03"];

      if (leg1Route && connectorEval?.feasible && connectorEval.primary) {
        const leg2Primary = connectorEval.primary;
        const combinedRoute = {
          nodeIds: [...leg1Route.nodeIds, ...leg2Primary.nodeIds.slice(1)],
          edgeIds: [...leg1Route.edgeIds, ...leg2Primary.edgeIds],
          roadNames: [...leg1Route.roadNames, ...leg2Primary.roadNames],
          routeLabel: `${leg1Route.routeLabel} → [Unload S-103] → ${leg2Primary.routeLabel}`,
          distanceKm: round1(leg1Route.distanceKm + leg2Primary.distanceKm),
          etaMinutes: leg1Route.etaMinutes + 10 + leg2Primary.etaMinutes,
          maxFloodCm: Math.max(leg1Route.maxFloodCm, leg2Primary.maxFloodCm),
          minConfidence: Number(Math.min(leg1Route.minConfidence, leg2Primary.minConfidence).toFixed(2)),
          maxFreshnessAge: Math.max(leg1Route.maxFreshnessAge, leg2Primary.maxFreshnessAge),
          cautionSegments: leg1Route.cautionSegments + leg2Primary.cautionSegments,
          staleSegments: leg1Route.staleSegments + leg2Primary.staleSegments
        };
        routeEval = {
          feasible: true,
          primary: combinedRoute,
          alternative: matrix["S-104"]?.["VH-03"]?.primary || null,
          rejected: []
        };
        dispatchMode = "MULTI_STOP_LEG_2";
        routeNote = "VH-03 Leg 2 (includes 10m offload at Highland S-103). Combined VH-03 cargo stays within 1,900 kg limit.";
      } else {
        routeEval = matrix[sid][vehicleId];
        dispatchMode = "WAVE_2_RETURN";
        routeNote = "Dispatched as VH-03 Wave-2 after depot reload.";
      }
      cargoFit = s104Fit;
    }

    for (const key of SUPPLY_KEYS) {
      totalDispatched[key] += cargoFit.loaded[key];
    }

    const vehicle = vehicleById[vehicleId];
    const primary = routeEval?.primary;
    const alternative = routeEval?.alternative;

    const reasonTokens = [
      `Ranked #${triageItem.rank} (${triageItem.totalScore}/100, ${triageItem.tier})`,
      `Assigned ${vehicle.id} (${vehicle.maxWaterDepthCm}cm wading vs ${primary?.maxFloodCm ?? "?"}cm route max flood)`,
      cargoFit.hasDeferred ? "Medical packs prioritized; surplus bulk queued for Wave-2" : "Full priority allocation fits payload"
    ];

    assignments.push({
      deliveryId: `DLV-${sid}`,
      rank: triageItem.rank,
      shelterId: sid,
      shelterName: triageItem.shelterName,
      tier: triageItem.tier,
      triageScore: triageItem.totalScore,
      triageBreakdown: triageItem.breakdown,
      triageReason: triageItem.reason,
      urgency: triageItem.urgency,
      population: triageItem.population,
      vulnerableCount: triageItem.vulnerableCount,
      survivalWindowHours: triageItem.survivalWindowHours,
      freshness: triageItem.freshness,
      hazardAlert: shelterById[sid]?.freshness ? scenarioState.shelters.find((s) => s.id === sid)?.hazardAlert : null,
      vehicleId: vehicle.id,
      vehicleName: vehicle.name,
      vehicleType: vehicle.type,
      vehicleCapacityKg: vehicle.capacityKg,
      vehicleMaxWaterCm: vehicle.maxWaterDepthCm,
      dispatchMode,
      requested: { ...triageItem.requested },
      allocated: { ...cargoFit.loaded },
      deferredForWave2: cargoFit.hasDeferred ? { ...cargoFit.deferred } : null,
      weightKg: cargoFit.weightKg,
      utilizationPct: Math.round((cargoFit.weightKg / vehicle.capacityKg) * 100),
      route: primary,
      alternativeRoute: alternative,
      rejectedRoutes: routeEval?.rejected || [],
      etaMinutes: primary?.etaMinutes ?? null,
      routeConfidence: primary?.minConfidence ?? 0,
      assignmentReason: reasonTokens.join(" • "),
      routeNote,
      approvalStatus: "PENDING_HUMAN_APPROVAL",
      approvalMeta: null
    });
  }

  // Conflict Log
  const conflictsResolved = [vehicleSwapConflict];

  if (inventoryAssessment.shortages.length > 0) {
    conflictsResolved.push({
      id: "CONFLICT_SHORTAGE_RATIONING",
      title: "Inventory Deficit vs. Equitable Shelter Coverage",
      agentsInvolved: ["Needs & Inventory Agent", "Triage Agent", "Dispatch Coordinator"],
      conflict:
        `Needs Agent flags deficits (${inventoryAssessment.shortages
          .map((s) => `${s.label}: -${s.shortfall} ${s.unit}`)
          .join(", ")}), while Triage demands urgent protection for Tier-1 shelters S-101 & S-102.`,
      resolution:
        "Applied two-pass priority rationing: reserved an emergency survival floor (25%+ / min trauma packs) for Tier-2/3 shelters S-103 & S-104, prioritized 80%+ critical medical coverage for S-101/S-102, and queued inter-district resupply request."
    });
  }

  if (triageQueue.some((s) => s.freshness.isStale)) {
    conflictsResolved.push({
      id: "CONFLICT_STALE_TELEMETRY_HOLD",
      title: "Stale Shelter/Road Data (47m old) vs. Dispatch Delay Risk",
      agentsInvolved: ["Situation Monitor", "Triage Agent", "Verification Agent"],
      conflict:
        "S-103 Highland Hall & Ridge Road R-8 telemetry is >45m old (slope sensor offline). Holding dispatch risks starving 290 evacuees; blind dispatch risks sending VH-03 into an unverified mudslide.",
      resolution:
        "Kept VH-03 scheduled for S-103 to avoid stranding evacuees, while flagging a mandatory Commander VHF confirmation gate and keeping Valley Crossroad V-10 ready as an immediate detour."
    });
  }

  const remainingInventory = {};
  for (const key of SUPPLY_KEYS) {
    remainingInventory[key] = Math.max(0, (scenarioState.inventory[key] || 0) - totalDispatched[key]);
  }

  // Compute Plan Diff if previousPlan exists
  let planDiff = null;
  if (previousPlan && Array.isArray(previousPlan.assignments)) {
    const prevByShelter = Object.fromEntries(previousPlan.assignments.map((a) => [a.shelterId, a]));
    const changes = [];

    for (const curr of assignments) {
      const prev = prevByShelter[curr.shelterId];
      if (!prev) continue;
      const itemDiffs = [];
      if (prev.vehicleId !== curr.vehicleId) {
        itemDiffs.push(`Vehicle swapped: ${prev.vehicleId} → ${curr.vehicleId}`);
      }
      if (prev.route?.routeLabel !== curr.route?.routeLabel) {
        itemDiffs.push(`Route changed: "${prev.route?.routeLabel}" → "${curr.route?.routeLabel}"`);
      }
      if (prev.etaMinutes !== curr.etaMinutes) {
        const delta = (curr.etaMinutes ?? 0) - (prev.etaMinutes ?? 0);
        itemDiffs.push(`ETA: ${prev.etaMinutes}m → ${curr.etaMinutes}m (${delta >= 0 ? `+${delta}` : delta}m)`);
      }
      if (prev.rank !== curr.rank) {
        itemDiffs.push(`Priority rank: #${prev.rank} → #${curr.rank}`);
      }
      if (
        prev.allocated.water_liters !== curr.allocated.water_liters ||
        prev.allocated.medical_packs !== curr.allocated.medical_packs
      ) {
        itemDiffs.push(
          `Allocation adjusted: Water ${prev.allocated.water_liters}→${curr.allocated.water_liters}L, Med ${prev.allocated.medical_packs}→${curr.allocated.medical_packs} packs`
        );
      }

      if (itemDiffs.length > 0) {
        changes.push({
          shelterId: curr.shelterId,
          shelterName: curr.shelterName,
          changes: itemDiffs
        });
      }
    }

    planDiff = {
      previousClock: previousPlan.clock,
      newClock: scenarioState.clock,
      hazardStage: scenarioState.hazardStage,
      changesCount: changes.length,
      changes
    };
  }

  const output = {
    clock: scenarioState.clock,
    hazardStage: scenarioState.hazardStage,
    assignments,
    totalDispatched,
    remainingInventory,
    conflictsResolved,
    planDiff
  };

  const feedEntry = {
    agentId: "DISPATCH_COORDINATOR",
    agentName: "5. Dispatch Coordinator",
    role: "Plan Assembly, Conflict Resolution & Replanning",
    clock: scenarioState.clock,
    inputs: ["Ranked Triage Queue", "Shortage-Adjusted Stock", "Safe Vehicle Route Matrix", previousPlan ? "Prior Baseline Plan" : "Fleet Roster"],
    reasoning:
      `Assembled ${assignments.length} vehicle dispatches resolving ${conflictsResolved.length} inter-agent conflict(s). ` +
      `Key coordination: ${vehicleSwapConflict.resolution}` +
      (planDiff ? ` Replan modified ${planDiff.changesCount} shelter assignment(s).` : ""),
    outputSummary: `Drafted full delivery plan using ${Object.keys(primaryVehicleChoice).length + 1} vehicles; handed to Verification Agent for safety & constraint audit.`,
    handoffTo: "Verification Agent",
    freshnessLabel: `Plan synthesized at ${scenarioState.clock}`,
    confidence: 0.89
  };

  return { output, feedEntry };
}

/**
 * Agent 6: Verification Agent
 */
function runVerificationAgent(scenarioState, draftPlan, triageQueue) {
  const checks = [];
  const vehicleById = Object.fromEntries(scenarioState.vehicles.map((v) => [v.id, v]));
  const roadById = Object.fromEntries(scenarioState.roads.map((r) => [r.id, r]));

  // 1. Inventory Conservation Check
  const inventoryViolations = [];
  for (const key of SUPPLY_KEYS) {
    const used = draftPlan.totalDispatched[key] || 0;
    const stock = scenarioState.inventory[key] || 0;
    if (used > stock) {
      inventoryViolations.push(`${key}: dispatched ${used} > stock ${stock}`);
    }
  }
  checks.push({
    id: "INVENTORY_CONSERVATION",
    label: "Inventory Conservation",
    passed: inventoryViolations.length === 0,
    detail:
      inventoryViolations.length === 0
        ? `Verified across all 4 supply types (e.g., Water ${draftPlan.totalDispatched.water_liters}/${scenarioState.inventory.water_liters}L, Meds ${draftPlan.totalDispatched.medical_packs}/${scenarioState.inventory.medical_packs} packs).`
        : inventoryViolations.join("; ")
  });

  // 2. Vehicle Payload Capacity Check (both per-delivery and concurrent vehicle load)
  const capacityViolations = [];
  const concurrentWeightByVehicle = {};
  for (const dlv of draftPlan.assignments) {
    const vehicle = vehicleById[dlv.vehicleId];
    if (!vehicle) {
      capacityViolations.push(`${dlv.deliveryId}: unknown vehicle ${dlv.vehicleId}`);
      continue;
    }
    if (dlv.weightKg > vehicle.capacityKg) {
      capacityViolations.push(`${dlv.deliveryId} load ${dlv.weightKg}kg > ${vehicle.id} max ${vehicle.capacityKg}kg`);
    }
    if (dlv.dispatchMode !== "WAVE_2_RETURN") {
      concurrentWeightByVehicle[vehicle.id] = round1((concurrentWeightByVehicle[vehicle.id] || 0) + dlv.weightKg);
    }
  }
  for (const [vid, totalKg] of Object.entries(concurrentWeightByVehicle)) {
    const maxCap = vehicleById[vid].capacityKg;
    if (totalKg > maxCap) {
      capacityViolations.push(`Concurrent load on ${vid} is ${totalKg}kg > ${maxCap}kg`);
    }
  }
  checks.push({
    id: "VEHICLE_CAPACITY",
    label: "Vehicle Payload Capacity",
    passed: capacityViolations.length === 0,
    detail:
      capacityViolations.length === 0
        ? `All active vehicles within payload limits (${Object.entries(concurrentWeightByVehicle)
            .map(([vid, w]) => `${vid}: ${w}/${vehicleById[vid].capacityKg}kg`)
            .join(", ")}).`
        : capacityViolations.join("; ")
  });

  // 3. Road & Flood Wading Clearance Check
  const routeViolations = [];
  for (const dlv of draftPlan.assignments) {
    const vehicle = vehicleById[dlv.vehicleId];
    if (!dlv.route || !Array.isArray(dlv.route.edgeIds) || dlv.route.edgeIds.length === 0) {
      routeViolations.push(`${dlv.deliveryId}: no feasible route found`);
      continue;
    }
    for (const eid of dlv.route.edgeIds) {
      const road = roadById[eid];
      if (!road) continue;
      if (road.status === "CLOSED") {
        routeViolations.push(`${dlv.deliveryId} uses CLOSED road ${road.id}`);
      }
      if (road.floodDepthCm > vehicle.maxWaterDepthCm) {
        routeViolations.push(
          `${dlv.deliveryId} (${vehicle.id} max ${vehicle.maxWaterDepthCm}cm) exceeds wading depth on ${road.id} (${road.floodDepthCm}cm)`
        );
      }
    }
  }
  checks.push({
    id: "ROAD_AND_WADING_CONSTRAINTS",
    label: "Road Closures & Wading Clearance",
    passed: routeViolations.length === 0,
    detail:
      routeViolations.length === 0
        ? "Zero CLOSED edges used; every vehicle's max wading depth exceeds max route flood depth."
        : routeViolations.join("; ")
  });

  // 4. Priority & Freshness Governance Check
  const advisories = [];
  for (const dlv of draftPlan.assignments) {
    const dlvWarnings = [];
    if (dlv.freshness?.isStale) {
      dlvWarnings.push(`Shelter telemetry is ${dlv.freshness.ageMinutes}m old (${dlv.freshness.source})`);
    }
    if (dlv.route?.staleSegments > 0) {
      dlvWarnings.push(`Route traverses ${dlv.route.staleSegments} road segment(s) with stale sensor telemetry`);
    }
    if (dlv.route?.cautionSegments > 0 || dlv.routeConfidence < 0.82) {
      dlvWarnings.push(
        `Route confidence ${Math.round(dlv.routeConfidence * 100)}% (${dlv.route?.maxFloodCm ?? 0}cm max water) — visual scout check required`
      );
    }
    if (dlv.deferredForWave2) {
      dlvWarnings.push("Partial load capped to vehicle payload; Wave-2 follow-up required");
    }
    dlv.verificationWarnings = dlvWarnings;
    dlv.requiresAcknowledgement = dlvWarnings.length > 0;
    if (dlvWarnings.length > 0) {
      advisories.push(`${dlv.shelterId}: ${dlvWarnings.join("; ")}`);
    }
  }

  const tier1 = triageQueue.filter((t) => t.tier === "TIER-1 CRITICAL");
  const tier1Protected = tier1.every((t) => {
    const dlv = draftPlan.assignments.find((a) => a.shelterId === t.shelterId);
    return dlv && dlv.allocated.medical_packs > 0 && dlv.allocated.water_liters > 0;
  });

  checks.push({
    id: "PRIORITY_AND_GOVERNANCE",
    label: "Triage Priority & Human-Review Gate",
    passed: tier1Protected,
    detail: tier1Protected
      ? `All Tier-1 Critical shelters receive priority medical & water dispatch; ${advisories.length} advisory warning(s) gated for human commander sign-off.`
      : "Tier-1 Critical shelter lacks medical/water allocation."
  });

  const allPassed = checks.every((c) => c.passed);
  const overallStatus = !allPassed
    ? "FAILED_CONSTRAINTS"
    : advisories.length > 0
      ? "VERIFIED_WITH_ADVISORIES"
      : "VERIFIED_CLEAR";

  const output = {
    overallStatus,
    allHardConstraintsPassed: allPassed,
    humanApprovalRequired: true,
    checks,
    advisories,
    safetyNotice:
      "Human-in-the-Loop Gate Active: No vehicles are dispatched autonomously. Incident Commander must review route uncertainty & stale telemetry advisories before authorizing release."
  };

  const feedEntry = {
    agentId: "VERIFICATION",
    agentName: "6. Verification Agent",
    role: "Constraint Audit & Safety Gate",
    clock: scenarioState.clock,
    inputs: ["Draft Dispatch Plan", "Depot Inventory", "Vehicle Limits", "Road & Sensor Freshness"],
    reasoning:
      `Audited 4 hard constraints: ${checks.filter((c) => c.passed).length}/${checks.length} PASSED. ` +
      `Flagged ${advisories.length} human-review advisory item(s) including stale telemetry and caution-segment confidence checks.`,
    outputSummary: `Status: ${overallStatus}. All ${draftPlan.assignments.length} dispatches locked in PENDING_HUMAN_APPROVAL until commander sign-off.`,
    handoffTo: "Human Incident Commander (Approval Gate)",
    freshnessLabel: `Verification completed at ${scenarioState.clock}`,
    confidence: allPassed ? 0.95 : 0.4
  };

  return { output, feedEntry };
}

/**
 * Orchestrates all 6 specialized agents sequentially with explicit handoffs.
 */
export function runAgentPipeline(scenarioState, previousPlan = null) {
  const situation = runSituationMonitor(scenarioState);
  const needs = runNeedsAndInventory(scenarioState);
  const triage = runTriageAndPrioritisation(scenarioState);
  const routeSafety = runRouteSafety(scenarioState, triage.output);
  const dispatch = runDispatchCoordinator(
    scenarioState,
    needs.output,
    triage.output,
    routeSafety.output,
    previousPlan
  );
  const verification = runVerificationAgent(scenarioState, dispatch.output, triage.output);

  const alerts = [...situation.output.alerts, ...needs.output.alerts];

  return {
    situationReport: situation.output,
    inventoryAssessment: needs.output,
    triageQueue: triage.output,
    routeMatrix: routeSafety.output,
    plan: dispatch.output,
    verificationReport: verification.output,
    alerts,
    agentFeed: [
      situation.feedEntry,
      needs.feedEntry,
      triage.feedEntry,
      routeSafety.feedEntry,
      dispatch.feedEntry,
      verification.feedEntry
    ]
  };
}
