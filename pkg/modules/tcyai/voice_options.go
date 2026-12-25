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
	"encoding/json"
	"slices"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"
)

// Voice control reuses model choices, never a scenario's write grants,
// conversation, project, search configuration or MCP servers.
type VoiceChoice struct {
	ExpiresAt    *time.Time `json:"expires_at,omitempty" doc:"Exclusive grant expiry, absent for owned and open-ended connections."`
	SharedBy     string     `json:"shared_by,omitempty" doc:"Operator providing this connection, absent for your own models."`
	SampleRate   int        `json:"sample_rate,omitempty" doc:"PCM input sample rate for real-time speech connections."`
	ID           string     `json:"id" doc:"Profile ID for intent, connection ID for transcription. Empty for the default assistant."`
	Name         string     `json:"name" doc:"User-provided label. Empty for the default assistant."`
	Model        string     `json:"model" doc:"Configured model name."`
	ConnectionID string     `json:"connection_id" doc:"Expected connection for this choice. Reject stale profile assignments."`
	Streaming    bool       `json:"streaming" doc:"Connection supports live audio or streaming responses."`
}

type VoiceOptions struct {
	Profiles      []VoiceChoice `json:"profiles" doc:"Default assistant and usable personal templates."`
	Speech        []VoiceChoice `json:"speech" doc:"Enabled personal and explicitly shared speech connections."`
	DefaultSpeech string        `json:"default_speech" doc:"Current usable default transcription ID, if any."`
}

// Distinct from the small capability check, so normal local use never
// needs to request the user's model names or other settings.
func PersonalVoiceOptions(ctx context.Context, uid int64) (VoiceOptions, error) {
	s, err := Load(ctx, uid)
	if err != nil {
		return VoiceOptions{}, ErrNavigationUnavailable
	}
	return voiceOptions(s), nil
}

func voiceOptions(s Settings) VoiceOptions {
	options := VoiceOptions{
		Profiles: []VoiceChoice{},
		Speech:   []VoiceChoice{},
	}
	for _, c := range s.RuntimeConnections() {
		if c.Kind != "transcription" || (c.Speech != nil && c.Speech.Disabled) {
			continue
		}
		if c.ID == s.Transcription {
			options.DefaultSpeech = c.ID
		}
		rate, err := ShortSpeechSampleRate(c)
		options.Speech = append(options.Speech, VoiceChoice{
			ExpiresAt:    c.ShareExpiry(),
			SharedBy:     c.SharedBy(),
			SampleRate:   rate,
			ID:           c.ID,
			Name:         c.Name,
			ConnectionID: c.ID,
			Model:        c.Model,
			Streaming:    err == nil,
		})
	}
	add := func(id, name string) {
		c, _, err := voiceAssistant(s, id, "")
		if err == nil {
			options.Profiles = append(options.Profiles, VoiceChoice{
				ExpiresAt:    c.ShareExpiry(),
				SharedBy:     c.SharedBy(),
				ID:           id,
				Name:         name,
				ConnectionID: c.ID,
				Model:        c.Model,
				Streaming:    !c.NonStreaming,
			})
		}
	}
	add("", "")
	for _, p := range s.Preferences.Profiles {
		add(p.ID, p.Name)
	}
	return options
}

// Resolve at execution time using the authenticated account's settings.
// A removed or reassigned template must never silently select another API.
func voiceAssistant(s Settings, profileID, expectedID string) (Connection, int, error) {
	id, timeout := s.Assistant, 25
	if profileID != "" {
		index := slices.IndexFunc(s.Preferences.Profiles, func(p AssistantProfile) bool {
			return p.ID == profileID
		})
		if index < 0 {
			return Connection{}, 0, ErrNavigationUnavailable
		}
		o := s.Preferences.Profiles[index].Options
		if o.ConnectionID != "" {
			id = o.ConnectionID
		}
		if o.TimeoutSeconds > 0 {
			timeout = min(timeout, o.TimeoutSeconds)
		}
	}
	if id == "" || (expectedID != "" && id != expectedID) {
		return Connection{}, 0, ErrNavigationUnavailable
	}
	c, err := s.Find(id, "chat")
	if err != nil {
		return Connection{}, 0, ErrNavigationUnavailable
	}
	return c, timeout, nil
}

type VoiceTurn struct {
	Text string `json:"text" minLength:"1" maxLength:"240" doc:"Words spoken or typed by the user. No result or page content."`
	Page string `json:"page" minLength:"1" maxLength:"24" doc:"The validated destination that opened."`
}

type VoiceCommand struct {
	Surface      string      `json:"surface,omitempty" enum:"calendar,notes,board,table" doc:"Optional active control surface. A public page kind only, never a title, route or resource number."`
	Method       string      `json:"method" enum:"local,assistant" doc:"Site matcher or explicitly enabled model. No implicit escalation."`
	Text         string      `json:"text" minLength:"1" maxLength:"240" doc:"One command. No document contents."`
	ProfileID    string      `json:"profile_id,omitempty" maxLength:"80" doc:"Account-owned custom Arona profile. Empty follows the default connection."`
	ConnectionID string      `json:"connection_id,omitempty" maxLength:"80" doc:"Expected resolved profile connection. Cannot override a template."`
	Recent       []VoiceTurn `json:"recent,omitempty" maxItems:"4" doc:"Optional short-lived context in this voice session. Model mode only."`
}

func validVoiceWords(text string) bool {
	return strings.TrimSpace(text) != "" && utf8.ValidString(text) &&
		utf8.RuneCountInString(text) <= 240 && strings.IndexFunc(text, unicode.IsControl) < 0
}

func (r VoiceCommand) context(now string) (content, quoted string, err error) {
	if r.Surface != "" && !slices.Contains(voiceSurfaces, r.Surface) {
		return "", "", ErrNavigationCommand
	}
	if len(r.Recent) == 0 && r.Surface == "" {
		return now, now, nil
	}
	if len(r.Recent) > 4 {
		return "", "", ErrNavigationCommand
	}
	words := []string{now}
	for _, turn := range r.Recent {
		if !validVoiceWords(turn.Text) || turn.Page == "unknown" || !slices.Contains(navigationPages, turn.Page) {
			return "", "", ErrNavigationCommand
		}
		words = append(words, turn.Text)
	}
	// History is data in the same user message. No model-created history,
	// assistant roles, page names from the database, URLs or document IDs.
	data, err := json.Marshal(struct {
		Surface string      `json:"surface,omitempty"`
		Recent  []VoiceTurn `json:"recent,omitempty"`
		Now     string      `json:"now"`
	}{
		Surface: r.Surface,
		Recent:  r.Recent,
		Now:     now,
	})
	if err != nil {
		return "", "", ErrNavigationCommand
	}
	return string(data), strings.Join(words, "\n"), nil
}
