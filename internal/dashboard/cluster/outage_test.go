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

package cluster

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"log/slog"
	"net"
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	apierrors "k8s.io/apimachinery/pkg/api/errors"
	"k8s.io/apimachinery/pkg/runtime/schema"
)

// What the dashboard does while the manager is down but its pod is still there: the
// forward comes up (the local port listens) and the manager does not answer. This is
// what an OOM-killed or restarting manager looks like from here.

// safeLog is a logger whose lines can be read while the supervisor still writes.
type safeLog struct {
	mu  sync.Mutex
	buf bytes.Buffer
}

func (l *safeLog) Write(p []byte) (int, error) {
	l.mu.Lock()
	defer l.mu.Unlock()
	return l.buf.Write(p)
}
func (l *safeLog) logger() *slog.Logger {
	return slog.New(slog.NewTextHandler(l, &slog.HandlerOptions{Level: slog.LevelInfo}))
}
func (l *safeLog) String() string       { l.mu.Lock(); defer l.mu.Unlock(); return l.buf.String() }
func (l *safeLog) count(sub string) int { return strings.Count(l.String(), sub) }

// silentManager answers Verify with "no answer" until it is told to answer.
type silentManager struct{ up atomic.Bool }

func (m *silentManager) verify(context.Context, string) error {
	if m.up.Load() {
		return nil
	}
	return fmt.Errorf("%w: EOF on 127.0.0.1:%d", ErrUnreachable, 40000+time.Now().Nanosecond()%1000) // a different port every time, as a real forward gives
}

func outageSupervisor(t *testing.T, m *silentManager, log *slog.Logger) (*Supervisor, *fakeDialer) {
	t.Helper()
	_, port := backendServer(t)
	d := newFakeDialer(port)
	s := &Supervisor{
		Find:       func(context.Context) (Target, error) { return Target{Namespace: "n", Pod: "p0", Port: 8083}, nil },
		Dial:       d,
		Verify:     m.verify,
		Log:        log,
		MinBackoff: 10 * time.Millisecond, MaxBackoff: 80 * time.Millisecond, Recheck: time.Hour,
	}
	return s, d
}

// A forward that is up is not a manager that answers: until it does, the dashboard is
// not connected and says so, instead of serving requests that will fail.
func TestSupervisorIsNotConnectedUntilTheManagerAnswers(t *testing.T) {
	m := &silentManager{}
	s, _ := outageSupervisor(t, m, nil)
	startSupervisor(t, s)

	time.Sleep(150 * time.Millisecond)
	if st := s.State(); st.Status == StatusConnected {
		t.Fatalf("connected to a manager that never answered: %+v", st)
	}
	rec := get(t, s.Handler(), "/observe/v1/overview")
	if rec.Code != http.StatusServiceUnavailable {
		t.Fatalf("a request was proxied to a manager that does not answer: %d %s", rec.Code, rec.Body)
	}

	m.up.Store(true)
	waitFor(t, "connected once the manager answers", func() bool { return s.State().Status == StatusConnected })
	if rec := get(t, s.Handler(), "/observe/v1/overview"); rec.Code != http.StatusOK {
		t.Fatalf("not served after the manager came back: %d %s", rec.Code, rec.Body)
	}
}

// While the manager is down the attempts get further apart, instead of repeating at
// the shortest wait, which is what flooded the log: a forward that came up reset it.
func TestSupervisorBacksOffWhileTheManagerIsDown(t *testing.T) {
	m := &silentManager{}
	s, d := outageSupervisor(t, m, nil)
	startSupervisor(t, s)

	time.Sleep(600 * time.Millisecond)
	// Waits of 10, 20, 40, then 80 ms: about 8 attempts in 600 ms. Without growing, 60.
	if n := d.callCount(); n < 3 || n > 15 {
		t.Fatalf("%d attempts in 600 ms: the wait between them is not growing as it should", n)
	}
}

// An outage is one line, and "connected" is said only when it is true.
func TestSupervisorSaysItOnceWhileTheManagerIsDown(t *testing.T) {
	m := &silentManager{}
	var log safeLog
	s, _ := outageSupervisor(t, m, log.logger())
	startSupervisor(t, s)

	time.Sleep(400 * time.Millisecond)
	if n := log.count("connected to the manager"); n != 0 {
		t.Fatalf("said connected %d times to a manager that never answered:\n%s", n, log.String())
	}
	if n := log.count("cannot reach the manager"); n != 1 {
		t.Fatalf("the same outage was reported %d times, want once:\n%s", n, log.String())
	}

	m.up.Store(true)
	waitFor(t, "connected", func() bool { return s.State().Status == StatusConnected })
	waitFor(t, "the line that says so", func() bool { return log.count("connected to the manager") > 0 })
	if n := log.count("connected to the manager"); n != 1 {
		t.Fatalf("said connected %d times, want once:\n%s", n, log.String())
	}
}

// Only a missing answer is "wait and try again"; a manager that answers with an API this
// dashboard cannot read is still incompatible (TestSupervisorIncompatibleManager).
func TestCheckVersionTellsNoAnswerFromIncompatible(t *testing.T) {
	gone := httptest.NewServer(http.NotFoundHandler())
	hostport := strings.TrimPrefix(gone.URL, "http://")
	gone.Close() // nothing listens there any more
	if err := CheckVersion(context.Background(), hostport, []string{"v1"}); !errors.Is(err, ErrUnreachable) {
		t.Errorf("a refused connection: %v, want ErrUnreachable", err)
	}

	unavailable := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(http.StatusServiceUnavailable) }))
	defer unavailable.Close()
	if err := CheckVersion(context.Background(), strings.TrimPrefix(unavailable.URL, "http://"), []string{"v1"}); !errors.Is(err, ErrUnreachable) {
		t.Errorf("a 503: %v, want ErrUnreachable", err)
	}

	missing := httptest.NewServer(http.NotFoundHandler())
	defer missing.Close()
	if err := CheckVersion(context.Background(), strings.TrimPrefix(missing.URL, "http://"), []string{"v1"}); errors.Is(err, ErrUnreachable) {
		t.Errorf("a 404 is a manager without the Observe API, not a missing answer: %v", err)
	}
}

// The hint about the port-forward permission is for a permission failure, not for a
// connection that dropped because the manager went away.
func TestForwardErrorHintsAtPermissionOnlyWhenDenied(t *testing.T) {
	tgt := Target{Namespace: "pgrr-lab", Pod: "m"}
	lost := forwardError(errors.New("lost connection to pod"), tgt).Error()
	if strings.Contains(lost, "create pods/portforward") {
		t.Errorf("a dropped connection was blamed on permissions: %s", lost)
	}
	denied := forwardError(apierrors.NewForbidden(schema.GroupResource{Resource: "pods/portforward"}, "m", errors.New("no")), tgt).Error()
	if !strings.Contains(denied, "create pods/portforward") {
		t.Errorf("a forbidden error lost its hint: %s", denied)
	}
}

// The real check, against what a port-forward to a dead manager does: the local port
// accepts the connection and then it is closed with nothing said.
func TestSupervisorWithTheRealCheckAgainstAClosedConnection(t *testing.T) {
	var up atomic.Bool
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if !up.Load() {
			conn, _, err := w.(http.Hijacker).Hijack()
			if err == nil {
				_ = conn.Close()
			}
			return
		}
		_, _ = w.Write([]byte(`{"supported":["v1"]}`))
	}))
	t.Cleanup(srv.Close)
	_, port, _ := net.SplitHostPort(strings.TrimPrefix(srv.URL, "http://"))
	p, _ := strconv.Atoi(port)

	s := &Supervisor{
		Find:       func(context.Context) (Target, error) { return Target{Namespace: "n", Pod: "p0", Port: 8083}, nil },
		Dial:       newFakeDialer(p),
		Verify:     func(ctx context.Context, hp string) error { return CheckVersion(ctx, hp, []string{"v1"}) },
		MinBackoff: 10 * time.Millisecond, MaxBackoff: 40 * time.Millisecond, Recheck: time.Hour,
	}
	startSupervisor(t, s)

	waitFor(t, "to notice the manager is not answering", func() bool {
		st := s.State()
		return st.Status != StatusConnected && strings.Contains(st.Error, "did not answer")
	})
	if st := s.State(); st.Status == StatusIncompatible {
		t.Fatalf("a manager that does not answer was called incompatible: %+v", st)
	}

	up.Store(true)
	waitFor(t, "connected once it answers", func() bool { return s.State().Status == StatusConnected })
}
