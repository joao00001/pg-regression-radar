# Changelog

All notable changes to this project are documented in this file. The format
loosely follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/); the
category names are this project's own (matching the type/scope table in
[CONTRIBUTING.md](CONTRIBUTING.md#commit-messages-conventional-commits))
rather than Keep a Changelog's stricter Added/Changed/Fixed vocabulary,
since a flat categorization loses the thematic grouping that makes these
notes readable.

**How this file is maintained:** every PR that ships a user-facing `feat`,
`fix`, or `perf` change adds its own newsfragment under `changelog.d/`
(format documented in [CONTRIBUTING.md](CONTRIBUTING.md#release-notes-changeset-fragments),
enforced by `.github/workflows/changelog-fragment-check.yml`). Before
cutting a release tag, the maintainer runs `towncrier build --version
vX.Y.Z --yes`, which compiles every fragment currently in `changelog.d/`
into a new dated section here and deletes the consumed fragments —
`.github/workflows/release.yml`'s `release-notes` job then extracts that
section verbatim as the GitHub Release body. See `towncrier.toml` for the
category configuration.

**Scope note on `v1.0.0-rc1` below:** that section was a one-time historical
backfill — generated with [git-cliff](https://git-cliff.org) from `git log
v0.1.0..main` (47 commits) and hand-reorganized into the thematic sections
below — covering everything that shipped before the newsfragment process
above existed. Since it predates any real `changelog.d/` fragments, it was
hand-labeled with this release's version rather than produced by `towncrier
build` (there was nothing for that command to consume yet). `git-cliff` and
`cliff.toml` are retired and not part of the ongoing process; every future
entry in this file comes from `changelog.d/` fragments via `towncrier
build` as described above.

<!-- towncrier release notes start -->

## v1.9.4 - 2026-12-01

### Fixes

- Made the attribution engine's decision lines say which query they rest on and how it was judged (`lead`, `leadMethod`, `leadGrade`, `leadRatio`, `leadRatioLow`, `leadShare`), so a regression that did not act can be explained from the log alone. (#272)
- Fixed the dashboard saying it was connected while the manager was restarting: it now waits for the manager to answer before reporting a connection, backs off while the manager is down, and only suggests checking the port-forward permission when the cluster actually refused it. (#274)


## v1.9.3 - 2026-12-01

### Fixes

- Fixed the dashboard's alert cards: a card that clears by itself now turns teal in the light theme as well, a card no longer grows under the pointer and opens its case when clicked, and its close button is frosted so the page shows through it. (#268)
- Fixed the docs Playground: an undecided query (InsufficientData) is no longer reported as "no regression"; the table shows the p-value, a significance score that says it is not a probability, and the samples behind each verdict; many queries can be filtered, searched and sorted without losing the selected chart; and a failed CDN load recovers on the next Run instead of needing a page reload. (#270)
- Added an Overview board to the dashboard with a deploy timeline, the database time each deploy added and the history of one query, all on a shared time axis and cursor that zoom together. (#271)


## v1.9.2 - 2026-11-28

### Fixes

- Made the radar easier to troubleshoot: logs share one format with a level switch, decisions and faults carry stable reason codes, a PostgresWatch reports Collecting, ArmsLog and Actuating conditions, an open breaker can be closed with an annotation, and the dashboard shows the codes, keeps alert cards until the trouble is over, and gains a Settings page for theme, time zone and sound. (#266)


## v1.9.1 - 2026-11-27

### Fixes

- Fixed deploys being accepted and then never judged after the PostgresWatch they feed was edited: a DeploySource route now finds the watch's current event store on every request, and answers 503 with Retry-After while the watch is not running, so senders retry instead of losing the event. (#262)
- The dashboard no longer leaves cells of its sheet open: a column that ends above its neighbour now gets its edges drawn like any panel, the Case board fills its left column with the activity feed, and a panel that scrolls inside its cell fades out at the edge where more content continues instead of cutting a row in half. (#264)
- The check the engine makes 15 minutes after an abort now reads only what came after the abort, not the whole deploy window. Before, the slow stretch the canary ran before it was stopped still counted, so a correct abort was recorded as `persisted` and two of them opened the circuit breaker, leaving the engine alerting only until the manager restarted. (#265)


## v1.9.0 - 2026-11-26

### Features

- Added `attribution.mode` and a read-only verdict endpoint (`--attribution-verdict-addr`) that an Argo Rollouts analysis can poll: `inconclusive` pauses a rollout on grade B evidence and `fail` aborts it on grade A, with shadow remaining the default. (#247.attribution-verdict)
- Added an opt-in counterfactual attribution engine that judges each tracked deploy against a control built from queries the deploy did not touch, and records the action it would take (alert, hold or roll back) in shadow mode without executing it. (#246)
- Added `attribution.revert`: in enforce mode the radar can open a draft pull request that reverts the commit behind a convicted deploy, once per deploy and never merged, with the evidence and a pre-merge checklist in its body. (#248)
- The attribution engine can now act on its own decisions: with attribution.actuate enabled in enforce mode, the manager pauses the Argo Rollouts rollout of a held deploy and aborts the rollout of a rolled-back one, instead of waiting for a rollout controller to ask for a verdict. (#253)
- The attribution engine now records every pause and abort it makes in an action ledger at /api/v1/attribution/actions, checks 15 minutes after an abort whether the regression went away and feeds that to its circuit breaker, and lets you bound actuation with actuate.namespaces or stop it at once with the pg-regression-radar.io/actuation-paused annotation. (#254)
- The attribution engine can now tell a canary from the stable pods by reading the Postgres JSON log (attribution.arms, with the log settings checked and the comparison weighted for sampling), so it can reach grade A and abort a bad canary; it needs no extension on the server. (#259)
- Added `pg-regression-radar dashboard`, a local web page, read-only toward the cluster, that shows what the radar saw, decided and did. It has editable boards, a per-panel view with settings and a filter query, and keeps your edits between runs in its own data directory. (#260)

### Fixes

- Queries executed by multiple roles or databases now keep independent counters before their intervals are combined. Partial row changes no longer create misleading latency samples, and saved intervals retain their reset and validity state after a restart. (#241)
- The attribution engine no longer treats other queries moving the opposite way as a shared cause, so a regression that makes the rest of the workload faster (a slow query throttling it) can reach grade B and be paused instead of staying at an alert. (#256)
- The attribution engine now says what holds its evidence at grade C (for example global-shift or few-donors) in the decision's reasons, the log line for an enforce-mode decision that is not acting is no longer labelled shadow, and a pause or abort that was skipped or failed no longer waits out the 10-minute cooldown before the next attempt. (#257)


## v1.8.0 - 2026-11-11

### Features

- Added OpenTelemetry as a pluggable analysis input: OTLP/HTTP trace spans can now be turned into deploy events with the new `otlp` source type, every detected regression can be exported as an OTLP log record, and the Prometheus sample source gained bearer-token auth, failure metrics and a validated worked Collector pipeline. (#182)
- Separated the two data floors that `--min-executions` used to blur: the new `--min-samples` (default 10) counts latency observations per window, while `--min-executions` now counts real executions (default 100, was 10 samples), so rarely-called queries report InsufficientData until enough calls back the verdict. (#210)
- Detected regressions now expose the raw Welch's t-test `pValue` in the PerformanceRegression status (and a P-Value kubectl column), the dashboard API, alerts and OTLP export; `confidenceScore` stays as `1 - pValue` and is documented as a significance score, not the probability that the regression is real. (#211)
- Added a browser playground to the docs that runs the real detection engine, compiled to WebAssembly, against a real PostgreSQL with `pg_stat_statements` (PGlite): pick a scenario or write your own schema, workload and deploy, and see which queries are flagged, with no Postgres or Kubernetes to install. (#212)
- Added opt-in false-discovery-rate control across queries (`--multiple-testing=bh|by`) and an autocorrelation adjustment for Welch's t-test (`--adjust-autocorrelation`), as operator flags and `PostgresWatch` fields, so a pass over hundreds of noisy queries reports fewer chance detections; both are off by default and change nothing until enabled. (#219)
- Added a five-minute lab (`examples/lab`, documented on the "Try it in five minutes" page): three `kubectl apply` commands start a throwaway Postgres, a demo app and the radar in any Kubernetes cluster, ship a deploy whose migration drops an index, and show the radar detecting it, naming the deploy and reporting the `Index Scan -> Seq Scan` plan change. It needs no database, ArgoCD, Slack or Helm of your own. (#229)

### Fixes

- Fixed regressions being hidden by the cumulative average: the collector now measures each query from the change in calls and total time between scrapes, and recognises counter resets (including `stats_since` on PostgreSQL 17+) so they no longer look like latency changes. (#209)
- Fixed the plan-diff summary on a detected regression, which with the default `--min-samples` almost never had a "before" plan and could read "root node type unchanged" after an index drop. The plan history now records one entry per distinct plan instead of one per scrape, so the plan from before the change is still there when detection fires. (#228)


## v1.7.0 - 2026-11-09

### Features

- Added GET /api/v1/queries/{queryId}/samples for per-query sample history, enabled CORS on every dashboard API route, and changed queryId to a JSON string across the API so large pg_stat_statements ids no longer get silently rounded by JavaScript clients. (#162)
- Added `internal/telemetry/promsource`, an opt-in `correlation.SampleSource` backed by PromQL queries against a Prometheus HTTP API, for fleets that already run an OpenTelemetry Collector and would rather not run a second `pg_stat_statements` scraper against the same database. Not yet wired into `cmd/manager`; that's a follow-up PR. (#163)
- Wired `internal/telemetry/promsource` into the CRD-driven `cmd/manager` path: `PostgresWatch.spec.sampleSource.type: prometheus` now selects it as an opt-in alternative to `internal/collector.Collector`, skipping `dsn`/`dsnSecretRef` entirely and rejecting `capturePlans: true` (which needs a direct database connection this mode doesn't have) with a clear error instead of ignoring it. (#164)
- Completed multi-cluster (fleet) support: a new reconciler proactively health-checks every registered cluster's kubeconfig, `PostgresWatch.spec.cnpgClusterRef` validates a remote CloudNativePG `Cluster` before a watch starts, and both are wired into the Helm chart and a new real two-`kind`-cluster end-to-end CI workflow. (#174)
- Added a `backport release-X.Y` pull request label: a maintainer can say exactly which supported tool versions a merged fix should also reach, and the fix is automatically cherry-picked onto each `release-X.Y` maintenance branch (opening a draft pull request for manual resolution on a conflict). Every pull request's branch is also now deleted automatically once it closes. (#176)

### Fixes

- Fixed a self-feedback loop where the collector's own EXPLAIN plan-capture queries were recorded as new pg_stat_statements entries, which could grow into repeated capture failures or a false-positive regression of their own; these ghost entries are now excluded from both sampling and plan capture, with a new metric tracking how often it happens. (#161)
- Fixed PostgreSQL collection for unprivileged roles by skipping statistics rows with hidden query IDs, allowing their own queries to be scraped in single-cluster and remote fleet deployments. (#175)


## v1.6.0 - 2026-09-23

### Features

- Added a read-only dashboard HTTP API (`GET /api/v1/regressions`, `/deploys`, `/queries`, `/watches`), enabled with the new `--dashboard-addr` flag on the operator and manager, so the observability dashboard can read regression, deploy, query-sample, and watch data without inventing any metric the correlation engine doesn't already compute. (#159)


## v1.5.0 - 2026-08-16

### Features

- Alerting destinations can now be governed by a configurable `destinationPolicy`.
  Three modes are available:

  - **`permissive`** (default): unchanged behaviour — any URL that passes the built-in SSRF blocklist is accepted. Fully backward-compatible.
  - **`allowlist`**: the webhook URL's host must appear in `--alerting-allowed-destinations`. Reconciliation fails fast with a clear error when the host is outside the list. Intended for multi-tenant clusters where only a pre-approved set of receivers should be reachable.
  - **`relay-only`**: per-watch `spec.alerting.url` is ignored entirely; all alerts are forwarded to the fixed relay endpoint in `--alerting-destination-policy-relay-url`. The manager and operator both fail at startup if the relay URL is missing, surfacing misconfiguration before any watch is reconciled.

  The policy is configured via two new flags shared by both the `manager` and the standalone `operator`:

  ```
  --alerting-destination-policy=<permissive|allowlist|relay-only>
  --alerting-destination-policy-relay-url=<url>          # required for relay-only
  ```

  `PostgresWatch.spec.alerting.destinationPolicy` mirrors these values at the per-watch level and is honoured when no manager-level policy is set.

  See [Alerting: destination policies](alerting.md#destination-policies) and [Security model](security-model.md) for configuration examples and deployment guidance.

  (#136)
- Introduces the `PostgresRadarCluster` CRD so administrators can pre-register remote clusters; `PostgresWatch` now references them by name via `spec.remoteClusterRef`, eliminating the confused-deputy risk of direct kubeconfig Secret access. (#138)
- Operators can now cryptographically verify every released artifact. All five container images and the Helm OCI chart are signed with Cosign keyless signing; each image carries an attached SPDX SBOM attestation. A new `docs/supply-chain.md` page documents the trust model and step-by-step `cosign verify` commands. A companion `scripts/verify-release.sh` automates the checks. (#139)
- Completed the final security-roadmap deployment gaps by adding Helm controls for alerting destination policies and ServiceAccount token automount, plus release provenance attestations for published images and the Helm OCI chart. (#141)


## v1.4.0 - 2026-08-15

### Features

- Added a sample Kyverno `ClusterPolicy` for restricting who can apply the `pg-regression-radar.io/allow-postgreswatch-access` consent label, and documented it as a recommended hardening control for multi-tenant clusters. (#122)

### Fixes

- Replaced bare `http.ListenAndServe` in the collector metrics server with a timeout-aware `*http.Server` (setting `ReadHeaderTimeout`, `ReadTimeout`, `WriteTimeout`, and `IdleTimeout`) and added graceful shutdown on context cancellation, resolving gosec G114 / CWE-676. Also added the same timeout fields to `httpRunnable` in the operator manager, resolving the companion G112 / CWE-400 finding. (#108)
- `CaptureGenericPlan` and `CapturePlan` now accept a `NormalizedQueryText` value instead of a bare `string`, enforcing at compile time that only text originating from `pg_stat_statements` reaches the `EXPLAIN` statement. This closes the SQL-injection path (CWE-089 / CodeQL `go/sql-injection` alert #3) reported against `internal/planner/genericplan.go`. (#109)
- The Helm chart Secret template now includes the `pg-regression-radar.io/allow-postgreswatch-access: "true"` consent label, fixing out-of-the-box breakage where the controller rejected the chart-created Secret on every reconciliation loop. (#110)
- Added the `pg-regression-radar.io/allow-postgreswatch-access: "true"` consent label to the Helm chart's Secret template so a default `mode: manager` install works without manual post-install patching. (#115)
- Added an opt-in alerting destination allowlist for operator and manager mode, and clarified that the built-in webhook URL validation is only a best-effort SSRF mitigation that should be paired with stricter network or admission controls in multi-tenant clusters. (#119)
- BuildNotifier now treats an empty webhook URL as alerting disabled, returning a no-op notifier and rejecting empty URLs during direct webhook validation. (#125)


## v1.3.1 - 2026-08-15

### Fixes

- PostgresWatch now requires Secrets referenced by dsnSecretRef or remoteClusterSecretRef to carry an explicit consent label before the manager will read them, closing a confused-deputy path. Remote kubeconfigs using exec-based or auth-provider credential plugins, or setting proxy-url, are now rejected outright instead of being trusted. (#94)
- Alert webhook URLs are now validated against SSRF-prone destinations, deploy-event HTTP servers enforce request-size and timeout limits, the standalone ingester can gate /events behind the same webhook secret, the Helm chart runs pods with hardened non-root security defaults, and the Kubernetes-native watcher no longer drops events when multiple DeploySources target the same workload. (#96)


## v1.3.0 - 2026-08-14

### Features

- Added Prometheus counters for detected regressions and webhook notification successes or failures, so operators can alert on broken delivery paths and chart alerting reliability from `/metrics`. (#87)

### Fixes

- Webhook notifications now drain response bodies before closing them so Go can reuse keep-alive HTTP connections between alerts. (#89)
- Malformed PostgreSQL DSNs that look like redacted or broken connection URIs are now rejected at operator startup with a clear parse error instead of silently falling back to localhost until scrape time. (#90)
- Collector scrapes now cap `pg_stat_statements` query text at the configured `--max-query-text-len` budget instead of always asking PostgreSQL for up to 500 characters per row. (#91)
- Manager startup failures that prevent controller informers from reaching the Kubernetes API now best-effort mark existing PostgresWatch and DeploySource resources with a non-empty degraded status instead of leaving them blank. (#92)
- Periodic regressions now carry the configured namespace, so alerts, queries, and Kubernetes resources stay scoped to the same namespace as the PostgresWatch or operator configuration. (#93)


## v1.2.0 - 2026-08-14

### Features

- Alerting now supports more than Slack: `--alert-format`/`spec.alerting.format` selects between `slack` (default, unchanged), `teams` (Microsoft Teams Incoming Webhook), `pagerduty` (Events API v2, opens/updates an incident), or `custom` (a user-supplied Go `text/template`, for any destination that isn't one of the built-in three). `slackWebhookUrl`/`--slack-url` keep working exactly as before. See [Alerting](https://joao00001.github.io/pg-regression-radar/alerting/) for the full field/flag reference and the custom template's available fields. (#71)
- Regression detection no longer requires a tracked deploy. `--periodic-detection`/`spec.periodicDetection.enabled` runs the same E-divisive/Welch's-t-test analysis on a rolling schedule, per query, independent of any `DeployEvent` — catching regressions with no deploy behind them (autovacuum lag, index bloat, stale planner stats, organic growth) that were previously invisible to this tool. A re-arm state machine suppresses repeat alerts for an ongoing episode until the query recovers. Deploy-triggered detection is unaffected either way; the two paths run side by side. See [Periodic Detection](https://joao00001.github.io/pg-regression-radar/periodic-detection/) for configuration and the false-positive caveat, and [ADR-0001](https://joao00001.github.io/pg-regression-radar/adr/0001-deploy-independent-regression-detection/) for the design rationale. (#73)


## v1.1.0 - 2026-08-13

### Features

- Make deploy-event retry analysis observable: the operator and manager now log when a deploy event is registered for retry and when its analysis window elapses, and expose a `pg_regression_radar_pending_deploy_events` gauge, so an operator can tell "still waiting for data" apart from a silent failure and confirm memory stays bounded over long uptimes. (#65)
- Add a native Kubernetes watch deploy source: setting `sourceType: kubernetes` on a `DeploySource` CR watches a Deployment or StatefulSet directly and emits a deploy event once its rollout completes, so clusters with no ArgoCD, Argo Rollouts, or Flux installed can still be correlated against — no webhook required. (#66)
- Add opt-in Argo Rollouts auto-abort: setting `autoAbort.enabled` on a `PostgresWatch` now aborts the Argo Rollouts canary behind a sufficiently confident detected regression automatically, instead of only alerting and waiting for a human to act, with its own confidence threshold and RBAC gate, and the outcome recorded on the resulting `PerformanceRegression`. (#67)


## v1.0.2 - 2026-08-13

### Fixes

- Fix regression detection silently missing real regressions: both `operator` and `manager` used to analyse a deploy event exactly once, immediately on arrival, well before enough post-deploy data could exist — now analysis retries every poll tick until the deploy's analysis window closes, deduplicating notifications so a detected regression is still only ever reported once. (#64)


## v1.0.1 - 2026-08-12

### Fixes

- Add a separate `docker/login-action` step to the release workflow's Helm chart job, so `cosign` can find registry credentials it needs to sign the chart — `helm registry login` alone writes to a config file `cosign` never reads, which made the chart-signing step fail with an authentication error on every release. (#60)


## v1.0.0 - 2026-08-12

### Features

- Add `spec.capturePlans` to `PostgresWatch`, so the CRD-driven `manager` mode can attach a plan-diff summary to a detected `PerformanceRegression`'s `status.planDiffSummary`, matching the standalone `operator` CLI's existing `--capture-plans` behavior. (#51)
- Add `spec.remoteNamespace` to `PostgresWatch`, letting a fleet's remote-cluster DSN Secret live in a differently-named namespace than the hub-side `PostgresWatch`, instead of requiring matching namespace names on both sides. (#58)
- Fleet mode now evicts a remote cluster's cached client immediately after it fails a real request, so a transient network blip or a genuinely rotated kubeconfig no longer keeps a broken connection in circulation until a future reconcile happens to notice. (#59)

### Fixes

- Evict entries from the manager's remote-cluster client cache after an hour of disuse, so a rotated-away kubeconfig or a deleted fleet member's cached client no longer stays in memory for the life of the manager process. (#52)

## v1.0.0-rc1 - 2026-08-12

### Detection & Correlation

- Deduplicate `PerformanceRegression` findings across a `queryid` rotation,
  which previously produced one duplicate finding per rotated `queryid` for
  what was really a single ongoing regression
  (`fix(correlation)`, [`4c62488`](https://github.com/joao00001/pg-regression-radar/commit/4c62488)).
- Add `EXPLAIN (FORMAT JSON, GENERIC_PLAN)`-based plan-diff correlation
  (PostgreSQL 16+): captures and diffs a query's execution plan around a
  detected regression, an estimate-based fallback source
  (`feat`, PR [#31](https://github.com/joao00001/pg-regression-radar/pull/31), [`84dc8e8`](https://github.com/joao00001/pg-regression-radar/commit/84dc8e8)).
- Add `pg_store_plans` as the *preferred* plan-diff capture source over the
  `GENERIC_PLAN` estimate above, when the extension is installed — it
  records the real, previously-executed plan with real parameter values
  instead of the planner's generic estimate
  (`feat(planner)`, [`b611f50`](https://github.com/joao00001/pg-regression-radar/commit/b611f50)).
- Backfill `cmd/manager`'s in-memory `Collector`/`Engine` state from the
  Postgres persistence backend on restart, so a manager restart no longer
  silently resets detection state to empty — landed iteratively across two
  commits plus the merges that reconciled the feature branch with `main`
  mid-flight (`feat(operator)`,
  [`14c3574`](https://github.com/joao00001/pg-regression-radar/commit/14c3574) and
  [`5007b66`](https://github.com/joao00001/pg-regression-radar/commit/5007b66); merge commits
  [`eaca170`](https://github.com/joao00001/pg-regression-radar/commit/eaca170),
  [`a1b5340`](https://github.com/joao00001/pg-regression-radar/commit/a1b5340)).

### Multi-cluster (Fleet)

- Add `spec.remoteClusterSecretRef` support: `PostgresWatchReconciler` can
  now resolve a `PostgresWatch`'s DSN Secret from a *different* Kubernetes
  cluster than the manager itself, via a kubeconfig Secret in the hub
  cluster — closing the gap where the only prior option was manually
  copying the Secret between clusters
  (`feat(controller)`, [`bc0ab5f`](https://github.com/joao00001/pg-regression-radar/commit/bc0ab5f)).

### Security

- Add `X-Webhook-Token` bearer-token authentication to the ingester's
  webhook endpoint, closing the gap where any network path to the ingester
  could post a deploy-event webhook with no authentication at all
  (`fix(ingester)`, [`faf94e4`](https://github.com/joao00001/pg-regression-radar/commit/faf94e4)).

### Performance & Scalability

- Replace the O(n³) inner loops of the E-Divisive change-point algorithm
  with an O(n²) formulation
  (`perf`, [`627d5cb`](https://github.com/joao00001/pg-regression-radar/commit/627d5cb)).
- Replace `Store.All()`-based O(N) poll loops with a cursor-based
  `Store.Since()` across the collector/ingester poll path
  (`perf`, PR [#27](https://github.com/joao00001/pg-regression-radar/pull/27), [`9a80538`](https://github.com/joao00001/pg-regression-radar/commit/9a80538)).
- Cursor-based poll draining and binary-search `EventsInRange` in the
  ingester, replacing a linear scan
  (`perf`, [`6dd4659`](https://github.com/joao00001/pg-regression-radar/commit/6dd4659)).
- Replace an O(N×M) `latestSampleTime` computation with an O(1)
  `Collector.LastScrapeTime()`
  (`perf`, [`0b27f86`](https://github.com/joao00001/pg-regression-radar/commit/0b27f86)).
- Halve `Engine.Analyse`'s `SamplesInRange` lock acquisitions
  (`fix(correlation)`, [`af9d21e`](https://github.com/joao00001/pg-regression-radar/commit/af9d21e)).
- Pre-allocate slices in `ingester.Store` and the in-memory stores to
  reduce GC pressure under load
  (`perf`, [`0226995`](https://github.com/joao00001/pg-regression-radar/commit/0226995)).

### CLI & Developer Experience

- Add a unified `pg-regression-radar` CLI so `go install` sets up all
  subcommands from a single binary instead of four separate `go install`
  targets
  (`feat(cli)`, [`6cac0e9`](https://github.com/joao00001/pg-regression-radar/commit/6cac0e9)).
- Add `--version` and `--dry-run` flags to all four binaries
  (`feat(cli)`, [`d973795`](https://github.com/joao00001/pg-regression-radar/commit/d973795)).

### CI/CD & Quality

- Add a real `kind` + CloudNativePG cluster e2e validation for `cmd/manager`
  (`.github/workflows/e2e-kind.yml`): a real cluster, a real CloudNativePG
  operator and `Cluster`, the Helm chart, and a `PostgresWatch` reading its
  DSN from the CloudNativePG-generated Secret
  (`ci(e2e)`, PR [#37](https://github.com/joao00001/pg-regression-radar/pull/37), [`66261fb`](https://github.com/joao00001/pg-regression-radar/commit/66261fb)).
- Document and enforce a PostgreSQL 16/17/18 + EDB Postgres Advanced/Extended
  Server support matrix in CI, including a matrixed integration-test job
  (`docs(support-matrix)`, [`ae93e47`](https://github.com/joao00001/pg-regression-radar/commit/ae93e47)).
- Expand e2e coverage for recently-landed features against a real
  PostgreSQL instance — landed iteratively across two commits
  (`test(e2e)`, [`30b63fe`](https://github.com/joao00001/pg-regression-radar/commit/30b63fe) and
  PR [#42](https://github.com/joao00001/pg-regression-radar/pull/42), [`2e57051`](https://github.com/joao00001/pg-regression-radar/commit/2e57051)).
- Use structurally distinct probe queries in e2e tests so
  `pg_stat_statements` can't merge them into one `queryid`
  (`fix(e2e)`, PR [#29](https://github.com/joao00001/pg-regression-radar/pull/29), [`a6e82a4`](https://github.com/joao00001/pg-regression-radar/commit/a6e82a4)).
- Resolve `golangci-lint` findings and pin a patched Go toolchain version in
  CI (`fix(ci)`, PR [#28](https://github.com/joao00001/pg-regression-radar/pull/28), [`2c50107`](https://github.com/joao00001/pg-regression-radar/commit/2c50107)).

### Documentation

- Add a structured `docs/` site built with MkDocs Material, slim down
  `README.md` to a quick-start pointer at it
  (`docs`, [`4a22bbc`](https://github.com/joao00001/pg-regression-radar/commit/4a22bbc)), and follow-on styling/nav
  fixes: true black/white palette with backdrop blur
  ([`c673b27`](https://github.com/joao00001/pg-regression-radar/commit/c673b27)), transparent tabs bar
  ([`fffe907`](https://github.com/joao00001/pg-regression-radar/commit/fffe907)), thinner active-tab underline
  ([`c02fffe`](https://github.com/joao00001/pg-regression-radar/commit/c02fffe)), an Installation page plus
  active-tab contrast fix ([`068eff5`](https://github.com/joao00001/pg-regression-radar/commit/068eff5)), collapsing
  overflowing nav tabs into a real hover mega-menu across four follow-up
  fixes ([`a4f86d5`](https://github.com/joao00001/pg-regression-radar/commit/a4f86d5),
  [`fd60fe9`](https://github.com/joao00001/pg-regression-radar/commit/fd60fe9),
  [`a5f1d79`](https://github.com/joao00001/pg-regression-radar/commit/a5f1d79),
  [`c9454b1`](https://github.com/joao00001/pg-regression-radar/commit/c9454b1)).
- Move `.github/BRANCH_PROTECTION.md`'s content into the docs site and
  delete the standalone file
  (`docs(ci)`, [`e474939`](https://github.com/joao00001/pg-regression-radar/commit/e474939); housekeeping merge/delete
  [`6175a0f`](https://github.com/joao00001/pg-regression-radar/commit/6175a0f),
  [`05d4f40`](https://github.com/joao00001/pg-regression-radar/commit/05d4f40)).
- Document least-privilege PostgreSQL role guidance for `--dsn`
  (`docs`, [`2dbc330`](https://github.com/joao00001/pg-regression-radar/commit/2dbc330)).
- Document the `PostgresWatch`/`DeploySource`/`PerformanceRegression`
  `v1alpha1` CRD compatibility policy
  (`docs(api)`, [`5a4a744`](https://github.com/joao00001/pg-regression-radar/commit/5a4a744); review-nit follow-up
  [`dccabcd`](https://github.com/joao00001/pg-regression-radar/commit/dccabcd)).
- Fix the Flux Provider authentication example in the webhooks doc to use
  the `headers` field, matching the new webhook-token auth above
  (`docs(webhooks)`, [`1196f20`](https://github.com/joao00001/pg-regression-radar/commit/1196f20)).
- Fix a typo (`fix(doc)`, [`b749609`](https://github.com/joao00001/pg-regression-radar/commit/b749609) — originally
  committed as `fiz(doc)`, a typo in the commit type itself).

### Dependencies & Chores

- Weekly Dependabot bumps to five `github-actions` dependencies:
  `actions/setup-python` 5→7 ([`5304ae3`](https://github.com/joao00001/pg-regression-radar/commit/5304ae3)),
  `actions/upload-pages-artifact` 3→5 ([`73c5383`](https://github.com/joao00001/pg-regression-radar/commit/73c5383)),
  `actions/deploy-pages` 4→5 ([`bf75348`](https://github.com/joao00001/pg-regression-radar/commit/bf75348)),
  `actions/upload-artifact` 4→7 ([`e52fab1`](https://github.com/joao00001/pg-regression-radar/commit/e52fab1)),
  `actions/download-artifact` 4→8 ([`9ea1bab`](https://github.com/joao00001/pg-regression-radar/commit/9ea1bab)).
- Fix `dependabot.yml` formatting
  (`fix`, [`edcb2eb`](https://github.com/joao00001/pg-regression-radar/commit/edcb2eb); merged back in via
  [`c1e8543`](https://github.com/joao00001/pg-regression-radar/commit/c1e8543)).

## [0.1.0]

MVP: Collector + Ingester + Correlation Engine + Slack alerting + Helm
chart, plus Argo Rollouts/Flux deploy-source support and the real
`PostgresWatch`/`DeploySource`/`PerformanceRegression` CRD-driven
controller-runtime mode — see [`docs/roadmap.md`](docs/roadmap.md#feature-roadmap)
for what's shipped since. Predates this file; not reconstructed here since
`git-cliff`'s useful range starts at this tag.
