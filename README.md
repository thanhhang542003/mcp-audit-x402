# mcp-audit-x402

Zero-dependency Cloudflare Worker paid micro-API gated by **x402** micropayments on Solana USDC (`PayAI` facilitator).

## Endpoints
- `GET /health` (Free) — service metadata, payTo address, pricing table
- `GET /stats` (Free) — lightweight per-isolate telemetry
- `GET /openapi.json` (Free) — OpenAPI 3.1.0 specification with `x-payment-info` extensions
- `GET /.well-known/x402` (Free) — machine-readable x402 v2 resource discovery
- `GET /v1/demo` (Free) — deterministic MCP security scan demo
- `POST /v1/scan` (`0.01 USDC`) — static MCP security, secret-leak, prompt-injection & token budget audit
- `POST /v1/audit-skill` (`0.01 USDC`) — static audit for `SKILL.md` & agent instructions
- `POST /v1/audit-dockerfile` (`0.01 USDC`) — static security & bloat audit for `Dockerfile`
- `POST /v1/audit-github-actions` (`0.01 USDC`) — static supply-chain & script-injection audit for GitHub Actions workflows
- `GET /v1/bounties` (`0.005 USDC`) — live funded multi-source bounty feed (Superteam + Opire)

## Local Test
```bash
node --test test/worker.test.mjs
```

## Attribution & License
Maintained by `ToanHangDev` (`thanhhang542003`). MIT License.
