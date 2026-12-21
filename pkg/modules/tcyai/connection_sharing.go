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
	"net/url"
	"slices"
	"strings"
	"time"

	"github.com/KanameMadoka520/Astering/pkg/db"
	"github.com/KanameMadoka520/Astering/pkg/log"
	"github.com/KanameMadoka520/Astering/pkg/models"
	"github.com/KanameMadoka520/Astering/pkg/modules/accountadmin"
	"github.com/KanameMadoka520/Astering/pkg/modules/tcylocale"
	"github.com/KanameMadoka520/Astering/pkg/user"
	"github.com/KanameMadoka520/Astering/pkg/utils"
	"github.com/KanameMadoka520/Astering/pkg/websocket"
	"github.com/google/uuid"
)

// Explicit response allowlist. Neither the owner's Connection nor SpeechOptions
// is a safe response type for a recipient, even after removing the API key.
type SharedConnection struct {
	ID                 string            `json:"id" required:"true" doc:"Recipient-specific reference for selecting a shared connection."`
	SharedBy           string            `json:"shared_by" required:"true" doc:"Username of the operator providing the connection."`
	Name               string            `json:"name" required:"true" doc:"Display name chosen by the owner."`
	Host               string            `json:"host,omitempty" doc:"Public upstream hostname without an account-specific path, query or workspace."`
	Model              string            `json:"model" required:"true" doc:"Fixed model selected by the owner."`
	Kind               string            `json:"kind" required:"true" enum:"chat,transcription" doc:"Supported role category."`
	Protocol           string            `json:"protocol" required:"true" doc:"Effective protocol, including for previously implicit connections."`
	NonStreaming       bool              `json:"non_streaming" required:"true" doc:"Whether the owner opted out of streaming chat."`
	WebSearchProtocol  string            `json:"web_search_protocol,omitempty" doc:"Fixed search adapter when available."`
	DisableAutoCompact bool              `json:"disable_auto_compact" required:"true" doc:"Automatic compaction is disabled for this model."`
	Resolved           ModelCapabilities `json:"resolved" required:"true" doc:"Effective model capacities and supported input types."`
	ShortLive          bool              `json:"short_live" required:"true" doc:"Supports real-time short dictation."`
	NotesLive          bool              `json:"notes_live" required:"true" doc:"Supports continuous live note transcription."`
	AllowAutomations   bool              `json:"allow_automations" required:"true" doc:"Whether scheduled use is also authorized."`
	ExpiresAt          *time.Time        `json:"expires_at,omitempty" doc:"Exclusive grant expiry time. Absent for an open-ended grant."`
}

type ShareControl struct {
	NextExpiry   *time.Time `json:"next_expiry,omitempty" doc:"Next scheduled drop in the unexpired grant count. Omitted if no grants expire."`
	ConnectionID string     `json:"connection_id" required:"true" doc:"Owned connection eligible for sharing."`
	Version      string     `json:"version" required:"true" doc:"Expected saved configuration for the sharing confirmation, excluding credentials."`
	Count        int        `json:"count" required:"true" doc:"Number of unexpired grants, including suspended recipients."`
}

type ShareRequest struct {
	ConnectionID     string                    `json:"connection_id" required:"true" minLength:"1" maxLength:"80" doc:"One of your own saved, enabled connections."`
	Version          string                    `json:"version" required:"true" minLength:"64" maxLength:"64" doc:"Version returned in share_controls for this connection."`
	Recipients       []models.AIShareRecipient `json:"recipients" required:"true" minItems:"1" maxItems:"50" doc:"Explicit human accounts. The batch is atomic."`
	Days             int                       `json:"days" required:"true" minimum:"0" maximum:"365" doc:"Whole days from now. Zero explicitly grants access until revoked."`
	AllowAutomations bool                      `json:"allow_automations" required:"true" doc:"Allow scheduled uses in addition to interactive use. Chat models only."`
}

type sharedAccess struct {
	grant      models.AIConnectionShare
	owner      string
	connection string
}

const sharedPrefix = "shared-"

func isSharedID(id string) bool {
	tail, ok := strings.CutPrefix(id, sharedPrefix)
	return ok && len(tail) == 36 && uuid.Validate(tail) == nil
}

func (c Connection) SharedBy() string {
	if c.share != nil {
		return c.share.owner
	}
	return ""
}

func (c Connection) ShareExpiry() *time.Time {
	if c.share != nil {
		return c.share.grant.ExpiresAt
	}
	return nil
}

func (c Connection) AllowsAutomations() bool {
	return c.share == nil || c.share.grant.AllowAutomations
}

// Diagnostic output is also used to bind saved tool loops to their provider.
// A new grant must never resume an old grant's model-specific state.
func (c Connection) DisplayEndpoint() string {
	if c.share != nil {
		return "shared:" + c.share.grant.ID
	}
	return Endpoint(c)
}

func (c Connection) publicShare() SharedConnection {
	_, shortErr := ShortSpeechSampleRate(c)
	_, liveErr := LiveSpeechSampleRate(c)
	meta := SharedConnection{
		ID:                 c.ID,
		SharedBy:           c.SharedBy(),
		Name:               c.Name,
		Model:              c.Model,
		Kind:               c.Kind,
		Protocol:           c.EffectiveProtocol(),
		WebSearchProtocol:  c.WebSearchProtocol,
		NonStreaming:       c.NonStreaming,
		DisableAutoCompact: c.DisableAutoCompact,
		Resolved:           c.Capabilities(),
		ShortLive:          shortErr == nil,
		NotesLive:          liveErr == nil,
		AllowAutomations:   c.AllowsAutomations(),
		ExpiresAt:          c.ShareExpiry(),
	}
	if base, err := url.Parse(c.BaseURL); err == nil && !strings.Contains(base.Host, "{") {
		meta.Host = base.Hostname()
	}
	return meta
}

func (s *Settings) RuntimeConnections() []Connection {
	if len(s.available) == 0 {
		return s.Connections
	}
	return slices.Concat(s.Connections, s.available)
}

// Rotate only on meaningful configuration changes. A new endpoint, model or
// speech/search policy needs a fresh grant. A key rotation never changes the
// recipient's destination. Never derive a version exposed to the UI from a key.
func (c Connection) shareVersion() string {
	c.APIKey, c.CopyKeyFrom, c.HasKey, c.Resolved = "", "", false, nil
	c.Protocol = c.EffectiveProtocol()
	data, err := json.Marshal(c)
	if err != nil {
		return ""
	}
	return utils.Sha256Hex(string(data))
}

func (s *Settings) ownedShareSource(id string) (Connection, bool) {
	for _, c := range s.Connections {
		if c.ID == id && !isSharedID(id) && (c.Speech == nil || !c.Speech.Disabled) {
			return c, true
		}
	}
	return Connection{}, false
}

func (s *Settings) retainBindings(old Settings) (dropped, renamed []string) {
	for id, binding := range old.sources {
		before, wasEnabled := old.ownedShareSource(id)
		after, enabled := s.ownedShareSource(id)
		rename := before.Name != after.Name
		before.Name = after.Name
		if !enabled || !wasEnabled || before.shareVersion() != after.shareVersion() {
			dropped = append(dropped, binding)
			continue
		}
		if s.sources == nil {
			s.sources = map[string]string{}
		}
		s.sources[id] = binding
		if rename {
			renamed = append(renamed, binding)
		}
	}
	return dropped, renamed
}

func notifyShareChange(uid int64) {
	if hub := websocket.GetHub(); hub != nil {
		hub.PublishForUser(uid, websocket.EventAIConnectionsChanged, map[string]int64{"user_id": uid})
	}
}

func updateBindings(uid int64, detached, renamed []string) {
	if len(detached) == 0 && len(renamed) == 0 {
		return
	}
	for _, source := range detached {
		cancelSharedRequests(func(grant models.AIConnectionShare) bool {
			return grant.OwnerID == uid && grant.SourceID == source
		})
	}
	s := db.NewAutocommitSession()
	defer s.Close()
	recipients, err := models.SyncAIShareSources(s, uid, detached, renamed)
	if err != nil {
		log.Warning("Could not update AI connection grant records")
	}
	for _, recipient := range recipients {
		notifyShareChange(recipient)
	}
}

func receivedGrants(ctx context.Context, uid int64, id string) ([]models.AIConnectionShare, map[int64]string, error) {
	var grants []models.AIConnectionShare
	var names map[int64]string
	err := db.RetrySQLiteRead(ctx, func() error {
		session := db.NewReadSession()
		defer session.Close()
		db.SetSessionContext(ctx, session)
		var readErr error
		grants, names, readErr = models.ReceivedAIConnectionShares(session, uid, id)
		return readErr
	})
	return grants, names, err
}

// No credentials are loaded for another user until the indexed recipient lookup
// and both live account checks succeed. Atomic renames give complete snapshots.
func (s *Settings) loadShared(ctx context.Context, uid int64) error {
	if !accountadmin.Enabled() || uid <= 0 {
		return nil
	}
	ctx, cancel := context.WithTimeout(ctx, 2*time.Second)
	defer cancel()
	grants, names, err := receivedGrants(ctx, uid, "")
	if err != nil {
		return tcylocale.Error("sharedConnectionCheckFailed")
	}
	catalogs := make(map[int64]Settings)
	for _, grant := range grants {
		owner, cached := catalogs[grant.OwnerID]
		if !cached {
			owner, err = read(grant.OwnerID)
			if err != nil {
				// A damaged or removed owner file cannot block personal settings.
				owner = Settings{}
			}
			catalogs[grant.OwnerID] = owner
		}
		for id, binding := range owner.sources {
			if binding != grant.SourceID || binding == "" {
				continue
			}
			c, ok := owner.ownedShareSource(id)
			if !ok {
				continue
			}
			c.ID = sharedPrefix + grant.ID
			c.share = &sharedAccess{
				grant:      grant,
				owner:      names[grant.OwnerID],
				connection: id,
			}
			s.available = append(s.available, c)
			s.Shared = append(s.Shared, c.publicShare())
		}
	}
	if !accountadmin.Configured(uid) {
		return nil
	}
	var counts map[string]models.AIShareSummary
	if len(s.sources) > 0 {
		err = db.RetrySQLiteRead(ctx, func() error {
			session := db.NewReadSession()
			defer session.Close()
			db.SetSessionContext(ctx, session)
			var readErr error
			counts, readErr = models.AIShareCounts(session, uid)
			return readErr
		})
		if err != nil {
			return tcylocale.Error("sharedConnectionCheckFailed")
		}
	}
	for _, c := range s.Connections {
		if _, ok := s.ownedShareSource(c.ID); ok {
			summary := counts[s.sources[c.ID]]
			s.ShareControls = append(s.ShareControls, ShareControl{
				NextExpiry:   summary.NextExpiry,
				ConnectionID: c.ID,
				Version:      c.shareVersion(),
				Count:        summary.Count,
			})
		}
	}
	return nil
}

func ownedShareConfig(actor *user.User, connectionID, version string) (Settings, Connection, error) {
	if actor == nil || !accountadmin.Configured(actor.ID) {
		return Settings{}, Connection{}, models.ErrGenericForbidden{}
	}
	s, err := read(actor.ID)
	if err != nil {
		return Settings{}, Connection{}, err
	}
	c, ok := s.ownedShareSource(connectionID)
	if !ok || version == "" || c.shareVersion() != version {
		return Settings{}, Connection{}, models.AIShareChangeConflict()
	}
	return s, c, nil
}

func ShareTargets(ctx context.Context, actor *user.User, connectionID, version, query string, sharedOnly bool, page, perPage int) ([]models.AIShareTarget, int64, error) {
	cfg, _, err := ownedShareConfig(actor, connectionID, version)
	if err != nil {
		return nil, 0, err
	}
	s := db.NewReadSession()
	defer s.Close()
	db.SetSessionContext(ctx, s)
	return models.AIShareTargets(s, actor, cfg.sources[connectionID], query, sharedOnly, page, perPage)
}

// ShareConnection holds the same writer lock as Save. The only possible file
// change before DB commit adds a random, otherwise inert source binding. A failed
// commit cannot create usable access or erase an existing connection.
func ShareConnection(ctx context.Context, actor *user.User, input ShareRequest) error {
	settingsLock.Lock()
	defer settingsLock.Unlock()
	cfg, c, err := ownedShareConfig(actor, input.ConnectionID, input.Version)
	if err != nil {
		return err
	}
	if input.AllowAutomations && c.Kind != "chat" {
		return models.AIShareChangeConflict()
	}
	source := cfg.sources[c.ID]
	createSource := source == ""
	if createSource {
		source = uuid.NewString()
	}
	tx := db.NewSession()
	defer tx.Close()
	db.SetSessionContext(ctx, tx)
	if err := models.GrantAIConnections(tx, actor, source, input.Recipients, input.Days, input.AllowAutomations); err != nil {
		return err
	}
	if createSource {
		if cfg.sources == nil {
			cfg.sources = make(map[string]string)
		}
		cfg.sources[c.ID] = source
		// The transaction already holds this user's credential/deletion lock.
		if _, err := writeSettingsFile(actor.ID, cfg); err != nil {
			return err
		}
	}
	if err := tx.Commit(); err != nil {
		return err
	}
	for _, person := range input.Recipients {
		notifyShareChange(person.ID)
	}
	return nil
}

func RevokeConnection(ctx context.Context, actor *user.User, grantID string) error {
	tx := db.NewSession()
	defer tx.Close()
	db.SetSessionContext(ctx, tx)
	recipient, err := models.RevokeAIConnectionShare(tx, actor, grantID)
	if err != nil {
		return err
	}
	if err := tx.Commit(); err != nil {
		return err
	}
	cancelSharedRequests(func(grant models.AIConnectionShare) bool {
		return grant.OwnerID == actor.ID && grant.ID == grantID
	})
	notifyShareChange(recipient)
	return nil
}

// A one-click choice must never resubmit a form full of private connections,
// overwrite edits in other tabs, or create a copy of the owner's settings.
type SharedChoice struct {
	Role         string `json:"role" required:"true" enum:"assistant,cleanup,transcription" doc:"One personal default to change."`
	ExpectedID   string `json:"expected_id" required:"true" maxLength:"80" doc:"Current value from the confirmed view. Empty means currently unassigned."`
	ConnectionID string `json:"connection_id" required:"true" maxLength:"80" doc:"Available recipient-specific ID. Empty removes a shared default."`
}

func ChooseSharedConnection(ctx context.Context, uid int64, input SharedChoice) (Settings, error) {
	settingsLock.Lock()
	defer func() {
		settingsLock.Unlock()
		cleanupRevokedAccount(uid)
	}()
	cfg, err := read(uid)
	if err != nil {
		return Settings{}, err
	}
	var target *string
	kind := "chat"
	switch input.Role {
	case "assistant":
		target = &cfg.Assistant
	case "cleanup":
		target = &cfg.Cleanup
	case "transcription":
		target, kind = &cfg.Transcription, "transcription"
	default:
		return Settings{}, models.AIShareChangeConflict()
	}
	if *target != input.ExpectedID || (input.ConnectionID == "" && !isSharedID(*target)) {
		return Settings{}, models.AIShareChangeConflict()
	}
	if err = cfg.loadShared(ctx, uid); err != nil {
		return Settings{}, err
	}
	if input.ConnectionID != "" {
		c, findErr := cfg.Find(input.ConnectionID, kind)
		if findErr != nil || c.share == nil {
			return Settings{}, tcylocale.Error("sharedConnectionUnavailable")
		}
	}
	*target = input.ConnectionID
	return writeSettings(uid, cfg)
}
