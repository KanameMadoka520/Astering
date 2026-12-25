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

package apiv2

import (
	"context"
	"encoding/json"
	"fmt"
	"testing"

	"github.com/KanameMadoka520/Astering/pkg/config"
	"github.com/KanameMadoka520/Astering/pkg/db"
	"github.com/KanameMadoka520/Astering/pkg/files"
	"github.com/KanameMadoka520/Astering/pkg/models"
	"github.com/KanameMadoka520/Astering/pkg/modules/tcyai"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

func backgroundState(t *testing.T, projectID int64) (id, filesCount int64) {
	t.Helper()
	s := db.NewReadSession()
	defer s.Close()
	p, err := models.GetProjectSimpleByID(s, projectID)
	require.NoError(t, err)
	n, err := s.Count(&files.File{})
	require.NoError(t, err)
	return p.BackgroundFileID, n
}

func backgroundFixture(t *testing.T) (func(int64) *aiExecution, context.Context, tcyai.ChatAttachment) {
	t.Helper()
	makeExecutor := projectVersionAIExecutors(t)
	_, ctx, attachment := chatImageFixture(t)
	for _, key := range []config.Key{config.BackgroundsEnabled, config.BackgroundsUploadEnabled} {
		old := key.GetBool()
		key.Set(true)
		t.Cleanup(func() { key.Set(old) })
	}
	return makeExecutor, ctx, attachment
}

func TestAIProjectImagesAttachmentAndClear(t *testing.T) {
	makeExecutor, ctx, attachment := backgroundFixture(t)
	e := makeExecutor(1)
	id, original := backgroundState(t, 1)
	assert.Zero(t, id)
	raw := fmt.Sprintf(`{"project_id":1,"source_id":"%s","request_review":true}`, attachment.ID)
	op := prepareCollaboration(ctx, t, e, "set_project_background", raw)
	assert.Contains(t, op.After, `"preview_jpeg"`)
	assert.Contains(t, op.After, `"width":2`)
	assert.NotContains(t, op.After, "https:")
	id, afterPreview := backgroundState(t, 1)
	assert.Zero(t, id)
	assert.Equal(t, original, afterPreview)
	e.input.Approval = "unattended"
	op.Approved = false
	_, err := e.execute(tcyai.WithOperation(ctx, &op), op.Tool, json.RawMessage(raw))
	require.ErrorContains(t, err, "REVIEW_REQUIRED")
	op.Approved = true
	out := executeCollaboration(ctx, t, e, &op)
	assert.InDelta(t, attachment.DriveFileID, out["drive_file_id"], 0)
	assert.Equal(t, true, out["reused"])
	assert.NotContains(t, out, "preview_jpeg")
	id, n := backgroundState(t, 1)
	assert.Equal(t, attachment.DriveFileID, id)
	assert.Equal(t, original, n)
	read := prepareCollaboration(ctx, t, e, "get_project_background", `{"project_id":1}`)
	assert.Equal(t, true, executeCollaboration(ctx, t, e, &read)["has_background"])
	chatID := tcyai.ChatImagesFromContext(ctx).ConversationID
	require.NoError(t, tcyai.DeleteConversation(1, chatID))
	id, _ = backgroundState(t, 1)
	assert.Equal(t, attachment.DriveFileID, id)
	clearOp := prepareCollaboration(ctx, t, e, "clear_project_background", `{"project_id":1}`)
	assert.Equal(t, false, executeCollaboration(ctx, t, e, &clearOp)["has_background"])
	id, n = backgroundState(t, 1)
	assert.Zero(t, id)
	assert.Equal(t, original, n)
	s := db.NewReadSession()
	defer s.Close()
	_, err = models.GetDriveItem(s, e.auth, attachment.DriveFileID)
	require.NoError(t, err)
}

func TestAIProjectImagesGuards(t *testing.T) {
	makeExecutor, ctx, attachment := backgroundFixture(t)
	e := makeExecutor(1)
	raw := json.RawMessage(fmt.Sprintf(`{"project_id":1,"source_id":"%s"}`, attachment.ID))
	_, err := e.prepare(context.Background(), "set_project_background", raw)
	require.Error(t, err)
	_, err = makeExecutor(2).prepare(ctx, "set_project_background", raw)
	require.Error(t, err)
	_, err = makeExecutor(2).prepare(ctx, "save_chat_image_to_drive", json.RawMessage(fmt.Sprintf(`{"source_id":"%s"}`, attachment.ID)))
	require.Error(t, err)
	e.input.WriteProjectIDs = []int64{10}
	_, err = e.prepare(ctx, "set_project_background", raw)
	require.ErrorContains(t, err, "SCOPE_DENIED")
	e.input.WriteProjectIDs = nil
	op := prepareCollaboration(ctx, t, e, "set_project_background", string(raw))
	// A different background or drive revision invalidates the authorized image.
	s := db.NewSession()
	_, err = s.Where("file_id = ?", attachment.DriveFileID).Cols("revision").Update(&files.DriveFile{Revision: 98})
	require.NoError(t, err)
	require.NoError(t, s.Commit())
	_ = s.Close()
	_, err = e.execute(tcyai.WithOperation(ctx, &op), op.Tool, raw)
	require.ErrorContains(t, err, "STATE_CONFLICT")
	id, _ := backgroundState(t, 1)
	assert.Zero(t, id)
	config.BackgroundsUploadEnabled.Set(false)
	_, err = e.prepare(ctx, "set_project_background", raw)
	require.Error(t, err)
}

func TestAIProjectImagesSavingToDriveDoesNotSetBackground(t *testing.T) {
	makeExecutor, ctx, attachment := backgroundFixture(t)
	e := makeExecutor(1)
	id, count := backgroundState(t, 10)
	args := fmt.Sprintf(`{"source_id":"%s"}`, attachment.ID)
	e.input.WriteProjectIDs = []int64{10}
	_, err := e.prepare(ctx, "save_chat_image_to_drive", json.RawMessage(args))
	require.ErrorContains(t, err, "SCOPE_DENIED")
	e.input.WriteProjectIDs = nil
	op := prepareCollaboration(ctx, t, e, "save_chat_image_to_drive", args)
	out := executeCollaboration(ctx, t, e, &op)
	assert.Equal(t, true, out["reused"])
	assert.InDelta(t, attachment.DriveFileID, out["drive_file_id"], 0)
	assert.NotContains(t, out, "project_id")
	afterID, afterCount := backgroundState(t, 10)
	assert.Equal(t, id, afterID)
	assert.Equal(t, count, afterCount)
}
