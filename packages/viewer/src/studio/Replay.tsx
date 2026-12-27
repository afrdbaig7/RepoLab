import { useEffect, useRef, useState } from 'react';
import { Download, Play, CheckCircle, XCircle } from 'lucide-react';
import {
  StepFailure,
  describe,
  readJourney,
  investigate,
  type Evidence,
  type Mode,
  type OpenDriver,
  type Journey,
  type Step,
} from '../../../repolab/src/journeys';
import { save } from './api';

export function sample(mode: Mode): Journey {
  const transition = mode === 'Handoff';
  return {
    name: transition ? 'Checkout across a release' : 'Lost cents at checkout',
    steps: [
      { action: 'click', selector: '#details' },
      { action: 'fill', selector: '#note', value: 'Gift' },
      { action: 'fill', selector: '#total', value: transition ? '12' : '1.239' },
      { action: 'click', selector: '#pay' },
      { action: 'expect', selector: '#receipt', value: transition ? 'Paid 1200 cents' : 'Paid 124 cents' },
    ],
  };
}
// A deterministic checkout fixture. Only trusted, built-in behavior runs here.
// Real builds use the CLI driver, with the same action and assertion contract.
const checkout: OpenDriver = async (start) => {
  let total = '',
    note = '',
    receipt = '',
    client = start;
  return {
    async perform(step, version) {
      if (step.action === 'deploy') return;
      if (step.action === 'reload') {
        client = version;
        total = note = receipt = '';
        return;
      }
      if (!('selector' in step)) throw Error('Missing selector.');
      if (step.action === 'fill' && step.selector === '#total') {
        total = step.value;
        return;
      }
      if (step.action === 'fill' && step.selector === '#note') {
        note = step.value;
        return;
      }
      if (step.action === 'click' && step.selector === '#details') return;
      if (step.action === 'click' && step.selector === '#pay') {
        const cents = (version === 'before' ? Math.floor : Math.round)(Number(total) * 100);
        receipt =
          client !== version && version !== 'fixed'
            ? 'Checkout version expired'
            : !total
              ? 'Enter an amount'
              : 'Paid ' + cents + ' cents';
        return;
      }
      if (step.action === 'expect' || step.action === 'value') {
        const actual =
          step.selector === '#receipt'
            ? receipt
            : step.selector === '#note'
              ? note
              : step.selector === '#total'
                ? total
                : undefined;
        if (actual !== undefined) {
          if (actual !== step.value)
            throw new StepFailure(
              'mismatch:' + actual,
              'Expected “' + step.value + '”, received “' + (actual || 'empty') + '”.',
            );
          return;
        }
      }
      throw Error('This step requires your own app. Download the journey and use the CLI.');
    },
    async close() {},
  };
};
function readEvidence(data: unknown): Evidence {
  const r = data as Evidence;
  if (
    r?.schema !== 'repolab.replay/1' ||
    !['Proof', 'Rescue', 'Handoff'].includes(r.mode) ||
    typeof r.summary !== 'string' ||
    !Array.isArray(r.trials) ||
    !r.trials.length ||
    r.trials.length > 42
  )
    throw Error('Invalid replay evidence.');
  const journey = readJourney(r.journey);
  const trials = r.trials.map((t) => {
    const result = t.outcome;
    if (
      typeof t.label !== 'string' ||
      typeof result?.passed !== 'boolean' ||
      !Number.isInteger(result.completed) ||
      (result.failed !== undefined && !Number.isInteger(result.failed)) ||
      (result.reason !== undefined && typeof result.reason !== 'string')
    )
      throw Error('Invalid trial.');
    return { label: t.label, journey: readJourney(t.journey), outcome: result };
  });
  return {
    ...r,
    name: journey.name,
    journey,
    trials,
    reduced: r.reduced ? readJourney(r.reduced) : undefined,
  };
}
const urls = ' --before http://127.0.0.1:3000';
function cli(mode: Mode, j: Journey, reverse: boolean, cut: string) {
  const deploy = j.steps.some((s) => s.action === 'deploy');
  return (
    'repolab ' +
    mode.toLowerCase() +
    ' journey.json' +
    urls +
    (mode !== 'Rescue' || deploy ? ' --after http://127.0.0.1:3001' : '') +
    (mode === 'Proof' && deploy ? ' --fixed http://127.0.0.1:3002' : '') +
    (mode === 'Handoff' && reverse ? ' --rollback' : '') +
    (mode === 'Handoff' && cut ? ' --cut ' + cut : '') +
    ' --out ' +
    mode.toLowerCase() +
    '.json'
  );
}
export function Replay({
  mode,
  initial,
  transfer,
  trace,
}: {
  mode: Mode;
  initial?: { flow: Journey; external: boolean };
  transfer: (m: Mode, flow: Journey, external: boolean) => void;
  trace: (text: string) => void;
}) {
  const [flow, set] = useState(initial?.flow ?? sample(mode));
  const [report, show] = useState<Evidence>();
  const result = useRef<HTMLElement>(null);
  useEffect(() => {
    if (report) result.current?.scrollIntoView({ block: 'nearest' });
  }, [report]);
  const [external, imported] = useState(initial?.external ?? false);
  const [reverse, rollback] = useState(false);
  const [cut, switchAt] = useState('');
  const [error, warn] = useState('');
  const [running, busy] = useState(false);
  const crossing = flow.steps.some((s) => s.action === 'deploy');
  const script = cli(mode, flow, reverse, cut);
  function reset() {
    show(undefined);
    warn('');
  }
  function change(j: Journey) {
    set(j);
    reset();
    switchAt('');
  }
  function update(index: number, s: Step) {
    change({ ...flow, steps: flow.steps.map((v, i) => (i === index ? s : v)) });
  }
  async function load(file: File) {
    reset();
    try {
      if (file.size > 5_000_000) throw Error('Choose a JSON file under 5 MB.');
      const raw = JSON.parse(await file.text());
      if (raw.schema) {
        const evidence = readEvidence(raw);
        if (evidence.mode !== mode)
          throw Error(
            'Open this report in ' + (evidence.mode === 'Proof' ? 'Proof of Fix' : evidence.mode) + '.',
          );
        change(evidence.journey);
        show(evidence);
      } else change(readJourney(raw));
      imported(true);
    } catch (e) {
      warn((e as Error).message);
    }
  }
  async function run() {
    busy(true);
    reset();
    try {
      show(
        await investigate(mode, flow, checkout, {
          fixed: mode === 'Proof' && crossing,
          rollback: reverse,
          cut: cut ? Number(cut) : undefined,
        }),
      );
    } catch (e) {
      warn((e as Error).message);
    } finally {
      busy(false);
    }
  }
  const json = (name: string, obj: unknown) => save(name + '.json', JSON.stringify(obj, null, 2));
  const reduction = report?.reduced;
  const failing = report?.trials.slice(2).find((t) => !t.outcome.passed && t.outcome.start === 'before');
  const broken = report?.trials.find((t) => !t.outcome.passed);
  const step = broken?.journey.steps[broken.outcome.completed];
  const term =
    external && step && 'selector' in step ? step.selector.replace(/^[#.]/, '').slice(0, 120) : 'receipt';
  return (
    <>
      <section className="bench-block">
        <div className="row">
          <button
            aria-pressed={!external}
            onClick={() => {
              change(sample(mode));
              imported(false);
              rollback(false);
            }}
          >
            Checkout example
          </button>
          <button
            aria-pressed={external}
            onClick={() => {
              change({ name: 'My journey', steps: [{ action: 'expect', selector: 'h1', value: '' }] });
              imported(true);
            }}
          >
            My application
          </button>
        </div>
        {external ? (
          <p>
            Run against trusted local test builds with disposable data. Load the resulting evidence here. Each
            run uses a fresh browser context but does not reset your backend.
          </p>
        ) : (
          <p>
            Built-in checkout simulation · separate from your source.{' '}
            {mode === 'Handoff'
              ? 'The two releases use different checkout formats.'
              : 'The earlier checkout rounds fractional cents down.'}
          </p>
        )}
        <label>
          Import a journey or {mode === 'Proof' ? 'proof' : mode.toLowerCase()} report
          <input
            type="file"
            accept=".json"
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) void load(f);
              e.target.value = '';
            }}
          />
        </label>
        <details open={external || undefined}>
          <summary>Capture and run your own journey</summary>
          <p>
            Record clicks and field selectors in Chromium. Alt-click to add an assertion. Replace placeholders
            with safe test data. Review all selectors before sharing.
          </p>
          <pre>{'repolab capture' + urls + ' --out journey.json\n' + script}</pre>
          <small>
            Provide --browser with your installed Chrome path if needed. Use matching app routes on loopback.
          </small>
        </details>
      </section>
      <section className="bench-block">
        <label>
          Journey
          <input
            value={flow.name}
            maxLength={120}
            onChange={(e) => change({ ...flow, name: e.target.value })}
          />
        </label>
        <ol className="stepper">
          {flow.steps.map((step, i) => (
            <li key={i}>
              <span>{i + 1}</span>
              <select
                value={step.action}
                aria-label={'Action ' + (i + 1)}
                onChange={(e) => {
                  const action = e.target.value as Step['action'];
                  const selector = 'selector' in step ? step.selector : '';
                  update(
                    i,
                    action === 'reload' || action === 'deploy'
                      ? { action }
                      : action === 'click'
                        ? { action, selector }
                        : { action, selector, value: 'value' in step ? step.value : '' },
                  );
                }}
              >
                {['click', 'fill', 'expect', 'value', 'reload', 'deploy'].map((a) => (
                  <option key={a}>{a}</option>
                ))}
              </select>
              {'selector' in step && (
                <input
                  aria-label={'Selector ' + (i + 1)}
                  placeholder="CSS selector"
                  value={step.selector}
                  onChange={(e) => update(i, { ...step, selector: e.target.value })}
                />
              )}
              {'value' in step && (
                <input
                  aria-label={'Value ' + (i + 1)}
                  placeholder="Fixture or expectation"
                  value={step.value}
                  onChange={(e) => update(i, { ...step, value: e.target.value })}
                />
              )}
              <button
                aria-label={'Remove step ' + (i + 1)}
                onClick={() => change({ ...flow, steps: flow.steps.filter((_, n) => n !== i) })}
              >
                ×
              </button>
            </li>
          ))}
        </ol>
        <div className="row">
          <button
            disabled={flow.steps.length >= 40}
            onClick={() => change({ ...flow, steps: [...flow.steps, { action: 'click', selector: '' }] })}
          >
            + Step
          </button>
          <button
            onClick={() => {
              try {
                json('journey', readJourney(flow));
              } catch (e) {
                warn((e as Error).message);
              }
            }}
          >
            <Download size={14} />
            Journey JSON
          </button>
        </div>
        {mode === 'Handoff' && (
          <>
            <label>
              Switch builds
              <select
                value={cut}
                onChange={(e) => {
                  switchAt(e.target.value);
                  reset();
                }}
              >
                <option value="">Between every pair of actions</option>
                {flow.steps
                  .filter((s) => s.action !== 'deploy')
                  .slice(0, -1)
                  .map((_, i) => (
                    <option key={i} value={i + 1}>
                      After step {i + 1}
                    </option>
                  ))}
              </select>
            </label>
            <label>
              <input
                type="checkbox"
                checked={reverse}
                onChange={(e) => {
                  rollback(e.target.checked);
                  reset();
                }}
              />{' '}
              Test a rollback
            </label>
            {crossing && <small>Manual deploy steps are replaced with the selected switch.</small>}
          </>
        )}
        {external ? (
          <pre>{script}</pre>
        ) : (
          <button className="primary" onClick={run} disabled={running}>
            <Play size={14} />
            {mode === 'Handoff'
              ? 'Test transition'
              : mode === 'Rescue'
                ? 'Reproduce and reduce'
                : 'Verify fix'}
          </button>
        )}
        {error && <p role="alert">{error}</p>}
      </section>
      {report && (
        <section ref={result} className="bench-block replay-result">
          <small>{external ? 'Imported evidence · not rerun in Studio' : 'Local checkout simulation'}</small>
          <h3 role="status">{report.summary}</h3>
          <div className="trial-strip" aria-label="Trial outcomes">
            {report.trials.map(({ label, outcome }, i) => (
              <button
                key={i}
                className={outcome.passed ? 'hit' : 'miss'}
                title={label}
                aria-label={'Inspect ' + label + ' · ' + (outcome.passed ? 'Passed' : 'Failed')}
                onClick={() => {
                  const trial = result.current?.querySelectorAll('details')[i];
                  if (trial) {
                    trial.open = true;
                    trial.scrollIntoView({ block: 'nearest' });
                  }
                }}
              >
                {outcome.passed ? <CheckCircle size={14} /> : <XCircle size={14} />}
                {mode === 'Handoff' && i >= 2
                  ? 'Step ' + report.trials[i].journey.steps.findIndex((s) => s.action === 'deploy')
                  : label}
              </button>
            ))}
          </div>
          {report.trials.map(({ label, outcome: t, journey: j }, i) => (
            <details key={i}>
              <summary className={t.passed ? 'ok' : 'failed'}>
                {t.passed ? <CheckCircle size={15} /> : <XCircle size={15} />} {label} ·{' '}
                {t.passed ? 'Passed' : 'Failed at step ' + t.failed}
              </summary>
              <p>{t.reason}</p>
              <ol>
                {j.steps.map((s, k) => (
                  <li key={k} className={t.failed === k + 1 ? 'failed' : ''}>
                    {describe(s)}
                    {k >= t.completed && k + 1 !== t.failed ? ' · skipped' : ''}
                  </li>
                ))}
              </ol>
            </details>
          ))}
          {reduction && (
            <>
              <h3>Reduced journey</h3>
              <ol>
                {reduction.steps.map((s, i) => (
                  <li key={i}>{describe(s)}</li>
                ))}
              </ol>
            </>
          )}
          <div className="row">
            {reduction && (
              <>
                <button className="primary" onClick={() => transfer('Proof', reduction, external)}>
                  Check in Proof of Fix →
                </button>
                <button onClick={() => json('reduced', reduction)}>Reduced journey</button>
              </>
            )}
            {mode === 'Handoff' && failing && !reverse && (
              <button onClick={() => transfer('Rescue', failing.journey, external)}>
                Reduce first failure →
              </button>
            )}
            <button onClick={() => json(mode.toLowerCase(), report)}>Export evidence</button>
            <button onClick={() => trace(term)}>Search source in Trace</button>
          </div>
          <small>
            Evidence covers only these steps and assertions. Exports include selector and fixture text.
          </small>
        </section>
      )}
    </>
  );
}
