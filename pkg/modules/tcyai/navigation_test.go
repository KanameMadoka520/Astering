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
	"io"
	"net"
	"path/filepath"
	"strings"
	"testing"
	"time"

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
