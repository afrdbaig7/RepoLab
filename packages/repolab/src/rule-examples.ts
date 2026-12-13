import { diffPreparedSnapshots } from './analyze.js';
import type { GitSnapshotData } from './git.js';
import type { RuleDefinition, RuleSet } from './types.js';

export interface RuleExampleOutcome {
  ruleId: string;
  exampleName: string;
  expectedAllowed: boolean;
  actualAllowed: boolean;
  passed: boolean;
  status: 'passed' | 'too_broad' | 'too_narrow' | 'inadequate_evidence' | 'unchecked';
  detail: string;
  matchedImports: Array<{ file: string; line: number; target: string }>;
}

export interface RuleTestReport {
  totalExamples: number;
  passedCount: number;
  failedCount: number;
  uncheckedCount: number;
  outcomes: RuleExampleOutcome[];
  proposedRuleDelta?: Array<{
    ruleId: string;
    exampleName: string;
    baseAllowed: boolean;
    headSimulatedAllowed: boolean;
  }>;
}

function buildMiniSnapshot(
  commitId: string,
  files: Record<string, string>,
): GitSnapshotData {
  const sourceFiles = Object.entries(files)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([p, content]) => ({ path: p.replace(/\\/g, '/'), content }));
  return {
    commitId,
    refName: commitId,
    repositoryName: 'rule-example',
    originUrl: null,
    sourceFiles,
    configFiles: new Map(),
    excluded: [],
    extraNotes: [],
  };
}

function evaluateSingleRuleExample(
  rule: RuleDefinition,
  exampleName: string,
  expectedAllowed: boolean,
  files: Record<string, string>,
  unchecked?: boolean,
): RuleExampleOutcome {
  if (unchecked || Object.keys(files).length === 0) {
    return {
      ruleId: rule.id,
      exampleName,
      expectedAllowed,
      actualAllowed: expectedAllowed,
      passed: false,
      status: 'unchecked',
      detail: 'Fixture marked unchecked or contains zero files.',
      matchedImports: [],
    };
  }

  // Empty base snapshot vs example head snapshot runs the exact Rust + TS evaluator!
  const emptyBase = buildMiniSnapshot('rule-base', {});
  const headEx = buildMiniSnapshot('rule-head', files);
  const diff = diffPreparedSnapshots(null, emptyBase, headEx, emptyBase, {
    enforce: false,
  });

  // Override rule evaluation cleanly by checking diffPreparedSnapshots with single-rule snapshot config
  emptyBase.configFiles.set(
    '.repolab/rules.json',
    JSON.stringify({ version: '1', rules: [rule] }),
  );
  const ruleDiff = diffPreparedSnapshots(null, emptyBase, headEx, emptyBase, {
    enforce: true,
  });

  if (
    headEx.sourceFiles.length > 0 &&
    (ruleDiff.head.stats.partialParseCount > 0 || ruleDiff.head.stats.unresolvedCount > 0) &&
    ruleDiff.findings.filter((f) => f.ruleId === rule.id && f.status !== 'resolved').length === 0 &&
    diff.completeness !== 'complete'
  ) {
    return {
      ruleId: rule.id,
      exampleName,
      expectedAllowed,
      actualAllowed: true,
      passed: false,
      status: 'inadequate_evidence',
      detail: `Incomplete parse/resolution prevented verifying example '${exampleName}'.`,
      matchedImports: [],
    };
  }

  const triggered = ruleDiff.findings.filter(
    (f) => f.ruleId === rule.id && f.status !== 'resolved' && f.disposition !== 'ignored',
  );
  const actualAllowed = triggered.length === 0;
  const matchedImports = triggered.flatMap((f) =>
    f.sourceRefs.map((sr) => ({
      file: sr.file,
      line: sr.span?.startLine ?? 1,
      target: f.shortWhy,
    })),
  );

  let status: RuleExampleOutcome['status'] = 'passed';
  let detail = `Rule '${rule.id}' matched expectation (${expectedAllowed ? 'allowed' : 'forbidden'}).`;
  if (expectedAllowed && !actualAllowed) {
    status = 'too_broad';
    detail = `Rule '${rule.id}' flagged an allowed example (rule is too broad).`;
  } else if (!expectedAllowed && actualAllowed) {
    status = 'too_narrow';
    detail = `Rule '${rule.id}' allowed a forbidden example (rule is too narrow).`;
  }

  return {
    ruleId: rule.id,
    exampleName,
    expectedAllowed,
    actualAllowed,
    passed: status === 'passed',
    status,
    detail,
    matchedImports,
  };
}

export function evaluateRuleExamples(
  trustedRuleSet: RuleSet,
  proposedHeadRuleSet?: RuleSet,
): RuleTestReport {
  const outcomes: RuleExampleOutcome[] = [];
  for (const rule of trustedRuleSet.rules) {
    for (const ex of rule.examples ?? []) {
      outcomes.push(
        evaluateSingleRuleExample(rule, ex.name, ex.allowed, ex.files, ex.unchecked),
      );
    }
  }

  const proposedRuleDelta: NonNullable<RuleTestReport['proposedRuleDelta']> = [];
  if (proposedHeadRuleSet) {
    const headRulesById = new Map(proposedHeadRuleSet.rules.map((r) => [r.id, r]));
    for (const baseRule of trustedRuleSet.rules) {
      const headRule = headRulesById.get(baseRule.id);
      if (!headRule) continue;
      for (const ex of baseRule.examples ?? []) {
        const baseOut = outcomes.find(
          (o) => o.ruleId === baseRule.id && o.exampleName === ex.name,
        );
        const headOut = evaluateSingleRuleExample(
          headRule,
          ex.name,
          ex.allowed,
          ex.files,
          ex.unchecked,
        );
        if (baseOut && baseOut.actualAllowed !== headOut.actualAllowed) {
          proposedRuleDelta.push({
            ruleId: baseRule.id,
            exampleName: ex.name,
            baseAllowed: baseOut.actualAllowed,
            headSimulatedAllowed: headOut.actualAllowed,
          });
        }
      }
    }
  }

  return {
    totalExamples: outcomes.length,
    passedCount: outcomes.filter((o) => o.passed).length,
    failedCount: outcomes.filter((o) => !o.passed && o.status !== 'unchecked').length,
    uncheckedCount: outcomes.filter((o) => o.status === 'unchecked').length,
    outcomes,
    ...(proposedRuleDelta.length > 0 ? { proposedRuleDelta } : {}),
  };
}
