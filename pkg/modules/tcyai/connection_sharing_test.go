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
	"net/http"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/KanameMadoka520/Astering/pkg/models"
	"github.com/KanameMadoka520/Astering/pkg/user"
	"github.com/coder/websocket"
	"github.com/coder/websocket/wsjson"
	"github.com/stretchr/testify/require"
	"xorm.io/xorm"
)

const shareOwnerID int64 = 85741
const shareUserID int64 = 85742

func prepareAIShare(t *testing.T) (*xorm.Engine, *user.User, ShareRequest) {
	t.Helper()
	engine := accountCleanupFixture(t, shareOwnerID)
	t.Setenv("ASTERING_SUPERADMIN_IDS", strconv.FormatInt(shareOwnerID, 10))
	owner := &user.User{ID: shareOwnerID}
	require.NoError(t, engine.Sync2(&models.AIConnectionShare{}))
	_, err := engine.Insert(&user.User{
		ID:       shareUserID,
		Username: "test-recipient",
		Email:    "recipient@example.test",
	})
	require.NoError(t, err)
	t.Cleanup(func() {
		_, cleanErr := engine.Where("owner_id = ?", owner.ID).Delete(&models.AIConnectionShare{})
		require.NoError(t, cleanErr)
		_, cleanErr = engine.ID(shareUserID).Delete(&user.User{})
		require.NoError(t, cleanErr)
	})
	saved, err := Save(t.Context(), shareOwnerID, accountSettings())
	require.NoError(t, err)
	require.Len(t, saved.ShareControls, 1)
	return engine, owner, ShareRequest{
		ConnectionID: saved.Connections[0].ID,
		Version:      saved.ShareControls[0].Version,
		Recipients: []models.AIShareRecipient{{
			ID:       shareUserID,
			Username: "test-recipient",
		}},
		Days: 7,
	}
}

func sharedChat(t *testing.T) Connection {
	t.Helper()
	loaded, err := Load(t.Context(), shareUserID)
	require.NoError(t, err)
	require.Empty(t, loaded.Connections)
	require.Len(t, loaded.Shared, 1)
	chat, err := loaded.Find(loaded.Shared[0].ID, "chat")
	require.NoError(t, err)
	return chat
}

func TestAIShareRecipientIsolationAndKeyRotation(t *testing.T) {
	_, owner, input := prepareAIShare(t)
	ctx := t.Context()
	require.NoError(t, ShareConnection(ctx, owner, input))
	first := sharedChat(t)
	ownerView, err := Load(ctx, owner.ID)
	require.NoError(t, err)
	require.Len(t, ownerView.ShareControls, 1)
	require.Equal(t, 1, ownerView.ShareControls[0].Count)
	require.NotNil(t, first.ShareExpiry())
	require.NotNil(t, ownerView.ShareControls[0].NextExpiry)
	require.True(t, ownerView.ShareControls[0].NextExpiry.Equal(*first.ShareExpiry()))
	require.False(t, first.AllowsAutomations())
	require.NotEmpty(t, first.SharedBy())
	require.Equal(t, "private-fixture-key", first.APIKey)
	require.NotContains(t, AgentEndpoint(first), first.BaseURL)
	require.True(t, isSharedID(first.ID))
	require.True(t, first.currentGrant(ctx))
	ownedBefore, err := read(owner.ID)
	require.NoError(t, err)
	require.Len(t, ownedBefore.sources, 1)

	_, err = Save(t.Context(), shareUserID, Settings{
		Assistant: first.ID,
		Cleanup:   first.ID,
		Persona:   "none",
		Shared:    []SharedConnection{{ID: "forged"}},
	})
	require.NoError(t, err)
	private, err := read(shareUserID)
	require.NoError(t, err)
	require.Empty(t, private.Shared)
	require.Empty(t, private.ShareControls)
	require.Empty(t, private.Connections)
	require.Empty(t, private.sources)
	data, err := json.Marshal(private)
	require.NoError(t, err)
	require.NotContains(t, string(data), first.APIKey)
	require.NotContains(t, string(data), "fixture")
	require.Equal(t, first.ID, private.Assistant)
	require.Equal(t, "none", sharedChat(t).Persona)

	// A browser can submit arbitrary JSON, including read-only decorations.
	forged := accountSettings().Connections[0]
	forged.ID, forged.APIKey = first.ID, ""
	_, err = ResolveConnection(t.Context(), shareUserID, forged)
	require.Error(t, err)
	_, err = Save(t.Context(), shareUserID, Settings{Connections: []Connection{forged}})
	require.Error(t, err)
	forged.ID, forged.CopyKeyFrom = "mine", first.ID
	_, err = Save(t.Context(), shareUserID, Settings{Connections: []Connection{forged}})
	require.Error(t, err)
	_, err = Save(t.Context(), shareUserID, Settings{Transcription: first.ID})
	require.Error(t, err)
	_, err = Save(t.Context(), shareOwnerID, Settings{Assistant: first.ID})
	require.Error(t, err)

	next := accountSettings()
	next.Connections[0].Name = "New name"
	next.Connections[0].APIKey = "replacement-key"
	_, err = Save(t.Context(), shareOwnerID, next)
	require.NoError(t, err)
	current := sharedChat(t)
	require.Equal(t, first.ID, current.ID)
	require.Equal(t, "replacement-key", current.APIKey)
	require.Equal(t, "New name", current.Name)
	require.False(t, first.currentGrant(ctx))
	require.True(t, current.currentGrant(ctx))

	_, err = SavePreferences(shareOwnerID, AssistantPreferences{})
	require.NoError(t, err)
	require.True(t, current.currentGrant(ctx))
	opt, err := PersonalVoiceOptions(t.Context(), shareUserID)
	require.NoError(t, err)
	require.Len(t, opt.Profiles, 1)
	require.Equal(t, first.ID, opt.Profiles[0].ConnectionID)
	require.Equal(t, first.SharedBy(), opt.Profiles[0].SharedBy)
	require.Equal(t, first.ShareExpiry(), opt.Profiles[0].ExpiresAt)
	next.Connections[0].Model = "different-model"
	_, err = Save(t.Context(), shareOwnerID, next)
	require.NoError(t, err)
	require.False(t, current.currentGrant(ctx))
	next.Connections[0].Model = first.Model
	_, err = Save(t.Context(), shareOwnerID, next)
	require.NoError(t, err)
	now, err := Load(t.Context(), shareUserID)
	require.NoError(t, err)
	require.Empty(t, now.Shared, "editing back must not restore a grant")
	require.Equal(t, first.ID, now.Assistant)
	_, err = now.Find(now.Assistant, "chat")
	require.Error(t, err)
	now.Persona = "arona"
	_, err = Save(t.Context(), shareUserID, now)
	require.NoError(t, err, "stale assignment must not block unrelated changes")
	require.Error(t, ShareConnection(ctx, owner, input), "stale confirmation names a previous connection")
}

func TestAIShareCancellationAndNoRevival(t *testing.T) {
	engine, owner, input := prepareAIShare(t)
	ctx := t.Context()
	input.AllowAutomations = true
	input.Days = 0
	require.NoError(t, ShareConnection(ctx, owner, input))
	c := sharedChat(t)
	require.True(t, c.AllowsAutomations())
	require.Nil(t, c.share.grant.ExpiresAt)
	inflight, finish, err := c.authorizeRequest(ctx)
	require.NoError(t, err)
	require.NoError(t, inflight.Err())
	defer finish()
	require.NoError(t, RevokeConnection(ctx, owner, c.share.grant.ID))
	require.ErrorIs(t, inflight.Err(), context.Canceled)
	_, _, err = c.authorizeRequest(ctx)
	require.Error(t, err, "an old in-memory agent cannot admit another round")
	require.Error(t, request(ctx, c, "POST", "/test", "application/json", strings.NewReader("{}"), nil))
	finish()
	sharedRequests.Lock()
	remaining := len(sharedRequests.active)
	sharedRequests.Unlock()
	require.Zero(t, remaining)
	require.NoError(t, ShareConnection(ctx, owner, input))
	later := sharedChat(t)
	require.NotEqual(t, c.ID, later.ID)
	require.Error(t, RevokeConnection(ctx, owner, c.share.grant.ID))
	require.True(t, later.currentGrant(ctx))

	for _, id := range []int64{owner.ID, shareUserID} {
		_, err = engine.ID(id).Cols("status").Update(&user.User{Status: user.StatusDisabled})
		require.NoError(t, err)
		require.False(t, later.currentGrant(ctx))
		s, loadErr := Load(t.Context(), shareUserID)
		require.NoError(t, loadErr)
		require.Empty(t, s.Shared)
		_, err = engine.ID(id).Cols("status").Update(&user.User{Status: user.StatusActive})
		require.NoError(t, err)
	}
	t.Setenv("ASTERING_SUPERADMIN_IDS", "99999")
	require.False(t, later.currentGrant(ctx))
	require.Error(t, ShareConnection(ctx, owner, input))
	t.Setenv("ASTERING_SUPERADMIN_IDS", strconv.FormatInt(owner.ID, 10))
	old := time.Now().Add(-time.Hour)
	_, err = engine.ID(later.share.grant.ID).Cols("expires_at").Update(&models.AIConnectionShare{ExpiresAt: &old})
	require.NoError(t, err)
	require.False(t, later.currentGrant(ctx))
	expired, err := Load(ctx, owner.ID)
	require.NoError(t, err)
	require.Len(t, expired.ShareControls, 1)
	require.Zero(t, expired.ShareControls[0].Count)
	require.NoError(t, ShareConnection(ctx, owner, input))
	fresh := sharedChat(t)
	require.NotEqual(t, later.ID, fresh.ID)
	require.True(t, fresh.currentGrant(ctx))
	reissued, err := Load(ctx, owner.ID)
	require.NoError(t, err)
	require.Len(t, reissued.ShareControls, 1)
	require.Equal(t, 1, reissued.ShareControls[0].Count)
	require.Nil(t, reissued.ShareControls[0].NextExpiry)
	stream, stop, err := fresh.authorizeRequest(ctx)
	require.NoError(t, err)
	defer stop()
	_, err = Save(t.Context(), owner.ID, Settings{})
	require.NoError(t, err)
	require.ErrorIs(t, stream.Err(), context.Canceled)
	count, err := engine.Where("owner_id = ?", owner.ID).Count(&models.AIConnectionShare{})
	require.NoError(t, err)
	require.Zero(t, count)
	_, err = Save(t.Context(), owner.ID, accountSettings())
	require.NoError(t, err)
	require.False(t, fresh.currentGrant(ctx))
	s, err := Load(t.Context(), shareUserID)
	require.NoError(t, err)
	require.Empty(t, s.Shared)
}

func TestAIShareRevokeClosesLiveSpeech(t *testing.T) {
	for _, tc := range []struct {
		protocol string
		mode     string
	}{
		{"dashscope-asr", "short"},
		{"openai-realtime", "short"},
		{"dashscope-asr", "notes"},
		{"openai-realtime", "notes"},
		{"openai-realtime", "commands"},
	} {
		protocol := tc.protocol
		t.Run(protocol+"/"+tc.mode, func(t *testing.T) {
			_, owner, input := prepareAIShare(t)
			received := make(chan struct{})
			closed := make(chan error, 1)
			ctx, endpoint := speechTestSocket(t, func(ctx context.Context, socket *websocket.Conn, r *http.Request) {
				require.Equal(t, "Bearer fixture-live-key", r.Header.Get("Authorization"))
				if protocol == "dashscope-asr" {
					id := speechTestDashStart(ctx, t, socket)
					speechTestDashEvent(ctx, t, socket, id, "task-started", nil)
				} else {
					var command map[string]any
					require.NoError(t, wsjson.Read(ctx, socket, &command))
					require.Equal(t, "session.update", command["type"])
					require.NoError(t, wsjson.Write(ctx, socket, map[string]string{"type": "session.updated"}))
				}
				// Wait for one real frame and keep the provider open until revocation.
				_, _, err := socket.Read(ctx)
				require.NoError(t, err)
				close(received)
				for err == nil {
					_, _, err = socket.Read(ctx)
				}
				closed <- err
			})
			voice := liveSpeechTestConnection(endpoint, protocol)
			voice.ID, voice.Name = "dictate", "Lecture"
			if protocol == "openai-realtime" {
				voice.Model = "gpt-live-transcribe"
			}
			saved, err := Save(ctx, owner.ID, Settings{Connections: []Connection{voice}})
			require.NoError(t, err)
			require.Len(t, saved.ShareControls, 1)
			input.ConnectionID, input.Version = voice.ID, saved.ShareControls[0].Version
			input.AllowAutomations = true
			require.Error(t, ShareConnection(ctx, owner, input))
			input.AllowAutomations = false
			require.NoError(t, ShareConnection(ctx, owner, input))
			receiver, err := Load(ctx, shareUserID)
			require.NoError(t, err)
			require.Len(t, receiver.Shared, 1)
			require.True(t, receiver.Shared[0].ShortLive)
			require.True(t, receiver.Shared[0].NotesLive)
			c, err := receiver.Find(receiver.Shared[0].ID, "transcription")
			require.NoError(t, err)
			sampleRate := ShortSpeechSampleRate
			recognize := RecognizeShortSpeech
			switch tc.mode {
			case "notes":
				sampleRate = LiveSpeechSampleRate
				recognize = RecognizeLiveSpeech
			case "commands":
				sampleRate = LiveSpeechSampleRate
				recognize = RecognizeOpenAICommands
			}
			rate, err := sampleRate(c)
			require.NoError(t, err)
			audio := make(chan []byte, 1)
			done := make(chan error, 1)
			go func() {
				done <- recognize(ctx, c, rate, audio, func() error {
					audio <- noteVoicedFrame()
					return nil
				}, func(LiveSpeechDelta) error { return nil })
			}()
			liveSpeechTestReceive(ctx, t, received)
			require.NoError(t, RevokeConnection(ctx, owner, c.share.grant.ID))
			require.ErrorIs(t, liveSpeechTestReceive(ctx, t, done), context.Canceled)
			require.Error(t, liveSpeechTestReceive(ctx, t, closed))
			require.NoError(t, ctx.Err(), "the recipient session and other connections are still live")
		})
	}
}
