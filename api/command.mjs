import { createReliefNetStore } from "../src/server.mjs";

// Keep one in-memory scenario store for warm invocations of this function.
// Vercel may start multiple instances or reset them, so this is demo state only.
const store = globalThis.__reliefNetStore ??= createReliefNetStore();

function sendJson(res, statusCode, payload) {
  res.statusCode = statusCode;
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.setHeader("Cache-Control", "no-store");
  res.end(JSON.stringify(payload));
}

async function readBody(req) {
  if (req.body && typeof req.body === "object") return req.body;
  let raw = "";
  for await (const chunk of req) {
    raw += chunk;
    if (raw.length > 1_000_000) throw Object.assign(new Error("Payload too large"), { statusCode: 413 });
  }
  if (!raw.trim()) return {};
  try {
    return JSON.parse(raw);
  } catch {
    throw Object.assign(new Error("Invalid JSON body"), { statusCode: 400 });
  }
}

export default async function handler(req, res) {
  const url = new URL(req.url || "/", "http://localhost");
  const routedPath = req.query?.path ?? url.searchParams.get("path") ?? "";
  const pathPart = Array.isArray(routedPath) ? routedPath.join("/") : String(routedPath);
  const pathname = `/api/${pathPart.replace(/^\/+|\/+$/g, "")}`;

  try {
    if (req.method === "GET" && pathname === "/api/state") {
      return sendJson(res, 200, store.getFullState());
    }

    if (req.method === "POST") {
      const body = await readBody(req);
      if (pathname === "/api/replan") return sendJson(res, 200, store.applyHazardAndReplan(body));
      if (pathname === "/api/approve") return sendJson(res, 200, store.approveDispatch(body));
      if (pathname === "/api/reset") return sendJson(res, 200, store.resetScenario());
      if (pathname === "/api/tick") return sendJson(res, 200, store.tickTelemetry());
      if (pathname === "/api/inventory") return sendJson(res, 200, store.updateInventory(body));
    }

    return sendJson(res, 404, { error: "Not Found" });
  } catch (error) {
    return sendJson(res, error.statusCode || 500, { error: error.message || "Internal Server Error" });
  }
}
