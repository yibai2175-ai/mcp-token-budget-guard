# mcp-token-budget-guard

[![CI](https://github.com/yibai2175-ai/mcp-token-budget-guard/actions/workflows/ci.yml/badge.svg)](https://github.com/yibai2175-ai/mcp-token-budget-guard/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![M8ven Score](https://m8ven.ai/badge/mcp/yibai2175-ai-mcp-token-budget-guard-gy7jfq?v=142a809440b0e5c2f40633036365412d)](https://m8ven.ai/mcp/yibai2175-ai-mcp-token-budget-guard?s=readme)

**Zero-dependency Node 22 CLI, ESM library & GitHub Action to audit MCP tool schema token bloat across 8 deterministic checks.**

Before the user types a single word, connected MCP servers inject their full `tools/list` JSON schemas into every LLM prompt turn. Verbose descriptions, oversized enums, deeply nested schemas, unpaginated list endpoints, and redundant tools silently burn 10%–30%+ of your context window and degrade tool-calling accuracy.

`mcp-token-budget-guard` scans MCP `tools/list` payloads and `.mcp.json` configs offline in milliseconds with zero runtime dependencies — outputting a `0–100` efficiency score, `PASS`/`WARN`/`FAIL` verdict, estimated token footprint, `%` of context window consumed, recoverable token savings `%`, and actionable fixes.

- **Free Interactive Calculator:** [MCP Token Budget Calculator](https://yibai2175-ai.github.io/tools/mcp-token-budget-calculator/)
- **Companion Security Scanner:** [`mcp-security-audit`](https://github.com/yibai2175-ai/mcp-security-audit)

---

## Visual Preview & Case Study

![MCP Tool Schema Token Budget Audit & Context Savings](https://yibai2175-ai.github.io/assets/devto/fig_5333151.png)

> **See how these checks ship in production:** [48h Stripe Custom GPT to OAuth 2.1 MCP Migration Case Study](https://yibai2175-ai.github.io/case-studies/stripe-gpt-to-mcp-48h/)

---

## Quick Start

Requires **Node.js >= 22** (zero dependencies, nothing to install into `node_modules`).

```bash
# Audit an MCP tools/list JSON payload
npx github:yibai2175-ai/mcp-token-budget-guard examples/clean-slim-tools.json

# Or run directly from a local clone
node bin/mcp-token-budget-guard.mjs examples/bloated-enterprise-tools.json

# Audit a multi-server .mcp.json config
node bin/mcp-token-budget-guard.mjs examples/overloaded-mcp-json.json --format markdown

# Pipe tools/list JSON from stdin
cat tools.json | node bin/mcp-token-budget-guard.mjs - --context-window 128000 --json

# Preview before/after token savings & optimized JSON (read-only; never mutates input file)
node bin/mcp-token-budget-guard.mjs examples/bloated-enterprise-tools.json --optimize-preview

# Run built-in self-test
node bin/mcp-token-budget-guard.mjs --self-test
```

### Optimize Preview (`--optimize-preview`)

Trims verbose tool and schema descriptions `>180` chars (customizable via `--max-description-chars`), removes duplicate boilerplate descriptions, strips redundant `title`/`$comment` prose and oversized `examples`/`default` objects, shows exact token savings and `%` reduction, and prints a valid optimized JSON preview **without modifying the input file**. Add `--json` for machine-readable output.

Verbatim output from `examples/bloated-enterprise-tools.json` (first 14 lines; followed by remaining tools and the full `Optimized JSON Preview:`):

```text
$ node bin/mcp-token-budget-guard.mjs examples/bloated-enterprise-tools.json --optimize-preview | head -n 14
mcp-token-budget-guard v1.0.0 --optimize-preview
Source: examples/bloated-enterprise-tools.json (read-only preview; input file NOT modified)
Tools: 20 | Description cap: 180 chars | Optimizations: 100
Tokens: 21,892 -> 8,013 (saved 13,879 tokens, -63.4%)

Before / After Diff:
  * default:list_enterprise_orders: 1094 -> 401 tokens (saved 693, -63.3%)
      - trimmed description 531 -> 141 chars
      - trimmed 1 schema description(s) to <=180 chars
      - removed 1 duplicate boilerplate description(s)
      - removed 1 oversized examples block(s)
      - removed 1 oversized default object(s)
      - before: "This enterprise endpoint accepts loosely typed JSON payloads across legacy ERP, CRM, billing, ful..."
      + after:  "This enterprise endpoint accepts loosely typed JSON payloads across legacy ERP, CRM, billing, fulfillment, analytics, and compliance modules."
```

---

## The 8 Deterministic Checks

| Check ID | What It Detects | Default Threshold | Penalty Cap |
| :--- | :--- | :--- | :---: |
| `CONTEXT_BUDGET_EXCEEDED` | Total estimated schema tokens vs `contextWindow` | Warns `>10%`, fails `>20%` or `>100%` of `200,000` | `-35` |
| `VERBOSE_DESCRIPTION` | Tool descriptions that inflate every prompt turn | `>300` chars per tool (`>600` = high) | `-16` |
| `OVERSIZED_SCHEMA` | Monolithic or deeply nested `inputSchema` objects | `>12` properties or nesting depth `>3` | `-18` |
| `MISSING_PAGINATION` | `list`/`search`/`fetch`/`query` tools without pagination | Must include `limit`, `cursor`, `page`, or `offset` | `-15` |
| `UNBOUNDED_FIELDS` | String/array inputs missing bounds (without `enum`/`const`) | Requires `maxLength` (string) / `maxItems` (array) | `-12` |
| `DUPLICATE_TOOL_VERBS` | Exact duplicate tool names or overlapping synonym verbs | Same normalized name or `(verbGroup, resource)` | `-15` |
| `REDUNDANT_BLOAT` | Oversized enums, huge examples/defaults, repeated boilerplate | `enum >20`, `examples >400` chars or `>5`, `default >300` chars | `-18` |
| `MULTI_SERVER_OVERLOAD` | Too many total tools loaded across MCP servers | `>40` total tools (`>60` = high) | `-20` |

**Additive compression-survival lint — `BURIED_NORMATIVE_CONSTRAINT` (`medium`):** Flags verbose descriptions (`>=320` chars) that bury normative/safety clauses past char `160–180` (`40%` of description length), risking loss under context compression, and emits `compressionRisk` (`{ flaggedTools, totalNormativeClauses, buriedClauses }`) in JSON output without altering the 8 core checks.

**Additive SSRF / metadata advisory — `SSRF_METADATA_TARGET` (non-scoring `warning`):** Scans MCP config server URLs (`url`, `serverUrl`, `endpoint` in `mcpServers` and `servers`), tool `description` prose, and JSON Schema `default`/`const`/`enum`/`examples` strings (including nested values and `parameters` fallback) for IMDS (`169.254.0.0/16`), cloud metadata hostnames (`metadata.google.internal`, `metadata.goog`, `instance-data`, `instance-data.ec2.internal`), RFC 1918 private IPs, CGNAT (`100.64.0.0/10`), IPv4-mapped IPv6 (`::ffff:0:0/96`, dotted and hex), NAT64 (`64:ff9b::/96`), IPv6 ULA (`fc00::/7`), IPv6 link-local (`fe80::/10`, including zone IDs), and unspecified addresses (`0.0.0.0/8`, `::`), while sparing public hosts and explicit dev loopback (`localhost`, `*.localhost`, `127.0.0.1`, `[::1]`). Emits `advisoryChecks`, `advisorySummary`, and `advisoryWarnings` in JSON output (and an `Advisory Checks (non-scoring)` section in text/Markdown output when non-`SKIP`) without ever altering `estimatedTokens`, `score`, `verdict`, `counts`, `findings`, or CLI exit codes.

### Supported Input Shapes

- Standard MCP `tools/list` result: `{ "tools": [...] }`
- JSON-RPC envelope: `{ "jsonrpc": "2.0", "id": 1, "result": { "tools": [...] } }`
- Bare array of tools: `[ { "name": "...", "inputSchema": {...} } ]`
- `.mcp.json` config: `{ "mcpServers": { "server": { "tools": [...] } } }`
- Multi-server manifest: `{ "servers": [ { "name": "...", "tools": [...] } ] }`

---

## CLI Options & Exit Codes

```text
Usage: mcp-token-budget-guard <file|- (stdin)> [options]

Options:
  --mode <auto|tools|config>       Audit mode (default: auto)
  --format <text|json|markdown>    Output format (default: text)
  --json                           Alias for --format json
  --markdown, --md                 Alias for --format markdown
  --optimize-preview               Print before/after token savings diff & valid optimized JSON
                                   preview (trims descriptions >180 chars & redundant prose;
                                   read-only, never mutates input file)
  --context-window <tokens>        Model context window size (default: 200000)
  --warn-budget-pct <pct>          Context warning threshold % (default: 10)
  --max-budget-pct <pct>           Context fail threshold % (default: 20)
  --max-tools <n>                  Max total tools across servers (default: 40)
  --max-description-chars <n>      Max tool description length (default: 300; 180 in --optimize-preview)
  --min-score <0-100>              Minimum passing score (default: 80)
  --fail-on <high|medium|low|none> Exit 1 if finding meets/exceeds severity (default: high)
  --strict                         Treat any finding (including low) as FAIL (exit 1)
  --list-checks                    Print all 8 check IDs and exit 0
  --self-test                      Run built-in self-test suite and exit 0
  --version                        Print version and exit 0
  -h, --help                       Show help message
```

**Exit codes:**
- `0` — Audit passed (`PASS`, or `WARN` without `--strict` / `--fail-on` trigger) or preview generated
- `1` — Audit failed (`score < min-score` or severity gate triggered)
- `2` — Invalid arguments, unreadable file, or malformed JSON

---

## Sample Fixtures

| Fixture | Scope | Est. Tokens (`200k` Window) | Score & Verdict |
| :--- | :--- | :---: | :---: |
| [`examples/clean-slim-tools.json`](examples/clean-slim-tools.json) | 1 server, 4 slim tools | `~465` (`0.2%`) | **`100/100 PASS`** (`8/8`) |
| [`examples/bloated-enterprise-tools.json`](examples/bloated-enterprise-tools.json) | 1 server, 20 bloated tools | `~21,890` (`10.9%`) | **`0/100 FAIL`** (`1/8`, `95%` saveable) |
| [`examples/overloaded-mcp-json.json`](examples/overloaded-mcp-json.json) | 5 servers, 45 tools | `~3,533` (`1.8%`) | **`30/100 FAIL`** (`3/8`, `16.7%` saveable) |

---

## ESM Library Usage

```js
import fs from 'node:fs';
import {
  auditMcpPayload,
  formatReportText,
  formatReportMarkdown,
} from './src/index.mjs';

const payload = JSON.parse(fs.readFileSync('examples/clean-slim-tools.json', 'utf8'));
const report = auditMcpPayload(payload, {
  source: 'clean-slim-tools.json',
  contextWindow: 200000,
  minScore: 90,
});

console.log(report.score, report.verdict, report.estimatedTokens, report.potentialSavingsPercent);
console.log(formatReportText(report));
console.log(formatReportMarkdown(report));
```

---

## GitHub Action

Gate pull requests automatically whenever MCP tool schemas or `.mcp.json` change:

```yaml
name: MCP Token Budget Guard
on: [push, pull_request]

jobs:
  token-budget:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: yibai2175-ai/mcp-token-budget-guard@v1.0.0
        with:
          file: .mcp.json
          context-window: '200000'
          max-tools: '40'
          min-score: '80'
          fail-on: high
```

Outputs exposed: `score`, `verdict`, `estimated-tokens`, `context-percent`, `potential-savings-percent`, `checks-passed`, and `findings-total`. A full Markdown table is appended to `$GITHUB_STEP_SUMMARY`.

---

## Free Tools, Production Templates & Implementation Sprint

- **Free Browser Calculator (no install):** [MCP Token Budget Calculator](https://yibai2175-ai.github.io/tools/mcp-token-budget-calculator/)
- **Live Remote MCP Reference Server (ActionBridge MCP `v2.2.0` — `22` live read-only `/mcp` tools, `44` presets + 1-click Markdown Audit Report + shareable `?tool=&preset=&autorun=1` deep links, `5,883` tok / `95/100 PASS` / `BURIED_NORMATIVE_CONSTRAINT`, `30/30` EN/JP browser tools / `60` pages, 24-model `/lab v6.5`, [Glama MCP Connector (`TDQS 4.2/5.0`)](https://glama.ai/mcp/connectors/io.github.yibai2175-ai/actionbridge-mcp)):** `https://actionbridge-mcp-hf3mflzhvq-de.a.run.app/mcp`
- **Pack 06 `v6.0` — 22 Production MCP OAuth 2.1 Server Templates (66 slim, bounded tools with `readOnlyHint`/`dry_run` guards):** [Get Pack 06 `v6.0` on Gumroad — `$19` with code `MCP19`](https://yibai4.gumroad.com/l/wzhtph) (reg. `$29`)
- **All-Access Bundle v5.0 (Packs 01-06):** [Get All-Access Bundle v5.0 on Gumroad — `$45` with code `BUNDLE45` (`67% OFF`, `$135 → $45`, reg. `$59`)](https://yibai4.gumroad.com/l/hrtmnw)
- **Done-For-You 48-Hour MCP Audit, Slimming & OAuth 2.1 Migration Sprint (`$149`):** [Book the 48h Sprint on Gumroad](https://yibai4.gumroad.com/l/tzjabr)

Related open-source tools by **Yibai Studio / ActionBridge Labs**:
- [`mcp-security-audit`](https://github.com/yibai2175-ai/mcp-security-audit) — 10-check MCP security & tool-poisoning auditor (CLI + GitHub Action).
- [`mcp-rfc9728-probe`](https://github.com/yibai2175-ai/mcp-rfc9728-probe) — Probe live remote MCP servers for RFC 9728 Protected Resource Metadata, `401 WWW-Authenticate`, PKCE `S256`, plus additive `HTTPS_DOWNGRADE_REDIRECT` and `BROWSER_ORIGIN_BLOCKED` advisory checks.
- [`openapi-to-mcp-ts`](https://github.com/yibai2175-ai/openapi-to-mcp-ts) — Convert OpenAPI 3.0/3.1 specs into MCP `tools.json`, Zod schemas, and a Streamable HTTP handler.
- [`mcp-oauth21-starter`](https://github.com/yibai2175-ai/mcp-oauth21-starter) — Minimal OAuth 2.1 + PKCE `S256` + RFC 9728 MCP starter template.

---

## Development

```bash
npm run check      # node --check syntax verification
npm run self-test  # Built-in CLI self-test
npm test           # 46-test node:test suite
```

---

## Live Playground & 2026 Compliance Benchmark

Test real Streamable HTTP MCP workflows across **`22` live read-only `/mcp` tools (`44` presets + 1-click Markdown Audit Report + shareable `?tool=&preset=&autorun=1` deep links; `5,883` tok / `95/100 PASS`, `BURIED_NORMATIVE_CONSTRAINT`)** and explore **`30/30` EN/JP free browser tools (`60` localized pages, `135` sitemap routes, `60/60` reciprocal `hreflang`)**:

- **Historical 40-Server Snapshot (`2026-12-22`, `28` OAuth / `12` public; expanded to 52 servers — `228/379` PASS, `60.2%` — in the live report):** **`182/286` applicable checks PASS (`63.6%`)** · **`3/40` (`7.5%`) perfect `7/7`** (`ActionBridge MCP`, `WorkOS`, `Firecrawl`) · **`34/40` (`85.0%`)** missing `Access-Control-Expose-Headers: Mcp-Session-Id` · **`23/40` (`57.5%`)** failing `OPTIONS` CORS preflight · **`22/40` (`55.0%`)** failing `/mcp/` trailing-slash safety · **`5/28` (`17.9%`)** invalid/missing RFC 9728 Protected Resource Metadata · **`7/14` (`50.0%`)** failing invalid JSON-RPC `-32600` · **`13,206 / 55,767` est. tokens saveable (`23.7%`)** in the 10-public-server token-budget subset (mean guard score `66.2/100`, median `72.0/100`).

| Resource | Link |
| :--- | :--- |
| **Live 22-Tool MCP Playground (`v2.2.0`)** (`44` presets + 1-click Markdown Audit Report + `?tool=&preset=&autorun=1` deep links) | [actionbridge-mcp-hf3mflzhvq-de.a.run.app/playground](https://actionbridge-mcp-hf3mflzhvq-de.a.run.app/playground) · [Dogfood Audit (`5,883` tok / `95/100 PASS`)](https://actionbridge-mcp-hf3mflzhvq-de.a.run.app/playground?tool=audit_mcp_token_budget&preset=dogfood) |
| **Glama MCP Connector (`TDQS 4.2/5.0`)** | [glama.ai/mcp/connectors/io.github.yibai2175-ai/actionbridge-mcp](https://glama.ai/mcp/connectors/io.github.yibai2175-ai/actionbridge-mcp) |
| **52-Server 2026 Compliance Benchmark Report** | [yibai2175-ai.github.io/reports/mcp-2026-compliance-benchmark/](https://yibai2175-ai.github.io/reports/mcp-2026-compliance-benchmark/) |
| **Free Browser Tools Hub (`30/30` EN/JP, `60` localized pages, `135` sitemap routes, `60/60` reciprocal `hreflang`)** | [EN](https://yibai2175-ai.github.io/tools/) · [JP](https://yibai2175-ai.github.io/jp/tools/) |
| **Tool #23: RFC 9728 PRM JSON & `WWW-Authenticate` Generator** | [EN](https://yibai2175-ai.github.io/tools/rfc9728-prm-json-generator/) · [JP](https://yibai2175-ai.github.io/jp/tools/rfc9728-prm-json-generator/) |
| **Tool #24: OAuth 2.1 JWT `aud`/`iss`/`scope` & PKCE Inspector** | [EN](https://yibai2175-ai.github.io/tools/mcp-jwt-aud-pkce-inspector/) · [JP](https://yibai2175-ai.github.io/jp/tools/mcp-jwt-aud-pkce-inspector/) |
| **Tool #25: `stdio` → Streamable HTTP + OAuth 2.1 Migrator** | [EN](https://yibai2175-ai.github.io/tools/mcp-stdio-to-streamable-http-migrator/) · [JP](https://yibai2175-ai.github.io/jp/tools/mcp-stdio-to-streamable-http-migrator/) |
| **Tool #26: `307/308` Redirect, CORS & JSON-RPC Simulator** (`7` scenarios + Caddy, `HTTPS_DOWNGRADE_REDIRECT`, `BROWSER_ORIGIN_BLOCKED`) | [EN](https://yibai2175-ai.github.io/tools/mcp-error-cors-redirect-simulator/) · [JP](https://yibai2175-ai.github.io/jp/tools/mcp-error-cors-redirect-simulator/) |
| **Tool #27: Legacy HTTP+SSE → Streamable HTTP Migrator** | [EN](https://yibai2175-ai.github.io/tools/mcp-sse-to-streamable-http-migrator/) · [JP](https://yibai2175-ai.github.io/jp/tools/mcp-sse-to-streamable-http-migrator/) |
| **Tool #28: OAuth 2.1 Least-Privilege Scope & Step-Up Auth Designer** | [EN](https://yibai2175-ai.github.io/tools/mcp-oauth-scope-matrix-designer/) · [JP](https://yibai2175-ai.github.io/jp/tools/mcp-oauth-scope-matrix-designer/) |
| **Tool #29: DCR vs CIMD Client Registration Advisor** | [EN](https://yibai2175-ai.github.io/tools/mcp-dcr-cimd-registration-advisor/) · [JP](https://yibai2175-ai.github.io/jp/tools/mcp-dcr-cimd-registration-advisor/) |
| **Tool #30: MCP Compliance Readiness Scorecard** | [EN](https://yibai2175-ai.github.io/tools/mcp-compliance-readiness-scorecard/) · [JP](https://yibai2175-ai.github.io/jp/tools/mcp-compliance-readiness-scorecard/) |
| **Pack 06 `v6.0` — Production MCP & OAuth 2.1 Kit (`$19` w/ `MCP19`)** | [yibai4.gumroad.com/l/wzhtph](https://yibai4.gumroad.com/l/wzhtph) |
| **All-Access Bundle v5.0 (Packs 01-06)** (`$135 → $45` w/ `BUNDLE45`, `67% OFF`, reg. `$59`) | [yibai4.gumroad.com/l/hrtmnw](https://yibai4.gumroad.com/l/hrtmnw) |
| **48h Done-For-You MCP Migration Sprint (`$149`)** | [yibai4.gumroad.com/l/tzjabr](https://yibai4.gumroad.com/l/tzjabr) |

---

## License

MIT © 2026 **Yibai Studio / ActionBridge Labs** (`yibai2175@gmail.com`)
