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
	"bytes"
	"context"
	"encoding/base64"
	"net/http"
	"testing"

	"github.com/coder/websocket"
	"github.com/coder/websocket/wsjson"
	"github.com/stretchr/testify/require"
)

func TestTCYAIShortOpenAITwoWaySpeech(t *testing.T) {
	for _, model := range []string{"gpt-live-transcribe", "gpt-realtime-whisper"} {
		t.Run(model, func(t *testing.T) {
			frame := bytes.Repeat([]byte{25, 50}, 2400)
			ctx, endpoint := speechTestSocket(t, func(ctx context.Context, socket *websocket.Conn, r *http.Request) {
				require.Equal(t, "/v1/realtime?intent=transcription", r.URL.RequestURI())
				require.Equal(t, "Bearer fixture-key", r.Header.Get("Authorization"))
				var start map[string]any
				require.NoError(t, wsjson.Read(ctx, socket, &start))
				require.Equal(t, "session.update", start["type"])
				input := start["session"].(map[string]any)["audio"].(map[string]any)["input"].(map[string]any)
				require.Contains(t, input, "turn_detection")
				require.Nil(t, input["turn_detection"])
				require.InDelta(t, 24000, input["format"].(map[string]any)["rate"], 0)
				opts := input["transcription"].(map[string]any)
				require.Equal(t, "low", opts["delay"])
				require.Equal(t, model, opts["model"])
				if model == "gpt-realtime-whisper" {
					require.NotContains(t, opts, "prompt")
					require.NotContains(t, opts, "keywords")
					require.Equal(t, "en", opts["language"])
				} else {
					require.Equal(t, "education", opts["prompt"])
					require.Equal(t, []any{"Astering"}, opts["keywords"])
					require.Equal(t, []any{"en"}, opts["languages"])
				}
				require.NoError(t, wsjson.Write(ctx, socket, map[string]string{"type": "session.updated"}))
				for pass := range 2 {
					var pcm []byte
					for len(pcm) < len(frame) {
						var received map[string]string
						require.NoError(t, wsjson.Read(ctx, socket, &received))
						require.Equal(t, "input_audio_buffer.append", received["type"])
						chunk, err := base64.StdEncoding.DecodeString(received["audio"])
						require.NoError(t, err)
						pcm = append(pcm, chunk...)
					}
					require.Equal(t, frame, pcm)
					if pass == 0 {
						require.NoError(t, wsjson.Write(ctx, socket, map[string]string{
							"type":    "conversation.item.input_audio_transcription.delta",
							"item_id": "turn",
							"delta":   "open",
						}))
					}
				}
				var end map[string]string
				require.NoError(t, wsjson.Read(ctx, socket, &end))
				require.Equal(t, "input_audio_buffer.commit", end["type"])
				require.NoError(t, wsjson.Write(ctx, socket, map[string]string{
					"type":    "input_audio_buffer.committed",
					"item_id": "turn",
				}))
				require.NoError(t, wsjson.Write(ctx, socket, map[string]string{
					"type":       "conversation.item.input_audio_transcription.completed",
					"item_id":    "turn",
					"transcript": "Open my notes",
				}))
			})
			c := Connection{
				Kind:     "transcription",
				Protocol: "openai-realtime",
				BaseURL:  endpoint + "/v1",
				APIKey:   "fixture-key",
				Model:    model,
				Speech: &SpeechOptions{
					Prompt:   "education",
					Delay:    "low",
					Language: "en",
					Hotwords: []string{"Astering"},
				},
			}
			rate, err := ShortSpeechSampleRate(c)
			require.NoError(t, err)
			require.Equal(t, 24000, rate)
			pcm := make(chan []byte, 2)
			var deltas []LiveSpeechDelta
			err = RecognizeShortSpeech(ctx, c, rate, pcm, func() error {
				pcm <- frame
				return nil
			}, func(d LiveSpeechDelta) error {
				deltas = append(deltas, d)
				// Send the second packet only after receiving the first live caption.
				if !d.Final {
					pcm <- frame
					close(pcm)
				}
				return nil
			})
			require.NoError(t, err)
			require.Len(t, deltas, 2)
			require.Equal(t, "open", deltas[0].Text)
			require.Equal(t, "Open my notes", deltas[1].Text)
			require.True(t, deltas[1].Final)
			require.EqualValues(t, 200, deltas[1].EndMS)
		})
	}
}

func TestTCYAIShortOpenAIMismatchedCommit(t *testing.T) {
	u := &liveSpeechUpload{rate: 24000}
	s := openAIShortTranscript{}
	send := func(d LiveSpeechDelta) error {
		require.False(t, d.Final)
		return nil
	}
	_, err := s.consume(&liveSpeechEvent{Type: "conversation.item.input_audio_transcription.delta", ItemID: "a", Delta: "take"}, u, send)
	require.NoError(t, err)
	_, err = s.consume(&liveSpeechEvent{Type: "conversation.item.input_audio_transcription.completed", ItemID: "a"}, u, send)
	require.Error(t, err)
	u.finishing.Store(true)
	_, err = s.consume(&liveSpeechEvent{Type: "input_audio_buffer.committed", ItemID: "b"}, u, send)
	require.Error(t, err)
}
