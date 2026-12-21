/**
 * mcp-token-budget-guard — Comprehensive Test Suite (Node 22 built-in node:test)
 * Copyright (c) 2026 Yibai Studio / ActionBridge Labs (MIT)
 */

import test from 'node:test';
import assert from 'node:assert/strict';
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
});
