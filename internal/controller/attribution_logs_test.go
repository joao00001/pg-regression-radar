// Copyright 2026 The pg-regression-radar Authors
//
// Licensed under the Apache License, Version 2.0 (the "License");
// you may not use this file except in compliance with the License.
// You may obtain a copy of the License at
//
//     http://www.apache.org/licenses/LICENSE-2.0
//
// Unless required by applicable law or agreed to in writing, software
// distributed under the License is distributed on an "AS IS" BASIS,
// WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
// See the License for the specific language governing permissions and
// limitations under the License.

package controller

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"log/slog"
	"math"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/prometheus/client_golang/prometheus"

	"github.com/joao00001/pg-regression-radar/internal/attribution"
	"github.com/joao00001/pg-regression-radar/internal/attribution/shadow"
	"github.com/joao00001/pg-regression-radar/internal/attribution/sim"
	"github.com/joao00001/pg-regression-radar/internal/collector"
	"github.com/joao00001/pg-regression-radar/internal/reason"
	dto "github.com/joao00001/pg-regression-radar/pkg/apis/v1alpha1"
)

// logCapture is a logger whose lines can be read back while another goroutine
// still writes to it.
type logCapture struct {
	mu  sync.Mutex
	buf bytes.Buffer
}

func (c *logCapture) Write(p []byte) (int, error) {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.buf.Write(p)
}

func (c *logCapture) logger() *slog.Logger {
	return slog.New(slog.NewJSONHandler(c, &slog.HandlerOptions{Level: slog.LevelDebug}))
}

func (c *logCapture) lines() []map[string]any {
	c.mu.Lock()
	defer c.mu.Unlock()
	var out []map[string]any
	for _, l := range strings.Split(strings.TrimSpace(c.buf.String()), "\n") {
		if l == "" {
			continue
		}
		m := map[string]any{}
		if err := json.Unmarshal([]byte(l), &m); err == nil {
			out = append(out, m)
		}
	}
	return out
}

// find returns the first line carrying this reason code.
func (c *logCapture) find(code reason.Code) (map[string]any, bool) {
	for _, m := range c.lines() {
		if m["reason"] == string(code) {
			return m, true
		}
	}
	return nil, false
}

func (c *logCapture) mustFind(t *testing.T, code reason.Code) map[string]any {
	t.Helper()
	m, ok := c.find(code)
	if !ok {
		t.Fatalf("no log line with reason=%s; got %v", code, c.lines())
	}
	return m
}

func TestDeployRegisteredIsLoggedWithItsEvaluationWindow(t *testing.T) {
	cap := &logCapture{}
	tr := newShadowTracker(shadow.New(&replaySource{}, collector.FingerprintQuery, attribution.Config{}), cap.logger(), prometheus.NewRegistry(), "c")
	at := time.Date(2026, 11, 27, 12, 0, 0, 0, time.UTC)
	tr.add(dto.DeployEvent{ID: "d1", Namespace: "shop", App: "checkout", Revision: "abc", Source: "rollouts", Timestamp: at})

	m := cap.mustFind(t, reason.DeployRegistered)
	for k, want := range map[string]string{
		"deploy": "d1", "namespace": "shop", "app": "checkout", "revision": "abc",
		"firstEvaluation": "2026-11-27T12:10:00Z", "lastEvaluation": "2026-11-27T12:45:00Z",
	} {
		if m[k] != want {
			t.Errorf("%s = %v, want %s", k, m[k], want)
		}
	}
}

func TestEvaluationWithoutSamplesIsNotSilent(t *testing.T) {
	cap := &logCapture{}
	tr := newShadowTracker(shadow.New(&replaySource{}, collector.FingerprintQuery, attribution.Config{}), cap.logger(), prometheus.NewRegistry(), "c")
	at := time.Date(2026, 11, 27, 12, 0, 0, 0, time.UTC)
	tr.add(dto.DeployEvent{ID: "d1", Namespace: "shop", App: "checkout", Timestamp: at})
	tr.tick(at.Add(11 * time.Minute))

	deadline := time.Now().Add(5 * time.Second)
	for time.Now().Before(deadline) {
		if _, ok := cap.find(reason.NoSamples); ok {
			break
		}
		time.Sleep(20 * time.Millisecond)
	}
	m := cap.mustFind(t, reason.NoSamples)
	if m["level"] != "WARN" || m["deploy"] != "d1" {
		t.Fatalf("got %v", m)
	}
}

func TestActuationPathsCarryTheirReason(t *testing.T) {
	now := time.Unix(1000, 0)
	run := func(t *testing.T, setup func(*shadowTracker, *fakeActuator), act attribution.Action) *logCapture {
		cap := &logCapture{}
		f := &fakeActuator{}
		tr := actuateTracker(f, true)
		tr.logger = cap.logger()
		if setup != nil {
			setup(tr, f)
		}
		tr.maybeActuate(rolloutDeploy, rec(act, true), now)
		return cap
	}

	t.Run("acted", func(t *testing.T) {
		m := run(t, nil, attribution.ActionHold).mustFind(t, reason.Acted)
		if m["deploy"] != "d1" || m["action"] != "pause" {
			t.Fatalf("got %v", m)
		}
	})
	t.Run("namespace not allowed", func(t *testing.T) {
		m := run(t, func(tr *shadowTracker, _ *fakeActuator) { tr.act.Namespaces = []string{"other"} }, attribution.ActionRollback).
			mustFind(t, reason.NamespaceNotAllowed)
		if m["namespace"] != "shop" {
			t.Fatalf("got %v", m)
		}
	})
	t.Run("paused by annotation", func(t *testing.T) {
		m := run(t, func(tr *shadowTracker, _ *fakeActuator) { tr.act.Paused = func(context.Context) bool { return true } }, attribution.ActionRollback).
			mustFind(t, reason.ActuationPaused)
		if m["level"] != "WARN" {
			t.Fatalf("a paused actuation is worth a warning: %v", m)
		}
	})
	t.Run("not an argo rollout", func(t *testing.T) {
		m := run(t, func(tr *shadowTracker, _ *fakeActuator) {
			tr.act.IsRollout = func(context.Context, dto.DeployEvent) bool { return false }
		}, attribution.ActionHold).mustFind(t, reason.NotArgoRollout)
		if m["source"] != "rollouts" {
			t.Fatalf("got %v", m)
		}
	})
	t.Run("failed", func(t *testing.T) {
		m := run(t, func(_ *shadowTracker, f *fakeActuator) { f.pauseErr = errors.New("forbidden") }, attribution.ActionHold).
			mustFind(t, reason.ActuationFailed)
		if m["level"] != "ERROR" || m["err"] != "forbidden" {
			t.Fatalf("got %v", m)
		}
	})
}

func TestDecisionLinesSayWhyNothingWasExecuted(t *testing.T) {
	for _, c := range []struct {
		name    string
		enforce bool
		want    reason.Code
	}{
		{"shadow", false, reason.ShadowMode},
		{"enforce but below the acting threshold", true, reason.BelowActingThreshold},
	} {
		t.Run(c.name, func(t *testing.T) {
			units, _, dep, _ := sim.World{Seed: 3, Queries: 40}.Generate() // no regression: the decision is "none"
			cap := &logCapture{}
			ev := shadow.NewWithPolicy(replayOf(units), collector.FingerprintQuery, attribution.Config{}, attribution.PolicyConfig{Enforce: c.enforce})
			tr := newShadowTracker(ev, cap.logger(), prometheus.NewRegistry(), "c")
			tr.add(dto.DeployEvent{ID: dep.ID, Timestamp: dep.At})
			tr.tick(dep.At.Add(11 * time.Minute))
			deadline := time.Now().Add(2 * time.Minute)
			for time.Now().Before(deadline) {
				if _, ok := cap.find(c.want); ok {
					return
				}
				time.Sleep(50 * time.Millisecond)
			}
			t.Fatalf("no line with reason=%s; got %v", c.want, cap.lines())
		})
	}
}

// A check after an abort, on a simulated world: with the regression gone the
// abort recovered; with it still there the abort did not help, and the line that
// says so is the breaker's once it opens.
func TestAbortVerificationLinesCarryTheirReason(t *testing.T) {
	verify := func(t *testing.T, factor float64, limit int) *logCapture {
		t.Helper()
		units, _, dep, _ := sim.World{Seed: 3, Queries: 60, Deploy: sim.Effect{Fraction: 0.3, Factor: factor}}.Generate()
		cap := &logCapture{}
		ev := shadow.NewWithPolicy(replayOf(units), collector.FingerprintQuery, attribution.Config{},
			attribution.PolicyConfig{Enforce: true, BreakerLimit: limit})
		tr := newShadowTracker(ev, cap.logger(), prometheus.NewRegistry(), "c")
		job := verifyJob{deploy: shadow.Deploy{ID: dep.ID, At: dep.At}, event: dto.DeployEvent{ID: dep.ID}, acted: dep.At.Add(20 * time.Minute)}
		tr.verifyAbort(job, dep.At.Add(20*time.Minute).Add(verifyAfter))
		return cap
	}

	t.Run("recovered", func(t *testing.T) {
		m := verify(t, 1.0, 2).mustFind(t, reason.AbortRecovered)
		if m["result"] != "recovered" || m["detail"] == "" {
			t.Fatalf("got %v", m)
		}
	})
	t.Run("persisted, breaker still closed", func(t *testing.T) {
		m := verify(t, 3.0, 2).mustFind(t, reason.AbortPersisted)
		if m["result"] != "persisted" {
			t.Fatalf("got %v", m)
		}
	})
	t.Run("persisted and the breaker opens", func(t *testing.T) {
		m := verify(t, 3.0, 1).mustFind(t, reason.BreakerOpen)
		if m["level"] != "WARN" || m["result"] != "persisted" {
			t.Fatalf("got %v", m)
		}
	})
	t.Run("too little data", func(t *testing.T) {
		cap := &logCapture{}
		tr := newShadowTracker(shadow.New(&replaySource{}, collector.FingerprintQuery, attribution.Config{}), cap.logger(), prometheus.NewRegistry(), "c")
		tr.verifyAbort(verifyJob{deploy: shadow.Deploy{ID: "d"}, acted: time.Unix(0, 0)}, time.Unix(3600, 0))
		cap.mustFind(t, reason.AbortUnverifiable)
	})
}

// The ledger the dashboard and /api/v1/attribution/actions show carries the same
// reason code as the log line of the same event, so one search finds both.
func TestActionLedgerEntriesCarryTheLogReason(t *testing.T) {
	now := time.Unix(1000, 0)
	for _, c := range []struct {
		name   string
		setup  func(*shadowTracker, *fakeActuator)
		act    attribution.Action
		result string
		want   reason.Code
	}{
		{"acted", nil, attribution.ActionHold, "done", reason.Acted},
		{"namespace not allowed", func(tr *shadowTracker, _ *fakeActuator) { tr.act.Namespaces = []string{"other"} }, attribution.ActionRollback, "skipped", reason.NamespaceNotAllowed},
		{"paused by annotation", func(tr *shadowTracker, _ *fakeActuator) { tr.act.Paused = func(context.Context) bool { return true } }, attribution.ActionRollback, "skipped", reason.ActuationPaused},
		{"not an argo rollout", func(tr *shadowTracker, _ *fakeActuator) {
			tr.act.IsRollout = func(context.Context, dto.DeployEvent) bool { return false }
		}, attribution.ActionHold, "skipped", reason.NotArgoRollout},
		{"failed", func(_ *shadowTracker, f *fakeActuator) { f.pauseErr = errors.New("forbidden") }, attribution.ActionHold, "failed", reason.ActuationFailed},
	} {
		t.Run(c.name, func(t *testing.T) {
			f := &fakeActuator{}
			ev := shadow.NewWithPolicy(replayOf(nil), collector.FingerprintQuery, attribution.Config{}, attribution.PolicyConfig{Enforce: true})
			tr := newShadowTracker(ev, (&logCapture{}).logger(), prometheus.NewRegistry(), "c")
			tr.withActuation(&ActuateRuntime{Aborter: f, Pauser: f, IsRollout: func(context.Context, dto.DeployEvent) bool { return true }})
			if c.setup != nil {
				c.setup(tr, f)
			}
			tr.maybeActuate(rolloutDeploy, rec(c.act, true), now)
			got := ev.Actions()
			if len(got) != 1 || got[0].Result != c.result || got[0].Reason != string(c.want) {
				t.Fatalf("ledger = %+v, want one %s entry with reason %s", got, c.result, c.want)
			}
		})
	}
}

// The decision line carries what the decision rests on, and a figure that is not a
// number never reaches the log as one.
func TestEvidenceAttrsSayWhichQueryAndHow(t *testing.T) {
	a := attribution.Assessment{
		Tested: 40, Regressed: 1, Coverage: 0.82,
		Units: []attribution.UnitVerdict{
			{Key: "quiet", Ratio: 1, ImpactShare: 0.3},
			{Key: "q3", Rejected: true, Method: "concurrent-control", Grade: attribution.GradeA,
				Ratio: 9, RatioLow: math.NaN(), ImpactShare: 0.004, PostN: 120,
				Flags: []attribution.Flag{attribution.FlagGlobalShift}},
		},
	}
	got := map[string]any{}
	attrs := evidenceAttrs(a)
	for i := 0; i+1 < len(attrs); i += 2 {
		got[attrs[i].(string)] = attrs[i+1]
	}
	for k, want := range map[string]any{"tested": 40, "regressed": 1, "lead": "q3", "leadMethod": "concurrent-control",
		"leadGrade": "A", "leadRatio": 9.0, "leadShare": 0.004, "leadPostSamples": 120} {
		if got[k] != want {
			t.Errorf("%s = %v (%T), want %v", k, got[k], got[k], want)
		}
	}
	if _, has := got["leadRatioLow"]; has {
		t.Error("a NaN lower bound was written instead of left out")
	}
	if flags, _ := got["leadFlags"].([]string); len(flags) != 1 {
		t.Errorf("leadFlags = %v, want the one flag", got["leadFlags"])
	}

	// The same attributes go through the real JSON handler without turning into an error.
	var c logCapture
	c.logger().Info("decision", attrs...)
	line := c.lines()[0]
	if line["lead"] != "q3" || strings.Contains(c.buf.String(), "ERROR") {
		t.Errorf("the log line is wrong: %s", c.buf.String())
	}
}

// With no regression there is no lead, only how much could be tested.
func TestEvidenceAttrsWithoutARegression(t *testing.T) {
	attrs := evidenceAttrs(attribution.Assessment{Tested: 3, Coverage: 0.4})
	for i := 0; i < len(attrs); i += 2 {
		if strings.HasPrefix(attrs[i].(string), "lead") {
			t.Fatalf("a lead field %q without a regression", attrs[i])
		}
	}
	if len(attrs) != 6 {
		t.Fatalf("attrs = %v, want tested, regressed and coverage", attrs)
	}
}

// A decision line for a regression names the query it rests on and how it was
// judged, and one for a clean deploy says only how much could be tested: this is
// what lets a decision that did not act be explained from the log alone.
func TestDecisionLineNamesTheQueryItRestsOn(t *testing.T) {
	decide := func(t *testing.T, w sim.World) map[string]any {
		t.Helper()
		units, _, dep, _ := w.Generate()
		cap := &logCapture{}
		ev := shadow.NewWithPolicy(replayOf(units), collector.FingerprintQuery, attribution.Config{}, attribution.PolicyConfig{})
		tr := newShadowTracker(ev, cap.logger(), prometheus.NewRegistry(), "c")
		tr.add(dto.DeployEvent{ID: dep.ID, Timestamp: dep.At})
		tr.tick(dep.At.Add(29 * time.Minute)) // late enough for the persistence check to have its window
		deadline := time.Now().Add(2 * time.Minute)
		for time.Now().Before(deadline) {
			if m, ok := cap.find(reason.ShadowMode); ok {
				return m
			}
			time.Sleep(50 * time.Millisecond)
		}
		t.Fatalf("no decision line; got %v", cap.lines())
		return nil
	}

	t.Run("a regression", func(t *testing.T) {
		m := decide(t, sim.World{Seed: 3, Queries: 60, Deploy: sim.Effect{Fraction: 0.3, Factor: 3.0}})
		for _, k := range []string{"tested", "regressed", "coverage", "lead", "leadMethod", "leadGrade", "leadRatio", "leadShare", "leadPostSamples"} {
			if _, ok := m[k]; !ok {
				t.Errorf("the decision line has no %q: %v", k, m)
			}
		}
		if m["lead"] == "" {
			t.Errorf("the lead is empty: %v", m)
		}
	})
	t.Run("a clean deploy", func(t *testing.T) {
		m := decide(t, sim.World{Seed: 3, Queries: 40})
		if _, ok := m["tested"]; !ok {
			t.Errorf("no %q on a clean deploy: %v", "tested", m)
		}
		if _, ok := m["lead"]; ok {
			t.Errorf("a lead on a deploy with no regression: %v", m)
		}
	})
}
