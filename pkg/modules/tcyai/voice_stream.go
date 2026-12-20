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
	"strings"
)

const (
	VoiceSeconds    = 15
	VoiceRate       = 16000
	voiceBytesPerMS = VoiceRate * 2 / 1000
	voiceMaxBytes   = VoiceRate * 2 * VoiceSeconds
)

func ValidVoiceEngine(engine string) bool {
	return engine == "balanced" || engine == "clear"
}

// Interim decodes are best effort and may be dropped by a busy worker.
// A final decode is always required, even if an interim looked complete.
func siteTranscript(ctx context.Context, engine string, pcm []byte, final bool) (string, error) {
	op := byte('S')
	if !final {
		op = 'P'
	}
	if engine == "clear" {
		op = 'Z'
		if !final {
			op = 'Q'
		}
	}
	reply, err := navigationExchange(ctx, op, pcm)
	if err != nil {
		return "", err
	}
	text := strings.TrimSpace(string(reply))
	if text != "" && !validVoiceWords(text) {
		return "", ErrNavigationCommand
	}
	return text, nil
}

// Bound CPU and queueing as well as audio bytes. Send short overlapping
// prefixes to the same offline recognizer rather than forcing each fragment
// to be a word boundary. No worker connection is held between frames.
type voiceBuffer struct {
	pcm   []byte
	start int
	last  int
	next  int
}

func (b *voiceBuffer) appendFrame(frame []byte) error {
	if len(frame) == 0 || len(frame)%2 != 0 || len(frame) > MaxLiveSpeechFrameBytes || len(frame)+len(b.pcm) > voiceMaxBytes {
		return ErrNavigationAudio
	}
	// Only skip unmodulated silence here. The microphone performs the
	// more sensitive speech/pause decision, including for quiet voices.
	first := len(b.pcm)
	b.pcm = append(b.pcm, frame...)
	for i := first; i < len(b.pcm); i += 2 {
		sample := int16(binary.LittleEndian.Uint16(b.pcm[i:])) // #nosec G115 -- PCM16 is signed
		if sample > 12 || sample < -12 {
			if b.last == 0 {
				b.start = max(0, i-320*voiceBytesPerMS)
				b.next = i + 550*voiceBytesPerMS
			}
			b.last = i + 2
		}
	}
	return nil
}

func (b *voiceBuffer) samples() []byte {
	end := min(len(b.pcm), b.last+240*voiceBytesPerMS)
	return b.pcm[b.start:end]
}

func (b *voiceBuffer) previewDue() bool {
	if b.last == 0 || len(b.pcm) < b.next || len(b.pcm)-b.last >= 450*voiceBytesPerMS {
		return false
	}
	// Less frequent previews as the utterance grows (bounded total work).
	b.next = len(b.pcm) + max(520*voiceBytesPerMS, (len(b.pcm)-b.start)/4)
	return true
}

// RecognizeVoiceStream is site-only. It shares the live transcript protocol
// with short dictation but cannot address any personal API or store audio.
func RecognizeVoiceStream(
	ctx context.Context,
	engine string,
	audio <-chan []byte,
	ready func() error,
	delta func(LiveSpeechDelta) error,
) error {
	if !ValidVoiceEngine(engine) {
		return ErrNavigationCommand
	}
	caps := localNavigationCapabilities(ctx)
	if !caps.Streaming || (engine == "clear" && !caps.Alternate) {
		return ErrNavigationUnavailable
	}
	if err := ready(); err != nil {
		return err
	}
	b := voiceBuffer{pcm: make([]byte, 0, voiceMaxBytes)}
	defer func() { clear(b.pcm) }()
	last := ""
	for {
		select {
		case <-ctx.Done():
			return ctx.Err()
		case frame, open := <-audio:
			if ctx.Err() != nil {
				return ctx.Err()
			}
			if open {
				if err := b.appendFrame(frame); err != nil {
					return err
				}
				if len(audio) > 0 || !b.previewDue() {
					continue
				}
			}
			pcm := b.samples()
			text := ""
			if b.last > 0 && len(pcm) >= voiceBytesPerMS*100 {
				var err error
				text, err = siteTranscript(ctx, engine, pcm, !open)
				if err != nil {
					if !open || ctx.Err() != nil {
						return err
					}
					continue
				}
			}
			if open && (text == "" || text == last) {
				continue
			}
			last = text
			if err := delta(LiveSpeechDelta{
				ID:    "command",
				Text:  text,
				Final: !open,
				EndMS: int64(len(b.pcm) / voiceBytesPerMS),
			}); err != nil {
				return err
			}
			if !open {
				return nil
			}
		}
	}
}
