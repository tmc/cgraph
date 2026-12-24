package verify

import (
	"bytes"
	"fmt"
	"reflect"
	"testing"

	"github.com/tmc/fuzztape"
)

// Replay each prefix in a fresh process. The model counts fresh input and
// cache reads separately, while the rollout reports their sum as input.
type rollout struct {
	log                 bytes.Buffer
	want                observation
	step                int
	fresh, read, output int64
	counted             bool
	calls               [4]bool
}

func (r *rollout) event(payload string) {
	r.step++
	fmt.Fprintf(&r.log, `{"timestamp":%q,"type":"event_msg","ordinal":%d,"payload":%s}
`, stamp(r.step), r.step+2, payload)
	r.want.End = epoch + int64(r.step)
}

func (r *rollout) tokens(fresh, read, output int64) {
	r.fresh += fresh
	r.read += read
	r.output += output
	r.event(fmt.Sprintf(`{"type":"token_count","info":{"total_token_usage":{"input_tokens":%d,"cached_input_tokens":%d,"output_tokens":%d}}}`, r.fresh+r.read, r.read, r.output))
	delta := map[string]int64{"time": r.want.End}
	for k, n := range map[string]int64{"input": fresh, "read": read, "output": output} {
		if n != 0 || !r.counted {
			delta[k] = n
		}
	}
	if len(delta) > 1 {
		r.want.Usage = append(r.want.Usage, delta)
	}
	r.counted = true
}

func codexMachine(t testing.TB) fuzztape.Machine[*rollout] {
	c := commands{collector: build(t, "..", ".")}
	return fuzztape.Machine[*rollout]{
		Name: "FuzzCodex", MaxOps: 8,
		Init: func(*fuzztape.T) *rollout {
			r := new(rollout)
			fmt.Fprintf(&r.log, `{"timestamp":%q,"type":"session_meta","payload":{"id":"child","parent_thread_id":"lead","subagent_history_start_ordinal":3}}
{"timestamp":%q,"type":"event_msg","ordinal":2,"payload":{"type":"patch_apply_end","success":true,"changes":{"/shop/PRIVATE.go":{}}}}
`, stamp(0), stamp(0))
			r.want = observation{
				ID: "codex/child", Parent: "codex/lead", Start: epoch, End: epoch,
				Tools: []tool{}, Edits: []edit{}, Seen: []string{}, Usage: []map[string]int64{},
			}
			return r
		},
		Ops: []fuzztape.Op[*rollout]{
			{Name: "advance", Apply: func(t *fuzztape.T, r *rollout) {
				r.tokens(int64(t.Byte()), int64(t.Byte()), int64(t.Byte()))
			}},
			{Name: "repeat", When: func(r *rollout) bool { return r.counted }, Apply: func(_ *fuzztape.T, r *rollout) { r.tokens(0, 0, 0) }},
			{Name: "patch", Apply: func(t *fuzztape.T, r *rollout) {
				id := t.Byte() % 4
				outcome := t.Byte() % 3
				success := []string{"true", "false", "null"}[outcome]
				r.event(fmt.Sprintf(`{"type":"patch_apply_end","call_id":"p%d","success":%s,"changes":{"/shop/p%d.go":{}}}`, id, success, id))
				if r.calls[id] {
					return
				}
				r.calls[id] = true
				op := tool{Kind: "edit", Time: r.want.End}
				if outcome != 2 {
					failed := outcome == 1
					op.Failed = &failed
				}
				r.want.Tools = append(r.want.Tools, op)
				if outcome == 0 {
					r.want.Edits = append(r.want.Edits, edit{fmt.Sprintf("p%d.go", id), r.want.End})
				}
			}},
		},
		Check: func(t *fuzztape.T, r *rollout) {
			got, err := c.collect(r.log.Bytes(), false)
			if err != nil {
				t.Fatalf("collect: %v", err)
			}
			if !reflect.DeepEqual(got, r.want) {
				t.Fatalf("after step %d: got %s, want %s", r.step, got, r.want)
			}
		},
	}
}

func TestCodex(t *testing.T) { codexMachine(t).Run(t, 32) }
func FuzzCodex(f *testing.F) {
	f.Add([]byte{0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15})
	codexMachine(f).Fuzz(f)
}
