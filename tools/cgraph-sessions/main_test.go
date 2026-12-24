package main

import (
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"rsc.io/script"
	"rsc.io/script/scripttest"
)

func TestMain(m *testing.M) {
	if os.Getenv("CGRAPH_SESSIONS_TEST_COMMAND") == "1" {
		main()
		return
	}
	os.Exit(m.Run())
}

func TestCommand(t *testing.T) {
	bin, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	env := []string{"COLLECT=" + bin, "CGRAPH_SESSIONS_TEST_COMMAND=1"}
	if dir := os.Getenv("CGRAPH_COVER_DIR"); dir != "" {
		env = append(env, "GOCOVERDIR="+dir)
	}
	scripttest.Test(t, t.Context(), script.NewEngine(), env, "testdata/*.txtar")
}

func TestSnapshot(t *testing.T) {
	root := t.TempDir()
	if err := os.Symlink(t.TempDir(), filepath.Join(root, "outside")); err != nil {
		t.Fatal(err)
	}
	resolved, err := resolve(root)
	if err != nil {
		t.Fatal(err)
	}
	c := collector{repo: "shop", roots: []string{resolved}}
	c.reset()
	for _, tc := range []struct{ path, want string }{
		{"outside/deleted.go", ""}, {"removed/file.go", "removed/file.go"}, {"../other.go", ""},
	} {
		if got := c.relative(filepath.Join(root, tc.path)); got != tc.want {
			t.Errorf("%s: got %q want %q", tc.path, got, tc.want)
		}
	}
	a := c.agent("claude/lead", "", 10)
	c.agent("claude/lead/worker", a.ID, 10)
	c.name(a.ID, "dev", "claude/lead/worker")
	c.name(a.ID, "dev", "claude/lead/other")
	a.Sends = []send{{"dev", 10}}
	out := filepath.Join(root, "out.json")
	if err := os.WriteFile(out, nil, 0644); err != nil {
		t.Fatal(err)
	}
	if err := c.publish(out); err != nil {
		t.Fatal(err)
	}
	st, err := os.Stat(out)
	if err != nil {
		t.Fatal(err)
	}
	if st.Mode().Perm() != 0600 {
		t.Errorf("mode %v", st.Mode())
	}
	data, err := os.ReadFile(out)
	if err != nil {
		t.Fatal(err)
	}
	var s snapshot
	if err := json.Unmarshal(data, &s); err != nil {
		t.Fatal(err)
	}
	if s.Unresolved != 1 || len(s.Agents[0].Sends) != 0 {
		t.Fatal(string(data))
	}
}

func TestObserve(t *testing.T) {
	root := t.TempDir()
	dir, err := resolve(root)
	if err != nil {
		t.Fatal(err)
	}
	c := collector{repo: "shop", roots: []string{dir}}
	out := filepath.Join(root, "out.json")
	events := strings.ReplaceAll(`{"agent":"claude-code","session_id":"s","timestamp":"2026-12-01T00:00:00Z","cwd":"ROOT","hook_event_name":"PostToolUse","tool_name":"Edit","tool_use_id":"a","tool_input":{"file_path":"ROOT/ok.go","new_string":"private"}}
{"agent":"claude-code","session_id":"s","timestamp":"2026-12-01T00:00:00Z","cwd":"ROOT","hook_event_name":"PostToolUseFailure","tool_name":"Edit","tool_use_id":"b","tool_input":{"file_path":"ROOT/bad.go"}}
{"agent":"codex","session_id":"foreign","timestamp":"2026-12-01T00:00:00Z","cwd":"ROOT-other","hook_event_name":"Stop"}
{private`, "ROOT", root)
	if err := c.stream(strings.NewReader(events), out); err == nil || strings.Contains(err.Error(), "private") {
		t.Fatalf("invalid event: %v", err)
	}
	data, err := os.ReadFile(out)
	if err != nil {
		t.Fatal(err)
	}
	var s snapshot
	if err := json.Unmarshal(data, &s); err != nil {
		t.Fatal(err)
	}
	if len(s.Agents) != 1 || len(s.Agents[0].Tools) != 2 || len(s.Agents[0].Edits) != 1 || s.Agents[0].Edits[0].Path != "ok.go" || strings.Contains(string(data), "private") {
		t.Fatal(string(data))
	}
}
