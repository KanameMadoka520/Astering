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
	"errors"
	"io"
	"net"
	"os"
	"path/filepath"
	"strings"
	"time"
	"unicode/utf8"

	"golang.org/x/sync/singleflight"
)

var (
	ErrNavigationUnavailable = errors.New("navigation service unavailable")
	ErrNavigationAudio       = errors.New("invalid navigation audio")
	ErrNavigationCommand     = errors.New("invalid navigation command")
	ErrNavigationProvider    = errors.New("navigation provider unavailable")
)

const (
	NavigationMaxAudioBytes = voiceMaxBytes + 44
	voicePersonalMaxBytes   = 24000*2*VoiceSeconds + 44
	navigationMaxReply      = 1024
)

func navigationSocket() string {
	path := os.Getenv("ASTERING_NAVIGATION_SOCKET")
	if !filepath.IsAbs(path) || filepath.Clean(path) != path {
		return ""
	}
	info, err := os.Lstat(path) // #nosec G703 -- absolute operator setting, no request data, no final symlink
	if err != nil || info.Mode()&os.ModeSocket == 0 {
		return ""
	}
	return path
}

var navigationProbes singleflight.Group

// A stale socket can remain on disk when the worker is killed. Check the
// actual worker before offering hands-free recording. Share concurrent probes
// without sharing account settings or waiting behind a long recognition run.
func localNavigationAvailable(ctx context.Context) bool {
	return localWorkerReply(ctx, 'H') == "ready"
}

func localNavigationCapabilities(ctx context.Context) NavigationCapabilities {
	switch localWorkerReply(ctx, 'C') {
	case "live-x2":
		return NavigationCapabilities{
			Local:     true,
			Streaming: true,
			Alternate: true,
		}
	case "live":
		return NavigationCapabilities{
			Local:     true,
			Streaming: true,
		}
	default:
		// During a rolling upgrade the old worker only understands H and S.
		return NavigationCapabilities{Local: localNavigationAvailable(ctx)}
	}
}

func localWorkerReply(ctx context.Context, operation byte) string {
	path := navigationSocket()
	if path == "" || ctx.Err() != nil {
		return ""
	}
	reply, _, _ := navigationProbes.Do(path+string(operation), func() (any, error) {
		probe, cancel := context.WithTimeout(context.WithoutCancel(ctx), 750*time.Millisecond)
		defer cancel()
		data, err := navigationExchange(probe, operation, nil)
		return string(data), err
	})
	result, _ := reply.(string)
	return result
}

// This is an operator-provided Unix socket, never a request parameter. No
// credentials, account IDs, conversation history or other objects cross it.
func navigationExchange(ctx context.Context, operation byte, data []byte) ([]byte, error) {
	path := navigationSocket()
	size := len(data)
	if path == "" || size > NavigationMaxAudioBytes {
		return nil, ErrNavigationUnavailable
	}
	ctx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	var dialer net.Dialer
	conn, err := dialer.DialContext(ctx, "unix", path)
	if err != nil {
		return nil, ErrNavigationUnavailable
	}
	defer conn.Close()
	stop := context.AfterFunc(ctx, func() { _ = conn.Close() })
	defer stop()
	deadline, _ := ctx.Deadline()
	if err := conn.SetDeadline(deadline); err != nil {
		return nil, ErrNavigationUnavailable
	}
	var header [5]byte
	header[0] = operation
	binary.BigEndian.PutUint32(header[1:], uint32(size))
	if _, err = conn.Write(header[:]); err != nil {
		return nil, ErrNavigationUnavailable
	}
	// A health check ends at the header. The worker may already have sent
	// "ready" and closed, making even a zero-length write fail with EPIPE.
	if size > 0 {
		if _, err = conn.Write(data); err != nil {
			return nil, ErrNavigationUnavailable
		}
	}
	if _, err = io.ReadFull(conn, header[:4]); err != nil {
		return nil, ErrNavigationUnavailable
	}
	replySize := binary.BigEndian.Uint32(header[:4])
	if replySize > navigationMaxReply {
		return nil, ErrNavigationUnavailable
	}
	result := make([]byte, replySize)
	if _, err = io.ReadFull(conn, result); err != nil || ctx.Err() != nil || !utf8.Valid(result) {
		return nil, ErrNavigationUnavailable
	}
	return result, nil
}

// NavigationSpeech accepts only a short uncompressed mono WAV. Do not retry
// the command against another engine: that would change who receives the audio.
func NavigationSpeech(ctx context.Context, uid int64, source string, audio []byte) (string, error) {
	return TranscribeVoiceCommand(ctx, uid, source, "", "", audio)
}

// VoiceCommandConnection gives the official live recognizer a small public
// vocabulary only for commands. Never mix private aliases, titles or recent
// utterances into the provider configuration, including shared connections.
func VoiceCommandConnection(c Connection) Connection {
	base := strings.TrimRight(c.BaseURL, "/")
	if c.EffectiveProtocol() != "openai-realtime" || c.Model != "gpt-live-transcribe" ||
		(base != "wss://api.openai.com/v1" && base != "https://api.openai.com/v1") {
		return c
	}
	var opts SpeechOptions
	if c.Speech != nil {
		opts = *c.Speech
		if opts.Prompt != "" || len(opts.Hotwords) > 0 {
			return c
		}
	}
	opts.Hotwords = []string{"Astering", "Arona", "MCP", "阿罗娜", "星图", "札记", "行动纲领", "看板", "甘特图", "网盘"} //nolint:gosmopolitan // Public Mandarin recognition vocabulary.
	c.Speech = &opts
	return c
}

func TranscribeVoiceCommand(ctx context.Context, uid int64, source, connectionID, engine string, audio []byte) (string, error) {
	if len(audio) > voicePersonalMaxBytes || (source == "local" && len(audio) > NavigationMaxAudioBytes) {
		return "", ErrNavigationAudio
	}
	pcm, rate, err := preparePCMSpeechAudio("command.wav", audio)
	if err != nil || (rate != VoiceRate && rate != 24000) || len(pcm) < rate/5 ||
		len(pcm) > rate*2*VoiceSeconds || len(pcm)+44 != len(audio) {
		return "", ErrNavigationAudio
	}
	var text string
	switch source {
	case "local":
		if rate != VoiceRate {
			return "", ErrNavigationAudio
		}
		if connectionID != "" || (engine != "" && !ValidVoiceEngine(engine)) {
			return "", ErrNavigationCommand
		}
		return siteTranscript(ctx, engine, pcm, true)
	case "personal":
		if engine != "" {
			return "", ErrNavigationCommand
		}
		settings, err := Load(ctx, uid)
		if err != nil {
			return "", ErrNavigationUnavailable
		}
		if connectionID == "" {
			connectionID = settings.Transcription
		}
		connection, err := settings.Find(connectionID, "transcription")
		if err != nil {
			return "", ErrNavigationUnavailable
		}
		if (rate == 24000) != (connection.EffectiveProtocol() == "openai-realtime") {
			return "", ErrNavigationAudio
		}
		text, err = Transcribe(ctx, VoiceCommandConnection(connection), "command.wav", audio)
		if err != nil {
			return "", ErrNavigationProvider
		}
	default:
		return "", ErrNavigationCommand
	}
	text = strings.TrimSpace(text)
	if !utf8.ValidString(text) || utf8.RuneCountInString(text) > 240 {
		return "", ErrNavigationCommand
	}
	return text, nil
}
