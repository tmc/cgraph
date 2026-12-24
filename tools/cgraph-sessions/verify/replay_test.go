// Package verify checks the session collector through its command line.
package verify

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/tmc/fuzztape"
	"github.com/tmc/fuzztape-ext/difftest"
	"github.com/tmc/fuzztape-ext/mutant"
)

type commands struct{ collector, observer string }

func build(t testing.TB, dir, pkg string) string {
	t.Helper()
	path := filepath.Join(t.TempDir(), "command")
	args := []string{"build", "-mod=readonly", "-o", path}
	if dir == ".." && os.Getenv("CGRAPH_COVER_DIR") != "" {
		args = append(args, "-cover")
	}
	cmd := exec.Command("go", append(args, pkg)...)
	cmd.Dir = dir
	if b, err := cmd.CombinedOutput(); err != nil {
		t.Fatalf("build %s: %v\n%s", pkg, err, b)
	}
	return path
}

func run(path string, input []byte, args ...string) ([]byte, error) {
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, path, args...)
	if dir := os.Getenv("CGRAPH_COVER_DIR"); dir != "" {
		cmd.Env = append(os.Environ(), "GOCOVERDIR="+dir)
	}
	cmd.Stdin = bytes.NewReader(input)
	var stderr bytes.Buffer
	cmd.Stderr = &stderr
	b, err := cmd.Output()
	if err != nil {
		return nil, fmt.Errorf("%s: %w: %s", path, err, stderr.Bytes())
	}
	return b, nil
}

type tool struct {
	Kind   string
	Failed *bool
	Time   int64
}

type edit struct {
	Path string
	Time int64
}

type observation struct {
	ID, Parent string
	Start, End int64
	Tools      []tool
	Edits      []edit
	Seen       []string
	Usage      []map[string]int64
}

func (c commands) collect(log []byte, replay bool) (observation, error) {
	var zero observation
	dir, err := os.MkdirTemp("", "session-")
	if err != nil {
		return zero, err
	}
	defer os.RemoveAll(dir)
	path := filepath.Join(dir, "log.jsonl")
	if err := os.WriteFile(path, log, 0600); err != nil {
		return zero, err
	}
	var input []byte
	mode := path
	if replay {
		mode = "-observe"
		input, err = run(c.observer, nil, "-replay", path)
		if err != nil {
			return zero, err
		}
	}
	data, err := run(c.collector, input, "-repo", "shop", "-root", "/shop", mode)
	if err != nil {
		return zero, err
	}
	if bytes.Contains(data, []byte("PRIVATE")) {
		return zero, fmt.Errorf("transcript text in snapshot")
	}
	var s struct {
		Repo       string
		Agents     []observation
		Unresolved int
	}
	if err := json.Unmarshal(data, &s); err != nil {
		return zero, err
	}
	if s.Repo != "shop" || len(s.Agents) != 1 || s.Unresolved != 0 {
		return zero, fmt.Errorf("unexpected snapshot %s", data)
	}
	// A single corpus input may check several prefixes. Keep the last
	// snapshot, and for differential tests only the candidate output.
	if dst := os.Getenv("CGRAPH_SEED_SNAPSHOT"); dst != "" && (replay || c.observer == "") {
		if err := os.WriteFile(dst, data, 0600); err != nil {
			return zero, fmt.Errorf("save seed snapshot: %w", err)
		}
	}
	return s.Agents[0], nil
}

func (a observation) String() string { b, _ := json.Marshal(a); return string(b) }

const epoch = 1700000000

func stamp(i int) string { return time.Unix(epoch+int64(i), 0).UTC().Format(time.RFC3339) }

type call struct {
	Name, Path string
	Failed     bool
}

type trace []call

func generate(t *fuzztape.Tape) trace {
	names := []string{"Edit", "Write", "Read", "Bash", "Grep"}
	paths := []string{"/shop/a.go", "/shop/b.go", "/else/PRIVATE.go"}
	calls := make(trace, 1+t.Byte()%6)
	for i := range calls {
		// One byte covers all 30 combinations, even on a short tape.
		n := int(t.Byte())
		calls[i] = call{names[n%5], paths[n/5%3], n/15%2 == 1}
	}
	return calls
}

const hash = "abcdef0123456789abcdef0123456789abcdef01"

func (calls trace) log() []byte {
	var b bytes.Buffer
	for i, c := range calls {
		fmt.Fprintf(&b, `{"timestamp":%q,"cwd":"/shop","sessionId":"s","type":"assistant","message":{"role":"assistant","content":[{"type":"tool_use","id":"c%d","name":%q,"input":{"file_path":%q,"command":"PRIVATE"}}]}}
`, stamp(2*i), i, c.Name, c.Path)
		fmt.Fprintf(&b, `{"timestamp":%q,"cwd":"/shop","sessionId":"s","type":"user","message":{"role":"user","content":[{"type":"tool_result","tool_use_id":"c%d","is_error":%t,"content":"PRIVATE %s"}]}}
`, stamp(2*i+1), i, c.Failed, hash)
	}
	return b.Bytes()
}

// Restrict the comparison to single-agent events present in both formats.
// Check the two implementations against an independent expected result.
func model(calls trace) (observation, bool) {
	a := observation{ID: "claude/s", Start: epoch, End: epoch + int64(2*len(calls)-1), Tools: []tool{}, Edits: []edit{}, Seen: []string{}, Usage: []map[string]int64{}}
	kinds := map[string]string{"Edit": "edit", "Write": "edit", "Read": "read", "Bash": "shell", "Grep": "search"}
	for i, c := range calls {
		at := epoch + int64(2*i+1)
		a.Tools = append(a.Tools, tool{kinds[c.Name], &c.Failed, at})
		if c.Failed {
			continue
		}
		if (c.Name == "Edit" || c.Name == "Write") && strings.HasPrefix(c.Path, "/shop/") {
			a.Edits = append(a.Edits, edit{filepath.Base(c.Path), at})
		}
		if c.Name == "Bash" {
			a.Seen = []string{hash}
		}
	}
	return a, true
}

func replayCase(t testing.TB) difftest.Case[trace, observation] {
	c := commands{build(t, "..", "."), build(t, ".", "github.com/tmc/cc/cmd/ccobserve")}
	return difftest.Case[trace, observation]{
		Name: "replay", Gen: generate, Describe: func(in trace) string { return fmt.Sprint(in) },
		Reference: func(in trace) (observation, error) { return c.collect(in.log(), false) },
		Model:     model,
		Candidate: func(in trace) (observation, error) { return c.collect(in.log(), true) },
		Compare:   difftest.DeepEqual[observation],
	}
}

func replayMachine(t testing.TB) fuzztape.Machine[struct{}] {
	m := replayCase(t).Machine()
	m.Name = "FuzzReplay"
	return m
}
func TestReplay(t *testing.T) { replayMachine(t).Run(t, 32) }
func FuzzReplay(f *testing.F) {
	f.Add([]byte{1, 2, 3, 4, 5, 6, 7, 8})
	replayMachine(f).Fuzz(f)
}

func TestDroppedResult(t *testing.T) {
	c := replayCase(t)
	good := c.Machine()
	replay := c.Candidate
	c.Candidate = func(in trace) (observation, error) {
		a, err := replay(in)
		if len(a.Tools) > 0 {
			a.Tools = a.Tools[1:]
		}
		return a, err
	}
	mutant.Require(t, good, 4, 1, mutant.Plant[struct{}]{Name: "drop first tool result", Machine: c.Machine(), Fails: difftest.Fails(difftest.Mismatch)})
}
