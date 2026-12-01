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

package attribution_test

import (
	"math"
	"testing"

	"github.com/joao00001/pg-regression-radar/internal/attribution"
	"github.com/joao00001/pg-regression-radar/internal/attribution/sim"
)

// The lead of a regression is the query that was made slower, not any other
// rejected unit.
func TestLeadIsTheQueryThatRegressed(t *testing.T) {
	const queries, target = 50, 7
	w := sim.World{Seed: 3, Queries: queries, Canary: true, Deploy: sim.Effect{Fraction: 1.0 / queries, Offset: target, Factor: 37}}
	units, ev, d, _ := w.Generate()
	a := attribution.Assess(attribution.Config{}, units, ev, d)

	lead, ok := a.Lead()
	if !ok {
		t.Fatalf("no lead for a deploy that made one query 37x slower: health %s", a.Health)
	}
	if lead.Key != units[target].Key {
		t.Fatalf("lead is %q, want the regressed query %q", lead.Key, units[target].Key)
	}
	if !lead.Rejected || lead.Kind != attribution.KindRegressed {
		t.Fatalf("lead is not a rejected regression: %+v", lead)
	}
	add := func(v attribution.UnitVerdict) float64 { return math.Max(0, v.Ratio-1) * v.ImpactShare }
	for _, v := range a.Units {
		if v.Rejected && add(v) > add(lead) {
			t.Fatalf("unit %q adds more (%.4f) than the lead (%.4f)", v.Key, add(v), add(lead))
		}
	}
}

// A deploy with nothing rejected has no lead, and Lead never invents one.
func TestLeadNeedsARejectedUnit(t *testing.T) {
	if _, ok := (attribution.Assessment{}).Lead(); ok {
		t.Fatal("an empty assessment has a lead")
	}
	a := attribution.Assessment{Units: []attribution.UnitVerdict{{Key: "q", Ratio: 5, ImpactShare: 0.5}}}
	if _, ok := a.Lead(); ok {
		t.Fatal("a unit that was not rejected was taken as the lead")
	}
}

// The lead does not depend on the order the units come in.
func TestLeadTiesGoToTheSmallerKey(t *testing.T) {
	u := func(key string) attribution.UnitVerdict {
		return attribution.UnitVerdict{Key: key, Rejected: true, Ratio: 3, ImpactShare: 0.1}
	}
	for _, order := range [][]string{{"b", "a", "c"}, {"c", "b", "a"}, {"a", "c", "b"}} {
		var a attribution.Assessment
		for _, k := range order {
			a.Units = append(a.Units, u(k))
		}
		if lead, _ := a.Lead(); lead.Key != "a" {
			t.Fatalf("order %v: lead %q, want a", order, lead.Key)
		}
	}
}

// The lead is the unit adding the most database time, which is the ratio over 1
// times the share: a mild slowdown of a big query beats a large one of a small query.
func TestLeadIsTheOneThatAddsMost(t *testing.T) {
	a := attribution.Assessment{Units: []attribution.UnitVerdict{
		{Key: "steep-but-small", Rejected: true, Ratio: 10, ImpactShare: 0.01}, // adds 0.09
		{Key: "mild-but-big", Rejected: true, Ratio: 1.5, ImpactShare: 0.5},    // adds 0.25
		{Key: "middling", Rejected: true, Ratio: 2, ImpactShare: 0.1},          // adds 0.10
		{Key: "not-rejected", Ratio: 50, ImpactShare: 0.9},                     // never counts
	}}
	lead, ok := a.Lead()
	if !ok || lead.Key != "mild-but-big" {
		t.Fatalf("lead = %q (ok %v), want mild-but-big", lead.Key, ok)
	}
}
