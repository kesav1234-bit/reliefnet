const SVG_NS = "http://www.w3.org/2000/svg";

let appState = null;
let activeView = "overview";
let activeAgentFilter = "ALL";
let selectedMapEntity = null;
let heartbeatTimer = null;
let mapMode = "osm";
let leafletMap = null;
let leafletLayerGroup = null;
let hasFitOsmBounds = false;
let lastInspectorHtml =
  "Move your cursor over any shelter, truck, road, or card to inspect & highlight live connections.";
const leafletRefRegistry = {
  roads: new Map(),
  shelters: new Map(),
  vehicles: new Map()
};

function setHoveredEntity({ shelterId = null, vehicleId = null, roadId = null, roadIds = null, inspectorHtml = null } = {}) {
  clearHoveredEntity(false);

  const edgeList = Array.isArray(roadIds) ? roadIds : roadId ? [roadId] : [];

  if (shelterId) {
    document.querySelectorAll(`[data-shelter-id="${shelterId}"]`).forEach((el) => {
      el.classList.add("cross-active");
    });
    const marker = leafletRefRegistry.shelters.get(shelterId);
    marker?.getElement()?.querySelector(".leaflet-node-badge")?.classList.add("cross-active");
  }

  if (vehicleId) {
    document.querySelectorAll(`[data-vehicle-id="${vehicleId}"]`).forEach((el) => {
      el.classList.add("cross-active");
    });
    const marker = leafletRefRegistry.vehicles.get(vehicleId);
    marker?.getElement()?.querySelector(".leaflet-truck-pill")?.classList.add("cross-active");
  }

  for (const rid of edgeList) {
    document.querySelectorAll(`[data-road-id="${rid}"]`).forEach((el) => {
      el.classList.add("cross-active");
    });
    const roadEntry = leafletRefRegistry.roads.get(rid);
    if (roadEntry?.poly) {
      roadEntry.poly.setStyle({ weight: 8, color: "#38bdf8", opacity: 1 });
    }
  }

  if (inspectorHtml) {
    const inspector = document.getElementById("inspector-text");
    if (inspector) inspector.innerHTML = inspectorHtml;
  }
}

function clearHoveredEntity(restoreText = true) {
  document.querySelectorAll(".cross-active").forEach((el) => el.classList.remove("cross-active"));
  for (const roadEntry of leafletRefRegistry.roads.values()) {
    roadEntry.poly.setStyle(roadEntry.baseStyle);
  }
  if (restoreText) {
    const inspector = document.getElementById("inspector-text");
    if (inspector) inspector.innerHTML = lastInspectorHtml;
  }
}

function initCursorInteractivity() {
  const cardSelector =
    ".kpi-card, .exec-item, .fleet-chip-card, .delivery-card, .agent-card, .conflict-card, .shelter-card, .intro-step-card, .pipeline-node, .verif-check-item";

  document.addEventListener("mousemove", (e) => {
    const intro = document.getElementById("intro-overlay");
    if (intro && !intro.classList.contains("hidden")) {
      const px = e.clientX / window.innerWidth - 0.5;
      const py = e.clientY / window.innerHeight - 0.5;
      intro.style.setProperty("--px", px.toFixed(3));
      intro.style.setProperty("--py", py.toFixed(3));
    }

    const card = e.target.closest?.(cardSelector);
    if (!card) return;
    const rect = card.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;
    const rx = ((0.5 - y / rect.height) * 4.5).toFixed(2);
    const ry = ((x / rect.width - 0.5) * 4.5).toFixed(2);
    card.style.setProperty("--mx", `${x.toFixed(1)}px`);
    card.style.setProperty("--my", `${y.toFixed(1)}px`);
    card.style.setProperty("--rx", `${rx}deg`);
    card.style.setProperty("--ry", `${ry}deg`);
  });

  document.addEventListener("mouseout", (e) => {
    const card = e.target.closest?.(cardSelector);
    if (!card) return;
    if (e.relatedTarget && card.contains(e.relatedTarget)) return;
    card.style.setProperty("--rx", "0deg");
    card.style.setProperty("--ry", "0deg");
  });
}

function esc(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function svgEl(tag, attrs = {}) {
  const el = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) {
    el.setAttribute(k, String(v));
  }
  return el;
}

async function apiPost(url, body = {}) {
  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body)
  });
  const data = await res.json();
  if (!res.ok) {
    throw new Error(data.error || `Request failed (${res.status})`);
  }
  return data;
}

async function loadState() {
  const res = await fetch("/api/state");
  appState = await res.json();
  renderAll();
}

/* ==================== ROUTE INTERPOLATION FOR LIVE VEHICLES ==================== */
function buildGeoPointsForRoute(edgeIds, nodeIds, roads, nodes) {
  if (!Array.isArray(edgeIds) || edgeIds.length === 0 || !Array.isArray(nodeIds) || nodeIds.length < 2) {
    return (nodeIds || ["N_DEPOT"]).map((id) => {
      const n = nodes[id] || nodes.N_DEPOT;
      return [n.lat, n.lng];
    });
  }

  const roadById = Object.fromEntries(roads.map((r) => [r.id, r]));
  const points = [];
  for (let i = 0; i < edgeIds.length; i++) {
    const road = roadById[edgeIds[i]];
    const fromNodeId = nodeIds[i];
    if (!road || !Array.isArray(road.waypoints) || road.waypoints.length < 2) {
      const n = nodes[fromNodeId];
      if (n) points.push([n.lat, n.lng]);
      continue;
    }
    const pts = road.from === fromNodeId ? road.waypoints : [...road.waypoints].reverse();
    for (let j = 0; j < pts.length; j++) {
      if (i > 0 && j === 0) continue;
      points.push(pts[j]);
    }
  }
  return points.length > 0 ? points : [[nodes.N_DEPOT.lat, nodes.N_DEPOT.lng]];
}

function interpolateGeoPoints(points, progressPct) {
  if (!Array.isArray(points) || points.length === 0) return [10.815, 79.615];
  if (points.length === 1 || progressPct <= 0) return points[0];
  if (progressPct >= 100) return points[points.length - 1];

  const segs = [];
  let totalLen = 0;
  for (let i = 0; i < points.length - 1; i++) {
    const a = points[i];
    const b = points[i + 1];
    const len = Math.hypot(b[1] - a[1], b[0] - a[0]) || 0.0001;
    segs.push({ a, b, len });
    totalLen += len;
  }

  let target = (progressPct / 100) * totalLen;
  for (const s of segs) {
    if (target <= s.len) {
      const t = target / s.len;
      return [s.a[0] + (s.b[0] - s.a[0]) * t, s.a[1] + (s.b[1] - s.a[1]) * t];
    }
    target -= s.len;
  }
  return points[points.length - 1];
}

function interpolateAlongRoute(nodeIds, progressPct, nodes, useLatLng = false) {
  if (!Array.isArray(nodeIds) || nodeIds.length === 0) {
    const d = nodes.N_DEPOT;
    return useLatLng ? [d.lat, d.lng] : { x: d.x, y: d.y };
  }
  if (nodeIds.length === 1 || progressPct <= 0) {
    const n = nodes[nodeIds[0]] || nodes.N_DEPOT;
    return useLatLng ? [n.lat, n.lng] : { x: n.x, y: n.y };
  }
  if (progressPct >= 100) {
    const n = nodes[nodeIds[nodeIds.length - 1]] || nodes.N_DEPOT;
    return useLatLng ? [n.lat, n.lng] : { x: n.x, y: n.y };
  }

  const segments = [];
  let totalLen = 0;
  for (let i = 0; i < nodeIds.length - 1; i++) {
    const a = nodes[nodeIds[i]];
    const b = nodes[nodeIds[i + 1]];
    if (!a || !b) continue;
    const dx = useLatLng ? b.lng - a.lng : b.x - a.x;
    const dy = useLatLng ? b.lat - a.lat : b.y - a.y;
    const len = Math.hypot(dx, dy) || 0.0001;
    segments.push({ a, b, len });
    totalLen += len;
  }
  if (segments.length === 0) {
    const d = nodes.N_DEPOT;
    return useLatLng ? [d.lat, d.lng] : { x: d.x, y: d.y };
  }

  let targetDist = (progressPct / 100) * totalLen;
  for (const seg of segments) {
    if (targetDist <= seg.len) {
      const t = targetDist / seg.len;
      if (useLatLng) {
        return [seg.a.lat + (seg.b.lat - seg.a.lat) * t, seg.a.lng + (seg.b.lng - seg.a.lng) * t];
      }
      return { x: seg.a.x + (seg.b.x - seg.a.x) * t, y: seg.a.y + (seg.b.y - seg.a.y) * t };
    }
    targetDist -= seg.len;
  }

  const last = nodes[nodeIds[nodeIds.length - 1]];
  return useLatLng ? [last.lat, last.lng] : { x: last.x, y: last.y };
}

/* ==================== WELCOME SCREEN & NAVIGATION ==================== */
function dismissIntro() {
  const overlay = document.getElementById("intro-overlay");
  if (!overlay || overlay.classList.contains("hidden")) return;
  overlay.classList.add("leaving");
  setTimeout(() => {
    overlay.classList.add("hidden");
    overlay.classList.remove("leaving");
    if (leafletMap) {
      leafletMap.invalidateSize();
    }
  }, 540);
}

function startIntroSequence() {
  const overlay = document.getElementById("intro-overlay");
  if (!overlay) return;

  const clone = overlay.cloneNode(true);
  clone.classList.remove("hidden", "leaving");
  overlay.replaceWith(clone);

  const enterBtn = document.getElementById("btn-enter-command");
  if (enterBtn) {
    enterBtn.addEventListener("click", dismissIntro);
  }
}

function switchView(viewName) {
  activeView = viewName;
  document.querySelectorAll(".nav-tab").forEach((btn) => {
    const isTarget = btn.getAttribute("data-view") === viewName;
    btn.classList.toggle("active", isTarget);
    btn.setAttribute("aria-selected", String(isTarget));
  });
  document.querySelectorAll(".view-page").forEach((page) => {
    page.classList.toggle("active", page.id === `view-${viewName}`);
  });
  if (viewName === "overview" && leafletMap) {
    setTimeout(() => leafletMap.invalidateSize(), 60);
  }
}

function setMapMode(mode) {
  const osmAvailable = typeof window.L !== "undefined";
  mapMode = mode === "osm" && osmAvailable ? "osm" : "vector";

  document.getElementById("btn-map-osm").classList.toggle("active", mapMode === "osm");
  document.getElementById("btn-map-vector").classList.toggle("active", mapMode === "vector");
  document.getElementById("osm-map-wrap").classList.toggle("hidden", mapMode !== "osm");
  document.getElementById("vector-map-wrap").classList.toggle("hidden", mapMode !== "vector");

  if (mapMode === "osm" && leafletMap) {
    setTimeout(() => leafletMap.invalidateSize(), 50);
  }
  renderAllMaps();
}

/* ==================== MASTER RENDER ==================== */
function renderAll() {
  if (!appState) return;
  renderHeaderAndAlerts();
  renderOverviewKpis();
  renderLiveFleetRibbon();
  renderAllMaps();
  renderOverviewQueue();
  renderVerificationAndDiff();
  renderDeliveryQueue();
  renderAgentNetworkView();
  renderResourcesView();
  renderOpsConsoleOptions();
}

function renderHeaderAndAlerts() {
  document.getElementById("scenario-title").textContent = appState.simulationMeta.scenarioName;
  document.getElementById("clock-badge").textContent = appState.clock;

  const simPill = document.getElementById("sim-data-pill");
  const isLiveWeather = String(appState.weather?.source || "").includes("Open-Meteo");
  if (simPill) {
    simPill.textContent = isLiveWeather
      ? "LIVE WEATHER API (Open-Meteo) • Fleet & Shelters: SIMULATED"
      : "SIMULATED DEMO DATA — NOT LIVE TELEMETRY";
    simPill.classList.toggle("live-weather", isLiveWeather);
  }

  const stageBadge = document.getElementById("stage-badge");
  const isHazard = appState.hazardStage !== "BASELINE";
  const stageLabelMap = {
    BASELINE: "BASELINE PLAN",
    FLASH_FLOOD_SURGE: "FLASH FLOOD REPLAN",
    MUDSLIDE_RIDGE_R08: "MUDSLIDE REPLAN",
    FIELD_OPERATOR_REPLAN: "FIELD OPS REPLAN",
    RESUPPLY_REPLAN: "RESUPPLY REPLAN"
  };
  stageBadge.textContent = stageLabelMap[appState.hazardStage] || appState.hazardStage.replace(/_/g, " ");
  stageBadge.className = `stage-badge${isHazard ? " hazard" : ""}`;

  document.getElementById("weather-text").textContent =
    `Weather (${appState.weather.updatedMinutesAgo}m ago • ${appState.weather.source}): ${appState.weather.summary}`;

  const pendingCount = appState.plan.assignments.filter(
    (a) => a.approvalStatus !== "APPROVED_DISPATCHED"
  ).length;
  const navBadge = document.getElementById("nav-dispatch-badge");
  navBadge.textContent = pendingCount > 0 ? `${pendingCount} Waiting` : "All Sent";

  const flashUsed = appState.activeHazards.includes("FLASH_FLOOD_SURGE");
  document.getElementById("btn-flash-flood").disabled = flashUsed;

  const step2Status = document.getElementById("step-2-status");
  if (step2Status) {
    step2Status.textContent = flashUsed ? "2. Flash Flood Active ✓" : "2. Simulate Hazard";
    step2Status.classList.toggle("done", flashUsed);
  }

  const stepApproveBtn = document.getElementById("btn-step-approve");
  const step3Status = document.getElementById("step-3-status");
  if (stepApproveBtn) {
    stepApproveBtn.disabled = pendingCount === 0;
    stepApproveBtn.textContent =
      pendingCount === 0 ? "✓ All Trucks Driving Live" : "✅ Approve All Trucks";
  }
  if (step3Status) {
    step3Status.textContent = pendingCount === 0 ? "3. Trucks Dispatched ✓" : "3. Commander Approval";
    step3Status.classList.toggle("done", pendingCount === 0);
  }

  document.getElementById("btn-mudslide").disabled =
    appState.activeHazards.includes("MUDSLIDE_RIDGE_R08");

  const tickNum = appState.liveTelemetry?.tickCount ?? 0;
  document.getElementById("live-heartbeat-badge").innerHTML =
    `<span class="pulse-dot"></span> LIVE GPS SYNC • Pulse #${tickNum}`;

  const alertPills = document.getElementById("alert-pills");
  alertPills.innerHTML = appState.alerts
    .map((a) => {
      const roadMatch = a.id.match(/(R-\d+)/);
      const shelterMatch = a.id.match(/(S-\d+)/);
      const roadAttr = roadMatch ? `data-road-id="${esc(roadMatch[1])}"` : "";
      const shelterAttr = shelterMatch ? `data-shelter-id="${esc(shelterMatch[1])}"` : "";
      return `
      <div class="alert-pill ${esc(a.severity)}" ${roadAttr} ${shelterAttr} data-alert-detail="${esc(
        a.detail
      )}" title="${esc(a.detail)}">
        <span>${a.severity === "CRITICAL" ? "🔴" : "🟠"} ${esc(a.title)}</span>
        <span class="alert-pill-age">(${a.freshnessMinutes}m ago)</span>
      </div>`;
    })
    .join("");

  alertPills.querySelectorAll(".alert-pill").forEach((pill) => {
    pill.addEventListener("mouseenter", () => {
      const roadId = pill.getAttribute("data-road-id");
      const shelterId = pill.getAttribute("data-shelter-id");
      const detail = pill.getAttribute("data-alert-detail");
      setHoveredEntity({
        roadId,
        shelterId,
        inspectorHtml: `<strong>Alert:</strong> ${esc(pill.textContent.trim())} — ${esc(detail)}`
      });
    });
    pill.addEventListener("mouseleave", () => clearHoveredEntity(true));
  });
}

function renderOverviewKpis() {
  const totalPop = appState.shelters.reduce((s, x) => s + x.population, 0);
  const totalVuln = appState.shelters.reduce((s, x) => s + x.vulnerableCount, 0);
  const tier1Count = appState.triageQueue.filter((t) => t.tier === "TIER-1 CRITICAL").length;

  const shortages = appState.inventoryAssessment?.shortages || [];
  const shortageSummary =
    shortages.length > 0
      ? shortages.map((s) => `Short ${s.shortfall} ${s.unit} ${s.label.split(" ")[0]}`).join(" • ")
      : "No stock deficits";

  const closedRoads = appState.roads.filter((r) => r.status === "CLOSED").length;
  const staleCount = appState.situationReport?.staleEntityIds?.length ?? 0;

  const approvedCount = appState.plan.assignments.filter(
    (a) => a.approvalStatus === "APPROVED_DISPATCHED"
  ).length;
  const totalDlv = appState.plan.assignments.length;
  const passedChecks = appState.verificationReport.checks.filter((c) => c.passed).length;

  document.getElementById("overview-kpis").innerHTML = `
    <div class="kpi-card kpi-blue">
      <div>
        <div class="kpi-label">People Needing Help</div>
        <div class="kpi-value info">${totalPop.toLocaleString()}</div>
        <div class="kpi-sub">${totalVuln} high-risk patients &amp; kids (${tier1Count} critical)</div>
      </div>
      <div class="kpi-icon-box" aria-hidden="true">👥</div>
    </div>
    <div class="kpi-card kpi-amber">
      <div>
        <div class="kpi-label">Warehouse Gaps</div>
        <div class="kpi-value ${shortages.length > 0 ? "warning" : "success"}">${shortages.length} Shortages</div>
        <div class="kpi-sub">${esc(shortageSummary)}</div>
      </div>
      <div class="kpi-icon-box" aria-hidden="true">📦</div>
    </div>
    <div class="kpi-card kpi-red">
      <div>
        <div class="kpi-label">Road Closures &amp; Sensors</div>
        <div class="kpi-value ${closedRoads > 1 ? "danger" : "warning"}">${closedRoads} Closed</div>
        <div class="kpi-sub">3/3 Trucks ready • ${staleCount} old radio feed(s)</div>
      </div>
      <div class="kpi-icon-box" aria-hidden="true">🚧</div>
    </div>
    <div class="kpi-card kpi-green">
      <div>
        <div class="kpi-label">Commander Approval</div>
        <div class="kpi-value ${approvedCount === totalDlv ? "success" : "warning"}">${approvedCount} / ${totalDlv} Sent</div>
        <div class="kpi-sub">${passedChecks}/4 safety rules passed</div>
      </div>
      <div class="kpi-icon-box" aria-hidden="true">🛡️</div>
    </div>
  `;
}

function getVehiclePositions() {
  const progressMap = appState.liveTelemetry?.vehicleProgressByDeliveryId || {};
  const list = [];

  for (const dlv of appState.plan.assignments) {
    if (dlv.shelterId === "S-104" && dlv.vehicleId === "VH-03") continue;

    let routeNodeIds = dlv.route?.nodeIds || ["N_DEPOT"];
    let routeEdgeIds = dlv.route?.edgeIds || [];
    let destLabel = dlv.shelterId;
    if (dlv.vehicleId === "VH-03") {
      const s104 = appState.plan.assignments.find((a) => a.shelterId === "S-104");
      if (s104?.route?.nodeIds) routeNodeIds = s104.route.nodeIds;
      if (s104?.route?.edgeIds) routeEdgeIds = s104.route.edgeIds;
      destLabel = "S-103 → S-104";
    }

    const pct = progressMap[dlv.deliveryId] ?? 0;
    const isApproved = dlv.approvalStatus === "APPROVED_DISPATCHED";
    const statusLabel = isApproved
      ? pct >= 100
        ? `Arrived (100%)`
        : `Driving (${pct}%)`
      : `At Depot (Waiting Approval)`;

    const baseSvg = interpolateAlongRoute(routeNodeIds, pct, appState.nodes, false);
    const geoPoints = buildGeoPointsForRoute(routeEdgeIds, routeNodeIds, appState.roads, appState.nodes);
    const baseGeo = interpolateGeoPoints(geoPoints, pct);

    // Offset parked vehicles near depot so pills never stack on top of each other
    const parkOffsets = {
      "VH-01": { dLat: 0.016, dLng: -0.006, dx: 0, dy: -20 },
      "VH-02": { dLat: 0.0, dLng: 0.008, dx: 10, dy: 0 },
      "VH-03": { dLat: -0.016, dLng: -0.004, dx: 0, dy: 20 }
    };
    const off = pct <= 5 ? parkOffsets[dlv.vehicleId] || { dLat: 0, dLng: 0, dx: 0, dy: 0 } : { dLat: 0, dLng: 0, dx: 0, dy: 0 };

    list.push({
      vehicleId: dlv.vehicleId,
      vehicleName: dlv.vehicleName,
      maxWaterCm: dlv.vehicleMaxWaterCm,
      shelterId: dlv.shelterId,
      shelterName: dlv.shelterName,
      destLabel,
      isApproved,
      pct,
      statusLabel,
      nodeIds: routeNodeIds,
      svgPos: { x: baseSvg.x + off.dx, y: baseSvg.y + off.dy },
      geoPos: [baseGeo[0] + off.dLat, baseGeo[1] + off.dLng]
    });
  }
  return list;
}

function renderLiveFleetRibbon() {
  const el = document.getElementById("live-fleet-ribbon");
  if (!el) return;
  const trucks = getVehiclePositions();
  const iconMap = {
    "VH-01": "🛻",
    "VH-02": "🚑",
    "VH-03": "🚛"
  };

  el.innerHTML = trucks
    .map(
      (t) => `
      <div class="fleet-chip-card" data-vehicle-id="${esc(t.vehicleId)}" data-shelter-id="${esc(t.shelterId)}">
        <div class="fleet-chip-top">
          <span>${iconMap[t.vehicleId] || "🚚"} ${esc(t.vehicleId)} → ${esc(t.destLabel)}</span>
          <span style="color:${t.isApproved ? "#4ade80" : "#fcd34d"}">${esc(t.isApproved ? `${t.pct}%` : "READY")}</span>
        </div>
        <div class="fleet-chip-sub">Max water: <strong>${t.maxWaterCm}cm</strong> • ${esc(t.statusLabel)}</div>
        <div class="fleet-mini-bar">
          <div class="fleet-mini-fill ${t.isApproved ? "approved" : ""}" style="width: ${t.isApproved ? Math.max(8, t.pct) : 4}%"></div>
        </div>
      </div>`
    )
    .join("");

  el.querySelectorAll(".fleet-chip-card").forEach((chip) => {
    chip.addEventListener("mouseenter", () => {
      const vehicleId = chip.getAttribute("data-vehicle-id");
      const shelterId = chip.getAttribute("data-shelter-id");
      const t = trucks.find((x) => x.vehicleId === vehicleId);
      const dlv = appState.plan.assignments.find((a) => a.vehicleId === vehicleId);
      setHoveredEntity({
        vehicleId,
        shelterId,
        roadIds: dlv?.route?.edgeIds || [],
        inspectorHtml: t
          ? `<strong>${esc(t.vehicleId)} (${esc(t.vehicleName)})</strong> → ${esc(t.destLabel)} • Max flood: <strong>${t.maxWaterCm}cm</strong> • Status: <strong>${esc(t.statusLabel)}</strong>`
          : null
      });
    });
    chip.addEventListener("mouseleave", () => clearHoveredEntity(true));
  });
}

/* ==================== DUAL REAL-TIME MAP RENDERING ==================== */
function renderAllMaps() {
  renderVectorMap();
  if (typeof window.L !== "undefined") {
    renderLeafletMap();
  } else if (mapMode === "osm") {
    setMapMode("vector");
  }
}

function renderLeafletMap() {
  const L = window.L;
  if (!L) return;

  if (!leafletMap) {
    leafletMap = L.map("osm-map", { zoomControl: true, minZoom: 8, maxZoom: 16 }).setView([10.795, 79.77], 10);
    L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", {
      attribution: "&copy; OpenStreetMap contributors • ReliefNet Simulated Overlay",
      maxZoom: 16,
      keepBuffer: 4,
      updateWhenIdle: false
    }).addTo(leafletMap);
    leafletLayerGroup = L.layerGroup().addTo(leafletMap);

    // Re-measure & re-fit whenever the container size changes (intro closes, tab switches, resize)
    if (typeof ResizeObserver !== "undefined") {
      new ResizeObserver(() => {
        if (!leafletMap) return;
        leafletMap.invalidateSize();
        fitMapToNodesIfReady();
      }).observe(document.getElementById("osm-map"));
    }
  }

  leafletLayerGroup.clearLayers();
  leafletRefRegistry.roads.clear();
  leafletRefRegistry.shelters.clear();
  leafletRefRegistry.vehicles.clear();
  const nodes = appState.nodes;

  const activeEdgeSet = new Set();
  for (const dlv of appState.plan.assignments) {
    for (const eid of dlv.route?.edgeIds || []) {
      activeEdgeSet.add(eid);
    }
  }

  for (const road of appState.roads) {
    const n1 = nodes[road.from];
    const n2 = nodes[road.to];
    if (!n1 || !n2) continue;

    let color = "#22c55e";
    let dashArray = null;
    if (road.status === "CAUTION") color = "#f59e0b";
    if (road.status === "CLOSED") {
      color = "#ef4444";
      dashArray = "8, 8";
    }

    const baseStyle = {
      color,
      weight: activeEdgeSet.has(road.id) && road.status !== "CLOSED" ? 6 : 4,
      opacity: 0.9,
      dashArray
    };

    const latLngLine =
      Array.isArray(road.waypoints) && road.waypoints.length >= 2
        ? road.waypoints
        : [
            [n1.lat, n1.lng],
            [n2.lat, n2.lng]
          ];

    const poly = L.polyline(latLngLine, baseStyle);

    if (activeEdgeSet.has(road.id) && road.status !== "CLOSED") {
      L.polyline(latLngLine, {
        color: "#38bdf8",
        weight: 2.5,
        opacity: 0.95,
        dashArray: "6, 8",
        interactive: false
      }).addTo(leafletLayerGroup);
    }

    const roadSummary =
      `<strong>${esc(road.name)} (${esc(road.id)})</strong> • Status: <b>${esc(road.status)}</b> • Water Depth: <b>${road.floodDepthCm} cm</b> • ` +
      `Confidence: <b>${Math.round(road.confidence * 100)}%</b> (${road.freshnessMinutes}m ago${road.isStale ? " — OLD SENSOR" : ""}) — ${esc(road.hazardNote)}`;

    poly.bindTooltip(`${esc(road.id)}: ${esc(road.status)} (${road.floodDepthCm}cm)`, { sticky: true });
    poly.bindPopup(roadSummary);
    poly.on("mouseover", () => setHoveredEntity({ roadId: road.id, inspectorHtml: roadSummary }));
    poly.on("mouseout", () => clearHoveredEntity(true));
    poly.on("click", () => {
      lastInspectorHtml = roadSummary;
      document.getElementById("inspector-text").innerHTML = roadSummary;
    });

    poly.addTo(leafletLayerGroup);
    leafletRefRegistry.roads.set(road.id, { poly, baseStyle });
  }

  const shelterByNode = Object.fromEntries(appState.shelters.map((s) => [s.nodeId, s]));
  const dlvByShelter = Object.fromEntries(appState.plan.assignments.map((a) => [a.shelterId, a]));

  for (const node of Object.values(nodes)) {
    const shelter = shelterByNode[node.id];
    if (shelter) {
      const dlv = dlvByShelter[shelter.id];
      const badgeColor =
        shelter.urgency >= 5 ? "#dc2626" : shelter.urgency >= 4 ? "#d97706" : "#2563eb";
      const icon = L.divIcon({
        className: "",
        html: `<div class="leaflet-node-badge" data-shelter-id="${esc(shelter.id)}" style="border-color:${badgeColor}">#${dlv?.rank ?? "?"} ${esc(
          shelter.id
        )} (${shelter.population}p)${shelter.freshness.isStale ? " ⚠" : ""}</div>`,
        iconSize: [110, 22],
        iconAnchor: [55, 11]
      });
      const marker = L.marker([node.lat, node.lng], { icon });
      const shelterSummary =
        `<strong>#${dlv?.rank ?? "?"} ${esc(shelter.name)} (${esc(shelter.id)})</strong> • ${shelter.population} people (${shelter.vulnerableCount} high-risk) • ` +
        `Truck: <strong>${esc(dlv?.vehicleId || "N/A")}</strong> • ETA ${dlv?.etaMinutes ?? "?"}m • Report ${shelter.freshness.ageMinutes}m ago`;
      marker.bindTooltip(`${esc(shelter.name)} (${shelter.population}p)`);
      marker.bindPopup(shelterSummary);
      marker.on("mouseover", () =>
        setHoveredEntity({
          shelterId: shelter.id,
          vehicleId: dlv?.vehicleId,
          roadIds: dlv?.route?.edgeIds || [],
          inspectorHtml: shelterSummary
        })
      );
      marker.on("mouseout", () => clearHoveredEntity(true));
      marker.on("click", () => {
        lastInspectorHtml = shelterSummary;
        document.getElementById("inspector-text").innerHTML = shelterSummary;
      });
      marker.addTo(leafletLayerGroup);
      leafletRefRegistry.shelters.set(shelter.id, marker);
    } else if (node.type === "DEPOT") {
      const icon = L.divIcon({
        className: "",
        html: `<div class="leaflet-node-badge" style="background:#1e3a8a;color:#fff;border-color:#fff">🏭 DEPOT HUB</div>`,
        iconSize: [110, 26],
        iconAnchor: [55, 13]
      });
      const depotMarker = L.marker([node.lat, node.lng], { icon }).bindPopup(
        "<strong>District Logistics Hub (Depot)</strong><br/>Starting warehouse for all 3 relief trucks."
      );
      depotMarker.on("mouseover", () =>
        setHoveredEntity({
          inspectorHtml:
            "<strong>District Logistics Hub (Depot)</strong> • Staging hub for VH-01 (Heavy 4x4), VH-02 (Fast Med-Van), and VH-03 (Flatbed)."
        })
      );
      depotMarker.on("mouseout", () => clearHoveredEntity(true));
      depotMarker.addTo(leafletLayerGroup);
    }
  }

  for (const truck of getVehiclePositions()) {
    const icon = L.divIcon({
      className: "",
      html: `<div class="leaflet-truck-pill ${truck.isApproved ? "approved" : ""}" data-vehicle-id="${esc(
        truck.vehicleId
      )}">🚚 ${esc(truck.vehicleId)} ${truck.isApproved ? `${truck.pct}%` : "READY"}</div>`,
      iconSize: [104, 22],
      iconAnchor: [52, 11]
    });
    const marker = L.marker(truck.geoPos, { icon, zIndexOffset: 500 });
    const truckSummary =
      `<strong>${esc(truck.vehicleId)} (${esc(truck.vehicleName)})</strong> → ${esc(truck.shelterName)} • ` +
      `Live GPS: <strong>${esc(truck.statusLabel)}</strong> (Max water: ${truck.maxWaterCm}cm)`;
    marker.bindTooltip(`${esc(truck.vehicleId)} → ${esc(truck.destLabel)} (${esc(truck.statusLabel)})`);
    marker.bindPopup(truckSummary);
    marker.on("mouseover", () => {
      const dlv = appState.plan.assignments.find((a) => a.vehicleId === truck.vehicleId);
      setHoveredEntity({
        vehicleId: truck.vehicleId,
        shelterId: truck.shelterId,
        roadIds: dlv?.route?.edgeIds || [],
        inspectorHtml: truckSummary
      });
    });
    marker.on("mouseout", () => clearHoveredEntity(true));
    marker.on("click", () => {
      lastInspectorHtml = truckSummary;
      document.getElementById("inspector-text").innerHTML = truckSummary;
    });
    marker.addTo(leafletLayerGroup);
    leafletRefRegistry.vehicles.set(truck.vehicleId, marker);
  }

  fitMapToNodesIfReady();
}

function fitMapToNodesIfReady(force = false) {
  if (!leafletMap || !appState) return;
  const el = document.getElementById("osm-map");
  // Only fit once the container is actually visible and has a real size
  if (!el || el.clientWidth < 50 || el.clientHeight < 50) return;
  if (hasFitOsmBounds && !force) return;
  leafletMap.invalidateSize();
  const latLngs = Object.values(appState.nodes).map((n) => [n.lat, n.lng]);
  leafletMap.fitBounds(latLngs, { padding: [40, 40], maxZoom: 11, animate: false });
  hasFitOsmBounds = true;
}

function renderVectorMap() {
  const roadsLayer = document.getElementById("map-roads-layer");
  const activeLayer = document.getElementById("map-active-routes-layer");
  const nodesLayer = document.getElementById("map-nodes-layer");
  const vehiclesLayer = document.getElementById("map-vehicles-layer");
  roadsLayer.innerHTML = "";
  activeLayer.innerHTML = "";
  nodesLayer.innerHTML = "";
  vehiclesLayer.innerHTML = "";

  const nodes = appState.nodes;

  const edgeVehicles = new Map();
  for (const dlv of appState.plan.assignments) {
    if (!dlv.route?.edgeIds) continue;
    for (const eid of dlv.route.edgeIds) {
      if (!edgeVehicles.has(eid)) edgeVehicles.set(eid, new Set());
      edgeVehicles.get(eid).add(dlv.vehicleId);
    }
  }

  for (const road of appState.roads) {
    const n1 = nodes[road.from];
    const n2 = nodes[road.to];
    if (!n1 || !n2) continue;

    const g = svgEl("g", { class: "map-road-group", "data-road-id": road.id });
    const roadSummary =
      `<strong>${esc(road.name)} (${esc(road.id)})</strong> • Status: <strong>${esc(road.status)}</strong> • ` +
      `Water Depth: <strong>${road.floodDepthCm} cm</strong> • Confidence: <strong>${Math.round(road.confidence * 100)}%</strong> ` +
      `(${road.freshnessMinutes}m ago${road.isStale ? " — OLD SENSOR" : ""}) — ${esc(road.hazardNote)}`;
    g.addEventListener("mouseenter", () => setHoveredEntity({ roadId: road.id, inspectorHtml: roadSummary }));
    g.addEventListener("mouseleave", () => clearHoveredEntity(true));
    g.addEventListener("click", () => {
      selectedMapEntity = { type: "ROAD", id: road.id };
      lastInspectorHtml = roadSummary;
      document.getElementById("inspector-text").innerHTML = roadSummary;
      renderVectorMap();
    });

    const isSelected = selectedMapEntity?.type === "ROAD" && selectedMapEntity.id === road.id;
    let strokeColor = "#22c55e";
    let dashArray = "none";
    if (road.status === "CAUTION") strokeColor = "#f59e0b";
    if (road.status === "CLOSED") {
      strokeColor = "#ef4444";
      dashArray = "7 5";
    }

    if (isSelected) {
      g.appendChild(
        svgEl("line", {
          x1: n1.x,
          y1: n1.y,
          x2: n2.x,
          y2: n2.y,
          stroke: "#38bdf8",
          "stroke-width": 12,
          "stroke-opacity": 0.4,
          "stroke-linecap": "round"
        })
      );
    }

    g.appendChild(
      svgEl("line", {
        class: "road-line",
        x1: n1.x,
        y1: n1.y,
        x2: n2.x,
        y2: n2.y,
        stroke: strokeColor,
        "stroke-width": road.status === "CLOSED" ? 3.5 : 5,
        "stroke-dasharray": dashArray,
        "stroke-linecap": "round"
      })
    );

    const assignedSet = edgeVehicles.get(road.id);
    if (assignedSet && road.status !== "CLOSED") {
      activeLayer.appendChild(
        svgEl("line", {
          class: "route-flow-line",
          x1: n1.x,
          y1: n1.y,
          x2: n2.x,
          y2: n2.y,
          stroke: "#7dd3fc",
          "stroke-width": 2.4,
          "stroke-dasharray": "6 4",
          "pointer-events": "none"
        })
      );
    }

    const mx = (n1.x + n2.x) / 2;
    const my = (n1.y + n2.y) / 2;
    const labelText =
      road.status === "CLOSED"
        ? `${road.id} CLOSED ${road.floodDepthCm}cm`
        : `${road.id}: ${road.floodDepthCm}cm${assignedSet ? ` [${Array.from(assignedSet).join(",")}]` : ""}`;
    const pillWidth = Math.max(70, labelText.length * 5.8 + 12);

    g.appendChild(
      svgEl("rect", {
        x: mx - pillWidth / 2,
        y: my - 9,
        width: pillWidth,
        height: 18,
        rx: 5,
        fill: road.status === "CLOSED" ? "#450a0a" : "#0b1322",
        stroke: road.isStale ? "#c084fc" : strokeColor,
        "stroke-width": 1.2
      })
    );

    const txt = svgEl("text", {
      x: mx,
      y: my + 3,
      "text-anchor": "middle",
      "font-size": 9.5,
      "font-weight": 800,
      fill: road.status === "CLOSED" ? "#fecaca" : "#e2e8f0"
    });
    txt.textContent = labelText;
    g.appendChild(txt);

    roadsLayer.appendChild(g);
  }

  const shelterByNode = Object.fromEntries(appState.shelters.map((s) => [s.nodeId, s]));
  const dlvByShelter = Object.fromEntries(appState.plan.assignments.map((a) => [a.shelterId, a]));

  for (const node of Object.values(nodes)) {
    const g = svgEl("g", { class: "map-node-group" });
    const shelter = shelterByNode[node.id];

    if (shelter) {
      const dlv = dlvByShelter[shelter.id];
      g.setAttribute("data-shelter-id", shelter.id);
      const shelterSummary =
        `<strong>${esc(shelter.name)} (${esc(shelter.id)})</strong> • ${shelter.population} people (${shelter.vulnerableCount} vulnerable) • ` +
        `Assigned: <strong>${esc(dlv?.vehicleId || "N/A")}</strong> • Report: <strong>${shelter.freshness.ageMinutes}m ago</strong>`;
      g.addEventListener("mouseenter", () =>
        setHoveredEntity({
          shelterId: shelter.id,
          vehicleId: dlv?.vehicleId,
          roadIds: dlv?.route?.edgeIds || [],
          inspectorHtml: shelterSummary
        })
      );
      g.addEventListener("mouseleave", () => clearHoveredEntity(true));
      g.addEventListener("click", () => {
        selectedMapEntity = { type: "SHELTER", id: shelter.id };
        lastInspectorHtml = shelterSummary;
        document.getElementById("inspector-text").innerHTML = shelterSummary;
        renderVectorMap();
      });

      const ringColor =
        shelter.urgency >= 5 ? "#ef4444" : shelter.urgency >= 4 ? "#f59e0b" : "#38bdf8";

      g.appendChild(
        svgEl("circle", {
          cx: node.x,
          cy: node.y,
          r: 22,
          fill: "none",
          stroke: ringColor,
          "stroke-width": 2,
          "stroke-dasharray": shelter.freshness.isStale ? "4 3" : "none"
        })
      );

      g.appendChild(
        svgEl("circle", {
          cx: node.x,
          cy: node.y,
          r: 15,
          fill: "#0f172a",
          stroke: ringColor,
          "stroke-width": 2.8
        })
      );

      const codeTxt = svgEl("text", {
        x: node.x,
        y: node.y + 3.5,
        "text-anchor": "middle",
        "font-size": 9.5,
        "font-weight": 800,
        fill: "#f8fafc"
      });
      codeTxt.textContent = shelter.id;
      g.appendChild(codeTxt);

      const nameTxt = svgEl("text", {
        x: node.x,
        y: node.y + 34,
        "text-anchor": "middle",
        "font-size": 10.5,
        "font-weight": 800,
        fill: "#e2e8f0"
      });
      nameTxt.textContent = `#${dlv?.rank ?? "?"} ${shelter.name.split(" ")[0]} (${shelter.population}p)`;
      g.appendChild(nameTxt);

      if (shelter.freshness.isStale) {
        const staleBadge = svgEl("text", {
          x: node.x,
          y: node.y - 26,
          "text-anchor": "middle",
          "font-size": 9.5,
          "font-weight": 800,
          fill: "#fde68a"
        });
        staleBadge.textContent = `OLD REPORT ${shelter.freshness.ageMinutes}m`;
        g.appendChild(staleBadge);
      }
    } else if (node.type === "DEPOT") {
      g.addEventListener("click", () => {
        document.getElementById("inspector-text").innerHTML =
          `<strong>District Logistics Hub (Depot)</strong> • Starting warehouse for VH-01 (Heavy 4x4), VH-02 (Fast Med-Van), and VH-03 (Flatbed).`;
      });

      g.appendChild(
        svgEl("rect", {
          x: node.x - 21,
          y: node.y - 21,
          width: 42,
          height: 42,
          rx: 9,
          fill: "#0c4a6e",
          stroke: "#38bdf8",
          "stroke-width": 2.5
        })
      );

      const dTxt = svgEl("text", {
        x: node.x,
        y: node.y + 4,
        "text-anchor": "middle",
        "font-size": 10.5,
        "font-weight": 900,
        fill: "#e0f2fe"
      });
      dTxt.textContent = "DEPOT";
      g.appendChild(dTxt);

      const dSub = svgEl("text", {
        x: node.x,
        y: node.y + 35,
        "text-anchor": "middle",
        "font-size": 10,
        "font-weight": 800,
        fill: "#7dd3fc"
      });
      dSub.textContent = "Warehouse Hub";
      g.appendChild(dSub);
    } else {
      g.appendChild(
        svgEl("circle", {
          cx: node.x,
          cy: node.y,
          r: 6.5,
          fill: "#1e293b",
          stroke: "#64748b",
          "stroke-width": 2
        })
      );
      const jTxt = svgEl("text", {
        x: node.x,
        y: node.y - 11,
        "text-anchor": "middle",
        "font-size": 9,
        "font-weight": 700,
        fill: "#94a3b8"
      });
      jTxt.textContent = node.name.replace(" Junction", "");
      g.appendChild(jTxt);
    }

    nodesLayer.appendChild(g);
  }

  for (const truck of getVehiclePositions()) {
    const tg = svgEl("g", { class: "map-node-group", "data-vehicle-id": truck.vehicleId });
    const truckSummary =
      `<strong>${esc(truck.vehicleId)} (${esc(truck.vehicleName)})</strong> → ${esc(truck.shelterName)} • ` +
      `Live Progress: <strong>${esc(truck.statusLabel)}</strong>`;
    tg.addEventListener("mouseenter", () => {
      const dlv = appState.plan.assignments.find((a) => a.vehicleId === truck.vehicleId);
      setHoveredEntity({
        vehicleId: truck.vehicleId,
        shelterId: truck.shelterId,
        roadIds: dlv?.route?.edgeIds || [],
        inspectorHtml: truckSummary
      });
    });
    tg.addEventListener("mouseleave", () => clearHoveredEntity(true));
    tg.addEventListener("click", () => {
      lastInspectorHtml = truckSummary;
      document.getElementById("inspector-text").innerHTML = truckSummary;
    });

    tg.appendChild(
      svgEl("rect", {
        x: truck.svgPos.x - 24,
        y: truck.svgPos.y - 26,
        width: 48,
        height: 17,
        rx: 8,
        fill: truck.isApproved ? "#16a34a" : "#2563eb",
        stroke: "#ffffff",
        "stroke-width": 1.8
      })
    );

    const tTxt = svgEl("text", {
      x: truck.svgPos.x,
      y: truck.svgPos.y - 14.5,
      "text-anchor": "middle",
      "font-size": 9,
      "font-weight": 800,
      fill: "#ffffff"
    });
    tTxt.textContent = truck.isApproved ? `${truck.vehicleId} ${truck.pct}%` : truck.vehicleId;
    tg.appendChild(tTxt);

    vehiclesLayer.appendChild(tg);
  }
}

function renderOverviewQueue() {
  const diff = appState.planDiff;
  const ovDiff = document.getElementById("overview-diff-banner");
  if (diff && diff.changesCount > 0) {
    ovDiff.classList.remove("hidden");
    document.getElementById("overview-diff-title").textContent =
      `Updated at ${diff.newClock}: ${diff.changesCount} Shelters Replanned Automatically`;
    document.getElementById("overview-diff-list").innerHTML = diff.changes
      .map((ch) => `<div class="diff-item"><strong>${esc(ch.shelterId)} (${esc(ch.shelterName)}):</strong> ${esc(ch.changes.join(" • "))}</div>`)
      .join("");
  } else {
    ovDiff.classList.add("hidden");
  }

  const pendingCount = appState.plan.assignments.filter(
    (a) => a.approvalStatus !== "APPROVED_DISPATCHED"
  ).length;
  const approveAllBtn = document.getElementById("btn-overview-approve-all");
  approveAllBtn.disabled = pendingCount === 0;
  approveAllBtn.textContent =
    pendingCount === 0 ? "✓ All Sent" : `✅ Approve All (${pendingCount})`;

  const progressMap = appState.liveTelemetry?.vehicleProgressByDeliveryId || {};

  document.getElementById("overview-queue").innerHTML = appState.plan.assignments
    .map((dlv) => {
      const isApproved = dlv.approvalStatus === "APPROVED_DISPATCHED";
      const pct = progressMap[dlv.deliveryId] ?? 0;
      const tierClass = dlv.tier.startsWith("TIER-1")
        ? "tier-1"
        : dlv.tier.startsWith("TIER-2")
          ? "tier-2"
          : "tier-3";
      const gaugeColor = dlv.tier.startsWith("TIER-1")
        ? "#ef4444"
        : dlv.tier.startsWith("TIER-2")
          ? "#f59e0b"
          : "#38bdf8";

      const whySimple =
        dlv.hazardAlert
          ? `SOS: ${dlv.hazardAlert}.`
          : `${dlv.population} people (${dlv.vulnerableCount} vulnerable) • ${dlv.survivalWindowHours}h window.`;

      return `
      <div class="exec-item ${tierClass} ${isApproved ? "approved" : ""}" data-shelter-id="${esc(
        dlv.shelterId
      )}" data-vehicle-id="${esc(dlv.vehicleId)}" data-road-ids="${esc((dlv.route?.edgeIds || []).join(","))}">
        <div class="exec-left">
          <div class="score-gauge" style="--pct:${dlv.triageScore}; --gauge-color:${gaugeColor}">
            <div class="score-gauge-inner">${dlv.triageScore}</div>
          </div>
          <div style="min-width:0">
            <div class="exec-title-row">
              <span class="rank-badge">#${dlv.rank}</span>
              <span class="exec-shelter">${esc(dlv.shelterName)}</span>
              <span class="freshness-tag ${dlv.freshness.isStale ? "stale" : "fresh"}">
                ${dlv.freshness.isStale ? `Old Radio (${dlv.freshness.ageMinutes}m)` : `Fresh (${dlv.freshness.ageMinutes}m)`}
              </span>
            </div>
            <div class="exec-meta">
              <strong>${esc(dlv.vehicleId)}</strong> → <strong>ETA ${dlv.etaMinutes ?? "?"}m</strong> via ${esc(dlv.route?.routeLabel || "No route")}
            </div>
            <div class="exec-reason-line">
              ${esc(whySimple)} Route water ${dlv.route?.maxFloodCm ?? 0}cm (truck limit ${dlv.vehicleMaxWaterCm}cm).
            </div>
            <div class="exec-supply-row">
              <span class="mini-pill">💧 ${dlv.allocated.water_liters}L</span>
              <span class="mini-pill">💊 ${dlv.allocated.medical_packs} Meds</span>
              <span class="mini-pill">🍱 ${dlv.allocated.food_kits} Food</span>
              <span class="mini-pill">🛏️ ${dlv.allocated.blankets} Blankets</span>
            </div>
            ${
              isApproved
                ? `<div class="exec-transit-bar">🚚 Live GPS: ${pct >= 100 ? "Arrived (100%)" : `${pct}% along route`}</div>`
                : ""
            }
          </div>
        </div>
        <div class="exec-right">
          ${
            isApproved
              ? `<span class="approved-stamp">✓ Sent Live</span>`
              : `<button class="btn btn-quick-approve" data-quick-approve="${esc(dlv.deliveryId)}" type="button">✓ Approve &amp; Send</button>
                 <button class="link-btn" data-inspect-dispatch type="button">Manifest →</button>`
          }
        </div>
      </div>`;
    })
    .join("");

  document.querySelectorAll("[data-quick-approve]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const deliveryId = btn.getAttribute("data-quick-approve");
      try {
        btn.disabled = true;
        appState = await apiPost("/api/approve", {
          deliveryId,
          operatorName: document.getElementById("modal-operator-name")?.value || "Commander K. Rao",
          acknowledgedWarnings: true
        });
        renderAll();
      } catch (err) {
        console.error(err);
        btn.disabled = false;
      }
    });
  });

  document.querySelectorAll("[data-inspect-dispatch]").forEach((btn) => {
    btn.addEventListener("click", () => switchView("dispatch"));
  });

  document.querySelectorAll("#overview-queue .exec-item").forEach((item) => {
    item.addEventListener("mouseenter", () => {
      const shelterId = item.getAttribute("data-shelter-id");
      const vehicleId = item.getAttribute("data-vehicle-id");
      const roadIds = (item.getAttribute("data-road-ids") || "").split(",").filter(Boolean);
      const dlv = appState.plan.assignments.find((a) => a.shelterId === shelterId);
      setHoveredEntity({
        shelterId,
        vehicleId,
        roadIds,
        inspectorHtml: dlv
          ? `<strong>#${dlv.rank} ${esc(dlv.shelterName)} (${esc(dlv.shelterId)})</strong> • Truck: <strong>${esc(
              dlv.vehicleId
            )}</strong> • Route: ${esc(dlv.route?.routeLabel || "None")} • ETA <strong>${dlv.etaMinutes ?? "?"}m</strong>`
          : null
      });
    });
    item.addEventListener("mouseleave", () => clearHoveredEntity(true));
  });
}

/* ==================== VIEW 2: DELIVERY PLAN & SAFETY AUDIT ==================== */
function renderVerificationAndDiff() {
  const verif = appState.verificationReport;
  const badge = document.getElementById("verif-status-badge");
  badge.textContent = verif.overallStatus.replace(/_/g, " ");
  badge.className = `verif-badge${verif.overallStatus === "VERIFIED_CLEAR" ? " clear" : ""}`;

  document.getElementById("verif-safety-notice").textContent = verif.safetyNotice;

  document.getElementById("verif-checks").innerHTML = verif.checks
    .map(
      (c) => `
      <div class="verif-check-item">
        <div class="verif-check-head ${c.passed ? "" : "fail"}">
          <span>${c.passed ? "✓" : "✕"}</span>
          <span>${esc(c.label)}</span>
        </div>
        <div class="verif-check-detail">${esc(c.detail)}</div>
      </div>`
    )
    .join("");

  const pendingCount = appState.plan.assignments.filter(
    (a) => a.approvalStatus !== "APPROVED_DISPATCHED"
  ).length;
  const batchBtn = document.getElementById("btn-open-batch-modal");
  batchBtn.disabled = pendingCount === 0;
  batchBtn.textContent =
    pendingCount === 0 ? "✓ All Dispatches Authorized" : `✅ Review & Approve All (${pendingCount} Waiting)`;

  const diffBanner = document.getElementById("plan-diff-banner");
  const diff = appState.planDiff;
  if (diff && diff.changesCount > 0) {
    diffBanner.classList.remove("hidden");
    document.getElementById("diff-title").textContent =
      `Replan Changes (${diff.previousClock} → ${diff.newClock} • ${diff.changesCount} Delivery Updates)`;
    document.getElementById("diff-list").innerHTML = diff.changes
      .map(
        (ch) => `
        <div class="diff-item">
          <strong>${esc(ch.shelterId)} (${esc(ch.shelterName)}):</strong> ${esc(ch.changes.join(" | "))}
        </div>`
      )
      .join("");
  } else {
    diffBanner.classList.add("hidden");
  }
}

function renderDeliveryQueue() {
  const container = document.getElementById("delivery-queue");
  const approvedCount = appState.plan.assignments.filter(
    (a) => a.approvalStatus === "APPROVED_DISPATCHED"
  ).length;
  document.getElementById("queue-stats").textContent =
    `${approvedCount}/${appState.plan.assignments.length} Authorized`;

  container.innerHTML = appState.plan.assignments
    .map((dlv) => {
      const isApproved = dlv.approvalStatus === "APPROVED_DISPATCHED";
      const tierClass = dlv.tier.startsWith("TIER-1")
        ? "tier-1"
        : dlv.tier.startsWith("TIER-2")
          ? "tier-2"
          : "tier-3";
      const tierKey = dlv.tier.split(" ")[0];
      const freshStatus = dlv.freshness.isStale ? "stale" : dlv.freshness.ageMinutes <= 10 ? "fresh" : "moderate";

      const supplySpecs = appState.supplySpecs;
      const chips = Object.keys(supplySpecs)
        .map((key) => {
          const spec = supplySpecs[key];
          const alloc = dlv.allocated[key] || 0;
          const req = dlv.requested[key] || 0;
          const partial = alloc < req;
          return `<span class="supply-chip ${partial ? "partial" : ""}">
            ${esc(spec.label.split(" ")[0])}: <strong>${alloc}</strong>/${req} ${esc(spec.unit)}
          </span>`;
        })
        .join("");

      const warningsHtml =
        dlv.verificationWarnings?.length > 0
          ? `<div class="dlv-warnings">⚠ <strong>Safety Advisories:</strong> ${esc(dlv.verificationWarnings.join(" • "))}</div>`
          : "";

      const surgeHtml = dlv.hazardAlert
        ? `<div class="dlv-surge-alert">🚨 <strong>EMERGENCY SURGE:</strong> ${esc(dlv.hazardAlert)}</div>`
        : "";

      const approvalControl = isApproved
        ? `<div class="approved-stamp">✓ DISPATCH AUTHORIZED by ${esc(dlv.approvalMeta.operatorName)} (${esc(
            new Date(dlv.approvalMeta.approvedAt).toLocaleTimeString()
          )})</div>`
        : `
          <label class="ack-inline">
            ${
              dlv.requiresAcknowledgement
                ? `<input type="checkbox" class="single-ack-checkbox" data-dlv="${esc(dlv.deliveryId)}" checked />
                   <span>Advisory warnings reviewed</span>`
                : `<span>Ready for commander sign-off</span>`
            }
          </label>
          <button class="btn btn-approve-single" data-approve-id="${esc(dlv.deliveryId)}" type="button">
            Authorize Dispatch
          </button>`;

      return `
      <article class="delivery-card ${tierClass} ${isApproved ? "approved" : ""}">
        <div>
          <div class="dlv-header">
            <div class="dlv-title-group">
              <span class="rank-badge">#${dlv.rank}</span>
              <span class="dlv-shelter-name">${esc(dlv.shelterName)} (${esc(dlv.shelterId)})</span>
              <span class="tier-pill ${esc(tierKey)}">${esc(dlv.tier)}</span>
              <span class="freshness-tag ${freshStatus}">
                ${dlv.freshness.isStale ? `OLD REPORT ${dlv.freshness.ageMinutes}m` : `Fresh ${dlv.freshness.ageMinutes}m`}
              </span>
            </div>
            <div class="triage-score-box" title="Urgency ${dlv.triageBreakdown.urgencyPts} + Vulnerability ${dlv.triageBreakdown.vulnerabilityPts} + Pop ${dlv.triageBreakdown.populationPts} + Window ${dlv.triageBreakdown.timeWindowPts}">
              <div class="score-val">${dlv.triageScore} <span style="font-size:11px;color:#94a3b8">/100</span></div>
              <div class="score-sub">Priority Score</div>
            </div>
          </div>

          ${surgeHtml}

          <div class="dlv-reason"><strong>Why this rank:</strong> ${esc(dlv.triageReason)}</div>

          <div class="dlv-meta-grid">
            <div class="dlv-box">
              <div class="dlv-box-label">Assigned Truck &amp; Water Clearance</div>
              <div><strong>${esc(dlv.vehicleId)}</strong> (${esc(dlv.vehicleName)})</div>
              <div>Load: <strong>${dlv.weightKg}/${dlv.vehicleCapacityKg} kg</strong> (${dlv.utilizationPct}%) • Flood Max: <strong>${dlv.route?.maxFloodCm ?? 0}cm / ${dlv.vehicleMaxWaterCm}cm</strong></div>
            </div>
            <div class="dlv-box">
              <div class="dlv-box-label">Safe Route, Fallback &amp; ETA</div>
              <div><strong>${esc(dlv.route?.routeLabel || "No Route")}</strong> (${dlv.route?.distanceKm ?? 0} km • <strong>ETA ${dlv.etaMinutes ?? "?"} min</strong>)</div>
              <div style="color:#94a3b8">
                Confidence: <strong>${Math.round(dlv.routeConfidence * 100)}%</strong> • Fallback: ${esc(
                  dlv.alternativeRoute ? `${dlv.alternativeRoute.routeLabel} (${dlv.alternativeRoute.etaMinutes}m)` : "None without 4x4 escort"
                )}
              </div>
            </div>
          </div>

          <div class="supply-chips">${chips}</div>
          ${dlv.routeNote ? `<div style="font-size:12px;color:#93c5fd;margin-bottom:6px">ℹ ${esc(dlv.routeNote)}</div>` : ""}
          ${warningsHtml}
        </div>

        <div class="dlv-approval-row">
          ${approvalControl}
        </div>
      </article>`;
    })
    .join("");

  container.querySelectorAll("[data-approve-id]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const deliveryId = btn.getAttribute("data-approve-id");
      const dlv = appState.plan.assignments.find((a) => a.deliveryId === deliveryId);
      const ackCheckbox = container.querySelector(`.single-ack-checkbox[data-dlv="${deliveryId}"]`);
      const acknowledgedWarnings = dlv?.requiresAcknowledgement ? Boolean(ackCheckbox?.checked) : true;
      if (dlv?.requiresAcknowledgement && !acknowledgedWarnings) {
        const ackLabel = ackCheckbox?.closest("label");
        if (ackLabel) {
          ackLabel.style.color = "#dc2626";
          ackLabel.style.fontWeight = "800";
          const span = ackLabel.querySelector("span");
          if (span) span.textContent = "Please check this box to confirm advisory review";
        }
        return;
      }
      try {
        btn.disabled = true;
        appState = await apiPost("/api/approve", {
          deliveryId,
          operatorName: document.getElementById("modal-operator-name").value || "Commander K. Rao",
          acknowledgedWarnings
        });
        renderAll();
      } catch (err) {
        console.error(err);
        btn.disabled = false;
      }
    });
  });
}

/* ==================== VIEW 3: HOW AI DECIDED (6 AGENTS) ==================== */
function renderAgentNetworkView() {
  const stepper = document.getElementById("agent-pipeline-stepper");
  stepper.innerHTML = appState.agentFeed
    .map(
      (entry) => `
      <div class="pipeline-node ${activeAgentFilter === entry.agentId ? "active" : ""}" data-step-agent="${esc(entry.agentId)}">
        <div class="pipeline-node-title">${esc(entry.agentName)}</div>
        <div class="pipeline-node-sub">Conf: ${Math.round(entry.confidence * 100)}% • ${esc(entry.clock)}</div>
      </div>`
    )
    .join("");

  stepper.querySelectorAll("[data-step-agent]").forEach((el) => {
    el.addEventListener("click", () => {
      activeAgentFilter = el.getAttribute("data-step-agent");
      document.querySelectorAll(".tab-btn").forEach((b) => {
        b.classList.toggle("active", b.getAttribute("data-filter") === activeAgentFilter);
      });
      renderAgentNetworkView();
    });
  });

  const conflictsContainer = document.getElementById("conflicts-container");
  const feedList = document.getElementById("agent-feed-list");

  const showConflicts = activeAgentFilter === "ALL" || activeAgentFilter === "CONFLICTS";
  const conflicts = appState.plan.conflictsResolved || [];

  conflictsContainer.innerHTML = showConflicts
    ? conflicts
        .map(
          (c) => `
        <div class="conflict-card">
          <span class="conflict-tag">CONFLICT RESOLVED • ${esc(c.agentsInvolved.join(" ↔ "))}</span>
          <h4>${esc(c.title)}</h4>
          <p><strong>The Problem:</strong> ${esc(c.conflict)}</p>
          <p><strong>How AI Solved It:</strong> ${esc(c.resolution)}</p>
        </div>`
        )
        .join("")
    : "";

  const feedEntries =
    activeAgentFilter === "CONFLICTS"
      ? []
      : appState.agentFeed.filter(
          (entry) => activeAgentFilter === "ALL" || entry.agentId === activeAgentFilter
        );

  feedList.innerHTML = feedEntries
    .map(
      (entry) => `
      <div class="agent-card">
        <div class="agent-card-head">
          <div>
            <div class="agent-name">${esc(entry.agentName)}</div>
            <div class="agent-role">${esc(entry.role)} • ${esc(entry.clock)}</div>
          </div>
          <span class="freshness-tag ${entry.confidence < 0.8 ? "stale" : "fresh"}">
            Confidence ${Math.round(entry.confidence * 100)}%
          </span>
        </div>
        <div class="agent-body">${esc(entry.reasoning)}</div>
        <div class="agent-meta-row">
          <div><strong>What it read:</strong> ${esc(entry.inputs.join(" • "))}</div>
          <div><strong>Decision:</strong> ${esc(entry.outputSummary)}</div>
          <div><strong>Passed next to →</strong> ${esc(entry.handoffTo)}</div>
          <div><strong>Data Age:</strong> ${esc(entry.freshnessLabel)}</div>
        </div>
      </div>`
    )
    .join("");
}

/* ==================== VIEW 4: SUPPLIES, TRUCKS & SHELTERS ==================== */
function renderResourcesView() {
  const items = Object.values(appState.inventoryAssessment.items);
  const dispatched = appState.plan.totalDispatched;

  document.getElementById("inventory-list").innerHTML = items
    .map((item) => {
      const used = dispatched[item.key] || 0;
      const pctOfStock = item.available > 0 ? Math.min(100, Math.round((used / item.available) * 100)) : 0;
      return `
      <div class="inv-row">
        <div class="inv-top">
          <span class="inv-label">${esc(item.label)}</span>
          <span class="inv-badge ${esc(item.status)}">
            ${item.shortfall > 0 ? `SHORTAGE -${item.shortfall} ${esc(item.unit)}` : `ENOUGH (+${item.surplus} ${esc(item.unit)})`}
          </span>
        </div>
        <div class="progress-track">
          <div class="progress-fill ${item.shortfall > 0 ? "shortage" : "full"}" style="width: ${pctOfStock}%"></div>
        </div>
        <div class="inv-meta">
          <span>Sending: <strong>${used}</strong> / Warehouse Stock: <strong>${item.available} ${esc(item.unit)}</strong></span>
          <span>Shelters Need: ${item.totalRequested} ${esc(item.unit)}</span>
        </div>
      </div>`;
    })
    .join("");

  document.getElementById("fleet-list").innerHTML = appState.vehicles
    .map((v) => {
      const assigned = appState.plan.assignments.filter((a) => a.vehicleId === v.id);
      const loadKg = assigned.reduce((sum, a) => sum + a.weightKg, 0);
      const pct = Math.min(100, Math.round((loadKg / v.capacityKg) * 100));
      const targets = assigned.map((a) => a.shelterId).join(" → ") || "Standby";

      return `
      <div class="fleet-row">
        <div class="fleet-top">
          <span class="fleet-name">${esc(v.id)} • ${esc(v.name)}</span>
          <span class="freshness-tag ${v.status === "DISPATCH_AUTHORIZED" ? "fresh" : "moderate"}">${esc(v.status.replace(/_/g, " "))}</span>
        </div>
        <div class="progress-track">
          <div class="progress-fill" style="width: ${pct}%"></div>
        </div>
        <div class="fleet-meta">
          <span>Route To: <strong>${esc(targets)}</strong> • Cargo: ${Math.round(loadKg)}/${v.capacityKg} kg (${pct}%)</span>
          <span>Safe Flood Depth: <strong>${v.maxWaterDepthCm}cm</strong> • ${v.speedKmh} km/h</span>
        </div>
      </div>`;
    })
    .join("");

  document.getElementById("shelters-list").innerHTML = appState.shelters
    .map((s) => {
      const freshCls = s.freshness.isStale ? "stale" : s.freshness.ageMinutes <= 10 ? "fresh" : "moderate";
      return `
      <div class="shelter-card">
        <div style="display:flex;justify-content:space-between;align-items:center;gap:6px">
          <span class="rank-badge">${esc(s.id)}</span>
          <span class="freshness-tag ${freshCls}">
            ${s.freshness.isStale ? `OLD REPORT ${s.freshness.ageMinutes}m` : `Fresh ${s.freshness.ageMinutes}m`}
          </span>
        </div>
        <h3>${esc(s.name)}</h3>
        <p style="font-size:12px;color:#cbd5e1;margin-bottom:6px">${esc(s.vulnerabilityNotes)}</p>
        <div style="font-size:12px">
          <div>People: <strong>${s.population}</strong> (${s.vulnerableCount} vulnerable)</div>
          <div>Urgency: <strong>${s.urgency}/5</strong> • Time Window: <strong>${s.survivalWindowHours}h</strong></div>
          <div style="color:#94a3b8;margin-top:4px;font-size:11px">Source: ${esc(s.freshness.source)}</div>
        </div>
      </div>`;
    })
    .join("");
}

function renderOpsConsoleOptions() {
  const roadSelect = document.getElementById("ops-road-id");
  const shelterSelect = document.getElementById("ops-shelter-id");
  if (!roadSelect || !shelterSelect) return;

  const prevRoad = roadSelect.value;
  roadSelect.innerHTML = appState.roads
    .map((r) => `<option value="${esc(r.id)}">${esc(r.id)} • ${esc(r.name)} (${esc(r.status)}, ${r.floodDepthCm}cm)</option>`)
    .join("");
  if (prevRoad && appState.roads.some((r) => r.id === prevRoad)) {
    roadSelect.value = prevRoad;
  }

  const prevShelter = shelterSelect.value;
  shelterSelect.innerHTML = appState.shelters
    .map((s) => `<option value="${esc(s.id)}">${esc(s.id)} • ${esc(s.name)} (Urg ${s.urgency})</option>`)
    .join("");
  if (prevShelter && appState.shelters.some((s) => s.id === prevShelter)) {
    shelterSelect.value = prevShelter;
  }
}

/* ==================== CONTROLS & LIVE GPS HEARTBEAT ==================== */
function openApprovalModal() {
  const modal = document.getElementById("approval-modal");
  const advisories = appState.verificationReport.advisories || [];
  const box = document.getElementById("modal-advisories-box");
  box.innerHTML =
    advisories.length > 0
      ? `<strong>Safety Advisories Requiring Commander Sign-Off:</strong><ul style="margin:5px 0 0 18px">${advisories
          .map((a) => `<li>${esc(a)}</li>`)
          .join("")}</ul>`
      : "All route & telemetry checks clear.";
  document.getElementById("modal-ack-checkbox").checked = true;
  document.getElementById("modal-error").classList.add("hidden");
  modal.classList.remove("hidden");
}

async function triggerFlashFlood() {
  appState = await apiPost("/api/replan", { hazardType: "FLASH_FLOOD_SURGE" });
  renderAll();
}

function startLiveHeartbeat() {
  if (heartbeatTimer) clearInterval(heartbeatTimer);
  heartbeatTimer = setInterval(async () => {
    try {
      appState = await apiPost("/api/tick", {});
      renderHeaderAndAlerts();
      renderLiveFleetRibbon();
      renderAllMaps();
      renderOverviewQueue();
    } catch {
      // Ignore transient network pause if server stops
    }
  }, 2400);
}

function setupControls() {
  document.querySelectorAll(".nav-tab").forEach((btn) => {
    btn.addEventListener("click", () => switchView(btn.getAttribute("data-view")));
  });

  document.querySelectorAll("[data-jump-view]").forEach((btn) => {
    btn.addEventListener("click", () => switchView(btn.getAttribute("data-jump-view")));
  });

  document.getElementById("btn-map-osm").addEventListener("click", () => setMapMode("osm"));
  document.getElementById("btn-map-vector").addEventListener("click", () => setMapMode("vector"));

  document.getElementById("btn-replay-intro").addEventListener("click", startIntroSequence);
  document.getElementById("btn-flash-flood").addEventListener("click", triggerFlashFlood);
  document.getElementById("btn-step-flash-flood")?.addEventListener("click", triggerFlashFlood);

  document.getElementById("btn-mudslide").addEventListener("click", async () => {
    appState = await apiPost("/api/replan", { hazardType: "MUDSLIDE_RIDGE_R08" });
    renderAll();
  });

  document.getElementById("btn-reset").addEventListener("click", async () => {
    appState = await apiPost("/api/reset", {});
    selectedMapEntity = null;
    lastInspectorHtml =
      "Move your cursor over any shelter, truck, road, or card to inspect & highlight live connections.";
    document.getElementById("inspector-text").textContent = lastInspectorHtml;
    const tag = document.getElementById("ops-status-tag");
    if (tag) tag.textContent = "Reset to Baseline Demo";
    renderAll();
  });

  document.getElementById("btn-live-weather")?.addEventListener("click", async () => {
    const btn = document.getElementById("btn-live-weather");
    const tag = document.getElementById("ops-status-tag");
    try {
      btn.disabled = true;
      btn.textContent = "🌐 Fetching Live Weather...";
      const url =
        "https://api.open-meteo.com/v1/forecast?latitude=10.79&longitude=79.82&current=temperature_2m,precipitation,rain,wind_speed_10m,wind_gusts_10m";
      const res = await fetch(url);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      const cur = data.current || {};
      const summary = `Temp ${cur.temperature_2m ?? "?"}°C, Rain ${cur.rain ?? 0} mm/hr, Wind ${cur.wind_speed_10m ?? "?"} km/h (Gusts ${cur.wind_gusts_10m ?? "?"} km/h)`;

      appState = await apiPost("/api/replan", {
        hazardType: "CUSTOM",
        customMutation: {
          weatherUpdate: {
            summary,
            source: "Live Open-Meteo API (Kaveri Delta 10.79N, 79.82E)"
          }
        }
      });
      if (tag) tag.textContent = "Live Open-Meteo Weather Applied";
      renderAll();
    } catch (err) {
      if (tag) tag.textContent = `Weather API offline (${err.message}); keeping simulated MetGauge`;
    } finally {
      btn.disabled = false;
      btn.textContent = "🌐 Live Weather (Open-Meteo)";
    }
  });

  document.getElementById("btn-export-plan")?.addEventListener("click", () => {
    if (!appState) return;
    const payload = {
      exportedAt: new Date().toISOString(),
      simulationMeta: appState.simulationMeta,
      clock: appState.clock,
      hazardStage: appState.hazardStage,
      weather: appState.weather,
      verificationReport: appState.verificationReport,
      assignments: appState.plan.assignments,
      conflictsResolved: appState.plan.conflictsResolved,
      approvalHistory: appState.approvalHistory
    };
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `reliefnet-dispatch-${String(appState.clock).replace(/[^a-zA-Z0-9_-]/g, "_")}.json`;
    a.click();
    URL.revokeObjectURL(a.href);
  });

  document.getElementById("form-road-update")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const roadId = document.getElementById("ops-road-id").value;
    const status = document.getElementById("ops-road-status").value;
    const floodDepthCm = Math.max(0, Number(document.getElementById("ops-road-depth").value || 0));
    const hazardNote =
      status === "CLOSED"
        ? `Field report: Road CLOSED (${floodDepthCm}cm water / obstruction)`
        : status === "CAUTION"
          ? `Field report: Caution (${floodDepthCm}cm standing water)`
          : `Field report: Clear (${floodDepthCm}cm surface water)`;

    appState = await apiPost("/api/replan", {
      hazardType: "CUSTOM",
      customMutation: {
        roadId,
        roadPatch: { status, floodDepthCm, hazardNote }
      }
    });
    const tag = document.getElementById("ops-status-tag");
    if (tag) tag.textContent = `Updated ${roadId} (${status}, ${floodDepthCm}cm) & Replanned`;
    renderAll();
  });

  document.getElementById("form-shelter-update")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const shelterId = document.getElementById("ops-shelter-id").value;
    const urgency = Number(document.getElementById("ops-shelter-urgency").value);
    const water_liters = Math.max(0, Number(document.getElementById("ops-shelter-water").value || 0));
    const medical_packs = Math.max(0, Number(document.getElementById("ops-shelter-meds").value || 0));

    appState = await apiPost("/api/replan", {
      hazardType: "CUSTOM",
      customMutation: {
        shelterId,
        urgency,
        requested: { water_liters, medical_packs },
        hazardAlert: `EOC Operator SOS Update: Urgency ${urgency}/5, Water ${water_liters}L, Meds ${medical_packs} packs`
      }
    });
    const tag = document.getElementById("ops-status-tag");
    if (tag) tag.textContent = `Updated ${shelterId} SOS & Replanned`;
    renderAll();
  });

  const restock = async (items, label) => {
    appState = await apiPost("/api/inventory", { mode: "ADD", items });
    const tag = document.getElementById("ops-status-tag");
    if (tag) tag.textContent = `Logged ${label} & Rebalanced Plan`;
    renderAll();
  };
  document.getElementById("btn-restock-water")?.addEventListener("click", () => restock({ water_liters: 500 }, "+500 L Water"));
  document.getElementById("btn-restock-meds")?.addEventListener("click", () => restock({ medical_packs: 25 }, "+25 Med Packs"));
  document.getElementById("btn-restock-all")?.addEventListener("click", () =>
    restock({ water_liters: 500, medical_packs: 25 }, "+500 L Water & +25 Med Packs")
  );

  document.querySelectorAll(".tab-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      document.querySelectorAll(".tab-btn").forEach((b) => b.classList.remove("active"));
      btn.classList.add("active");
      activeAgentFilter = btn.getAttribute("data-filter");
      renderAgentNetworkView();
    });
  });

  const modal = document.getElementById("approval-modal");
  document.getElementById("btn-open-batch-modal").addEventListener("click", openApprovalModal);
  document.getElementById("btn-overview-approve-all").addEventListener("click", openApprovalModal);
  document.getElementById("btn-step-approve").addEventListener("click", openApprovalModal);
  document.getElementById("btn-close-modal").addEventListener("click", () => modal.classList.add("hidden"));
  document.getElementById("btn-modal-cancel").addEventListener("click", () => modal.classList.add("hidden"));

  document.getElementById("btn-modal-confirm").addEventListener("click", async () => {
    const acknowledgedWarnings = document.getElementById("modal-ack-checkbox").checked;
    const operatorName = document.getElementById("modal-operator-name").value;
    const notes = document.getElementById("modal-notes").value;
    const errorEl = document.getElementById("modal-error");

    try {
      appState = await apiPost("/api/approve", {
        deliveryId: "ALL",
        operatorName,
        notes,
        acknowledgedWarnings
      });
      modal.classList.add("hidden");
      renderAll();
    } catch (err) {
      errorEl.textContent = err.message;
      errorEl.classList.remove("hidden");
    }
  });
}

setupControls();
initCursorInteractivity();
startIntroSequence();
loadState().then(() => {
  setMapMode(typeof window.L !== "undefined" ? "osm" : "vector");
  startLiveHeartbeat();
});
