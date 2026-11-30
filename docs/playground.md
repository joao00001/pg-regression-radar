---
hide:
  - navigation
  - toc
---

<div class="pgrr-home pgrr-playground" markdown="1">

<link rel="stylesheet" href="../assets/playground/playground.css">

<header class="pg-head" markdown="1">
<h1>Play<em>ground</em></h1>
<p class="pg-lead">Run the real detection engine against a real PostgreSQL, entirely in your browser: no Postgres, no Kubernetes, no install.</p>
</header>

## Overview

<div class="pg-text" markdown="1">

The playground runs a small SQL workload against PostgreSQL with `pg_stat_statements` enabled, applies a "deploy" halfway through, and feeds what the collector would have scraped to pg-regression-radar's correlation engine. Pick a scenario, change the traffic or the thresholds, or write your own schema, workload and deploy, and see which queries the engine flags and why.

Nothing is sent to a server. Everything runs in your browser tab.

</div>

<div class="pg-stage">
<div id="pgrr-playground"></div>
<noscript><p>The playground needs JavaScript and WebAssembly.</p></noscript>
<script src="../assets/playground/playground-bg.js"></script>
<script type="module" src="../assets/playground/playground.js"></script>
</div>

## What you are looking at

<div class="pg-text" markdown="1">
The chart shows one query's latency over the 22 simulated minutes. Two lines tell the story that motivated the engine's design:

- **The dashed line** is `pg_stat_statements.mean_exec_time`, the average of every call since the counters were last reset. It moves slowly after a regression, and jumps for no reason after a reset.
- **The solid line** is the mean latency of only the calls made since the previous scrape, derived from the cumulative `calls` and `total_exec_time` counters. This is what the engine analyses. See [Collector Internals](collector-internals.md) and [Detection Algorithm](detection-algorithm.md).

The table gives the engine's verdict per query, and what that verdict rests on:

| Column | What it is |
|---|---|
| Verdict | `Detected`, `NoRegression` or `InsufficientData`. They are three different answers; the summary line counts them separately and never reads an undecided query as clean. |
| Before → after | Mean latency of the calls in the window before and after the deploy. |
| Change | The factor between the two. |
| p-value | From the Welch t-test at the change point the engine found. `-` when there was no change point to test, or too little data. |
| Significance score | `1 − p`, shown only for `Detected`. It ranks how surprising the shift would be if nothing had changed. **It is not the probability that the regression is real, or that the deploy caused it.** |
| Samples | The latency observations (and the calls behind them) before / after. A query is judged only with at least `--min-samples` observations and `--min-executions` calls in both windows. |

`InsufficientData` means the query ran too rarely in one of the windows for either answer to be trustworthy; see `--min-samples` and `--min-executions` in the [Configuration Reference](configuration.md). The table says which window fell short.

With many queries the table gets a verdict filter (the chips above it), a search over the SQL text (every word must match, case does not matter) and an order: severity (the default: `Detected`, then `InsufficientData`, then `NoRegression`, biggest change first), change factor, p-value, verdict or fewest executions. The rows scroll inside their own box. The chart keeps showing the query you selected while you filter, search, sort or run again, and says so when its row is filtered out.

!!! note "More queries, more false positives"
    The test is run once per query. At a 0.05 threshold, a hundred unaffected queries will flag a handful on noise alone, and a browser tab's timings are noisier than a server's. Look at the factor and the sample counts, not at the score alone. The engine also applies a false-discovery correction across queries, and that can demote a `Detected` verdict.

Every setting is clamped to the range the engine accepts, and the field says what it used and why (for example, `--calls-per-scrape=100000` becomes 100, so a typo cannot freeze the tab).

</div>

## The scenarios

<div class="pg-text" markdown="1">
| Scenario | What happens | Expected verdict |
|---|---|---|
| Deploy removes an index | The customer lookup turns into a sequential scan. | `Detected` on that query only |
| Harmless deploy | An unrelated index is added. | `NoRegression` everywhere |
| Stats reset after a harmless deploy | `pg_stat_statements_reset()` runs three scrapes after the deploy. | `NoRegression`: the collector detects the reset |
| Deploy adds a slow trigger | Only the `UPDATE` gets slower. | `Detected` on the `UPDATE` only |
| Same regression, almost no traffic | The index is dropped, but each query runs twice per scrape. | `InsufficientData` |

Under **Edit the SQL** you can replace the schema, the workload (one statement per line, `:id` becomes a random id) and the deploy.

</div>

## How it works

<div class="pg-text" markdown="1">
```text
PGlite (PostgreSQL in WebAssembly)        Go engine compiled to WebAssembly
  workload + deploy SQL                     internal/correlation
        |                                          ^
        v                                          |
  pg_stat_statements --snapshot every 30 s--> intervals, change point, t-test
```

- **PostgreSQL** is [PGlite](https://pglite.dev) running PostgreSQL 18 compiled to WebAssembly, with the real `pg_stat_statements` extension. It is loaded on first use from the jsDelivr CDN (about 5 MB compressed).
- **The engine** is the same `internal/correlation` package the operator runs, compiled with `GOOS=js GOARCH=wasm` (about 1 MB compressed) from `main`. The playground is not tied to a release: it is rebuilt from the `main` branch on every merge, so it can be a little ahead of the latest release.
- **Time is virtual.** The simulation executes the workload as fast as it can and stamps each snapshot as if it were taken every 30 seconds, so a 22-minute scenario takes a few seconds.

</div>

<h2 id="still-doubting-use-help" class="pg-cli-heading" hidden>Still doubting? Use <code>--help</code></h2>

<div class="pg-stage pg-cli-stage" hidden>
<div id="pgrr-cli"></div>
<script type="module" src="../assets/playground/playground-cli.js"></script>
</div>

## How it is tested

<div class="pg-text" markdown="1">
Besides the Go tests of `internal/playground` and the Node tests of the page's logic (`internal/playground/uitest/*.test.mjs`), a browser matrix drives the page with Playwright: a workload that is invalid or empty, parameters at, past and far past their limits, repeated and double-clicked runs, a phone-sized screen, keyboard-only use, 60 queries at once, and every way loading can fail (the CDN unreachable or answering 404 and then coming back, the engine or `wasm_exec.js` missing or corrupt, a browser without `DecompressionStream`, a slow CDN). Run it by hand; the header of `internal/playground/uitest/matrix.playwright.cjs` has the command.

It does not cover Safari, Firefox or a real cluster, and the timings it sees are those of a headless Chromium.

</div>

## Limits

<div class="pg-text" markdown="1">
- **Timings are not production timings.** A browser tab running PostgreSQL in WebAssembly is far slower than a server and its timings are noisier. The playground shows how the engine reasons about a latency series, not what your database will do.
- **One database, one process.** There is no replication, connection pooling, I/O contention or autovacuum behaviour of a real cluster.
- **No plan capture and no alerting.** The playground covers detection; plan diffs (`--capture-plans`), alert delivery and deploy-event sources need a real cluster. See [Getting Started](getting-started.md).
- **Browser support.** A current Chrome, Edge, Firefox or Safari (16.4 or later).

</div>

## See also

- [Detection Algorithm](detection-algorithm.md): the change-point search and t-test the engine applies.
- [Collector Internals](collector-internals.md): how cumulative counters become interval samples.
- [Quickstart Validation](quickstart-validation.md): the same idea against a real cluster.

</div>
