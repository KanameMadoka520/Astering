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
	"strconv"
	"strings"
	"time"
)

const (
	VoiceSeconds    = 15
	VoiceRate       = 16000
	voiceBytesPerMS = VoiceRate * 2 / 1000
	voiceMaxBytes   = VoiceRate * 2 * VoiceSeconds
	voiceTailBytes  = 240 * voiceBytesPerMS
)

func ValidVoiceEngine(engine string) bool {
	return engine == "balanced" || engine == "clear"
}

// P and S (like Q and Z) use the same decoder and preprocessing. Only
// scheduling differs: a busy worker may drop a speculative decode.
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
	pcm            []byte
	start          int
	onset          int
	last           int
	next           int
	tailTried      bool
	decodedThrough int
	decodedText    string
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
				b.onset = i
				b.start = max(0, i-320*voiceBytesPerMS)
				b.next = i + 550*voiceBytesPerMS
			}
			b.last = i + 2
		}
	}
	return nil
}

func (b *voiceBuffer) samples() []byte {
	end := min(len(b.pcm), b.last+voiceTailBytes)
	return b.pcm[b.start:end]
}

func (b *voiceBuffer) previewDue() bool {
	quiet := len(b.pcm) - b.last
	if b.last == 0 || quiet >= 450*voiceBytesPerMS {
		return false
	}
	if len(b.pcm) < b.next {
		// Once the right padding is complete, the decoder has the same
		// bytes a commit would receive. Move one low-priority preview
		// forward to overlap recognition with the client's turn decision.
		// Never retry a dropped preview during the same hesitation.
		if b.tailTried || quiet < voiceTailBytes || b.last-b.onset < 160*voiceBytesPerMS {
			return false
		}
	}
	if quiet >= voiceTailBytes {
		b.tailTried = true
	}
	// Less frequent previews as the utterance grows (bounded total work).
	b.next = len(b.pcm) + max(520*voiceBytesPerMS, (len(b.pcm)-b.start)/4)
	return true
}

func (b *voiceBuffer) decode(ctx context.Context, engine string, final bool) (string, error) {
	if b.last == 0 {
		return "", nil
	}
	if b.last == b.decodedThrough {
		return b.decodedText, nil
	}
	pcm := b.samples()
	if len(pcm) < voiceBytesPerMS*100 {
		return "", nil
	}
	text, err := siteTranscript(ctx, engine, pcm, final)
	// start is fixed after the first voiced sample. last only increases.
	// Once the full right padding is present, an unchanged last proves
	// exact PCM equality. A single additional voiced sample invalidates it.
	if !final && err == nil && text != "" && len(b.pcm)-b.last >= voiceTailBytes {
		b.decodedThrough, b.decodedText = b.last, text
	}
	return text, err
}

// RecognizeVoiceStream is site-only. It shares the live transcript protocol
// with short dictation but cannot address any personal API or store audio.
func RecognizeVoiceStream(
	ctx context.Context,
	engine string,
	audio <-chan []byte,
	ready func() error,
	delta func(LiveSpeechDelta) error,
	acquire func() (release func(), err error),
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
	if acquire == nil {
		// The single-turn protocol owns its slot from start through stop.
		final, err := readVoiceTurn(ctx, engine, audio, delta, "command", nil)
		if err != nil {
			return err
		}
		return delta(final)
	}
	for ordinal := 1; ; ordinal++ {
		select {
		case <-ctx.Done():
			return ctx.Err()
		case first, open := <-audio:
			if !open {
				return ctx.Err()
			}
			// A commit is never a first frame. Limit idle sockets separately
			// from active ASR and keep no PCM between utterances.
			if len(first) == 0 || ordinal > 60 {
				return ErrNavigationAudio
			}
			release, err := acquire()
			if err != nil {
				return err
			}
			turn, cancel := context.WithTimeout(ctx, (VoiceSeconds+5)*time.Second)
			final, err := readVoiceTurn(turn, engine, audio, delta, strconv.Itoa(ordinal), first)
			cancel()
			release()
			if err != nil {
				return err
			}
			if err := delta(final); err != nil {
				return err
			}
		}
	}
}

// A single utterance ends on stop (EOF). For a reusable socket, only a
// per-turn commit (nil) confirms the audio. EOF cannot submit a partial.
func readVoiceTurn(ctx context.Context, engine string, audio <-chan []byte, delta func(LiveSpeechDelta) error, id string, first []byte) (LiveSpeechDelta, error) {
	explicit := first != nil
	b := voiceBuffer{pcm: make([]byte, 0, voiceMaxBytes)}
	defer func() { clear(b.pcm) }()
	last := ""
	for {
		frame, open := first, true
		if first == nil {
			select {
			case <-ctx.Done():
				return LiveSpeechDelta{}, ctx.Err()
			case frame, open = <-audio:
			}
		}
		first = nil
		if err := ctx.Err(); err != nil {
			return LiveSpeechDelta{}, err
		}
		if !open && explicit {
			return LiveSpeechDelta{}, ErrNavigationAudio
		}
		if !open || (explicit && frame == nil) {
			text, err := b.decode(ctx, engine, true)
			return LiveSpeechDelta{
				ID: id, Text: text, Final: true, EndMS: int64(len(b.pcm) / voiceBytesPerMS),
			}, err
		}
		if err := b.appendFrame(frame); err != nil {
			return LiveSpeechDelta{}, err
		}
		if len(audio) > 0 || b.last == b.decodedThrough || !b.previewDue() {
			continue
		}
		text, err := b.decode(ctx, engine, false)
		if err != nil || text == "" || text == last {
			continue
		}
		last = text
		if err := delta(LiveSpeechDelta{ID: id, Text: text, EndMS: int64(len(b.pcm) / voiceBytesPerMS)}); err != nil {
			return LiveSpeechDelta{}, err
		}
	}
}
