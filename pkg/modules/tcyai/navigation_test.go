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
	"encoding/binary"
	"encoding/json"
	"io"
	"net"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

func TestNavigationIntentSchema(t *testing.T) {
	command := "show me the Physics project board"
	parsed := parseNavigationIntent(command, Message{Content: `{"page":"board","subject":"physics"}`})
	require.Equal(t, "board", parsed.Intent.Page)
	require.Equal(t, "physics", parsed.Intent.Subject)
	require.False(t, parsed.SuggestOnly)
	for _, raw := range []string{
		`{"page":"delete"}`,
		`{"page":"project","subject":"unrelated project"}`,
		`{"page":"task"}`,
		`{"page":"drive","url":"https://external.invalid"}`,
		`{"page":"board","view":"day"}`,
		`{"page":"calendar","period":"in a while"}`,
		`{"page":"calendar","view":"dashboard"}`,
		`{"page":"home"}{"page":"project"}`,
		`{"page":"drive","subject":"Physics"}`,
		"not a JSON object",
	} {
		require.Equal(t, "unknown", parseNavigationIntent(command, Message{Content: raw}).Intent.Page)
	}
	withTool := Message{
		Content:   `{"page":"home"}`,
		ToolCalls: []ToolCall{{ID: "unsupported"}},
	}
	require.Equal(t, "unknown", parseNavigationIntent(command, withTool).Intent.Page)
	_, err := InterpretNavigation(t.Context(), 1, "local", strings.Repeat("x", 241))
	require.ErrorIs(t, err, ErrNavigationCommand)
}

func TestNavigationReferencesAreRelativeAndTyped(t *testing.T) {
	history := []VoiceTurn{
		{Page: "note", Text: "Read the second note"},
		{Page: "board", Text: "Open the project board"},
		{Page: "task", Text: "View task"},
		{Page: "drive", Text: "Open my drive"},
	}
	parse := func(content string) NavigationIntent {
		return parseNavigationIntent("go to the earlier one", Message{Content: content}, history...).Intent
	}
	for _, response := range []string{
		`{"page":"note","reference":1}`,
		`{"page":"versions","reference":2}`,
		`{"page":"task","reference":3}`,
	} {
		require.NotNil(t, parse(response).Reference)
	}
	for _, response := range []string{
		`{"page":"note","reference":0}`,
		`{"page":"note","reference":5}`,
		`{"page":"note","reference":3}`,
		`{"page":"task","reference":1}`,
		`{"page":"project","reference":4}`,
		`{"page":"drive","reference":4}`,
		`{"page":"board","reference":2,"subject":"earlier"}`,
		`{"page":"note","reference":1,"id":80}`,
		`{"page":"note","reference":1,"view":"day"}`,
	} {
		require.Equal(t, "unknown", parse(response).Page, response)
	}
}

func TestNavigationSemanticThresholds(t *testing.T) {
	unsure := matchLocalNavigation([]byte(`{"page":"drive","alternative":"notes","score":0.83,"margin":0.01}`))
	require.True(t, unsure.SuggestOnly)
	require.Equal(t, "notes", unsure.Alternative)
	certain := matchLocalNavigation([]byte(`{"page":"principle","alternative":"vision","score":0.81,"margin":0.14}`))
	require.False(t, certain.SuggestOnly)
	require.Empty(t, certain.Alternative)
	for _, raw := range []string{
		`{"page":"admin","score":0.99,"margin":0.98}`,
		`{"page":"calendar","score":0.5,"margin":0.1}`,
		`{"page":"drive","score":8.0,"margin":0.9}`,
		"invalid",
	} {
		require.Equal(t, "unknown", matchLocalNavigation([]byte(raw)).Intent.Page)
	}
}

func navigationTestSocket(t *testing.T) net.Listener {
	t.Helper()
	path := filepath.Join(t.TempDir(), "cmd.sock")
	listener, err := new(net.ListenConfig).Listen(t.Context(), "unix", path)
	require.NoError(t, err)
	t.Cleanup(func() { _ = listener.Close() })
	t.Setenv("ASTERING_NAVIGATION_SOCKET", path)
	return listener
}

func TestNavigationLocalSpeechBoundary(t *testing.T) {
	t.Setenv("ASTERING_NAVIGATION_SOCKET", "")
	require.False(t, localNavigationAvailable(t.Context()))
	valid := speechTestWAV(make([]byte, 3200), 16000)
	for _, invalid := range [][]byte{
		nil,
		speechTestWAV(make([]byte, 1600), 16000),
		speechTestWAV(make([]byte, 3200), 8000),
		speechTestWAV(make([]byte, 480002), 16000),
		append(valid, 1),
	} {
		_, err := NavigationSpeech(t.Context(), 7, "local", invalid)
		require.ErrorIs(t, err, ErrNavigationAudio)
	}
	_, err := NavigationSpeech(t.Context(), 7, "local", valid)
	require.ErrorIs(t, err, ErrNavigationUnavailable)

	listener := navigationTestSocket(t)
	for _, size := range []uint32{4, 1025} {
		done := make(chan string, 1)
		go func() {
			reply, requestErr := NavigationSpeech(t.Context(), 7, "local", valid)
			if requestErr != nil {
				done <- requestErr.Error()
				return
			}
			done <- reply
		}()
		conn, err := listener.Accept()
		require.NoError(t, err)
		require.NoError(t, conn.SetDeadline(time.Now().Add(2*time.Second)))
		var header [5]byte
		_, err = io.ReadFull(conn, header[:])
		require.NoError(t, err)
		require.Equal(t, byte('S'), header[0])
		require.Equal(t, uint32(3200), binary.BigEndian.Uint32(header[1:]))
		pcm := make([]byte, 3200)
		_, err = io.ReadFull(conn, pcm)
		require.NoError(t, err)
		require.Equal(t, valid[44:], pcm)
		binary.BigEndian.PutUint32(header[:4], size)
		_, err = conn.Write(append(header[:4:4], []byte("home")...))
		require.NoError(t, err)
		require.NoError(t, conn.Close())
		if size == 4 {
			require.Equal(t, "home", <-done)
		} else {
			require.Equal(t, ErrNavigationUnavailable.Error(), <-done)
		}
	}
}

func TestNavigationWorkerReadiness(t *testing.T) {
	listener := navigationTestSocket(t)
	// The worker responds as soon as the header arrives and immediately
	// closes its send and receive sides, including during rapid rechecks.
	for i := range 32 {
		response := "ready"
		if i%2 == 1 {
			response = "other"
		}
		result := make(chan bool, 1)
		go func() { result <- localNavigationAvailable(t.Context()) }()
		conn, err := listener.Accept()
		require.NoError(t, err)
		require.NoError(t, conn.SetDeadline(time.Now().Add(2*time.Second)))
		var header [5]byte
		_, err = io.ReadFull(conn, header[:])
		require.NoError(t, err)
		require.Equal(t, [5]byte{'H'}, header)
		_, err = conn.Write(append([]byte{0, 0, 0, 5}, response...))
		require.NoError(t, err)
		require.NoError(t, conn.Close())
		require.Equal(t, response == "ready", <-result)
	}
}

func TestNavigationCancelClosesWorker(t *testing.T) {
	listener := navigationTestSocket(t)
	ctx, cancel := context.WithCancel(t.Context())
	defer cancel()
	done := make(chan error, 1)
	go func() {
		_, err := InterpretNavigation(ctx, 10, "local", "home")
		done <- err
	}()
	conn, err := listener.Accept()
	require.NoError(t, err)
	defer conn.Close()
	require.NoError(t, conn.SetDeadline(time.Now().Add(2*time.Second)))
	request := make([]byte, 9)
	_, err = io.ReadFull(conn, request)
	require.NoError(t, err)
	require.Equal(t, []byte("I\x00\x00\x00\x04home"), request)
	cancel()
	_, err = conn.Read(request)
	require.ErrorIs(t, err, io.EOF)
	require.ErrorIs(t, <-done, ErrNavigationUnavailable)
}

func TestNavigationScopedAndSpokenIntents(t *testing.T) {
	const text = "could you find the hand out task for North Harbor"
	for _, content := range []string{
		`{"page":"task","subject":"hand out","in_project":"North Harbor"}`,
		`{"page":"task","subject":"handout","current_project":true}`,
		`{"page":"projectSharing","subject":"North Harbor"}`,
		`{"page":"projectBackground","subject":"North Harbor"}`,
		`{"page":"driveTrash"}`, `{"page":"drivePinned"}`,
	} {
		got := parseNavigationIntent(text, Message{Content: content})
		assert.NotEqual(t, "unknown", got.Intent.Page, content)
	}
	for _, content := range []string{
		`{"page":"task","subject":"hand out","in_project":"Different"}`,
		`{"page":"task","subject":"hand out","current_project":true,"in_project":"North Harbor"}`,
		`{"page":"note","subject":"hand out","in_project":"North Harbor"}`,
		`{"page":"task","in_project":"North Harbor"}`,
		`{"page":"drive","resource_id":9}`,
		`{"page":"drive","in_project":"North Harbor"}`,
		`{"page":"board","control":"next"}`,
		`{"page":"board","control":"delete"}`,
		`{"page":"calendar","period":"today","control":"previous"}`,
		`{"page":"calendar","page":"drive"}`,
		`{"page":"task","subject":"hand out","in_project":"#11"}`,
	} {
		got := parseNavigationIntent(text, Message{Content: content})
		assert.Equal(t, "unknown", got.Intent.Page, content)
	}
}

func parseNavigationIntent(command string, message Message, recent ...VoiceTurn) NavigationResult {
	return parseSpokenIntent(command, message, "", recent)
}

func TestNavigationSurfaceControls(t *testing.T) {
	for _, surface := range voiceSurfaces {
		for _, action := range surfaceControls(surface) {
			intent := NavigationIntent{Page: surface, Control: action}
			if action == "column" {
				intent.Subject = "Inbox"
			}
			raw, err := json.Marshal(intent)
			require.NoError(t, err)
			reply := Message{Content: string(raw)}
			assert.Equal(t, intent, parseSpokenIntent("Take me to Inbox", reply, surface, nil).Intent)
			assert.Equal(t, "context", parseSpokenIntent("Take me to Inbox", reply, "", nil).Reason)
		}
	}
	for _, raw := range []string{
		`{"page":"board","control":"column"}`,
		`{"page":"board","control":"column","subject":"not mentioned"}`,
		`{"page":"board","control":"transcript"}`,
		`{"page":"board","control":"next","subject":"Inbox"}`,
		`{"page":"board","control":"next","reference":1}`,
		`{"page":"board","control":null}`,
		`{"page":"board","Control":"next"}`,
		`{"page":"board","control":"next"} {}`,
	} {
		result := parseSpokenIntent("Take me to Inbox", Message{Content: raw}, "board", nil)
		require.Equal(t, "unknown", result.Intent.Page, raw)
		require.NotEmpty(t, result.Reason)
	}
	require.False(t, groundedSubject("North\nHarbor", "North Harbor"))
}

func TestNavigationSpokenNameBoundaries(t *testing.T) {
	require.True(t, groundedSubject("Hand Out １２, today", "Handout 12"))
	require.True(t, groundedSubject("Classroom or Class", "class"))
	require.False(t, groundedSubject("Lab 123", "Lab 12"))
	require.False(t, groundedSubject("Lab 123", "23"))
	require.False(t, groundedSubject("Classroom", "Room"))
}

func TestNavigationNoteFilters(t *testing.T) {
	const prompt = "classroom recordings from yesterday"
	got := parseNavigationIntent(prompt, Message{Content: `{"page":"notes","period":"yesterday","subject":"classroom","note_filter":"recorded"}`})
	require.Equal(t, "recorded", got.Intent.NoteFilter)
	require.Equal(t, "classroom", got.Intent.Subject)
	for _, raw := range []string{
		`{"page":"notes","note_filter":"unknown"}`,
		`{"page":"board","note_filter":"created"}`,
		`{"page":"notes","subject":"class","note_filter":"recorded"}`,
		`{"page":"notes","control":"transcript","note_filter":"recorded"}`,
		`{"page":"notes","view":"day","period":"yesterday"}`,
	} {
		result := parseSpokenIntent(prompt, Message{Content: raw}, "notes", nil)
		require.Equal(t, "unknown", result.Intent.Page)
	}
}

func TestNavigationDeepLinksAreSingleGroundedDestinations(t *testing.T) {
	const prompt = "Review for North Harbor in today's notes"
	for _, content := range []string{
		`{"page":"board","subject":"North Harbor","column":"Review"}`,
		`{"page":"note","subject":"Review","section":"transcript"}`,
		`{"page":"notes","period":"today","section":"preview"}`,
		`{"page":"notes","note_filter":"latest","section":"article"}`,
	} {
		got := parseNavigationIntent(prompt, Message{Content: content})
		assert.NotEqual(t, "unknown", got.Intent.Page, content)
	}
	for _, content := range []string{
		`{"page":"board","subject":"North Harbor","column":"Invented"}`,
		`{"page":"board","column":"Review"}`,
		`{"page":"board","subject":"North Harbor","column":"Review","control":"column"}`,
		`{"page":"board","subject":"North Harbor","column":"Review","reference":1}`,
		`{"page":"notes","column":"Review","note_filter":"pinned"}`,
		`{"page":"notes","section":"transcript"}`,
		`{"page":"notes","period":"today","section":"record"}`,
		`{"page":"note","section":"transcript","subject":"Review","column":"Review"}`,
		`{"page":"note","section":"preview","control":"next","subject":"Review"}`,
		`{"page":"task","subject":"Review","section":"article"}`,
	} {
		got := parseSpokenIntent(prompt, Message{Content: content}, "board", nil)
		assert.Equal(t, "unknown", got.Intent.Page, content)
	}
}
