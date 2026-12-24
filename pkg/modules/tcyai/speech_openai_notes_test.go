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

//nolint:gosmopolitan // The protocol fixtures exercise Mandarin partials, punctuation and turn boundaries.
package tcyai

import (
	"bytes"
	"context"
	"encoding/base64"
	"net/http"
	"testing"
	"time"

	"github.com/coder/websocket"
	"github.com/coder/websocket/wsjson"
	"github.com/google/uuid"
	"github.com/stretchr/testify/require"
)

func TestTCYAILiveSpeechOpenAINotesConfiguration(t *testing.T) {
	for _, model := range []string{"gpt-live-transcribe", "gpt-realtime-whisper"} {
		c := liveSpeechTestConnection("https://must-not-be-called.example", "openai-realtime")
		c.Model = model
		rate, err := LiveSpeechSampleRate(c)
		require.NoError(t, err)
		require.Equal(t, 24000, rate)
		require.Error(t, ValidateLiveSpeech(c, 16000))
		require.Error(t, ValidateLiveSpeech(c, 48000))
		c.Speech = &SpeechOptions{Disabled: true}
		require.Error(t, ValidateLiveSpeech(c, 24000))
		c.Speech = nil
		c.Kind = "chat"
		require.Error(t, ValidateLiveSpeech(c, 24000))
	}
}

func noteOpenAIHandshake(ctx context.Context, t *testing.T, ws *websocket.Conn) {
	t.Helper()
	var start map[string]any
	require.NoError(t, wsjson.Read(ctx, ws, &start))
	require.Equal(t, "session.update", start["type"])
	session := start["session"].(map[string]any)
	require.Equal(t, "transcription", session["type"])
	input := session["audio"].(map[string]any)["input"].(map[string]any)
	require.Nil(t, input["turn_detection"])
	require.InDelta(t, 24000, input["format"].(map[string]any)["rate"], 0)
	require.NoError(t, wsjson.Write(ctx, ws, map[string]string{"type": "session.updated"}))
}

func noteOpenAIReadTurn(ctx context.Context, t *testing.T, ws *websocket.Conn) []byte {
	t.Helper()
	var pcm []byte
	for {
		var msg map[string]string
		require.NoError(t, wsjson.Read(ctx, ws, &msg))
		if msg["type"] == "input_audio_buffer.commit" {
			require.GreaterOrEqual(t, len(pcm), 4800)
			return pcm
		}
		require.Equal(t, "input_audio_buffer.append", msg["type"])
		data, err := base64.StdEncoding.DecodeString(msg["audio"])
		require.NoError(t, err)
		pcm = append(pcm, data...)
	}
}

func noteOpenAIEvent(ctx context.Context, t *testing.T, ws *websocket.Conn, event, id, text string) {
	t.Helper()
	msg := liveSpeechEvent{ItemID: id}
	switch event {
	case "committed":
		msg.Type = "input_audio_buffer.committed"
	case "delta":
		msg.Type = "conversation.item.input_audio_transcription.delta"
		msg.Delta = text
	case "completed":
		msg.Type = "conversation.item.input_audio_transcription.completed"
		msg.Transcript = text
	}
	require.NoError(t, wsjson.Write(ctx, ws, msg))
}

// A changing level in each 20 ms window distinguishes these deterministic
// fixture samples from a DC offset or a quiet test connection.
func noteVoicedFrame() []byte {
	var frame []byte
	for _, v := range []byte{5, 24, 7, 30, 12} {
		frame = append(frame, bytes.Repeat([]byte{0, v, 0, 0 - v}, 240)...)
	}
	return frame
}

func TestTCYAILiveSpeechOpenAINotesTurns(t *testing.T) {
	for _, model := range []string{"gpt-live-transcribe", "gpt-realtime-whisper"} {
		t.Run(model, func(t *testing.T) {
			voice := noteVoicedFrame()
			clk, endpoint := speechTestSocket(t, func(ctx context.Context, ws *websocket.Conn, r *http.Request) {
				require.Equal(t, "Bearer fixture-live-key", r.Header.Get("Authorization"))
				require.Equal(t, "transcription", r.URL.Query().Get("intent"))
				noteOpenAIHandshake(ctx, t, ws)
				// Interim caption before the user finishes the first phrase.
				var packet map[string]string
				require.NoError(t, wsjson.Read(ctx, ws, &packet))
				require.Equal(t, "input_audio_buffer.append", packet["type"])
				noteOpenAIEvent(ctx, t, ws, "delta", "first", "研究")
				noteOpenAIEvent(ctx, t, ws, "delta", "first", "计划。")
				first := noteOpenAIReadTurn(ctx, t, ws)
				require.Contains(t, string(first), string(voice))
				noteOpenAIEvent(ctx, t, ws, "committed", "first", "")
				second := noteOpenAIReadTurn(ctx, t, ws)
				require.Contains(t, string(second), string(voice))
				noteOpenAIEvent(ctx, t, ws, "committed", "second", "")
				// Late completion must not reorder the stored article.
				noteOpenAIEvent(ctx, t, ws, "completed", "second", "明天继续。")
				noteOpenAIEvent(ctx, t, ws, "completed", "first", "研究计划。")
			})
			c := liveSpeechTestConnection(endpoint, "openai-realtime")
			c.Model = model
			mic := make(chan []byte, 50)
			events := make(chan LiveSpeechDelta, 10)
			done := make(chan error, 1)
			ctx, cancel := context.WithTimeout(clk, 4*time.Second)
			defer cancel()
			go func() {
				done <- RecognizeLiveSpeech(ctx, c, 24000, mic, func() error {
					for range 4 {
						mic <- voice
					}
					return nil
				}, func(d LiveSpeechDelta) error {
					events <- d
					return nil
				})
			}()
			partial := liveSpeechTestReceive(ctx, t, events)
			require.False(t, partial.Final)
			require.Contains(t, partial.Text, "研究")
			for range 19 {
				mic <- make([]byte, 4800)
			}
			for range 3 {
				mic <- voice
			}
			close(mic)
			require.NoError(t, liveSpeechTestReceive(ctx, t, done))
			close(events)
			var finals []LiveSpeechDelta
			for event := range events {
				if event.Final {
					finals = append(finals, event)
				}
			}
			require.Len(t, finals, 2)
			require.Equal(t, "研究计划。", finals[0].Text)
			require.Equal(t, "明天继续。", finals[1].Text)
			require.Equal(t, partial.ID, finals[0].ID)
			require.NotEqual(t, finals[0].ID, finals[1].ID)
			for _, f := range finals {
				require.NoError(t, uuid.Validate(f.ID))
				require.True(t, f.TimingEstimated)
				require.Greater(t, f.EndMS, f.StartMS)
			}
			require.LessOrEqual(t, finals[0].EndMS, finals[1].StartMS)
			require.GreaterOrEqual(t, finals[1].StartMS, int64(1800))
			require.EqualValues(t, 2600, finals[1].EndMS)
		})
	}
}

func TestTCYAILiveSpeechOpenAINotesBoundaries(t *testing.T) {
	var pace notePace
	noteTurnBoundary := pace.boundary
	for _, line := range []string{"我想先", "文档里的。", "我们 review 完之后，", "I need to…", "The next item is", "问题是 because.", "Actually, uh..."} {
		require.False(t, noteTurnBoundary(line, 2400, 1000), line)
		require.True(t, noteTurnBoundary(line, 3200, 1800), line)
	}
	require.True(t, noteTurnBoundary("Please add a photo.", 2400, 400))
	require.True(t, noteTurnBoundary("It is done!", 1200, 400))
	require.False(t, noteTurnBoundary("接下来，然后", 1200, 900))
	require.True(t, noteTurnBoundary("接下来，然后", 3000, 1400))
	require.False(t, noteTurnBoundary("", 2100, 700))
	require.True(t, noteTurnBoundary("", 25000, 0))
	pace.resumed(700)
	require.False(t, pace.boundary("The proposal.", 2400, 500))
	require.True(t, pace.boundary("The proposal.", 2400, 700))
	for range 8 {
		pace.next()
		pace.resumed(65000)
	}
	require.True(t, pace.boundary("The proposal.", 2400, 500))
	require.False(t, pace.boundary("I was going to", 18000, 500))
	require.True(t, pace.boundary("I was going to", 25000, 0))

	// A full rotation without a speaker must not send even an empty
	// buffer. A nil socket in this test catches accidental network writes.
	st := openAINoteStream{}
	silence := make([]byte, noteFrameBytes)
	steady := bytes.Repeat([]byte{0, 1, 0, 255}, noteFrameBytes/4)
	for i := range MaxLiveSpeechSeconds * 10 {
		frame := silence
		if i >= 60 {
			frame = steady
		}
		require.NoError(t, st.push(t.Context(), frame))
	}
	require.Equal(t, notePreRoll, st.retained)
	require.Nil(t, st.turns.active)
	require.Empty(t, st.turns.pending)
	require.Zero(t, st.sent)
	require.NoError(t, st.flush(t.Context()))
	require.Error(t, st.push(t.Context(), []byte{0, 0}))
	st.clear()
	require.Equal(t, make([]byte, notePreRoll), st.lead[:])
}

func TestTCYAILiveSpeechOpenAINotesLastFrame(t *testing.T) {
	voice := noteVoicedFrame()[:noteFrameBytes/2]
	ctx, endpoint := speechTestSocket(t, func(ctx context.Context, ws *websocket.Conn, _ *http.Request) {
		noteOpenAIHandshake(ctx, t, ws)
		pcm := noteOpenAIReadTurn(ctx, t, ws)
		require.Len(t, pcm, noteFrameBytes)
		require.Equal(t, voice, pcm[:len(voice)])
		require.Equal(t, make([]byte, len(voice)), pcm[len(voice):])
		noteOpenAIEvent(ctx, t, ws, "committed", "small", "")
		noteOpenAIEvent(ctx, t, ws, "completed", "small", "好")
	})
	c := liveSpeechTestConnection(endpoint, "openai-realtime")
	c.Model = "gpt-live-transcribe"
	mic := make(chan []byte, 2)
	mic <- voice[:10]
	mic <- voice[10:]
	close(mic)
	var got []LiveSpeechDelta
	require.NoError(t, RecognizeLiveSpeech(ctx, c, 24000, mic, nil, func(d LiveSpeechDelta) error {
		got = append(got, d)
		return nil
	}))
	require.Len(t, got, 1)
	require.True(t, got[0].Final)
	require.EqualValues(t, 50, got[0].EndMS)
}

func TestTCYAILiveSpeechOpenAINotesRejectsMismatchedTurns(t *testing.T) {
	var sent []LiveSpeechDelta
	n := noteTurns{send: func(d LiveSpeechDelta) error {
		sent = append(sent, d)
		return nil
	}}
	n.start(0)
	first := n.active.id
	const partial = "conversation.item.input_audio_transcription.delta"
	const final = "conversation.item.input_audio_transcription.completed"
	const ack = "input_audio_buffer.committed"
	require.Error(t, n.receive(&liveSpeechEvent{Type: ack, ItemID: "one"}))
	require.Error(t, n.receive(&liveSpeechEvent{Type: partial}))
	require.NoError(t, n.receive(&liveSpeechEvent{Type: partial, ItemID: "one", Delta: "暂"}))
	require.Error(t, n.receive(&liveSpeechEvent{Type: final, ItemID: "one"}))
	require.NoError(t, n.commit(256))
	require.Error(t, n.receive(&liveSpeechEvent{Type: ack, ItemID: "wrong"}))
	require.NoError(t, n.receive(&liveSpeechEvent{Type: ack, ItemID: "one"}))
	require.Error(t, n.receive(&liveSpeechEvent{Type: final, ItemID: "wrong", Transcript: "wrong"}))
	require.NoError(t, n.receive(&liveSpeechEvent{Type: final, ItemID: "one"}))
	// A retracted partial is cleared and never saved.
	require.Len(t, sent, 2)
	require.Equal(t, first, sent[1].ID)
	require.Empty(t, sent[1].Text)
	require.True(t, sent[1].Final)
	require.NoError(t, n.receive(&liveSpeechEvent{Type: final, ItemID: "one"}))
	require.Error(t, n.receive(&liveSpeechEvent{Type: final, ItemID: "one", Transcript: "late"}))
	require.Len(t, sent, 2)
	for i := range maxPendingTurns {
		n.start(int64(i) * 1000)
		require.NoError(t, n.commit(int64(i+1)*1000))
	}
	n.start(10000)
	require.Error(t, n.commit(10500))
}

func TestTCYAILiveSpeechCommandsControlBoundaries(t *testing.T) {
	provider, endpoint := speechTestSocket(t, func(ctx context.Context, ws *websocket.Conn, _ *http.Request) {
		noteOpenAIHandshake(ctx, t, ws)
		for _, turn := range []struct{ id, words string }{
			{"first", "打开网盘。"}, {"second", ""}, {"third", "打开笔记。"},
		} {
			pcm := noteOpenAIReadTurn(ctx, t, ws)
			// A gap longer than the ordinary note boundary does not split a
			// command. Even for a quiet result the receiver needs one final.
			require.Len(t, pcm, 18*noteFrameBytes)
			if turn.words != "" {
				noteOpenAIEvent(ctx, t, ws, "delta", turn.id, "打开")
			}
			noteOpenAIEvent(ctx, t, ws, "committed", turn.id, "")
			noteOpenAIEvent(ctx, t, ws, "completed", turn.id, turn.words)
		}
		_, _, _ = ws.Read(ctx)
	})
	ctx, cancel := context.WithTimeout(provider, 5*time.Second)
	defer cancel()
	c := liveSpeechTestConnection(endpoint, "openai-realtime")
	c.Model = "gpt-live-transcribe"
	mic := make(chan []byte, 20)
	done := make(chan error, 1)
	results := make(chan LiveSpeechDelta, 3)
	go func() {
		done <- RecognizeOpenAICommands(ctx, c, openAINoteRate, mic, func() error { return nil }, func(delta LiveSpeechDelta) error {
			if delta.Final {
				results <- delta
			}
			return nil
		})
	}()
	ids := map[string]bool{}
	for _, want := range []string{"打开网盘。", "", "打开笔记。"} {
		mic <- noteVoicedFrame()
		for range 16 {
			mic <- make([]byte, noteFrameBytes)
		}
		mic <- noteVoicedFrame()
		mic <- nil
		delta := liveSpeechTestReceive(ctx, t, results)
		require.Equal(t, want, delta.Text)
		require.False(t, ids[delta.ID])
		ids[delta.ID] = true
	}
	close(mic)
	require.NoError(t, liveSpeechTestReceive(ctx, t, done))
}

func TestTCYAILiveSpeechCommandRejectsInvalidBoundary(t *testing.T) {
	var st openAINoteStream
	require.Error(t, st.command(t.Context(), nil))
	require.Error(t, st.command(t.Context(), []byte{}))
	require.Error(t, st.command(t.Context(), []byte{1}))
	st.sent = VoiceSeconds * openAINoteRate * 2
	require.Error(t, st.command(t.Context(), make([]byte, 2)))
	st.turns.pending = []*noteTurn{{}}
	require.Error(t, st.command(t.Context(), nil))
}
