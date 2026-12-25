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

//nolint:gosmopolitan // Regression coverage for bilingual discovery.
package tcyai

import (
	"context"
	"encoding/json"
	"strings"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

func TestProjectCollaborationDiscovery(t *testing.T) {
	input := RunInput{Mode: "write"}
	for query, want := range map[string][]string{
		"project share user 共享项目 搜索用户":                                                       {"list_project_share_candidates", "share_project"},
		"share_project add_project_user list_users search_users invite permission 项目成员 添加共享": {"share_project", "list_project_share_candidates"},
		"共享 分享 协作 share sharing member access 权限":                                            {"update_project_share", "remove_project_share"},
		"project cover background 项目背景 封面 插图":                                                {"list_project_background_images", "set_project_background"},
		"background 背景图 项目插图 set_project_background update_project_background":               {"set_project_background", "clear_project_background"},
		"封面 cover": {"set_project_background"},
		"保存图片到网盘":  {"save_chat_image_to_drive"},
	} {
		state := NewAgentState(context.Background(), Connection{}, input)
		for _, name := range want {
			assert.NotContains(t, state.Available, name)
		}
		args, err := json.Marshal(map[string]string{"query": query})
		require.NoError(t, err)
		found, err := state.discover(args)
		require.NoError(t, err)
		for _, name := range want {
			assert.Contains(t, state.Available, name, query)
			assert.Contains(t, found, `"name":"`+name+`"`, query)
		}
	}
}

func TestProjectCollaborationPolicies(t *testing.T) {
	id := strings.Repeat("a", 64)
	read := map[string]string{
		"list_project_share_candidates":  `{"project_id":1,"query":"example"}`,
		"get_project_background":         `{"project_id":1}`,
		"list_project_background_images": `{}`,
	}
	write := map[string]string{
		"share_project":            `{"project_id":1,"user_id":4,"username":"user4"}`,
		"update_project_share":     `{"project_id":1,"user_id":4,"username":"user4","permission":"write"}`,
		"remove_project_share":     `{"project_id":1,"user_id":4,"username":"user4"}`,
		"set_project_background":   `{"project_id":1,"source_id":"` + id + `"}`,
		"clear_project_background": `{"project_id":1}`,
		"save_chat_image_to_drive": `{"source_id":"` + id + `"}`,
	}
	off := RunInput{
		Mode:        "write",
		ToolModules: ToolModules{ProjectTasks: "off"},
	}
	readOnly := RunInput{
		Mode:        "write",
		ToolModules: ToolModules{ProjectTasks: "read"},
	}
	for name, args := range read {
		_, err := ValidateTool(name, json.RawMessage(args), readOnly)
		require.NoError(t, err, name)
		assert.False(t, IsWriteTool(name))
		assert.True(t, knownHistoryTool(name))
		_, err = ValidateTool(name, json.RawMessage(args), off)
		require.ErrorContains(t, err, "TOOL_NOT_ALLOWED")
	}
	for name, args := range write {
		require.True(t, IsWriteTool(name))
		require.True(t, knownHistoryTool(name), name)
		for _, in := range []RunInput{{Mode: "read"}, readOnly, off} {
			_, err := ValidateTool(name, json.RawMessage(args), in)
			require.ErrorContains(t, err, "TOOL_NOT_ALLOWED")
		}
		for _, approval := range []string{"auto", "review", "smart", "unattended"} {
			in := RunInput{
				Mode:     "write",
				Approval: approval,
			}
			raw, err := ValidateTool(name, json.RawMessage(args), in)
			require.NoError(t, err, name)
			assert.Equal(t, approval != "unattended", operationNeedsReview(name, in, Operation{Arguments: string(raw)}), name)
			requested := strings.TrimSuffix(args, "}") + `,"request_review":true}`
			_, err = ValidateTool(name, json.RawMessage(requested), in)
			require.NoError(t, err)
			assert.True(t, operationNeedsReview(name, in, Operation{Arguments: requested}), name)
		}
	}
	for name, args := range map[string]string{
		"share_project":                  `{"project_id":1,"username":"user4"}`,
		"update_project_share":           `{"project_id":1,"user_id":4,"username":"user4","permission":"owner"}`,
		"remove_project_share":           `{"project_id":1,"user_id":4,"username":"user4","permission":"write"}`,
		"set_project_background":         `{"project_id":1,"source_id":"` + id + `","url":"https://invalid.invalid/a.png"}`,
		"save_chat_image_to_drive":       `{"source_id":"` + id + `","owner_id":5}`,
		"list_project_background_images": `{"conversation_id":"unknown"}`,
		"list_project_share_candidates":  `{"project_id":1,"query":""}`,
	} {
		_, err := ValidateTool(name, json.RawMessage(args), RunInput{Mode: "write"})
		assert.Error(t, err, name)
	}
}
