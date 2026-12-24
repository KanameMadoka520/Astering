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

package apiv2

import (
	"bytes"
	"context"
	"encoding/binary"
	"io"
	"net"
	"net/http"
	"path/filepath"
	"testing"
	"time"

	"github.com/coder/websocket"
	"github.com/coder/websocket/wsjson"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

func controlSocket(t *testing.T, url string, start shortSpeechStart) (*websocket.Conn, context.Context) {
	t.Helper()
	ctx, cancel := context.WithTimeout(t.Context(), 7*time.Second)
	t.Cleanup(cancel)
	socket, response, err := websocket.Dial(ctx, url, nil)
	if response != nil && response.Body != nil {
		_ = response.Body.Close()
	}
	require.NoError(t, err)
	t.Cleanup(func() { _ = socket.CloseNow() })
	require.NoError(t, wsjson.Write(ctx, socket, start))
	return socket, ctx
}

func testVoiceWorker(t *testing.T, listener *net.UnixListener, operation byte, data []byte, reply string) {
	t.Helper()
	require.NoError(t, listener.SetDeadline(time.Now().Add(4*time.Second)))
	conn, err := listener.Accept()
	require.NoError(t, err)
	defer conn.Close()
	require.NoError(t, conn.SetDeadline(time.Now().Add(time.Second)))
	header := make([]byte, 5)
	_, err = io.ReadFull(conn, header)
	require.NoError(t, err)
	require.Equal(t, operation, header[0])
	require.Equal(t, len(data), int(binary.BigEndian.Uint32(header[1:])))
	got := make([]byte, len(data))
	_, err = io.ReadFull(conn, got)
	require.NoError(t, err)
	require.True(t, bytes.Equal(data, got))
	size := len(reply)
	if size > 1024 {
		t.Error("voice fixture exceeds the worker frame limit")
		return
	}
	require.NoError(t, binary.Write(conn, binary.BigEndian, uint32(size)))
	_, err = io.WriteString(conn, reply)
	require.NoError(t, err)
}

func TestVoiceControlLivePreviewFinalAndIsolation(t *testing.T) {
	url, token := shortSpeechFixture(t, func(context.Context, *websocket.Conn, *http.Request) {
		assert.Fail(t, "a site microphone must never open the personal provider")
	})
	path := filepath.Join(t.TempDir(), "local.sock")
	listener, err := new(net.ListenConfig).Listen(t.Context(), "unix", path)
	require.NoError(t, err)
	t.Cleanup(func() { _ = listener.Close() })
	t.Setenv("ASTERING_NAVIGATION_SOCKET", path)

	for _, start := range []shortSpeechStart{
		{Action: "start", Token: token, SiteEngine: "balanced"},
		{Action: "control", Token: token, SiteEngine: "other"},
		{Action: "control", Token: token, SiteEngine: "clear", ConnectionID: "live"},
	} {
		socket, ctx := controlSocket(t, url, start)
		require.Equal(t, "invalid_start", readShortSpeech(ctx, t, socket).Code)
	}
	for _, engine := range []string{"balanced", "clear"} {
		socket, ctx := controlSocket(t, url, shortSpeechStart{
			Token:      token,
			Action:     "control",
			SiteEngine: engine,
		})
		testVoiceWorker(t, listener.(*net.UnixListener), 'C', nil, "live-x2")
		ready := readShortSpeech(ctx, t, socket)
		require.Equal(t, "ready", ready.Type)
		require.Equal(t, 15, ready.MaxSeconds)
		require.Equal(t, 16000, ready.SampleRate)
		pcm := bytes.Repeat([]byte{80, 0}, 9600)
		require.NoError(t, socket.Write(ctx, websocket.MessageBinary, pcm))
		preview, final := byte('P'), byte('S')
		if engine == "clear" {
			preview, final = 'Q', 'Z'
		}
		testVoiceWorker(t, listener.(*net.UnixListener), preview, pcm, "open")
		first := readShortSpeech(ctx, t, socket)
		require.Equal(t, "open", first.Text)
		require.False(t, first.Final)
		require.NoError(t, wsjson.Write(ctx, socket, map[string]string{"action": "stop"}))
		testVoiceWorker(t, listener.(*net.UnixListener), final, pcm, "open notes")
		last := readShortSpeech(ctx, t, socket)
		require.Equal(t, first.ID, last.ID)
		require.True(t, last.Final)
		result := readShortSpeech(ctx, t, socket)
		require.Equal(t, "done", result.Type)
		require.Equal(t, "open notes", result.Text)
		require.EqualValues(t, 600, result.AudioDurationMS)
	}
}

func TestVoiceControlStreamingCapacity(t *testing.T) {
	now := time.Now()
	slots := navigationCapacity{users: make(map[int64]navigationWindow)}
	stream, ok := slots.acquireSlot(1, true, true, now)
	require.True(t, ok)
	_, ok = slots.acquireSlot(1, true, true, now)
	require.False(t, ok)
	preview, ok := slots.acquire(1, false, now)
	require.True(t, ok)
	stream()
	stream()
	require.Zero(t, slots.local)
	require.Equal(t, 1, slots.remote)
	_, ok = slots.acquire(1, false, now)
	require.False(t, ok)
	preview()
	require.Equal(t, 2, slots.users[1].calls)
}

func TestVoiceControlReusesOnlyCompleteUnchangedSiteAudio(t *testing.T) {
	url, token := shortSpeechFixture(t, func(context.Context, *websocket.Conn, *http.Request) {
		assert.Fail(t, "a site microphone must never open the personal provider")
	})
	path := filepath.Join(t.TempDir(), "local.sock")
	listener, err := new(net.ListenConfig).Listen(t.Context(), "unix", path)
	require.NoError(t, err)
	t.Cleanup(func() { _ = listener.Close() })
	t.Setenv("ASTERING_NAVIGATION_SOCKET", path)

	// The worker runs the same recognizer for previews and finals. It may
	// skip a preview when busy. A later correction must invalidate it.
	for _, more := range []bool{false, true} {
		socket, ctx := controlSocket(t, url, shortSpeechStart{
			Token: token, Action: "control", SiteEngine: "balanced",
		})
		testVoiceWorker(t, listener.(*net.UnixListener), 'C', nil, "live-x2")
		require.Equal(t, "ready", readShortSpeech(ctx, t, socket).Type)
		utterance := append(bytes.Repeat([]byte{80, 0}, 5600), make([]byte, 9600)...)
		require.NoError(t, socket.Write(ctx, websocket.MessageBinary, utterance))
		testVoiceWorker(t, listener.(*net.UnixListener), 'P', utterance[:(350+240)*32], "open the calendar")
		require.False(t, readShortSpeech(ctx, t, socket).Final)
		want := "open the calendar"
		var continuation []byte
		if more {
			continuation = bytes.Repeat([]byte{65, 1}, 1600)
			require.NoError(t, socket.Write(ctx, websocket.MessageBinary, continuation))
			want = "open the calendar or notes"
		}
		require.NoError(t, wsjson.Write(ctx, socket, map[string]string{"action": "stop"}))
		if more {
			testVoiceWorker(t, listener.(*net.UnixListener), 'S', append(utterance, continuation...), want)
		}
		final := readShortSpeech(ctx, t, socket)
		require.True(t, final.Final)
		assert.Equal(t, want, final.Text)
		assert.Equal(t, want, readShortSpeech(ctx, t, socket).Text)
	}
}

func TestVoiceControlAdjacentTurnsShareOnlyTheTransport(t *testing.T) {
	url, token := shortSpeechFixture(t, func(context.Context, *websocket.Conn, *http.Request) {
		assert.Fail(t, "a site microphone must never open the personal provider")
	})
	path := filepath.Join(t.TempDir(), "local.sock")
	listener, err := new(net.ListenConfig).Listen(t.Context(), "unix", path)
	require.NoError(t, err)
	t.Cleanup(func() { _ = listener.Close() })
	t.Setenv("ASTERING_NAVIGATION_SOCKET", path)

	require.False(t, shortSpeechStart{Action: "start", Turns: true}.valid())
	require.False(t, shortSpeechStart{Action: "dictate", ConnectionID: "live", Turns: true}.valid())
	require.False(t, shortSpeechStart{Action: "control", SiteEngine: "balanced", ConnectionID: "live", Turns: true}.valid())

	start := shortSpeechStart{Token: token, Action: "control", SiteEngine: "balanced", Turns: true}
	socket, ctx := controlSocket(t, url, start)
	testVoiceWorker(t, listener.(*net.UnixListener), 'C', nil, "live-x2")
	ready := readShortSpeech(ctx, t, socket)
	require.Equal(t, "ready", ready.Type)
	require.True(t, ready.Turns)
	require.Equal(t, 15, ready.MaxSeconds)
	capacity := func() (int, bool) {
		navigationSlots.Lock()
		defer navigationSlots.Unlock()
		w := navigationSlots.users[1]
		return w.calls, w.listening
	}
	before, listening := capacity()
	require.False(t, listening, "an idle socket cannot reserve the local worker")
	for i, turn := range []struct {
		id    string
		frame []byte
		reply string
	}{
		{"1", bytes.Repeat([]byte{80, 0}, 3200), "open my notes"},
		{"2", bytes.Repeat([]byte{42, 0}, 4800), "go home"},
	} {
		require.NoError(t, socket.Write(ctx, websocket.MessageBinary, turn.frame))
		require.NoError(t, wsjson.Write(ctx, socket, map[string]string{"action": "commit"}))
		testVoiceWorker(t, listener.(*net.UnixListener), 'S', turn.frame, turn.reply)
		final := readShortSpeech(ctx, t, socket)
		require.Equal(t, turn.id, final.ID)
		require.Equal(t, turn.reply, final.Text)
		require.True(t, final.Final)
		calls, held := capacity()
		require.Equal(t, before+i+1, calls, "each turn consumes one quota unit")
		require.False(t, held, "release the shared recognition slot before final delivery")
	}
	require.NoError(t, wsjson.Write(ctx, socket, map[string]string{"action": "stop"}))
	done := readShortSpeech(ctx, t, socket)
	require.Equal(t, "done", done.Type)
	require.EqualValues(t, 500, done.AudioDurationMS)

	for _, empty := range []bool{false, true} {
		wire, turnCtx := controlSocket(t, url, start)
		testVoiceWorker(t, listener.(*net.UnixListener), 'C', nil, "live-x2")
		require.True(t, readShortSpeech(turnCtx, t, wire).Turns)
		if empty {
			require.NoError(t, wsjson.Write(turnCtx, wire, map[string]string{"action": "commit"}))
		} else {
			require.NoError(t, wire.Write(turnCtx, websocket.MessageBinary, bytes.Repeat([]byte{50, 0}, 3200)))
			require.NoError(t, wsjson.Write(turnCtx, wire, map[string]string{"action": "stop"}))
		}
		require.Equal(t, "invalid_audio", readShortSpeech(turnCtx, t, wire).Code)
		_, held := capacity()
		require.False(t, held)
	}
}
