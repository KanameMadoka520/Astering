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
	"net/http"
	"strings"
	"time"

	"github.com/KanameMadoka520/Astering/pkg/modules/tcylocale"
	"github.com/coder/websocket/wsjson"
)

// Short dictation supports any compatible single-turn endpoint. Notes
// additionally require the multi-turn protocol and ordered acknowledgements.
func ShortSpeechSampleRate(c Connection) (int, error) {
	if c.EffectiveProtocol() != "openai-realtime" {
		return LiveSpeechSampleRate(c)
	}
	if c.Kind != "transcription" || strings.TrimSpace(c.Model) == "" || (c.Speech != nil && c.Speech.Disabled) {
		return 0, tcylocale.Error("speechOptions")
	}
	return 24000, validateSpeech(c)
}

func RecognizeShortSpeech(
	ctx context.Context,
	c Connection,
	rate int,
	audio <-chan []byte,
	ready func() error,
	delta func(LiveSpeechDelta) error,
) error {
	if c.EffectiveProtocol() != "openai-realtime" {
		return RecognizeLiveSpeech(ctx, c, rate, audio, ready, delta)
	}
	expected, err := ShortSpeechSampleRate(c)
	if err != nil {
		return err
	}
	if rate != expected || audio == nil || ready == nil || delta == nil {
		return tcylocale.Error("speechLiveFrame")
	}
	ctx, finish, err := c.authorizeRequest(ctx)
	if err != nil {
		return err
	}
	defer finish()
	setup, cancel := context.WithTimeout(ctx, liveSpeechReadyTimeout)
	defer cancel()
	socket, release, err := dialSpeechSocket(setup, Endpoint(c), http.Header{
		"Authorization": []string{"Bearer " + c.APIKey},
	})
	if err != nil {
		return err
	}
	defer release()
	if err := wsjson.Write(setup, socket, openAISpeechSession(c)); err != nil {
		return speechStreamError(setup)
	}
	var upload *liveSpeechUpload
	defer func() {
		if upload != nil {
			upload.close()
		}
	}()
	var total int
	var transcript openAIShortTranscript
	for {
		readCtx := ctx
		if upload == nil {
			readCtx = setup
		}
		var event liveSpeechEvent
		if err := readLiveSpeechEvent(readCtx, socket, &event, &total); err != nil {
			if upload != nil {
				if failure := upload.completedError(); failure != nil {
					return failure
				}
			}
			return err
		}
		switch event.Type {
		case "session.created":
			continue
		case "error", "conversation.item.input_audio_transcription.failed":
			return event.Error.failure(event.RequestID, c.APIKey)
		case "session.updated":
			if upload == nil {
				if err := ready(); err != nil {
					return err
				}
				upload = startLiveSpeechUpload(ctx, socket, c, rate, "", audio)
				cancel()
			}
			continue
		case "input_audio_buffer.committed", "conversation.item.input_audio_transcription.delta", "conversation.item.input_audio_transcription.completed":
			if upload == nil {
				return tcylocale.Error("speechStream")
			}
			finished, err := transcript.consume(&event, upload, delta)
			if err != nil {
				return err
			}
			if finished {
				return upload.wait()
			}
		}
	}
}

// A fresh socket carries one utterance. Deltas may precede the commit
// acknowledgement. Treat them as replaceable captions only; the final must
// match both the provisional item and the acknowledged commit.
type openAIShortTranscript struct {
	item      string
	committed bool
	text      strings.Builder
	sent      time.Time
}

func (s *openAIShortTranscript) consume(e *liveSpeechEvent, u *liveSpeechUpload, send func(LiveSpeechDelta) error) (bool, error) {
	if e.ItemID == "" || len(e.ItemID) > 256 || (s.item != "" && s.item != e.ItemID) {
		return false, tcylocale.Error("speechStream")
	}
	s.item = e.ItemID
	const maxBytes = 64 * 1024
	result := LiveSpeechDelta{
		ID:              "utterance",
		EndMS:           u.durationMS(),
		TimingEstimated: true,
	}
	switch e.Type {
	case "input_audio_buffer.committed":
		if !u.finishing.Load() || s.committed {
			return false, tcylocale.Error("speechStream")
		}
		s.committed = true
		return false, nil
	case "conversation.item.input_audio_transcription.delta":
		if s.text.Len()+len(e.Delta) > maxBytes {
			return false, tcylocale.Error("speechTranscriptSize")
		}
		s.text.WriteString(e.Delta)
		if e.Delta == "" || time.Since(s.sent) < 40*time.Millisecond {
			return false, nil
		}
		s.sent = time.Now()
		result.Text = s.text.String()
	case "conversation.item.input_audio_transcription.completed":
		if !s.committed || !u.finishing.Load() {
			return false, tcylocale.Error("speechStream")
		}
		if len(e.Transcript) > maxBytes {
			return false, tcylocale.Error("speechTranscriptSize")
		}
		result.Text = e.Transcript
		result.Final = true
	default:
		return false, nil
	}
	return result.Final, send(result)
}
