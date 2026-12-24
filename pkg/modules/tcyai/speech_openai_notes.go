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
	"time"

	"github.com/KanameMadoka520/Astering/pkg/modules/tcylocale"
	"github.com/coder/websocket"
	"github.com/coder/websocket/wsjson"
)

// RecognizeOpenAICommands reuses the authenticated socket across adjacent
// commands. Here a nil packet is an explicit client commit, never silence.
// Closing the channel without that signal must not execute a partial phrase.
func RecognizeOpenAICommands(ctx context.Context, c Connection, rate int, audio <-chan []byte, ready func() error, delta func(LiveSpeechDelta) error) error {
	if c.EffectiveProtocol() != "openai-realtime" || audio == nil || ready == nil || delta == nil {
		return tcylocale.Error("speechLiveUnsupported")
	}
	if err := ValidateLiveSpeech(c, rate); err != nil {
		return err
	}
	ctx, finish, err := c.authorizeRequest(ctx)
	if err != nil {
		return err
	}
	defer finish()
	return recognizeOpenAITurns(ctx, c, audio, ready, delta, true)
}

func setupOpenAITurns(ctx context.Context, socket *websocket.Conn, c Connection, total *int) error {
	if err := wsjson.Write(ctx, socket, openAISpeechSession(c)); err != nil {
		return speechStreamError(ctx)
	}
	for {
		var e liveSpeechEvent
		if err := readLiveSpeechEvent(ctx, socket, &e, total); err != nil {
			return err
		}
		switch e.Type {
		case "session.created":
			continue
		case "session.updated":
			return nil
		case "error", "conversation.item.input_audio_transcription.failed":
			return e.Error.failure(e.RequestID, c.APIKey)
		default:
			return tcylocale.Error("speechProtocol10")
		}
	}
}

func recognizeOpenAITurns(
	ctx context.Context,
	c Connection,
	audio <-chan []byte,
	ready func() error,
	delta func(LiveSpeechDelta) error,
	commands bool,
) error {
	setup, stopSetup := context.WithTimeout(ctx, liveSpeechReadyTimeout)
	defer stopSetup()
	socket, release, err := dialSpeechSocket(setup, Endpoint(c), http.Header{
		"Authorization": []string{"Bearer " + c.APIKey},
	})
	if err != nil {
		return err
	}
	defer release()
	var total int
	if err = setupOpenAITurns(setup, socket, c, &total); err != nil {
		return err
	}
	stopSetup()
	if ready != nil {
		if err = ready(); err != nil {
			return err
		}
	}
	// One writer owns both the PCM clock and commit order. Keep reading
	// while no microphone frames arrive so captions and failures stay live.
	type message struct {
		event liveSpeechEvent
		err   error
	}
	incoming := make(chan message, 1)
	readerCtx, cancel := context.WithCancel(ctx)
	finished := make(chan struct{})
	go func() {
		defer close(finished)
		for {
			var next message
			next.err = readLiveSpeechEvent(readerCtx, socket, &next.event, &total)
			select {
			case incoming <- next:
			case <-readerCtx.Done():
				return
			}
			if next.err != nil {
				return
			}
		}
	}()
	defer func() {
		cancel()
		_ = socket.CloseNow()
		<-finished
	}()
	stream := openAINoteStream{
		socket: socket,
		turns:  noteTurns{send: delta, commands: commands},
	}
	defer stream.clear()
	timer := time.NewTimer(liveSpeechFinishTimeout)
	defer timer.Stop()
	var waiting *noteTurn
	var deadline <-chan time.Time
	for audio != nil || len(stream.turns.pending) > 0 {
		if err = ctx.Err(); err != nil {
			return err
		}
		if len(stream.turns.pending) > 0 {
			first := stream.turns.pending[0]
			if waiting != first {
				waiting = first
				timer.Reset(time.Until(first.deadline))
				deadline = timer.C
			}
		} else {
			waiting = nil
			deadline = nil
		}
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-deadline:
			return tcylocale.Error("speechProtocol11")
		case packet := <-incoming:
			if packet.err != nil {
				return packet.err
			}
			e := &packet.event
			if e.Type == "error" || e.Type == "conversation.item.input_audio_transcription.failed" {
				return e.Error.failure(e.RequestID, c.APIKey)
			}
			if err = stream.turns.receive(e); err != nil {
				return err
			}
		case frame, open := <-audio:
			if !open {
				audio = nil
				if commands && stream.turns.active != nil {
					return tcylocale.Error("speechLiveFrame")
				}
				if err = stream.flush(ctx); err != nil {
					return err
				}
				continue
			}
			if commands {
				err = stream.command(ctx, frame)
			} else {
				err = stream.push(ctx, frame)
			}
			if err != nil {
				return err
			}
		}
	}
	return ctx.Err()
}

type openAINoteStream struct {
	socket    *websocket.Conn
	turns     noteTurns
	activity  noteActivity
	pace      notePace
	frame     [noteFrameBytes]byte
	used      int
	lead      [notePreRoll]byte
	retained  int
	clock     int64
	lastVoice int64
	sent      int
}

func (s *openAINoteStream) clear() {
	clear(s.frame[:])
	clear(s.lead[:])
}

// The control panel already filtered standby audio, accounted for unfinished
// clauses and applied the user's turn preference. Do not segment it twice.
func (s *openAINoteStream) command(ctx context.Context, frame []byte) error {
	if len(s.turns.pending) != 0 || len(s.turns.retired) >= 60 {
		return tcylocale.Error("speechLiveLimit")
	}
	if frame == nil {
		if s.sent < noteFrameBytes {
			return tcylocale.Error("speechLiveFrame")
		}
		return s.commit(ctx)
	}
	if len(frame) == 0 || len(frame)%2 != 0 || len(frame) > MaxLiveSpeechFrameBytes {
		return tcylocale.Error("speechLiveFrame")
	}
	if s.sent+len(frame) > VoiceSeconds*openAINoteRate*2 || s.clock+int64(len(frame)) > MaxLiveSpeechSeconds*2*openAINoteRate {
		return tcylocale.Error("speechLiveLimit")
	}
	if s.turns.active == nil {
		s.turns.start(s.clock / noteBytesPerMS)
	}
	s.clock += int64(len(frame))
	s.turns.active.endMS = s.clock / noteBytesPerMS
	return s.appendPCM(ctx, frame)
}

func (s *openAINoteStream) push(ctx context.Context, pcm []byte) error {
	if len(pcm) == 0 || len(pcm)%2 != 0 || len(pcm) > MaxLiveSpeechFrameBytes {
		return tcylocale.Error("speechLiveFrame")
	}
	if s.clock+int64(s.used+len(pcm)) > MaxLiveSpeechSeconds*2*openAINoteRate {
		return tcylocale.Error("speechLiveLimit")
	}
	for len(pcm) > 0 {
		n := copy(s.frame[s.used:], pcm)
		pcm = pcm[n:]
		s.used += n
		if s.used == len(s.frame) {
			if err := s.process(ctx, s.frame[:]); err != nil {
				return err
			}
			s.used = 0
		}
	}
	return nil
}

func (s *openAINoteStream) process(ctx context.Context, frame []byte) error {
	previous := s.clock
	s.clock += int64(len(frame))
	if s.activity.speaking(frame) {
		if s.turns.active != nil {
			// Only a gap surrounded by speech in this turn is a hesitation.
			// Idle time between ideas must not slow down later sentences.
			s.pace.resumed((previous - s.lastVoice) / noteBytesPerMS)
		}
		s.lastVoice = s.clock
		if s.turns.active == nil {
			s.turns.start(previous / noteBytesPerMS)
		}
	}
	t := s.turns.active
	if t == nil {
		// Keep only a short look-behind for quiet initial consonants. Silence
		// advances the recording clock but does not create paid empty turns.
		if extra := s.retained + len(frame) - notePreRoll; extra > 0 {
			s.retained = copy(s.lead[:], s.lead[extra:s.retained])
		}
		s.retained += copy(s.lead[s.retained:], frame)
		return nil
	}
	if s.retained > 0 {
		if err := s.appendPCM(ctx, s.lead[:s.retained]); err != nil {
			return err
		}
		s.retained = 0
	}
	if err := s.appendPCM(ctx, frame); err != nil {
		return err
	}
	t.endMS = s.clock / noteBytesPerMS
	if s.pace.boundary(t.draft.String(), t.endMS-t.startMS, (s.clock-s.lastVoice)/noteBytesPerMS) {
		s.pace.next()
		return s.commit(ctx)
	}
	return nil
}

func (s *openAINoteStream) appendPCM(ctx context.Context, frame []byte) error {
	writeCtx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	s.sent += len(frame)
	return liveSpeechWriteError(writeCtx, writeSpeechPCM(writeCtx, s.socket, frame, true))
}

func (s *openAINoteStream) commit(ctx context.Context) error {
	if s.turns.active == nil {
		return nil
	}
	// A stop or rotation may arrive in the first 100 ms of a new turn.
	// Pad the wire only. The note offset always uses real microphone samples.
	if s.sent < noteFrameBytes {
		if err := s.appendPCM(ctx, make([]byte, noteFrameBytes-s.sent)); err != nil {
			return err
		}
	}
	if err := s.turns.commit(s.clock / noteBytesPerMS); err != nil {
		return err
	}
	s.sent = 0
	writeCtx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	return liveSpeechWriteError(writeCtx, wsjson.Write(writeCtx, s.socket, map[string]string{"type": "input_audio_buffer.commit"}))
}

func (s *openAINoteStream) flush(ctx context.Context) error {
	if s.used > 0 {
		if err := s.process(ctx, s.frame[:s.used]); err != nil {
			return err
		}
		s.used = 0
	}
	return s.commit(ctx)
}
