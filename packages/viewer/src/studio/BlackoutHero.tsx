import { useEffect, useState, type CSSProperties } from 'react';
import { ArrowRight, CircleDot, Crosshair, Zap } from 'lucide-react';
import type { Simulation } from '../../../repolab/src/blackout';
import { request } from './api';

type Demo = {
  simulations: Simulation[];
  edges: Array<{ from: string; to: string }>;
};
// Artwork coordinates for the bundled example. All paths and results come
// from the analyzed demo, with no upload or publication on page load.
const placement: Record<string, [number, number]> = {
  'src/payments/money.ts': [75, 64],
  'src/payments/card.ts': [241, 64],
  'src/data/store.ts': [241, 180],
  'src/orders/service.ts': [417, 122],
  'src/web/checkout.ts': [599, 64],
  'src/api/orders.ts': [599, 180],
};
const initial = 'src/payments/money.ts';

export function BlackoutHero({ busy, open }: { busy: boolean; open: (params: string) => void }) {
  const [demo, setDemo] = useState<Demo>();
  const [origin, setOrigin] = useState(initial);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    request<Demo>('/api/blackout/preview', undefined, controller.signal)
      .then(setDemo)
      .catch(() => {
        if (!controller.signal.aborted) setFailed(true);
      });
    return () => controller.abort();
  }, []);
  const state = demo?.simulations.find((s) => s.origin === origin);
  const wave = new Map(state?.wave.map((n) => [n.file, n.hop]));
  return (
    <section className="blackout-hero">
      <div className="blackout-pitch">
        <div className="eyebrow">
          <Zap size={15} /> Blackout
        </div>
        <h2>What breaks if a file fails?</h2>
        <p>Pick a file in the checkout demo to see which modules depend on it.</p>
        <div className="row">
          <button
            className="primary"
            disabled={busy}
            onClick={() => open('&origin=' + encodeURIComponent(origin))}
          >
            Try Blackout <ArrowRight size={16} />
          </button>
          <button disabled={busy} onClick={() => open('&case=27')}>
            <Crosshair size={16} /> Solve a mystery
          </button>
        </div>
      </div>
      <div className="blackout-example">
        <div className="example-top">
          <span>
            <CircleDot size={14} /> Checkout demo
          </span>{' '}
          <small>Click a file to fail it</small>
        </div>
        {demo && state ? (
          <>
            <div className="example-net">
              <svg viewBox="0 0 680 244" aria-hidden="true">
                {demo.edges.map(({ from, to }) => {
                  const [x, y] = placement[to],
                    [u, v] = placement[from];
                  const active = wave.has(to) && wave.has(from);
                  const mid = (x + u) / 2;
                  return (
                    <path
                      key={from + to}
                      className={active ? 'live' : ''}
                      d={['M', x, y, 'C', mid + 56, y, mid - 56, v, u, v].join(' ')}
                    />
                  );
                })}
              </svg>
              {Object.entries(placement).map(([file, [x, y]]) => {
                const hop = wave.get(file);
                return (
                  <button
                    key={file + origin}
                    className={'demo-node ' + (hop === 0 ? 'origin' : hop ? 'hit' : 'clear')}
                    style={
                      {
                        left: (x / 680) * 100 + '%',
                        top: (y / 244) * 100 + '%',
                        '--delay': (hop || 0) * 150 + 'ms',
                      } as CSSProperties
                    }
                    aria-pressed={file === origin}
                    aria-label={'Fail ' + file}
                    title={file}
                    onClick={() => setOrigin(file)}
                  >
                    <i />
                    {file.split('/').pop()}
                  </button>
                );
              })}
            </div>
            <div className="example-bottom" aria-live="polite">
              <span>
                <i />
                {origin.split('/').pop()} offline
              </span>
              <strong>
                {state.wave.length - 1} {state.wave.length === 2 ? 'consumer' : 'consumers'} affected
              </strong>
            </div>
          </>
        ) : (
          <p>
            {failed
              ? 'Preview unavailable. Open a repository below to begin.'
              : 'Analyzing the checkout demo…'}
          </p>
        )}
      </div>
    </section>
  );
}
