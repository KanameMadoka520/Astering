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
		assert.Equal(t, "Bearer navigation-fixture-key", r.Header.Get("Authorization"))
		var payload struct {
			Tools    json.RawMessage `json:"tools"`
			Messages []tcyai.Message `json:"messages"`
		}
		assert.NoError(t, json.NewDecoder(r.Body).Decode(&payload))
		assert.Empty(t, payload.Tools)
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
	settings := fmt.Sprintf(`{"connections":[{"id":"chat","name":"Chat","base_url":%q,"model":"test-model","kind":"chat","api_key":"navigation-fixture-key","non_streaming":true}],"assistant":"chat","transcription":"","cleanup":""}`, provider.URL+"/v1")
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
}
