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
	"encoding/json"
	"io"
	"slices"
	"strings"
	"unicode/utf8"

	"golang.org/x/text/unicode/norm"
)

var voiceSurfaces = []string{"calendar", "notes", "board", "table"}

// The model only sees controls relevant to a mounted page. This is also the
// server-side allowlist, independent of how the prompt is interpreted.
func surfaceControls(surface string) []string {
	var actions []string
	switch surface {
	case "calendar":
		actions = []string{"next", "previous", "nextDay", "previousDay", "nextWeek", "previousWeek", "nextMonth", "previousMonth"}
	case "notes":
		actions = []string{"next", "previous", "nextPage", "previousPage", "preview", "article", "transcript"}
	case "board":
		actions = []string{"next", "previous", "firstColumn", "lastColumn", "column"}
	case "table":
		actions = []string{"left", "right"}
	default:
		return nil
	}
	return append(actions, "top", "bottom", "scrollUp", "scrollDown")
}

func surfaceInstructions(surface string) string {
	actions := surfaceControls(surface)
	if len(actions) == 0 {
		return ""
	}
	tip := ""
	switch surface {
	case "board":
		tip = " For column by name include the exact column name in subject. next/previous move one column."
	case "calendar":
		tip = " next/previous step by one visible range. For an absolute date use normal calendar fields instead."
	case "notes":
		tip = " next/previous read the adjacent article. transcript displays text only."
	}
	return "\nOnly for a request about the already open " + surface + " surface use {\"page\":\"" + surface +
		"\",\"control\":\"...\"}. Allowed controls: " + strings.Join(actions, ", ") +
		". Never combine with navigation fields." + tip
}

// Decode the small, flat protocol explicitly. The standard struct decoder
// otherwise accepts case-insensitive keys, duplicate assignments and nulls.
func decodeIntent(data string) (NavigationIntent, bool) {
	var intent NavigationIntent
	fields := map[string]any{
		"page":            &intent.Page,
		"subject":         &intent.Subject,
		"in_project":      &intent.InProject,
		"current_project": &intent.CurrentProject,
		"note_filter":     &intent.NoteFilter,
		"section":         &intent.Section,
		"column":          &intent.Column,
		"control":         &intent.Control,
		"view":            &intent.View,
		"period":          &intent.Period,
		"reference":       &intent.Reference,
	}
	d := json.NewDecoder(strings.NewReader(data))
	if start, err := d.Token(); err != nil || start != json.Delim('{') {
		return intent, false
	}
	for d.More() {
		token, err := d.Token()
		key, ok := token.(string)
		if err != nil || !ok || fields[key] == nil {
			return intent, false
		}
		var raw json.RawMessage
		if d.Decode(&raw) != nil || string(raw) == "null" || json.Unmarshal(raw, fields[key]) != nil {
			return intent, false
		}
		delete(fields, key)
	}
	end, err := d.Token()
	return intent, err == nil && end == json.Delim('}') && d.Decode(new(any)) == io.EOF
}

func voiceKey(text string) string {
	return strings.ToLower(strings.Join(strings.Fields(norm.NFKC.String(text)), ""))
}

func voiceWordByte(b byte) bool {
	return b >= 'a' && b <= 'z' || b >= '0' && b <= '9'
}

// Preserve word boundaries in the original utterance even if ASR inserts
// spaces inside a name. "Hand Out" can mean "Handout", "Lab 123" cannot mean "Lab 12".
func matchesSpokenPhrase(turn, key string) bool {
	text := strings.ToLower(strings.Join(strings.Fields(norm.NFKC.String(turn)), " "))
	for start := range text {
		if text[start] != key[0] || start > 0 && voiceWordByte(key[0]) && voiceWordByte(text[start-1]) {
			continue
		}
		end, matched := start, 0
		for end < len(text) && matched < len(key) {
			if text[end] == key[matched] {
				matched++
			} else if text[end] != ' ' {
				break
			}
			end++
		}
		if matched == len(key) && (end == len(text) || !voiceWordByte(key[matched-1]) || !voiceWordByte(text[end])) {
			return true
		}
	}
	return false
}

// An ASR engine can insert spaces between syllables. Compare each turn
// separately, without joining two unrelated phrases into one resource name.
func groundedSubject(command, name string) bool {
	if name == "" {
		return true
	}
	key := voiceKey(name)
	if key == "" || !validVoiceWords(name) || utf8.RuneCountInString(name) > 120 || strings.ContainsAny(key, "/\\<>") {
		return false
	}
	for turn := range strings.SplitSeq(command, "\n") {
		if matchesSpokenPhrase(turn, key) {
			return true
		}
	}
	return false
}

func parseSpokenIntent(command string, message Message, surface string, recent []VoiceTurn) NavigationResult {
	if len(message.ToolCalls) != 0 || len(message.Content) > navigationMaxReply || !utf8.ValidString(message.Content) {
		return unknownNavigation("invalid")
	}
	data := strings.TrimSpace(message.Content)
	if strings.HasPrefix(data, "```json") && strings.HasSuffix(data, "```") {
		data = strings.TrimSuffix(strings.TrimPrefix(data, "```json"), "```")
	}
	intent, ok := decodeIntent(data)
	if !ok || !intent.validDestination() {
		return unknownNavigation("invalid")
	}
	if intent.Page == "unknown" {
		return unknownNavigation("uncertain")
	}
	intent.Subject = strings.TrimSpace(intent.Subject)
	intent.InProject = strings.TrimSpace(intent.InProject)
	if reason := intent.checkNames(command); reason != "" {
		return unknownNavigation(reason)
	}
	if !intent.validControl(surface) {
		return unknownNavigation("context")
	}
	if intent.Reference != nil {
		if !validVoiceReference(intent, recent) {
			return unknownNavigation("context")
		}
	} else if intent.Subject == "" && (intent.Page == "task" || intent.Page == "note") {
		return unknownNavigation("ungrounded")
	}
	return NavigationResult{Intent: intent}
}

func (i NavigationIntent) validDestination() bool {
	if !slices.Contains(navigationPages, i.Page) {
		return false
	}
	if i.View != "" && (i.Page != "calendar" || !slices.Contains(navigationViews, i.View)) {
		return false
	}
	if i.Period != "" && (i.Page != "calendar" && i.Page != "notes" || !slices.Contains(navigationPeriods, i.Period)) {
		return false
	}
	return i.NoteFilter == "" || i.Page == "notes" && slices.Contains(navigationNoteFilters, i.NoteFilter)
}

func (i NavigationIntent) checkNames(command string) string {
	notesLookup := i.Page == "notes" && (i.Period != "" || i.NoteFilter != "")
	if (i.Column != "" || i.Section != "") && (i.Control != "" || i.Reference != nil) {
		return "context"
	}
	now, _, _ := strings.Cut(command, "\n")
	if i.Column != "" && (i.Page != "board" || i.Subject == "" || !groundedSubject(now, i.Column)) {
		return "ungrounded"
	}
	if i.Section != "" && ((!notesLookup && i.Page != "note") || !slices.Contains(navigationSections, i.Section)) {
		return "context"
	}
	if i.Subject != "" && !navigationSubjectSupported(i.Page) && !notesLookup || !groundedSubject(command, i.Subject) ||
		!groundedSubject(command, i.InProject) {
		return "ungrounded"
	}
	scoped := i.InProject != "" || i.CurrentProject
	if scoped && (i.Page != "task" || i.Subject == "" || i.Reference != nil || i.CurrentProject && i.InProject != "") {
		return "scope"
	}
	return ""
}

func (i NavigationIntent) validControl(surface string) bool {
	if i.Control == "" {
		return true
	}
	return i.Page == surface && slices.Contains(surfaceControls(surface), i.Control) &&
		i.Reference == nil && i.NoteFilter == "" && i.Period == "" && i.View == "" &&
		(i.Control == "column") == (i.Subject != "")
}
