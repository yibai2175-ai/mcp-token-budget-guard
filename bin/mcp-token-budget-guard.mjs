#!/usr/bin/env node
/**
 * mcp-token-budget-guard CLI (Node 22, zero dependencies)
 * Copyright (c) 2026 Yibai Studio / ActionBridge Labs (MIT)
 */

import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import {
  VERSION,
  DEFAULT_OPTIONS,
  DEFAULT_OPTIMIZE_DESCRIPTION_CHARS,
  CHECKS,
  auditMcpPayload,
  optimizeMcpPayload,
  formatReportText,
  formatReportMarkdown,
  formatOptimizePreviewText,
  estimateTokens,
} from '../src/index.mjs';

const HELP_TEXT = `mcp-token-budget-guard v${VERSION}
Zero-dependency deterministic auditor for MCP tool schema token bloat across 8 checks.
Also emits non-scoring SSRF_METADATA_TARGET advisory checks for config/tool/schema URLs & IPs.

Usage:
  mcp-token-budget-guard <file|- (stdin)> [options]

Options:
  --mode <auto|tools|config>       Audit mode (default: auto)
  --format <text|json|markdown>    Output format (default: text)
  --json                           Alias for --format json
  --markdown, --md                 Alias for --format markdown
  --optimize-preview               Print before/after token savings diff & valid optimized JSON
                                   preview (trims descriptions >${DEFAULT_OPTIMIZE_DESCRIPTION_CHARS} chars & redundant prose;
                                   read-only, never mutates input file)
  --context-window <tokens>        Model context window size (default: ${DEFAULT_OPTIONS.contextWindow})
  --warn-budget-pct <pct>          Context warning threshold % (default: ${DEFAULT_OPTIONS.warnBudgetPct})
  --max-budget-pct <pct>           Context fail threshold % (default: ${DEFAULT_OPTIONS.maxBudgetPct})
  --max-tools <n>                  Max total tools across servers (default: ${DEFAULT_OPTIONS.maxTotalTools})
  --max-description-chars <n>      Max tool description length (default: ${DEFAULT_OPTIONS.maxDescriptionChars}; ${DEFAULT_OPTIMIZE_DESCRIPTION_CHARS} in --optimize-preview)
  --min-score <0-100>              Minimum passing score (default: ${DEFAULT_OPTIONS.minScore})
  --fail-on <high|medium|low|none> Exit 1 if finding meets/exceeds severity (default: ${DEFAULT_OPTIONS.failOn})
  --strict                         Treat any finding (including low) as FAIL (exit 1)
  --list-checks                    Print all 8 check IDs and exit 0
  --self-test                      Run built-in self-test suite and exit 0
  --version                        Print version and exit 0
  -h, --help                       Show this help message

Exit codes:
  0  Audit passed (PASS or WARN without --strict/--fail-on trigger) or preview generated
  1  Audit failed (score < min-score or severity gate triggered)
  2  Invalid arguments, unreadable input, or invalid JSON

Docs & Free Browser Calculator:
  https://yibai2175-ai.github.io/tools/mcp-token-budget-calculator/
  https://github.com/yibai2175-ai/mcp-token-budget-guard
`;

function parseNumberArg(flag, raw, { min = 0, max = Infinity, integer = false } = {}) {
  const num = Number(raw);
  if (raw === undefined || raw === '' || !Number.isFinite(num)) {
    throw new Error(`Invalid ${flag} value: ${raw || '(missing)'}. Expected a number.`);
  }
  if (integer && !Number.isInteger(num)) {
    throw new Error(`Invalid ${flag} value: ${raw}. Expected an integer.`);
  }
  if (num < min || num > max) {
    throw new Error(`Invalid ${flag} value: ${raw}. Must be between ${min} and ${max}.`);
  }
  return num;
}

function parseArgs(argv) {
  const opts = {
    input: null,
    mode: DEFAULT_OPTIONS.mode,
    format: 'text',
    optimizePreview: false,
    contextWindow: DEFAULT_OPTIONS.contextWindow,
    warnBudgetPct: DEFAULT_OPTIONS.warnBudgetPct,
    maxBudgetPct: DEFAULT_OPTIONS.maxBudgetPct,
    maxTotalTools: DEFAULT_OPTIONS.maxTotalTools,
    maxDescriptionChars: DEFAULT_OPTIONS.maxDescriptionChars,
    maxDescriptionCharsExplicit: false,
    minScore: DEFAULT_OPTIONS.minScore,
    failOn: DEFAULT_OPTIONS.failOn,
    strict: false,
    listChecks: false,
    selfTest: false,
    version: false,
    help: false,
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '-h' || arg === '--help') {
      opts.help = true;
    } else if (arg === '--version') {
      opts.version = true;
    } else if (arg === '--list-checks') {
      opts.listChecks = true;
    } else if (arg === '--self-test') {
      opts.selfTest = true;
    } else if (arg === '--json') {
      opts.format = 'json';
    } else if (arg === '--markdown' || arg === '--md') {
      opts.format = 'markdown';
    } else if (arg === '--optimize-preview') {
      opts.optimizePreview = true;
    } else if (arg === '--strict') {
      opts.strict = true;
    } else if (arg === '--mode') {
      const val = argv[++i];
      if (!val || !['auto', 'tools', 'config'].includes(val)) {
        throw new Error(`Invalid --mode value: ${val || '(missing)'}. Use auto, tools, or config.`);
      }
      opts.mode = val;
    } else if (arg === '--format') {
      const val = argv[++i];
      if (!val || !['text', 'json', 'markdown'].includes(val)) {
        throw new Error(`Invalid --format value: ${val || '(missing)'}. Use text, json, or markdown.`);
      }
      opts.format = val;
    } else if (arg === '--context-window') {
      opts.contextWindow = parseNumberArg('--context-window', argv[++i], { min: 100, integer: true });
    } else if (arg === '--warn-budget-pct') {
      opts.warnBudgetPct = parseNumberArg('--warn-budget-pct', argv[++i], { min: 0.1, max: 100 });
    } else if (arg === '--max-budget-pct') {
      opts.maxBudgetPct = parseNumberArg('--max-budget-pct', argv[++i], { min: 0.1, max: 100 });
    } else if (arg === '--max-tools') {
      opts.maxTotalTools = parseNumberArg('--max-tools', argv[++i], { min: 1, integer: true });
    } else if (arg === '--max-description-chars') {
      opts.maxDescriptionChars = parseNumberArg('--max-description-chars', argv[++i], { min: 10, integer: true });
      opts.maxDescriptionCharsExplicit = true;
    } else if (arg === '--min-score') {
      opts.minScore = parseNumberArg('--min-score', argv[++i], { min: 0, max: 100 });
    } else if (arg === '--fail-on') {
      const val = argv[++i];
      if (!val || !['high', 'medium', 'low', 'none'].includes(val)) {
        throw new Error(`Invalid --fail-on value: ${val || '(missing)'}. Use high, medium, low, or none.`);
      }
      opts.failOn = val;
    } else if (arg.startsWith('-') && arg !== '-') {
      throw new Error(`Unknown option: ${arg}`);
    } else if (!opts.input) {
      opts.input = arg;
    } else {
      throw new Error(`Unexpected extra argument: ${arg}`);
    }
  }

  return opts;
}

function runBuiltInSelfTest() {
  // 1. Clean slim tool passes with 100 PASS
  const cleanPayload = {
    tools: [
      {
        name: 'list_projects',
        description: 'List active projects with bounded pagination.',
        inputSchema: {
          type: 'object',
          additionalProperties: false,
          properties: {
            limit: { type: 'integer', minimum: 1, maximum: 100 },
            cursor: { type: 'string', maxLength: 128 },
          },
        },
      },
    ],
  };
  const cleanReport = auditMcpPayload(cleanPayload, { source: 'builtin-clean' });
  assert.equal(cleanReport.score, 100);
  assert.equal(cleanReport.verdict, 'PASS');
  assert.equal(cleanReport.checksPassed, 8);

  // 2. Bloated tool triggers multiple checks
  const bloatedPayload = {
    tools: [
      {
        name: 'search_records',
        description: 'x'.repeat(350),
        inputSchema: {
          type: 'object',
          properties: {
            q: {
              type: 'string',
              enum: Array.from({ length: 25 }, (_, i) => `val_${i}`),
            },
          },
        },
      },
      {
        name: 'find_records',
        description: 'Duplicate search verb on records.',
        inputSchema: {
          type: 'object',
          properties: {
            query: { type: 'string' },
          },
        },
      },
    ],
  };
  const bloatedReport = auditMcpPayload(bloatedPayload, {
    source: 'builtin-bloated',
    contextWindow: 1000,
  });
  const triggered = new Set(bloatedReport.findings.map((f) => f.checkId));
  assert.ok(triggered.has('CONTEXT_BUDGET_EXCEEDED'));
  assert.ok(triggered.has('VERBOSE_DESCRIPTION'));
  assert.ok(triggered.has('MISSING_PAGINATION'));
  assert.ok(triggered.has('UNBOUNDED_FIELDS'));
  assert.ok(triggered.has('DUPLICATE_TOOL_VERBS'));
  assert.ok(triggered.has('REDUNDANT_BLOAT'));
  assert.equal(bloatedReport.verdict, 'FAIL');

  // 3. Token estimator deterministic check
  assert.equal(estimateTokens('abcd'), 1);
  assert.equal(estimateTokens('abcde'), 2);

  // 4. Formatter smoke checks
  const md = formatReportMarkdown(cleanReport);
  assert.ok(md.includes('PASS (100/100)'));
  const txt = formatReportText(cleanReport);
  assert.ok(txt.includes('Score: 100/100'));

  // 5. Additive non-scoring SSRF_METADATA_TARGET advisory check
  const ssrfReport = auditMcpPayload({
    mcpServers: {
      meta: {
        url: 'http://169.254.169.254/latest/meta-data/',
        tools: [],
      },
    },
  });
  assert.equal(ssrfReport.score, 100);
  assert.equal(ssrfReport.verdict, 'PASS');
  assert.equal(ssrfReport.advisorySummary.ssrfStatus, 'FAIL');
  assert.equal(ssrfReport.advisorySummary.blockedCount, 1);

  process.stdout.write(`mcp-token-budget-guard v${VERSION} --self-test: PASS (5/5 assertions)\n`);
}

function readInputText(target) {
  if (target === '-') {
    return fs.readFileSync(0, 'utf8');
  }
  const resolved = path.resolve(target);
  return fs.readFileSync(resolved, 'utf8');
}

function main() {
  let opts;
  try {
    opts = parseArgs(process.argv.slice(2));
  } catch (err) {
    process.stderr.write(`Error: ${err.message}\nRun with --help for usage.\n`);
    process.exit(2);
  }

  if (opts.help) {
    process.stdout.write(HELP_TEXT);
    process.exit(0);
  }

  if (opts.version) {
    process.stdout.write(`${VERSION}\n`);
    process.exit(0);
  }

  if (opts.listChecks) {
    for (const check of CHECKS) {
      process.stdout.write(`${check.id} (${check.defaultSeverity}): ${check.description}\n`);
    }
    process.exit(0);
  }

  if (opts.selfTest) {
    runBuiltInSelfTest();
    process.exit(0);
  }

  if (!opts.input) {
    process.stderr.write('Error: Missing input file path (or "-" for stdin).\nRun with --help for usage.\n');
    process.exit(2);
  }

  let raw;
  try {
    raw = readInputText(opts.input);
  } catch (err) {
    process.stderr.write(`Error reading "${opts.input}": ${err.message}\n`);
    process.exit(2);
  }

  let payload;
  try {
    payload = JSON.parse(raw);
  } catch (err) {
    process.stderr.write(`Error parsing JSON from "${opts.input}": ${err.message}\n`);
    process.exit(2);
  }

  if (opts.optimizePreview) {
    let preview;
    try {
      preview = optimizeMcpPayload(payload, {
        source: opts.input === '-' ? 'stdin' : opts.input,
        maxDescriptionChars: opts.maxDescriptionCharsExplicit
          ? opts.maxDescriptionChars
          : DEFAULT_OPTIMIZE_DESCRIPTION_CHARS,
      });
    } catch (err) {
      process.stderr.write(`Optimize preview error: ${err.message}\n`);
      process.exit(2);
    }

    if (opts.format === 'json') {
      process.stdout.write(`${JSON.stringify(preview, null, 2)}\n`);
    } else {
      process.stdout.write(`${formatOptimizePreviewText(preview)}\n`);
    }
    process.exit(0);
  }

  let report;
  try {
    report = auditMcpPayload(payload, {
      source: opts.input === '-' ? 'stdin' : opts.input,
      mode: opts.mode,
      contextWindow: opts.contextWindow,
      warnBudgetPct: opts.warnBudgetPct,
      maxBudgetPct: opts.maxBudgetPct,
      maxTotalTools: opts.maxTotalTools,
      maxDescriptionChars: opts.maxDescriptionChars,
      minScore: opts.minScore,
      failOn: opts.failOn,
      strict: opts.strict,
    });
  } catch (err) {
    process.stderr.write(`Audit error: ${err.message}\n`);
    process.exit(2);
  }

  if (opts.format === 'json') {
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  } else if (opts.format === 'markdown') {
    process.stdout.write(`${formatReportMarkdown(report)}\n`);
  } else {
    process.stdout.write(`${formatReportText(report)}\n`);
  }

  process.exit(report.verdict === 'FAIL' ? 1 : 0);
}

main();
