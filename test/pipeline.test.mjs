import test from "node:test";
import assert from "node:assert/strict";
import { createBaselineScenarioState, HAZARD_EVENTS, SUPPLY_SPECS } from "../src/data/scenario.mjs";
import { runAgentPipeline, calculateCargoWeightKg } from "../src/agents/pipeline.mjs";
import { createReliefNetStore } from "../src/server.mjs";

test("Baseline pipeline executes all 6 agents, detects shortages, and obeys hard constraints", () => {
  const state = createBaselineScenarioState();
  const result = runAgentPipeline(state, null);

  assert.equal(result.agentFeed.length, 6);
  assert.equal(result.plan.assignments.length, 4);
  assert.equal(result.verificationReport.allHardConstraintsPassed, true);

  // Shortage assertions at baseline: 3500-3200 = 300 L water, 110-95 = 15 medical packs
  assert.equal(result.inventoryAssessment.items.water_liters.shortfall, 300);
  assert.equal(result.inventoryAssessment.items.medical_packs.shortfall, 15);
  assert.equal(result.inventoryAssessment.items.food_kits.shortfall, 0);
  assert.equal(result.inventoryAssessment.items.blankets.shortfall, 0);

  // Inventory conservation & vehicle payload compliance
  for (const key of Object.keys(SUPPLY_SPECS)) {
    assert.ok(
      result.plan.totalDispatched[key] <= state.inventory[key],
      `Dispatched ${key} exceeds depot stock`
    );
  }

  const vehicleById = Object.fromEntries(state.vehicles.map((v) => [v.id, v]));
  const concurrentWeights = {};
  for (const dlv of result.plan.assignments) {
    assert.equal(dlv.approvalStatus, "PENDING_HUMAN_APPROVAL");
    assert.equal(calculateCargoWeightKg(dlv.allocated), dlv.weightKg);
    assert.ok(dlv.weightKg <= vehicleById[dlv.vehicleId].capacityKg);
    concurrentWeights[dlv.vehicleId] = (concurrentWeights[dlv.vehicleId] || 0) + dlv.weightKg;
  }
  for (const [vid, w] of Object.entries(concurrentWeights)) {
    assert.ok(w <= vehicleById[vid].capacityKg, `Concurrent load on ${vid} exceeds capacity`);
  }

  // Baseline S-101 uses VH-02 rapid medical van, S-102 uses VH-01 heavy 4x4
  const s101 = result.plan.assignments.find((a) => a.shelterId === "S-101");
  const s102 = result.plan.assignments.find((a) => a.shelterId === "S-102");
  assert.equal(s101.vehicleId, "VH-02");
  assert.equal(s102.vehicleId, "VH-01");
});

test("Flash Flood Surge replan swaps VH-01 & VH-02 safely, closes R-04, and requires human ack", () => {
  const store = createReliefNetStore();
  const baseline = store.getFullState();
  assert.equal(baseline.hazardStage, "BASELINE");

  const replanned = store.applyHazardAndReplan({ hazardType: "FLASH_FLOOD_SURGE" });
  assert.equal(replanned.hazardStage, "FLASH_FLOOD_SURGE");
  assert.equal(replanned.clock, HAZARD_EVENTS.FLASH_FLOOD_SURGE.clock);

  // R-04 must be CLOSED at 78cm
  const r04 = replanned.roads.find((r) => r.id === "R-04");
  assert.equal(r04.status, "CLOSED");
  assert.equal(r04.floodDepthCm, 78);

  // VH-01 takes S-101 via L-5 (R-05, 38cm water <= 65cm limit)
  const s101 = replanned.plan.assignments.find((a) => a.shelterId === "S-101");
  assert.equal(s101.vehicleId, "VH-01");
  assert.ok(s101.route.edgeIds.includes("R-05"));
  assert.ok(!s101.route.edgeIds.includes("R-04"));

  // VH-02 rerouted away from S-101 to S-102 via Midland Corridor M-7 (R-07, 12cm water <= 20cm limit)
  const s102 = replanned.plan.assignments.find((a) => a.shelterId === "S-102");
  assert.equal(s102.vehicleId, "VH-02");
  assert.ok(s102.route.edgeIds.includes("R-07"));
  assert.ok(s102.route.maxFloodCm <= 20);

  // Verification passes all 4 hard constraints, flags S-103 stale telemetry, and preserves human gate
  assert.equal(replanned.verificationReport.allHardConstraintsPassed, true);
  assert.ok(replanned.planDiff && replanned.planDiff.changesCount >= 2);
  const s103 = replanned.plan.assignments.find((a) => a.shelterId === "S-103");
  assert.equal(s103.requiresAcknowledgement, true);
  assert.ok(replanned.plan.assignments.every((a) => a.approvalStatus === "PENDING_HUMAN_APPROVAL"));

  // Cannot approve without acknowledging advisories
  assert.throws(
    () => store.approveDispatch({ deliveryId: "ALL", operatorName: "Cmdr Rao", acknowledgedWarnings: false }),
    /acknowledging/i
  );

  // Succeeds when advisories are acknowledged
  const approved = store.approveDispatch({
    deliveryId: "ALL",
    operatorName: "Cmdr Rao",
    acknowledgedWarnings: true
  });
  assert.ok(approved.plan.assignments.every((a) => a.approvalStatus === "APPROVED_DISPATCHED"));
});

test("Secondary Mudslide on Ridge R-8 reroutes S-103 via Valley Crossroad V-10 cleanly", () => {
  const store = createReliefNetStore();
  store.applyHazardAndReplan({ hazardType: "FLASH_FLOOD_SURGE" });
  const afterMudslide = store.applyHazardAndReplan({ hazardType: "MUDSLIDE_RIDGE_R08" });

  const r08 = afterMudslide.roads.find((r) => r.id === "R-08");
  assert.equal(r08.status, "CLOSED");

  const s103 = afterMudslide.plan.assignments.find((a) => a.shelterId === "S-103");
  assert.ok(s103.route.edgeIds.includes("R-10"), "Expected S-103 reroute via Valley Crossroad R-10");
  assert.ok(!s103.route.edgeIds.includes("R-08"));
  assert.equal(afterMudslide.verificationReport.allHardConstraintsPassed, true);
});
