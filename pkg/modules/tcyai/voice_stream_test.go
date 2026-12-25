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
	"encoding/binary"
	"io"
	"testing"
	"time"

	"github.com/stretchr/testify/require"
)

func TestVoiceStreamTailPreview(t *testing.T) {
	var b voiceBuffer
	require.NoError(t, b.appendFrame(bytes.Repeat([]byte{80, 0}, 620*VoiceRate/1000)))
	require.True(t, b.previewDue())
	require.NoError(t, b.appendFrame(make([]byte, voiceTailBytes-2)))
	require.False(t, b.previewDue(), "do not speculate on a clipped final syllable")
	require.NoError(t, b.appendFrame([]byte{0, 0}))
	require.True(t, b.previewDue(), "finish decoding while waiting for the endpoint")
	require.False(t, b.previewDue(), "do not repeat a dropped speculative decode")
	// At most one extra preview per utterance, even for pauses in a long sentence.
	require.NoError(t, b.appendFrame([]byte{80, 0}))
	require.NoError(t, b.appendFrame(make([]byte, voiceTailBytes)))
	require.False(t, b.previewDue())
	require.NoError(t, b.appendFrame(bytes.Repeat([]byte{80, 0}, VoiceRate/2)))
	require.True(t, b.previewDue(), "normal caption cadence must continue")

	var clipped voiceBuffer
	require.NoError(t, clipped.appendFrame(make([]byte, voiceBytesPerMS*400)))
	require.NoError(t, clipped.appendFrame([]byte{80, 0}))
	require.NoError(t, clipped.appendFrame(make([]byte, voiceTailBytes)))
	require.False(t, clipped.previewDue(), "no extra work for an isolated spike")
}

func TestVoiceStreamOnlyReusesIdenticalAudio(t *testing.T) {
	listener := navigationTestSocket(t)
	var b voiceBuffer
	require.NoError(t, b.appendFrame(bytes.Repeat([]byte{40, 0}, VoiceRate/2)))
	require.NoError(t, b.appendFrame(make([]byte, voiceTailBytes)))
	answer := make(chan string, 1)
	go func() {
		word, _ := b.decode(t.Context(), "balanced", false)
		answer <- word
	}()
	conn, err := listener.Accept()
	require.NoError(t, err)
	defer conn.Close()
	require.NoError(t, conn.SetDeadline(time.Now().Add(time.Second)))
	header := make([]byte, 5)
	_, err = io.ReadFull(conn, header)
	require.NoError(t, err)
	require.Equal(t, byte('P'), header[0])
	payload := make([]byte, binary.BigEndian.Uint32(header[1:]))
	_, err = io.ReadFull(conn, payload)
	require.NoError(t, err)
	_, err = conn.Write([]byte{0, 0, 0, 5, 'n', 'o', 't', 'e', 's'})
	require.NoError(t, err)
	require.Equal(t, "notes", <-answer)
	require.Equal(t, b.samples(), payload)
	require.NoError(t, listener.Close())
	require.NoError(t, b.appendFrame(make([]byte, voiceTailBytes)))
	got, err := b.decode(t.Context(), "balanced", true)
	require.NoError(t, err)
	require.Equal(t, "notes", got)
	require.NoError(t, b.appendFrame([]byte{13, 0}))
	_, err = b.decode(t.Context(), "balanced", true)
	require.ErrorIs(t, err, ErrNavigationUnavailable, "one more voiced sample invalidates the cached decode")
}
