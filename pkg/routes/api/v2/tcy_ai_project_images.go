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
	"bytes"
	"context"
	"encoding/json"
	"errors"

	"github.com/KanameMadoka520/Astering/pkg/config"
	"github.com/KanameMadoka520/Astering/pkg/db"
	"github.com/KanameMadoka520/Astering/pkg/events"
	"github.com/KanameMadoka520/Astering/pkg/files"
	"github.com/KanameMadoka520/Astering/pkg/log"
	"github.com/KanameMadoka520/Astering/pkg/models"
	"github.com/KanameMadoka520/Astering/pkg/modules/tcyai"
	"github.com/KanameMadoka520/Astering/pkg/user"
	"xorm.io/xorm"
)

type aiProjectImageArgs struct {
	ProjectID     int64  `json:"project_id"`
	SourceID      string `json:"source_id"`
	RequestReview bool   `json:"request_review"`
	Offset        int    `json:"offset"`
}

func (e *aiExecution) readProjectBackground(ctx context.Context, id int64) (string, error) {
	s := db.NewReadSession()
	defer s.Close()
	db.SetSessionContext(ctx, s)
	p := &models.Project{ID: id}
	can, _, err := p.CanRead(s, e.auth)
	if !config.BackgroundsEnabled.GetBool() || err != nil || !can {
		return "", tcyai.ToolFailure("FORBIDDEN", "Project background is unavailable.")
	}
	result := map[string]any{
		"project_id":     id,
		"has_background": p.BackgroundFileID > 0,
	}
	if p.BackgroundFileID > 0 {
		// Never reveal another member's Drive identifier, file name or ownership.
		if d, driveErr := models.GetDriveItem(s, e.auth, p.BackgroundFileID); driveErr == nil {
			result["drive_file_id"] = d.FileID
			result["file_name"] = d.File.Name
			result["trashed"] = d.InTrash()
		}
	}
	return marshalAI(result)
}

func (e *aiExecution) imageDestination(s *xorm.Session, name string, projectID int64, lock bool) (*models.Project, error) {
	actor, ok := e.auth.(*user.User)
	if !ok || actor == nil || actor.ID <= 0 || actor.IsBot() || actor.CredentialScope().APITokenID > 0 {
		return nil, tcyai.ToolFailure("FORBIDDEN", "Images require the account owner's active session.")
	}
	if name == "save_chat_image_to_drive" {
		if len(e.input.WriteProjectIDs) > 0 {
			return nil, tcyai.ToolFailure("SCOPE_DENIED", "Saving only to Drive requires an unrestricted project write scope. For a project background use set_project_background directly.")
		}
		if lock {
			if err := models.LockCredentialIssue(s, actor); err != nil {
				return nil, tcyai.ToolFailure("FORBIDDEN", "No active account session.")
			}
		}
		return nil, nil
	}
	if !config.BackgroundsEnabled.GetBool() || name == "set_project_background" && !config.BackgroundsUploadEnabled.GetBool() {
		return nil, tcyai.ToolFailure("TOOL_NOT_ALLOWED", "This server has disabled project backgrounds or image uploads.")
	}
	if err := e.scope(projectID); err != nil {
		return nil, err
	}
	p, _, err := models.AgentProjectForChange(s, e.auth, projectID, false, lock)
	if err != nil {
		return nil, tcyai.ToolFailure("FORBIDDEN", "Write access to the active project is required.")
	}
	return p, nil
}

func (e *aiExecution) checkImageDestination(ctx context.Context, name string, id int64) (*models.Project, error) {
	s := db.NewReadSession()
	defer s.Close()
	db.SetSessionContext(ctx, s)
	return e.imageDestination(s, name, id, false)
}

func (e *aiExecution) readImageSource(ctx context.Context, name string, args aiProjectImageArgs) (*tcyai.ProjectImage, int64, error) {
	if name == "clear_project_background" {
		return nil, 0, nil
	}
	img, err := tcyai.LoadProjectImage(ctx, e.auth.GetID(), args.SourceID)
	if err != nil {
		return nil, 0, err
	}
	if img.DriveID == 0 {
		return img, 0, nil
	}
	s := db.NewReadSession()
	defer s.Close()
	db.SetSessionContext(ctx, s)
	d, err := models.GetDriveItem(s, e.auth, img.DriveID)
	if err != nil || d.Purging || d.InTrash() || d.File.Size != uint64(len(img.Bytes)) {
		return nil, 0, tcyai.ToolFailure("STATE_CONFLICT", "The original image is no longer available in your active Drive.")
	}
	return img, d.Revision, nil
}

func (e *aiExecution) projectImagePlan(name string, raw json.RawMessage, p *models.Project, img *tcyai.ProjectImage, revision int64, preview bool) (tcyai.Operation, error) {
	op := tcyai.Operation{
		Units:      1,
		ProjectIDs: []int64{},
	}
	before := map[string]any{}
	after := map[string]any{}
	var oldID, driveID int64
	if p != nil {
		oldID = p.BackgroundFileID
		op.ProjectIDs = []int64{p.ID}
		before["project_id"] = p.ID
		before["project_title"] = p.Title
		before["has_background"] = oldID > 0
		after["has_background"] = img != nil
	}
	if img != nil {
		driveID = img.DriveID
		after["source_id"] = img.ID
		after["content_id"] = img.ContentID
		after["source"] = img.Kind
		after["host"] = img.Host
		after["file_name"] = img.Name
		after["size"] = len(img.Bytes)
		after["mime"] = img.MIME
		after["width"] = img.Width
		after["height"] = img.Height
		after["reused"] = driveID > 0
	}
	var err error
	if op.Before, err = marshalAI(before); err != nil {
		return op, err
	}
	if op.After, err = marshalAI(after); err != nil {
		return op, err
	}
	// Bind the original bytes and old background, not just the thumbnail or URL.
	op.Version = collaborationVersion(e.auth.GetID(), name, op.Before, op.After, raw, []int64{oldID, driveID, revision})
	if preview && img != nil {
		after["preview_jpeg"] = img.PreviewJPEG
		op.After, err = marshalAI(after)
	}
	return op, err
}

func (e *aiExecution) prepareProjectImage(ctx context.Context, name string, raw json.RawMessage) (tcyai.Operation, error) {
	op := tcyai.Operation{Units: 1}
	if !tcyai.IsWriteTool(name) {
		return op, nil
	}
	var args aiProjectImageArgs
	if err := json.Unmarshal(raw, &args); err != nil {
		return op, err
	}
	project, err := e.checkImageDestination(ctx, name, args.ProjectID)
	if err != nil {
		return op, err
	}
	img, revision, err := e.readImageSource(ctx, name, args)
	if err != nil {
		return op, err
	}
	return e.projectImagePlan(name, raw, project, img, revision, true)
}

func (e *aiExecution) projectImageFile(s *xorm.Session, img *tcyai.ProjectImage, revision int64) (*files.File, error) {
	if img == nil {
		return nil, nil
	}
	if img.DriveID > 0 {
		d, err := models.LockDriveItem(s, e.auth, img.DriveID, revision)
		if err != nil || d.Purging || d.InTrash() || d.File.Size != uint64(len(img.Bytes)) {
			return nil, tcyai.ToolFailure("STATE_CONFLICT", "The selected original changed. Prepare a new preview.")
		}
		return d.File, nil
	}
	f, err := files.CreateWithMimeAndSession(s, bytes.NewReader(img.Bytes), img.Name, uint64(len(img.Bytes)), e.auth, img.MIME, true)
	if err != nil {
		return nil, err
	}
	return f, files.AddToDrive(s, f)
}

func applyProjectBackground(s *xorm.Session, p *models.Project, file *files.File) error {
	var targetID int64
	if file != nil {
		targetID = file.ID
	}
	if p.BackgroundFileID == targetID {
		return nil
	}
	if p.BackgroundFileID != 0 {
		old := &files.File{ID: p.BackgroundFileID}
		if err := old.DeleteOnCommit(s); err != nil && !files.IsErrFileDoesNotExist(err) {
			return err
		}
	}
	var err error
	if file == nil {
		err = models.ClearProjectBackground(s, p.ID)
	} else {
		err = models.SetProjectBackground(s, p.ID, file, "")
	}
	if err != nil {
		return err
	}
	var stored models.Project
	found, err := s.ID(p.ID).Cols("background_file_id").Get(&stored)
	if err != nil || !found || stored.BackgroundFileID != targetID {
		return tcyai.ToolFailure("STATE_CONFLICT", "Could not verify the new background. The change was rolled back.")
	}
	return nil
}

func (e *aiExecution) executeProjectImage(ctx context.Context, name string, raw json.RawMessage) (string, error) {
	var args aiProjectImageArgs
	if err := json.Unmarshal(raw, &args); err != nil {
		return "", err
	}
	switch name {
	case "list_project_background_images":
		return tcyai.ListProjectImages(ctx, e.auth.GetID(), args.Offset)
	case "get_project_background":
		return e.readProjectBackground(ctx, args.ProjectID)
	}
	op, err := collaborationOperation(ctx, name, e.input, args.RequestReview)
	if err != nil {
		return "", err
	}
	// Authorize before any network access. No database locks during downloads or decoding.
	if _, err = e.checkImageDestination(ctx, name, args.ProjectID); err != nil {
		return "", err
	}
	img, revision, err := e.readImageSource(ctx, name, args)
	if err != nil {
		return "", err
	}
	s := db.NewSession()
	defer s.Close()
	defer events.CleanupPending(s)
	db.SetSessionContext(ctx, s)
	p, err := e.imageDestination(s, name, args.ProjectID, true)
	if err != nil {
		return "", err
	}
	plan, err := e.projectImagePlan(name, raw, p, img, revision, false)
	if err != nil {
		return "", err
	}
	if plan.Version != op.Version {
		return "", tcyai.ToolFailure("STATE_CONFLICT", "The image, project background or file changed. Prepare a fresh preview.")
	}
	file, err := e.projectImageFile(s, img, revision)
	committedOrUncertain := false
	if file != nil && img.DriveID == 0 {
		defer func() {
			if !committedOrUncertain {
				if removeErr := files.DeleteBlob(file.ID); removeErr != nil {
					log.Warningf("Could not clean up an uncommitted project image %d", file.ID)
				}
			}
		}()
	}
	if err != nil {
		return "", tcyai.ToolFailure("STATE_CONFLICT", "Could not reuse or store the image. Verify its current Drive status.")
	}
	result := map[string]any{}
	if file != nil {
		d, driveErr := models.GetDriveItem(s, e.auth, file.ID)
		if driveErr != nil || d.Purging || d.InTrash() || d.File.Size != uint64(len(img.Bytes)) {
			return "", tcyai.ToolFailure("STATE_CONFLICT", "Could not verify the saved Drive file.")
		}
		result["drive_file_id"] = file.ID
		result["file_name"] = file.Name
		result["content_id"] = img.ContentID
		result["source_id"] = img.ID
		result["reused"] = img.DriveID > 0
	}
	if p != nil {
		if err = applyProjectBackground(s, p, file); err != nil {
			return "", err
		}
		result["project_id"] = p.ID
		result["has_background"] = file != nil
	}
	out, err := commitCollaboration(ctx, s, op, result)
	committedOrUncertain = err == nil || isUncertainCollaboration(err)
	return out, err
}

func isUncertainCollaboration(err error) bool {
	toolErr := &tcyai.ToolError{}
	ok := errors.As(err, &toolErr)
	return ok && toolErr.Uncertain
}
