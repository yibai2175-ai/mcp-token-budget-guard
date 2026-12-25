/**
 * mcp-token-budget-guard — Zero-dependency Node 22 ESM library
 * Deterministically audits MCP tools/list JSON and .mcp.json configs for token bloat.
 * Copyright (c) 2026 Yibai Studio / ActionBridge Labs (MIT)
 */

export const VERSION = '1.0.0';

export const DEFAULT_OPTIONS = {
  contextWindow: 200000,
  warnBudgetPct: 10,
  maxBudgetPct: 20,
  maxDescriptionChars: 300,
  targetDescriptionChars: 140,
  maxProperties: 12,
  maxDepth: 3,
  maxEnumItems: 20,
  maxExamplesCount: 5,
  maxExamplesChars: 400,
  maxDefaultChars: 300,
  maxTotalTools: 40,
  minScore: 80,
  failOn: 'high',
  strict: false,
  mode: 'auto',
};

export const CHECKS = [
  {
    id: 'CONTEXT_BUDGET_EXCEEDED',
    name: 'Context Budget Exceeded',
    defaultSeverity: 'high',
    maxPenalty: 35,
    description: 'Total estimated schema tokens exceed context window budget (>10% warns, >20% or >100% fails).',
  },
  {
    id: 'VERBOSE_DESCRIPTION',
    name: 'Verbose Tool Description',
    defaultSeverity: 'medium',
    maxPenalty: 16,
    description: 'Tool description exceeds 300 characters, inflating every turn prompt.',
  },
  {
    id: 'OVERSIZED_SCHEMA',
    name: 'Oversized Input Schema',
    defaultSeverity: 'medium',
    maxPenalty: 18,
    description: 'Tool inputSchema defines >12 properties or nesting depth >3.',
  },
  {
    id: 'MISSING_PAGINATION',
    name: 'Missing Pagination Controls',
    defaultSeverity: 'medium',
    maxPenalty: 15,
    description: 'list/search/fetch/query tools lack limit, cursor, page, or offset parameters.',
  },
  {
    id: 'UNBOUNDED_FIELDS',
    name: 'Unbounded String/Array Fields',
    defaultSeverity: 'low',
    maxPenalty: 12,
    description: 'String fields miss maxLength (without enum/const) or array fields miss maxItems.',
  },
  {
    id: 'DUPLICATE_TOOL_VERBS',
    name: 'Duplicate Tool Names or Verbs',
    defaultSeverity: 'medium',
    maxPenalty: 15,
    description: 'Duplicate tool names or overlapping synonym verb+resource pairs waste routing tokens.',
  },
  {
    id: 'REDUNDANT_BLOAT',
    name: 'Redundant Enum / Example / Default Bloat',
    defaultSeverity: 'medium',
    maxPenalty: 18,
    description: 'Oversized enums (>20 items), huge examples/default dumps, or repeated boilerplate descriptions.',
  },
  {
    id: 'MULTI_SERVER_OVERLOAD',
    name: 'Multi-Server Tool Overload',
    defaultSeverity: 'medium',
    maxPenalty: 20,
    description: 'More than 40 total tools loaded across servers degrades selection accuracy and token budget.',
  },
];

const SEVERITY_RANK = {
  none: 99,
  low: 1,
  medium: 2,
  high: 3,
};

const PAGINATION_VERBS = new Set(['list', 'search', 'fetch', 'query']);
const PAGINATION_PARAM_RE = /(limit|cursor|page|offset)/i;
const NORMATIVE_CLAUSE_RE = /\b(?:must not|mustn't|do not|don't|never|only when|requires?\s+(?:explicit\s+(?:user\s+)?|user\s+)?(?:approval|confirm(?:ation)?|consent|auth(?:orization|entication)?)|rate[- ]limit(?:ed|ing|s)?|destructive|irreversible|read[- ]only|delete[sd]?|overwrite[sd]?|forbidden|prohibited)\b/gi;

const VERB_SYNONYMS = {
  get: 'read',
  fetch: 'read',
  retrieve: 'read',
  read: 'read',
  load: 'read',
  show: 'read',
  list: 'list',
  browse: 'list',
  enumerate: 'list',
  ls: 'list',
  search: 'search',
  find: 'search',
  query: 'search',
  lookup: 'search',
  filter: 'search',
  create: 'create',
  add: 'create',
  new: 'create',
  insert: 'create',
  make: 'create',
  update: 'update',
  edit: 'update',
  modify: 'update',
  patch: 'update',
  set: 'update',
  delete: 'delete',
  remove: 'delete',
  destroy: 'delete',
  drop: 'delete',
  erase: 'delete',
};

const NOISE_TOKENS = new Set(['all', 'by', 'id', 'ids', 'v1', 'v2', 'v3', 'mcp', 'tool', 'api', 'the', 'for', 'from', 'with']);

/**
 * Deterministically estimate tokens using standard ~4 chars/token heuristic.
 */
export function estimateTokens(value) {
  if (value === null || value === undefined) return 0;
  const text = typeof value === 'string' ? value : JSON.stringify(value);
  if (!text) return 0;
  return Math.ceil(text.length / 4);
}

function round1(num) {
  return Math.round(num * 10) / 10;
}

function isPlainObject(val) {
  return val !== null && typeof val === 'object' && !Array.isArray(val);
}

function splitNameTokens(name) {
  return String(name || '')
    .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
}

function singularize(token) {
  if (token.length <= 3) return token;
  if (token.endsWith('ies') && token.length > 4) return token.slice(0, -3) + 'y';
  if (token.endsWith('ses') || token.endsWith('xes') || token.endsWith('ches') || token.endsWith('shes')) {
    return token.slice(0, -2);
  }
  if (token.endsWith('s') && !token.endsWith('ss')) return token.slice(0, -1);
  return token;
}

function normalizeVerbResource(name) {
  const tokens = splitNameTokens(name);
  if (tokens.length === 0) return { verbGroup: '', resourceKey: '', normalized: '' };
  const first = tokens[0];
  const verbGroup = VERB_SYNONYMS[first] || first;
  const rest = tokens
    .slice(1)
    .filter((t) => !NOISE_TOKENS.has(t))
    .map(singularize);
  return {
    verbGroup,
    resourceKey: rest.join('_'),
    normalized: tokens.join('_'),
  };
}

function hasType(schema, target) {
  if (!isPlainObject(schema)) return false;
  if (schema.type === target) return true;
  if (Array.isArray(schema.type) && schema.type.includes(target)) return true;
  return false;
}

const HEADER_SSRF_LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '::1', '[::1]']);

function isHeaderSsrfLoopbackHost(host) {
  const lower = String(host || '').trim().toLowerCase().replace(/\.+$/, '');
  return HEADER_SSRF_LOOPBACK_HOSTS.has(lower) || lower.endsWith('.localhost');
}

function extractSsrfUrlHost(rawUrl, baseUrl = null) {
  const s = String(rawUrl || '').trim();
  if (!s) return null;
  const resolveHost = (candidate, base) => {
    try {
      const u = base ? new URL(candidate, base) : new URL(candidate);
      if (u.protocol !== 'http:' && u.protocol !== 'https:' && u.protocol !== 'ws:' && u.protocol !== 'wss:') {
        return null;
      }
      return { url: u.toString(), host: u.hostname, protocol: u.protocol };
    } catch {
      return null;
    }
  };
  const direct = resolveHost(s, baseUrl);
  if (direct) return direct;
  if (!baseUrl && s.startsWith('//')) {
    const schemeRel = resolveHost(s, 'https://placeholder.invalid');
    if (schemeRel) {
      return { url: `https:${s}`, host: schemeRel.host, protocol: schemeRel.protocol };
    }
  }
  // WHATWG URL rejects IPv6 zone IDs (e.g. http://[fe80::1%eth0]/mcp).
  const zoneMatch = s.match(/^(https?|wss?):\/\/(\[[0-9a-f:.]+%(?:25)?[a-z0-9_.-]+\])(?::\d+)?(?:[/?#]|$)/i);
  if (zoneMatch) {
    return { url: s, host: zoneMatch[2], protocol: `${zoneMatch[1].toLowerCase()}:` };
  }
  // Scheme-relative URL with IPv6 zone ID (e.g. //[fe80::1%eth0]/mcp).
  const relZoneMatch = s.match(/^\/\/(\[[0-9a-f:.]+%(?:25)?[a-z0-9_.-]+\])(?::\d+)?(?:[/?#]|$)/i);
  if (relZoneMatch) {
    return { url: `https:${s}`, host: relZoneMatch[1], protocol: 'https:' };
  }
  return null;
}

function classifySsrfCategory(reason) {
  const r = String(reason || '');
  if (r === 'link_local_or_imds') return 'imds-link-local';
  if (r === 'cloud_metadata_host') return 'cloud-metadata-host';
  if (r === 'rfc1918_private') return 'rfc1918-private';
  if (r === 'cgnat_rfc6598') return 'cgnat-rfc6598';
  if (r.startsWith('ipv4_mapped_')) return 'ipv4-mapped-ipv6';
  if (r.startsWith('nat64_')) return 'nat64-rfc6052';
  if (r === 'ipv6_ula') return 'ipv6-ula';
  if (r === 'ipv6_link_local') return 'ipv6-link-local';
  if (r === 'unspecified_ipv4' || r === 'unspecified_ipv6') return 'unspecified';
  if (r === 'loopback_ipv4' || r === 'loopback_ipv6' || r === 'loopback_hostname') return 'loopback-bypass';
  if (r === 'malformed_ipv6') return 'malformed-ipv6';
  return r.replace(/_/g, '-') || 'ssrf-blocked';
}

export function classifyBlockedSsrfHost(rawHost) {
  const h = String(rawHost || '').trim().toLowerCase().replace(/^\[|\]$/g, '').replace(/\.+$/, '');
  if (!h) return { blocked: true, reason: 'empty_host' };

  const classifyIpv4 = (ip) => {
    const m = ip.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
    if (!m) return null;
    const parts = [Number(m[1]), Number(m[2]), Number(m[3]), Number(m[4])];
    if (parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return null;
    const [a, b] = parts;
    if (a === 0) return 'unspecified_ipv4';
    if (a === 127) return 'loopback_ipv4';
    if (a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168)) return 'rfc1918_private';
    if (a === 169 && b === 254) return 'link_local_or_imds';
    if (a === 100 && b >= 64 && b <= 127) return 'cgnat_rfc6598';
    return null;
  };

  if (h === 'localhost' || h.endsWith('.localhost')) {
    return { blocked: true, reason: 'loopback_hostname' };
  }
  if (
    h === 'metadata.google.internal' ||
    h.endsWith('.metadata.google.internal') ||
    h === 'metadata.goog' ||
    h.endsWith('.metadata.goog') ||
    h === 'instance-data' ||
    h.endsWith('.instance-data') ||
    h === 'instance-data.ec2.internal'
  ) {
    return { blocked: true, reason: 'cloud_metadata_host' };
  }

  if (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(h)) {
    const r = classifyIpv4(h);
    return r ? { blocked: true, reason: r } : { blocked: false, reason: null };
  }

  if (h.includes(':')) {
    let addr = h.split('%')[0];
    // Convert trailing dotted IPv4 (e.g. ::ffff:169.254.169.254 or 64:ff9b::100.64.0.1) to two hex groups.
    const trailingV4 = addr.match(/^(.*:)(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
    if (trailingV4) {
      const octets = [Number(trailingV4[2]), Number(trailingV4[3]), Number(trailingV4[4]), Number(trailingV4[5])];
      if (octets.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
        return { blocked: true, reason: 'malformed_ipv6' };
      }
      const hi = (octets[0] << 8) | octets[1];
      const lo = (octets[2] << 8) | octets[3];
      addr = `${trailingV4[1]}${hi.toString(16)}:${lo.toString(16)}`;
    }

    const halves = addr.split('::');
    if (halves.length > 2) return { blocked: true, reason: 'malformed_ipv6' };
    const parseGroups = (seg) => {
      if (!seg) return [];
      const parts = seg.split(':');
      const nums = [];
      for (const p of parts) {
        if (!/^[0-9a-f]{1,4}$/.test(p)) return null;
        nums.push(parseInt(p, 16));
      }
      return nums;
    };

    const left = parseGroups(halves[0]);
    const right = halves.length === 2 ? parseGroups(halves[1]) : [];
    if (!left || !right) return { blocked: true, reason: 'malformed_ipv6' };

    let groups;
    if (halves.length === 2) {
      const missing = 8 - left.length - right.length;
      if (missing < 1) return { blocked: true, reason: 'malformed_ipv6' };
      groups = [...left, ...Array(missing).fill(0), ...right];
    } else {
      if (left.length !== 8) return { blocked: true, reason: 'malformed_ipv6' };
      groups = left;
    }

    if (groups.every((g) => g === 0)) return { blocked: true, reason: 'unspecified_ipv6' };
    if (groups.slice(0, 7).every((g) => g === 0) && groups[7] === 1) return { blocked: true, reason: 'loopback_ipv6' };

    const groupsToIpv4 = (hi, lo) => `${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`;

    // IPv4-mapped IPv6 (::ffff:0:0/96) — handles both dotted and Node 22 hex-normalized forms.
    if (
      groups[0] === 0 &&
      groups[1] === 0 &&
      groups[2] === 0 &&
      groups[3] === 0 &&
      groups[4] === 0 &&
      groups[5] === 0xffff
    ) {
      const r = classifyIpv4(groupsToIpv4(groups[6], groups[7]));
      return r ? { blocked: true, reason: `ipv4_mapped_${r}` } : { blocked: false, reason: null };
    }

    // RFC 6052 NAT64 well-known prefix (64:ff9b::/96) — handles hex, dotted, and zero-padded forms.
    if (
      groups[0] === 0x0064 &&
      groups[1] === 0xff9b &&
      groups[2] === 0 &&
      groups[3] === 0 &&
      groups[4] === 0 &&
      groups[5] === 0
    ) {
      const r = classifyIpv4(groupsToIpv4(groups[6], groups[7]));
      return r ? { blocked: true, reason: `nat64_${r}` } : { blocked: false, reason: null };
    }

    // IPv6 Unique Local Address (fc00::/7)
    if ((groups[0] & 0xfe00) === 0xfc00) {
      return { blocked: true, reason: 'ipv6_ula' };
    }

    // IPv6 Link-Local (fe80::/10)
    if ((groups[0] & 0xffc0) === 0xfe80) {
      return { blocked: true, reason: 'ipv6_link_local' };
    }

    return { blocked: false, reason: null };
  }

  return { blocked: false, reason: null };
}

function extractSsrfCandidatesFromText(rawText, { structured = false } = {}) {
  const s = String(rawText || '').trim();
  if (!s) return [];
  const candidates = [];
  const coveredSpans = [];
  const isCovered = (start, end) => coveredSpans.some(([a, b]) => start >= a && end <= b);

  if (structured && (/^(?:https?|wss?):\/\//i.test(s) || s.startsWith('//')) && !/\s/.test(s)) {
    const parsed = extractSsrfUrlHost(s, null);
    if (parsed) return [{ url: s, host: parsed.host }];
  }
  if (structured && s.includes(':') && /^[0-9a-f:.]+(?:%(?:25)?[a-z0-9_.-]+)?$/i.test(s)) {
    const res = classifyBlockedSsrfHost(s);
    if (res.reason !== 'malformed_ipv6') {
      return [{ url: s, host: s }];
    }
  }

  const urlRe = /(?:https?|wss?):\/\/(?:\[[0-9a-f:.]+(?:%(?:25)?[a-z0-9_.-]+)?\]|[^\s"'<>)\]}]+)[^\s"'<>)\]}]*/gi;
  let m;
  while ((m = urlRe.exec(s)) !== null) {
    const rawMatch = m[0];
    const cleaned = rawMatch.replace(/[.,;:!?]+$/, '');
    const parsed = extractSsrfUrlHost(cleaned, null);
    if (parsed) {
      candidates.push({ url: cleaned, host: parsed.host });
      coveredSpans.push([m.index, m.index + rawMatch.length]);
    }
  }

  const metaRe = /(?<![a-z0-9.-])((?:[a-z0-9-]+\.)*(?:metadata\.google\.internal|metadata\.goog|instance-data\.ec2\.internal|instance-data))(?![a-z0-9-])(?!\.[a-z0-9-])/gi;
  while ((m = metaRe.exec(s)) !== null) {
    const start = m.index;
    const end = start + m[0].length;
    if (isCovered(start, end)) continue;
    candidates.push({ url: m[1], host: m[1] });
    coveredSpans.push([start, end]);
  }

  const bracketIpv6Re = /\[([0-9a-f:.]+(?:%(?:25)?[a-z0-9_.-]+)?)\]/gi;
  while ((m = bracketIpv6Re.exec(s)) !== null) {
    const start = m.index;
    const end = start + m[0].length;
    if (isCovered(start, end)) continue;
    const inner = m[1];
    if (!inner.includes(':')) continue;
    const res = classifyBlockedSsrfHost(inner);
    if (res.reason !== 'malformed_ipv6') {
      candidates.push({ url: m[0], host: m[0] });
      coveredSpans.push([start, end]);
    }
  }

  const ipv4Re = /(?<![0-9.a-zA-Z])(\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3})(?![0-9]|\.[0-9a-zA-Z])/g;
  while ((m = ipv4Re.exec(s)) !== null) {
    const start = m.index;
    const end = start + m[0].length;
    if (isCovered(start, end)) continue;
    const octets = m[1].split('.').map(Number);
    if (octets.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) continue;
    candidates.push({ url: m[1], host: m[1] });
    coveredSpans.push([start, end]);
  }

  if (structured && candidates.length === 0) {
    if (s.includes(':') && /^[0-9a-f:.]+(?:%(?:25)?[a-z0-9_.-]+)?$/i.test(s)) {
      const res = classifyBlockedSsrfHost(s);
      if (res.reason !== 'malformed_ipv6') {
        candidates.push({ url: s, host: s });
      }
    } else {
      const lower = s.toLowerCase().replace(/\.+$/, '');
      if (lower === 'localhost' || lower.endsWith('.localhost')) {
        candidates.push({ url: s, host: s });
      }
    }
  }

  return candidates;
}

function collectSchemaSsrfStrings(node, basePath, out, depth = 0) {
  if (!node || typeof node !== 'object' || depth > 10) return;
  const collectLeaves = (val, p, d) => {
    if (d > 10 || out.length >= 2000) return;
    if (typeof val === 'string') {
      const trimmed = val.trim();
      if (trimmed) out.push({ path: p, value: trimmed, structured: true });
    } else if (Array.isArray(val)) {
      for (let i = 0; i < Math.min(val.length, 100); i += 1) {
        collectLeaves(val[i], `${p}[${i}]`, d + 1);
      }
    } else if (val && typeof val === 'object') {
      const keys = Object.keys(val).slice(0, 100);
      for (const k of keys) {
        collectLeaves(val[k], `${p}.${k}`, d + 1);
      }
    }
  };
  if (Array.isArray(node)) {
    for (let i = 0; i < Math.min(node.length, 100); i += 1) {
      collectSchemaSsrfStrings(node[i], `${basePath}[${i}]`, out, depth + 1);
    }
    return;
  }
  const keys = Object.keys(node).slice(0, 200);
  for (const k of keys) {
    const v = node[k];
    if (k === 'default' || k === 'const') {
      collectLeaves(v, `${basePath}.${k}`, depth + 1);
    } else if (k === 'enum' || k === 'examples') {
      if (Array.isArray(v)) {
        for (let i = 0; i < Math.min(v.length, 100); i += 1) {
          collectLeaves(v[i], `${basePath}.${k}[${i}]`, depth + 1);
        }
      }
    } else if (v && typeof v === 'object') {
      collectSchemaSsrfStrings(v, `${basePath}.${k}`, out, depth + 1);
    }
  }
}

function evaluateSsrfMetadataTargetAdvisory({ extraSurfaces = [] } = {}) {
  const findings = [];
  const seenKeys = new Set();
  let inspectedCount = 0;

  const inspectSurface = (surface, rawCandidate) => {
    if (typeof rawCandidate !== 'string') return;
    const trimmed = rawCandidate.trim();
    if (!trimmed) return;
    const parsed = extractSsrfUrlHost(trimmed, null);
    if (!parsed) return;
    inspectedCount += 1;
    if (isHeaderSsrfLoopbackHost(parsed.host)) return;
    const ssrf = classifyBlockedSsrfHost(parsed.host);
    if (!ssrf.blocked) return;
    const key = `${surface}|${trimmed}`;
    if (seenKeys.has(key)) return;
    seenKeys.add(key);
    findings.push({
      surface,
      url: trimmed,
      host: parsed.host,
      category: classifySsrfCategory(ssrf.reason),
      reason: ssrf.reason,
    });
  };

  if (Array.isArray(extraSurfaces)) {
    for (const entry of extraSurfaces) {
      if (entry && typeof entry.surface === 'string' && typeof entry.url === 'string') {
        inspectSurface(entry.surface, entry.url);
      }
    }
  }

  if (inspectedCount === 0) {
    return {
      id: 'SSRF_METADATA_TARGET',
      title: 'Metadata/discovery URL points to blocked SSRF target',
      status: 'SKIP',
      severity: 'warning',
      detail: 'No OAuth metadata, discovery, PRM, redirect Location, or target URLs present to inspect.',
      findings: [],
      remediation: null,
      evidence: { inspectedCount: 0, blockedTargets: [] },
    };
  }

  if (findings.length > 0) {
    const summaryList = findings
      .map((f) => `${f.surface} -> "${f.url}" (${f.category}: ${f.reason})`)
      .join('; ');
    return {
      id: 'SSRF_METADATA_TARGET',
      title: 'Metadata/discovery URL points to blocked SSRF target',
      status: 'FAIL',
      severity: 'warning',
      detail: `Blocked SSRF target(s) detected in server metadata/discovery/redirect URLs: ${summaryList}.`,
      findings,
      remediation:
        'Publish only public HTTPS (or explicit dev loopback: localhost, 127.0.0.1, [::1]) URLs in WWW-Authenticate resource_metadata, PRM resource, PRM authorization_servers[], and redirect Location headers; never point clients or probes at IMDS (169.254.0.0/16), cloud metadata hostnames (metadata.google.internal, metadata.goog, instance-data), RFC 1918 private IPs, CGNAT (100.64.0.0/10), IPv4-mapped IPv6 (::ffff:0:0/96), NAT64 (64:ff9b::/96), IPv6 ULA (fc00::/7), or IPv6 link-local (fe80::/10).',
      evidence: { inspectedCount, blockedTargets: findings },
    };
  }

  return {
    id: 'SSRF_METADATA_TARGET',
    title: 'Metadata/discovery URL points to blocked SSRF target',
    status: 'PASS',
    severity: 'warning',
    detail: `Inspected ${inspectedCount} URL surface(s); no blocked SSRF/IMDS/private targets detected.`,
    findings: [],
    remediation: null,
    evidence: { inspectedCount, blockedTargets: [] },
  };
}

/**
 * Evaluate additive, non-scoring SSRF_METADATA_TARGET advisory checks across
 * MCP server config URLs (url/serverUrl/endpoint), tool descriptions, and
 * JSON Schema default/const/enum/examples strings.
 */
export function evaluateToolsAndConfigSsrfAdvisory({ tools = [], mcpConfigObj = null } = {}) {
  const ssrfSurfaces = [];
  const seenKeys = new Set();

  const normalizeCandidateUrl = (raw) => {
    const u = String(raw || '').trim();
    if (!u) return '';
    if (/^(?:https?|wss?):\/\//i.test(u) || u.startsWith('//')) return u;
    if (u.includes(':') && !u.startsWith('[')) return `http://[${u}]`;
    return `http://${u}`;
  };

  const pushSurface = (surface, rawUrl) => {
    const normalized = normalizeCandidateUrl(rawUrl);
    if (!normalized) return;
    const key = `${surface}|${normalized}`;
    if (seenKeys.has(key)) return;
    seenKeys.add(key);
    ssrfSurfaces.push({ surface, url: normalized });
  };

  if (mcpConfigObj && typeof mcpConfigObj === 'object' && !Array.isArray(mcpConfigObj)) {
    const serverContainers = [
      ['mcpServers', mcpConfigObj.mcpServers],
      ['servers', mcpConfigObj.servers],
    ];
    for (const [rootKey, container] of serverContainers) {
      if (!container || typeof container !== 'object') continue;
      const entries = Array.isArray(container)
        ? container.slice(0, 50).map((srv, idx) => [
            isPlainObject(srv) ? String(srv.name || srv.id || idx) : String(idx),
            srv,
          ])
        : Object.entries(container).slice(0, 50);
      for (const [slug, srv] of entries) {
        if (!srv || typeof srv !== 'object') continue;
        for (const field of ['url', 'serverUrl', 'endpoint']) {
          const val = srv[field];
          if (typeof val !== 'string' || !val.trim()) continue;
          const candidates = extractSsrfCandidatesFromText(val.trim(), { structured: true });
          for (const cand of candidates) {
            pushSurface(`${rootKey}.${slug}.${field}`, cand.url);
          }
        }
      }
    }
  }

  for (let idx = 0; idx < Math.min(tools.length, 200); idx += 1) {
    const tool = tools[idx];
    if (!tool || typeof tool !== 'object') continue;
    const name = String(tool.name || `tool_${idx}`).slice(0, 80);
    if (typeof tool.description === 'string' && tool.description.trim()) {
      const descCands = extractSsrfCandidatesFromText(tool.description, { structured: false });
      for (const cand of descCands) {
        pushSurface(`tool:${name}.description`, cand.url);
      }
    }
    const schemaKey = isPlainObject(tool.inputSchema)
      ? 'inputSchema'
      : isPlainObject(tool.parameters)
        ? 'parameters'
        : null;
    if (schemaKey) {
      const schemaStrings = [];
      collectSchemaSsrfStrings(tool[schemaKey], `tool:${name}.${schemaKey}`, schemaStrings);
      for (const entry of schemaStrings) {
        const schemaCands = extractSsrfCandidatesFromText(entry.value, { structured: entry.structured });
        for (const cand of schemaCands) {
          pushSurface(entry.path, cand.url);
        }
      }
    }
  }

  return evaluateSsrfMetadataTargetAdvisory({ extraSurfaces: ssrfSurfaces });
}

/**
 * Normalize supported MCP payloads into a consistent list of servers and tools.
 */
export function normalizeMcpPayload(payload, mode = 'auto') {
  if (payload === null || payload === undefined || typeof payload !== 'object') {
    throw new Error('Input payload must be a JSON object or array of tools.');
  }

  let detectedMode = mode;
  if (detectedMode === 'auto') {
    if (Array.isArray(payload)) {
      detectedMode = 'tools';
    } else if (isPlainObject(payload.mcpServers) || Array.isArray(payload.servers)) {
      detectedMode = 'config';
    } else if (Array.isArray(payload.tools) || (isPlainObject(payload.result) && Array.isArray(payload.result.tools))) {
      detectedMode = 'tools';
    } else {
      throw new Error('Unrecognized MCP payload. Expected tools/list JSON, tool array, or .mcp.json config.');
    }
  }

  const servers = [];

  if (detectedMode === 'tools') {
    let rawTools = [];
    if (Array.isArray(payload)) {
      rawTools = payload;
    } else if (Array.isArray(payload.tools)) {
      rawTools = payload.tools;
    } else if (isPlainObject(payload.result) && Array.isArray(payload.result.tools)) {
      rawTools = payload.result.tools;
    } else {
      throw new Error('No tools array found in tools/list payload.');
    }

    servers.push({
      name: typeof payload.server === 'string' ? payload.server : 'default',
      hasEmbeddedTools: true,
      tools: rawTools.filter(isPlainObject),
    });
  } else if (detectedMode === 'config') {
    if (isPlainObject(payload.mcpServers)) {
      for (const [serverName, cfg] of Object.entries(payload.mcpServers)) {
        const embeddedTools = isPlainObject(cfg) && Array.isArray(cfg.tools)
          ? cfg.tools.filter(isPlainObject)
          : isPlainObject(cfg) && isPlainObject(cfg.result) && Array.isArray(cfg.result.tools)
            ? cfg.result.tools.filter(isPlainObject)
            : [];
        servers.push({
          name: serverName,
          hasEmbeddedTools: embeddedTools.length > 0,
          tools: embeddedTools,
        });
      }
    } else if (Array.isArray(payload.servers)) {
      for (const entry of payload.servers) {
        if (!isPlainObject(entry)) continue;
        const serverName = String(entry.name || entry.id || 'unnamed');
        const embeddedTools = Array.isArray(entry.tools)
          ? entry.tools.filter(isPlainObject)
          : isPlainObject(entry.result) && Array.isArray(entry.result.tools)
            ? entry.result.tools.filter(isPlainObject)
            : [];
        servers.push({
          name: serverName,
          hasEmbeddedTools: embeddedTools.length > 0,
          tools: embeddedTools,
        });
      }
    } else {
      throw new Error('No mcpServers object or servers array found in config payload.');
    }
  } else {
    throw new Error(`Unsupported mode: ${detectedMode}`);
  }

  return { mode: detectedMode, servers };
}

/**
 * Recursively analyze an inputSchema object for property count, depth, unbounded fields, and bloat.
 */
function analyzeSchema(rootSchema, opts) {
  const stats = {
    totalProperties: 0,
    topLevelProperties: 0,
    maxDepth: 0,
    unboundedFields: [],
    oversizedEnums: [],
    oversizedExamples: [],
    oversizedDefaults: [],
    longPropertyDescriptions: [],
    descriptionMap: new Map(),
    wasteTokens: 0,
    propertyTokens: [],
  };

  if (!isPlainObject(rootSchema)) return stats;

  const seen = new WeakSet();

  function walk(node, path, depth, isRoot) {
    if (!isPlainObject(node) || seen.has(node)) return;
    seen.add(node);

    if (depth > stats.maxDepth) {
      stats.maxDepth = depth;
    }

    if (typeof node.description === 'string' && !isRoot) {
      const normalizedDesc = node.description.trim();
      if (normalizedDesc.length >= 60) {
        const list = stats.descriptionMap.get(normalizedDesc) || [];
        list.push(path);
        stats.descriptionMap.set(normalizedDesc, list);
      }
      if (normalizedDesc.length > opts.maxDescriptionChars) {
        stats.longPropertyDescriptions.push({ path, length: normalizedDesc.length });
      }
    }

    if (!isRoot) {
      if (Array.isArray(node.enum) && node.enum.length > opts.maxEnumItems) {
        const fullTok = estimateTokens(node.enum);
        const targetTok = estimateTokens(node.enum.slice(0, 10));
        const waste = Math.max(0, fullTok - targetTok);
        stats.oversizedEnums.push({ path, count: node.enum.length, wasteTokens: waste });
        stats.wasteTokens += waste;
      }

      if (node.examples !== undefined) {
        const exText = JSON.stringify(node.examples);
        const tooMany = Array.isArray(node.examples) && node.examples.length > opts.maxExamplesCount;
        const tooLarge = exText.length > opts.maxExamplesChars;
        if (tooMany || tooLarge) {
          const waste = Math.max(0, Math.ceil((exText.length - 80) / 4));
          stats.oversizedExamples.push({
            path,
            chars: exText.length,
            count: Array.isArray(node.examples) ? node.examples.length : 1,
            wasteTokens: waste,
          });
          stats.wasteTokens += waste;
        }
      }

      if (node.default !== undefined) {
        const defText = JSON.stringify(node.default);
        if (defText.length > opts.maxDefaultChars) {
          const waste = Math.max(0, Math.ceil((defText.length - 80) / 4));
          stats.oversizedDefaults.push({ path, chars: defText.length, wasteTokens: waste });
          stats.wasteTokens += waste;
        }
      }

      const hasBounds = node.enum !== undefined || node.const !== undefined;
      if (hasType(node, 'string') && !hasBounds && node.maxLength === undefined) {
        stats.unboundedFields.push({ path, type: 'string', missing: 'maxLength' });
      }
      if (hasType(node, 'array') && !hasBounds && node.maxItems === undefined) {
        stats.unboundedFields.push({ path, type: 'array', missing: 'maxItems' });
      }
    }

    if (isPlainObject(node.properties)) {
      const keys = Object.keys(node.properties);
      if (isRoot) stats.topLevelProperties = keys.length;
      stats.totalProperties += keys.length;

      for (const key of keys) {
        const child = node.properties[key];
        const childPath = path ? `${path}.${key}` : key;
        if (isRoot) {
          stats.propertyTokens.push(estimateTokens({ [key]: child }));
        }
        walk(child, childPath, depth + 1, false);
      }
    }

    if (isPlainObject(node.items)) {
      walk(node.items, `${path}[]`, depth + 1, false);
    }

    for (const combinator of ['anyOf', 'oneOf', 'allOf']) {
      if (Array.isArray(node[combinator])) {
        node[combinator].forEach((branch, idx) => {
          walk(branch, `${path}<${combinator}[${idx}]>`, depth + 1, false);
        });
      }
    }
  }

  walk(rootSchema, '', 0, true);
  return stats;
}

function getSchemaBasePenalty(checkId, findings) {
  const def = CHECKS.find((c) => c.id === checkId);
  if (!def || findings.length === 0) return 0;

  switch (checkId) {
    case 'CONTEXT_BUDGET_EXCEEDED': {
      const hasCritical = findings.some((f) => f.meta?.critical);
      const hasHigh = findings.some((f) => f.severity === 'high');
      if (hasCritical) return 35;
      if (hasHigh) return 25;
      return 15;
    }
    case 'VERBOSE_DESCRIPTION':
      return Math.min(def.maxPenalty, findings.length * 4);
    case 'OVERSIZED_SCHEMA':
      return Math.min(def.maxPenalty, findings.length * 6);
    case 'MISSING_PAGINATION':
      return Math.min(def.maxPenalty, findings.length * 5);
    case 'UNBOUNDED_FIELDS':
      return Math.min(def.maxPenalty, findings.length * 2);
    case 'DUPLICATE_TOOL_VERBS':
      return Math.min(def.maxPenalty, findings.length * 5);
    case 'REDUNDANT_BLOAT':
      return Math.min(def.maxPenalty, findings.length * 6);
    case 'MULTI_SERVER_OVERLOAD': {
      const excess = findings[0]?.meta?.excess || 0;
      return Math.min(def.maxPenalty, 10 + Math.ceil(excess / 5) * 2);
    }
    default:
      return 0;
  }
}

/**
 * Audit an MCP tools/list JSON or .mcp.json config payload.
 */
export function auditMcpPayload(payload, userOptions = {}) {
  const opts = { ...DEFAULT_OPTIONS, ...userOptions };
  const source = opts.source || '<input>';

  if (!Number.isFinite(opts.contextWindow) || opts.contextWindow <= 0) {
    throw new Error(`Invalid contextWindow: ${opts.contextWindow}. Must be a positive number.`);
  }
  if (!Number.isFinite(opts.minScore) || opts.minScore < 0 || opts.minScore > 100) {
    throw new Error(`Invalid minScore: ${opts.minScore}. Must be between 0 and 100.`);
  }
  if (!Object.hasOwn(SEVERITY_RANK, opts.failOn)) {
    throw new Error(`Invalid failOn severity: ${opts.failOn}. Use high, medium, low, or none.`);
  }

  const { mode, servers } = normalizeMcpPayload(payload, opts.mode);
  const findings = [];
  const serverSummaries = [];
  const toolSummaries = [];
  const allToolsForSsrf = [];

  let totalTools = 0;
  let totalTokens = 0;
  let toolWasteSavings = 0;
  let compressionFlaggedTools = 0;
  let totalNormativeClauses = 0;
  let buriedClauses = 0;

  const exactNameRegistry = new Map();
  const verbResourceRegistry = new Map();

  for (const server of servers) {
    let serverTokens = 0;

    for (const tool of server.tools) {
      totalTools += 1;
      allToolsForSsrf.push(tool);
      const toolName = String(tool.name || `unnamed_tool_${totalTools}`);
      const description = typeof tool.description === 'string' ? tool.description : '';
      const schema = isPlainObject(tool.inputSchema)
        ? tool.inputSchema
        : isPlainObject(tool.parameters)
          ? tool.parameters
          : {};

      const toolTok = estimateTokens(tool);
      totalTokens += toolTok;
      serverTokens += toolTok;

      const schemaStats = analyzeSchema(schema, opts);
      let thisToolWaste = 0;

      // Check 2: VERBOSE_DESCRIPTION
      if (description.length > opts.maxDescriptionChars) {
        const waste = Math.max(0, Math.ceil((description.length - opts.targetDescriptionChars) / 4));
        thisToolWaste += waste;
        findings.push({
          checkId: 'VERBOSE_DESCRIPTION',
          severity: description.length > opts.maxDescriptionChars * 2 ? 'high' : 'medium',
          server: server.name,
          tool: toolName,
          path: 'description',
          message: `Description is ${description.length} chars (limit ${opts.maxDescriptionChars}).`,
          suggestion: `Trim to ~${opts.targetDescriptionChars} chars and move long examples into docs or resources.`,
          estimatedWasteTokens: waste,
        });
      }

      // Compression-survival lint: BURIED_NORMATIVE_CONSTRAINT (ported from actionbridge-mcp commit 6bb3838)
      const normativeMatches = [...description.matchAll(NORMATIVE_CLAUSE_RE)];
      if (normativeMatches.length > 0) {
        totalNormativeClauses += normativeMatches.length;
        if (description.length >= 320) {
          const buryCutoff = Math.min(180, Math.max(160, Math.floor(description.length * 0.4)));
          const buried = normativeMatches.filter((m) => (m.index ?? 0) >= buryCutoff);
          if (buried.length > 0) {
            compressionFlaggedTools += 1;
            buriedClauses += buried.length;
            const firstBuriedIdx = buried[0].index ?? buryCutoff;
            const firstBuriedPct = Math.round((firstBuriedIdx / description.length) * 100);
            const samples = [...new Set(buried.map((m) => m[0].toLowerCase()))].slice(0, 4).join(', ');
            findings.push({
              checkId: 'BURIED_NORMATIVE_CONSTRAINT',
              severity: 'medium',
              server: server.name,
              tool: toolName,
              path: 'description',
              message: `Verbose description (${description.length} chars) buries ${buried.length} normative/safety clause(s) (${samples}) past char ${buryCutoff} (first at char ${firstBuriedIdx}, ${firstBuriedPct}%), risking loss under context compression.`,
              suggestion: 'Move normative/safety constraint into the first sentence (<160 chars) or enforce in server-side schema/policy.',
              estimatedWasteTokens: 0,
            });
          }
        }
      }

      // Check 3: OVERSIZED_SCHEMA
      const propCount = Math.max(schemaStats.topLevelProperties, schemaStats.totalProperties);
      if (propCount > opts.maxProperties || schemaStats.maxDepth > opts.maxDepth) {
        const reasons = [];
        let waste = 0;
        if (propCount > opts.maxProperties) {
          reasons.push(`${propCount} properties (limit ${opts.maxProperties})`);
          const excessRatio = (propCount - opts.maxProperties) / propCount;
          waste += Math.ceil(estimateTokens(schema) * excessRatio * 0.5);
        }
        if (schemaStats.maxDepth > opts.maxDepth) {
          reasons.push(`nesting depth ${schemaStats.maxDepth} (limit ${opts.maxDepth})`);
          waste += Math.ceil(estimateTokens(schema) * 0.15);
        }
        thisToolWaste += waste;
        const severity =
          propCount > opts.maxProperties * 1.5 || schemaStats.maxDepth > opts.maxDepth + 1
            ? 'high'
            : 'medium';
        findings.push({
          checkId: 'OVERSIZED_SCHEMA',
          severity,
          server: server.name,
          tool: toolName,
          path: 'inputSchema',
          message: `Oversized schema: ${reasons.join(', ')}.`,
          suggestion: 'Split monolithic tool into smaller focused tools or flatten nested objects.',
          estimatedWasteTokens: waste,
        });
      }

      // Check 4: MISSING_PAGINATION
      const nameTokens = splitNameTokens(toolName);
      const isCollectionTool = nameTokens.some((tok) => PAGINATION_VERBS.has(tok));
      if (isCollectionTool) {
        const topProps = isPlainObject(schema.properties) ? Object.keys(schema.properties) : [];
        const hasPagination = topProps.some((key) => PAGINATION_PARAM_RE.test(key));
        if (!hasPagination) {
          findings.push({
            checkId: 'MISSING_PAGINATION',
            severity: 'medium',
            server: server.name,
            tool: toolName,
            path: 'inputSchema.properties',
            message: `Collection tool "${toolName}" lacks pagination params (limit, cursor, page, or offset).`,
            suggestion: 'Add bounded `limit` (integer with maximum) and optional `cursor` string.',
            estimatedWasteTokens: 0,
          });
        }
      }

      // Check 5: UNBOUNDED_FIELDS
      if (schemaStats.unboundedFields.length > 0) {
        const preview = schemaStats.unboundedFields
          .slice(0, 4)
          .map((f) => `${f.path} (${f.missing})`)
          .join(', ');
        const extra = schemaStats.unboundedFields.length > 4
          ? ` (+${schemaStats.unboundedFields.length - 4} more)`
          : '';
        findings.push({
          checkId: 'UNBOUNDED_FIELDS',
          severity: schemaStats.unboundedFields.length >= 5 ? 'medium' : 'low',
          server: server.name,
          tool: toolName,
          path: schemaStats.unboundedFields[0].path,
          message: `${schemaStats.unboundedFields.length} unbounded field(s): ${preview}${extra}.`,
          suggestion: 'Add maxLength to string fields and maxItems to array fields.',
          estimatedWasteTokens: 0,
        });
      }

      // Check 6: DUPLICATE_TOOL_VERBS (collect registries)
      const norm = normalizeVerbResource(toolName);
      const exactList = exactNameRegistry.get(norm.normalized) || [];
      exactList.push({ server: server.name, tool: toolName, tokens: toolTok });
      exactNameRegistry.set(norm.normalized, exactList);

      if (norm.verbGroup && norm.resourceKey) {
        const key = `${server.name}::${norm.verbGroup}::${norm.resourceKey}`;
        const list = verbResourceRegistry.get(key) || [];
        list.push({ server: server.name, tool: toolName, tokens: toolTok });
        verbResourceRegistry.set(key, list);
      }

      // Check 7: REDUNDANT_BLOAT
      for (const e of schemaStats.oversizedEnums) {
        thisToolWaste += e.wasteTokens;
        findings.push({
          checkId: 'REDUNDANT_BLOAT',
          severity: e.count > 50 ? 'high' : 'medium',
          server: server.name,
          tool: toolName,
          path: `${e.path}.enum`,
          message: `Oversized enum with ${e.count} items (limit ${opts.maxEnumItems}).`,
          suggestion: 'Replace huge static enum with a string + pattern/maxLength or lookup tool.',
          estimatedWasteTokens: e.wasteTokens,
        });
      }

      for (const ex of schemaStats.oversizedExamples) {
        thisToolWaste += ex.wasteTokens;
        findings.push({
          checkId: 'REDUNDANT_BLOAT',
          severity: ex.chars > 1200 ? 'high' : 'medium',
          server: server.name,
          tool: toolName,
          path: `${ex.path}.examples`,
          message: `Oversized examples payload (${ex.count} item(s), ${ex.chars} chars).`,
          suggestion: 'Remove large examples from tool schemas; keep at most one tiny hint.',
          estimatedWasteTokens: ex.wasteTokens,
        });
      }

      for (const def of schemaStats.oversizedDefaults) {
        thisToolWaste += def.wasteTokens;
        findings.push({
          checkId: 'REDUNDANT_BLOAT',
          severity: def.chars > 1200 ? 'high' : 'medium',
          server: server.name,
          tool: toolName,
          path: `${def.path}.default`,
          message: `Oversized default value (${def.chars} chars; limit ${opts.maxDefaultChars}).`,
          suggestion: 'Apply large default objects server-side instead of embedding them in JSON Schema.',
          estimatedWasteTokens: def.wasteTokens,
        });
      }

      for (const [descText, paths] of schemaStats.descriptionMap.entries()) {
        if (paths.length >= 2) {
          const dupWaste = Math.ceil((descText.length * (paths.length - 1)) / 4);
          thisToolWaste += dupWaste;
          findings.push({
            checkId: 'REDUNDANT_BLOAT',
            severity: 'low',
            server: server.name,
            tool: toolName,
            path: paths[0],
            message: `Repeated boilerplate description (${descText.length} chars) duplicated across ${paths.length} fields.`,
            suggestion: 'Shorten or deduplicate repeated field descriptions.',
            estimatedWasteTokens: dupWaste,
          });
        }
      }

      // Clamp single-tool waste at 90% of tool tokens to prevent double counting
      const clampedWaste = Math.min(Math.floor(toolTok * 0.9), thisToolWaste);
      toolWasteSavings += clampedWaste;

      toolSummaries.push({
        server: server.name,
        name: toolName,
        estimatedTokens: toolTok,
        descriptionChars: description.length,
        properties: propCount,
        maxDepth: schemaStats.maxDepth,
        estimatedWasteTokens: clampedWaste,
      });
    }

    serverSummaries.push({
      name: server.name,
      toolCount: server.tools.length,
      hasEmbeddedTools: server.hasEmbeddedTools,
      estimatedTokens: serverTokens,
    });
  }

  // Finalize Check 6: DUPLICATE_TOOL_VERBS
  const duplicatePairsFlagged = new Set();
  for (const [normName, entries] of exactNameRegistry.entries()) {
    if (normName && entries.length > 1) {
      const dupTokens = entries.slice(1).reduce((acc, e) => acc + e.tokens, 0);
      toolWasteSavings += dupTokens;
      const desc = entries.map((e) => `${e.server}:${e.tool}`).join(', ');
      duplicatePairsFlagged.add(entries.map((e) => `${e.server}:${e.tool}`).sort().join('|'));
      findings.push({
        checkId: 'DUPLICATE_TOOL_VERBS',
        severity: 'high',
        server: entries[0].server,
        tool: entries[0].tool,
        path: 'name',
        message: `Duplicate normalized tool name "${normName}" across: ${desc}.`,
        suggestion: 'Consolidate identical tools or namespace clearly with distinct purposes.',
        estimatedWasteTokens: dupTokens,
      });
    }
  }

  for (const [groupKey, entries] of verbResourceRegistry.entries()) {
    if (entries.length > 1) {
      const sig = entries.map((e) => `${e.server}:${e.tool}`).sort().join('|');
      if (duplicatePairsFlagged.has(sig)) continue;
      const [serverName, verbGroup, resourceKey] = groupKey.split('::');
      const dupTokens = entries.slice(1).reduce((acc, e) => acc + e.tokens, 0);
      toolWasteSavings += dupTokens;
      findings.push({
        checkId: 'DUPLICATE_TOOL_VERBS',
        severity: 'medium',
        server: serverName,
        tool: entries.map((e) => e.tool).join(', '),
        path: 'name',
        message: `Overlapping verb "${verbGroup}" on resource "${resourceKey}": ${entries.map((e) => e.tool).join(', ')}.`,
        suggestion: 'Merge overlapping synonym tools into a single well-typed tool.',
        estimatedWasteTokens: dupTokens,
      });
    }
  }

  // Check 1: CONTEXT_BUDGET_EXCEEDED
  const contextPercent = round1((totalTokens / opts.contextWindow) * 100);
  if (contextPercent > 100) {
    findings.push({
      checkId: 'CONTEXT_BUDGET_EXCEEDED',
      severity: 'high',
      server: '*',
      tool: '*',
      path: '$',
      message: `Schema estimate (${totalTokens.toLocaleString()} tokens) exceeds 100% of ${opts.contextWindow.toLocaleString()} context window (${contextPercent}%).`,
      suggestion: 'Drastically prune tool sets, split servers by role, or use dynamic tool loading.',
      estimatedWasteTokens: Math.max(0, totalTokens - Math.floor(opts.contextWindow * (opts.warnBudgetPct / 100))),
      meta: { critical: true },
    });
  } else if (contextPercent > opts.maxBudgetPct) {
    findings.push({
      checkId: 'CONTEXT_BUDGET_EXCEEDED',
      severity: 'high',
      server: '*',
      tool: '*',
      path: '$',
      message: `Schema estimate (${totalTokens.toLocaleString()} tokens) uses ${contextPercent}% of ${opts.contextWindow.toLocaleString()} context window (max ${opts.maxBudgetPct}%).`,
      suggestion: 'Trim descriptions, enums, and tool count so schemas stay under 10% of context.',
      estimatedWasteTokens: Math.max(0, totalTokens - Math.floor(opts.contextWindow * (opts.warnBudgetPct / 100))),
      meta: { critical: false },
    });
  } else if (contextPercent > opts.warnBudgetPct) {
    findings.push({
      checkId: 'CONTEXT_BUDGET_EXCEEDED',
      severity: 'medium',
      server: '*',
      tool: '*',
      path: '$',
      message: `Schema estimate (${totalTokens.toLocaleString()} tokens) uses ${contextPercent}% of ${opts.contextWindow.toLocaleString()} context window (warning threshold ${opts.warnBudgetPct}%).`,
      suggestion: 'Trim verbose descriptions and oversized schemas to reclaim context capacity.',
      estimatedWasteTokens: Math.max(0, totalTokens - Math.floor(opts.contextWindow * (opts.warnBudgetPct / 100))),
      meta: { critical: false },
    });
  }

  // Check 8: MULTI_SERVER_OVERLOAD
  if (totalTools > opts.maxTotalTools) {
    const excess = totalTools - opts.maxTotalTools;
    findings.push({
      checkId: 'MULTI_SERVER_OVERLOAD',
      severity: totalTools > opts.maxTotalTools * 1.5 ? 'high' : 'medium',
      server: '*',
      tool: '*',
      path: mode === 'config' ? 'mcpServers' : 'tools',
      message: `${totalTools} total tools across ${servers.length} server(s) exceeds recommended limit of ${opts.maxTotalTools}.`,
      suggestion: 'Enable only task-relevant MCP servers per workspace or consolidate overlapping tools.',
      estimatedWasteTokens: totalTools > 0 ? Math.ceil((totalTokens * excess) / totalTools) : 0,
      meta: { excess },
    });
  }

  // Aggregate checks, penalties, and score
  const checkResults = CHECKS.map((def) => {
    const checkFindings = findings.filter((f) => f.checkId === def.id);
    const penalty = getSchemaBasePenalty(def.id, checkFindings);
    const hasHigh = checkFindings.some((f) => f.severity === 'high');
    let status = 'PASS';
    if (checkFindings.length > 0) {
      status = hasHigh ? 'FAIL' : 'WARN';
    }
    return {
      id: def.id,
      name: def.name,
      status,
      findingsCount: checkFindings.length,
      penalty,
      summary:
        checkFindings.length === 0
          ? 'OK'
          : checkFindings[0].message,
    };
  });

  const totalPenalty = checkResults.reduce((acc, c) => acc + c.penalty, 0);
  const score = Math.max(0, 100 - totalPenalty);
  const checksPassed = checkResults.filter((c) => c.status === 'PASS').length;

  const counts = {
    total: findings.length,
    high: findings.filter((f) => f.severity === 'high').length,
    medium: findings.filter((f) => f.severity === 'medium').length,
    low: findings.filter((f) => f.severity === 'low').length,
  };

  // Savings calculation (clamped cleanly to <= 95% of totalTokens)
  let potentialSavingsTokens = Math.min(totalTokens, toolWasteSavings);
  if (totalTools > opts.maxTotalTools && totalTokens > 0) {
    const overloadSavings = Math.ceil((totalTokens * (totalTools - opts.maxTotalTools)) / totalTools);
    potentialSavingsTokens = Math.max(potentialSavingsTokens, overloadSavings);
  }
  potentialSavingsTokens = Math.min(Math.floor(totalTokens * 0.95), potentialSavingsTokens);
  const potentialSavingsPercent =
    totalTokens > 0 ? round1((potentialSavingsTokens / totalTokens) * 100) : 0;

  // Verdict & exit gate
  const gateRank = opts.strict ? SEVERITY_RANK.low : SEVERITY_RANK[opts.failOn];
  const gateTriggered = findings.some((f) => SEVERITY_RANK[f.severity] >= gateRank);
  let verdict = 'PASS';
  if (score < opts.minScore || gateTriggered) {
    verdict = 'FAIL';
  } else if (findings.length > 0) {
    verdict = 'WARN';
  }

  const topOffenders = [...toolSummaries]
    .sort((a, b) => b.estimatedTokens - a.estimatedTokens)
    .slice(0, 5);

  // Additive non-scoring advisory checks (never alter score, verdict, estimatedTokens, counts, or findings)
  const ssrfMetadataCheck = evaluateToolsAndConfigSsrfAdvisory({
    tools: allToolsForSsrf,
    mcpConfigObj: payload,
  });
  const advisoryChecks = [ssrfMetadataCheck];
  const advisoryWarnings = advisoryChecks.filter((c) => c.status === 'FAIL');
  const advisorySummary = {
    total: advisoryChecks.length,
    passed: advisoryChecks.filter((c) => c.status === 'PASS').length,
    failed: advisoryChecks.filter((c) => c.status === 'FAIL').length,
    skipped: advisoryChecks.filter((c) => c.status === 'SKIP').length,
    warnings: advisoryWarnings.length,
    ssrfStatus: ssrfMetadataCheck.status,
    inspectedCount: ssrfMetadataCheck.evidence.inspectedCount,
    blockedCount: ssrfMetadataCheck.findings.length,
  };

  return {
    tool: 'mcp-token-budget-guard',
    version: VERSION,
    source,
    mode,
    contextWindow: opts.contextWindow,
    serverCount: servers.length,
    toolCount: totalTools,
    estimatedTokens: totalTokens,
    contextPercent,
    potentialSavingsTokens,
    potentialSavingsPercent,
    compressionRisk: {
      flaggedTools: compressionFlaggedTools,
      totalNormativeClauses,
      buriedClauses,
    },
    score,
    verdict,
    status: verdict,
    checksTotal: CHECKS.length,
    checksPassed,
    counts,
    checks: checkResults,
    servers: serverSummaries,
    topOffenders,
    findings,
    advisoryChecks,
    advisorySummary,
    advisoryWarnings,
  };
}

/**
 * Render report as human-readable terminal text.
 */
export function formatReportText(report) {
  const lines = [];
  lines.push(`mcp-token-budget-guard v${report.version}`);
  lines.push(`Source: ${report.source} (mode: ${report.mode})`);
  lines.push(
    `Score: ${report.score}/100  Verdict: ${report.verdict}  Checks: ${report.checksPassed}/${report.checksTotal} passed`
  );
  lines.push(
    `Tokens: ~${report.estimatedTokens.toLocaleString()} / ${report.contextWindow.toLocaleString()} (${report.contextPercent}% of context) | Potential savings: ~${report.potentialSavingsTokens.toLocaleString()} tokens (${report.potentialSavingsPercent}%)`
  );
  lines.push(`Servers: ${report.serverCount} | Tools: ${report.toolCount} | Findings: ${report.counts.total} (high=${report.counts.high}, medium=${report.counts.medium}, low=${report.counts.low})`);
  lines.push('');

  lines.push('Checks:');
  for (const c of report.checks) {
    const tag = c.status === 'PASS' ? '[PASS]' : c.status === 'WARN' ? '[WARN]' : '[FAIL]';
    const pen = c.penalty > 0 ? ` (-${c.penalty})` : '';
    lines.push(`  ${tag} ${c.id}${pen}: ${c.summary}`);
  }

  if (report.topOffenders.length > 0) {
    lines.push('');
    lines.push('Top Token Consumers:');
    for (const t of report.topOffenders) {
      const wasteNote = t.estimatedWasteTokens > 0 ? ` (~${t.estimatedWasteTokens} saveable)` : '';
      lines.push(`  - ${t.server}:${t.name} -> ~${t.estimatedTokens} tokens${wasteNote}`);
    }
  }

  if (report.findings.length > 0) {
    lines.push('');
    lines.push(`Findings (${report.findings.length}):`);
    for (const f of report.findings.slice(0, 25)) {
      lines.push(`  [${f.severity.toUpperCase()}] ${f.checkId} (${f.server}:${f.tool}) - ${f.message}`);
      lines.push(`    Fix: ${f.suggestion}`);
    }
    if (report.findings.length > 25) {
      lines.push(`  ... and ${report.findings.length - 25} more finding(s). Use --json for full output.`);
    }
  }

  const activeAdvisories = Array.isArray(report.advisoryChecks)
    ? report.advisoryChecks.filter((c) => c.status !== 'SKIP')
    : [];
  if (activeAdvisories.length > 0) {
    lines.push('');
    lines.push('Advisory Checks (non-scoring):');
    for (const adv of activeAdvisories) {
      lines.push(`  [${adv.status}] ${adv.id}: ${adv.detail}`);
      for (const f of (adv.findings || []).slice(0, 10)) {
        lines.push(`    - ${f.surface} -> "${f.url}" (${f.category}: ${f.reason})`);
      }
      if ((adv.findings || []).length > 10) {
        lines.push(`    ... and ${adv.findings.length - 10} more target(s). Use --json for full output.`);
      }
      if (adv.remediation) {
        lines.push(`    Fix: ${adv.remediation}`);
      }
    }
  }

  return lines.join('\n');
}

/**
 * Render report as GitHub-flavored Markdown (ideal for PR comments / $GITHUB_STEP_SUMMARY).
 */
export function formatReportMarkdown(report) {
  const lines = [];
  const badge =
    report.verdict === 'PASS' ? 'PASS' : report.verdict === 'WARN' ? 'WARN' : 'FAIL';

  lines.push(`## MCP Token Budget Guard — ${badge} (${report.score}/100)`);
  lines.push('');
  lines.push(`- **Source:** \`${report.source}\` (\`${report.mode}\`)`);
  lines.push(`- **Estimated Tokens:** \`${report.estimatedTokens.toLocaleString()}\` / \`${report.contextWindow.toLocaleString()}\` (**${report.contextPercent}%** of context window)`);
  lines.push(`- **Potential Savings:** \`~${report.potentialSavingsTokens.toLocaleString()}\` tokens (**${report.potentialSavingsPercent}%**)`);
  lines.push(`- **Scope:** ${report.serverCount} server(s), ${report.toolCount} tool(s)`);
  lines.push(`- **Checks Passed:** ${report.checksPassed}/${report.checksTotal}`);
  lines.push(`- **Findings:** ${report.counts.total} (high: ${report.counts.high}, medium: ${report.counts.medium}, low: ${report.counts.low})`);
  lines.push('');

  lines.push('| Check | Status | Penalty | Findings | Summary |');
  lines.push('| :--- | :---: | :---: | :---: | :--- |');
  for (const c of report.checks) {
    const safeSummary = c.summary.replace(/\|/g, '\\|');
    lines.push(`| \`${c.id}\` | **${c.status}** | ${c.penalty > 0 ? `-${c.penalty}` : '0'} | ${c.findingsCount} | ${safeSummary} |`);
  }

  if (report.topOffenders.length > 0) {
    lines.push('');
    lines.push('### Top Token Consumers');
    lines.push('');
    lines.push('| Server | Tool | Est. Tokens | Saveable |');
    lines.push('| :--- | :--- | :---: | :---: |');
    for (const t of report.topOffenders) {
      lines.push(`| \`${t.server}\` | \`${t.name}\` | ${t.estimatedTokens.toLocaleString()} | ${t.estimatedWasteTokens.toLocaleString()} |`);
    }
  }

  if (report.findings.length > 0) {
    lines.push('');
    lines.push('### Key Findings');
    lines.push('');
    for (const f of report.findings.slice(0, 15)) {
      lines.push(`- **[${f.severity.toUpperCase()}] \`${f.checkId}\`** (\`${f.server}:${f.tool}\`): ${f.message} *Fix:* ${f.suggestion}`);
    }
    if (report.findings.length > 15) {
      lines.push(`- *... and ${report.findings.length - 15} more finding(s) in JSON output.*`);
    }
  }

  const mdAdvisories = Array.isArray(report.advisoryChecks)
    ? report.advisoryChecks.filter((c) => c.status !== 'SKIP')
    : [];
  if (mdAdvisories.length > 0) {
    lines.push('');
    lines.push('### Advisory Checks (non-scoring)');
    lines.push('');
    for (const adv of mdAdvisories) {
      const safeDetail = String(adv.detail || '').replace(/\|/g, '\\|');
      lines.push(`- **[${adv.status}] \`${adv.id}\`** (*non-scoring warning*): ${safeDetail}`);
      for (const f of (adv.findings || []).slice(0, 10)) {
        lines.push(`  - \`${f.surface}\` → \`${f.url}\` (\`${f.category}\`: \`${f.reason}\`)`);
      }
      if ((adv.findings || []).length > 10) {
        lines.push(`  - *... and ${adv.findings.length - 10} more target(s) in JSON output.*`);
      }
      if (adv.remediation) {
        lines.push(`  - *Fix:* ${adv.remediation}`);
      }
    }
  }

  lines.push('');
  lines.push('<sub>Audited by [mcp-token-budget-guard](https://github.com/yibai2175-ai/mcp-token-budget-guard) v' + report.version + ' · Interactive calculator: [yibai2175-ai.github.io/tools/mcp-token-budget-calculator](https://yibai2175-ai.github.io/tools/mcp-token-budget-calculator/)</sub>');

  return lines.join('\n');
}

export const DEFAULT_OPTIMIZE_DESCRIPTION_CHARS = 180;

/**
 * Collapse redundant whitespace and trim prose cleanly to <= maxChars.
 * Prefers ending on a complete sentence boundary when >= 40% of maxChars.
 */
function trimProse(raw, maxChars = DEFAULT_OPTIMIZE_DESCRIPTION_CHARS) {
  const collapsed = String(raw || '').replace(/\s+/g, ' ').trim();
  if (collapsed.length <= maxChars) return collapsed;

  const minSentence = Math.max(40, Math.floor(maxChars * 0.4));
  const slice = collapsed.slice(0, maxChars);

  // Look for last sentence terminator (. ! ?) followed by whitespace or end of slice.
  let bestSentenceEnd = -1;
  for (let i = slice.length - 1; i >= minSentence; i--) {
    const ch = slice[i];
    if ((ch === '.' || ch === '!' || ch === '?') && (i === slice.length - 1 || slice[i + 1] === ' ')) {
      bestSentenceEnd = i + 1;
      break;
    }
  }
  if (bestSentenceEnd >= minSentence) {
    return slice.slice(0, bestSentenceEnd).trim();
  }

  // Fallback: cut on a word boundary leaving room for "...".
  const hardLimit = Math.max(4, maxChars - 3);
  const candidate = collapsed.slice(0, hardLimit);
  const lastSpace = candidate.lastIndexOf(' ');
  const cut = lastSpace >= Math.floor(hardLimit * 0.6) ? candidate.slice(0, lastSpace) : candidate;
  return `${cut.replace(/[,;:\s-]+$/, '').trim()}...`;
}

function normalizeIdentifier(value) {
  return String(value || '')
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/[_\-.]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

/**
 * Return a non-mutated optimized copy of a single MCP tool object along with per-tool diff records.
 */
function optimizeSingleTool(tool, maxDescChars) {
  const beforeTokens = estimateTokens(tool);
  const changes = [];
  const beforeDesc = typeof tool.description === 'string' ? tool.description : '';
  let afterDesc = beforeDesc;

  if (typeof tool.description === 'string') {
    const trimmed = trimProse(tool.description, maxDescChars);
    if (trimmed !== tool.description) {
      tool.description = trimmed;
      afterDesc = trimmed;
      changes.push({
        field: 'description',
        action: 'trim',
        detail: `trimmed description ${beforeDesc.length} -> ${trimmed.length} chars`,
      });
    }
  }

  const schemaKey = isPlainObject(tool.inputSchema)
    ? 'inputSchema'
    : isPlainObject(tool.parameters)
      ? 'parameters'
      : null;

  if (schemaKey) {
    const seenDescriptions = new Set();
    let trimmedFieldDescs = 0;
    let dedupedFieldDescs = 0;
    let removedTitles = 0;
    let removedComments = 0;
    let trimmedExamples = 0;
    let trimmedDefaults = 0;

    const visit = (node, propName, isRoot) => {
      if (!isPlainObject(node)) return;

      if (typeof node.$comment === 'string') {
        delete node.$comment;
        removedComments += 1;
      }

      if (!isRoot && propName && typeof node.title === 'string') {
        if (normalizeIdentifier(node.title) === normalizeIdentifier(propName)) {
          delete node.title;
          removedTitles += 1;
        }
      }

      if (typeof node.description === 'string') {
        const cleaned = node.description.replace(/\s+/g, ' ').trim();
        if (!isRoot && cleaned.length >= 60 && seenDescriptions.has(cleaned)) {
          delete node.description;
          dedupedFieldDescs += 1;
        } else {
          if (!isRoot && cleaned.length >= 60) {
            seenDescriptions.add(cleaned);
          }
          const trimmed = trimProse(cleaned, maxDescChars);
          if (trimmed !== node.description) {
            node.description = trimmed;
            trimmedFieldDescs += 1;
          }
        }
      }

      if (!isRoot && node.examples !== undefined) {
        const exText = JSON.stringify(node.examples);
        if ((Array.isArray(node.examples) && node.examples.length > 2) || exText.length > 120) {
          delete node.examples;
          trimmedExamples += 1;
        }
      }

      if (!isRoot && node.default !== undefined && isPlainObject(node.default)) {
        const defText = JSON.stringify(node.default);
        if (defText.length > DEFAULT_OPTIONS.maxDefaultChars) {
          delete node.default;
          trimmedDefaults += 1;
        }
      }

      if (isPlainObject(node.properties)) {
        for (const [key, child] of Object.entries(node.properties)) {
          visit(child, key, false);
        }
      }

      if (isPlainObject(node.items)) {
        visit(node.items, '', false);
      }

      for (const combinator of ['anyOf', 'oneOf', 'allOf']) {
        if (Array.isArray(node[combinator])) {
          for (const branch of node[combinator]) {
            visit(branch, '', false);
          }
        }
      }
    };

    visit(tool[schemaKey], '', true);

    if (trimmedFieldDescs > 0) {
      changes.push({
        field: schemaKey,
        action: 'trim-schema-description',
        detail: `trimmed ${trimmedFieldDescs} schema description(s) to <=${maxDescChars} chars`,
      });
    }
    if (dedupedFieldDescs > 0) {
      changes.push({
        field: schemaKey,
        action: 'dedupe-description',
        detail: `removed ${dedupedFieldDescs} duplicate boilerplate description(s)`,
      });
    }
    if (removedTitles > 0) {
      changes.push({
        field: schemaKey,
        action: 'remove-redundant-title',
        detail: `removed ${removedTitles} redundant title(s) matching property key`,
      });
    }
    if (removedComments > 0) {
      changes.push({
        field: schemaKey,
        action: 'remove-comment',
        detail: `removed ${removedComments} schema $comment field(s)`,
      });
    }
    if (trimmedExamples > 0) {
      changes.push({
        field: schemaKey,
        action: 'remove-verbose-examples',
        detail: `removed ${trimmedExamples} oversized examples block(s)`,
      });
    }
    if (trimmedDefaults > 0) {
      changes.push({
        field: schemaKey,
        action: 'remove-oversized-default',
        detail: `removed ${trimmedDefaults} oversized default object(s)`,
      });
    }
  }

  const afterTokens = estimateTokens(tool);
  const tokensSaved = Math.max(0, beforeTokens - afterTokens);
  const percentReduction = beforeTokens > 0 ? round1((tokensSaved / beforeTokens) * 100) : 0;

  return {
    name: String(tool.name || 'unnamed'),
    beforeTokens,
    afterTokens,
    tokensSaved,
    percentReduction,
    beforeDescriptionPreview: beforeDesc !== afterDesc ? beforeDesc : null,
    afterDescriptionPreview: beforeDesc !== afterDesc ? afterDesc : null,
    changes,
  };
}

/**
 * Produce a non-mutating optimization preview for an MCP tools/list JSON payload (or config with embedded tools).
 */
export function optimizeMcpPayload(payload, userOptions = {}) {
  const maxDescriptionChars =
    Number.isFinite(userOptions.maxDescriptionChars) && userOptions.maxDescriptionChars >= 10
      ? Math.floor(userOptions.maxDescriptionChars)
      : DEFAULT_OPTIMIZE_DESCRIPTION_CHARS;
  const source = userOptions.source || '<input>';

  if (payload === null || payload === undefined || typeof payload !== 'object') {
    throw new Error('Input payload must be a JSON object or array of tools.');
  }

  const beforeTokens = estimateTokens(payload);
  const optimized = structuredClone(payload);
  const toolDiffs = [];

  const optimizeToolArray = (arr, serverName = 'default') => {
    for (const tool of arr) {
      if (!isPlainObject(tool)) continue;
      const diff = optimizeSingleTool(tool, maxDescriptionChars);
      toolDiffs.push({ server: serverName, ...diff });
    }
  };

  if (Array.isArray(optimized)) {
    optimizeToolArray(optimized);
  } else if (Array.isArray(optimized.tools)) {
    optimizeToolArray(optimized.tools, typeof optimized.server === 'string' ? optimized.server : 'default');
  } else if (isPlainObject(optimized.result) && Array.isArray(optimized.result.tools)) {
    optimizeToolArray(optimized.result.tools, 'default');
  } else if (isPlainObject(optimized.mcpServers)) {
    for (const [serverName, cfg] of Object.entries(optimized.mcpServers)) {
      if (isPlainObject(cfg) && Array.isArray(cfg.tools)) {
        optimizeToolArray(cfg.tools, serverName);
      } else if (isPlainObject(cfg) && isPlainObject(cfg.result) && Array.isArray(cfg.result.tools)) {
        optimizeToolArray(cfg.result.tools, serverName);
      }
    }
  } else if (Array.isArray(optimized.servers)) {
    for (const entry of optimized.servers) {
      if (!isPlainObject(entry)) continue;
      const serverName = String(entry.name || entry.id || 'unnamed');
      if (Array.isArray(entry.tools)) {
        optimizeToolArray(entry.tools, serverName);
      } else if (isPlainObject(entry.result) && Array.isArray(entry.result.tools)) {
        optimizeToolArray(entry.result.tools, serverName);
      }
    }
  } else {
    throw new Error('Unrecognized MCP payload. Expected tools/list JSON, tool array, or .mcp.json config.');
  }

  const afterTokens = estimateTokens(optimized);
  const tokensSaved = Math.max(0, beforeTokens - afterTokens);
  const percentReduction = beforeTokens > 0 ? round1((tokensSaved / beforeTokens) * 100) : 0;
  const changesCount = toolDiffs.reduce((sum, t) => sum + t.changes.length, 0);

  return {
    tool: 'mcp-token-budget-guard',
    version: VERSION,
    mode: 'optimize-preview',
    source,
    maxDescriptionChars,
    toolCount: toolDiffs.length,
    beforeTokens,
    afterTokens,
    tokensSaved,
    percentReduction,
    changesCount,
    tools: toolDiffs,
    optimized,
  };
}

/**
 * Render an actionable before/after token savings diff and valid optimized JSON preview.
 */
export function formatOptimizePreviewText(preview) {
  const lines = [];
  lines.push(`mcp-token-budget-guard v${preview.version} --optimize-preview`);
  lines.push(`Source: ${preview.source} (read-only preview; input file NOT modified)`);
  lines.push(`Tools: ${preview.toolCount} | Description cap: ${preview.maxDescriptionChars} chars | Optimizations: ${preview.changesCount}`);
  lines.push(
    `Tokens: ${preview.beforeTokens.toLocaleString()} -> ${preview.afterTokens.toLocaleString()} (saved ${preview.tokensSaved.toLocaleString()} tokens, -${preview.percentReduction}%)`,
  );
  lines.push('');

  const changedTools = preview.tools.filter((t) => t.changes.length > 0);
  if (changedTools.length === 0) {
    lines.push('No optimizations needed; payload is already compact.');
  } else {
    lines.push('Before / After Diff:');
    for (const t of changedTools) {
      lines.push(`  * ${t.server}:${t.name}: ${t.beforeTokens} -> ${t.afterTokens} tokens (saved ${t.tokensSaved}, -${t.percentReduction}%)`);
      for (const ch of t.changes) {
        lines.push(`      - ${ch.detail}`);
      }
      if (t.beforeDescriptionPreview && t.afterDescriptionPreview) {
        const beforeClip = t.beforeDescriptionPreview.length > 100
          ? `${t.beforeDescriptionPreview.slice(0, 97)}...`
          : t.beforeDescriptionPreview;
        lines.push(`      - before: "${beforeClip}"`);
        lines.push(`      + after:  "${t.afterDescriptionPreview}"`);
      }
    }
  }

  lines.push('');
  lines.push('Optimized JSON Preview:');
  lines.push(JSON.stringify(preview.optimized, null, 2));

  return lines.join('\n');
}

