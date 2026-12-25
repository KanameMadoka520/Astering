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
	"strings"
	"sync/atomic"
	"testing"

	"github.com/KanameMadoka520/Astering/pkg/config"
	"github.com/KanameMadoka520/Astering/pkg/i18n"
	"github.com/KanameMadoka520/Astering/pkg/models"
	"github.com/KanameMadoka520/Astering/pkg/modules/auth"
	"github.com/KanameMadoka520/Astering/pkg/modules/tcyai"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

func TestNavigationHumanSessions(t *testing.T) {
	i18n.Init()
	e, err := setupTestEnv()
	require.NoError(t, err)
	token := humaTokenFor(t, &testuser1)
	other := humaTokenFor(t, &testuser2)
	share, err := auth.NewLinkShareJWTAuthtoken(&models.LinkSharing{
		ID:        1,
		Hash:      "test",
		ProjectID: 1,
	})
	require.NoError(t, err)
	t.Setenv("ASTERING_NAVIGATION_SOCKET", "")
	oldPath := config.FilesBasePath.GetString()
	oldAllow := config.OutgoingRequestsAllowNonRoutableIPs.GetBool()
	config.FilesBasePath.Set(t.TempDir())
	config.OutgoingRequestsAllowNonRoutableIPs.Set(true)
	t.Cleanup(func() {
		config.FilesBasePath.Set(oldPath)
		config.OutgoingRequestsAllowNonRoutableIPs.Set(oldAllow)
	})

	const root = "/api/v2/ai/navigation"
	const body = `{"method":"assistant","text":"I need the Physics board"}`
	for _, identity := range []string{"", share} {
		assert.Contains(t, []int{401, 403}, humaRequest(t, e, "GET", root+"/options", "", identity, "").Code)
		for path, request := range map[string]string{
			"/intent":     body,
			"/transcribe": `{"source":"local","audio":"YQ=="}`,
		} {
			assert.Contains(t, []int{401, 403}, humaRequest(t, e, "POST", root+path, request, identity, "").Code)
		}
		assert.Contains(t, []int{401, 403}, humaRequest(t, e, "GET", root, "", identity, "").Code)
	}
	for _, request := range []string{
		`{"method":"other","text":"home"}`,
		`{"method":"assistant","text":"go","uid":2}`,
		`{"method":"assistant","text":"` + strings.Repeat("x", 241) + `"}`,
		`{"method":"assistant","text":"  "}`,
		`{"method":"local","text":"hello","profile_id":"custom-fast"}`,
		`{"method":"local","text":"hello","recent":[{"page":"note","text":"private"}]}`,
		`{"method":"assistant","text":"hello","recent":[{"page":"https://external.invalid","text":"test"}]}`,
	} {
		assert.Contains(t, []int{400, 422}, humaRequest(t, e, "POST", root+"/intent", request, token, "").Code)
	}
	for _, request := range []string{
		`{"source":"local","audio":"YQ=="}`,
		`{"source":"local","audio":"invalid"}`,
		`{"source":"https://external.invalid","audio":"YQ=="}`,
	} {
		assert.Contains(t, []int{400, 422}, humaRequest(t, e, "POST", root+"/transcribe", request, token, "").Code)
	}
	require.Equal(t, 503, humaRequest(t, e, "POST", root+"/intent", `{"method":"local","text":"at home"}`, token, "").Code)

	var calls atomic.Int32
	provider := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls.Add(1)
		assert.Equal(t, "/v1/chat/completions", r.URL.Path)
		var payload struct {
			Tools    json.RawMessage `json:"tools"`
			Messages []tcyai.Message `json:"messages"`
			Model    string          `json:"model"`
			Stream   bool            `json:"stream"`
		}
		assert.NoError(t, json.NewDecoder(r.Body).Decode(&payload))
		assert.Empty(t, payload.Tools)
		if payload.Model == "fast" {
			assert.True(t, payload.Stream)
			assert.Equal(t, "Bearer fast-fixture-key", r.Header.Get("Authorization"))
			if assert.Len(t, payload.Messages, 2) {
				assert.JSONEq(t, `{"recent":[{"page":"board","text":"Show Physics board"}],"now":"and the note with that name"}`, payload.Messages[1].Content)
			}
			w.Header().Set("Content-Type", "text/event-stream")
			_, _ = fmt.Fprint(w, "data: "+`{"choices":[{"delta":{"content":"{\"page\":\"note\","}}]}`+"\n\n")
			_, _ = fmt.Fprint(w, "data: "+`{"choices":[{"delta":{"content":"\"subject\":\"Physics\"}"},"finish_reason":"stop"}]}`+"\n\ndata: [DONE]\n\n")
			return
		}
		assert.Equal(t, "Bearer navigation-fixture-key", r.Header.Get("Authorization"))
		if assert.Len(t, payload.Messages, 2) {
			assert.Equal(t, "system", payload.Messages[0].Role)
			assert.Equal(t, "I need the Physics board", payload.Messages[1].Content)
		}
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"choices":[{"message":{"role":"assistant","content":"{\"page\":\"board\",\"subject\":\"Physics\"}"}}]}`))
	}))
	defer provider.Close()
	pool := x509.NewCertPool()
	pool.AddCert(provider.Certificate())
	old := http.DefaultTransport
	transport := old.(*http.Transport).Clone()
	transport.TLSClientConfig = &tls.Config{
		RootCAs:    pool,
		MinVersion: tls.VersionTLS12,
	}
	http.DefaultTransport = transport
	t.Cleanup(func() {
		http.DefaultTransport = old
		transport.CloseIdleConnections()
	})
	settings := fmt.Sprintf(`{"connections":[
		{"id":"chat","name":"Chat","base_url":%[1]q,"model":"test-model","kind":"chat","api_key":"navigation-fixture-key","non_streaming":true},
		{"id":"second","name":"Voice","base_url":%[1]q,"model":"fast","kind":"chat","api_key":"fast-fixture-key"}
	],"assistant":"chat","transcription":"","cleanup":""}`, provider.URL+"/v1")
	saved := humaRequest(t, e, "POST", "/api/v2/ai/settings", settings, token, "")
	require.Equal(t, 200, saved.Code, saved.Body.String())
	for _, identity := range []string{token, other} {
		got := humaRequest(t, e, "GET", root, "", identity, "")
		require.Equal(t, 200, got.Code, got.Body.String())
		require.Equal(t, "no-store", got.Header().Get("Cache-Control"))
		var options tcyai.NavigationCapabilities
		require.NoError(t, json.Unmarshal(got.Body.Bytes(), &options))
		assert.Equal(t, identity == token, options.Assistant)
		assert.False(t, options.Local)
		assert.False(t, options.Personal)
		assert.NotContains(t, got.Body.String(), "navigation-fixture-key")
		assert.NotContains(t, got.Body.String(), "test-model")
	}
	require.Equal(t, 503, humaRequest(t, e, "POST", root+"/intent", body, other, "").Code)
	require.Zero(t, calls.Load())
	interpreted := humaRequest(t, e, "POST", root+"/intent", body, token, "")
	require.Equal(t, 200, interpreted.Code, interpreted.Body.String())
	require.Equal(t, "no-store", interpreted.Header().Get("Cache-Control"))
	require.Equal(t, int32(1), calls.Load())
	var result tcyai.NavigationResult
	require.NoError(t, json.Unmarshal(interpreted.Body.Bytes(), &result))
	require.Equal(t, "board", result.Intent.Page)
	require.Equal(t, "Physics", result.Intent.Subject)
	require.NotContains(t, interpreted.Body.String(), "navigation-fixture-key")

	prefs := tcyai.AssistantPreferences{
		DefaultProfile: "ask",
		Profiles: []tcyai.AssistantProfile{{
			ID:   "custom-fast",
			Name: "Quick",
			Options: tcyai.AssistantOptions{
				ConnectionID:   "second",
				Mode:           "write",
				AllowDelete:    true,
				Approval:       "unattended",
				MaxRounds:      4,
				MaxOperations:  2,
				TimeoutSeconds: 10,
			},
		}},
	}
	prefs, err = tcyai.SavePreferences(testuser1.ID, prefs)
	require.NoError(t, err)
	options := humaRequest(t, e, "GET", root+"/options", "", token, "")
	require.Equal(t, 200, options.Code)
	require.Equal(t, "no-store", options.Header().Get("Cache-Control"))
	require.Contains(t, options.Body.String(), "custom-fast")
	for _, private := range []string{provider.URL, "fixture-key", "unattended", "allow_delete"} {
		require.NotContains(t, options.Body.String(), private)
	}
	require.NotContains(t, humaRequest(t, e, "GET", root+"/options", "", other, "").Body.String(), "custom-fast")
	const follow = `{"method":"assistant","profile_id":"custom-fast","connection_id":"second","text":"and the note with that name","recent":[{"page":"board","text":"Show Physics board"}]}`
	require.Equal(t, 503, humaRequest(t, e, "POST", root+"/intent", follow, other, "").Code)
	got := humaRequest(t, e, "POST", root+"/intent", follow, token, "")
	require.Equal(t, 200, got.Code, got.Body.String())
	require.NoError(t, json.Unmarshal(got.Body.Bytes(), &result))
	require.Equal(t, "note", result.Intent.Page)
	require.Equal(t, "Physics", result.Intent.Subject)
	// Reassign the profile. A stale browser must not switch providers.
	prefs.Profiles[0].Options.ConnectionID = "chat"
	_, err = tcyai.SavePreferences(testuser1.ID, prefs)
	require.NoError(t, err)
	require.Equal(t, 503, humaRequest(t, e, "POST", root+"/intent", follow, token, "").Code)
	require.Equal(t, int32(2), calls.Load())
	s, err := tcyai.Load(t.Context(), testuser1.ID)
	require.NoError(t, err)
	require.Equal(t, "ask", s.Preferences.DefaultProfile)
	require.Equal(t, "chat", s.Assistant)
}

func TestNavigationAliases(t *testing.T) {
	i18n.Init()
	e, err := setupTestEnv()
	require.NoError(t, err)
	oldPath := config.FilesBasePath.GetString()
	config.FilesBasePath.Set(t.TempDir())
	t.Cleanup(func() { config.FilesBasePath.Set(oldPath) })
	token := humaTokenFor(t, &testuser1)
	other := humaTokenFor(t, &testuser2)
	share, err := auth.NewLinkShareJWTAuthtoken(&models.LinkSharing{
		ID:        1,
		Hash:      "fixture",
		ProjectID: 1,
	})
	require.NoError(t, err)
	const root = "/api/v2/ai/navigation"
	const target = root + "/aliases"
	const draft = `{"revision":0,"aliases":[{"phrase":"study hall","page":"board","resource_id":1},{"phrase":"work bench","page":"home"}]}`
	for _, identity := range []string{"", share} {
		assert.Contains(t, []int{401, 403}, humaRequest(t, e, "GET", target, "", identity, "").Code)
		assert.Contains(t, []int{401, 403}, humaRequest(t, e, "POST", target, draft, identity, "").Code)
	}
	read := func(identity string) string {
		rec := humaRequest(t, e, "GET", target, "", identity, "")
		require.Equal(t, 200, rec.Code, rec.Body.String())
		require.Equal(t, "no-store", rec.Header().Get("Cache-Control"))
		var payload map[string]json.RawMessage
		require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &payload))
		delete(payload, "$schema")
		data, err := json.Marshal(payload)
		require.NoError(t, err)
		return string(data)
	}
	assert.JSONEq(t, `{"aliases":[],"revision":0}`, read(token))
	for _, invalid := range []string{
		`[{"phrase":"open item","page":"javascript:alert(1)"}]`,
		`[{"phrase":"my alias","page":"unknown"}]`,
		`[{"phrase":"my alias","page":"task"}]`,
		`[{"phrase":"my alias","page":"settings","resource_id":1}]`,
		`[{"phrase":"my alias","page":"board","resource_id":-2}]`,
		`[{"phrase":"my alias","page":"drive","url":"https://other.invalid"}]`,
		`[{"phrase":"my alias","page":"drive"},{"phrase":"My ALIAS","page":"notes"}]`,
		`[{"phrase":"  ","page":"drive"}]`,
		`[{"phrase":"https://other.invalid","page":"drive"}]`,
	} {
		rec := humaRequest(t, e, "POST", target, `{"revision":0,"aliases":`+invalid+`}`, token, "")
		assert.Contains(t, []int{400, 422}, rec.Code, invalid)
	}
	write := humaRequest(t, e, "POST", target, draft, token, "")
	require.Contains(t, []int{200, 201}, write.Code, write.Body.String())
	require.Equal(t, "no-store", write.Header().Get("Cache-Control"))
	assert.JSONEq(t, strings.Replace(draft, `"revision":0`, `"revision":1`, 1), read(token))
	assert.Equal(t, http.StatusConflict, humaRequest(t, e, "POST", target, draft, token, "").Code)
	assert.NotContains(t, read(other), "study hall")
	check := humaRequest(t, e, "GET", root, "", token, "")
	assert.NotContains(t, check.Body.String(), "study hall")
	assert.Contains(t, check.Body.String(), "has_aliases")
	configured := humaRequest(t, e, "GET", "/api/v2/ai/settings", "", token, "")
	require.Equal(t, http.StatusOK, configured.Code)
	assert.NotContains(t, configured.Body.String(), "study hall")
	_, err = tcyai.Save(t.Context(), 1, tcyai.Settings{Persona: "none"})
	require.NoError(t, err)
	assert.Contains(t, read(token), "study hall")
	cleared := humaRequest(t, e, "POST", target, `{"revision":1,"aliases":[]}`, token, "")
	require.Contains(t, []int{200, 201}, cleared.Code)
	assert.JSONEq(t, `{"revision":2,"aliases":[]}`, read(token))
	settings, err := tcyai.Load(t.Context(), 1)
	require.NoError(t, err)
	assert.Equal(t, "none", settings.Persona)
}
