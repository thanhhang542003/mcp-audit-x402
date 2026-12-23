# mcp-audit-x402 v3.0.0

Zero-dependency Cloudflare Worker paid micro-API gated by **dual-chain x402 USDC micropayments** (**Base `eip155:8453`** + **Solana `solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp`** via `PayAI` facilitator).

Built for AI agents and developers needing fast, micro-priced (`$0.001`–`$0.03` USDC) web reading, metadata/JSON extraction, agent safety checks, A2A discovery validation, GitHub repo intelligence, token liquidity/risk flags, defensive security audits, and live funded bounties.

## Dual-Chain Payment Networks
- **Base Mainnet (primary):** `eip155:8453` — USDC `0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913` (`EIP-3009`, gasless)
- **Solana Mainnet:** `solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp` — USDC `EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v`
- **Facilitator:** `https://facilitator.payai.network`

## Free Discovery & Preview Endpoints
- `GET /health` — service metadata, dual-chain `payTo` addresses, and all 15 route prices (`v3.0.0`)
- `GET /stats` — per-isolate request telemetry, network counts, and 3-part settlement receipts
- `GET /favicon.ico` — crisp SVG service icon
- `GET /openapi.json` — OpenAPI 3.1.0 specification with `x-payment-info`, `x-base-x402`, and `x-solana-x402`
- `GET /.well-known/x402` — machine-readable x402 v2 resource discovery
- `GET /.well-known/agent-card.json` — A2A Agent Card manifest
- `GET /.well-known/mcp.json` — Streamable HTTP MCP discovery manifest
- `GET /llms.txt` & `GET /llms-full.txt` — compact & full agent integration guides
- `GET /mcp` & `POST /mcp` — Streamable HTTP MCP JSON-RPC 2.0 (`list_x402_paid_tools`, `preview_mcp_scan`)
- `GET /v1/demo` — free deterministic audit demo & AI previews

## Paid x402 Endpoints (Base + Solana USDC)

### High-Demand Agent & Data Utilities
| Method | Endpoint | Price (USDC) | Description |
| --- | --- | --- | --- |
| `POST` | `/v1/web/meta` | `$0.001` | SEO, OpenGraph, Twitter, canonical, JSON-LD & heading extraction (SSRF-guarded) |
| `POST` | `/v1/agent/injection-check` | `$0.001` | Ultra-fast deterministic prompt-injection, BiDi & exfil-beacon scanner |
| `POST` | `/v1/web/read` | `$0.002` | Public HTTPS URL to clean Markdown + token/word count + injection warning |
| `GET` | `/v1/agent/a2a-card-validate` | `$0.002` | Fetch & score an A2A `agent-card.json` for schema/x402 completeness |
| `POST` | `/v1/web/extract` | `$0.003` | Structured extraction (headings, links, images, code blocks, tables, JSON-LD, keyword matches) |
| `GET` | `/v1/github/repo-intel` | `$0.003` | Public GitHub repo telemetry, stack/MCP/CI/Docker detection & health score |
| `GET` | `/v1/crypto/token-risk` | `$0.003` | DexScreener live liquidity, FDV, 24h flow ratio & heuristic risk flags (Base/Solana) |
| `GET` | `/v1/bounties` | `$0.003` | Live funded multi-source bounty feed (Superteam + Opire, 15m cache) |

### Defensive Security Audits & Workers AI Reviews
| Method | Endpoint | Price (USDC) | Description |
| --- | --- | --- | --- |
| `POST` | `/v1/scan` | `$0.005` | Static MCP security, secret-leak, tool-poisoning & token budget audit |
| `POST` | `/v1/audit-skill` | `$0.005` | Static audit for `SKILL.md` & agent instructions |
| `POST` | `/v1/audit-dockerfile` | `$0.005` | Static security & bloat audit for `Dockerfile` |
| `POST` | `/v1/audit-github-actions` | `$0.005` | Static supply-chain & script-injection audit for GitHub Actions YAML |
| `POST` | `/v1/ai-prompt-shield` | `$0.01` | Settlement-first Workers AI + static prompt-injection shield (`<= 50 KB`) |
| `POST` | `/v1/ai-code-review` | `$0.02` | Settlement-first Workers AI + static unified PR diff review (`<= 50 KB`) |
| `POST` | `/v1/ai-security-audit` | `$0.03` | Settlement-first Workers AI + static defensive CWE audit & fix diff (`<= 50 KB`) |

## Security Guarantees
- Strict SSRF guard on all URL-fetching routes: `https:` only, no credentials, no private/loopback/link-local/CGNAT/metadata hosts, manual redirect re-validation (max 3 hops), 7s timeout, 1.5 MB body cap.
- AI routes validate payload size (`<= 50 KB`) and settle x402 payment **before** calling Workers AI.
- All analyzers are strictly defensive.

## Local Test
```bash
node --test test/worker.test.mjs
```

## Attribution & License
Maintained by `ToanHangDev` (`thanhhang542003`). MIT License.
