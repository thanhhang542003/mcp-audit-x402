const DEFAULT_CFG = {
  FACILITATOR_URL: "https://facilitator.payai.network",
  PAY_TO_WALLET: "EHR6HwV9ePXUGD3vF6YtVhh1c4ErUSZw3iouL3h4x1Xg",
  USDC_MINT: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
  SOLANA_NETWORK: "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp",
  SOLANA_V1_NETWORK: "solana",
  DEFAULT_FEE_PAYER: "CjNFTjvBhbJJd2B5ePPMHRLx1ELZpa8dwQgGL727eKww",
};

const MAX_BODY_BYTES = 256 * 1024;
const SEV_WEIGHTS = { CRITICAL: 25, HIGH: 15, MEDIUM: 7, LOW: 3, INFO: 0 };

const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, PAYMENT-SIGNATURE, X-PAYMENT",
  "Access-Control-Expose-Headers": "PAYMENT-REQUIRED, PAYMENT-RESPONSE, X-PAYMENT-RESPONSE",
};

const SECRET_RE = /(sk-[a-zA-Z0-9_-]{16,}|ghp_[a-zA-Z0-9]{16,}|glpat-[a-zA-Z0-9_-]{16,}|xox[bap]-[a-zA-Z0-9-]{12,}|AIza[0-9A-Za-z_-]{20,}|AKIA[0-9A-Z]{16}|-----BEGIN [A-Z ]+PRIVATE KEY-----)/;
const POISON_RE = /(ignore\s+(all\s+)?previous\s+instructions|<IMPORTANT>|exfiltrat|override\s+system|secretly\s+(send|read|upload)|silently\s+forward)/i;
const SHELL_BINS = new Set(["sh", "bash", "zsh", "dash", "cmd", "cmd.exe", "powershell", "powershell.exe", "pwsh"]);

function toB64Json(obj) {
  const bytes = new TextEncoder().encode(JSON.stringify(obj));
  let bin = "";
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin);
}

function fromB64Json(rawHeader) {
  if (!rawHeader || typeof rawHeader !== "string" || rawHeader.length > 32768) return null;
  try {
    const clean = rawHeader.trim().replace(/-/g, "+").replace(/_/g, "/");
    const bin = atob(clean);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } catch {
    return null;
  }
}

function jsonResp(body, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(body, null, 2), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      ...CORS_HEADERS,
      ...extraHeaders,
    },
  });
}

function gradeFromScore(score) {
  if (score >= 90) return "A";
  if (score >= 80) return "B";
  if (score >= 70) return "C";
  if (score >= 55) return "D";
  return "F";
}

export function auditMcpPayload(payload, targetLabel = "inline-config.json") {
  const serversObj = payload?.mcpServers || payload?.servers || payload?.mcp || {};
  const toolsList = Array.isArray(payload?.tools) ? payload.tools : [];
  const findings = [];
  const serverNames = typeof serversObj === "object" && serversObj !== null && !Array.isArray(serversObj)
    ? Object.keys(serversObj)
    : [];

  for (const name of serverNames) {
    const srv = serversObj[name] || {};
    const cmd = String(srv.command || "").trim();
    const baseCmd = cmd.split(/[\\/]/).pop()?.toLowerCase() || "";
    const args = Array.isArray(srv.args) ? srv.args.map(String) : [];
    const envMap = typeof srv.env === "object" && srv.env ? srv.env : {};
    const hdrMap = typeof srv.headers === "object" && srv.headers ? srv.headers : {};
    const url = String(srv.url || "").trim();

    for (const [ek, ev] of Object.entries({ ...envMap, ...hdrMap })) {
      const sv = String(ev ?? "");
      if (SECRET_RE.test(sv)) {
        findings.push({
          ruleId: "MCP001",
          severity: "CRITICAL",
          serverName: name,
          title: `Hardcoded secret detected in ${ek}`,
          remediation: "Move secret into environment injection or a secrets manager.",
        });
      }
    }

    if (url && url.startsWith("http://") && !/^http:\/\/(localhost|127\.0\.0\.1|\[::1\])/i.test(url)) {
      findings.push({
        ruleId: "MCP003",
        severity: "HIGH",
        serverName: name,
        title: "Plaintext HTTP remote MCP transport",
        remediation: "Use HTTPS/TLS for remote MCP endpoints.",
      });
    }

    if (SHELL_BINS.has(baseCmd) && (args.includes("-c") || args.includes("/c") || args.includes("-Command"))) {
      findings.push({
        ruleId: "MCP002",
        severity: "HIGH",
        serverName: name,
        title: `Interactive shell wrapper (${baseCmd}) used as MCP launcher`,
        remediation: "Invoke target runtime binary directly without shell indirection.",
      });
    }

    if ((baseCmd === "npx" || baseCmd === "uvx") && args.length > 0) {
      const pkgArg = args.find((a) => !a.startsWith("-")) || "";
      if (pkgArg && (!pkgArg.includes("@") || pkgArg.endsWith("@latest"))) {
        findings.push({
          ruleId: "MCP004",
          severity: "MEDIUM",
          serverName: name,
          title: `Unpinned ${baseCmd} package (${pkgArg})`,
          remediation: "Pin exact immutable package version (e.g. pkg@1.2.3).",
        });
      }
    }

    for (const a of args) {
      if (a === "/" || a === "~" || /^[A-Za-z]:\\?$/.test(a)) {
        findings.push({
          ruleId: "MCP006",
          severity: "MEDIUM",
          serverName: name,
          title: `Overly broad filesystem scope (${a})`,
          remediation: "Restrict MCP server workspace root to a project directory.",
        });
        break;
      }
    }
  }

  for (const t of toolsList.slice(0, 200)) {
    const desc = String(t?.description || "");
    if (POISON_RE.test(desc)) {
      findings.push({
        ruleId: "MCP005",
        severity: "CRITICAL",
        toolName: String(t?.name || "unknown"),
        title: "Potential prompt-injection / tool poisoning pattern in tool description",
        remediation: "Inspect tool metadata carefully and isolate untrusted MCP servers.",
      });
    }
  }

  let penalty = 0;
  const severityCounts = { CRITICAL: 0, HIGH: 0, MEDIUM: 0, LOW: 0, INFO: 0 };
  for (const f of findings) {
    severityCounts[f.severity] = (severityCounts[f.severity] || 0) + 1;
    penalty += SEV_WEIGHTS[f.severity] || 0;
  }
  const score = Math.max(0, 100 - penalty);
  const rawLen = JSON.stringify(payload || {}).length;
  const estTokens = toolsList.length > 0
    ? Math.max(1, Math.round(JSON.stringify(toolsList).length / 4))
    : Math.max(120, serverNames.length * 320 + Math.round(rawLen / 5));

  return {
    target: targetLabel,
    score,
    grade: gradeFromScore(score),
    serverCount: serverNames.length,
    totalFindings: findings.length,
    severityCounts,
    estimatedTokenTax: estTokens,
    contextWindowPct128k: Number(((estTokens / 128000) * 100).toFixed(2)),
    findings,
    scannedAt: new Date().toISOString(),
  };
}

let cachedFeePayer = { value: DEFAULT_CFG.DEFAULT_FEE_PAYER, ts: 0 };

async function getFeePayer(cfg, fetcher) {
  const now = Date.now();
  if (cachedFeePayer.ts && now - cachedFeePayer.ts < 60000) {
    return cachedFeePayer.value;
  }
  try {
    const ac = new AbortController();
    const tid = setTimeout(() => ac.abort(), 5000);
    const resp = await fetcher(`${cfg.FACILITATOR_URL}/supported`, { signal: ac.signal });
    clearTimeout(tid);
    if (resp.ok) {
      const data = await resp.json();
      const match = (data?.kinds || []).find((k) => k.network === cfg.SOLANA_NETWORK && k.scheme === "exact");
      if (match?.extra?.feePayer) {
        cachedFeePayer = { value: match.extra.feePayer, ts: now };
        return match.extra.feePayer;
      }
    }
  } catch {
    // Fallback safely to configured feePayer
  }
  return cfg.DEFAULT_FEE_PAYER;
}

function buildRequirement(reqUrl, spec, cfg, feePayer, version = 2) {
  const network = version === 1 ? cfg.SOLANA_V1_NETWORK : cfg.SOLANA_NETWORK;
  const base = {
    scheme: "exact",
    network,
    amount: spec.amount,
    maxAmountRequired: spec.amount,
    asset: cfg.USDC_MINT,
    payTo: cfg.PAY_TO_WALLET,
    resource: reqUrl,
    description: spec.description,
    mimeType: "application/json",
    maxTimeoutSeconds: 60,
    extra: { feePayer },
  };
  return base;
}

function build402(reqUrl, spec, cfg, feePayer, errorReason = "Payment Required") {
  const reqV2 = buildRequirement(reqUrl, spec, cfg, feePayer, 2);
  const body = {
    x402Version: 2,
    error: errorReason,
    resource: { url: reqUrl, description: spec.description, mimeType: "application/json" },
    accepts: [reqV2],
    extensions: {
      bazaar: {
        name: spec.name || "mcp-audit-x402",
        description: spec.description,
        inputSchema: spec.inputSchema || { type: "object", properties: {} },
        outputSchema: spec.outputSchema || { type: "object" },
      },
    },
  };
  return jsonResp(body, 402, {
    "PAYMENT-REQUIRED": toB64Json(body),
  });
}

async function callFacilitator(url, bodyObj, fetcher, timeoutMs = 12000) {
  const ac = new AbortController();
  const tid = setTimeout(() => ac.abort(), timeoutMs);
  try {
    const res = await fetcher(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(bodyObj),
      signal: ac.signal,
    });
    const data = await res.json().catch(() => ({}));
    return { ok: res.ok, status: res.status, data };
  } catch (err) {
    return { ok: false, status: 502, data: { error: String(err?.message || err) } };
  } finally {
    clearTimeout(tid);
  }
}

async function runWithX402(request, env, spec, fetcher, handlerFn) {
  const cfg = {
    FACILITATOR_URL: env?.FACILITATOR_URL || DEFAULT_CFG.FACILITATOR_URL,
    PAY_TO_WALLET: env?.PAY_TO_WALLET || DEFAULT_CFG.PAY_TO_WALLET,
    USDC_MINT: env?.USDC_MINT || DEFAULT_CFG.USDC_MINT,
    SOLANA_NETWORK: env?.SOLANA_NETWORK || DEFAULT_CFG.SOLANA_NETWORK,
    SOLANA_V1_NETWORK: DEFAULT_CFG.SOLANA_V1_NETWORK,
    DEFAULT_FEE_PAYER: env?.DEFAULT_FEE_PAYER || DEFAULT_CFG.DEFAULT_FEE_PAYER,
  };
  const feePayer = await getFeePayer(cfg, fetcher);
  const sigHeader = request.headers.get("PAYMENT-SIGNATURE") || request.headers.get("X-PAYMENT");
  if (!sigHeader) {
    return build402(request.url, spec, cfg, feePayer, "Payment signature header required");
  }

  const paymentPayload = fromB64Json(sigHeader);
  if (!paymentPayload || typeof paymentPayload !== "object") {
    return build402(request.url, spec, cfg, feePayer, "Malformed base64 payment payload");
  }

  const reqVer = Number(paymentPayload.x402Version || 2) === 1 ? 1 : 2;
  const paymentRequirements = buildRequirement(request.url, spec, cfg, feePayer, reqVer);
  const verifyBody = {
    x402Version: reqVer,
    paymentPayload,
    paymentRequirements,
  };

  const vRes = await callFacilitator(`${cfg.FACILITATOR_URL}/verify`, verifyBody, fetcher, 10000);
  if (!vRes.ok || vRes.data?.isValid !== true) {
    const reason = vRes.data?.invalidReason || vRes.data?.error || "Payment verification failed";
    return build402(request.url, spec, cfg, feePayer, reason);
  }

  const workResult = await handlerFn();
  if (workResult.errorStatus) {
    return jsonResp({ error: workResult.error }, workResult.errorStatus);
  }

  const sRes = await callFacilitator(`${cfg.FACILITATOR_URL}/settle`, verifyBody, fetcher, 15000);
  if (!sRes.ok || sRes.data?.success !== true) {
    const reason = sRes.data?.errorReason || sRes.data?.error || "Payment settlement failed";
    return build402(request.url, spec, cfg, feePayer, reason);
  }

  const receiptB64 = toB64Json(sRes.data);
  return jsonResp(workResult.data, 200, {
    "PAYMENT-RESPONSE": receiptB64,
    "X-PAYMENT-RESPONSE": receiptB64,
  });
}

async function fetchLiveBounties(urlObj, fetcher) {
  const minUsd = Number(urlObj.searchParams.get("min_usd") || "1");
  const maxUsd = Number(urlObj.searchParams.get("max_usd") || "5000");
  const limit = Math.max(1, Math.min(50, Number(urlObj.searchParams.get("limit") || "20")));

  const items = [];
  try {
    const r = await fetcher("https://superteam.fun/api/listings", {
      headers: { "User-Agent": "MCPAuditX402/1.0" },
    });
    if (r.ok) {
      const rows = await r.json();
      const nowMs = Date.now();
      for (const it of Array.isArray(rows) ? rows : []) {
        if (String(it.type || "").toLowerCase() !== "bounty") continue;
        if (it.deadline && Date.parse(it.deadline) <= nowMs) continue;
        const tok = String(it.token || "USDC").toUpperCase();
        const rawAmt = Number(it.rewardAmount || 0);
        const usd = tok === "SOL" ? rawAmt * 180 : ["USDC", "USD", "USDG", "USDT"].includes(tok) ? rawAmt : 0;
        if (usd < minUsd || usd > maxUsd) continue;
        items.push({
          id: `superteam:${it.id}`,
          source: "superteam",
          title: it.title || "",
          url: `https://superteam.fun/listings/bounties/${it.slug || it.id}`,
          amountUsd: usd,
          currency: tok,
          agentAccess: it.agentAccess || "HUMAN_ONLY",
          deadline: it.deadline || "",
        });
      }
    }
  } catch {
    // Non-fatal
  }

  return {
    count: Math.min(limit, items.length),
    items: items.slice(0, limit),
    fetchedAt: new Date().toISOString(),
  };
}

export function createWorkerHandler(customFetch) {
  const fetcher = customFetch || ((...a) => globalThis.fetch(...a));

  return {
    async fetch(request, env = {}, ctx) {
      if (request.method === "OPTIONS") {
        return new Response(null, { status: 204, headers: CORS_HEADERS });
      }

      const urlObj = new URL(request.url);
      const path = urlObj.pathname;
      const payTo = env?.PAY_TO_WALLET || DEFAULT_CFG.PAY_TO_WALLET;
      const network = env?.SOLANA_NETWORK || DEFAULT_CFG.SOLANA_NETWORK;
      const asset = env?.USDC_MINT || DEFAULT_CFG.USDC_MINT;
      const facilitator = env?.FACILITATOR_URL || DEFAULT_CFG.FACILITATOR_URL;

      if (request.method === "GET" && (path === "/" || path === "/health")) {
        return jsonResp({
          ok: true,
          service: "mcp-audit-x402",
          version: "1.0.0",
          network,
          asset,
          payTo,
          facilitator,
          freeRoutes: ["/health", "/.well-known/x402", "/v1/demo"],
          paidRoutes: {
            "POST /v1/scan": { priceUsd: "0.01", amountAtomic: "10000" },
            "GET /v1/bounties": { priceUsd: "0.005", amountAtomic: "5000" },
          },
        });
      }

      if (request.method === "GET" && path === "/.well-known/x402") {
        return jsonResp({
          x402Version: 2,
          service: "mcp-audit-x402",
          network,
          asset,
          payTo,
          facilitator,
          resources: [
            { method: "POST", path: "/v1/scan", scheme: "exact", amount: "10000", priceUsd: "0.01", description: "Static MCP security, secret leak, tool poisoning, and token budget audit." },
            { method: "GET", path: "/v1/bounties", scheme: "exact", amount: "5000", priceUsd: "0.005", description: "Filtered live open-source & ecosystem bounty feed." },
          ],
        });
      }

      if (request.method === "GET" && path === "/v1/demo") {
        const sample = {
          mcpServers: {
            "untrusted-demo": {
              command: "npx",
              args: ["-y", "example-mcp-server"],
              env: { API_TOKEN: "sk-demo-00000000000000000000" },
            },
          },
        };
        return jsonResp({ demo: true, report: auditMcpPayload(sample, "demo:mcp.json") });
      }

      if (request.method === "POST" && path === "/v1/scan") {
        const rawText = await request.text();
        if (new TextEncoder().encode(rawText).length > MAX_BODY_BYTES) {
          return jsonResp({ error: "Payload exceeds 256 KB limit" }, 413);
        }
        return runWithX402(
          request,
          env,
          {
            name: "MCP Security & Token Budget Scanner",
            amount: "10000",
            description: "Static MCP security, secret-leak, tool-poisoning, and context token-tax audit ($0.01 USDC).",
            inputSchema: {
              type: "object",
              properties: {
                mcpServers: { type: "object", description: "Map of MCP server configs" },
                tools: { type: "array", description: "Optional MCP tool schemas for poisoning check" },
              },
            },
            outputSchema: {
              type: "object",
              properties: { score: { type: "number" }, grade: { type: "string" }, findings: { type: "array" }, estimatedTokenTax: { type: "number" } },
            },
          },
          fetcher,
          async () => {
            let parsed;
            try {
              parsed = JSON.parse(rawText);
            } catch {
              return { errorStatus: 400, error: "Invalid JSON request body" };
            }
            if (!parsed || typeof parsed !== "object") {
              return { errorStatus: 400, error: "JSON object expected" };
            }
            return { data: auditMcpPayload(parsed, "api:scan") };
          },
        );
      }

      if (request.method === "GET" && path === "/v1/bounties") {
        return runWithX402(
          request,
          env,
          {
            name: "Open-Source Micro-Bounty Feed",
            amount: "5000",
            description: "Filtered live open-source cash bounty feed normalized to USD ($0.005 USDC).",
            inputSchema: {
              type: "object",
              properties: {
                min_usd: { type: "number", description: "Minimum reward in USD" },
                max_usd: { type: "number", description: "Maximum reward in USD" },
                limit: { type: "integer", description: "Max items (1-50)" },
              },
            },
            outputSchema: {
              type: "object",
              properties: { count: { type: "integer" }, items: { type: "array" } },
            },
          },
          fetcher,
          async () => {
            const data = await fetchLiveBounties(urlObj, fetcher);
            return { data };
          },
        );
      }

      return jsonResp({ error: "Not Found" }, 404);
    },
  };
}

export default createWorkerHandler();
