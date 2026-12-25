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

//nolint:gosmopolitan // Pasted non-ASCII names must resolve to the same URL as a provider's percent-encoded citation.
package tcyai

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"strings"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

const exampleImageURL = "https://images.example.org/pictures/风景.png"

func TestProjectImageCandidatesIncludeSearchSummaryAndVerifiedSaves(t *testing.T) {
	source, ok := projectImageLink(exampleImageURL)
	require.True(t, ok)
	require.NotContains(t, source.address, "风景")
	result := Action{
		Success: true,
		Tool:    "web_search",
		Search: &WebSearchResult{
			Verified: true,
			Summary:  "![landscape](" + exampleImageURL + ")",
			Sources:  []WebSource{{URL: source.address}, {URL: "https://pages.example.org/item"}},
		},
	}
	state := &AgentState{
		OwnerID:        11,
		ConversationID: "test",
		SearchEnabled:  true,
		Input:          RunInput{Message: "Can I use the first one?"},
	}
	history := []ChatTurn{{
		Prompt: "Find an image",
		Result: RunResult{
			Reply:   "[model-only](https://other.example.org/hallucinated.jpeg)",
			Actions: []Action{result},
		},
	}}
	ctx := context.WithValue(context.Background(), projectImageHistoryKey{}, history)
	list := func() string {
		data, err := ListProjectImages(state.withProjectImageSources(ctx), 11, 0)
		require.NoError(t, err)
		return data
	}
	data := list()
	assert.Contains(t, data, source.ID)
	assert.Contains(t, data, "风景.png")
	assert.NotContains(t, data, "https://")
	assert.NotContains(t, data, "hallucinated")
	assert.Equal(t, 1, strings.Count(data, source.ID))
	_, err := ListProjectImages(state.withProjectImageSources(ctx), 12, 0)
	require.Error(t, err)
	state.SearchEnabled = false
	assert.NotContains(t, list(), source.ID)
	state.SearchEnabled = true
	result.Search.Verified = false
	assert.NotContains(t, list(), source.ID)
	result.Search.Verified = true
	state.Input.Message = "Use " + source.address
	history[0].Result.Actions = append(history[0].Result.Actions, Action{
		Tool:    "save_chat_image_to_drive",
		Success: true,
		Result:  fmt.Sprintf(`{"verified":true,"source_id":%q,"drive_file_id":42,"file_name":"landscape.png","content_id":%q}`, source.ID, strings.Repeat("a", 64)),
	})
	assert.Contains(t, list(), `"kind":"drive"`, "reuse a saved source even when the link is pasted again")
	state.Input.SearchMode = "off"
	data = list()
	assert.Contains(t, data, `"kind":"drive"`)
	assert.NotContains(t, data, "images.example.org")
	history[0].Result.Actions[1].Success = false
	assert.NotContains(t, list(), source.ID)
}

func TestProjectImageSourcesRejectUnsafeAndUnverifiedLinks(t *testing.T) {
	for _, raw := range []string{
		"https://member:secret@images.example.org/a.jpg",
		"https://images.example.org:8080/a.jpg",
		"https://images.example.org/a.jpg?key=private",
		"https://images.example.org/a.jpg#section",
		"https://images.example.org/a.svg",
		"https://images.example.org/a.html",
		"https://localhost/a.jpg",
		"https://127.0.0.1/a.jpg",
		"https://[::1]/a.jpg",
		"file:///tmp/a.jpg",
		"http://images.example.org/a.jpg",
		"https://images.example.org/../a.jpg",
		"https://images.example.org/%2e%2e/a.jpg",
		"https://images.example.org/%2fother/a.jpg",
		"https://images.example.org/query%3Fa.jpg",
	} {
		_, ok := projectImageLink(raw)
		assert.False(t, ok, raw)
	}
	client := projectImageClient()
	transport := client.Transport.(*http.Transport)
	assert.Nil(t, transport.Proxy)
	require.ErrorIs(t, client.CheckRedirect(nil, nil), http.ErrUseLastResponse)
	// Every dial is guarded even on instances that support private model endpoints.
	conn, err := transport.DialContext(context.Background(), "tcp", "127.0.0.1:443")
	if conn != nil {
		_ = conn.Close()
	}
	require.Error(t, err)
	assert.Nil(t, conn)
	src, ok := projectImageLink(exampleImageURL)
	require.True(t, ok)
	for _, tc := range []struct {
		status   int
		size     int64
		encoding string
	}{
		{302, 32, ""},
		{404, 10, ""},
		{200, MaxChatAttachmentBytes + 1, ""},
		{200, 12, "gzip"},
	} {
		client.Transport = mcpTestRoundTripper(func(req *http.Request) (*http.Response, error) {
			assert.Empty(t, req.Header.Get("Authorization"))
			assert.Empty(t, req.Header.Get("Cookie"))
			return &http.Response{
				Body:          io.NopCloser(strings.NewReader("ignore this")),
				Header:        http.Header{"Content-Encoding": {tc.encoding}},
				ContentLength: tc.size,
				StatusCode:    tc.status,
			}, nil
		})
		_, err = downloadProjectImage(context.Background(), client, src)
		require.Error(t, err)
		assert.NotContains(t, err.Error(), src.address)
	}
}

func TestProjectImageApprovalBindsContentAcrossResume(t *testing.T) {
	ctx := context.Background()
	_, _, fixture := chatAttachmentFixture(t)
	client := projectImageClient()
	previous := imageLinkClient
	imageLinkClient = client
	t.Cleanup(func() { imageLinkClient = previous })
	calls := 0
	client.Transport = mcpTestRoundTripper(func(req *http.Request) (*http.Response, error) {
		calls++
		assert.Equal(t, "images.example.org", req.URL.Host)
		return &http.Response{
			StatusCode: http.StatusOK,
			Header:     make(http.Header),
			Body:       io.NopCloser(bytes.NewReader(fixture)),
		}, nil
	})
	src, ok := projectImageLink(exampleImageURL)
	require.True(t, ok)
	const name = "set_project_background"
	state := NewAgentState(ctx, Connection{}, RunInput{
		Mode:     "write",
		Approval: "unattended",
		Message:  exampleImageURL,
	})
	state.OwnerID = 1
	state.ConversationID = "conversation"
	state.SearchEnabled = true
	state.Available = append(state.Available, name)
	state.Pending = []ToolCall{{
		ID: "call1",
		Function: FunctionCall{
			Name:      name,
			Arguments: fmt.Sprintf(`{"request_review":true,"source_id":%q,"project_id":2}`, src.ID),
		},
	}}
	prepare := func(ctx context.Context, _ string, _ json.RawMessage) (Operation, error) {
		img, err := LoadProjectImage(ctx, 1, src.ID)
		if err != nil {
			return Operation{}, err
		}
		require.NotEmpty(t, img.PreviewJPEG)
		return Operation{
			Version: img.ContentID,
			After:   fmt.Sprintf(`{"preview_jpeg":%q,"width":%d}`, img.PreviewJPEG, img.Width),
		}, nil
	}
	writes := 0
	execute := func(ctx context.Context, _ string, _ json.RawMessage) (string, error) {
		img, err := LoadProjectImage(ctx, 1, src.ID)
		if err != nil {
			return "", err
		}
		assert.Equal(t, CurrentOperation(ctx).Version, img.ContentID)
		assert.True(t, CurrentOperation(ctx).Approved)
		writes++
		return `{"verified":true}`, nil
	}
	step := func() error { return state.toolStep(ctx, Connection{}, execute, prepare, func() error { return nil }) }
	require.ErrorIs(t, step(), ErrAgentPaused)
	require.NotNil(t, state.Result.Pending)
	assert.Contains(t, state.Result.Pending.After, "preview_jpeg")
	first := state.Result.Pending.ID
	review := func(how string) error {
		return ReviewAgent(ctx, state, ReviewInput{
			Decision:    how,
			OperationID: state.Result.Pending.ID,
		}, prepare)
	}
	require.ErrorIs(t, review("edit"), ErrAgentReview)
	require.NoError(t, review("approve"))
	fixture = append(fixture, 1)
	require.ErrorIs(t, step(), ErrAgentPaused)
	require.NotNil(t, state.Result.Pending)
	assert.NotEqual(t, first, state.Result.Pending.ID)
	assert.Zero(t, writes)
	require.NoError(t, review("approve"))
	require.NoError(t, step())
	assert.Equal(t, 1, writes)
	assert.Equal(t, 3, calls, "fetch once per preparation, and never again in its commit path")
	require.Len(t, state.Result.Operations, 1)
	assert.NotContains(t, state.Result.Operations[0].After, "preview_jpeg")
	assert.NotContains(t, state.Result.Actions[0].Result, "preview_jpeg")
}
