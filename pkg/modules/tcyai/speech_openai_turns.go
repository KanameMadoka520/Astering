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
	"encoding/binary"
	"math"
	"regexp"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/KanameMadoka520/Astering/pkg/modules/tcylocale"
	"github.com/google/uuid"
)

const (
	openAINoteRate  = 24000
	noteBytesPerMS  = openAINoteRate * 2 / 1000
	noteFrameBytes  = 100 * noteBytesPerMS
	notePreRoll     = 3 * noteFrameBytes
	maxPendingTurns = 8
	maxTurnBytes    = 64 * 1024
)

// Measure the AC level in 20 ms windows. Ignore a stable, low noise floor
// without treating a sustained vowel as background after a few frames.
type noteActivity struct {
	floor  float64
	last   float64
	stable int
}

func (a *noteActivity) speaking(pcm []byte) bool {
	low, high := math.MaxFloat64, 0.
	const window = 20 * noteBytesPerMS
	for len(pcm) >= 2 {
		block := pcm[:min(window, len(pcm))]
		pcm = pcm[len(block):]
		var sum, power float64
		n := float64(len(block) / 2)
		for i := 0; i < len(block); i += 2 {
			sample := float64(int16(binary.LittleEndian.Uint16(block[i:]))) // #nosec G115 -- signed PCM16
			sum += sample
			power += sample * sample
		}
		rms := math.Sqrt(max(0, power/n-sum*sum/n/n))
		low, high = min(low, rms), max(high, rms)
	}
	band := (low + high) * 0.5
	steady := high < low*1.65 && band < a.last*1.3 && a.last < band*1.3
	if steady {
		a.stable++
	} else {
		a.stable = 0
	}
	noise := high < low*1.65 && band < 1100 && (a.last == 0 || a.stable >= 3)
	a.last = band
	voiced := !noise && high > max(12, a.floor*1.85)
	if noise {
		a.floor += 0.65 * (band - a.floor)
	} else if !voiced || low < a.floor {
		a.floor += 0.25 * (low - a.floor)
	}
	return voiced
}

// The provider can add punctuation while the speaker is still planning
// the second half of a sentence. Match complete English tokens as well as
// Mandarin continuations, including when switching languages mid-sentence.
//
//nolint:gosmopolitan // Phrases are linguistic clues in the live transcript, not interface labels.
var incompleteNote = regexp.MustCompile(`(?i)(?:我想先|我要先|接下来|然后|因为|所以|但是|不过|或者|以及|还有|比如说?|我的意思是|的话|就是|呃|嗯|的|把|\b(?:and|or|but|so|because|if|to|is|about|with|for|in|the|of|my|a|an|uh|um|i mean))$`)

type notePace struct {
	gapMS int64
}

func (p *notePace) resumed(quiet int64) {
	if quiet >= 200 && quiet <= 2000 {
		p.gapMS = (p.gapMS + quiet) / 2
	}
}

func (p *notePace) next() {
	p.gapMS = p.gapMS * 7 / 10
}

func (p *notePace) boundary(words string, duration, quiet int64) bool {
	if duration >= 25000 {
		return true
	}
	if quiet < 300 {
		return false
	}
	// Only the ending matters here. Do not rescan a long transcript for
	// every incoming 100ms frame.
	text := strings.TrimSpace(words[max(0, len(words)-128):])
	last, _ := utf8.DecodeLastRuneInString(text)
	quiet -= min(450, p.gapMS*65/100)
	switch {
	case strings.ContainsRune("，、：,:…", last) || strings.HasSuffix(text, "..") ||
		incompleteNote.MatchString(strings.TrimRight(text, " 。！？.!?；;")):
		return quiet >= 1400
	case duration >= 16000:
		return quiet >= 300
	case strings.ContainsRune("。！？.!?；;", last):
		return quiet >= 400
	case text == "":
		return quiet >= 1100
	case duration > 8000:
		return quiet >= 600
	default:
		return quiet >= 800
	}
}

type noteTurn struct {
	id       string
	item     string
	startMS  int64
	endMS    int64
	deadline time.Time
	ack      bool
	done     bool
	draft    strings.Builder
	text     string
}

// Socket reads may deliver fragments for the next turn before completing
// the previous one. Only the oldest item can change the visible caption or
// append to the article. Provider item IDs never become client segment IDs.
type noteTurns struct {
	commands  bool
	active    *noteTurn
	pending   []*noteTurn
	retired   map[string]string
	published string
	total     int
	send      func(LiveSpeechDelta) error
}

func (n *noteTurns) start(ms int64) {
	n.active = &noteTurn{id: uuid.NewString(), startMS: ms}
}

func (n *noteTurns) commit(endMS int64) error {
	if n.active == nil || len(n.pending) >= maxPendingTurns {
		return tcylocale.Error("speechStream")
	}
	n.active.endMS = endMS
	n.active.deadline = time.Now().Add(liveSpeechFinishTimeout)
	n.pending = append(n.pending, n.active)
	n.active = nil
	return nil
}

// An empty item ID finds the first turn without a provider ID.
func (n *noteTurns) findItem(id string) *noteTurn {
	for _, p := range n.pending {
		if p.item == id {
			return p
		}
	}
	if n.active != nil && n.active.item == id {
		return n.active
	}
	return nil
}

// Commits are accepted in send order. If a partial already identified
// this item, a different acknowledgement must never finalize it.
func (n *noteTurns) acknowledge(turn *noteTurn, id string) error {
	for _, p := range n.pending {
		if p.ack {
			continue
		}
		if (turn != nil && turn != p) || (p.item != "" && p.item != id) {
			return tcylocale.Error("speechProtocol10")
		}
		p.ack = true
		p.item = id
		return nil
	}
	return tcylocale.Error("speechProtocol04")
}

func (n *noteTurns) receive(e *liveSpeechEvent) error {
	switch e.Type {
	case "input_audio_buffer.committed", "conversation.item.input_audio_transcription.delta", "conversation.item.input_audio_transcription.completed":
	default:
		return nil
	}
	if e.ItemID == "" || len(e.ItemID) > 256 {
		return tcylocale.Error("speechProtocol09")
	}
	if final, ok := n.retired[e.ItemID]; ok {
		if e.Type == "conversation.item.input_audio_transcription.completed" && final != e.Transcript {
			return tcylocale.Error("speechProtocol10")
		}
		return nil
	}
	turn := n.findItem(e.ItemID)
	switch e.Type {
	case "input_audio_buffer.committed":
		return n.acknowledge(turn, e.ItemID)
	case "conversation.item.input_audio_transcription.delta":
		if turn == nil {
			turn = n.findItem("")
			if turn == nil {
				return tcylocale.Error("speechProtocol09")
			}
			turn.item = e.ItemID
		}
		if turn.done || e.Delta == "" {
			return nil
		}
		if turn.draft.Len()+len(e.Delta) > maxTurnBytes {
			return tcylocale.Error("speechTranscriptSize")
		}
		turn.draft.WriteString(e.Delta)
	case "conversation.item.input_audio_transcription.completed":
		if turn == nil || !turn.ack || (turn.done && turn.text != e.Transcript) {
			return tcylocale.Error("speechProtocol12")
		}
		if len(e.Transcript) > maxTurnBytes {
			return tcylocale.Error("speechTranscriptSize")
		}
		turn.text = e.Transcript
		turn.done = true
	}
	return n.publish()
}

func (n *noteTurns) publish() error {
	for len(n.pending) > 0 && n.pending[0].done {
		p := n.pending[0]
		n.total += len(p.text)
		if n.total > speechResponseLimit || len(n.retired) >= 1024 {
			return tcylocale.Error("speechTranscriptSize")
		}
		if n.retired == nil {
			n.retired = make(map[string]string)
		}
		n.retired[p.item] = p.text
		n.pending[0] = nil
		n.pending = n.pending[1:]
		// An empty final retracts an interim caption without saving a sentence.
		hasText := strings.TrimSpace(p.text) != ""
		if (hasText || n.published != "" || n.commands) && n.send != nil {
			if err := n.send(p.delta(p.text, true)); err != nil {
				return err
			}
		}
		n.published = ""
	}
	head := n.active
	if len(n.pending) > 0 {
		head = n.pending[0]
	}
	if head != nil && head.draft.Len() > 0 && n.published != head.draft.String() {
		n.published = head.draft.String()
		if n.send != nil {
			return n.send(head.delta(n.published, false))
		}
	}
	return nil
}

func (p *noteTurn) delta(text string, final bool) LiveSpeechDelta {
	return LiveSpeechDelta{
		ID:              p.id,
		Text:            text,
		StartMS:         p.startMS,
		EndMS:           p.endMS,
		TimingEstimated: true,
		Final:           final,
	}
}
