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
	"time"

	"github.com/KanameMadoka520/Astering/pkg/config"
	"github.com/KanameMadoka520/Astering/pkg/i18n"
	"github.com/KanameMadoka520/Astering/pkg/models"
	"github.com/KanameMadoka520/Astering/pkg/modules/auth"
	"github.com/KanameMadoka520/Astering/pkg/modules/tcyai"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

func TestAIShareHTTPDelegatesUsageOnly(t *testing.T) {
	i18n.Init()
	e, err := setupTestEnv()
	require.NoError(t, err)
	t.Setenv("ASTERING_SUPERADMIN_IDS", "1")
	oldRoot, oldNetwork := config.FilesBasePath.GetString(), config.OutgoingRequestsAllowNonRoutableIPs.GetBool()
	config.FilesBasePath.Set(t.TempDir())
	config.OutgoingRequestsAllowNonRoutableIPs.Set(true)
	t.Cleanup(func() {
		config.FilesBasePath.Set(oldRoot)
		config.OutgoingRequestsAllowNonRoutableIPs.Set(oldNetwork)
	})
	owner := humaTokenFor(t, &testuser1)
	recipient := humaTokenFor(t, &testuser2)
	unrelated := humaTokenFor(t, &testuser10)
	link, err := auth.NewLinkShareJWTAuthtoken(&models.LinkSharing{
		ID:        1,
		Hash:      "test",
		ProjectID: 1,
	})
	require.NoError(t, err)
	var calls atomic.Int32
	var rejected atomic.Bool
	var waiting atomic.Bool
	var readProjects atomic.Bool
	started := make(chan struct{}, 1)
	released := make(chan struct{}, 1)
	shutdown := make(chan struct{})
	provider := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls.Add(1)
		assert.Equal(t, "Bearer private-owner-fixture", r.Header.Get("Authorization"))
		w.Header().Set("Content-Type", "application/json")
		w.Header().Set("X-Request-ID", "private-tenant")
		if rejected.Load() {
			w.WriteHeader(http.StatusBadRequest)
			_, _ = fmt.Fprint(w, `{"error":{"message":"private-owner-fixture private-tenant"}}`)
			return
		}
		switch r.URL.Path {
		case "/private-tenant/v1/chat/completions":
			var body struct {
				Model    string
				Messages []tcyai.Message
			}
			assert.NoError(t, json.NewDecoder(r.Body).Decode(&body))
			assert.Equal(t, "demo-chat", body.Model)
			if readProjects.Load() && len(body.Messages) > 0 {
				last := body.Messages[len(body.Messages)-1]
				if last.Role != "tool" {
					_, _ = fmt.Fprint(w, `{"choices":[{"message":{"role":"assistant","content":"","tool_calls":[{"id":"call-1","type":"function","function":{"name":"list_projects","arguments":"{\"query\":\"ShareProbe\"}"}}]}}]}`)
					return
				}
				assert.Contains(t, last.Content, "ShareProbe recipient")
				assert.NotContains(t, last.Content, "ShareProbe owner")
				readProjects.Store(false)
			}
			if waiting.Load() {
				started <- struct{}{}
				select {
				case <-r.Context().Done():
					released <- struct{}{}
				case <-shutdown:
				}
				return
			}
			_, _ = fmt.Fprint(w, `{"choices":[{"message":{"role":"assistant","content":"readable text"}}]}`)
		case "/private-tenant/v1/audio/transcriptions":
			_, _ = fmt.Fprint(w, `{"text":"raw words"}`)
		default:
			t.Errorf("unexpected upstream path %s", r.URL.Path)
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	defer provider.Close()
	defer close(shutdown)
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

	const settingsURL = "/api/v2/ai/settings"
	const sharing = "/api/v2/ai/connection-shares"
	call := func(token, method, path, body string, status int) string {
		t.Helper()
		w := humaRequest(t, e, method, path, body, token, "")
		require.Equal(t, status, w.Code, "%s %s %s", method, path, w.Body.String())
		out := w.Body.String()
		require.NotContains(t, out, "private-owner-fixture")
		if token != owner {
			for _, secret := range []string{"private-tenant", "private-vocabulary", "private-workspace", "personal-secret", "workspace_id", "private-hint", "share_sources"} {
				require.NotContains(t, out, secret)
			}
		}
		if method == "GET" && status == 200 {
			require.Equal(t, "no-store", w.Header().Get("Cache-Control"))
		}
		return out
	}
	ownerSettings := fmt.Sprintf(`{"connections":[
		{"id":"chat","kind":"chat","name":"Writing","model":"demo-chat","api_key":"private-owner-fixture","base_url":%[1]q,"non_streaming":true,"input_types":["text","image"]},
		{"id":"asr","kind":"transcription","name":"Voice","model":"demo-asr","api_key":"private-owner-fixture","base_url":%[1]q},
		{"id":"live","kind":"transcription","name":"Notes","model":"qwen3-asr-flash-realtime","api_key":"private-owner-fixture","base_url":"wss://{workspace_id}.speech.example.org/private-tenant","protocol":"qwen-asr-realtime",
		"speech":{"workspace_id":"private-workspace","hotwords":["private-vocabulary"],"prompt":"private-hint"}},
		{"id":"off","kind":"transcription","name":"Off","model":"demo-asr","api_key":"private-owner-fixture","base_url":%[1]q,"speech":{"disabled":true}},
		{"id":"other","kind":"chat","name":"personal-secret","model":"other","api_key":"private-owner-fixture","base_url":%[1]q}
	],"assistant":"chat","transcription":"live","cleanup":"chat","persona":"none"}`, provider.URL+"/private-tenant/v1")
	var saved tcyai.Settings
	require.NoError(t, json.Unmarshal([]byte(call(owner, "POST", settingsURL, ownerSettings, 200)), &saved))
	versions := make(map[string]string)
	for _, control := range saved.ShareControls {
		versions[control.ConnectionID] = control.Version
	}
	require.Len(t, versions, 4)
	require.NotContains(t, versions, "off")
	list := sharing + "?connection_id=chat&version=" + versions["chat"]
	require.NotContains(t, call(owner, "GET", list+"&q=user2&per_page=1", "", 200), "@example.com")
	require.Contains(t, call(owner, "GET", list+"&q=user2&per_page=1", "", 200), `"username":"user2"`)
	require.Contains(t, call(owner, "GET", list+"&shared_only=true", "", 200), `"total":0`)
	for _, token := range []string{"", link, recipient, unrelated} {
		rec := humaRequest(t, e, "GET", list, "", token, "")
		require.Contains(t, []int{401, 403}, rec.Code)
	}
	grant := func(id, people string) string {
		return fmt.Sprintf(`{"connection_id":%q,"version":%q,"recipients":[%s],"days":30,"allow_automations":false}`, id, versions[id], people)
	}
	const selected = `{"id":2,"username":"user2"}`
	for _, bad := range []struct {
		who  string
		code int
	}{
		{`{"id":2,"username":"old-user"}`, 409},
		{`{"id":1,"username":"user1"}`, 400},
		{selected + "," + selected, 400},
		{selected + `,{"id":17,"username":"user17"}`, 409},
		{selected + `,{"id":23,"username":"bot-owner-a-assistant"}`, 409},
	} {
		call(owner, "POST", sharing, grant("chat", bad.who), bad.code)
	}
	empty := call(recipient, "GET", settingsURL, "", 200)
	require.NotContains(t, empty, "shared_connections")
	call(recipient, "POST", sharing, grant("chat", selected), 403)
	call(owner, "POST", sharing, strings.Replace(grant("chat", selected), versions["chat"], strings.Repeat("0", 64), 1), 409)
	for _, id := range []string{"chat", "asr", "live"} {
		require.Contains(t, call(owner, "POST", sharing, grant(id, selected), 201), `"added":1`)
	}
	call(owner, "POST", sharing, grant("chat", selected), 409)
	require.Contains(t, call(owner, "GET", list+"&shared_only=true", "", 200), `"total":1`)
	require.NotContains(t, call(unrelated, "GET", settingsURL, "", 200), "shared_connections")
	var receiving tcyai.Settings
	require.NoError(t, json.Unmarshal([]byte(call(recipient, "GET", settingsURL, "", 200)), &receiving))
	require.Empty(t, receiving.Assistant)
	require.Empty(t, receiving.Transcription)
	require.Empty(t, receiving.Connections)
	require.Empty(t, receiving.ShareControls)
	require.Len(t, receiving.Shared, 3)
	ids := make(map[string]string)
	for _, shared := range receiving.Shared {
		require.Equal(t, "user1", shared.SharedBy)
		require.NotNil(t, shared.ExpiresAt)
		require.False(t, shared.AllowAutomations)
		ids[shared.Name] = shared.ID
		if shared.Name == "Notes" {
			require.True(t, shared.NotesLive)
			require.True(t, shared.ShortLive)
		}
		if shared.Name == "Writing" {
			require.Contains(t, shared.Resolved.InputTypes, "image")
		}
	}
	chatID, audioID := ids["Writing"], ids["Voice"]
	const choiceURL = settingsURL + "/shared-choice"
	choice := func(role, expected, next string) string {
		return fmt.Sprintf(`{"role":%q,"expected_id":%q,"connection_id":%q}`, role, expected, next)
	}
	call(unrelated, "POST", choiceURL, choice("assistant", "", chatID), 400)
	call(recipient, "POST", choiceURL, choice("assistant", "", audioID), 400)
	call(recipient, "POST", choiceURL, choice("transcription", "", audioID), 200)
	chosen := call(recipient, "POST", choiceURL, choice("assistant", "", chatID), 200)
	require.Contains(t, chosen, `"assistant":"`+chatID+`"`)
	require.Contains(t, chosen, `"transcription":"`+audioID+`"`)
	call(recipient, "POST", choiceURL, choice("assistant", "", chatID), 409)
	call(recipient, "POST", choiceURL, choice("assistant", chatID, ""), 200)
	call(owner, "POST", choiceURL, choice("assistant", "chat", ""), 409)
	use := fmt.Sprintf(`{"connections":[],"assistant":%[1]q,"cleanup":%[1]q,"transcription":%[2]q}`, chatID, audioID)
	call(unrelated, "POST", settingsURL, use, 400)
	call(recipient, "POST", settingsURL, use, 200)
	require.Contains(t, call(recipient, "GET", settingsURL, "", 200), `"assistant":"`+chatID+`"`)
	require.Contains(t, call(recipient, "GET", "/api/v2/ai/navigation/options", "", 200), ids["Notes"])
	require.Contains(t, call(recipient, "GET", "/api/v2/notes/live-connections", "", 200), ids["Notes"])
	require.NotContains(t, call(unrelated, "GET", "/api/v2/notes/live-connections", "", 200), ids["Notes"])
	call(recipient, "POST", "/api/v2/ai/models", fmt.Sprintf(`{"id":%q,"kind":"chat","protocol":"openai-chat","base_url":"https://other.example.com"}`, chatID), 400)
	call(recipient, "POST", "/api/v2/ai/test", fmt.Sprintf(`{"connection_id":%q,"filename":"","audio":""}`, chatID), 404)
	call(recipient, "POST", "/api/v2/ai/cleanup", `{"text":"do not send","expected_id":"another-connection"}`, 409)
	require.Zero(t, calls.Load())
	const audio = `{"audio":"UklGRiB0ZXN0IGF1ZGlv","filename":"speech.wav","cleanup":true}`
	const run = `{"message":"help","history":[],"project_id":0,"mode":"read","allow_delete":false,"request_id":"shared-test-001"}`
	text := call(recipient, "POST", "/api/v2/ai/transcribe", audio, 200)
	require.Contains(t, text, "raw words")
	require.Contains(t, text, "readable text")
	// The provider key comes from account 1, but tool execution must stay with
	// account 2. Inspect what was actually sent back on the next model turn.
	call(owner, "POST", "/api/v2/projects", `{"title":"ShareProbe owner"}`, 201)
	call(recipient, "POST", "/api/v2/projects", `{"title":"ShareProbe recipient"}`, 201)
	readProjects.Store(true)
	result := call(recipient, "POST", "/api/v2/ai/run", run, 200)
	require.Contains(t, result, "readable text")
	require.False(t, readProjects.Load())
	require.Equal(t, int32(4), calls.Load())
	rejected.Store(true)
	call(recipient, "POST", "/api/v2/ai/cleanup", `{"text":"help"}`, 400)
	require.Equal(t, int32(5), calls.Load())

	revoke := sharing + "/" + strings.TrimPrefix(chatID, "shared-")
	call(recipient, "DELETE", revoke, "", 403)
	t.Setenv("ASTERING_SUPERADMIN_IDS", "1,10")
	call(unrelated, "DELETE", revoke, "", 404)
	rejected.Store(false)
	waiting.Store(true)
	conn, err := tcyai.Load(t.Context(), testuser2.ID)
	require.NoError(t, err)
	inUse, err := conn.Find(chatID, "chat")
	require.NoError(t, err)
	finished := make(chan error, 1)
	go func() {
		_, err := tcyai.Cleanup(t.Context(), inUse, "request in progress")
		finished <- err
	}()
	select {
	case <-started:
	case <-time.After(4 * time.Second):
		t.Fatal("authorized request never reached local test provider")
	}
	call(owner, "DELETE", revoke, "", 204)
	select {
	case <-released:
	case <-time.After(2 * time.Second):
		t.Fatal("revocation did not stop the in-flight provider request")
	}
	select {
	case err = <-finished:
		require.Error(t, err)
	case <-time.After(2 * time.Second):
		t.Fatal("cleanup did not finish")
	}
	call(owner, "DELETE", revoke, "", 404)
	call(recipient, "POST", "/api/v2/ai/cleanup", `{"text":"hello"}`, 400)
	require.Equal(t, int32(6), calls.Load())
	require.NoError(t, json.Unmarshal([]byte(call(recipient, "GET", settingsURL, "", 200)), &receiving))
	require.Len(t, receiving.Shared, 2)
	require.Equal(t, chatID, receiving.Assistant)
	require.Equal(t, audioID, receiving.Transcription)
	call(recipient, "POST", choiceURL, choice("assistant", chatID, ""), 200)
	call(recipient, "POST", choiceURL, choice("assistant", "", chatID), 400)
	require.NotContains(t, call(owner, "GET", settingsURL, "", 200), "user2")
}
