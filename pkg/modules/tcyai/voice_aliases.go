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
	"errors"
	"slices"
	"strings"
	"unicode"
	"unicode/utf8"

	"golang.org/x/text/unicode/norm"
)

// An alias is a personal bookmark, never a saved transcript or an instruction.
// Referencing a resource does not grant access. Resolution must still use the
// signed-in user's ordinary queries at the moment the shortcut is spoken.
type VoiceAlias struct {
	Phrase     string `json:"phrase" minLength:"2" maxLength:"48" doc:"Short, deliberately assigned spoken name. Letters, digits and spaces only."`
	Page       string `json:"page" minLength:"1" maxLength:"32" doc:"A fixed Astering destination. No URL, script, command or model input."`
	ResourceID int64  `json:"resource_id,omitempty" minimum:"1" maximum:"9007199254740991" doc:"Positive resource number for an individual note, task, project view or space. Does not confer access."`
}

type VoiceAliasBook struct {
	Revision int64        `json:"revision" minimum:"0" doc:"Current account revision. Stale replacements return HTTP 409."`
	Aliases  []VoiceAlias `json:"aliases" maxItems:"48" doc:"All explicitly saved voice shortcuts. An empty array removes the user's shortcuts."`
}

var (
	ErrVoiceAliasInvalid  = errors.New("invalid_voice_alias")
	ErrVoiceAliasConflict = errors.New("stale_voice_aliases")
)

func ReadVoiceAliases(uid int64) (VoiceAliasBook, error) {
	if uid <= 0 {
		return VoiceAliasBook{}, ErrVoiceAliasInvalid
	}
	settingsLock.Lock()
	defer settingsLock.Unlock()
	s, err := read(uid)
	if err != nil {
		return VoiceAliasBook{}, err
	}
	book := s.aliases
	if book.Aliases == nil {
		book.Aliases = []VoiceAlias{}
	}
	return book, nil
}

func validVoiceBookmark(alias VoiceAlias) bool {
	if !slices.Contains(navigationPages, alias.Page) || alias.Page == "unknown" {
		return false
	}
	switch alias.Page {
	case "task", "note", "project", "board", "list", "gantt", "table", "versions", "projectSharing", "projectBackground",
		"principle", "action", "vision", "memory", "journal":
		return alias.ResourceID > 0 && alias.ResourceID <= 9007199254740991
	case "compass":
		return alias.ResourceID >= 0 && alias.ResourceID <= 9007199254740991
	}
	return alias.ResourceID == 0
}

func normalizeVoiceAliases(book *VoiceAliasBook) error {
	if book.Revision < 0 || book.Aliases == nil || len(book.Aliases) > 48 {
		return ErrVoiceAliasInvalid
	}
	book.Aliases = slices.Clone(book.Aliases)
	seen := make(map[string]bool, len(book.Aliases))
	for i, item := range book.Aliases {
		if !validVoiceWords(item.Phrase) || !validVoiceBookmark(item) {
			return ErrVoiceAliasInvalid
		}
		phrase := strings.Join(strings.Fields(norm.NFKC.String(item.Phrase)), " ")
		key := strings.ToLower(strings.ReplaceAll(phrase, " ", ""))
		if seen[key] || utf8.RuneCountInString(key) < 2 || utf8.RuneCountInString(phrase) > 48 ||
			strings.IndexFunc(key, func(c rune) bool { return !unicode.IsLetter(c) && !unicode.IsDigit(c) }) >= 0 {
			return ErrVoiceAliasInvalid
		}
		book.Aliases[i].Phrase = phrase
		seen[key] = true
	}
	return nil
}

func SaveVoiceAliases(uid int64, book VoiceAliasBook) (VoiceAliasBook, error) {
	if uid <= 0 || normalizeVoiceAliases(&book) != nil {
		return VoiceAliasBook{}, ErrVoiceAliasInvalid
	}
	settingsLock.Lock()
	defer func() { settingsLock.Unlock(); cleanupRevokedAccount(uid) }()
	s, err := read(uid)
	if err != nil {
		return VoiceAliasBook{}, err
	}
	if book.Revision != s.aliases.Revision {
		return VoiceAliasBook{}, ErrVoiceAliasConflict
	}
	book.Revision++
	s.aliases = book
	if _, err = writeSettings(uid, s); err != nil {
		return VoiceAliasBook{}, err
	}
	return book, nil
}
