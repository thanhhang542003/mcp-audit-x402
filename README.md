# mcp-audit-x402

Zero-dependency Cloudflare Worker paid micro-API gated by **x402** micropayments on Solana USDC (`PayAI` facilitator).

## Endpoints
- `GET /health` (Free) — service metadata, payTo address, pricing table
- `GET /.well-known/x402` (Free) — machine-readable x402 v2 resource discovery
- `GET /v1/demo` (Free) — deterministic MCP security scan demo
- `POST /v1/scan` (`0.01 USDC`) — static MCP security, secret-leak, prompt-injection & token budget audit
- `GET /v1/bounties` (`0.005 USDC`) — live filtered open-source bounty feed

## Local Test
```bash
node --test test/worker.test.mjs
```

## Attribution & License
Maintained by `ToanHangDev` (`thanhhang542003`). MIT License.
