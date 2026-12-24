package main

import (
	"encoding/json"
	"maps"
	"path/filepath"
	"regexp"
	"slices"
	"strings"

	"github.com/tmc/cc"
)

// Only these fields cross the boundary to the server.
type snapshot struct {
	Repo       string  `json:"repo"`
	Agents     []agent `json:"agents"`
	Unresolved int     `json:"unresolved"`
}

type agent struct {
	ID     string             `json:"id"`
	Name   string             `json:"name"`
	Parent string             `json:"parent,omitempty"`
	Start  int64              `json:"start"`
	End    int64              `json:"end"`
	Edits  []edit             `json:"edits"`
	Seen   []string           `json:"seen"`
	Sends  []send             `json:"sends"`
	Tools  []tool             `json:"tools"`
	Usage  []map[string]int64 `json:"usage"`

	calls  map[string]bool
	totals map[string]map[string]int64
	hashes map[string]bool
}

type edit struct {
	Path string `json:"path"`
	Time int64  `json:"time"`
}

type send struct {
	To   string `json:"to"`
	Time int64  `json:"time"`
}

type tool struct {
	Time   int64  `json:"time"`
	Kind   string `json:"kind"`
	Failed *bool  `json:"failed"`
}

type recipient struct{ root, name string }
type collector struct {
	repo   string
	roots  []string
	agents map[string]*agent
	order  []*agent
	names  map[recipient]string
}

func (c *collector) reset() {
	c.agents = make(map[string]*agent)
	c.order = nil
	c.names = make(map[recipient]string)
}

func (c *collector) agent(id, parent string, t int64) *agent {
	if a := c.agents[id]; a != nil {
		a.Start = min(a.Start, t)
		a.End = max(a.End, t)
		return a
	}
	harness, key, _ := strings.Cut(id, "/")
	name := "Claude " + key[max(0, len(key)-8):]
	if harness == "codex" {
		name = "Codex " + key[max(0, len(key)-8):]
	} else if parent != "" {
		name = strings.TrimPrefix(id, parent+"/")
	}
	a := &agent{
		ID: id, Name: name, Parent: parent, Start: t, End: t,
		Edits: []edit{}, Tools: []tool{}, Usage: []map[string]int64{},
		calls: map[string]bool{}, totals: map[string]map[string]int64{}, hashes: map[string]bool{},
	}
	c.order = append(c.order, a)
	c.agents[id] = a
	return a
}

func (c *collector) name(root, name, id string) {
	k := recipient{root, name}
	if prev, ok := c.names[k]; ok && prev != id {
		id = ""
	}
	c.names[k] = id
}

// Resolve after reading all files. A worker's first send can precede its
// registration in the lead's transcript.
func (c *collector) snapshot() snapshot {
	s := snapshot{Repo: c.repo, Agents: []agent{}}
	names := map[string]string{}
	for k, id := range c.names {
		if id != "" && k.name != "team-lead" && (names[id] == "" || k.name < names[id]) {
			names[id] = k.name
		}
	}
	for _, a := range c.order {
		b := *a
		if name := names[a.ID]; name != "" {
			b.Name = name
		}
		b.Seen = slices.Sorted(maps.Keys(a.hashes))
		if b.Seen == nil {
			b.Seen = []string{}
		}
		b.Sends = []send{}
		root := a.Parent
		if root == "" {
			root = a.ID
		}
		for _, msg := range a.Sends {
			id := c.names[recipient{root, msg.To}]
			if c.agents[id] == nil {
				s.Unresolved++
				continue
			}
			b.Sends = append(b.Sends, send{id, msg.Time})
		}
		s.Agents = append(s.Agents, b)
	}
	return s
}

func (c *collector) relative(path string) string {
	if !filepath.IsAbs(path) {
		return ""
	}
	p, err := resolve(path)
	if err != nil {
		return ""
	}
	for _, root := range c.roots {
		if rel, err := filepath.Rel(root, p); err == nil && filepath.IsLocal(rel) {
			return filepath.ToSlash(rel)
		}
	}
	return ""
}

func (c *collector) edit(a *agent, path string, t int64) {
	if p := c.relative(path); p != "" && p != "." {
		a.Edits = append(a.Edits, edit{p, t})
	}
}

var oid = regexp.MustCompile(`\b[0-9a-f]{40}\b`)

func (a *agent) observe(text string) {
	for _, h := range oid.FindAllString(text, -1) {
		a.hashes[strings.Clone(h)] = true
	}
}

func (a *agent) record(id, kind string, t int64, failed *bool) bool {
	if id != "" {
		if a.calls[id] {
			return false
		}
		a.calls[id] = true
	}
	a.Tools = append(a.Tools, tool{t, kind, failed})
	return true
}

func (c *collector) complete(a *agent, b cc.ContentBlock, t int64, failed bool, output string) {
	kind := "other"
	switch b.Name {
	case "Edit", "MultiEdit", "Write", "apply_patch":
		kind = "edit"
	case "Bash", "exec_command", "shell", "shell_command":
		kind = "shell"
	case "Task", "Agent", "spawn_agent":
		kind = "delegate"
	case "SendMessage":
		kind = "send"
	case "Read":
		kind = "read"
	case "Grep", "Glob", "WebSearch":
		kind = "search"
	case "WebFetch":
		kind = "fetch"
	}
	if !a.record(b.ID, kind, t, &failed) || failed {
		return
	}
	switch kind {
	case "edit":
		c.edit(a, b.InputPath(), t)
	case "shell":
		a.observe(output)
	case "send":
		var in struct{ To, Recipient string }
		json.Unmarshal(b.Input, &in)
		if in.To == "" {
			in.To = in.Recipient
		}
		a.Sends = append(a.Sends, send{in.To, t})
	}
}

type counts struct {
	Input  *int64 `json:"input_tokens"`
	Output *int64 `json:"output_tokens"`
	Write  *int64 `json:"cache_creation_input_tokens"`
	Read   *int64 `json:"cache_read_input_tokens"`
	Cached *int64 `json:"cached_input_tokens"`
}

// Claude repeats per-message counters. Codex reports a cumulative total
// including cache reads. Missing counters stay unknown.
func (a *agent) tokens(key string, t int64, v counts, codex bool) {
	if key == "" {
		return
	}
	if codex {
		v.Read = v.Cached
		if v.Input != nil && v.Read != nil && *v.Read >= 0 && *v.Read <= *v.Input {
			n := *v.Input - *v.Read
			v.Input = &n
		} else {
			v.Input = nil
		}
	}
	prev := a.totals[key]
	if prev == nil {
		prev = map[string]int64{}
		a.totals[key] = prev
	}
	delta := map[string]int64{}
	for field, p := range map[string]*int64{"input": v.Input, "output": v.Output, "read": v.Read, "write": v.Write} {
		if p == nil || *p < 0 {
			continue
		}
		if old, ok := prev[field]; !ok || *p > old {
			delta[field] = *p - old
			prev[field] = *p
		}
	}
	if len(delta) > 0 {
		delta["time"] = t
		a.Usage = append(a.Usage, delta)
	}
}
