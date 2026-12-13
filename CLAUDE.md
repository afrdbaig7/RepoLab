# RepoLab

Read docs/spec.md and implement only the requested release. For a new build, start with v0.1.

Write the production analysis engine in Rust from v0.1. Use TypeScript for the Node.js CLI, compiler integration, and React web explorer. Route every architecture finding through the Rust engine. Keep the analyzed source inert. Use immutable Git snapshots for comparisons, and retain source evidence for every finding. Show unsupported and incomplete analysis explicitly.

Keep one analyzer and evaluator behind the CLI, reports, and web views. Generate the worked examples from real fixture commits with that evaluator. Verify the release gate and record the actual checks and blockers before advancing.
