import {
  Workflow,
  Network,
  MessagesSquare,
  ScanLine,
  FlaskConical,
  Radar,
  Zap,
  Layers3,
  GitCompareArrows,
  LifeBuoy,
  History,
  CheckCheck,
  ListTree,
  Braces,
  BookOpen,
  Film,
  Wrench,
} from 'lucide-react';
import type { StudioTab } from './workflows';
const icons = {
  Diagram: Workflow,
  Graph: Network,
  Chat: MessagesSquare,
  Trace: ScanLine,
  Lab: FlaskConical,
  Radar,
  Blackout: Zap,
  Layers: Layers3,
  Handoff: GitCompareArrows,
  Rescue: LifeBuoy,
  Rewind: History,
  Proof: CheckCheck,
  List: ListTree,
  Context: Braces,
  Docs: BookOpen,
  Video: Film,
  Tools: Wrench,
};
export function ToolIcon({ name }: { name: StudioTab }) {
  const Icon = icons[name];
  return <Icon size={16} aria-hidden strokeWidth={1.7} />;
}
export function Logomark() {
  return (
    <svg className="brand-mark" viewBox="0 0 32 32" width="30" height="30" fill="currentColor" aria-hidden>
      <path d="m16 1 15 7.7L16 16.4 1 8.7zM1 13l15 7.7L31 13v5L16 25.7 1 18z" />
      <path d="M1 21.8 16 29.5 31 21.8v3.4L16 33 1 25.2z" transform="translate(0 -1)" />
    </svg>
  );
}
