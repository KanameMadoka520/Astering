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

//nolint:gosmopolitan // Bilingual cached tool contracts.
package tcyai

import "encoding/json"

func IsProjectShareTool(name string) bool {
	switch name {
	case "list_project_share_candidates", "share_project", "update_project_share", "remove_project_share":
		return true
	}
	return false
}

func IsProjectImageTool(name string) bool {
	switch name {
	case "list_project_background_images", "get_project_background", "set_project_background", "clear_project_background", "save_chat_image_to_drive":
		return true
	}
	return false
}

func usesProjectImageSource(name string) bool {
	return name == "set_project_background" || name == "save_chat_image_to_drive"
}

// A user can ask to see one action before it runs even when their template
// normally skips reviews. The model may only tighten that policy.
func projectReviewRequested(name string, op Operation) bool {
	if !IsProjectShareTool(name) && !IsProjectImageTool(name) || !IsWriteTool(name) {
		return false
	}
	var args struct {
		RequestReview bool `json:"request_review"`
	}
	return json.Unmarshal([]byte(op.Arguments), &args) == nil && args.RequestReview
}

func projectCollaborationTools(mode string) []map[string]any {
	id := map[string]any{
		"type":    "integer",
		"minimum": 1,
		"maximum": 9007199254740991,
	}
	query := map[string]any{
		"type":      "string",
		"minLength": 1,
		"maxLength": 160,
	}
	result := []map[string]any{
		tool("list_project_share_candidates", "共享项目、分享协作邀请前搜索用户 search_users / invite project member。仅项目管理员。用完整用户名或允许被发现的昵称查找，返回 user_id、username、name 和现有直接权限。重名用 ask_user，找不到请索取用户名，不猜 ID。", map[string]any{
			"project_id": id,
			"query":      query,
		}, "project_id", "query"),
		tool("get_project_background", "查看项目背景图状态 project background，区别于任务附件封面。只返回本人有权查看的项目背景信息。", map[string]any{"project_id": id}, "project_id"),
		tool("list_project_background_images", "列出本次会话可用的项目背景图/封面/项目插图候选 project cover background images，含已发附图、用户粘贴及已验证 web_search 结果中的公开图片直链。返回 source_id。仅列来源，不下载或保存。", map[string]any{
			"offset": map[string]any{"type": "integer", "minimum": 0, "maximum": 100000},
		}),
	}
	if mode != "write" {
		return result
	}
	review := map[string]any{
		"type":        "boolean",
		"description": "用户要求先看、预览或确认后再做时必须为 true，即使无人值守也会暂停展示此项。false 不能绕过审核。",
	}
	permission := map[string]any{
		"type":        "string",
		"enum":        []string{"read", "write", "admin"},
		"description": "read 只读，write 可编辑，admin 可管理项目及共享。只有用户明确要求才能授予写入或管理权限。",
	}
	source := map[string]any{
		"type":        "string",
		"pattern":     "^[a-f0-9]{64}$",
		"description": "list_project_background_images 返回的 source_id 或当前会话已发送图片的 attachment_id。不能填网址、网盘数字 ID 或其他会话 ID。",
	}
	return append(result,
		tool("share_project", "给真人用户共享项目、添加共享成员 add_project_user / invite member / share project。先 list_project_share_candidates，原样传 user_id 和 username。不指定权限默认 read。已直接共享时勿重复添加，改权限用 update_project_share。可能通知对方，子项目可继承。", map[string]any{
			"project_id":     id,
			"user_id":        id,
			"username":       query,
			"permission":     permission,
			"request_review": review,
		}, "project_id", "user_id", "username"),
		tool("update_project_share", "修改项目成员直接共享权限 change sharing member access。按 list_project_users 或 list_project_share_candidates 确认账号。团队或父项目权限可能仍生效，不能修改所有者。", map[string]any{
			"project_id":     id,
			"user_id":        id,
			"username":       query,
			"permission":     permission,
			"request_review": review,
		}, "project_id", "user_id", "username", "permission"),
		tool("remove_project_share", "撤销项目用户的直接共享权限、移除协作成员 revoke sharing member access。先核对账号，仅解除该条共享，不删账号、团队或项目。其他访问来源可能仍然有效。", map[string]any{
			"project_id":     id,
			"user_id":        id,
			"username":       query,
			"request_review": review,
		}, "project_id", "user_id", "username"),
		tool("set_project_background", "设置/更换项目背景图、项目封面、项目插图 set project cover background。先 list_project_background_images 选图。用户说先看或确认后再设置时传 request_review=true，审核卡展示真实预览。成功后使用网盘原件或把在线图片保存到本人网盘并引用，不必先另存。", map[string]any{
			"project_id":     id,
			"source_id":      source,
			"request_review": review,
		}, "project_id", "source_id"),
		tool("clear_project_background", "移除项目背景图 clear project background；保留网盘原件，不删除附件。", map[string]any{
			"project_id":     id,
			"request_review": review,
		}, "project_id"),
		tool("save_chat_image_to_drive", "仅保存图片到网盘 save chat image to drive。先用 list_project_background_images 定位会话图片。已有原件则复用。不改项目背景，要直接设图用 set_project_background。", map[string]any{
			"source_id":      source,
			"request_review": review,
		}, "source_id"),
	)
}
