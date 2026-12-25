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

package models

import (
	"slices"
	"strings"

	"github.com/KanameMadoka520/Astering/pkg/user"
	"github.com/KanameMadoka520/Astering/pkg/web"
	"xorm.io/builder"
	"xorm.io/xorm"
)

// AgentProjectForChange keeps conversation tools on the ordinary project ACL.
// Permission changes also cover the descendants that can inherit the grant.
func AgentProjectForChange(s *xorm.Session, a web.Auth, projectID int64, sharing, lock bool) (*Project, []int64, error) {
	actor, ok := user.RestrictToResourcePermissions(a).(*user.User)
	if !ok || actor == nil || actor.ID <= 0 || actor.IsBot() || actor.CredentialScope().APITokenID > 0 || projectID <= 0 {
		return nil, nil, ErrGenericForbidden{}
	}
	project := &Project{ID: projectID}
	allowed := project.CanWrite
	if sharing {
		allowed = project.IsAdmin
	}
	can, err := allowed(s, actor)
	if err != nil {
		return nil, nil, err
	}
	if !can {
		return nil, nil, ErrGenericForbidden{}
	}
	if lock {
		if sharing {
			err = lockProjectSubtreeForMutation(s, projectID)
		} else {
			err = LockProjectsForVersionMutation(s, projectID)
		}
		if err != nil {
			return nil, nil, err
		}
	}
	current, level, err := currentProjectReadPermission(s, actor, projectID)
	if err != nil {
		return nil, nil, err
	}
	if level < int(PermissionWrite) || sharing && level < int(PermissionAdmin) {
		return nil, nil, ErrGenericForbidden{}
	}
	if current.IsArchived {
		return nil, nil, ErrProjectIsArchived{ProjectID: projectID}
	}
	if lock {
		if err = validateCurrentCredentialProof(s, actor); err != nil {
			return nil, nil, err
		}
	}
	ids := []int64{projectID}
	if sharing {
		rows := []*ProjectAncestor{}
		if err = sharedVersionRows(s, "project_ancestors", builder.Eq{"ancestor_id": projectID}, "project_id", &rows); err != nil {
			return nil, nil, err
		}
		for _, row := range rows {
			ids = append(ids, row.ProjectID)
		}
		slices.Sort(ids)
		ids = slices.Compact(ids)
	}
	return current, ids, nil
}

type ProjectShareCandidate struct {
	UserID     int64      `json:"user_id"`
	Username   string     `json:"username"`
	Name       string     `json:"name"`
	Permission Permission `json:"permission"`
}

// SearchProjectShareCandidates follows the same directory visibility rules as
// the sharing picker. Only identities and their direct grant leave this layer.
func SearchProjectShareCandidates(s *xorm.Session, a web.Auth, projectID int64, query string) ([]ProjectShareCandidate, bool, error) {
	actor, ok := user.RestrictToResourcePermissions(a).(*user.User)
	if !ok || actor == nil || actor.ID <= 0 || actor.IsBot() || actor.CredentialScope().APITokenID > 0 {
		return nil, false, ErrGenericForbidden{}
	}
	p := &Project{ID: projectID}
	allowed, err := p.IsAdmin(s, actor)
	if err != nil {
		return nil, false, err
	}
	if !allowed {
		return nil, false, ErrGenericForbidden{}
	}
	p, err = GetProjectSimpleByID(s, projectID)
	if err != nil {
		return nil, false, err
	}
	const limit = 10
	members, err := user.ListUsers(s, query, actor, &user.ProjectUserOpts{
		AdditionalCond: builder.And(
			builder.Eq{"status": user.StatusActive},
			builder.NotIn("id", p.OwnerID, actor.ID),
			builder.IsNull{"deletion_scheduled_at"},
		),
		Limit: limit + 1,
	})
	if err != nil {
		return nil, false, err
	}
	ids := make([]int64, 0, len(members))
	result := make([]ProjectShareCandidate, 0, len(members))
	for _, candidate := range members {
		// SQL wildcards (notably '_' in real usernames) must never widen an exact account match.
		if candidate.IsBot() || (!strings.EqualFold(candidate.Username, query) && !strings.Contains(strings.ToLower(candidate.Name), strings.ToLower(query))) {
			continue
		}
		ids = append(ids, candidate.ID)
		result = append(result, ProjectShareCandidate{
			UserID:     candidate.ID,
			Username:   candidate.Username,
			Name:       candidate.Name,
			Permission: PermissionUnknown,
		})
	}
	if len(ids) > 0 {
		var links []ProjectUser
		if err = s.Where("project_id = ?", projectID).In("user_id", ids).Find(&links); err != nil {
			return nil, false, err
		}
		for i := range result {
			for _, link := range links {
				if link.UserID == result[i].UserID {
					result[i].Permission = link.Permission
				}
			}
		}
	}
	return result[:min(len(result), limit)], len(members) > limit, nil
}

type ProjectShareState struct {
	ProjectShareCandidate
	GrantID   int64
	Effective Permission
}

// ReadAgentShare binds the exact account (including current username), direct
// relation and effective permission, without revealing team or ancestor names.
func (lu *ProjectUser) ReadAgentShare(s *xorm.Session, a web.Auth, remove bool) (*ProjectShareState, error) {
	actor, ok := user.RestrictToResourcePermissions(a).(*user.User)
	if !ok || actor == nil || actor.IsBot() || lu.UserID <= 0 || lu.UserID == actor.ID {
		return nil, ErrGenericForbidden{}
	}
	p, level, err := currentProjectReadPermission(s, actor, lu.ProjectID)
	if err != nil {
		return nil, err
	}
	if level < int(PermissionAdmin) || p.OwnerID == lu.UserID {
		return nil, ErrGenericForbidden{}
	}
	rows := []*user.User{}
	if err = sharedVersionRows(s, "users", builder.Eq{"id": lu.UserID}, "id", &rows); err != nil {
		return nil, err
	}
	if len(rows) != 1 {
		return nil, ErrGenericForbidden{}
	}
	target := rows[0]
	if target.IsBot() || target.Username != lu.Username || !remove && (target.Status != user.StatusActive || !target.DeletionScheduledAt.IsZero()) {
		return nil, ErrGenericForbidden{}
	}
	links := []*ProjectUser{}
	if err = sharedVersionRows(s, "users_projects", builder.Eq{
		"user_id":    lu.UserID,
		"project_id": lu.ProjectID,
	}, "id", &links); err != nil {
		return nil, err
	}
	if len(links) > 1 {
		return nil, ErrGenericForbidden{}
	}
	state := &ProjectShareState{
		ProjectShareCandidate: ProjectShareCandidate{
			UserID:     target.ID,
			Username:   target.Username,
			Name:       target.Name,
			Permission: PermissionUnknown,
		},
		Effective: PermissionUnknown,
	}
	if len(links) > 0 {
		state.GrantID = links[0].ID
		state.Permission = links[0].Permission
	} else if !remove {
		// A guessed ID/username pair may not bypass a restricted user directory.
		visible, searchErr := user.ListUsers(s, target.Username, actor, &user.ProjectUserOpts{
			AdditionalCond: builder.Eq{"id": target.ID},
		})
		if searchErr != nil {
			return nil, searchErr
		}
		if !slices.ContainsFunc(visible, func(u *user.User) bool { return u.ID == target.ID }) {
			return nil, ErrGenericForbidden{}
		}
	}
	_, effective, err := currentProjectReadPermission(s, user.RestrictToResourcePermissions(target), lu.ProjectID)
	if err == nil {
		state.Effective = Permission(effective)
	} else if !IsErrGenericForbidden(err) {
		return nil, err
	}
	return state, nil
}
