# Blackout

Blackout asks what would happen if one file failed and every consumer needed that dependency. The simulator, diagnosis tool and mystery game all use the same Rust evaluator. No repository code executes and no provider key is needed.

## A two-minute walkthrough

1. Start RepoLab Studio with `npm start` after building. Open [the local app](http://127.0.0.1:4180/) and click **money.ts** in the sample. Select **Try Blackout**.
2. Press **Replay**. Four consumers become affected in three import hops. Click **checkout.ts** to inspect the import at line 1. The path runs through the order service and card module to the money helper.
3. Expand **Compare fallbacks**. Trying a fallback at `src/payments/card.ts` protects all four consumers in this model. A fallback at `src/orders/service.ts` protects three files because the card module still imports the money helper.
4. Set **Fallback at** to **No fallback** and choose **Diagnose these symptoms**. The checkout and orders API symptoms fit four possible origins. Checking the card module divides those candidates into two groups of two. Mark checks affected or clear and inspect the remaining paths.
5. Try **Mystery**. A case starts with one or two simulated observations. Choose your own probes or use the suggested check. Guess the failed file, reveal it, or share the fresh case with a teammate. A public challenge link needs access to the same running service and snapshot. A loopback URL works only on that machine.

## Interpreting the results

An affected file is the origin or a file that reaches it through modeled non-type imports. A clear file has no such path. Import distance counts edges. Delays during playback are for display. Entry point candidates include import roots and detected routes or pages. A utility or test can be a candidate.

Each affected consumer has a pointer to the next file on one shortest import path, including a source span and relation kind when available. The graph displays four consecutive hops and up to five files per hop. Use the full file selector to focus a path, or download all results. The Markdown and JSON exports contain file names and source locations. Treat them with the same care as your repository.

A fallback makes one consumer tolerate the failure. The evaluator removes that file from propagation and checks reachability again, so paths that bypass the fallback still count. It compares each possible single fallback against the original failure, ranks by protected entry candidates, then protected files including the fallback itself, then file name. The top three are shown. Review the import and test whether the design is practical. This score does not consider cost or runtime behavior.

Diagnosis takes the intersection of dependencies reachable from all affected files, including themselves, and excludes everything reachable from any clear file. An empty result means the observations do not fit this single-origin model. It suggests the next file that minimizes the larger of the two remaining groups. This assumes no failure probabilities. Files in the same dependency cycle can be impossible to distinguish. Mystery accepts equivalent guesses and shows the hidden origin after a successful guess or reveal. Cases are deterministic training exercises with local counters. Case numbers can repeat the same origin in small repositories.

## CLI and API

Use repository-relative paths with forward slashes. Pick a Git revision with `--ref`. Omitting the origin in simulation starts at a file with the most direct consumers.

```sh
repolab blackout . --origin src/payments/money.ts
repolab blackout . --origin src/payments/money.ts --shield src/orders/service.ts --json
repolab blackout . --scenario observations.json --out findings.md
```

An example `observations.json` for a matching repository follows.

```json
{
  "mode": "solve",
  "affected": ["src/web/checkout.ts", "src/api/orders.ts"],
  "clear": ["src/data/store.ts"],
  "inspect": "src/payments/card.ts"
}
```

The CLI scenario, TypeScript function `evaluateBlackout(report, request)` and `POST /api/snapshots/:id/blackout` accept the same request forms.

| Mode | Required fields | Optional fields |
| --- | --- | --- |
| `simulate` | none beyond `mode` | `origin`, `shield` |
| `solve` | `affected` array | `clear` array, `inspect` matching origin |
| `drill` | `seed` as an unsigned 32-bit integer | `probes` array, `guess`, `reveal` boolean |

Results use `repolab.blackout.v1` and identify the source snapshot and analyzer configuration. The HTTP response also contains a Markdown `brief`. Private snapshots require their original session. Visiting the homepage evaluates the bundled example without adding a snapshot to the public index.

## Limits

- The graph must have 1–2,000 analyzed files and at most 20,000 edges. Diagnosis accepts up to 64 observations, with at least one affected file. A mystery needs an import between two files and allows up to 64 additional probes.
- Dynamic behavior, conditional imports, external services, excluded files and existing error handling may change what actually happens. An incomplete graph makes exclusions uncertain. Check runtime behavior independently.
- The default server stores snapshots in memory. Restarting it invalidates their links. Use a persistent database for shared public cases.
