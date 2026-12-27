import { useCallback, useLayoutEffect, useRef, useState } from 'react';
import { Crosshair, GitBranch, History, LifeBuoy, CheckCheck, Layers3 } from 'lucide-react';
import type { SelectedLocation, SnapshotGraph } from '../types';
import type { Book } from '../../../repolab/src/layers';
import type { Mode, Journey } from '../../../repolab/src/journeys';
import type { StudioTab } from './workflows';
import { Trace } from './Trace';
import { HistoryBar, Layers, Rewind, exampleBook } from './HistoryTools';
import { Replay } from './Replay';

const labels = {
  Trace: [Crosshair, 'Trace', 'Find a screen label in source and follow its import path.'],
  Layers: [Layers3, 'Layers', 'Undo one task without discarding independent work.'],
  Rewind: [History, 'Rewind', 'Try a historical change, then compare your solution.'],
  Rescue: [LifeBuoy, 'Rescue', 'Replay a failure and reduce the steps needed to reproduce it.'],
  Handoff: [GitBranch, 'Handoff', 'Test what happens when a release changes during a session.'],
  Proof: [CheckCheck, 'Proof of Fix', 'Repeat the failure and test the candidate against the same journey.'],
} as const;
type Props = {
  visible: boolean;
  tab: StudioTab;
  snapshot: SnapshotGraph;
  sources: Record<string, string>;
  navigate: (tab: StudioTab) => void;
  onSelect: (s: SelectedLocation) => void;
};
export function Workshop({ visible, tab, snapshot, sources, navigate, onSelect }: Props) {
  const { repositoryName: name, commitId: base } = snapshot.meta;
  const source = useCallback((f: string) => sources[base + ':' + f] ?? '', [base, sources]);
  const [book, update] = useState(() => exampleBook(name, base, source));
  const [revision, reload] = useState(0);
  const [active, focus] = useState(() =>
    Math.max(
      0,
      book.layers.findIndex((l) => /fix|bug/i.test(l.title)),
    ),
  );
  const [queues, enqueue] = useState<
    Partial<Record<Mode, { flow: Journey; external: boolean; count: number }>>
  >({});
  const [opened, remember] = useState<StudioTab[]>([]);
  const [search, setSearch] = useState<{ text: string }>();
  const panel = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (panel.current) panel.current.scrollTop = 0;
  }, [tab]);
  if (visible && !opened.includes(tab)) remember([...opened, tab]);
  function load(next: Book) {
    update(next);
    reload((v) => v + 1);
    focus(
      Math.max(
        0,
        next.layers.findIndex((l) => /fix|bug/i.test(l.title)),
      ),
    );
  }
  function rewind(i: number) {
    focus(i);
    navigate('Rewind');
  }
  function jump(file: string, line?: number) {
    onSelect({
      snapshotSide: 'head',
      file,
      span: line
        ? {
            startLine: line,
            endLine: line,
            startCol: 1,
            endCol: 1,
            byteStart: 0,
            byteEnd: 0,
            utf16Start: 0,
            utf16End: 0,
          }
        : null,
    });
  }
  function transfer(target: Mode, flow: Journey, external: boolean) {
    enqueue((q) => ({ ...q, [target]: { flow, external, count: (q[target]?.count ?? 0) + 1 } }));
    navigate(target);
  }
  if (!visible && !opened.length) return null;
  const [Icon, title, description] = labels[tab as keyof typeof labels] ?? labels.Trace;
  const shared = { book, active, load, rewind, files: snapshot.modules.map((m) => m.id), source, jump };
  return (
    <div ref={panel} hidden={!visible} className="studio tool-body workshop">
      <header>
        <Icon size={24} />
        <h2>{title}</h2>
      </header>
      <p>{description}</p>
      {opened.includes('Trace') && (
        <div hidden={tab !== 'Trace'}>
          <Trace {...{ snapshot, source, jump, book, rewind }} seed={search} />
          <button onClick={() => navigate('Layers')}>Open history in Layers →</button>
        </div>
      )}
      <div hidden={tab !== 'Layers' && tab !== 'Rewind'}>
        <HistoryBar {...shared} name={name} base={base} />
        {(book.name !== name || (book.head && book.head !== base)) && (
          <p role="alert">
            This history belongs to another snapshot. Rewind and Layers use its recorded text. Source
            navigation stays on the open repository.
          </p>
        )}
        {opened.includes('Layers') && (
          <div hidden={tab !== 'Layers'}>
            <Layers key={revision} {...shared} />
          </div>
        )}
        {opened.includes('Rewind') && (
          <div hidden={tab !== 'Rewind'}>
            <Rewind key={revision} {...shared} />
          </div>
        )}
      </div>
      {(['Handoff', 'Rescue', 'Proof'] as const).map(
        (mode) =>
          opened.includes(mode) && (
            <div key={mode} hidden={tab !== mode}>
              <Replay
                key={queues[mode]?.count ?? 0}
                initial={queues[mode]}
                mode={mode}
                transfer={transfer}
                trace={(text) => {
                  setSearch({ text });
                  navigate('Trace');
                }}
              />
            </div>
          ),
      )}
    </div>
  );
}
