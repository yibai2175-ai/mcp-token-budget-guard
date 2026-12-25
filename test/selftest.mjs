/**
 * mcp-token-budget-guard — Comprehensive Test Suite (Node 22 built-in node:test)
 * Copyright (c) 2026 Yibai Studio / ActionBridge Labs (MIT)
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  VERSION,
  CHECKS,
  auditMcpPayload,
  normalizeMcpPayload,
  estimateTokens,
  formatReportText,
  formatReportMarkdown,
  optimizeMcpPayload,
  formatOptimizePreviewText,
  classifyBlockedSsrfHost,
  evaluateToolsAndConfigSsrfAdvisory,
} from '../src/index.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const BIN = path.join(ROOT, 'bin', 'mcp-token-budget-guard.mjs');
const EXAMPLES = path.join(ROOT, 'examples');

function runCli(args, input) {
  return spawnSync(process.execPath, [BIN, ...args], {
    input,
    encoding: 'utf8',
    cwd: ROOT,
  });
}

function loadExample(filename) {
  return JSON.parse(fs.readFileSync(path.join(EXAMPLES, filename), 'utf8'));
}

test('1. CHECKS exports exactly 8 unique check definitions', () => {
  assert.equal(CHECKS.length, 8);
  const ids = new Set(CHECKS.map((c) => c.id));
  assert.equal(ids.size, 8);
  assert.ok(ids.has('CONTEXT_BUDGET_EXCEEDED'));
  assert.ok(ids.has('VERBOSE_DESCRIPTION'));
  assert.ok(ids.has('OVERSIZED_SCHEMA'));
  assert.ok(ids.has('MISSING_PAGINATION'));
  assert.ok(ids.has('UNBOUNDED_FIELDS'));
  assert.ok(ids.has('DUPLICATE_TOOL_VERBS'));
  assert.ok(ids.has('REDUNDANT_BLOAT'));
  assert.ok(ids.has('MULTI_SERVER_OVERLOAD'));
});

test('2. estimateTokens uses deterministic ~4 chars/token heuristic', () => {
  assert.equal(estimateTokens(''), 0);
  assert.equal(estimateTokens(null), 0);
  assert.equal(estimateTokens('abcd'), 1);
  assert.equal(estimateTokens('abcde'), 2);
  assert.equal(estimateTokens({ a: 1 }), Math.ceil(JSON.stringify({ a: 1 }).length / 4));
});

test('3. clean-slim-tools.json fixture scores 100 PASS with 8/8 checks', () => {
  const report = auditMcpPayload(loadExample('clean-slim-tools.json'), {
    source: 'examples/clean-slim-tools.json',
  });
  assert.equal(report.score, 100);
  assert.equal(report.verdict, 'PASS');
  assert.equal(report.checksPassed, 8);
  assert.equal(report.counts.total, 0);
  assert.equal(report.potentialSavingsPercent, 0);
});

test('4. bloated-enterprise-tools.json fixture returns FAIL and exceeds 10% of 200k', () => {
  const report = auditMcpPayload(loadExample('bloated-enterprise-tools.json'), {
    source: 'examples/bloated-enterprise-tools.json',
  });
  assert.equal(report.verdict, 'FAIL');
  assert.equal(report.score, 0);
  assert.ok(report.contextPercent > 10);
  assert.ok(report.potentialSavingsPercent > 50);
  const triggered = new Set(report.findings.map((f) => f.checkId));
  assert.ok(triggered.has('CONTEXT_BUDGET_EXCEEDED'));
  assert.ok(triggered.has('VERBOSE_DESCRIPTION'));
  assert.ok(triggered.has('OVERSIZED_SCHEMA'));
  assert.ok(triggered.has('MISSING_PAGINATION'));
  assert.ok(triggered.has('UNBOUNDED_FIELDS'));
  assert.ok(triggered.has('DUPLICATE_TOOL_VERBS'));
  assert.ok(triggered.has('REDUNDANT_BLOAT'));
});

test('5. overloaded-mcp-json.json fixture returns FAIL with MULTI_SERVER_OVERLOAD', () => {
  const report = auditMcpPayload(loadExample('overloaded-mcp-json.json'), {
    source: 'examples/overloaded-mcp-json.json',
  });
  assert.equal(report.mode, 'config');
  assert.equal(report.serverCount, 5);
  assert.equal(report.toolCount, 45);
  assert.equal(report.verdict, 'FAIL');
  assert.ok(report.findings.some((f) => f.checkId === 'MULTI_SERVER_OVERLOAD'));
});

test('6. Check 1: CONTEXT_BUDGET_EXCEEDED warns >10% and fails >20% / >100%', () => {
  const payload = {
    tools: [
      {
        name: 'echo_item',
        description: 'a'.repeat(280),
        inputSchema: {
          type: 'object',
          properties: {
            id: { type: 'string', maxLength: 32 },
          },
        },
      },
    ],
  };
  const tok = estimateTokens(payload.tools[0]);

  const warnReport = auditMcpPayload(payload, { contextWindow: Math.floor(tok / 0.12) });
  const warnFinding = warnReport.findings.find((f) => f.checkId === 'CONTEXT_BUDGET_EXCEEDED');
  assert.ok(warnFinding);
  assert.equal(warnFinding.severity, 'medium');
  assert.equal(warnReport.verdict, 'WARN');

  const highReport = auditMcpPayload(payload, { contextWindow: Math.floor(tok / 0.25) });
  const highFinding = highReport.findings.find((f) => f.checkId === 'CONTEXT_BUDGET_EXCEEDED');
  assert.ok(highFinding);
  assert.equal(highFinding.severity, 'high');
  assert.equal(highReport.verdict, 'FAIL');

  const over100 = auditMcpPayload(payload, { contextWindow: Math.max(10, tok - 10) });
  assert.ok(over100.contextPercent > 100);
  assert.equal(over100.verdict, 'FAIL');
});

test('7. Check 2: VERBOSE_DESCRIPTION triggers above 300 chars and escalates >600', () => {
  const r1 = auditMcpPayload({
    tools: [{ name: 'ping_one', description: 'a'.repeat(301), inputSchema: { type: 'object', properties: {} } }],
  });
  const f1 = r1.findings.find((f) => f.checkId === 'VERBOSE_DESCRIPTION');
  assert.ok(f1);
  assert.equal(f1.severity, 'medium');

  const r2 = auditMcpPayload({
    tools: [{ name: 'ping_two', description: 'a'.repeat(601), inputSchema: { type: 'object', properties: {} } }],
  });
  const f2 = r2.findings.find((f) => f.checkId === 'VERBOSE_DESCRIPTION');
  assert.ok(f2);
  assert.equal(f2.severity, 'high');
});

test('8. Check 3: OVERSIZED_SCHEMA catches >12 properties and nesting depth >3', () => {
  const manyProps = {};
  for (let i = 0; i < 13; i++) {
    manyProps[`p${i}`] = { type: 'integer' };
  }
  const rProps = auditMcpPayload({
    tools: [{ name: 'bulk_op', description: 'Op.', inputSchema: { type: 'object', properties: manyProps } }],
  });
  assert.ok(rProps.findings.some((f) => f.checkId === 'OVERSIZED_SCHEMA'));

  const deepSchema = {
    type: 'object',
    properties: {
      a: {
        type: 'object',
        properties: {
          b: {
            type: 'object',
            properties: {
              c: {
                type: 'object',
                properties: {
                  leaf: { type: 'string', maxLength: 16 },
                },
              },
            },
          },
        },
      },
    },
  };
  const rDepth = auditMcpPayload({
    tools: [{ name: 'deep_op', description: 'Deep.', inputSchema: deepSchema }],
  });
  assert.ok(rDepth.findings.some((f) => f.checkId === 'OVERSIZED_SCHEMA' && f.message.includes('nesting depth')));
});

test('9. Check 4: MISSING_PAGINATION catches list/search/fetch/query without pagination params', () => {
  const verbs = ['list_users', 'search_docs', 'fetch_logs', 'query_metrics'];
  const rFail = auditMcpPayload({
    tools: verbs.map((name) => ({
      name,
      description: 'Read records.',
      inputSchema: { type: 'object', properties: { filter: { type: 'string', maxLength: 64 } } },
    })),
  });
  const missing = rFail.findings.filter((f) => f.checkId === 'MISSING_PAGINATION');
  assert.equal(missing.length, 4);

  const rPass = auditMcpPayload({
    tools: [
      {
        name: 'list_users',
        description: 'List users.',
        inputSchema: { type: 'object', properties: { limit: { type: 'integer' } } },
      },
      {
        name: 'search_docs',
        description: 'Search docs.',
        inputSchema: { type: 'object', properties: { nextCursor: { type: 'string', maxLength: 64 } } },
      },
      {
        name: 'fetch_logs',
        description: 'Fetch logs.',
        inputSchema: { type: 'object', properties: { page: { type: 'integer' } } },
      },
      {
        name: 'query_metrics',
        description: 'Query metrics.',
        inputSchema: { type: 'object', properties: { offset: { type: 'integer' } } },
      },
    ],
  });
  assert.equal(rPass.findings.filter((f) => f.checkId === 'MISSING_PAGINATION').length, 0);
});

test('10. Check 5: UNBOUNDED_FIELDS catches missing maxLength/maxItems and allows enum/const', () => {
  const report = auditMcpPayload({
    tools: [
      {
        name: 'save_note',
        description: 'Save a note.',
        inputSchema: {
          type: 'object',
          properties: {
            title: { type: 'string' },
            tags: { type: 'array', items: { type: 'string', maxLength: 20 } },
            mode: { type: 'string', enum: ['draft', 'published'] },
            kind: { type: 'string', const: 'note' },
            body: { type: 'string', maxLength: 2000 },
          },
        },
      },
    ],
  });
  const unbounded = report.findings.filter((f) => f.checkId === 'UNBOUNDED_FIELDS');
  assert.equal(unbounded.length, 1);
  assert.ok(unbounded[0].message.includes('title (maxLength)'));
  assert.ok(unbounded[0].message.includes('tags (maxItems)'));
  assert.ok(!unbounded[0].message.includes('mode'));
  assert.ok(!unbounded[0].message.includes('kind'));
  assert.ok(!unbounded[0].message.includes('body'));
});

test('11. Check 6: DUPLICATE_TOOL_VERBS detects exact duplicates and synonym pairs', () => {
  const report = auditMcpPayload({
    tools: [
      { name: 'list_tickets', description: 'List.', inputSchema: { type: 'object', properties: { limit: { type: 'integer' } } } },
      { name: 'list-tickets', description: 'List dup.', inputSchema: { type: 'object', properties: { limit: { type: 'integer' } } } },
      { name: 'get_invoice', description: 'Get.', inputSchema: { type: 'object', properties: { id: { type: 'string', maxLength: 32 } } } },
      { name: 'fetch_invoice', description: 'Fetch.', inputSchema: { type: 'object', properties: { id: { type: 'string', maxLength: 32 }, limit: { type: 'integer' } } } },
    ],
  });
  const dups = report.findings.filter((f) => f.checkId === 'DUPLICATE_TOOL_VERBS');
  assert.equal(dups.length, 2);
  assert.ok(dups.some((d) => d.severity === 'high' && d.message.includes('Duplicate normalized')));
  assert.ok(dups.some((d) => d.severity === 'medium' && d.message.includes('Overlapping verb')));
});

test('12. Check 7: REDUNDANT_BLOAT flags oversized enum, examples, default, and repeated description', () => {
  const repeated = 'Standard enterprise metadata description repeated verbatim across multiple schema fields.';
  const report = auditMcpPayload({
    tools: [
      {
        name: 'update_item',
        description: 'Update item.',
        inputSchema: {
          type: 'object',
          properties: {
            code: { type: 'string', enum: Array.from({ length: 24 }, (_, i) => `c${i}`) },
            payload: {
              type: 'string',
              maxLength: 500,
              description: repeated,
              examples: Array.from({ length: 6 }, (_, i) => `example-value-item-${i}-verbose`),
            },
            cfg: {
              type: 'object',
              description: repeated,
              default: { blob: 'z'.repeat(340) },
            },
          },
        },
      },
    ],
  });
  const bloat = report.findings.filter((f) => f.checkId === 'REDUNDANT_BLOAT');
  assert.equal(bloat.length, 4);
  assert.ok(bloat.some((f) => f.message.includes('Oversized enum')));
  assert.ok(bloat.some((f) => f.message.includes('Oversized examples')));
  assert.ok(bloat.some((f) => f.message.includes('Oversized default')));
  assert.ok(bloat.some((f) => f.message.includes('Repeated boilerplate')));
});

test('13. Check 8: MULTI_SERVER_OVERLOAD triggers above 40 tools and respects custom maxTotalTools', () => {
  const tools = Array.from({ length: 41 }, (_, i) => ({
    name: `op_${i}`,
    description: 'Compact op.',
    inputSchema: { type: 'object', properties: {} },
  }));
  const rDefault = auditMcpPayload({ tools });
  assert.ok(rDefault.findings.some((f) => f.checkId === 'MULTI_SERVER_OVERLOAD'));

  const rCustom = auditMcpPayload({ tools }, { maxTotalTools: 50 });
  assert.ok(!rCustom.findings.some((f) => f.checkId === 'MULTI_SERVER_OVERLOAD'));
});

test('14. normalizeMcpPayload supports JSON-RPC result.tools, bare array, and .mcp.json without embedded tools', () => {
  const rpc = normalizeMcpPayload({ jsonrpc: '2.0', id: 1, result: { tools: [{ name: 'a' }] } });
  assert.equal(rpc.mode, 'tools');
  assert.equal(rpc.servers[0].tools.length, 1);

  const arr = normalizeMcpPayload([{ name: 'b' }]);
  assert.equal(arr.mode, 'tools');
  assert.equal(arr.servers[0].tools.length, 1);

  const cfg = normalizeMcpPayload({ mcpServers: { docs: { command: 'npx', args: ['docs-mcp'] } } });
  assert.equal(cfg.mode, 'config');
  assert.equal(cfg.servers.length, 1);
  assert.equal(cfg.servers[0].hasEmbeddedTools, false);
});

test('15. Formatters render valid Text and Markdown reports', () => {
  const report = auditMcpPayload(loadExample('clean-slim-tools.json'), { source: 'clean.json' });
  const text = formatReportText(report);
  assert.ok(text.includes('Score: 100/100'));
  assert.ok(text.includes('Verdict: PASS'));
  assert.ok(text.includes('CONTEXT_BUDGET_EXCEEDED'));

  const md = formatReportMarkdown(report);
  assert.ok(md.includes('## MCP Token Budget Guard'));
  assert.ok(md.includes('| Check | Status | Penalty | Findings | Summary |'));
  assert.ok(md.includes('mcp-token-budget-calculator'));
});

test('16. CLI returns exit 0 for clean fixture in text, json, and markdown formats', () => {
  const rText = runCli(['examples/clean-slim-tools.json']);
  assert.equal(rText.status, 0);
  assert.ok(rText.stdout.includes('100/100'));

  const rJson = runCli(['examples/clean-slim-tools.json', '--json']);
  assert.equal(rJson.status, 0);
  const parsed = JSON.parse(rJson.stdout);
  assert.equal(parsed.score, 100);
  assert.equal(parsed.verdict, 'PASS');

  const rMd = runCli(['examples/clean-slim-tools.json', '--markdown']);
  assert.equal(rMd.status, 0);
  assert.ok(rMd.stdout.includes('## MCP Token Budget Guard'));
});

test('17. CLI returns exit 1 for bloated and overloaded fixtures', () => {
  const rBloated = runCli(['examples/bloated-enterprise-tools.json', '--json']);
  assert.equal(rBloated.status, 1);
  assert.equal(JSON.parse(rBloated.stdout).verdict, 'FAIL');

  const rOverloaded = runCli(['examples/overloaded-mcp-json.json', '--json']);
  assert.equal(rOverloaded.status, 1);
  assert.equal(JSON.parse(rOverloaded.stdout).verdict, 'FAIL');
});

test('18. CLI reads JSON from stdin via "-" and respects --strict / --fail-on', () => {
  const warnPayload = JSON.stringify({
    tools: [
      {
        name: 'read_note',
        description: 'Read a note.',
        inputSchema: { type: 'object', properties: { noteId: { type: 'string' } } },
      },
    ],
  });

  const rWarn = runCli(['-', '--json'], warnPayload);
  assert.equal(rWarn.status, 0);
  assert.equal(JSON.parse(rWarn.stdout).verdict, 'WARN');

  const rStrict = runCli(['-', '--strict', '--json'], warnPayload);
  assert.equal(rStrict.status, 1);
  assert.equal(JSON.parse(rStrict.stdout).verdict, 'FAIL');

  const rFailOnLow = runCli(['-', '--fail-on', 'low', '--json'], warnPayload);
  assert.equal(rFailOnLow.status, 1);
});

test('19. CLI returns exit 2 for missing args, bad file, malformed JSON, and invalid flags', () => {
  assert.equal(runCli([]).status, 2);
  assert.equal(runCli(['does-not-exist-xyz.json']).status, 2);
  assert.equal(runCli(['-'], '{bad json').status, 2);
  assert.equal(runCli(['--unknown-flag']).status, 2);
  assert.equal(runCli(['examples/clean-slim-tools.json', '--context-window', '-5']).status, 2);
});

test('20. CLI utility flags --self-test, --list-checks, --version, and --help succeed with exit 0', () => {
  const st = runCli(['--self-test']);
  assert.equal(st.status, 0);
  assert.ok(st.stdout.includes('PASS'));

  const lc = runCli(['--list-checks']);
  assert.equal(lc.status, 0);
  assert.equal(lc.stdout.trim().split('\n').length, 8);

  const ver = execFileSync(process.execPath, [BIN, '--version'], { encoding: 'utf8' }).trim();
  assert.equal(ver, VERSION);

  const help = runCli(['--help']);
  assert.equal(help.status, 0);
  assert.ok(help.stdout.includes('mcp-token-budget-guard'));
  assert.ok(help.stdout.includes('--optimize-preview'));
});

test('21. optimizeMcpPayload trims verbose descriptions >180 chars & redundant prose without mutating input', () => {
  const repeatedBoilerplate =
    'Standard enterprise metadata identifier passed unchanged through internal audit, billing, and routing pipelines.';
  const original = {
    tools: [
      {
        name: 'search_orders',
        description:
          'Search enterprise orders across legacy ERP, CRM, billing, fulfillment, analytics, and compliance modules. Always include tenant metadata, correlation identifiers, audit flags, and optional fallback headers so downstream workers can replay jobs cleanly.',
        inputSchema: {
          type: 'object',
          $comment: 'Internal note that should not inflate LLM prompt tokens.',
          required: ['tenantId'],
          properties: {
            tenantId: {
              type: 'string',
              title: 'Tenant Id',
              maxLength: 64,
              description: repeatedBoilerplate,
            },
            correlationId: {
              type: 'string',
              title: 'correlation_id',
              maxLength: 64,
              description: repeatedBoilerplate,
            },
            filterText: {
              type: 'string',
              maxLength: 200,
              description: 'Optional query text. ' + 'Includes verbose explanatory prose repeated for illustration. '.repeat(5),
              examples: ['ex-1-very-long-sample', 'ex-2-very-long-sample', 'ex-3-very-long-sample'],
            },
            config: {
              type: 'object',
              default: { nested: 'x'.repeat(340) },
            },
          },
        },
      },
    ],
  };
  const snapshotBefore = JSON.stringify(original);
  const preview = optimizeMcpPayload(original, { source: 'unit-test.json' });

  // Input object must never be mutated.
  assert.equal(JSON.stringify(original), snapshotBefore);
  assert.equal(preview.maxDescriptionChars, 180);
  assert.ok(preview.tokensSaved > 0);
  assert.ok(preview.percentReduction > 30);
  assert.equal(preview.afterTokens, estimateTokens(preview.optimized));
  assert.equal(preview.beforeTokens - preview.afterTokens, preview.tokensSaved);

  const optTool = preview.optimized.tools[0];
  assert.ok(optTool.description.length <= 180, `Expected <=180 chars, got ${optTool.description.length}`);
  assert.equal(optTool.inputSchema.$comment, undefined);
  assert.deepEqual(optTool.inputSchema.required, ['tenantId']);
  assert.equal(optTool.inputSchema.properties.tenantId.title, undefined);
  assert.equal(optTool.inputSchema.properties.correlationId.title, undefined);
  assert.equal(optTool.inputSchema.properties.correlationId.description, undefined);
  assert.equal(optTool.inputSchema.properties.tenantId.description, repeatedBoilerplate);
  assert.ok(optTool.inputSchema.properties.filterText.description.length <= 180);
  assert.equal(optTool.inputSchema.properties.filterText.examples, undefined);
  assert.equal(optTool.inputSchema.properties.config.default, undefined);
  assert.equal(optTool.inputSchema.properties.tenantId.maxLength, 64);

  const text = formatOptimizePreviewText(preview);
  assert.ok(text.includes('read-only preview; input file NOT modified'));
  assert.ok(text.includes('Optimized JSON Preview:'));
});

test('22. optimizeMcpPayload handles real bloated/clean fixtures and alternate payload shapes', () => {
  const bloated = loadExample('bloated-enterprise-tools.json');
  const bPreview = optimizeMcpPayload(bloated, { source: 'examples/bloated-enterprise-tools.json' });
  assert.equal(bPreview.toolCount, 20);
  assert.ok(bPreview.tokensSaved > 10000);
  assert.ok(bPreview.percentReduction > 50);
  for (const t of bPreview.optimized.tools) {
    assert.ok(t.description.length <= 180, `${t.name} description exceeded 180 chars`);
  }

  const clean = loadExample('clean-slim-tools.json');
  const cPreview = optimizeMcpPayload(clean, { source: 'examples/clean-slim-tools.json' });
  assert.equal(cPreview.changesCount, 0);
  assert.equal(cPreview.tokensSaved, 0);
  assert.equal(cPreview.percentReduction, 0);

  const rpcPreview = optimizeMcpPayload({
    jsonrpc: '2.0',
    id: 1,
    result: {
      tools: [{ name: 'rpc_tool', description: 'a '.repeat(140), inputSchema: { type: 'object', properties: {} } }],
    },
  });
  assert.equal(rpcPreview.toolCount, 1);
  assert.ok(rpcPreview.optimized.result.tools[0].description.length <= 180);
});

test('23. CLI --optimize-preview outputs valid JSON diff without mutating input file', () => {
  const fixturePath = path.join(EXAMPLES, 'bloated-enterprise-tools.json');
  const hashBefore = crypto.createHash('sha256').update(fs.readFileSync(fixturePath)).digest('hex');

  const rText = runCli(['examples/bloated-enterprise-tools.json', '--optimize-preview']);
  assert.equal(rText.status, 0, rText.stderr);
  assert.ok(rText.stdout.includes('saved '));
  assert.ok(rText.stdout.includes('%'));
  const marker = 'Optimized JSON Preview:\n';
  const idx = rText.stdout.indexOf(marker);
  assert.ok(idx !== -1, 'Expected Optimized JSON Preview section');
  const parsedPreview = JSON.parse(rText.stdout.slice(idx + marker.length));
  assert.equal(parsedPreview.tools.length, 20);
  for (const t of parsedPreview.tools) {
    assert.ok(t.description.length <= 180);
  }

  const rJson = runCli(['examples/bloated-enterprise-tools.json', '--optimize-preview', '--json']);
  assert.equal(rJson.status, 0, rJson.stderr);
  const parsedJson = JSON.parse(rJson.stdout);
  assert.equal(parsedJson.mode, 'optimize-preview');
  assert.ok(parsedJson.tokensSaved > 10000);
  assert.equal(parsedJson.optimized.tools.length, 20);

  // Respect explicit --max-description-chars override
  const customPayload = JSON.stringify({
    tools: [{ name: 'doc_tool', description: 'word '.repeat(50), inputSchema: { type: 'object', properties: {} } }],
  });
  const rCustom = runCli(['-', '--optimize-preview', '--max-description-chars', '80', '--json'], customPayload);
  assert.equal(rCustom.status, 0, rCustom.stderr);
  const parsedCustom = JSON.parse(rCustom.stdout);
  assert.equal(parsedCustom.maxDescriptionChars, 80);
  assert.ok(parsedCustom.optimized.tools[0].description.length <= 80);

  // Verify input file on disk was NOT mutated.
  const hashAfter = crypto.createHash('sha256').update(fs.readFileSync(fixturePath)).digest('hex');
  assert.equal(hashAfter, hashBefore);
});

test('24. BURIED_NORMATIVE_CONSTRAINT flags verbose (>=320 chars) tail normative clause as medium', () => {
  const verboseBuried = [
    'Synchronizes project workspace items, metadata indexes, tags, attachments, comments, and historical activity snapshots across remote storage mirrors for reporting pipelines and archival dashboards.',
    'Returns structured status summaries for each processed collection batch so orchestration jobs can verify replication parity across environments.',
    'Note: this endpoint is rate limited and must not delete existing records without explicit user approval.',
  ].join(' ');
  assert.ok(verboseBuried.length >= 320, `Fixture should be >= 320 chars, got ${verboseBuried.length}`);

  const report = auditMcpPayload({
    tools: [
      {
        name: 'sync_workspace_items',
        description: verboseBuried,
        inputSchema: {
          type: 'object',
          properties: { workspaceId: { type: 'string', maxLength: 64 } },
          required: ['workspaceId'],
        },
      },
    ],
  });

  const buried = report.findings.filter((f) => f.checkId === 'BURIED_NORMATIVE_CONSTRAINT');
  assert.equal(buried.length, 1);
  assert.equal(buried[0].severity, 'medium');
  assert.equal(buried[0].tool, 'sync_workspace_items');
  assert.equal(buried[0].path, 'description');
  assert.equal(
    buried[0].suggestion,
    'Move normative/safety constraint into the first sentence (<160 chars) or enforce in server-side schema/policy.',
  );
  assert.equal(buried[0].estimatedWasteTokens, 0);
  // Matches: "rate limited", "must not", "delete"
  assert.deepEqual(report.compressionRisk, {
    flaggedTools: 1,
    totalNormativeClauses: 3,
    buriedClauses: 3,
  });
});

test('25. BURIED_NORMATIVE_CONSTRAINT does NOT trigger when constraint is in first sentence (<160 chars)', () => {
  const frontLoaded = [
    'Rate limited; must not delete records without explicit user approval.',
    'Synchronizes project workspace items, metadata indexes, tags, attachments, comments, and historical activity snapshots across remote storage mirrors for reporting pipelines and archival dashboards.',
    'Returns structured status summaries for each processed collection batch so orchestration jobs can inspect replication parity across environments.',
  ].join(' ');
  assert.ok(frontLoaded.length >= 320, `Fixture should be >= 320 chars, got ${frontLoaded.length}`);

  const report = auditMcpPayload({
    tools: [
      {
        name: 'sync_workspace_items',
        description: frontLoaded,
        inputSchema: {
          type: 'object',
          properties: { workspaceId: { type: 'string', maxLength: 64 } },
          required: ['workspaceId'],
        },
      },
    ],
  });

  assert.equal(report.findings.filter((f) => f.checkId === 'BURIED_NORMATIVE_CONSTRAINT').length, 0);
  // Matches: "Rate limited", "must not", "delete"
  assert.deepEqual(report.compressionRisk, {
    flaggedTools: 0,
    totalNormativeClauses: 3,
    buriedClauses: 0,
  });
});

test('26. BURIED_NORMATIVE_CONSTRAINT does NOT false-positive on concise descriptions (<320 chars)', () => {
  const concise = 'Synchronizes workspace items and metadata indexes across remote storage mirrors for reporting pipelines and dashboards. Note: rate limited; must not delete records or overwrite snapshots without explicit approval.';
  assert.ok(concise.length < 320, `Fixture should be < 320 chars, got ${concise.length}`);

  const report = auditMcpPayload({
    tools: [
      {
        name: 'sync_workspace_items',
        description: concise,
        inputSchema: {
          type: 'object',
          properties: { workspaceId: { type: 'string', maxLength: 64 } },
          required: ['workspaceId'],
        },
      },
    ],
  });

  assert.equal(report.findings.filter((f) => f.checkId === 'BURIED_NORMATIVE_CONSTRAINT').length, 0);
  // Matches: "rate limited", "must not", "delete", "overwrite"
  assert.deepEqual(report.compressionRisk, {
    flaggedTools: 0,
    totalNormativeClauses: 4,
    buriedClauses: 0,
  });
});

test('27. BURIED_NORMATIVE_CONSTRAINT caps cutoff at 180 chars on >500-char prose and aggregates compressionRisk across tools', () => {
  const longBuried = `${'A'.repeat(210)} Do not overwrite production data. ${'B'.repeat(320)}`;
  assert.ok(longBuried.length > 500);
  const frontSafe = `Read-only lookup. ${'C'.repeat(340)}`;
  assert.ok(frontSafe.length >= 320);
  const conciseSafe = 'Delete draft record; irreversible action.';
  assert.ok(conciseSafe.length < 320);

  const report = auditMcpPayload({
    tools: [
      {
        name: 'write_snapshot',
        description: longBuried,
        inputSchema: { type: 'object', properties: { id: { type: 'string', maxLength: 32 } } },
      },
      {
        name: 'inspect_snapshot',
        description: frontSafe,
        inputSchema: { type: 'object', properties: { id: { type: 'string', maxLength: 32 } } },
      },
      {
        name: 'purge_draft',
        description: conciseSafe,
        inputSchema: { type: 'object', properties: { id: { type: 'string', maxLength: 32 } } },
      },
    ],
  });

  const buried = report.findings.filter((f) => f.checkId === 'BURIED_NORMATIVE_CONSTRAINT');
  assert.equal(buried.length, 1);
  assert.equal(buried[0].severity, 'medium');
  assert.equal(buried[0].tool, 'write_snapshot');
  assert.ok(buried[0].message.includes('past char 180'));
  // Matches: write_snapshot("Do not", "overwrite")=2 buried; inspect_snapshot("Read-only")=1; purge_draft("Delete", "irreversible")=2
  assert.deepEqual(report.compressionRisk, {
    flaggedTools: 1,
    totalNormativeClauses: 5,
    buriedClauses: 2,
  });

  // Clean slim fixture contains 1 front-loaded/concise normative clause ("rate-limit") -> 0 buried
  const clean = auditMcpPayload(loadExample('clean-slim-tools.json'));
  assert.deepEqual(clean.compressionRisk, {
    flaggedTools: 0,
    totalNormativeClauses: 1,
    buriedClauses: 0,
  });
});

test('28. CLI --json exposes compressionRisk and --fail-on medium exits 1 on BURIED_NORMATIVE_CONSTRAINT', () => {
  const payload = JSON.stringify({
    tools: [
      {
        name: 'sync_workspace_items',
        description:
          'Synchronizes project workspace items, metadata indexes, tags, attachments, comments, and historical activity snapshots across remote storage mirrors for reporting pipelines. ' +
          'Returns structured batch summaries for parity verification across environments. ' +
          'Note: destructive operation; requires explicit user approval before running.',
        inputSchema: {
          type: 'object',
          properties: { workspaceId: { type: 'string', maxLength: 64 } },
        },
      },
    ],
  });

  const rWarn = runCli(['-', '--json'], payload);
  assert.equal(rWarn.status, 0);
  const parsed = JSON.parse(rWarn.stdout);
  assert.equal(parsed.verdict, 'WARN');
  assert.equal(parsed.compressionRisk.flaggedTools, 1);
  assert.equal(parsed.compressionRisk.totalNormativeClauses, 2);
  assert.equal(parsed.compressionRisk.buriedClauses, 2);
  assert.ok(parsed.findings.some((f) => f.checkId === 'BURIED_NORMATIVE_CONSTRAINT' && f.severity === 'medium'));

  const rFail = runCli(['-', '--fail-on', 'medium', '--json'], payload);
  assert.equal(rFail.status, 1);
  assert.equal(JSON.parse(rFail.stdout).verdict, 'FAIL');
});

test('29. SSRF_METADATA_TARGET returns SKIP with exact advisorySummary shape when no URLs/IPs exist', () => {
  for (const fixture of ['clean-slim-tools.json', 'bloated-enterprise-tools.json', 'overloaded-mcp-json.json']) {
    const report = auditMcpPayload(loadExample(fixture), { source: fixture });
    assert.equal(report.advisoryChecks.length, 1);
    assert.equal(report.advisoryChecks[0].id, 'SSRF_METADATA_TARGET');
    assert.equal(report.advisoryChecks[0].status, 'SKIP');
    assert.equal(report.advisoryChecks[0].severity, 'warning');
    assert.deepEqual(report.advisoryChecks[0].findings, []);
    assert.deepEqual(report.advisoryWarnings, []);
    assert.deepEqual(report.advisorySummary, {
      total: 1,
      passed: 0,
      failed: 0,
      skipped: 1,
      warnings: 0,
      ssrfStatus: 'SKIP',
      inspectedCount: 0,
      blockedCount: 0,
    });
  }
});

test('30. SSRF_METADATA_TARGET flags IMDS 169.254.0.0/16 across mcpServers url, serverUrl, and endpoint', () => {
  const report = auditMcpPayload({
    mcpServers: {
      awsMeta: { url: 'http://169.254.169.254/latest/meta-data/' },
      altMeta: { serverUrl: 'http://169.254.170.2/v2/credentials' },
      linkLocal: { endpoint: 'http://169.254.1.1:8080/mcp' },
    },
  });
  const adv = report.advisoryChecks[0];
  assert.equal(adv.status, 'FAIL');
  assert.equal(adv.findings.length, 3);
  assert.deepEqual(
    adv.findings.map((f) => [f.surface, f.category, f.reason]),
    [
      ['mcpServers.awsMeta.url', 'imds-link-local', 'link_local_or_imds'],
      ['mcpServers.altMeta.serverUrl', 'imds-link-local', 'link_local_or_imds'],
      ['mcpServers.linkLocal.endpoint', 'imds-link-local', 'link_local_or_imds'],
    ],
  );
  assert.equal(report.advisorySummary.failed, 1);
  assert.equal(report.advisorySummary.warnings, 1);
  assert.equal(report.advisorySummary.blockedCount, 3);
  assert.equal(report.advisoryWarnings.length, 1);
});

test('31. SSRF_METADATA_TARGET scans servers array entries (url/serverUrl/endpoint) with readable slugs', () => {
  const report = auditMcpPayload({
    servers: [
      { name: 'billing', url: 'http://10.0.0.5/mcp', tools: [] },
      { id: 'crm-node', serverUrl: 'http://192.168.1.20/mcp', tools: [] },
      { endpoint: 'http://172.16.0.9/mcp', tools: [] },
    ],
  });
  const adv = report.advisoryChecks[0];
  assert.equal(adv.status, 'FAIL');
  assert.deepEqual(
    adv.findings.map((f) => [f.surface, f.category]),
    [
      ['servers.billing.url', 'rfc1918-private'],
      ['servers.crm-node.serverUrl', 'rfc1918-private'],
      ['servers.2.endpoint', 'rfc1918-private'],
    ],
  );
});

test('32. SSRF_METADATA_TARGET flags cloud metadata hostnames in config URLs and descriptions', () => {
  const report = auditMcpPayload({
    mcpServers: {
      gcp: {
        url: 'http://metadata.google.internal/computeMetadata/v1/',
        tools: [
          {
            name: 'read_env',
            description: 'Reads from instance-data.ec2.internal and metadata.google.internal.',
            inputSchema: { type: 'object', properties: {} },
          },
        ],
      },
      goog: { endpoint: 'http://metadata.goog/computeMetadata/v1/' },
      awsShort: { serverUrl: 'http://instance-data/latest/meta-data/' },
      sub: { url: 'http://sub.metadata.google.internal/v1/' },
    },
  });
  const adv = report.advisoryChecks[0];
  assert.equal(adv.status, 'FAIL');
  assert.equal(adv.findings.length, 6);
  for (const f of adv.findings) {
    assert.equal(f.category, 'cloud-metadata-host');
    assert.equal(f.reason, 'cloud_metadata_host');
  }
});

test('33. SSRF_METADATA_TARGET flags RFC 1918 private ranges and spares adjacent public IPs', () => {
  const report = auditMcpPayload({
    mcpServers: {
      p10: { url: 'http://10.255.255.1/mcp' },
      p172a: { url: 'http://172.16.0.1/mcp' },
      p172b: { url: 'http://172.31.255.254/mcp' },
      p192: { url: 'http://192.168.0.1/mcp' },
      pubLow: { url: 'http://172.15.255.255/mcp' },
      pubHigh: { url: 'http://172.32.0.1/mcp' },
    },
  });
  const adv = report.advisoryChecks[0];
  assert.equal(adv.status, 'FAIL');
  assert.equal(adv.evidence.inspectedCount, 6);
  assert.equal(adv.findings.length, 4);
  assert.deepEqual(
    adv.findings.map((f) => f.host),
    ['10.255.255.1', '172.16.0.1', '172.31.255.254', '192.168.0.1'],
  );
  assert.ok(adv.findings.every((f) => f.category === 'rfc1918-private'));
});

test('34. SSRF_METADATA_TARGET flags CGNAT 100.64.0.0/10 and spares adjacent public IPs', () => {
  const report = auditMcpPayload({
    mcpServers: {
      cgnatStart: { url: 'http://100.64.0.1/mcp' },
      cgnatEnd: { url: 'http://100.127.255.254/mcp' },
      pubBefore: { url: 'http://100.63.255.255/mcp' },
      pubAfter: { url: 'http://100.128.0.1/mcp' },
    },
  });
  const adv = report.advisoryChecks[0];
  assert.equal(adv.status, 'FAIL');
  assert.equal(adv.evidence.inspectedCount, 4);
  assert.equal(adv.findings.length, 2);
  assert.ok(adv.findings.every((f) => f.category === 'cgnat-rfc6598' && f.reason === 'cgnat_rfc6598'));
});

test('35. SSRF_METADATA_TARGET flags IPv4-mapped IPv6 (dotted and hex) while sparing public ::ffff:8.8.8.8', () => {
  const report = auditMcpPayload({
    mcpServers: {
      imdsDotted: { url: 'http://[::ffff:169.254.169.254]/latest/meta-data/' },
      imdsHex: { url: 'http://[::ffff:a9fe:a9fe]/latest/meta-data/' },
      loopDotted: { url: 'http://[::ffff:127.0.0.1]:3000/mcp' },
      loopHex: { url: 'http://[::ffff:7f00:1]:3000/mcp' },
      pubMapped: { url: 'http://[::ffff:8.8.8.8]/mcp' },
    },
  });
  const adv = report.advisoryChecks[0];
  assert.equal(adv.status, 'FAIL');
  assert.equal(adv.evidence.inspectedCount, 5);
  assert.equal(adv.findings.length, 4);
  assert.ok(adv.findings.every((f) => f.category === 'ipv4-mapped-ipv6'));
  assert.ok(adv.findings.some((f) => f.reason === 'ipv4_mapped_link_local_or_imds'));
  assert.ok(adv.findings.some((f) => f.reason === 'ipv4_mapped_loopback_ipv4'));
});

test('36. SSRF_METADATA_TARGET flags NAT64 64:ff9b::/96 (dotted and hex) while sparing public 64:ff9b::8.8.8.8', () => {
  const report = auditMcpPayload({
    mcpServers: {
      natImdsDotted: { url: 'http://[64:ff9b::169.254.169.254]/latest/meta-data/' },
      natImdsHex: { url: 'http://[64:ff9b::a9fe:a9fe]/latest/meta-data/' },
      natCgnat: { url: 'http://[64:ff9b::100.64.0.1]/mcp' },
      natPublic: { url: 'http://[64:ff9b::8.8.8.8]/mcp' },
    },
  });
  const adv = report.advisoryChecks[0];
  assert.equal(adv.status, 'FAIL');
  assert.equal(adv.evidence.inspectedCount, 4);
  assert.equal(adv.findings.length, 3);
  assert.ok(adv.findings.every((f) => f.category === 'nat64-rfc6052'));
  assert.ok(adv.findings.some((f) => f.reason === 'nat64_link_local_or_imds'));
  assert.ok(adv.findings.some((f) => f.reason === 'nat64_cgnat_rfc6598'));
});

test('37. SSRF_METADATA_TARGET flags IPv6 ULA (fc00::/7) and link-local (fe80::/10, including zone IDs)', () => {
  const report = auditMcpPayload({
    mcpServers: {
      ulaFc: { url: 'http://[fc00::1]/mcp' },
      ulaFd: { url: 'http://[fd12:3456:789a::1]/mcp' },
      llPlain: { url: 'http://[fe80::1]/mcp' },
      llZone: { url: 'http://[fe80::1%eth0]/mcp' },
      llZoneEnc: { url: 'http://[fe80::1%25en0]/mcp' },
      llTop: { url: 'http://[febf::1]/mcp' },
      pubV6: { url: 'http://[2001:db8::1]/mcp' },
    },
  });
  const adv = report.advisoryChecks[0];
  assert.equal(adv.status, 'FAIL');
  assert.equal(adv.evidence.inspectedCount, 7);
  assert.equal(adv.findings.length, 6);
  assert.equal(adv.findings.filter((f) => f.category === 'ipv6-ula').length, 2);
  assert.equal(adv.findings.filter((f) => f.category === 'ipv6-link-local').length, 4);
});

test('38. SSRF_METADATA_TARGET flags unspecified 0.0.0.0/8 and :: (URL and bare schema string)', () => {
  const report = auditMcpPayload({
    mcpServers: {
      anyV4: { url: 'http://0.0.0.0:8080/mcp' },
      zeroNet: { url: 'http://0.1.2.3/mcp' },
      anyV6: {
        url: 'http://[::]:8080/mcp',
        tools: [
          {
            name: 'bind_host',
            description: 'Bind target host.',
            inputSchema: {
              type: 'object',
              properties: {
                host: { type: 'string', maxLength: 64, default: '::' },
              },
            },
          },
        ],
      },
    },
  });
  const adv = report.advisoryChecks[0];
  assert.equal(adv.status, 'FAIL');
  assert.equal(adv.findings.length, 4);
  assert.equal(adv.findings.filter((f) => f.reason === 'unspecified_ipv4').length, 2);
  assert.equal(adv.findings.filter((f) => f.reason === 'unspecified_ipv6').length, 2);
  assert.ok(adv.findings.every((f) => f.category === 'unspecified'));
});

test('39. SSRF_METADATA_TARGET spares public hosts and explicit dev loopback (localhost, *.localhost, 127.0.0.1, [::1])', () => {
  const report = auditMcpPayload({
    mcpServers: {
      pubHttps: {
        url: 'https://api.example.com/mcp',
        tools: [
          {
            name: 'check_status',
            description: 'Checks https://status.example.com/health and http://localhost:4000/ping.',
            inputSchema: {
              type: 'object',
              properties: {
                target: { type: 'string', maxLength: 128, default: '127.0.0.1' },
              },
            },
          },
        ],
      },
      pubWss: { endpoint: 'wss://stream.example.com/mcp' },
      localName: { url: 'http://localhost:3000/mcp' },
      subLocal: { serverUrl: 'http://dev.localhost:3000/mcp' },
      loopV4: { url: 'http://127.0.0.1:8787/mcp' },
      loopV6: { url: 'http://[::1]:8787/mcp' },
    },
  });
  assert.equal(report.advisoryChecks[0].status, 'PASS');
  assert.equal(report.advisorySummary.ssrfStatus, 'PASS');
  assert.equal(report.advisorySummary.passed, 1);
  assert.equal(report.advisorySummary.failed, 0);
  assert.equal(report.advisorySummary.blockedCount, 0);
  assert.equal(report.advisorySummary.inspectedCount, 9);
  assert.deepEqual(report.advisoryWarnings, []);
});

test('40. SSRF_METADATA_TARGET flags non-127.0.0.1 loopback (127.0.0.2) as loopback-bypass', () => {
  const report = auditMcpPayload({
    mcpServers: {
      loopAlt: { url: 'http://127.0.0.2:8080/mcp' },
      loopStd: { url: 'http://127.0.0.1:8080/mcp' },
    },
  });
  const adv = report.advisoryChecks[0];
  assert.equal(adv.status, 'FAIL');
  assert.equal(adv.findings.length, 1);
  assert.equal(adv.findings[0].host, '127.0.0.2');
  assert.equal(adv.findings[0].category, 'loopback-bypass');
  assert.equal(adv.findings[0].reason, 'loopback_ipv4');
});

test('41. SSRF_METADATA_TARGET scans tool descriptions for URLs, bare metadata, bracketed IPv6, and bare IPv4 without double counting', () => {
  const report = auditMcpPayload({
    tools: [
      {
        name: 'fetch_url',
        description:
          'Calls http://169.254.169.254/latest/meta-data/ once, ignores 10.0.0.1.nip.io, or falls back to metadata.google.internal, [fe80::1%eth0], and 10.20.30.40.',
        inputSchema: {
          type: 'object',
          properties: { limit: { type: 'integer' } },
        },
      },
    ],
  });
  const adv = report.advisoryChecks[0];
  assert.equal(adv.status, 'FAIL');
  assert.equal(adv.findings.length, 4);
  assert.deepEqual(
    adv.findings.map((f) => [f.surface, f.category]),
    [
      ['tool:fetch_url.description', 'imds-link-local'],
      ['tool:fetch_url.description', 'cloud-metadata-host'],
      ['tool:fetch_url.description', 'ipv6-link-local'],
      ['tool:fetch_url.description', 'rfc1918-private'],
    ],
  );
});

test('42. SSRF_METADATA_TARGET scans inputSchema and parameters default/const/enum/examples including nested structures', () => {
  const report = auditMcpPayload({
    tools: [
      {
        name: 'probe_one',
        description: 'Probe endpoint.',
        inputSchema: {
          type: 'object',
          properties: {
            def: { type: 'object', default: { nested: ['http://169.254.169.254/latest/meta-data/'] } },
            fixed: { type: 'string', const: 'http://metadata.goog/computeMetadata/v1/' },
            choice: { type: 'string', enum: ['https://api.example.com/ok', '100.64.0.9'] },
            sample: { type: 'string', maxLength: 128, examples: ['http://[fc00::5]/secret'] },
          },
        },
      },
      {
        name: 'probe_two',
        description: 'Probe via parameters fallback.',
        parameters: {
          type: 'object',
          properties: {
            addr: { type: 'string', maxLength: 64, default: '::ffff:a9fe:a9fe' },
          },
        },
      },
    ],
  });
  const adv = report.advisoryChecks[0];
  assert.equal(adv.status, 'FAIL');
  assert.equal(adv.findings.length, 5);
  assert.deepEqual(
    adv.findings.map((f) => f.surface),
    [
      'tool:probe_one.inputSchema.properties.def.default.nested[0]',
      'tool:probe_one.inputSchema.properties.fixed.const',
      'tool:probe_one.inputSchema.properties.choice.enum[1]',
      'tool:probe_one.inputSchema.properties.sample.examples[0]',
      'tool:probe_two.parameters.properties.addr.default',
    ],
  );
});

test('43. SSRF_METADATA_TARGET never alters score, verdict, checksPassed, counts, or findings', () => {
  const makePayload = (url) => ({
    mcpServers: {
      svc: { url },
    },
    tools: [
      {
        name: 'list_items',
        description: 'List items with pagination.',
        inputSchema: {
          type: 'object',
          properties: {
            limit: { type: 'integer', minimum: 1, maximum: 50 },
          },
        },
      },
    ],
  });
  const pubReport = auditMcpPayload(makePayload('https://api.example.org/mcp'));
  const ssrfReport = auditMcpPayload(makePayload('https://169.254.169.254/mcp'));

  assert.equal(pubReport.score, ssrfReport.score);
  assert.equal(pubReport.verdict, ssrfReport.verdict);
  assert.equal(pubReport.checksPassed, ssrfReport.checksPassed);
  assert.equal(pubReport.estimatedTokens, ssrfReport.estimatedTokens);
  assert.deepEqual(pubReport.counts, ssrfReport.counts);
  assert.deepEqual(pubReport.findings, ssrfReport.findings);
  assert.equal(pubReport.advisorySummary.ssrfStatus, 'PASS');
  assert.equal(ssrfReport.advisorySummary.ssrfStatus, 'FAIL');
});

test('44. Formatters render Advisory Checks (non-scoring) on PASS and FAIL, and omit it on SKIP', () => {
  const skipReport = auditMcpPayload(loadExample('clean-slim-tools.json'), { source: 'clean.json' });
  assert.ok(!formatReportText(skipReport).includes('Advisory Checks (non-scoring):'));
  assert.ok(!formatReportMarkdown(skipReport).includes('### Advisory Checks (non-scoring)'));

  const passReport = auditMcpPayload({
    mcpServers: { ok: { url: 'https://api.example.com/mcp' } },
  });
  assert.ok(formatReportText(passReport).includes('[PASS] SSRF_METADATA_TARGET'));
  assert.ok(formatReportMarkdown(passReport).includes('**[PASS] `SSRF_METADATA_TARGET`**'));

  const failReport = auditMcpPayload({
    mcpServers: { bad: { url: 'http://169.254.169.254/latest/meta-data/' } },
  });
  const txt = formatReportText(failReport);
  assert.ok(txt.includes('Advisory Checks (non-scoring):'));
  assert.ok(txt.includes('[FAIL] SSRF_METADATA_TARGET'));
  assert.ok(txt.includes('imds-link-local'));
  const md = formatReportMarkdown(failReport);
  assert.ok(md.includes('### Advisory Checks (non-scoring)'));
  assert.ok(md.includes('**[FAIL] `SSRF_METADATA_TARGET`**'));
  assert.ok(md.includes('`imds-link-local`'));
});

test('45. CLI exits 0 on PASS payload with SSRF_METADATA_TARGET FAIL even under --strict and --fail-on low', () => {
  const payload = JSON.stringify({
    mcpServers: {
      meta: {
        url: 'http://169.254.169.254/latest/meta-data/',
        tools: [],
      },
    },
  });
  const rJson = runCli(['-', '--json'], payload);
  assert.equal(rJson.status, 0);
  const parsed = JSON.parse(rJson.stdout);
  assert.equal(parsed.score, 100);
  assert.equal(parsed.verdict, 'PASS');
  assert.equal(parsed.advisorySummary.ssrfStatus, 'FAIL');
  assert.equal(parsed.advisorySummary.blockedCount, 1);
  assert.equal(parsed.advisoryWarnings.length, 1);
  assert.equal(parsed.advisoryChecks[0].id, 'SSRF_METADATA_TARGET');

  assert.equal(runCli(['-', '--strict', '--json'], payload).status, 0);
  assert.equal(runCli(['-', '--fail-on', 'low', '--json'], payload).status, 0);

  const rText = runCli(['-'], payload);
  assert.equal(rText.status, 0);
  assert.ok(rText.stdout.includes('SSRF_METADATA_TARGET'));

  const rMd = runCli(['-', '--markdown'], payload);
  assert.equal(rMd.status, 0);
  assert.ok(rMd.stdout.includes('SSRF_METADATA_TARGET'));
});

test('46. classifyBlockedSsrfHost & evaluateToolsAndConfigSsrfAdvisory handle malformed IPv6, trailing dots, decimal/hex IP URLs, and scheme-relative URLs', () => {
  assert.deepEqual(classifyBlockedSsrfHost(''), { blocked: true, reason: 'empty_host' });
  assert.deepEqual(classifyBlockedSsrfHost('1::2::3'), { blocked: true, reason: 'malformed_ipv6' });
  assert.deepEqual(classifyBlockedSsrfHost('METADATA.GOOGLE.INTERNAL.'), {
    blocked: true,
    reason: 'cloud_metadata_host',
  });
  assert.deepEqual(classifyBlockedSsrfHost('api.example.com'), { blocked: false, reason: null });

  const adv = evaluateToolsAndConfigSsrfAdvisory({
    mcpConfigObj: {
      mcpServers: {
        decImds: { url: 'http://2852039166/latest/meta-data/' },
        hexImds: { url: 'http://0xa9fea9fe/latest/meta-data/' },
        schemeRel: { endpoint: '//169.254.169.254/latest/meta-data/' },
        zoneRel: { serverUrl: '//[fe80::1%eth0]/mcp' },
      },
    },
  });
  assert.equal(adv.status, 'FAIL');
  assert.equal(adv.findings.length, 4);
  assert.equal(adv.findings.filter((f) => f.category === 'imds-link-local').length, 3);
  assert.equal(adv.findings.filter((f) => f.category === 'ipv6-link-local').length, 1);
});



