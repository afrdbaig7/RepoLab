import { createHash } from 'node:crypto';
import { readFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import { parse as parseYaml } from 'yaml';
import type {
  BaselineEntry,
  BaselineFile,
  IgnoreEntry,
  IgnoreFile,
  ProposedPolicyChange,
  RuleDefinition,
  RuleSet,
  Severity,
} from './types.js';

export const DEFAULT_RULE_SET: RuleSet = {
  version: '1',
  rules: [
    {
      id: 'no-new-cycles',
      type: 'no_new_cycles',
      severity: 'blocking',
      includeTypeOnly: false,
      reason: 'New dependency cycle introduced.',
      description: 'Disallow introducing new or expanded circular dependencies across resolved modules.',
    },
  ],
};

function parseSeverity(val: unknown, id: string): Severity {
  if (val === undefined || val === null) return 'blocking';
  if (val === 'blocking' || val === 'advisory') return val;
  throw new Error(`Rule '${id}' has invalid severity '${String(val)}'; expected 'blocking' or 'advisory'.`);
}

export function validateRuleSet(raw: unknown, sourceLabel: string): RuleSet {
  if (!raw || typeof raw !== 'object') {
    throw new Error(`Invalid rules config in ${sourceLabel}: expected a JSON object.`);
  }
  const obj = raw as Record<string, unknown>;
  const version = typeof obj.version === 'string' ? obj.version : '1';
  if (!Array.isArray(obj.rules)) {
    throw new Error(`Invalid rules config in ${sourceLabel}: expected 'rules' array.`);
  }

  const rules: RuleDefinition[] = [];
  for (let i = 0; i < obj.rules.length; i++) {
    const r = obj.rules[i] as Record<string, unknown>;
    if (!r || typeof r !== 'object') {
      throw new Error(`Invalid rule at index ${i} in ${sourceLabel}.`);
    }
    const id = typeof r.id === 'string' && r.id.trim() ? r.id.trim() : `rule-${i + 1}`;
    const type = r.type;
    const severity = parseSeverity(r.severity, id);

    const adr =
      r.adr && typeof r.adr === 'object'
        ? (r.adr as RuleDefinition['adr'])
        : undefined;
    const examples = Array.isArray(r.examples)
      ? (r.examples as RuleDefinition['examples'])
      : undefined;

    if (type === 'forbid_import') {
      if (!Array.isArray(r.from) || !Array.isArray(r.to)) {
        throw new Error(`Rule '${id}' (forbid_import) must define 'from' and 'to' string arrays.`);
      }
      rules.push({
        id,
        type: 'forbid_import',
        from: r.from.map(String),
        to: r.to.map(String),
        severity,
        includeTypeOnly: Boolean(r.includeTypeOnly),
        reason: typeof r.reason === 'string' ? r.reason : undefined,
        description: typeof r.description === 'string' ? r.description : undefined,
        ...(adr ? { adr } : {}),
        ...(examples ? { examples } : {}),
      });
    } else if (type === 'no_new_cycles') {
      rules.push({
        id,
        type: 'no_new_cycles',
        severity,
        includeTypeOnly: Boolean(r.includeTypeOnly),
        reason: typeof r.reason === 'string' ? r.reason : undefined,
        description: typeof r.description === 'string' ? r.description : undefined,
        ...(adr ? { adr } : {}),
        ...(examples ? { examples } : {}),
      });
    } else {
      throw new Error(`Unsupported rule type '${String(type)}' in rule '${id}'.`);
    }
  }

  return { version, rules };
}

export function validateBaselineFile(raw: unknown, sourceLabel: string): BaselineFile {
  if (!raw || typeof raw !== 'object') {
    throw new Error(`Invalid baseline file in ${sourceLabel}: expected JSON object.`);
  }
  const obj = raw as Record<string, unknown>;
  if (typeof obj.version !== 'string') {
    throw new Error(`Invalid baseline file in ${sourceLabel}: missing 'version'.`);
  }
  if (!Array.isArray(obj.entries)) {
    throw new Error(`Invalid baseline file in ${sourceLabel}: missing 'entries' array.`);
  }
  const entries: BaselineEntry[] = obj.entries.map((item, idx) => {
    const e = item as Record<string, unknown>;
    if (!e || typeof e.fingerprint !== 'string' || typeof e.ruleId !== 'string') {
      throw new Error(`Invalid baseline entry at index ${idx} in ${sourceLabel}.`);
    }
    return {
      fingerprint: e.fingerprint,
      ruleId: e.ruleId,
      ruleType: typeof e.ruleType === 'string' ? e.ruleType : 'forbid_import',
      from: typeof e.from === 'string' ? e.from : null,
      to: typeof e.to === 'string' ? e.to : null,
      cycleMembers: Array.isArray(e.cycleMembers) ? e.cycleMembers.map(String) : [],
      note: typeof e.note === 'string' ? e.note : null,
    };
  });

  return {
    version: obj.version,
    analyzerVersion: typeof obj.analyzerVersion === 'string' ? obj.analyzerVersion : '0.1.0',
    policyFingerprint: typeof obj.policyFingerprint === 'string' ? obj.policyFingerprint : '',
    baselineRevision: typeof obj.baselineRevision === 'string' ? obj.baselineRevision : 'unknown',
    generatedAt: typeof obj.generatedAt === 'string' ? obj.generatedAt : '',
    entries,
  };
}

export function validateIgnoreFile(raw: unknown, sourceLabel: string): IgnoreFile {
  if (!raw || typeof raw !== 'object') {
    throw new Error(`Invalid ignore file in ${sourceLabel}: expected YAML object.`);
  }
  const obj = raw as Record<string, unknown>;
  const version = obj.version !== undefined ? String(obj.version) : '1';
  if (version !== '1') {
    throw new Error(`Unsupported ignore file version '${version}' in ${sourceLabel}.`);
  }
  if (!Array.isArray(obj.ignores)) {
    throw new Error(`Invalid ignore file in ${sourceLabel}: expected 'ignores' list.`);
  }

  const ignores: IgnoreEntry[] = obj.ignores.map((item, idx) => {
    const e = item as Record<string, unknown>;
    if (!e || typeof e !== 'object') {
      throw new Error(`Invalid ignore entry at index ${idx} in ${sourceLabel}.`);
    }
    const id = typeof e.id === 'string' && e.id.trim() ? e.id.trim() : `ignore-${idx + 1}`;
    const ruleId = typeof e.ruleId === 'string' && e.ruleId.trim() ? e.ruleId.trim() : '';
    if (!ruleId) {
      throw new Error(`Ignore entry '${id}' in ${sourceLabel} is missing 'ruleId'.`);
    }
    const reason = typeof e.reason === 'string' && e.reason.trim() ? e.reason.trim() : '';
    if (!reason) {
      throw new Error(`Ignore entry '${id}' in ${sourceLabel} must specify a 'reason'.`);
    }
    let expires: string | null = null;
    if (e.expires !== undefined && e.expires !== null) {
      const expStr = String(e.expires).trim();
      if (!/^\d{4}-\d{2}-\d{2}/.test(expStr)) {
        throw new Error(`Ignore entry '${id}' has invalid 'expires' date '${expStr}' (use YYYY-MM-DD).`);
      }
      expires = expStr;
    }
    return {
      id,
      ruleId,
      from: typeof e.from === 'string' ? e.from : null,
      to: typeof e.to === 'string' ? e.to : null,
      reason,
      expires,
    };
  });

  return { version, ignores };
}

export function parseIgnoreYaml(yamlText: string, sourceLabel: string): IgnoreFile {
  const parsed = parseYaml(yamlText);
  return validateIgnoreFile(parsed, sourceLabel);
}

export function computePolicyFingerprint(ruleSet: RuleSet, ignores: IgnoreFile | null): string {
  const h = createHash('sha256');
  h.update(JSON.stringify(ruleSet));
  h.update('\0');
  h.update(ignores ? JSON.stringify(ignores) : '');
  return h.digest('hex');
}

export function detectProposedPolicyChanges(
  trustedConfigs: Map<string, string>,
  headConfigs: Map<string, string>,
): ProposedPolicyChange[] {
  const policyFiles = [
    '.repolab/rules.json',
    'repolab.rules.json',
    '.repolab/baseline.json',
    '.repolab/ignore.yml',
    '.repolab/ignore.yaml',
  ];

  const changes: ProposedPolicyChange[] = [];
  for (const file of policyFiles) {
    const trusted = trustedConfigs.get(file);
    const head = headConfigs.get(file);
    if (trusted === undefined && head === undefined) continue;
    if (trusted === undefined && head !== undefined) {
      changes.push({
        file,
        changeType: 'added',
        summary: `PR adds ${file}; ignored during trusted-base enforcement.`,
      });
    } else if (trusted !== undefined && head === undefined) {
      changes.push({
        file,
        changeType: 'removed',
        summary: `PR removes ${file}; trusted base policy remains enforced.`,
      });
    } else if (trusted !== head) {
      changes.push({
        file,
        changeType: 'modified',
        summary: `PR modifies ${file}; trusted base policy remains enforced for this check.`,
      });
    }
  }
  return changes;
}

export function loadRuleSet(repoPath: string, explicitRulesPath?: string): RuleSet {
  if (explicitRulesPath) {
    const abs = path.resolve(explicitRulesPath);
    if (!existsSync(abs)) {
      throw new Error(`Rules file not found: ${abs}`);
    }
    const parsed = JSON.parse(readFileSync(abs, 'utf8'));
    return validateRuleSet(parsed, abs);
  }

  const candidates = [
    path.join(repoPath, '.repolab', 'rules.json'),
    path.join(repoPath, 'repolab.rules.json'),
  ];
  for (const candidate of candidates) {
    if (existsSync(candidate)) {
      const parsed = JSON.parse(readFileSync(candidate, 'utf8'));
      return validateRuleSet(parsed, candidate);
    }
  }

  return DEFAULT_RULE_SET;
}

export function loadBaselineFromDisk(explicitPath: string): BaselineFile {
  const abs = path.resolve(explicitPath);
  if (!existsSync(abs)) {
    throw new Error(`Baseline file not found: ${abs}`);
  }
  return validateBaselineFile(JSON.parse(readFileSync(abs, 'utf8')), abs);
}

export function loadIgnoreFromDisk(explicitPath: string): IgnoreFile {
  const abs = path.resolve(explicitPath);
  if (!existsSync(abs)) {
    throw new Error(`Ignore file not found: ${abs}`);
  }
  return parseIgnoreYaml(readFileSync(abs, 'utf8'), abs);
}
