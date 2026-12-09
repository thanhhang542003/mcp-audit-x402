# mcp-audit-x402

Zero-dependency Cloudflare Worker paid micro-API gated by **x402** micropayments on Solana USDC (`PayAI` facilitator), featuring static security analyzers, **Workers AI** defensive code/prompt review, live multi-source bounties, and **Streamable HTTP MCP** discovery.

## Free Discovery & Utility Endpoints
- `GET /health` — service metadata, `payTo` Solana address, and pricing table (`v2.0.0`)
- `GET /stats` — per-isolate request telemetry, lazy `startedAt`, and sanitized `recentSettlements`
- `GET /openapi.json` — OpenAPI 3.1.0 specification with `x-payment-info` and `x-solana-x402` extensions
- `GET /.well-known/x402` — machine-readable x402 v2 resource discovery
- `GET /llms.txt` — plain-text agent catalog & pricing guide
- `GET /mcp` & `POST /mcp` — Streamable HTTP MCP JSON-RPC 2.0 (`list_x402_paid_tools`, `preview_mcp_scan`)
- `GET /v1/demo` — deterministic MCP security scan demo

## Paid Endpoints (Solana USDC via PayAI)
- `POST /v1/scan` (`0.01 USDC`) — static MCP security, secret-leak, prompt-injection & token budget audit
- `POST /v1/audit-skill` (`0.01 USDC`) — static audit for `SKILL.md` & agent instructions
- `POST /v1/audit-dockerfile` (`0.01 USDC`) — static security & bloat audit for `Dockerfile`
- `POST /v1/audit-github-actions` (`0.01 USDC`) — static supply-chain & script-injection audit for GitHub Actions workflows
- `GET /v1/bounties` (`0.005 USDC`) — live funded multi-source bounty feed (Superteam + Opire)
- `POST /v1/ai-security-audit` (`0.05 USDC`) — settlement-first defensive CWE/hardening review & remediation diff (`Workers AI` + static)
- `POST /v1/ai-code-review` (`0.03 USDC`) — settlement-first unified diff quality, correctness & defensive safety review (`Workers AI` + static)
- `POST /v1/ai-prompt-shield` (`0.02 USDC`) — settlement-first prompt-injection, BiDi unicode & exfiltration indicator shield (`Workers AI` + static)

> **Note:** Paid AI routes validate request size (`<= 50 KB`) and verify & settle x402 payment **before** invoking Workers AI. All analyzers are strictly defensive.

## Local Test
```bash
node --test test/worker.test.mjs
```

## Attribution & License
Maintained by `ToanHangDev` (`thanhhang542003`). MIT License.
