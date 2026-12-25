# AGENTS.md — mcp-token-budget-guard

Zero-dependency Node 22 ESM CLI, library, and GitHub Action auditing MCP tool schema token bloat across 8 deterministic checks.

## 1. Architecture & Key Paths
- `src/index.mjs` — core token estimator, 8 deterministic checks, `0–100` scorer, and optimization engine (ESM export).
- `bin/mcp-token-budget-guard.mjs` — CLI entrypoint (`--self-test`, `--optimize-preview`, CI exit codes).
- `test/selftest.mjs` — unit and integration test suite.
- `examples/` — sample fixtures (`clean-slim-tools.json`, `bloated-enterprise-tools.json`, `overloaded-mcp-json.json`).
- `action.yml` & `.github/workflows/ci.yml` — composite GitHub Action and CI workflow.

## 2. Verification Commands
- `npm run check` — syntax-checks `src/index.mjs`, `bin/mcp-token-budget-guard.mjs`, and `test/selftest.mjs`.
- `npm test` — runs `node test/selftest.mjs`.
- `npm run self-test` — runs `node bin/mcp-token-budget-guard.mjs --self-test`.
- Smoke check: `node bin/mcp-token-budget-guard.mjs examples/clean-slim-tools.json` (exit `0`) and `examples/bloated-enterprise-tools.json` (exit `1`).

## 3. Non-Negotiable Invariants
- **Zero dependencies & Node >= 22**: use Node 22 built-ins only; never add runtime packages or `node_modules`.
- **Determinism & contract stability**: keep scoring (`0–100`), `PASS`/`WARN`/`FAIL` verdicts, exit codes, and JSON output schemas backward-compatible.
- **No retired subscription copy**: never introduce retired monthly subscription wording in docs, CLI output, or fixtures.
- **Public OPSEC hygiene**: never commit internal Drive IDs, private emails/drafts, local filesystem paths, secrets, or personal identifying info.
