/** The Studio example and the opt-in local browser use this same runner. */
export type Step =
  | { action: 'click'; selector: string }
  | { action: 'fill' | 'expect' | 'value'; selector: string; value: string }
  | { action: 'reload' | 'deploy' };
export type Journey = { name: string; steps: Step[] };
export type Version = 'before' | 'after' | 'fixed';
export type Trial = {
  start: Version;
  destination: Version;
  passed: boolean;
  completed: number;
  failed?: number;
  reason?: string;
  signature?: string;
};
export interface Driver {
  perform(step: Step, version: Version): Promise<void>;
  close(): Promise<void>;
}
export type OpenDriver = (start: Version) => Promise<Driver>;
export type Mode = 'Handoff' | 'Rescue' | 'Proof';
export interface Evidence {
  schema: 'repolab.replay/1';
  mode: Mode;
  name: string;
  journey: Journey;
  trials: { label: string; outcome: Trial; journey: Journey }[];
  reduced?: Journey;
  attempts?: number;
  summary: string;
}

export function readJourney(input: unknown): Journey {
  const data = input as Journey;
  if (
    !data ||
    typeof data.name !== 'string' ||
    !data.name.trim() ||
    data.name.length > 120 ||
    !Array.isArray(data.steps) ||
    !data.steps.length ||
    data.steps.length > 40
  )
    throw Error('Supply a named journey with 1–40 steps.');
  const steps = data.steps.map((step, i): Step => {
    const bad = () => new Error('Invalid action, selector or value at step ' + (i + 1));
    if (!step || typeof step !== 'object') throw bad();
    const { action } = step;
    if (action === 'deploy' || action === 'reload') return { action };
    if (
      !('selector' in step) ||
      typeof step.selector !== 'string' ||
      !step.selector.trim() ||
      step.selector.length > 300
    )
      throw bad();
    const selector = step.selector;
    if (action === 'click') return { action, selector };
    if (
      !['expect', 'value', 'fill'].includes(action) ||
      typeof step.value !== 'string' ||
      step.value.length > 2000
    )
      throw bad();
    return { action, selector, value: step.value };
  });
  return { name: data.name, steps };
}
export function describe(step: Step) {
  return [
    step.action,
    'selector' in step ? step.selector : '',
    'value' in step ? JSON.stringify(step.value) : '',
  ]
    .filter(Boolean)
    .join(' ');
}
export class StepFailure extends Error {
  constructor(
    public kind: string,
    message: string,
  ) {
    super(message);
  }
}
export async function trial(
  open: OpenDriver,
  journey: Journey,
  start: Version = 'before',
  destination: Version = 'after',
): Promise<Trial> {
  const driver = await open(start);
  let version = start;
  const result = { start, destination };
  try {
    for (const [index, step] of journey.steps.entries()) {
      if (step.action === 'deploy') version = version === start ? destination : start;
      try {
        await driver.perform(step, version);
      } catch (error) {
        // Infrastructure failures must not count as reproduced bugs.
        if (!(error instanceof StepFailure)) throw error;
        return {
          ...result,
          passed: false,
          completed: index,
          failed: index + 1,
          reason: error.message.slice(0, 220),
          signature: JSON.stringify([error.kind, version, step]),
        };
      }
    }
    return { ...result, passed: true, completed: journey.steps.length };
  } finally {
    await driver.close();
  }
}
export async function investigate(
  mode: Mode,
  input: Journey,
  open: OpenDriver,
  options: { rollback?: boolean; fixed?: boolean; cut?: number; progress?: (text: string) => void } = {},
): Promise<Evidence> {
  const journey = readJourney(input);
  if (!journey.steps.some((s) => s.action === 'expect' || s.action === 'value'))
    throw Error('Add an expect or value assertion that checks the outcome.');
  const report: Evidence = {
    schema: 'repolab.replay/1',
    mode,
    name: journey.name,
    journey,
    trials: [],
    summary: '',
  };
  const record = async (label: string, j: Journey, start: Version = 'before', end: Version = 'after') => {
    options.progress?.(label);
    const outcome = await trial(open, j, start, end);
    report.trials.push({ label, outcome, journey: j });
    return outcome;
  };
  if (mode === 'Handoff') {
    const steps = journey.steps.filter((s) => s.action !== 'deploy');
    if (steps.length < 2 || steps.length >= 40) throw Error('Use 2–39 actions to test a deployment.');
    const flow = { ...journey, steps };
    const [a, b]: [Version, Version] = options.rollback ? ['after', 'before'] : ['before', 'after'];
    const old = await record('Before only', flow, 'before');
    const next = await record('After only', flow, 'after');
    if (
      options.cut !== undefined &&
      (!Number.isInteger(options.cut) || options.cut < 1 || options.cut >= steps.length)
    )
      throw Error('Choose a deployment between two steps.');
    let failures = 0;
    for (let i = 1; i < steps.length; i++) {
      if (options.cut !== undefined && options.cut !== i) continue;
      const crossing = {
        ...journey,
        steps: [...steps.slice(0, i), { action: 'deploy' } as const, ...steps.slice(i)],
      };
      const result = await record(
        (options.rollback ? 'Rollback' : 'Deploy') + ' after step ' + i,
        crossing,
        a,
        b,
      );
      if (!result.passed) failures++;
    }
    report.summary =
      (!old.passed || !next.passed
        ? 'A baseline failed. Transition attribution is inconclusive. '
        : 'Both baselines passed. ') +
      failures +
      ' of ' +
      (report.trials.length - 2) +
      ' transitions failed.';
    return report;
  }
  const first = await record('Original', journey);
  if (mode === 'Proof') {
    const deploy = journey.steps.some((s) => s.action === 'deploy');
    if (deploy && !options.fixed) throw Error('For a deployment proof provide --fixed with a third build.');
    const confirm = await record('Repeat original', journey);
    const target = options.fixed ? 'fixed' : 'after';
    const patched = await record('Candidate', journey, deploy ? 'before' : target, target);
    const repeat = await record('Repeat candidate', journey, deploy ? 'before' : target, target);
    report.summary = first.passed
      ? 'Inconclusive. The original passed.'
      : first.signature !== confirm.signature
        ? 'Inconclusive. The original failure was inconsistent.'
        : !patched.passed || !repeat.passed
          ? 'Candidate failed. Fix unverified.'
          : 'Fix verified for this journey. Same original failure twice, two passing candidate runs.';
    return report;
  }
  if (first.passed) {
    report.summary = 'No failure reproduced. Check the assertions.';
    return report;
  }
  const confirmed = await record('Confirm failure', journey);
  if (confirmed.signature !== first.signature) {
    report.summary = 'Inconsistent failure. No reliable reduction.';
    return report;
  }
  const baseline = (steps: Step[]): Journey => ({
    ...journey,
    steps: steps.filter((s) => s.action !== 'deploy'),
  });
  const transition = journey.steps.some((s) => s.action === 'deploy');
  const requiresBaseline = transition && (await record('Without deployment', baseline(journey.steps))).passed;
  // Only remove steps before the exact failing occurrence. Retain every step
  // afterwards so that a fix still has to satisfy the remaining assertions.
  let current = journey.steps.slice(),
    limit = first.completed,
    chunk = Math.ceil(limit / 2),
    attempts = 0;
  while (chunk > 0 && attempts < 64) {
    let i = 0;
    while (i + chunk <= limit && attempts < 64) {
      const candidate = [...current.slice(0, i), ...current.slice(i + chunk)];
      if (!candidate.some((s) => s.action === 'expect' || s.action === 'value')) {
        i++;
        continue;
      }
      options.progress?.('Checking reduction ' + ++attempts);
      const t = await trial(open, { ...journey, steps: candidate });
      if (
        t.signature === first.signature &&
        t.completed === limit - chunk &&
        (!requiresBaseline ||
          (candidate.some((s) => s.action === 'deploy') && (await trial(open, baseline(candidate))).passed))
      ) {
        current = candidate;
        limit -= chunk;
        i = 0;
      } else i++;
    }
    chunk = Math.floor(chunk / 2);
  }
  const reduced = { ...journey, steps: current };
  const last = await record('Verify reduced journey', reduced);
  report.attempts = attempts;
  if (
    last.signature === first.signature &&
    last.completed === limit &&
    (!requiresBaseline || (await record('Reduced without deployment', baseline(current))).passed)
  ) {
    report.reduced = reduced;
    report.summary =
      journey.steps.length +
      ' → ' +
      current.length +
      ' steps. Same failure reproduced.' +
      (attempts >= 64 ? ' Reduction limit reached.' : '');
  } else report.summary = 'Reduction was unstable. Use the original.';
  return report;
}
