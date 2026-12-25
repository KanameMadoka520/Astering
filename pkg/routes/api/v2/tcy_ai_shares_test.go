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
	"net/http"
	"testing"

	"github.com/KanameMadoka520/Astering/pkg/db"
	"github.com/KanameMadoka520/Astering/pkg/models"
	"github.com/KanameMadoka520/Astering/pkg/modules/tcyai"
	"github.com/KanameMadoka520/Astering/pkg/user"
	"github.com/google/uuid"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

const addExampleShare = `{"project_id":1,"user_id":8,"username":"user8"}`

func prepareCollaboration(ctx context.Context, t *testing.T, e *aiExecution, name, args string) tcyai.Operation {
	t.Helper()
	op, err := e.prepare(ctx, name, json.RawMessage(args))
	require.NoError(t, err)
	op.ID = uuid.NewString()
	op.Tool = name
	op.Arguments = args
	op.Approved = true
	return op
}

func executeCollaboration(ctx context.Context, t *testing.T, e *aiExecution, op *tcyai.Operation) map[string]any {
	t.Helper()
	data, err := e.execute(tcyai.WithOperation(ctx, op), op.Tool, json.RawMessage(op.Arguments))
	require.NoError(t, err)
	result := map[string]any{}
	require.NoError(t, json.Unmarshal([]byte(data), &result))
	if tcyai.IsWriteTool(op.Tool) {
		require.True(t, op.Verified)
		assert.Equal(t, true, result["verified"])
	}
	return result
}

func actualShare(t *testing.T, projectID, userID int64) models.Permission {
	t.Helper()
	s := db.NewReadSession()
	defer s.Close()
	link := &models.ProjectUser{
		ProjectID: projectID,
		UserID:    userID,
	}
	ok, err := s.Get(link)
	require.NoError(t, err)
	if !ok {
		return models.PermissionUnknown
	}
	return link.Permission
}

func TestAIProjectSharesActuallyChangeDirectGrant(t *testing.T) {
	ctx := context.Background()
	makeExecutor := projectVersionAIExecutors(t)
	owner := makeExecutor(1)
	for _, approval := range []string{"smart", "unattended"} {
		owner.input.Approval = approval
		find := prepareCollaboration(ctx, t, owner, "list_project_share_candidates", `{"project_id":1,"query":"user8"}`)
		results := executeCollaboration(ctx, t, owner, &find)
		require.Len(t, results["items"], 1)
		candidate := results["items"].([]any)[0].(map[string]any)
		assert.InDelta(t, 8, candidate["user_id"], 0)
		assert.Equal(t, "user8", candidate["username"])
		assert.NotContains(t, candidate, "email")
		assert.NotContains(t, candidate, "is_admin")
		op := prepareCollaboration(ctx, t, owner, "share_project", addExampleShare)
		assert.Equal(t, []int64{1}, op.ProjectIDs)
		assert.Contains(t, op.After, `"permission":"read"`)
		require.NotEmpty(t, op.Version)
		assert.Equal(t, models.Permission(models.PermissionUnknown), actualShare(t, 1, 8))
		op.Approved = approval != "unattended"
		out := executeCollaboration(ctx, t, owner, &op)
		assert.Equal(t, "read", out["permission"])
		assert.Equal(t, models.PermissionRead, actualShare(t, 1, 8))
		_, err := owner.prepare(ctx, op.Tool, json.RawMessage(op.Arguments))
		require.ErrorContains(t, err, "STATE_CONFLICT")
		change := prepareCollaboration(ctx, t, owner, "update_project_share", `{"project_id":1,"username":"user8","user_id":8,"permission":"write"}`)
		assert.Contains(t, change.Before, `"permission":"read"`)
		executeCollaboration(ctx, t, owner, &change)
		assert.Equal(t, models.PermissionWrite, actualShare(t, 1, 8))
		// No implicit switch back to a create operation.
		remove := prepareCollaboration(ctx, t, owner, "remove_project_share", addExampleShare)
		executeCollaboration(ctx, t, owner, &remove)
		assert.Equal(t, models.Permission(models.PermissionUnknown), actualShare(t, 1, 8))
		_, err = owner.execute(tcyai.WithOperation(ctx, &change), change.Tool, json.RawMessage(change.Arguments))
		require.Error(t, err)
	}
}

func TestAIProjectSharesRejectInvalidTargetsAndLostAuthority(t *testing.T) {
	ctx := context.Background()
	makeExecutor := projectVersionAIExecutors(t)
	owner := makeExecutor(1)
	outsider := makeExecutor(2)
	for _, attempt := range []struct {
		e    *aiExecution
		args string
	}{
		{outsider, addExampleShare},
		{owner, `{"project_id":9,"user_id":8,"username":"user8"}`},
		{owner, `{"project_id":10,"user_id":8,"username":"user8"}`},
		{owner, `{"project_id":1,"user_id":8,"username":"user5"}`},
		{owner, `{"project_id":1,"user_id":1,"username":"user1"}`},
		{owner, `{"project_id":1,"user_id":4,"username":"user4"}`},
		{owner, `{"project_id":1,"user_id":20,"username":"user20"}`},
		{owner, `{"project_id":1,"user_id":23,"username":"bot-owner-a-assistant"}`},
	} {
		_, err := attempt.e.prepare(ctx, "share_project", json.RawMessage(attempt.args))
		require.Error(t, err, attempt.args)
	}
	for _, query := range []string{"%", "_", "user8,user5", " "} {
		_, err := owner.execute(ctx, "list_project_share_candidates", json.RawMessage(`{"project_id":1,"query":"`+query+`"}`))
		require.Error(t, err, query)
	}
	_, err := outsider.execute(ctx, "list_project_share_candidates", json.RawMessage(`{"project_id":1,"query":"user8"}`))
	require.Error(t, err)
	op := prepareCollaboration(ctx, t, owner, "share_project", addExampleShare)
	op.Approved = false
	_, err = owner.execute(tcyai.WithOperation(ctx, &op), op.Tool, json.RawMessage(op.Arguments))
	require.Error(t, err, "the executor also checks actual approval")
	op.Approved = true
	_, err = owner.execute(tcyai.WithOperation(ctx, &op), op.Tool, json.RawMessage(`{"project_id":1,"user_id":8,"username":"user8","permission":"admin"}`))
	require.Error(t, err, "an approved read grant is not an approved admin grant")
	owner.input.WriteProjectIDs = []int64{10}
	_, err = owner.execute(tcyai.WithOperation(ctx, &op), op.Tool, json.RawMessage(op.Arguments))
	require.ErrorContains(t, err, "SCOPE_DENIED")
	owner.input.WriteProjectIDs = nil
	owner.caller.Header.Del("Authorization")
	_, err = owner.execute(tcyai.WithOperation(ctx, &op), op.Tool, json.RawMessage(op.Arguments))
	require.Error(t, err)
	owner.caller.Header = http.Header{"Authorization": {"1"}}
	s := db.NewSession()
	_, err = s.ID(8).Cols("status").Update(&user.User{Status: user.StatusDisabled})
	require.NoError(t, err)
	require.NoError(t, s.Commit())
	_ = s.Close()
	_, err = owner.execute(tcyai.WithOperation(ctx, &op), op.Tool, json.RawMessage(op.Arguments))
	require.Error(t, err)
	assert.Equal(t, models.Permission(models.PermissionUnknown), actualShare(t, 1, 8))
}

func TestAIProjectSharesBindHierarchyAndActor(t *testing.T) {
	ctx := context.Background()
	makeExecutor := projectVersionAIExecutors(t)
	owner := makeExecutor(6)
	owner.input.WriteProjectIDs = []int64{27}
	const parent = `{"project_id":27,"username":"user8","user_id":8}`
	_, err := owner.prepare(ctx, "share_project", json.RawMessage(parent))
	require.ErrorContains(t, err, "SCOPE_DENIED")
	owner.input.WriteProjectIDs = nil
	op := prepareCollaboration(ctx, t, owner, "share_project", parent)
	assert.Contains(t, op.ProjectIDs, int64(12))
	admin := makeExecutor(1)
	delegated := prepareCollaboration(ctx, t, admin, "share_project", `{"project_id":11,"username":"user8","user_id":8}`)
	s := db.NewSession()
	_, err = s.Where("user_id = ? AND project_id = ?", 1, 11).Delete(&models.ProjectUser{})
	require.NoError(t, err)
	require.NoError(t, s.Commit())
	_ = s.Close()
	_, err = admin.execute(tcyai.WithOperation(ctx, &delegated), delegated.Tool, json.RawMessage(delegated.Arguments))
	require.Error(t, err)
	assert.Equal(t, models.Permission(models.PermissionUnknown), actualShare(t, 11, 8))
}

func TestAIProjectSharesDisambiguateAndPreserveParentAccess(t *testing.T) {
	ctx := t.Context()
	makeExecutor := projectVersionAIExecutors(t)
	owner := makeExecutor(6)
	s := db.NewSession()
	_, err := s.In("id", []int64{7, 8}).Cols("name", "discoverable_by_name").Update(&user.User{
		Name:               "Example Teacher",
		DiscoverableByName: true,
	})
	require.NoError(t, err)
	require.NoError(t, s.Commit())
	_ = s.Close()
	find := prepareCollaboration(ctx, t, owner, "list_project_share_candidates", `{"project_id":27,"query":"Example Teacher"}`)
	results := executeCollaboration(ctx, t, owner, &find)
	require.Len(t, results["items"], 2)
	parent := prepareCollaboration(ctx, t, owner, "share_project", `{"project_id":27,"user_id":7,"username":"user7","permission":"write"}`)
	executeCollaboration(ctx, t, owner, &parent)
	assert.Equal(t, models.PermissionWrite, actualShare(t, 27, 7))
	const child = `{"project_id":12,"user_id":7,"username":"user7"}`
	add := prepareCollaboration(ctx, t, owner, "share_project", child)
	executeCollaboration(ctx, t, owner, &add)
	remove := prepareCollaboration(ctx, t, owner, "remove_project_share", child)
	out := executeCollaboration(ctx, t, owner, &remove)
	assert.Equal(t, "none", out["permission"])
	assert.Equal(t, "write", out["effective_permission"])
	assert.Equal(t, models.PermissionWrite, actualShare(t, 27, 7))
	assert.Equal(t, models.Permission(models.PermissionUnknown), actualShare(t, 12, 7))
}
