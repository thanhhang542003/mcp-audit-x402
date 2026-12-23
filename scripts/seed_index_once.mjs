#!/usr/bin/env node
/**
 * Opt-in, ONE-SHOT x402 indexing seed script (INTERNAL_TEST ONLY).
 *
 * PURPOSE:
 *   PayAI Bazaar & Agentic Market index an endpoint after its first real
 *   verified + settled x402 payment ($0.002 Base USDC on POST /v1/web/read).
 *   This script is NEVER run automatically by any bot or CI job.
 *   Run manually ONLY from a funded external wallet you own — and note that
 *   payout_watcher.py tags self-wallet calls as INTERNAL_TEST (never revenue).
 *
 * USAGE:
 *   BUYER_PRIVATE_KEY=0x... node scripts/seed_index_once.mjs
 *
 * Optional:
 *   TARGET_URL=https://mcp-audit-x402.thanhhang542003.workers.dev/v1/web/read
 *   PROBE_PAGE=https://example.com
 *
 * Dependencies (install locally only if running this script):
 *   npm install --no-save @x402/fetch @x402/evm viem
 */

const TARGET_URL = process.env.TARGET_URL || "https://mcp-audit-x402.thanhhang542003.workers.dev/v1/web/read";
const PROBE_PAGE = process.env.PROBE_PAGE || "https://example.com";
const KEY = (process.env.BUYER_PRIVATE_KEY || "").trim();

if (!KEY || !KEY.startsWith("0x") || KEY.length !== 66) {
  console.error("STOP: Set BUYER_PRIVATE_KEY=0x<64-hex-chars> for a funded Base USDC wallet (~$0.01 USDC).");
  console.error("Example: BUYER_PRIVATE_KEY=0x... node scripts/seed_index_once.mjs");
  process.exit(1);
}

console.log("[INTERNAL_TEST] Checking 402 payment challenge first:", TARGET_URL);
const pre = await fetch(TARGET_URL, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ url: PROBE_PAGE }),
});
if (pre.status !== 402) {
  console.error(`Unexpected pre-check HTTP ${pre.status}; aborting.`);
  process.exit(1);
}

let x402FetchMod, x402EvmMod, viemMod;
try {
  x402FetchMod = await import("@x402/fetch");
  x402EvmMod = await import("@x402/evm/exact/client");
  viemMod = await import("viem/accounts");
} catch {
  console.error("Missing optional client packages. Install once (outside repo lockfile):");
  console.error("  npm install --no-save @x402/fetch @x402/evm viem");
  process.exit(1);
}

const account = viemMod.privateKeyToAccount(KEY);
const client = new x402FetchMod.x402Client();
x402EvmMod.registerExactEvmScheme(client, { signer: account });
const fetchWithPay = x402FetchMod.wrapFetchWithPayment(fetch, client);

console.log("[INTERNAL_TEST] Sending ONE $0.002 Base USDC call (not counted as customer revenue)...");
const res = await fetchWithPay(TARGET_URL, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ url: PROBE_PAGE }),
});
console.log("HTTP_STATUS=", res.status);
console.log("PAYMENT_RESPONSE=", Boolean(res.headers.get("PAYMENT-RESPONSE") || res.headers.get("X-PAYMENT-RESPONSE")));
const bodyText = await res.text();
console.log("BODY_PREVIEW=", bodyText.slice(0, 400));
if (res.status === 200) {
  console.log("Done! Re-check https://agentic.market/validate and https://facilitator.payai.network/discovery/resources?limit=500");
}
