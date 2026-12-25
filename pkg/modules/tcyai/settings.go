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

//nolint:gosmopolitan // This fork intentionally provides Chinese prompts and user-facing messages.
package tcyai

import (
	"context"
	"crypto/aes"
	"crypto/cipher"
	"crypto/rand"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"sync"

	"github.com/KanameMadoka520/Astering/pkg/modules/tcylocale"

	"github.com/KanameMadoka520/Astering/pkg/config"
)

type Connection struct {
	share              *sharedAccess
	CopyKeyFrom        string         `json:"copy_key_from,omitempty" maxLength:"80" writeOnly:"true" doc:"Save-only source connection ID. Copies this account’s saved chat key to a new chat connection at the same credential destination; never persisted or returned."`
	Speech             *SpeechOptions `json:"speech,omitempty" doc:"Optional provider-specific speech recognition configuration."`
	AutoCompactTokens  int64          `json:"auto_compact_tokens,omitempty" minimum:"0" maximum:"9007199254740991" doc:"Soft input threshold for automatic compaction; zero derives from declared capacity or uses a 128000-token policy, never a capacity claim."`
	DisableAutoCompact bool           `json:"disable_auto_compact,omitempty" doc:"Disable automatic context checkpoints for this connection."`
	WebSearchProtocol  string         `json:"web_search_protocol,omitempty" enum:",deepseek,openai-responses,openai-chat,anthropic,gemini" doc:"Explicit search adapter; empty disables search. Independent of chat protocol and model name."`
	WebSearchBaseURL   string         `json:"web_search_base_url,omitempty" doc:"Optional search API base on the same origin as this connection. Empty uses the chat base (official DeepSeek uses /v1)."`
	WebSearchModel     string         `json:"web_search_model,omitempty" maxLength:"150" doc:"Optional search model; empty uses this connection model. DeepSeek search does not use a model."`

	Persona          string             `json:"-"`
	ContextWindow    int64              `json:"context_window,omitempty" minimum:"0" maximum:"9007199254740991" doc:"Declared model context capacity in tokens; zero uses known provider metadata or remains unknown."`
	MaxOutputTokens  int64              `json:"max_output_tokens,omitempty" minimum:"0" maximum:"9007199254740991" doc:"Per-request output allowance; zero uses provider defaults, or a visible protocol fallback when required."`
	InputTypes       []string           `json:"input_types,omitempty" maxItems:"2" uniqueItems:"true" doc:"Model capabilities: text and optionally image. Empty uses known provider metadata or text only."`
	OutputTokenField string             `json:"output_token_field,omitempty" enum:",max_tokens,max_completion_tokens" doc:"OpenAI Chat compatibility override; empty chooses the protocol default."`
	Resolved         *ModelCapabilities `json:"resolved,omitempty" readOnly:"true" doc:"Effective capacities and input types, resolved by the server; never accepted as configuration."`
	NonStreaming     bool               `json:"non_streaming,omitempty" doc:"Explicitly opt out of streaming. Streaming is the default for text models."`
	Protocol         string             `json:"protocol,omitempty" enum:"openai-chat,openai-responses,anthropic,gemini,openai-transcription,openai-audio,dashscope-asr,qwen-asr-realtime,dashscope-file-asr,volcengine-asr,openai-realtime,elevenlabs-transcription,elevenlabs-realtime,soniox-realtime,mimo-asr,sensevoice" doc:"Wire protocol. Omitted legacy values are inferred from kind."`
	ID               string             `json:"id" minLength:"1" maxLength:"80" doc:"Stable connection identifier."`
	Name             string             `json:"name" minLength:"1" maxLength:"100" doc:"Display name."`
	BaseURL          string             `json:"base_url" doc:"OpenAI-compatible API base, including /v1 when required."`
	Model            string             `json:"model" minLength:"1" maxLength:"150" doc:"Provider model identifier."`
	Kind             string             `json:"kind" enum:"chat,transcription" doc:"Text-model or speech-recognition connection; the explicit protocol chooses the upstream API."`
	APIKey           string             `json:"api_key,omitempty" writeOnly:"true" doc:"Write-only key. Empty preserves the saved key when the endpoint is unchanged."`
	HasKey           bool               `json:"has_key" readOnly:"true" doc:"Whether a key is saved; the key itself is never returned."`
}

type Settings struct {
	aliases       VoiceAliasBook
	sources       map[string]string
	available     []Connection
	Shared        []SharedConnection   `json:"shared_connections,omitempty" readOnly:"true" doc:"Usable grants only, separate from editable connections. Never accepted on save."`
	ShareControls []ShareControl       `json:"share_controls,omitempty" readOnly:"true" doc:"Management metadata for this operator's own saved connections."`
	Persona       string               `json:"persona,omitempty" enum:"arona,none" doc:"Arona character tone (default) or neutral. Never changes tool permissions."`
	Preferences   AssistantPreferences `json:"preferences" readOnly:"true" doc:"Personal assistant profiles; updated separately to avoid overwriting connection secrets."`
	Connections   []Connection         `json:"connections" maxItems:"20" doc:"Connections owned by the current user."`
	Assistant     string               `json:"assistant" doc:"Connection used by the task agent."`
	Transcription string               `json:"transcription" doc:"Connection used for speech recognition."`
	Cleanup       string               `json:"cleanup" doc:"Optional chat connection for cleaning up transcripts. Empty disables cleanup."`
}

// Private storage is a superset of the original format. Bindings cannot be
// restored, forged or replaced by submitting a previous API response.
type storedSettings struct {
	Settings
	Aliases VoiceAliasBook    `json:"voice_aliases,omitzero"`
	Sources map[string]string `json:"share_sources,omitempty"`
}

var settingsLock sync.Mutex

func fileFor(uid int64) string {
	return filepath.Join(config.FilesBasePath.GetString(), ".tcymc-ai", fmt.Sprintf("%d.enc", uid))
}

func aead() (cipher.AEAD, error) {
	key := sha256.Sum256([]byte("tcymc-ai-settings-v1:" + config.ServiceSecret.GetString()))
	block, err := aes.NewCipher(key[:])
	if err != nil {
		return nil, err
	}
	return cipher.NewGCM(block)
}

func read(uid int64) (s Settings, err error) {
	if accountDeleted(uid) {
		return s, ErrAccountDeleted
	}
	s.Connections = []Connection{}
	data, err := os.ReadFile(fileFor(uid))
	if errors.Is(err, os.ErrNotExist) {
		return s, nil
	}
	if err != nil {
		return s, err
	}
	a, err := aead()
	if err != nil {
		return s, err
	}
	if len(data) < a.NonceSize() {
		return s, tcylocale.Error("e14")
	}
	plain, err := a.Open(nil, data[:a.NonceSize()], data[a.NonceSize():], []byte(fmt.Sprint(uid)))
	if err != nil {
		return s, tcylocale.Error("e13")
	}
	saved := storedSettings{Settings: s}
	err = json.Unmarshal(plain, &saved)
	s = saved.Settings
	s.aliases = saved.Aliases
	s.sources = saved.Sources
	s.Shared, s.ShareControls = nil, nil
	for i := range s.Connections {
		s.Connections[i].CopyKeyFrom = ""
	}
	return s, err
}

func Load(ctx context.Context, uid int64) (Settings, error) {
	settingsLock.Lock()
	s, err := read(uid)
	settingsLock.Unlock()
	if err != nil {
		return Settings{}, err
	}
	if err = s.loadShared(ctx, uid); err != nil {
		return Settings{}, err
	}
	return s, nil
}

func Redact(s Settings) Settings {
	s.aliases = VoiceAliasBook{}
	s.sources, s.available = nil, nil
	s.Connections = append([]Connection{}, s.Connections...)
	for i := range s.Connections {
		s.Connections[i].Protocol = s.Connections[i].EffectiveProtocol()
		s.Connections[i].HasKey = s.Connections[i].APIKey != ""
		s.Connections[i].APIKey = ""
		s.Connections[i].CopyKeyFrom = ""
		resolved := s.Connections[i].Capabilities()
		s.Connections[i].Resolved = &resolved
	}
	return s
}

func (s *Settings) Find(id, kind string) (Connection, error) {
	if isSharedID(id) {
		for _, c := range s.available {
			if c.ID == id && c.Kind == kind {
				c.Persona = s.Persona
				return c, nil
			}
		}
		return Connection{}, tcylocale.Error("sharedConnectionUnavailable")
	}
	for _, c := range s.Connections {
		if c.ID == id && c.Kind == kind {
			if kind == "transcription" && c.Speech != nil && c.Speech.Disabled {
				return Connection{}, tcylocale.Error("speechDisabled")
			}
			c.Persona = s.Persona
			return c, nil
		}
	}
	return Connection{}, tcylocale.Error("e46")
}

func Save(ctx context.Context, uid int64, s Settings) (result Settings, err error) {
	s.Shared, s.ShareControls, s.available, s.sources = nil, nil, nil, nil
	settingsLock.Lock()
	defer func() {
		if err != nil {
			result = Redact(result)
		}
		settingsLock.Unlock()
		cleanupRevokedAccount(uid)
	}()
	old, err := read(uid)
	if err != nil {
		return s, err
	}
	if s.Persona != "" && s.Persona != "arona" && s.Persona != "none" {
		return s, tcylocale.Error("modelCapacityInvalid")
	}
	if len(s.Connections) > 20 {
		return s, tcylocale.Error("e30")
	}
	s.Connections = append([]Connection(nil), s.Connections...)
	ids := map[string]bool{}
	for i := range s.Connections {
		c := &s.Connections[i]
		if err := validateConnection(c, ids); err != nil {
			return s, err
		}
		if c.CopyKeyFrom != "" {
			if err := copyConnectionKey(c, old); err != nil {
				return s, err
			}
		}
		if c.APIKey == "" {
			for _, prev := range old.Connections {
				if prev.ID == c.ID {
					if !sameSpeechSecretDestination(prev, *c) && prev.APIKey != "" {
						return s, tcylocale.Error("e29")
					}
					c.APIKey = prev.APIKey
				}
			}
		}
		c.HasKey = false
	}
	detached, renamed := s.retainBindings(old)
	if err := s.loadShared(ctx, uid); err != nil {
		return s, err
	}
	for _, role := range []struct{ id, kind, before string }{
		{s.Assistant, "chat", old.Assistant},
		{s.Cleanup, "chat", old.Cleanup},
		{s.Transcription, "transcription", old.Transcription},
	} {
		if role.id != "" {
			// A revoked default remains visibly unavailable. It must not
			// prevent independent edits or silently select another provider.
			if _, e := s.Find(role.id, role.kind); e != nil && (!isSharedID(role.id) || role.id != role.before) {
				return s, e
			}
		}
	}
	s.Preferences = old.Preferences
	s.aliases = old.aliases
	result, err = writeSettings(uid, s)
	if err == nil {
		updateBindings(uid, detached, renamed)
	}
	return result, err
}

// Only persisted source connections participate, so drafts cannot form key-copy chains.
func copyConnectionKey(target *Connection, old Settings) error {
	if target.APIKey != "" || target.Kind != "chat" {
		return tcylocale.Error("connectionKeyCopyInvalid")
	}
	var source *Connection
	for i := range old.Connections {
		connection := &old.Connections[i]
		if connection.ID == target.ID {
			return tcylocale.Error("connectionKeyCopyInvalid")
		}
		if connection.ID == target.CopyKeyFrom {
			source = connection
		}
	}
	if source == nil || source.Kind != "chat" || source.APIKey == "" ||
		source.EffectiveProtocol() != target.EffectiveProtocol() || !sameSpeechSecretDestination(*source, *target) {
		return tcylocale.Error("connectionKeyCopyInvalid")
	}
	target.APIKey = source.APIKey
	target.CopyKeyFrom = ""
	return nil
}

func writeSettings(uid int64, s Settings) (Settings, error) {
	var result Settings
	err := withAccountWrite(uid, func() error {
		var writeErr error
		result, writeErr = writeSettingsFile(uid, s)
		return writeErr
	})
	return result, err
}

func writeSettingsFile(uid int64, s Settings) (Settings, error) {
	if accountDeleted(uid) {
		return s, ErrAccountDeleted
	}
	s.Connections = append([]Connection(nil), s.Connections...)
	for i := range s.Connections {
		s.Connections[i].CopyKeyFrom = ""
	}
	saved := storedSettings{
		Settings: s,
		Aliases:  s.aliases,
		Sources:  s.sources,
	}
	saved.Shared, saved.ShareControls = nil, nil
	plain, err := json.Marshal(saved)
	if err != nil {
		return s, err
	}
	a, err := aead()
	if err != nil {
		return s, err
	}
	nonce := make([]byte, a.NonceSize())
	if _, err = rand.Read(nonce); err != nil {
		return s, err
	}
	data := a.Seal(nonce, nonce, plain, []byte(fmt.Sprint(uid)))
	path := fileFor(uid)
	if err = os.MkdirAll(filepath.Dir(path), 0700); err != nil {
		return s, err
	}
	f, err := os.CreateTemp(filepath.Dir(path), fmt.Sprintf(".settings-%d-*", uid))
	if err != nil {
		return s, err
	}
	defer os.Remove(f.Name())
	if _, err = f.Write(data); err != nil {
		_ = f.Close()
		return s, err
	}
	if err = f.Close(); err != nil {
		return s, err
	}
	if err = os.Rename(f.Name(), path); err != nil {
		return s, err
	}
	return Redact(s), nil
}

func validateConnection(c *Connection, ids map[string]bool) error {
	if isSharedID(c.ID) || c.share != nil {
		return tcylocale.Error("sharedConnectionReadOnly")
	}
	c.Resolved = nil
	if err := c.validateCapabilities(); err != nil {
		return err
	}
	c.BaseURL = strings.TrimRight(strings.TrimSpace(c.BaseURL), "/")
	if err := validateSpeech(*c); err != nil {
		return err
	}
	u, e := url.Parse(speechBase(*c))
	schemeAllowed := e == nil && (u.Scheme == "https" || (u.Scheme == "wss" && isSpeechSocketProtocol(c.EffectiveProtocol())))
	if !schemeAllowed || u.Hostname() == "" || u.User != nil || u.RawQuery != "" || u.Fragment != "" {
		return tcylocale.Error("e35")
	}
	if c.ID == "" || ids[c.ID] || c.Name == "" || c.Model == "" || (c.Kind != "chat" && c.Kind != "transcription") {
		return tcylocale.Error("e49")
	}
	if err := c.ValidateProtocol(); err != nil {
		return err
	}
	if err := validateSearch(c); err != nil {
		return err
	}
	c.Protocol = c.EffectiveProtocol()
	ids[c.ID] = true
	return nil
}

func (c Connection) EffectiveProtocol() string {
	if c.Protocol != "" {
		return c.Protocol
	}
	if c.Kind == "transcription" {
		return "openai-transcription"
	}
	return "openai-chat"
}
func (c Connection) ValidateProtocol() error {
	p := c.EffectiveProtocol()
	if c.Kind == "chat" && (p == "openai-chat" || p == "openai-responses" || p == "anthropic" || p == "gemini") {
		return nil
	}
	if c.Kind == "transcription" && (p == "openai-transcription" || p == "openai-audio" || p == "gemini" || isNativeSpeechProtocol(p)) {
		return nil
	}
	return tcylocale.Error("e11")
}

// ResolveConnection accepts draft metadata but only reuses this user's saved key at the same endpoint.
func ResolveConnection(ctx context.Context, uid int64, c Connection) (Connection, error) {
	if c.CopyKeyFrom != "" {
		return Connection{}, tcylocale.Error("connectionKeyCopyInvalid")
	}
	if err := validateConnection(&c, map[string]bool{}); err != nil {
		return c, err
	}
	if c.APIKey != "" {
		return c, nil
	}
	s, err := Load(ctx, uid)
	if err != nil {
		return c, err
	}
	for _, saved := range s.Connections {
		if saved.ID == c.ID && sameSpeechSecretDestination(saved, c) {
			c.APIKey = saved.APIKey
			break
		}
	}
	return c, nil
}

func sameSpeechSecretDestination(a, b Connection) bool {
	if a.BaseURL != b.BaseURL {
		return false
	}
	if isNativeSpeechProtocol(a.EffectiveProtocol()) || isNativeSpeechProtocol(b.EffectiveProtocol()) {
		workspaceA, workspaceB, appA, appB := "", "", "", ""
		if a.Speech != nil {
			workspaceA, appA = a.Speech.WorkspaceID, a.Speech.AppID
		}
		if b.Speech != nil {
			workspaceB, appB = b.Speech.WorkspaceID, b.Speech.AppID
		}
		return a.EffectiveProtocol() == b.EffectiveProtocol() && speechBase(a) == speechBase(b) &&
			workspaceA == workspaceB && appA == appB
	}
	return true
}
