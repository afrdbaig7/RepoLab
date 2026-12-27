export const workflows = [
  {
    title: 'Understand',
    intro: 'Follow the architecture down to source.',
    tools: [
      ['Diagram', 'Architecture diagram'],
      ['Graph', 'Dependency graph'],
      ['Chat', 'Chat'],
      ['Trace', 'Trace'],
    ],
  },
  {
    title: 'Experiment',
    intro: 'Try changes before shipping them.',
    tools: [
      ['Lab', 'Change Lab'],
      ['Radar', 'Work Radar'],
      ['Blackout', 'Blackout'],
      ['Layers', 'Layers'],
      ['Handoff', 'Handoff'],
    ],
  },
  {
    title: 'Debug and learn',
    intro: 'Reproduce bugs and verify fixes.',
    tools: [
      ['Rescue', 'Rescue'],
      ['Rewind', 'Rewind'],
      ['Proof', 'Proof of Fix'],
    ],
  },
] as const;
export const extraTools = [
  ['List', 'List'],
  ['Context', 'Context'],
  ['Docs', 'Docs'],
  ['Video', 'Explainer video'],
  ['Tools', 'Tools'],
] as const;
export type Workflow = (typeof workflows)[number]['tools'][number][0];
export type StudioTab = Workflow | (typeof extraTools)[number][0];
export const freshTabs = ['Trace', 'Rewind', 'Layers', 'Rescue', 'Handoff', 'Proof'];
export const allTools = [...workflows.flatMap((group) => group.tools.map((t) => t)), ...extraTools];
