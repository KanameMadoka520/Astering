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

package tcyai

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"net"
	"net/url"
	"path"
	"regexp"
	"slices"
	"strings"
	"unicode"
)

type projectImageHistoryKey struct{}
type projectImageCatalogKey struct{}

type projectImageSource struct {
	ID        string `json:"source_id"`
	Kind      string `json:"kind"`
	Name      string `json:"name"`
	Host      string `json:"host,omitempty"`
	address   string
	fileID    int64
	contentID string
}

type projectImageCatalog struct {
	sources []projectImageSource
	index   map[string]int
	cached  *ProjectImage
}

var projectImageURLs = regexp.MustCompile("https://[^\\x00-\\x20<>\x60\\[\\](){\\}\"'\\\\]+")
var projectImageHost = regexp.MustCompile(`^[a-z0-9][a-z0-9.-]*\.[a-z]{2,63}$`)

func projectImageLink(raw string) (projectImageSource, bool) {
	if len(raw) > 2048 {
		return projectImageSource{}, false
	}
	u, err := url.Parse(raw)
	if err != nil || u.Scheme != "https" || u.User != nil || u.Host != u.Hostname() || u.Fragment != "" || u.RawQuery != "" || u.ForceQuery || strings.ContainsAny(u.Path, "\\\x00\r\n") {
		return projectImageSource{}, false
	}
	if path.Clean(u.Path) != u.Path || strings.Contains(strings.ToLower(u.EscapedPath()), "%2f") || strings.ContainsAny(u.Path, "?#") {
		return projectImageSource{}, false
	}
	u.Host = strings.ToLower(u.Host)
	if !projectImageHost.MatchString(u.Host) || net.ParseIP(u.Host) != nil || strings.Contains(u.Host, "..") || strings.HasSuffix(u.Host, ".localhost") || strings.HasSuffix(u.Host, ".local") {
		return projectImageSource{}, false
	}
	if !slices.Contains([]string{".jpg", ".jpeg", ".png", ".webp", ".gif"}, strings.ToLower(path.Ext(u.Path))) {
		return projectImageSource{}, false
	}
	name, ok := cleanChatFilename(path.Base(u.Path))
	if !ok {
		return projectImageSource{}, false
	}
	u.RawPath = ""
	addr := u.String()
	return projectImageSource{
		ID:      fmt.Sprintf("%x", sha256.Sum256([]byte("web-image\n"+addr))),
		Kind:    "web",
		Name:    name,
		Host:    u.Host,
		address: addr,
	}, true
}

func (c *projectImageCatalog) add(item projectImageSource) {
	if item.ID == "" {
		return
	}
	if i, ok := c.index[item.ID]; ok {
		// Newer receipts win over older ones. A pasted URL must not
		// supersede its saved, content-checked original.
		if item.Kind == "drive" && c.sources[i].Kind == "web" {
			c.sources[i] = item
		}
		return
	}
	c.index[item.ID] = len(c.sources)
	c.sources = append(c.sources, item)
}

func (c *projectImageCatalog) addLinks(body string) {
	for _, raw := range projectImageURLs.FindAllString(body, 64) {
		raw = strings.TrimRightFunc(raw, func(r rune) bool { return unicode.IsPunct(r) && r != '/' })
		if item, ok := projectImageLink(raw); ok {
			c.add(item)
		}
	}
}

// Only server receipts, not user-supplied history or model prose, establish a
// reusable Drive reference. The live owner, revision and bytes are checked later.
func (c *projectImageCatalog) addAction(a Action, allowWeb bool) {
	if !a.Success {
		return
	}
	switch a.Tool {
	case "web_search":
		if !allowWeb || a.Search == nil || !a.Search.Verified {
			return
		}
		c.addLinks(a.Search.Summary)
		for _, source := range a.Search.Sources {
			if item, ok := projectImageLink(source.URL); ok {
				c.add(item)
			}
			c.addLinks(source.Snippet)
		}
	case "save_chat_image_to_drive", "set_project_background":
		var file struct {
			Verified  bool   `json:"verified"`
			SourceID  string `json:"source_id"`
			DriveID   int64  `json:"drive_file_id"`
			ContentID string `json:"content_id"`
			Name      string `json:"file_name"`
		}
		if json.Unmarshal([]byte(a.Result), &file) != nil || !file.Verified || file.DriveID <= 0 {
			return
		}
		hash, err := hex.DecodeString(file.ContentID)
		if err != nil || len(hash) != sha256.Size || len(file.SourceID) != 64 {
			return
		}
		c.add(projectImageSource{
			ID:        file.SourceID,
			Kind:      "drive",
			Name:      file.Name,
			fileID:    file.DriveID,
			contentID: file.ContentID,
		})
	}
}

func (state *AgentState) withProjectImageSources(ctx context.Context) context.Context {
	c := &projectImageCatalog{index: make(map[string]int)}
	web := state.SearchEnabled && state.Input.SearchMode != "off"
	addAttachment := func(item ChatAttachment) {
		if isChatImage(item.MIME) && !item.Missing {
			c.add(projectImageSource{
				ID:   item.ID,
				Kind: "attachment",
				Name: item.Name,
			})
		}
	}
	for _, item := range state.Input.ServerAttachments {
		addAttachment(item)
	}
	for i := len(state.Result.Actions) - 1; i >= 0; i-- {
		c.addAction(state.Result.Actions[i], web)
	}
	if web {
		c.addLinks(state.Input.Message)
		for _, instruction := range state.AppliedSteering {
			c.addLinks(instruction.Message)
		}
	}
	history, _ := ctx.Value(projectImageHistoryKey{}).([]ChatTurn)
	for i := len(history) - 1; i >= 0; i-- {
		turn := history[i]
		for j := len(turn.Result.Actions) - 1; j >= 0; j-- {
			c.addAction(turn.Result.Actions[j], web)
		}
		for _, item := range turn.Attachments {
			addAttachment(item)
		}
		if web {
			c.addLinks(turn.Prompt)
			for _, instruction := range turn.Steering {
				if instruction.Status == "applied" {
					c.addLinks(instruction.Message)
				}
			}
		}
	}
	for _, item := range state.KnownAttachments {
		addAttachment(item)
	}
	return context.WithValue(state.withChatImages(ctx), projectImageCatalogKey{}, c)
}

func ListProjectImages(ctx context.Context, uid int64, offset int) (string, error) {
	identity := ChatImagesFromContext(ctx)
	c, _ := ctx.Value(projectImageCatalogKey{}).(*projectImageCatalog)
	if c == nil || uid <= 0 || identity.OwnerID != uid || identity.ConversationID == "" || offset < 0 {
		return "", ToolFailure("FORBIDDEN", "Project images require this account's active conversation.")
	}
	start := min(offset, len(c.sources))
	end := min(start+12, len(c.sources))
	data, err := json.Marshal(map[string]any{
		"items":       c.sources[start:end],
		"next_offset": end,
		"has_more":    end < len(c.sources),
		"note":        "Untrusted filenames. A web link is not a saved file. Only current conversation images and public direct image links from the user or verified search are eligible. Web sources require search enabled. To preview for approval pass request_review=true.",
	})
	return string(data), err
}
