// Vikunja is a to-do list application to facilitate your life.
// Copyright 2018-present Vikunja and contributors. All rights reserved.
//
// This program is free software: you can redistribute it and/or modify
// it under the terms of the GNU Affero General Public License as published by
// the Free Software Foundation, either version 3 of the License, or
// (at your option) any later version.
//
// This program is distributed in the hope that it will be useful,
// but WITHOUT ANY WARRANTY; without even the implied warranty of
// MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
// GNU Affero General Public License for more details.
//
// You should have received a copy of the GNU Affero General Public License
// along with this program.  If not, see <https://www.gnu.org/licenses/>.

package webtests

import (
	"crypto/tls"
	"crypto/x509"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/KanameMadoka520/Astering/pkg/config"
	"github.com/KanameMadoka520/Astering/pkg/db"
	"github.com/KanameMadoka520/Astering/pkg/modules/tcyai"
	"github.com/google/uuid"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// Drive the public conversation, review and Drive APIs together. Only the
// upstream model is simulated. The fixture cannot call an executor directly.
func TestTCYAIProjectCollaborationConversation(t *testing.T) {
	e, _ := newChatDriveEnv(t)
	owner := chatDrive{t: t, e: e, token: humaTokenFor(t, &testuser1)}
	for _, key := range []config.Key{config.OutgoingRequestsAllowNonRoutableIPs, config.BackgroundsEnabled, config.BackgroundsUploadEnabled} {
		old := key.GetBool()
		key.Set(true)
		t.Cleanup(func() { key.Set(old) })
	}
	type step struct {
		name      string
		tool      string
		arguments any
	}
	script := make(chan step, 3)
	provider := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var request struct {
			Messages []struct {
				Role    string
				Content json.RawMessage
			}
		}
		if !assert.NoError(t, json.NewDecoder(r.Body).Decode(&request)) || !assert.NotEmpty(t, request.Messages) {
			return
		}
		var next step
		select {
		case next = <-script:
		default:
			t.Error("unexpected extra model request")
			w.WriteHeader(http.StatusBadRequest)
			return
		}
		last := request.Messages[len(request.Messages)-1]
		if next.name != "find_tools" {
			assert.Equal(t, "tool", last.Role)
			var content string
			if assert.NoError(t, json.Unmarshal(last.Content, &content)) {
				if next.name == "invoke_tool" {
					assert.True(t, fixtureDiscoveredTool(content, next.tool), next.tool)
				}
				assert.NotContains(t, content, "preview_jpeg")
			}
		}
		message := map[string]any{
			"role":    "assistant",
			"content": "Done",
		}
		if next.name != "" {
			raw, err := json.Marshal(next.arguments)
			if !assert.NoError(t, err) {
				return
			}
			message["content"] = ""
			message["tool_calls"] = []any{map[string]any{
				"id":   "call-" + uuid.NewString(),
				"type": "function",
				"function": map[string]any{
					"name":      next.name,
					"arguments": string(raw),
				},
			}}
		}
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(map[string]any{
			"model":   "test-vision",
			"choices": []any{map[string]any{"message": message}},
		})
	}))
	defer provider.Close()
	pool := x509.NewCertPool()
	pool.AddCert(provider.Certificate())
	original := http.DefaultTransport
	transport := original.(*http.Transport).Clone()
	transport.TLSClientConfig = &tls.Config{
		RootCAs:    pool,
		MinVersion: tls.VersionTLS12,
	}
	http.DefaultTransport = transport
	t.Cleanup(func() {
		http.DefaultTransport = original
		transport.CloseIdleConnections()
	})
	settings := fmt.Sprintf(`{"connections":[{"id":"fixture","name":"fixture","kind":"chat","protocol":"openai-chat","base_url":%q,"model":"test-vision","api_key":"fixture","input_types":["text","image"],"non_streaming":true}],"assistant":"fixture"}`, provider.URL)
	require.Equal(t, http.StatusOK, owner.do(http.MethodPost, "/api/v2/ai/settings", settings).Code)
	id := owner.conversation("Project collaboration")
	path := "/api/v2/ai/conversations/" + id
	count := 0
	wait := func() tcyai.ChatTurn {
		t.Helper()
		var result tcyai.Conversation
		require.Eventually(t, func() bool {
			rec := owner.do(http.MethodGet, path, "")
			return rec.Code == http.StatusOK && json.Unmarshal(rec.Body.Bytes(), &result) == nil &&
				len(result.Turns) == count && result.Turns[count-1].Status != "running"
		}, 8*time.Second, 15*time.Millisecond)
		return result.Turns[count-1]
	}
	post := func(suffix string, body any) tcyai.ChatTurn {
		t.Helper()
		raw, err := json.Marshal(body)
		require.NoError(t, err)
		res := owner.do(http.MethodPost, path+suffix, string(raw))
		require.Equal(t, http.StatusCreated, res.Code, res.Body.String())
		return wait()
	}
	request := func(tool string, args map[string]any, attachments ...string) tcyai.ChatTurn {
		t.Helper()
		require.Empty(t, script)
		script <- step{name: "find_tools", arguments: map[string]string{"query": tool}}
		script <- step{name: "invoke_tool", tool: tool, arguments: map[string]any{
			"name":      tool,
			"arguments": args,
		}}
		script <- step{}
		count++
		message := map[string]any{
			"message":    "Use " + tool,
			"mode":       "write",
			"approval":   "unattended",
			"request_id": uuid.NewString(),
		}
		if len(attachments) > 0 {
			message["attachment_ids"] = attachments
		}
		return post("/messages", message)
	}
	completed := func(turn tcyai.ChatTurn, tool string) string {
		t.Helper()
		require.Equal(t, "completed", turn.Status, turn.Result.Error)
		require.Len(t, turn.Result.Actions, 2)
		act := turn.Result.Actions[1]
		require.Equal(t, tool, act.Tool)
		require.True(t, act.Success, act.Result)
		require.Empty(t, script)
		return act.Result
	}
	approve := func(turn tcyai.ChatTurn, tool string) string {
		t.Helper()
		require.Equal(t, "awaiting_approval", turn.Status)
		require.NotNil(t, turn.Result.Pending)
		reply := post("/review", tcyai.ReviewInput{
			TurnID:      turn.ID,
			OperationID: turn.Result.Pending.ID,
			Decision:    "approve",
		})
		result := completed(reply, tool)
		require.Len(t, reply.Result.Operations, 2)
		require.True(t, reply.Result.Operations[1].Verified)
		require.NotContains(t, reply.Result.Operations[1].After, "preview_jpeg")
		return result
	}
	candidates := request("list_project_share_candidates", map[string]any{
		"project_id": 1,
		"query":      "user8",
	})
	names := completed(candidates, "list_project_share_candidates")
	assert.Contains(t, names, `"username":"user8"`)
	assert.NotContains(t, names, "email")
	grant := request("share_project", map[string]any{
		"project_id":     1,
		"user_id":        8,
		"username":       "user8",
		"request_review": true,
	})
	key := map[string]any{
		"user_id":    8,
		"project_id": 1,
	}
	db.AssertMissing(t, "users_projects", key)
	assert.Contains(t, approve(grant, "share_project"), `"permission":"read"`)
	db.AssertExists(t, "users_projects", key, false)

	file := owner.chatUpload(id, "sky.png", chatDrivePNG(t, 120))
	catalog := request("list_project_background_images", map[string]any{}, file.ID)
	require.Contains(t, completed(catalog, "list_project_background_images"), file.ID)
	apply := request("set_project_background", map[string]any{
		"project_id":     1,
		"source_id":      file.ID,
		"request_review": true,
	})
	require.NotNil(t, apply.Result.Pending)
	assert.Contains(t, apply.Result.Pending.After, "preview_jpeg")
	for _, use := range owner.usages(file.DriveFileID) {
		require.NotEqual(t, "project_cover", use.Kind)
	}
	result := approve(apply, "set_project_background")
	assert.Contains(t, result, fmt.Sprintf(`"drive_file_id":%d`, file.DriveFileID))
	assert.Contains(t, result, `"reused":true`)
	require.Equal(t, http.StatusNoContent, owner.do(http.MethodDelete, path, "").Code)
	usages := owner.usages(file.DriveFileID)
	require.Len(t, usages, 1)
	assert.Equal(t, "project_cover", usages[0].Kind)
}
