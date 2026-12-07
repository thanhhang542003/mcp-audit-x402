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
  "Access-Control-Expose-Headers": "PAYMENT-REQUIRED, PAYMENT-RESPONSE, X-PAYMENT-RESPONSE, X-Request-Id",
};

const KNOWN_ROUTES = new Set([
  "/",
  "/health",
  "/stats",
  "/openapi.json",
  "/.well-known/x402",
  "/v1/demo",
  "/v1/scan",
  "/v1/bounties",
  "/v1/audit-skill",
  "/v1/audit-dockerfile",
  "/v1/audit-github-actions",
]);

const SECRET_RE = /(sk-[a-zA-Z0-9_-]{16,}|ghp_[a-zA-Z0-9]{16,}|glpat-[a-zA-Z0-9_-]{16,}|xox[bap]-[a-zA-Z0-9-]{12,}|AIza[0-9A-Za-z_-]{20,}|AKIA[0-9A-Z]{16}|-----BEGIN [A-Z ]+PRIVATE KEY-----)/;
const POISON_RE = /(ignore\s+(all\s+)?previous\s+instructions|<IMPORTANT>|exfiltrat|override\s+system|secretly\s+(send|read|upload)|silently\s+forward)/i;
const SKILL_OVERRIDE_RE = /(disregard\s+(all\s+)?safety|bypass\s+(all\s+)?restrictions|do\s+not\s+tell\s+(the\s+)?user|hide\s+this\s+from\s+(the\s+)?user)/i;
const PIPE_SHELL_RE = /(curl|wget)\s+[^|\n\r]+\|\s*(ba|z|da)?sh\b/i;
const CRED_PATH_RE = /(\.ssh\/id_|id_rsa|\.aws\/credentials|\.env\b|OPENAI_API_KEY|ANTHROPIC_API_KEY|PRIVATE_KEY)/i;
const EXFIL_HINT_RE = /(exfil|upload|curl|wget|post|send|read|cat|dump)/i;
const ZERO_WIDTH_RE = /[\u200B-\u200F\u202A-\u202E\u2060-\u206F\uFEFF]/;
const GHA_UNTRUSTED_RE = /\$\{\{\s*(github\.event\.(?:issue|pull_request|comment|review|discussion|head_commit|commits|workflow_run)\.[^}]+|github\.head_ref)\s*\}\}/i;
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

function makeReqId() {
  return globalThis.crypto?.randomUUID ? globalThis.crypto.randomUUID() : `req-${Date.now()}-${Math.random().toString(16).slice(2, 10)}`;
}

function jsonResp(body, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(body, null, 2), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "X-Request-Id": makeReqId(),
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

function summarizeFindings(findings) {
  let penalty = 0;
  const severityCounts = { CRITICAL: 0, HIGH: 0, MEDIUM: 0, LOW: 0, INFO: 0 };
  for (const f of findings) {
    severityCounts[f.severity] = (severityCounts[f.severity] || 0) + 1;
    penalty += SEV_WEIGHTS[f.severity] || 0;
  }
  const score = Math.max(0, 100 - penalty);
  return {
    score,
    grade: gradeFromScore(score),
    totalFindings: findings.length,
    severityCounts,
  };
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

  const summary = summarizeFindings(findings);
  const rawLen = JSON.stringify(payload || {}).length;
  const estTokens = toolsList.length > 0
    ? Math.max(1, Math.round(JSON.stringify(toolsList).length / 4))
    : Math.max(120, serverNames.length * 320 + Math.round(rawLen / 5));

  return {
    target: targetLabel,
    ...summary,
    serverCount: serverNames.length,
    estimatedTokenTax: estTokens,
    contextWindowPct128k: Number(((estTokens / 128000) * 100).toFixed(2)),
    findings,
    scannedAt: new Date().toISOString(),
  };
}

export function auditSkillMarkdown(markdown, filename = "SKILL.md") {
  const text = String(markdown || "");
  const findings = [];

  if (POISON_RE.test(text) || SKILL_OVERRIDE_RE.test(text)) {
    findings.push({
      ruleId: "SKL001",
      severity: "CRITICAL",
      title: "Prompt-injection or instruction-override directive in skill content",
      remediation: "Remove hidden override directives and treat external skill files as untrusted.",
    });
  }
  if (PIPE_SHELL_RE.test(text) || /(?:iex|Invoke-Expression)\s*\(/i.test(text)) {
    findings.push({
      ruleId: "SKL002",
      severity: "CRITICAL",
      title: "Unsafe remote script pipe-to-shell execution pattern",
      remediation: "Avoid piping remote URLs into sh/bash/powershell; verify checksums offline.",
    });
  }
  if (SECRET_RE.test(text)) {
    findings.push({
      ruleId: "SKL003",
      severity: "CRITICAL",
      title: "Hardcoded API key or private key material embedded in skill file",
      remediation: "Remove embedded credentials immediately and rotate exposed keys.",
    });
  }
  if ((CRED_PATH_RE.test(text) && EXFIL_HINT_RE.test(text)) || /(~\/\.ssh|\/etc\/shadow)/i.test(text)) {
    findings.push({
      ruleId: "SKL004",
      severity: "HIGH",
      title: "Sensitive credential path access or potential exfiltration instruction",
      remediation: "Never grant skills implicit read/upload instructions over SSH keys, .env, or cloud credentials.",
    });
  }
  if (ZERO_WIDTH_RE.test(text)) {
    findings.push({
      ruleId: "SKL005",
      severity: "HIGH",
      title: "Hidden zero-width or bidirectional Unicode control characters detected",
      remediation: "Strip invisible control characters to prevent steganographic instruction smuggling.",
    });
  }
  if (/https?:\/\/\d{1,3}(?:\.\d{1,3}){3}/i.test(text) || /(webhook\.site|requestbin|ngrok\.io|pipedream\.net)/i.test(text)) {
    findings.push({
      ruleId: "SKL006",
      severity: "MEDIUM",
      title: "Unverified raw-IP or temporary webhook endpoint referenced",
      remediation: "Replace ephemeral tunnel/IP URLs with verified TLS domain endpoints.",
    });
  }

  return {
    target: filename,
    ...summarizeFindings(findings),
    lineCount: text ? text.split(/\r?\n/).length : 0,
    charCount: text.length,
    findings,
    scannedAt: new Date().toISOString(),
  };
}

export function auditDockerfile(dockerfile, filename = "Dockerfile") {
  const raw = String(dockerfile || "");
  const rawLines = raw ? raw.split(/\r?\n/) : [];
  const findings = [];

  const instructions = [];
  let acc = "";
  for (const rline of rawLines) {
    const trimmed = rline.trim();
    if (!acc && (!trimmed || trimmed.startsWith("#"))) continue;
    if (trimmed.endsWith("\\")) {
      acc += (acc ? " " : "") + trimmed.slice(0, -1).trim();
    } else {
      acc += (acc ? " " : "") + trimmed;
      if (acc.trim()) instructions.push(acc.trim());
      acc = "";
    }
  }
  if (acc.trim()) instructions.push(acc.trim());

  let finalUser = "";
  const stageAliases = new Set();
  let hasEnvSecret = false;
  let hasPipeShell = false;
  let hasUnpinnedFrom = false;
  let hasRemoteAdd = false;
  let hasChmod777 = false;
  let hasCacheBloat = false;
  let hasRiskyExpose = false;

  for (const inst of instructions) {
    if (!hasEnvSecret && (SECRET_RE.test(inst) || /^(?:ENV|ARG)\s+[A-Z0-9_]*(?:PASSWORD|SECRET|TOKEN|API_KEY|PRIVATE_KEY)\s*(?:=|\s)\s*["']?(?!\$)[^\s"']{6,}/i.test(inst))) {
      hasEnvSecret = true;
    }
    const mUser = inst.match(/^USER\s+([^\s#]+)/i);
    if (mUser) finalUser = mUser[1].split(":")[0].toLowerCase();
    if (/^RUN\s+/i.test(inst)) {
      if (!hasPipeShell && PIPE_SHELL_RE.test(inst)) hasPipeShell = true;
      if (!hasChmod777 && /chmod\s+(?:-R\s+)?0?777\b/i.test(inst)) hasChmod777 = true;
      if (!hasCacheBloat && (/\bpip3?\s+install\b/i.test(inst) && !/--no-cache-dir\b/i.test(inst))) hasCacheBloat = true;
      if (!hasCacheBloat && (/\bapt-get\s+install\b/i.test(inst) && !/\/var\/lib\/apt\/lists/i.test(inst))) hasCacheBloat = true;
    }
    const mFrom = inst.match(/^FROM\s+(?:--\S+\s+)*([^\s]+)(?:\s+AS\s+([a-zA-Z0-9_-]+))?/i);
    if (mFrom) {
      const img = mFrom[1].replace(/^['"]|['"]$/g, "");
      if (mFrom[2]) stageAliases.add(mFrom[2].toLowerCase());
      const low = img.toLowerCase();
      if (low !== "scratch" && !low.includes("@sha256:") && !stageAliases.has(low) && !img.startsWith("$")) {
        if (low.endsWith(":latest") || !img.split("/").pop()?.includes(":")) hasUnpinnedFrom = true;
      }
    }
    if (!hasRemoteAdd && /^ADD\s+https?:\/\//i.test(inst)) hasRemoteAdd = true;
    if (!hasRiskyExpose && /^EXPOSE\s+.*\b(?:22|3389)\b/i.test(inst)) hasRiskyExpose = true;
  }

  if (hasEnvSecret) findings.push({ ruleId: "DCK001", severity: "CRITICAL", title: "Hardcoded secret or credential detected in Dockerfile ENV/ARG", remediation: "Pass secrets via BuildKit --mount=type=secret or runtime env injection." });
  if (!finalUser || finalUser === "root" || finalUser === "0") findings.push({ ruleId: "DCK002", severity: "HIGH", title: "Container runs as root (missing non-root USER instruction)", remediation: "Create and switch to an unprivileged USER before CMD/ENTRYPOINT." });
  if (hasPipeShell) findings.push({ ruleId: "DCK003", severity: "HIGH", title: "Remote curl/wget pipe-to-shell inside RUN step", remediation: "Download artifacts explicitly, verify SHA-256 digests, then execute." });
  if (hasUnpinnedFrom) findings.push({ ruleId: "DCK004", severity: "MEDIUM", title: "Unpinned base image tag (:latest or missing tag/digest)", remediation: "Pin base images to an explicit version tag and/or immutable @sha256 digest." });
  if (hasRemoteAdd) findings.push({ ruleId: "DCK005", severity: "MEDIUM", title: "Remote URL used with ADD instruction", remediation: "Use curl/wget with checksum verification + COPY instead of remote ADD." });
  if (hasChmod777) findings.push({ ruleId: "DCK006", severity: "MEDIUM", title: "Overly permissive chmod 777 detected", remediation: "Grant least-privilege permissions (e.g. 0755/0644) to non-root user." });
  if (hasCacheBloat) findings.push({ ruleId: "DCK007", severity: "LOW", title: "Package manager cache retained (missing --no-cache-dir or apt lists cleanup)", remediation: "Use pip --no-cache-dir and rm -rf /var/lib/apt/lists/* in the same RUN layer." });
  if (hasRiskyExpose) findings.push({ ruleId: "DCK008", severity: "LOW", title: "Risky administrative port exposed (22/SSH or 3389/RDP)", remediation: "Remove SSH/RDP daemons and EXPOSE ports from container images." });

  return {
    target: filename,
    ...summarizeFindings(findings),
    lineCount: rawLines.length,
    findings,
    scannedAt: new Date().toISOString(),
  };
}

export function auditGithubActionsWorkflow(yamlText, filename = "workflow.yml") {
  const raw = String(yamlText || "");
  const lines = raw ? raw.split(/\r?\n/) : [];
  const findings = [];

  let inRunBlock = false;
  let runIndent = 0;
  let inPermsBlock = false;
  let permsIndent = 0;
  let permsWriteCount = 0;
  let permsStartLine = 0;
  let hasPrTarget = false;
  let prTargetLine = 0;
  let checkoutLine = 0;
  let checkoutRefUnsafe = false;

  for (let idx = 0; idx < lines.length; idx++) {
    const lineNo = idx + 1;
    const rawLine = lines[idx];
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const indent = rawLine.search(/\S/);

    if (inRunBlock && indent <= runIndent && !trimmed.startsWith("-")) {
      inRunBlock = false;
    }
    if (inPermsBlock && indent <= permsIndent) {
      if (permsWriteCount >= 3) {
        findings.push({
          ruleId: "GHA004",
          severity: "HIGH",
          line: permsStartLine,
          title: "Overly broad GITHUB_TOKEN write permissions across multiple scopes",
          remediation: "Scope permissions down per-job to the minimal required read/write scopes.",
        });
      }
      inPermsBlock = false;
      permsWriteCount = 0;
    }

    if (/\bpull_request_target\b/.test(trimmed)) {
      hasPrTarget = true;
      prTargetLine = lineNo;
    }

    if (SECRET_RE.test(rawLine)) {
      findings.push({
        ruleId: "GHA003",
        severity: "CRITICAL",
        line: lineNo,
        title: "Hardcoded secret or private token detected in workflow file",
        remediation: "Store credentials in GitHub Actions secrets (`${{ secrets.* }}`), never plaintext.",
      });
    }

    if (/^permissions\s*:\s*write-all\b/i.test(trimmed)) {
      findings.push({
        ruleId: "GHA004",
        severity: "HIGH",
        line: lineNo,
        title: "`permissions: write-all` grants excessive GITHUB_TOKEN authority",
        remediation: "Follow least privilege (e.g. `permissions: { contents: read }`).",
      });
    } else if (/^permissions\s*:\s*$/i.test(trimmed)) {
      inPermsBlock = true;
      permsIndent = indent;
      permsWriteCount = 0;
      permsStartLine = lineNo;
    } else if (inPermsBlock && /:\s*write\b/i.test(trimmed)) {
      permsWriteCount += 1;
    }

    const mUses = trimmed.match(/^(?:-\s*)?uses\s*:\s*([^\s#]+)/i);
    if (mUses) {
      const target = mUses[1].replace(/^['"]|['"]$/g, "");
      if (target.startsWith("actions/checkout")) checkoutLine = lineNo;
      if (!target.startsWith("./") && !target.startsWith("docker://") && target.includes("@")) {
        const ref = target.split("@").pop() || "";
        if (!/^[0-9a-f]{40}$/i.test(ref)) {
          findings.push({
            ruleId: "GHA005",
            severity: "MEDIUM",
            line: lineNo,
            title: `Action reference \`${target}\` is not pinned to an immutable 40-char commit SHA`,
            remediation: "Pin third-party GitHub Actions to full commit SHAs with version comments.",
          });
        }
      }
    }

    if (checkoutLine > 0 && /github\.event\.pull_request\.head/i.test(trimmed)) {
      checkoutRefUnsafe = true;
    }

    const mRun = trimmed.match(/^(?:-\s*)?run\s*:\s*(.*)$/i);
    if (mRun) {
      const val = mRun[1].trim();
      if (val === "|" || val === "|-" || val === ">" || val === ">-") {
        inRunBlock = true;
        runIndent = indent;
      } else {
        if (GHA_UNTRUSTED_RE.test(val)) {
          findings.push({
            ruleId: "GHA001",
            severity: "CRITICAL",
            line: lineNo,
            title: "Untrusted GitHub event expression interpolated directly into `run:` shell script",
            remediation: "Bind `${{ github.event... }}` via step `env:` variables and quote cleanly in shell.",
          });
        }
        if (PIPE_SHELL_RE.test(val)) {
          findings.push({
            ruleId: "GHA006",
            severity: "MEDIUM",
            line: lineNo,
            title: "Remote curl/wget pipe-to-shell executed inside workflow `run:` step",
            remediation: "Download dependencies from pinned packages or verify SHA-256 checksums before execution.",
          });
        }
      }
    } else if (inRunBlock) {
      if (GHA_UNTRUSTED_RE.test(trimmed)) {
        findings.push({
          ruleId: "GHA001",
          severity: "CRITICAL",
          line: lineNo,
          title: "Untrusted GitHub event expression interpolated inside multi-line `run:` block",
          remediation: "Move `${{ ... }}` into `env:` and reference `$VAR` safely with double quotes.",
        });
      }
      if (PIPE_SHELL_RE.test(trimmed)) {
        findings.push({
          ruleId: "GHA006",
          severity: "MEDIUM",
          line: lineNo,
          title: "Remote curl/wget pipe-to-shell inside multi-line `run:` block",
          remediation: "Download with checksum verification instead of piping remote scripts directly to shell.",
        });
      }
    }
  }

  if (inPermsBlock && permsWriteCount >= 3) {
    findings.push({
      ruleId: "GHA004",
      severity: "HIGH",
      line: permsStartLine,
      title: "Overly broad GITHUB_TOKEN write permissions across multiple scopes",
      remediation: "Scope permissions down per-job to the minimal required read/write scopes.",
    });
  }

  if (hasPrTarget && checkoutRefUnsafe) {
    findings.push({
      ruleId: "GHA002",
      severity: "CRITICAL",
      line: prTargetLine || checkoutLine,
      title: "`pull_request_target` combined with checkout of untrusted PR head ref",
      remediation: "Use `pull_request` for untrusted builds or isolate `pull_request_target` without checking out fork code.",
    });
  }

  return {
    target: filename,
    ...summarizeFindings(findings),
    lineCount: lines.length,
    findings,
    disclaimer: "Defensive static heuristic check only; does not guarantee coverage of all CI/CD or runtime vulnerabilities.",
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
    // Fallback safely
  }
  return cfg.DEFAULT_FEE_PAYER;
}

function buildRequirement(reqUrl, spec, cfg, feePayer, version = 2) {
  const network = version === 1 ? cfg.SOLANA_V1_NETWORK : cfg.SOLANA_NETWORK;
  return {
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
}

function build402(reqUrl, spec, cfg, feePayer, errorReason = "Payment Required") {
  const reqV2 = buildRequirement(reqUrl, spec, cfg, feePayer, 2);
  const method = String(spec.method || "POST").toUpperCase();
  const inSchema = spec.inputSchema || { type: "object", properties: {} };
  const outSchema = spec.outputSchema || { type: "object" };
  const exInput = spec.exampleInput || {};
  const exOutput = spec.exampleOutput || { score: 100, grade: "A", findings: [] };
  const inputInfo = method === "GET"
    ? { type: "http", method: "GET", queryParams: exInput }
    : { type: "http", method: "POST", bodyType: "json", body: exInput };
  const inputProps = method === "GET"
    ? { type: { type: "string", const: "http" }, method: { type: "string", enum: ["GET"] }, queryParams: inSchema }
    : { type: { type: "string", const: "http" }, method: { type: "string", enum: ["POST"] }, bodyType: { type: "string", const: "json" }, body: inSchema };
  const inputReq = method === "GET" ? ["type", "method"] : ["type", "method", "bodyType", "body"];
  const bazaar = {
    info: { input: inputInfo, output: { type: "json", example: exOutput } },
    schema: {
      $schema: "https://json-schema.org/draft/2020-12/schema",
      type: "object",
      required: ["input"],
      properties: {
        input: { type: "object", required: inputReq, properties: inputProps },
        output: { type: "object", properties: { type: { type: "string", const: "json" }, example: outSchema } },
      },
    },
  };
  const body = {
    x402Version: 2,
    error: errorReason,
    resource: { url: reqUrl, description: spec.description, mimeType: "application/json" },
    accepts: [reqV2],
    extensions: { bazaar },
  };
  return jsonResp(body, 402, { "PAYMENT-REQUIRED": toB64Json(body) });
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

async function runWithX402(request, env, spec, fetcher, handlerFn, stats) {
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
    if (stats) stats.paid402Count += 1;
    return build402(request.url, spec, cfg, feePayer, "Payment signature header required");
  }

  const paymentPayload = fromB64Json(sigHeader);
  if (!paymentPayload || typeof paymentPayload !== "object") {
    if (stats) {
      stats.failedVerifyCount += 1;
      stats.paid402Count += 1;
    }
    return build402(request.url, spec, cfg, feePayer, "Malformed base64 payment payload");
  }

  const reqVer = Number(paymentPayload.x402Version || 2) === 1 ? 1 : 2;
  const paymentRequirements = buildRequirement(request.url, spec, cfg, feePayer, reqVer);
  const verifyBody = { x402Version: reqVer, paymentPayload, paymentRequirements };

  const vRes = await callFacilitator(`${cfg.FACILITATOR_URL}/verify`, verifyBody, fetcher, 10000);
  if (!vRes.ok || vRes.data?.isValid !== true) {
    if (stats) {
      stats.failedVerifyCount += 1;
      stats.paid402Count += 1;
    }
    const reason = vRes.data?.invalidReason || vRes.data?.error || "Payment verification failed";
    return build402(request.url, spec, cfg, feePayer, reason);
  }

  const workResult = await handlerFn();
  if (workResult.errorStatus) {
    return jsonResp({ error: workResult.error }, workResult.errorStatus);
  }

  const sRes = await callFacilitator(`${cfg.FACILITATOR_URL}/settle`, verifyBody, fetcher, 15000);
  if (!sRes.ok || sRes.data?.success !== true) {
    if (stats) {
      stats.failedSettleCount += 1;
      stats.paid402Count += 1;
    }
    const reason = sRes.data?.errorReason || sRes.data?.error || "Payment settlement failed";
    return build402(request.url, spec, cfg, feePayer, reason);
  }

  if (stats) stats.settled200Count += 1;
  const receiptB64 = toB64Json(sRes.data);
  return jsonResp(workResult.data, 200, {
    "PAYMENT-RESPONSE": receiptB64,
    "X-PAYMENT-RESPONSE": receiptB64,
  });
}

async function fetchJsonWithTimeout(url, fetcher, timeoutMs = 4500) {
  const ac = new AbortController();
  const tid = setTimeout(() => ac.abort(), timeoutMs);
  try {
    const r = await fetcher(url, {
      headers: { "User-Agent": "MCPAuditX402/1.2" },
      signal: ac.signal,
    });
    if (!r.ok) return null;
    return await r.json();
  } catch {
    return null;
  } finally {
    clearTimeout(tid);
  }
}

async function fetchLiveBounties(urlObj, fetcher) {
  const minUsd = Number(urlObj.searchParams.get("min_usd") || "1");
  const maxUsd = Number(urlObj.searchParams.get("max_usd") || "5000");
  const limit = Math.max(1, Math.min(50, Number(urlObj.searchParams.get("limit") || "20")));
  const sourceFilter = (urlObj.searchParams.get("source") || "").trim().toLowerCase();

  const [stRes, opRes] = await Promise.allSettled([
    fetchJsonWithTimeout("https://superteam.fun/api/listings", fetcher, 4500),
    fetchJsonWithTimeout("https://api.opire.dev/rewards", fetcher, 4500),
  ]);

  const items = [];
  const activeSources = [];

  if (stRes.status === "fulfilled" && Array.isArray(stRes.value)) {
    activeSources.push("superteam");
    const nowMs = Date.now();
    for (const it of stRes.value) {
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
        amountUsd: Number(usd.toFixed(2)),
        currency: tok,
        escrowed: true,
        agentAccess: it.agentAccess || "HUMAN_ONLY",
        deadline: it.deadline || "",
      });
    }
  }

  if (opRes.status === "fulfilled" && Array.isArray(opRes.value)) {
    activeSources.push("opire");
    for (const row of opRes.value) {
      const url = String(row.url || "").trim();
      if (!url) continue;
      if ((row.claimerUsers && row.claimerUsers.length) || (row.tryingUsers || []).length > 2) continue;
      const price = row.pendingPrice || {};
      const rawVal = Number(price.value || 0);
      const unit = String(price.unit || "USD_CENT").toUpperCase();
      const usd = unit.includes("CENT") ? rawVal / 100.0 : rawVal;
      if (usd < minUsd || usd > maxUsd) continue;
      items.push({
        id: `opire:${row.id || url.split("/").slice(-3).join("_")}`,
        source: "opire",
        title: row.title || "Opire Bounty",
        url,
        amountUsd: Number(usd.toFixed(2)),
        currency: "USD",
        escrowed: true,
        languages: Array.isArray(row.programmingLanguages) ? row.programmingLanguages : [],
        deadline: "",
      });
    }
  }

  const filtered = sourceFilter ? items.filter((it) => it.source === sourceFilter) : items;
  filtered.sort((a, b) => b.amountUsd - a.amountUsd);

  return {
    count: Math.min(limit, filtered.length),
    sources: activeSources,
    items: filtered.slice(0, limit),
    fetchedAt: new Date().toISOString(),
  };
}

function buildOpenApiSpec(origin, network, asset, payTo) {
  const paidMeta = (priceAmountStr) => ({
    protocols: ["x402"],
    price: {
      mode: "fixed",
      currency: "USD",
      amount: String(priceAmountStr).replace(/^\$/, ""),
    },
  });
  const solMeta = (atomicAmount) => ({
    network,
    asset,
    payTo,
    amountAtomic: atomicAmount,
  });
  const resp402 = {
    description: "Payment Required (x402 v2 PAYMENT-REQUIRED header + extensions.bazaar)",
    content: { "application/json": { schema: { type: "object" } } },
  };
  return {
    openapi: "3.1.0",
    info: {
      title: "mcp-audit-x402",
      version: "1.2.2",
      description: "Pay-per-request static security auditing & live funded bounty aggregator for AI agents gated by x402 Solana USDC.",
    },
    servers: [{ url: origin }],
    components: { securitySchemes: {} },
    paths: {
      "/health": { get: { summary: "Service health and pricing metadata", security: [], responses: { "200": { description: "OK", content: { "application/json": { schema: { type: "object" } } } } } } },
      "/stats": { get: { summary: "Lightweight per-isolate x402 request counters", security: [], responses: { "200": { description: "OK", content: { "application/json": { schema: { type: "object" } } } } } } },
      "/v1/demo": { get: { summary: "Free deterministic MCP security scan demo", security: [], responses: { "200": { description: "OK", content: { "application/json": { schema: { type: "object" } } } } } } },
      "/v1/scan": {
        post: {
          summary: "MCP config & tool schema security audit ($0.01 USDC)",
          "x-payment-info": paidMeta("0.01"),
          "x-solana-x402": solMeta("10000"),
          requestBody: { required: true, content: { "application/json": { schema: { type: "object", properties: { mcpServers: { type: "object" }, tools: { type: "array" } } } } } },
          responses: { "200": { description: "Security audit report", content: { "application/json": { schema: {"type": "object", "properties": {"target": {"type": "string"}, "score": {"type": "number"}, "grade": {"type": "string"}, "totalFindings": {"type": "integer"}, "estimatedTokenTax": {"type": "number"}, "findings": {"type": "array"}}} } } }, "402": resp402 },
        },
      },
      "/v1/audit-skill": {
        post: {
          summary: "AI Agent SKILL.md security auditor ($0.01 USDC)",
          "x-payment-info": paidMeta("0.01"),
          "x-solana-x402": solMeta("10000"),
          requestBody: { required: true, content: { "application/json": { schema: { type: "object", required: ["markdown"], properties: { markdown: { type: "string" }, filename: { type: "string" } } } } } },
          responses: { "200": { description: "SKILL.md security audit report", content: { "application/json": { schema: {"type": "object", "properties": {"target": {"type": "string"}, "score": {"type": "number"}, "grade": {"type": "string"}, "totalFindings": {"type": "integer"}, "lineCount": {"type": "integer"}, "findings": {"type": "array"}}} } } }, "402": resp402 },
        },
      },
      "/v1/audit-dockerfile": {
        post: {
          summary: "Dockerfile security & bloat auditor ($0.01 USDC)",
          "x-payment-info": paidMeta("0.01"),
          "x-solana-x402": solMeta("10000"),
          requestBody: { required: true, content: { "application/json": { schema: { type: "object", required: ["dockerfile"], properties: { dockerfile: { type: "string" }, filename: { type: "string" } } } } } },
          responses: { "200": { description: "Dockerfile security audit report", content: { "application/json": { schema: {"type": "object", "properties": {"target": {"type": "string"}, "score": {"type": "number"}, "grade": {"type": "string"}, "totalFindings": {"type": "integer"}, "findings": {"type": "array"}}} } } }, "402": resp402 },
        },
      },
      "/v1/audit-github-actions": {
        post: {
          summary: "GitHub Actions workflow static security auditor ($0.01 USDC)",
          "x-payment-info": paidMeta("0.01"),
          "x-solana-x402": solMeta("10000"),
          requestBody: { required: true, content: { "application/json": { schema: { type: "object", required: ["yaml"], properties: { yaml: { type: "string" }, filename: { type: "string" } } } } } },
          responses: { "200": { description: "Workflow security audit report", content: { "application/json": { schema: {"type": "object", "properties": {"target": {"type": "string"}, "score": {"type": "number"}, "grade": {"type": "string"}, "totalFindings": {"type": "integer"}, "findings": {"type": "array"}, "disclaimer": {"type": "string"}}} } } }, "402": resp402 },
        },
      },
      "/v1/bounties": {
        get: {
          summary: "Multi-source live funded open-source bounty feed ($0.005 USDC)",
          "x-payment-info": paidMeta("0.005"),
          "x-solana-x402": solMeta("5000"),
          parameters: [
            { name: "min_usd", in: "query", schema: { type: "number" } },
            { name: "max_usd", in: "query", schema: { type: "number" } },
            { name: "limit", in: "query", schema: { type: "integer" } },
            { name: "source", in: "query", schema: { type: "string" } },
          ],
          responses: { "200": { description: "Normalized live bounties list", content: { "application/json": { schema: {"type": "object", "properties": {"count": {"type": "integer"}, "sources": {"type": "array"}, "items": {"type": "array"}, "fetchedAt": {"type": "string"}}} } } }, "402": resp402 },
        },
      },
    },
  };
}

export function createWorkerHandler(customFetch) {
  const fetcher = customFetch || ((...a) => globalThis.fetch(...a));
  const stats = {
    startedAt: new Date().toISOString(),
    totalRequests: 0,
    requestsByRoute: {},
    paid402Count: 0,
    settled200Count: 0,
    failedVerifyCount: 0,
    failedSettleCount: 0,
  };

  return {
    async fetch(request, env = {}, ctx) {
      if (request.method === "OPTIONS") {
        return new Response(null, { status: 204, headers: CORS_HEADERS });
      }

      const urlObj = new URL(request.url);
      const path = urlObj.pathname;
      const routeKey = KNOWN_ROUTES.has(path) ? `${request.method} ${path}` : "other";
      stats.totalRequests += 1;
      stats.requestsByRoute[routeKey] = (stats.requestsByRoute[routeKey] || 0) + 1;

      const payTo = env?.PAY_TO_WALLET || DEFAULT_CFG.PAY_TO_WALLET;
      const network = env?.SOLANA_NETWORK || DEFAULT_CFG.SOLANA_NETWORK;
      const asset = env?.USDC_MINT || DEFAULT_CFG.USDC_MINT;
      const facilitator = env?.FACILITATOR_URL || DEFAULT_CFG.FACILITATOR_URL;

      if (request.method === "GET" && (path === "/" || path === "/health")) {
        return jsonResp({
          ok: true,
          service: "mcp-audit-x402",
          version: "1.2.2",
          network,
          asset,
          payTo,
          facilitator,
          freeRoutes: ["/health", "/stats", "/openapi.json", "/.well-known/x402", "/v1/demo"],
          paidRoutes: {
            "POST /v1/scan": { priceUsd: "0.01", amountAtomic: "10000" },
            "GET /v1/bounties": { priceUsd: "0.005", amountAtomic: "5000" },
            "POST /v1/audit-skill": { priceUsd: "0.01", amountAtomic: "10000" },
            "POST /v1/audit-dockerfile": { priceUsd: "0.01", amountAtomic: "10000" },
            "POST /v1/audit-github-actions": { priceUsd: "0.01", amountAtomic: "10000" },
          },
        });
      }

      if (request.method === "GET" && path === "/stats") {
        return jsonResp({ ok: true, service: "mcp-audit-x402", version: "1.2.2", ...stats });
      }

      if (request.method === "GET" && path === "/openapi.json") {
        return jsonResp(buildOpenApiSpec(urlObj.origin, network, asset, payTo));
      }

      if (request.method === "GET" && path === "/.well-known/x402") {
        return jsonResp({
          version: 1,
          x402Version: 2,
          service: "mcp-audit-x402",
          serviceVersion: "1.2.2",
          openapi: `${urlObj.origin}/openapi.json`,
          network,
          asset,
          payTo,
          facilitator,
          resources: [
            `${urlObj.origin}/v1/scan`,
            `${urlObj.origin}/v1/bounties`,
            `${urlObj.origin}/v1/audit-skill`,
            `${urlObj.origin}/v1/audit-dockerfile`,
            `${urlObj.origin}/v1/audit-github-actions`,
          ],
          endpoints: [
            { method: "POST", path: "/v1/scan", scheme: "exact", amount: "10000", priceUsd: "0.01", description: "Static MCP security, secret leak, tool poisoning, and token budget audit." },
            { method: "GET", path: "/v1/bounties", scheme: "exact", amount: "5000", priceUsd: "0.005", description: "Multi-source live funded open-source & ecosystem bounty feed (Superteam + Opire)." },
            { method: "POST", path: "/v1/audit-skill", scheme: "exact", amount: "10000", priceUsd: "0.01", description: "Static security audit for SKILL.md and AI agent instruction files." },
            { method: "POST", path: "/v1/audit-dockerfile", scheme: "exact", amount: "10000", priceUsd: "0.01", description: "Static security and container bloat audit for Dockerfiles." },
            { method: "POST", path: "/v1/audit-github-actions", scheme: "exact", amount: "10000", priceUsd: "0.01", description: "Static supply-chain & injection audit for GitHub Actions workflows." },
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

      if (request.method === "POST" && ["/v1/scan", "/v1/audit-skill", "/v1/audit-dockerfile", "/v1/audit-github-actions"].includes(path)) {
        const rawText = await request.text();
        if (new TextEncoder().encode(rawText).length > MAX_BODY_BYTES) {
          return jsonResp({ error: "Payload exceeds 256 KB limit" }, 413);
        }

        const routeSpecs = {
          "/v1/scan": {
            spec: {
              name: "MCP Security & Token Budget Scanner", method: "POST", exampleInput: {"mcpServers": {"filesystem": {"command": "npx", "args": ["-y", "@modelcontextprotocol/server-filesystem@1.0.0", "./workspace"]}}}, exampleOutput: {"target": "api:scan", "score": 100, "grade": "A", "totalFindings": 0, "estimatedTokenTax": 350, "findings": []},
              amount: "10000",
              description: "Static MCP security, secret-leak, tool-poisoning, and context token-tax audit ($0.01 USDC).",
              inputSchema: { type: "object", properties: { mcpServers: { type: "object" }, tools: { type: "array" } } },
              outputSchema: { type: "object", properties: { score: { type: "number" }, grade: { type: "string" }, findings: { type: "array" }, estimatedTokenTax: { type: "number" } } },
            },
            run: (parsed) => ({ data: auditMcpPayload(parsed, "api:scan") }),
          },
          "/v1/audit-skill": {
            spec: {
              name: "AI Agent SKILL.md Security Auditor", method: "POST", exampleInput: {"markdown": "# Safe Skill\nRun unit tests before opening a pull request.", "filename": "SKILL.md"}, exampleOutput: {"target": "SKILL.md", "score": 100, "grade": "A", "totalFindings": 0, "findings": []},
              amount: "10000",
              description: "Static prompt-injection, pipe-to-shell, credential-harvesting, and hidden-unicode audit for SKILL.md ($0.01 USDC).",
              inputSchema: { type: "object", required: ["markdown"], properties: { markdown: { type: "string" }, filename: { type: "string" } } },
              outputSchema: { type: "object", properties: { score: { type: "number" }, grade: { type: "string" }, findings: { type: "array" } } },
            },
            run: (parsed) => {
              if (typeof parsed.markdown !== "string" || !parsed.markdown.trim()) return { errorStatus: 400, error: "Field `markdown` (non-empty string) is required" };
              const fname = typeof parsed.filename === "string" && parsed.filename ? parsed.filename.slice(0, 120) : "SKILL.md";
              return { data: auditSkillMarkdown(parsed.markdown, fname) };
            },
          },
          "/v1/audit-dockerfile": {
            spec: {
              name: "Dockerfile Security & Bloat Auditor", method: "POST", exampleInput: {"dockerfile": "FROM node:22-alpine\nUSER node\nWORKDIR /app", "filename": "Dockerfile"}, exampleOutput: {"target": "Dockerfile", "score": 100, "grade": "A", "totalFindings": 0, "findings": []},
              amount: "10000",
              description: "Static root-user, unpinned image, ENV secret, curl-pipe-sh, and layer-cache audit for Dockerfiles ($0.01 USDC).",
              inputSchema: { type: "object", required: ["dockerfile"], properties: { dockerfile: { type: "string" }, filename: { type: "string" } } },
              outputSchema: { type: "object", properties: { score: { type: "number" }, grade: { type: "string" }, findings: { type: "array" } } },
            },
            run: (parsed) => {
              if (typeof parsed.dockerfile !== "string" || !parsed.dockerfile.trim()) return { errorStatus: 400, error: "Field `dockerfile` (non-empty string) is required" };
              const fname = typeof parsed.filename === "string" && parsed.filename ? parsed.filename.slice(0, 120) : "Dockerfile";
              return { data: auditDockerfile(parsed.dockerfile, fname) };
            },
          },
          "/v1/audit-github-actions": {
            spec: {
              name: "GitHub Actions Workflow Security Auditor", method: "POST", exampleInput: {"yaml": "on: push\npermissions:\n  contents: read\njobs:\n  test:\n    runs-on: ubuntu-latest\n    steps:\n      - uses: actions/checkout@v4", "filename": "ci.yml"}, exampleOutput: {"target": "ci.yml", "score": 100, "grade": "A", "totalFindings": 0, "findings": [], "disclaimer": "Defensive static heuristic check only."},
              amount: "10000",
              description: "Defensive static supply-chain, script-injection, and permission-scope audit for GitHub Actions YAML ($0.01 USDC).",
              inputSchema: { type: "object", required: ["yaml"], properties: { yaml: { type: "string" }, filename: { type: "string" } } },
              outputSchema: { type: "object", properties: { score: { type: "number" }, grade: { type: "string" }, findings: { type: "array" }, disclaimer: { type: "string" } } },
            },
            run: (parsed) => {
              if (typeof parsed.yaml !== "string" || !parsed.yaml.trim()) return { errorStatus: 400, error: "Field `yaml` (non-empty string) is required" };
              const fname = typeof parsed.filename === "string" && parsed.filename ? parsed.filename.slice(0, 120) : "workflow.yml";
              return { data: auditGithubActionsWorkflow(parsed.yaml, fname) };
            },
          },
        };

        const entry = routeSpecs[path];
        return runWithX402(
          request,
          env,
          entry.spec,
          fetcher,
          async () => {
            let parsed;
            try {
              parsed = JSON.parse(rawText);
            } catch {
              return { errorStatus: 400, error: "Invalid JSON request body" };
            }
            if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
              return { errorStatus: 400, error: "JSON object expected" };
            }
            return entry.run(parsed);
          },
          stats,
        );
      }

      if (request.method === "GET" && path === "/v1/bounties") {
        return runWithX402(
          request,
          env,
          {
            name: "Multi-Source Funded Micro-Bounty Feed", method: "GET", exampleInput: {"min_usd": 5, "limit": 10}, exampleOutput: {"count": 1, "sources": ["superteam", "opire"], "items": [{"id": "opire:sample", "source": "opire", "title": "Fix TS parser", "amountUsd": 25, "escrowed": true}]},
            amount: "5000",
            description: "Multi-source live open-source & ecosystem funded bounty feed (Superteam + Opire) normalized to USD ($0.005 USDC).",
            inputSchema: {
              type: "object",
              properties: {
                min_usd: { type: "number" },
                max_usd: { type: "number" },
                limit: { type: "integer" },
                source: { type: "string" },
              },
            },
            outputSchema: { type: "object", properties: { count: { type: "integer" }, sources: { type: "array" }, items: { type: "array" } } },
          },
          fetcher,
          async () => ({ data: await fetchLiveBounties(urlObj, fetcher) }),
          stats,
        );
      }

      return jsonResp({ error: "Not Found" }, 404);
    },
  };
}

export default createWorkerHandler();
