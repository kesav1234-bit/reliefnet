export const SIMULATION_META = {
  isSimulated: true,
  bannerText: "SIMULATED DATA — DEMO SCENARIO: CYCLONE VAYU FLOOD RESPONSE (NOT LIVE TELEMETRY)",
  scenarioName: "Operation Cyclone Vayu — Kaveri Delta Post-Cyclone Flooding",
  baselineClock: "T+04:15",
  disclaimer:
    "All telemetry, flood gauges, GPS coordinates, and shelter counts in this demo are simulated. AI outputs are advisory and require human commander verification before dispatch."
};

export const SUPPLY_SPECS = {
  water_liters: { key: "water_liters", label: "Drinking Water", unit: "L", unitWeightKg: 1.0 },
  food_kits: { key: "food_kits", label: "Emergency Food Kits", unit: "kits", unitWeightKg: 1.5 },
  medical_packs: { key: "medical_packs", label: "Trauma & Cholera Med Packs", unit: "packs", unitWeightKg: 2.0 },
  blankets: { key: "blankets", label: "Thermal Blankets", unit: "units", unitWeightKg: 0.8 }
};

export const INITIAL_INVENTORY = {
  water_liters: 3200,
  food_kits: 850,
  medical_packs: 95,
  blankets: 600
};

export const NODES = {
  N_DEPOT: { id: "N_DEPOT", name: "District Logistics Hub", type: "DEPOT", x: 115, y: 265, lat: 10.815, lng: 79.615 },
  N_JCT_NORTH: { id: "N_JCT_NORTH", name: "North Basin Junction", type: "JUNCTION", x: 285, y: 135, lat: 10.935, lng: 79.725 },
  N_JCT_CENTER: { id: "N_JCT_CENTER", name: "Central Crossroads", type: "JUNCTION", x: 330, y: 265, lat: 10.815, lng: 79.745 },
  N_JCT_SOUTH: { id: "N_JCT_SOUTH", name: "South Foothill Junction", type: "JUNCTION", x: 285, y: 405, lat: 10.685, lng: 79.715 },
  N_RIVERSIDE: { id: "N_RIVERSIDE", name: "Riverside Medical Camp", type: "SHELTER", shelterId: "S-101", x: 480, y: 125, lat: 10.955, lng: 79.845 },
  N_DELTA: { id: "N_DELTA", name: "Delta Primary School", type: "SHELTER", shelterId: "S-102", x: 690, y: 235, lat: 10.835, lng: 79.895 },
  N_HIGHLAND: { id: "N_HIGHLAND", name: "Highland Community Hall", type: "SHELTER", shelterId: "S-103", x: 440, y: 415, lat: 10.725, lng: 79.795 },
  N_EASTPORT: { id: "N_EASTPORT", name: "East Port Transit Center", type: "SHELTER", shelterId: "S-104", x: 700, y: 425, lat: 10.645, lng: 79.885 }
};

export const INITIAL_SHELTERS = [
  {
    id: "S-101",
    name: "Riverside Medical Camp",
    nodeId: "N_RIVERSIDE",
    coords: { x: 480, y: 125, lat: 10.955, lng: 79.845 },
    population: 420,
    vulnerableCount: 145,
    vulnerabilityNotes: "Dialysis patients, pediatric ward, acute storm trauma",
    urgency: 5,
    survivalWindowHours: 2.5,
    requested: {
      water_liters: 1200,
      food_kits: 220,
      medical_packs: 55,
      blankets: 140
    },
    freshness: {
      ageMinutes: 4,
      status: "FRESH",
      source: "Satellite uplink terminal",
      isStale: false,
      isMissing: false
    },
    hazardAlert: null
  },
  {
    id: "S-102",
    name: "Delta Primary School Shelter",
    nodeId: "N_DELTA",
    coords: { x: 690, y: 235, lat: 10.835, lng: 79.895 },
    population: 610,
    vulnerableCount: 190,
    vulnerabilityNotes: "Young children, pregnant women, displaced coastal families",
    urgency: 4,
    survivalWindowHours: 4.0,
    requested: {
      water_liters: 1400,
      food_kits: 310,
      medical_packs: 30,
      blankets: 200
    },
    freshness: {
      ageMinutes: 7,
      status: "FRESH",
      source: "Cellular emergency relay",
      isStale: false,
      isMissing: false
    },
    hazardAlert: null
  },
  {
    id: "S-103",
    name: "Highland Community Hall",
    nodeId: "N_HIGHLAND",
    coords: { x: 440, y: 415, lat: 10.725, lng: 79.795 },
    population: 290,
    vulnerableCount: 85,
    vulnerabilityNotes: "Elderly care-home evacuees",
    urgency: 4,
    survivalWindowHours: 5.0,
    requested: {
      water_liters: 550,
      food_kits: 150,
      medical_packs: 20,
      blankets: 120
    },
    freshness: {
      ageMinutes: 47,
      status: "STALE",
      source: "Last VHF radio check-in (repeater offline)",
      isStale: true,
      isMissing: false,
      warning: "Telemetry is 47m old; road & shelter headcount unconfirmed since 10:40."
    },
    hazardAlert: null
  },
  {
    id: "S-104",
    name: "East Port Transit Center",
    nodeId: "N_EASTPORT",
    coords: { x: 700, y: 425, lat: 10.645, lng: 79.885 },
    population: 180,
    vulnerableCount: 25,
    vulnerabilityNotes: "Evacuated dockworkers & transit travelers",
    urgency: 2,
    survivalWindowHours: 8.0,
    requested: {
      water_liters: 350,
      food_kits: 100,
      medical_packs: 5,
      blankets: 60
    },
    freshness: {
      ageMinutes: 18,
      status: "MODERATE",
      source: "Municipal landline report",
      isStale: false,
      isMissing: false
    },
    hazardAlert: null
  }
];

export const INITIAL_VEHICLES = [
  {
    id: "VH-01",
    name: "Atlas-1 Heavy 4x4 Truck",
    type: "High-Clearance 4x4",
    locationNode: "N_DEPOT",
    coords: { x: 115, y: 245, lat: 10.830, lng: 79.612 },
    capacityKg: 2400,
    maxWaterDepthCm: 65,
    speedKmh: 45,
    status: "READY",
    freshness: { ageMinutes: 1, status: "FRESH", source: "GPS transponder" }
  },
  {
    id: "VH-02",
    name: "Swift-2 Rapid Med-Van",
    type: "Light Medical Van",
    locationNode: "N_DEPOT",
    coords: { x: 115, y: 275, lat: 10.815, lng: 79.615 },
    capacityKg: 1100,
    maxWaterDepthCm: 20,
    speedKmh: 65,
    status: "READY",
    freshness: { ageMinutes: 2, status: "FRESH", source: "GPS transponder" }
  },
  {
    id: "VH-03",
    name: "Titan-3 Medium Cargo Truck",
    type: "Medium Flatbed",
    locationNode: "N_DEPOT",
    coords: { x: 135, y: 295, lat: 10.798, lng: 79.618 },
    capacityKg: 1900,
    maxWaterDepthCm: 40,
    speedKmh: 50,
    status: "READY",
    freshness: { ageMinutes: 3, status: "FRESH", source: "GPS transponder" }
  }
];

export const INITIAL_ROADS = [
  {
    id: "R-01",
    name: "Highway H-1 North",
    from: "N_DEPOT",
    to: "N_JCT_NORTH",
    distanceKm: 14,
    status: "OPEN",
    floodDepthCm: 5,
    hazardNote: "Light surface spray",
    freshnessMinutes: 3,
    confidence: 0.94,
    isStale: false,
    waypoints: [
      [10.815, 79.615],
      [10.855, 79.648],
      [10.896, 79.682],
      [10.935, 79.725]
    ]
  },
  {
    id: "R-02",
    name: "Central Arterial A-2",
    from: "N_DEPOT",
    to: "N_JCT_CENTER",
    distanceKm: 12,
    status: "OPEN",
    floodDepthCm: 10,
    hazardNote: "Clear two-lane arterial",
    freshnessMinutes: 5,
    confidence: 0.92,
    isStale: false,
    waypoints: [
      [10.815, 79.615],
      [10.822, 79.658],
      [10.809, 79.702],
      [10.815, 79.745]
    ]
  },
  {
    id: "R-03",
    name: "South Feeder F-3",
    from: "N_DEPOT",
    to: "N_JCT_SOUTH",
    distanceKm: 15,
    status: "OPEN",
    floodDepthCm: 0,
    hazardNote: "Elevated gravel road",
    freshnessMinutes: 4,
    confidence: 0.95,
    isStale: false,
    waypoints: [
      [10.815, 79.615],
      [10.772, 79.644],
      [10.728, 79.682],
      [10.685, 79.715]
    ]
  },
  {
    id: "R-04",
    name: "Lowland Causeway C-4",
    from: "N_JCT_NORTH",
    to: "N_RIVERSIDE",
    distanceKm: 11,
    status: "CAUTION",
    floodDepthCm: 15,
    hazardNote: "River gauge rising near causeway deck",
    freshnessMinutes: 6,
    confidence: 0.81,
    isStale: false,
    waypoints: [
      [10.935, 79.725],
      [10.949, 79.766],
      [10.942, 79.805],
      [10.955, 79.845]
    ]
  },
  {
    id: "R-05",
    name: "Upper Levy Bypass L-5",
    from: "N_JCT_CENTER",
    to: "N_RIVERSIDE",
    distanceKm: 18,
    status: "OPEN",
    floodDepthCm: 18,
    hazardNote: "Secondary levee crest road",
    freshnessMinutes: 9,
    confidence: 0.84,
    isStale: false,
    waypoints: [
      [10.815, 79.745],
      [10.862, 79.778],
      [10.908, 79.818],
      [10.955, 79.845]
    ]
  },
  {
    id: "R-06",
    name: "Coastal Embankment E-2",
    from: "N_RIVERSIDE",
    to: "N_DELTA",
    distanceKm: 16,
    status: "CLOSED",
    floodDepthCm: 95,
    hazardNote: "Culvert collapse & tidal breach — IMPASSABLE",
    freshnessMinutes: 11,
    confidence: 0.98,
    isStale: false,
    waypoints: [
      [10.955, 79.845],
      [10.918, 79.872],
      [10.875, 79.888],
      [10.835, 79.895]
    ]
  },
  {
    id: "R-07",
    name: "Midland Corridor M-7",
    from: "N_JCT_CENTER",
    to: "N_DELTA",
    distanceKm: 22,
    status: "OPEN",
    floodDepthCm: 12,
    hazardNote: "Crosswind gusts 55 km/h; deck clear",
    freshnessMinutes: 8,
    confidence: 0.87,
    isStale: false,
    waypoints: [
      [10.815, 79.745],
      [10.828, 79.795],
      [10.822, 79.846],
      [10.835, 79.895]
    ]
  },
  {
    id: "R-08",
    name: "Ridge Road R-8",
    from: "N_JCT_SOUTH",
    to: "N_HIGHLAND",
    distanceKm: 13,
    status: "CAUTION",
    floodDepthCm: 5,
    hazardNote: "Slope sensor offline; possible minor mud debris",
    freshnessMinutes: 45,
    confidence: 0.62,
    isStale: true,
    waypoints: [
      [10.685, 79.715],
      [10.698, 79.744],
      [10.715, 79.772],
      [10.725, 79.795]
    ]
  },
  {
    id: "R-09",
    name: "Harbor Connector H-9",
    from: "N_HIGHLAND",
    to: "N_EASTPORT",
    distanceKm: 19,
    status: "OPEN",
    floodDepthCm: 8,
    hazardNote: "Open with minor debris",
    freshnessMinutes: 12,
    confidence: 0.88,
    isStale: false,
    waypoints: [
      [10.725, 79.795],
      [10.698, 79.832],
      [10.668, 79.864],
      [10.645, 79.885]
    ]
  },
  {
    id: "R-10",
    name: "Valley Crossroad V-10",
    from: "N_JCT_CENTER",
    to: "N_HIGHLAND",
    distanceKm: 14,
    status: "OPEN",
    floodDepthCm: 10,
    hazardNote: "Bridge deck inspected",
    freshnessMinutes: 6,
    confidence: 0.90,
    isStale: false,
    waypoints: [
      [10.815, 79.745],
      [10.782, 79.762],
      [10.752, 79.778],
      [10.725, 79.795]
    ]
  }
];

export const WEATHER_BASELINE = {
  summary: "Post-cyclone rain bands (38 mm/hr), sustained gusts 55 km/h, river cresting +1.4m",
  updatedMinutesAgo: 4,
  source: "Simulated MetGauge Feed"
};

export const HAZARD_EVENTS = {
  FLASH_FLOOD_SURGE: {
    id: "FLASH_FLOOD_SURGE",
    label: "T+04:32 Flash Flood & Shelter Surge",
    clock: "T+04:32",
    description:
      "Lowland Causeway C-4 overtopped (78cm CLOSED); Upper Levy Bypass L-5 rising (38cm water, exceeds Light Van 20cm limit); Delta School cistern contaminated (+95 evacuees, Urgency 5).",
    weatherUpdate: {
      summary: "FLASH FLOOD WARNING: Downstream sluice release + 62 mm/hr squall; river +2.1m",
      updatedMinutesAgo: 1,
      source: "Simulated MetGauge Feed"
    },
    roadMutations: {
      "R-04": {
        status: "CLOSED",
        floodDepthCm: 78,
        hazardNote: "FLASH FLOOD OVERTOPPING (78cm water, 4.2 m/s current) — CLOSED TO ALL VEHICLES",
        freshnessMinutes: 1,
        confidence: 0.99,
        isStale: false
      },
      "R-05": {
        status: "CAUTION",
        floodDepthCm: 38,
        hazardNote: "Rising backwater (38cm depth) — EXCEEDS LIGHT VAN 20cm LIMIT; 4x4 high-clearance only",
        freshnessMinutes: 2,
        confidence: 0.79,
        isStale: false
      }
    },
    shelterMutations: {
      "S-102": {
        urgency: 5,
        survivalWindowHours: 2.0,
        requested: {
          water_liters: 2000,
          medical_packs: 65
        },
        freshness: {
          ageMinutes: 1,
          status: "FRESH",
          source: "Cellular emergency relay (URGENT SOS)",
          isStale: false,
          isMissing: false
        },
        hazardAlert: "Ground-floor seepage contaminated local cistern; 95 new evacuees arrived"
      }
    }
  },
  MUDSLIDE_RIDGE_R08: {
    id: "MUDSLIDE_RIDGE_R08",
    label: "T+04:41 Ridge Road R-8 Mudslide",
    clock: "T+04:41",
    description:
      "Landslide debris confirmed blocking Ridge Road R-8 (CLOSED); Valley Crossroad V-10 remains passable for Highland & East Port.",
    weatherUpdate: {
      summary: "Saturated hillside instability in South Foothills; sustained 45 mm/hr rain",
      updatedMinutesAgo: 2,
      source: "Simulated MetGauge Feed"
    },
    roadMutations: {
      "R-08": {
        status: "CLOSED",
        floodDepthCm: 12,
        hazardNote: "CONFIRMED MUDSLIDE DEBRIS FIELD — ROAD BLOCKED",
        freshnessMinutes: 2,
        confidence: 0.96,
        isStale: false
      }
    },
    shelterMutations: {}
  }
};

export function createBaselineScenarioState() {
  return {
    simulationMeta: structuredClone(SIMULATION_META),
    clock: SIMULATION_META.baselineClock,
    hazardStage: "BASELINE",
    activeHazards: [],
    weather: structuredClone(WEATHER_BASELINE),
    inventory: structuredClone(INITIAL_INVENTORY),
    nodes: structuredClone(NODES),
    roads: structuredClone(INITIAL_ROADS),
    shelters: structuredClone(INITIAL_SHELTERS),
    vehicles: structuredClone(INITIAL_VEHICLES)
  };
}
