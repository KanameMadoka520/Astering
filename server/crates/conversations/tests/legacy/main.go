//go:build ignore

// Oracle for the rewrite tests only. Never import this into the Rust service.
// The fixture uses a fresh directory, a synthetic fixed clock and no network.
package main

import (
	"context"
	"crypto/aes"
	"crypto/cipher"
	"crypto/rand"
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"time"

	"github.com/KanameMadoka520/Astering/pkg/config"
	"github.com/KanameMadoka520/Astering/pkg/modules/tcyai"
)

const fixtureSecret = "synthetic-conversation-compatibility"
const uid = 71

func check(err error) {
	if err != nil {
		fmt.Fprintln(os.Stderr, "fixture failed")
		os.Exit(1)
	}
}

func seed(dir string, count, turns, owner int, secret string) {
	check(os.MkdirAll(dir, 0700))
	key := sha256.Sum256([]byte("tcymc-ai-settings-v1:" + secret))
	aesBlock, err := aes.NewCipher(key[:])
	check(err)
	aead, err := cipher.NewGCM(aesBlock)
	check(err)
	now := time.Date(2026, 12, 27, 4, 5, 6, 710000000, time.UTC)
	for i := range count {
		id := fmt.Sprintf("018cf7ac-cee6-798d-9888-%012d", i)
		started := now.Add(-time.Duration(i/2) * time.Minute)
		finished := started.Add(279 * time.Second)
		title := fmt.Sprintf("项目归档 %d", i)
		prompt := "关于勘测计划"
		if i%50 == 0 {
			prompt = "关于双语计划"
		}
		if i == 2 {
			title = "汇报 <季节> & 会议"
		}
		reply := "提交后 <A> & <B>；\u2028\n选择⛰︎\u2029 \"时间\""
		result := tcyai.RunResult{
			Reply:        reply,
			SystemPrompt: "synthetic-hidden-symbol",
		}
		if count == 70 && turns == 1 && i == 42 {
			receiptFixture(&result)
		}
		if count == 70 && turns == 1 && i == 43 {
			result.Reply = "潮位勘测安排已确认。"
			result.Model = "lab"
			result.Steps = []tcyai.ModelStep{
				{Round: 1, Started: started, Model: "lab", Text: "正在核对近岸工作记录。", Reasoning: "non-display-sentinel", DurationMS: 182,
					ToolCalls: []tcyai.ToolCall{{ID: "lab", Type: "function", Function: tcyai.FunctionCall{Name: "list_projects", Arguments: "{}"}}},
					Usage:     tcyai.Usage{Input: 412, Output: 77, Reported: true, Reasoning: 51, ReasoningReported: true}},
				{Round: 2, Started: started.Add(time.Second), Model: "lab", Text: result.Reply, DurationMS: 736},
			}
			result.Actions = []tcyai.Action{{Round: 1, Tool: "list_projects", Arguments: "{}", Success: true, DurationMS: 22, Result: `{"title":"蓝岸试验"}`}}
		}
		record := map[string]any{
			"id":       id,
			"title":    title,
			"updated":  started,
			"created":  started,
			"pinned":   i%17 == 0 && i%10 != 0,
			"archived": i%10 == 0,
			"contexts": [][]map[string]string{{{
				"role":    "assistant",
				"content": strings.Repeat("X", 2048),
			}}},
			"turns": []tcyai.ChatTurn{{
				ID:       fmt.Sprintf("048cf7ac-cee6-798d-9888-%012d", i),
				Status:   "completed",
				Prompt:   prompt,
				Started:  started,
				Finished: &finished,
				Steering: []tcyai.SteeringInstruction{{
					Message: "Add Section",
				}},
				Result: result,
			}},
		}
		if count == 70 && turns == 1 && i >= 44 && i <= 49 {
			recoveryFixture(record, i, owner)
		}
		if turns > 1 {
			first := record["turns"].([]tcyai.ChatTurn)[0]
			transcript := make([]tcyai.ChatTurn, turns)
			contexts := make([][]map[string]string, turns)
			for n := range turns {
				item := first
				item.ID = fmt.Sprintf("058cf7ac-cee6-798d-9888-%012d", n)
				item.RequestID = fmt.Sprintf("request-%d", n)
				item.Result.Steps = []tcyai.ModelStep{{Model: "synthetic", Round: 1, Text: item.Result.Reply}}
				switch n % 9 {
				case 2:
					item.Status = "paused"
					item.Result.Pause = "time"
				case 3:
					item.Status = "failed"
					item.Result.ErrorCode = "FAILED"
				case 5:
					item.Status = "stopped"
				}
				if n == turns-1 {
					item.Status = "running"
					item.Finished = nil
					item.Result.Operations = []tcyai.Operation{{Status: "running"}}
				}
				transcript[n] = item
				contexts[n] = []map[string]string{{"role": "user", "content": strings.Repeat("X", 2048)}}
			}
			record["turns"] = transcript
			record["contexts"] = contexts
			record["compacting"] = true
			record["compact_text"] = "draft"
		}
		if i%3 != 0 {
			record["read_through_reply_id"] = ""
		}
		raw, err := json.Marshal(record)
		check(err)
		nonce := make([]byte, aead.NonceSize())
		_, err = rand.Read(nonce)
		check(err)
		blob := aead.Seal(nonce, nonce, raw, []byte(fmt.Sprintf("conversation:%d:%s", owner, id)))
		check(os.WriteFile(filepath.Join(dir, id+".enc"), blob, 0600))
	}
}

// Compare authorization and review independently of provider transport.
// 3 module choices ^ 3 modules × 3 global modes × 4 review policies.
func policyMatrix() {
	type row struct {
		Policy map[string]any  `json:"policy"`
		Review map[string]bool `json:"review"`
	}
	var rows []row
	modes := []string{"off", "read", "write"}
	for i := 0; i < 27; i++ {
		modules := tcyai.ToolModules{ProjectTasks: modes[i%3], Compass: modes[(i/3)%3], Notes: modes[i/9]}
		for _, global := range []string{"read", "write", "delete"} {
			for _, approval := range []string{"auto", "smart", "review", "unattended"} {
				mode := global
				if mode == "delete" {
					mode = "write"
				}
				input := tcyai.RunInput{Mode: mode, AllowDelete: global == "delete", Approval: approval, ToolModules: modules}
				review := make(map[string]bool)
				for _, def := range tcyai.ScopedTools(input) {
					fn := def["function"].(map[string]any)
					name := fn["name"].(string)
					review[name] = tcyai.NeedsReview(name, input)
				}
				rows = append(rows, row{Policy: map[string]any{"tool_modules": modules, "mode": mode, "approval": approval, "allow_delete": input.AllowDelete}, Review: review})
			}
		}
	}
	check(json.NewEncoder(os.Stdout).Encode(rows))
}

func main() {
	if len(os.Args) == 2 && os.Args[1] == "resume" {
		// Marshal the original .81 types. Never connect to a provider. The
		// Rust lab gives this account an ephemeral shared model reference.
		state := tcyai.NewAgentState(context.Background(), tcyai.Connection{
			ID: "mock", Kind: "chat", Model: "lab", BaseURL: "https://synthetic.example.test/v1", Protocol: "openai-chat",
		}, tcyai.RunInput{Mode: "write", Approval: "review", Message: "compatibility continuation", RequestID: "astering-compatibility-resume", WriteProjectIDs: []int64{4}})
		state.OwnerID = 72
		state.Result.Stage = "model"
		state.Result.ErrorCode = "PROVIDER_STREAM_INTERRUPTED"
		state.Result.Budget.Rounds = 2
		state.Result.Budget.Operations = 1
		state.Result.Usage = tcyai.Usage{Input: 70, Output: 9, Reported: true}
		before := "375fe7f7-9126-44ec-88ca-d164e7e99e33"
		state.Result.Actions = []tcyai.Action{{ResultRef: before, Tool: "update_task", Round: 1, Arguments: "{}", Result: `{"saved":true}`, Success: true}}
		state.Result.Operations = []tcyai.Operation{{ID: before, Tool: "update_task", Arguments: "{}", ProjectIDs: []int64{4}, Status: "succeeded", Verified: true, Approved: true, Units: 1}}
		check(json.NewEncoder(os.Stdout).Encode(state))
		return
	}
	if len(os.Args) == 2 && os.Args[1] == "matrix" {
		policyMatrix()
		return
	}

	if len(os.Args) == 2 && os.Args[1] == "tools" {
		tools := tcyai.AllTools("write", true)
		check(json.NewEncoder(os.Stdout).Encode(tools))
		return
	}
	if len(os.Args) != 4 {
		os.Exit(2)
	}
	path, err := filepath.Abs(os.Args[1])
	check(err)
	if !strings.HasPrefix(path, os.TempDir()+"/astering-test-") {
		os.Exit(2)
	}
	// Only used by verify_roundtrip.py. A caller supplies the synthetic
	// account and key of its disposable database, never a service config.
	if os.Args[2] == "rehearsal" {
		owner, err := strconv.Atoi(os.Args[3])
		check(err)
		secret := os.Getenv("LAB_SECRET")
		if owner < 1 || secret == "" || filepath.Dir(filepath.Dir(path)) != os.TempDir() || filepath.Base(path) != "files" {
			os.Exit(2)
		}
		check(os.Mkdir(path, 0700))
		dir := filepath.Join(path, ".tcymc-ai", "conversations", strconv.Itoa(owner))
		seed(dir, 1, 1, owner, secret)
		return
	}
	count, err := strconv.Atoi(os.Args[2])
	check(err)
	detail := os.Args[3] == "detail"
	runCount := 7
	if !detail {
		runCount, err = strconv.Atoi(os.Args[3])
		check(err)
	}
	config.FilesBasePath.Set(path)
	config.ServiceSecret.Set(fixtureSecret)
	dir := filepath.Join(path, ".tcymc-ai", "conversations", strconv.Itoa(uid))
	if count != 0 {
		if _, err := os.Stat(dir); !os.IsNotExist(err) || count > 10000 {
			os.Exit(2)
		}
		turns := 1
		if detail {
			if count != 1 {
				os.Exit(2)
			}
			turns = 1000
		}
		seed(dir, count, turns, uid, fixtureSecret)
	}
	out := json.NewEncoder(os.Stdout)
	if detail {
		var samples []int64
		var item tcyai.Conversation
		for range runCount {
			start := time.Now()
			item, err = tcyai.GetConversation(uid, "018cf7ac-cee6-798d-9888-000000000000")
			check(err)
			samples = append(samples, time.Since(start).Microseconds())
		}
		check(out.Encode(map[string]any{"us": samples, "detail": item}))
		return
	}
	for _, shape := range [][2]string{{"", "all"}, {"双语", "archived"}, {" Add SECtion ", "active"}, {"synthetic-hidden-symbol", "all"}} {
		var samples []int64
		var results []tcyai.ConversationSummary
		for range runCount {
			start := time.Now()
			results, err = tcyai.SearchConversations(uid, shape[0], shape[1])
			check(err)
			samples = append(samples, time.Since(start).Microseconds())
		}
		check(out.Encode(map[string]any{
			"query":   shape[0],
			"scope":   shape[1],
			"us":      samples,
			"results": results,
		}))
	}
}

// Browser-only fixture. Keep the .81 JSON tags, operation IDs and encrypted
// layout. The unrelated provider claim has no corresponding commit.
func receiptFixture(result *tcyai.RunResult) {
	result.Reply = "操作结果以执行回执为准。"
	add := func(tool, args, data string, projects ...int64) {
		id := fmt.Sprintf("018cf7ac-cee6-798d-9888-%012d", 300+len(result.Operations))
		op := tcyai.Operation{ID: id, Tool: tool, Arguments: args, Status: "succeeded", Verified: true, ProjectIDs: projects}
		result.Operations = append(result.Operations, op)
		result.Actions = append(result.Actions, tcyai.Action{ResultRef: id, Tool: tool, Arguments: args, Result: data, Success: true})
	}
	hash := strings.Repeat("a", 64)
	add("insert_chat_image", `{"id":11,"attachment_id":"test"}`, `{"id":11,"project_id":2,"title":"定稿","description":"<img src='https://example.test/never'>"}`, 2)
	add("reorder_view_tasks", `{"project_id":2,"view_id":4,"bucket_id":9,"task_ids":[11,12]}`, `{"project_id":2,"view_id":4,"bucket_id":9,"task_ids":[11,12],"verified":true,"view_kind":"kanban","changed_positions":[],"manual_order_saved":true,"position_recalculated":false,"order_version":"`+hash+`"}`, 2)
	add("remove_project_share", `{"project_id":2,"user_id":17,"username":"observer"}`, `{"project_id":2,"user_id":17,"username":"observer","verified":true,"permission":"none","effective_permission":"read"}`, 2)
	add("save_chat_image_to_drive", `{"source_id":"`+hash+`"}`, `{"source_id":"`+hash+`","content_id":"`+hash+`","verified":true,"drive_file_id":15,"file_name":"接收机.png","reused":true}`)
	add("set_project_background", `{"project_id":2,"source_id":"`+hash+`"}`, `{"project_id":2,"has_background":true,"source_id":"`+hash+`","content_id":"`+hash+`","verified":true,"drive_file_id":15,"file_name":"接收机.png","reused":true}`, 2)
	claim := result.Actions[0]
	claim.ResultRef = "not-committed"
	result.Actions = append(result.Actions, claim)
}

// Browser fixtures run through the same encrypted reader and approval worker
// as application traffic. The provider and tool names exist only in the lab.
func recoveryFixture(record map[string]any, i, owner int) {
	turn := &record["turns"].([]tcyai.ChatTurn)[0]
	turn.Prompt = "把本周的近岸勘测目标调整为七组。"
	turn.Status, turn.Steering, turn.RequestID = "failed", nil, fmt.Sprintf("astering-resume-request-%d", i)
	state := tcyai.NewAgentState(context.Background(), tcyai.Connection{
		ID: "only", Kind: "chat", Model: "local-simulator", BaseURL: "https://synthetic.example.test/v1", Protocol: "openai-chat",
	}, tcyai.RunInput{Mode: "write", Approval: "auto", Message: turn.Prompt, RequestID: turn.RequestID,
		ConnectionID: "only", WriteProjectIDs: []int64{2}})
	state.OwnerID, state.ConversationID = int64(owner), record["id"].(string)
	state.Result.Stage, state.Result.ErrorCode = "model", "MODEL_HTTP_502"
	state.Result.Budget.Rounds = 1
	if i != 44 && i != 47 {
		turn.Status, turn.Finished = "awaiting_approval", nil
		state.Result.Stage, state.Result.ErrorCode, state.Result.Pause = "review", "", "review"
		call := tcyai.ToolCall{ID: "pending-1", Type: "function", Function: tcyai.FunctionCall{Name: "test_only", Arguments: `{"value":7}`}}
		state.Pending = []tcyai.ToolCall{call}
		state.Available = append(state.Available, "test_only")
		history, err := json.Marshal(state.Messages)
		check(err)
		var transcript []tcyai.Message
		check(json.Unmarshal(history, &transcript))
		transcript = append(transcript, tcyai.Message{Role: "assistant", ToolCalls: state.Pending})
		history, err = json.Marshal(transcript)
		check(err)
		check(json.Unmarshal(history, &state.Messages))
		state.Result.Pending = &tcyai.Operation{ID: "375fe7f7-9126-44ec-88ca-d164e7e99e33",
			Tool: call.Function.Name, Arguments: call.Function.Arguments, Status: "prepared",
			Before: `{"value":4}`, After: call.Function.Arguments, ProjectIDs: []int64{2}, Version: "earlier", Units: 1}
		if i == 46 || i == 49 {
			state.Result.Operations = []tcyai.Operation{{ID: "375fe7f7-9126-44ec-88ca-d164e7e99e34",
				Tool: call.Function.Name, Arguments: call.Function.Arguments, Status: "unknown", Units: 1}}
		}
	}
	turn.Result = state.Result
	record["states"] = []*tcyai.AgentState{state}
	record["contexts"] = []any{nil}
}
