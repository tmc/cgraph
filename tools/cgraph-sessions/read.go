package main

import (
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"maps"
	"os"
	"slices"
	"time"

	"github.com/tmc/cc"
)

type row struct {
	Type          string
	Timestamp     time.Time
	SessionID     string
	AgentID       string
	Ordinal       *int64
	Payload       json.RawMessage
	ToolUseResult json.RawMessage
	Message       struct {
		ID      string
		Usage   counts
		Content json.RawMessage
	}
}

type header struct {
	ID      string
	Parent  string `json:"parent_thread_id"`
	History int64  `json:"subagent_history_start_ordinal"`
	Source  json.RawMessage
}

func (c *collector) read(path string) error {
	f, err := os.Open(path)
	if err != nil {
		return err
	}
	defer f.Close()
	var h header
	first := true
	pending := map[[2]string]cc.ContentBlock{}
	err = scan(f, func(line []byte) error {
		var r row
		if json.Unmarshal(line, &r) != nil {
			return errors.New("invalid session record")
		}
		start := first
		first = false
		if start && r.Type == "session_meta" {
			if json.Unmarshal(r.Payload, &h) != nil || h.ID == "" {
				return errors.New("invalid Codex header")
			}
			var source struct {
				Subagent struct {
					Spawn struct {
						Parent string `json:"parent_thread_id"`
					} `json:"thread_spawn"`
				}
			}
			if json.Unmarshal(h.Source, &source) == nil && source.Subagent.Spawn.Parent != "" {
				h.Parent = source.Subagent.Spawn.Parent
			}
			if h.Parent != "" {
				h.Parent = "codex/" + h.Parent
			}
		}
		if r.Timestamp.IsZero() {
			return nil
		}
		t := r.Timestamp.Unix()
		if h.ID != "" {
			if !start && (r.Type != "event_msg" || h.History > 0 && (r.Ordinal == nil || *r.Ordinal < h.History)) {
				return nil
			}
			a := c.agent("codex/"+h.ID, h.Parent, t)
			if start {
				return nil
			}
			return c.codex(a, r.Payload, t)
		}
		if r.SessionID == "" || (r.Type != "user" && r.Type != "assistant") {
			return nil
		}
		root := "claude/" + r.SessionID
		id, parent := root, ""
		if r.AgentID != "" {
			id, parent = root+"/"+r.AgentID, root
		}
		a := c.agent(id, parent, t)
		c.name(root, "team-lead", root)
		var worker struct{ Name, AgentID string }
		if json.Unmarshal(r.ToolUseResult, &worker) == nil && worker.Name != "" && worker.AgentID != "" {
			c.name(root, worker.Name, root+"/"+worker.AgentID)
		}
		if r.Type == "assistant" {
			a.tokens(r.Message.ID, t, r.Message.Usage, false)
		}
		m := cc.Message{Content: r.Message.Content}
		for _, b := range m.ContentBlocks() {
			if r.Type == "assistant" && b.Type == "tool_use" && b.ID != "" {
				pending[[2]string{id, b.ID}] = b
			}
			if r.Type != "user" || b.Type != "tool_result" {
				continue
			}
			k := [2]string{id, b.ToolUseID}
			if call, ok := pending[k]; ok {
				delete(pending, k)
				c.complete(a, call, t, b.IsError, b.Content)
			}
		}
		return nil
	})
	if err != nil {
		return fmt.Errorf("%s: %w", path, err)
	}
	return nil
}

// Native completion records distinguish actual changes from proposed patches.
// Replayed response items in a fork are not evidence of new work.
func (c *collector) codex(a *agent, data []byte, t int64) error {
	var e struct {
		Type, Stdout string
		Call         string `json:"call_id"`
		Exit         *int   `json:"exit_code"`
		Success      *bool
		Changes      map[string]json.RawMessage
		Info         struct {
			Total counts `json:"total_token_usage"`
		}
	}
	if json.Unmarshal(data, &e) != nil {
		return errors.New("invalid Codex event")
	}
	var failed *bool
	switch e.Type {
	case "token_count":
		a.tokens("total", t, e.Info.Total, true)
	case "patch_apply_end":
		if e.Success != nil {
			v := !*e.Success
			failed = &v
		}
		if a.record(e.Call, "edit", t, failed) && failed != nil && !*failed {
			for _, path := range slices.Sorted(maps.Keys(e.Changes)) {
				c.edit(a, path, t)
			}
		}
	case "exec_command_end":
		if e.Exit != nil {
			v := *e.Exit != 0
			failed = &v
		}
		if a.record(e.Call, "shell", t, failed) {
			a.observe(e.Stdout)
		}
	}
	return nil
}

// Only decode the fields needed for the graph. Never open transcript paths
// supplied by an event or copy its prompt or response into the snapshot.
func (c *collector) stream(r io.Reader, out string) error {
	c.reset()
	if out != "" {
		if _, err := os.Stat(out); errors.Is(err, os.ErrNotExist) {
			if err := c.publish(out); err != nil {
				return err
			}
		} else if err != nil {
			return err
		}
	}
	err := scan(r, func(line []byte) error {
		var e struct {
			Agent, CWD string
			Session    string          `json:"session_id"`
			Time       time.Time       `json:"timestamp"`
			Event      string          `json:"hook_event_name"`
			Name       string          `json:"tool_name"`
			ID         string          `json:"tool_use_id"`
			Input      json.RawMessage `json:"tool_input"`
			Output     string          `json:"tool_response"`
		}
		if json.Unmarshal(line, &e) != nil {
			return errors.New("invalid ccobserve event")
		}
		if e.Session == "" || e.Time.IsZero() || c.relative(e.CWD) == "" {
			return nil
		}
		var id string
		switch e.Agent {
		case "claude-code":
			id = "claude/" + e.Session
		case "codex":
			id = "codex/" + e.Session
		default:
			return nil
		}
		t := e.Time.Unix()
		a := c.agent(id, "", t)
		if e.Event == "PostToolUse" || e.Event == "PostToolUseFailure" {
			c.complete(a, cc.ContentBlock{ID: e.ID, Name: e.Name, Input: e.Input}, t, e.Event == "PostToolUseFailure", e.Output)
		}
		if out != "" {
			return c.publish(out)
		}
		return nil
	})
	if err != nil {
		return err
	}
	if out == "" {
		return c.publish("")
	}
	return nil
}
