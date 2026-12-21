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
	"net/http"
	"slices"
	"strings"
	"time"

	"github.com/KanameMadoka520/Astering/pkg/db"
	"github.com/KanameMadoka520/Astering/pkg/modules/accountadmin"
	"github.com/KanameMadoka520/Astering/pkg/user"
	"github.com/google/uuid"
	"xorm.io/builder"
	"xorm.io/xorm"
)

// AIConnectionShare is mutated as part of a checked sharing command. SourceID
// names a binding in the owner's encrypted settings, never a URL or key.
type AIConnectionShare struct {
	ID               string     `xorm:"varchar(36) pk" json:"-"`
	OwnerID          int64      `xorm:"bigint not null unique(ai_share)" json:"-"`
	SourceID         string     `xorm:"varchar(36) not null unique(ai_share)" json:"-"`
	RecipientID      int64      `xorm:"bigint not null unique(ai_share) index" json:"-"`
	Created          time.Time  `xorm:"created not null" json:"-"`
	ExpiresAt        *time.Time `xorm:"null" json:"-"`
	AllowAutomations bool       `xorm:"not null default false" json:"-"`
}

func (*AIConnectionShare) TableName() string { return "ai_connection_shares" }

func (g *AIConnectionShare) ActiveAt(now time.Time) bool {
	return g.ExpiresAt == nil || g.ExpiresAt.After(now)
}

type AIShareRecipient struct {
	ID       int64  `json:"id" required:"true" minimum:"1" doc:"Existing human account ID, never a team, email address, or wildcard."`
	Username string `json:"username" required:"true" minLength:"1" maxLength:"250" doc:"Confirm the exact current username to prevent stale selections."`
}

type AIShareTarget struct {
	AIShareRecipient
	Name             string     `json:"name" required:"true" doc:"Account display name for the owner's recipient picker."`
	Available        bool       `json:"available" required:"true" doc:"The account can currently accept a grant."`
	GrantID          string     `json:"grant_id,omitempty" doc:"Specific grant to revoke. Omitted for accounts without one."`
	Created          *time.Time `json:"created,omitempty" doc:"Time of the current grant."`
	ExpiresAt        *time.Time `json:"expires_at,omitempty" doc:"Exclusive grant expiry time. Absent for an open-ended grant."`
	Expired          bool       `json:"expired" required:"true" doc:"Expired grants cannot be used and can be reissued."`
	AllowAutomations bool       `json:"allow_automations" required:"true" doc:"Whether this grant also allows scheduled use."`
}

func shareAccountActive(u *user.User) bool {
	return u != nil && u.ID > 0 && !u.IsBot() && u.Status == user.StatusActive && u.DeletionScheduledAt.IsZero()
}

const shareIdentityColumns = "id, username, name, status, bot_owner_id, deletion_scheduled_at"

func aiShareScope(ownerID int64, sourceID string) builder.Cond {
	return builder.Eq{
		"owner_id":  ownerID,
		"source_id": sourceID,
	}
}

// AIShareTargets reads identity fields only. Suspended accounts which still have
// a grant must remain reachable for revocation.
func AIShareTargets(s *xorm.Session, actor *user.User, sourceID, query string, sharedOnly bool, page, perPage int) ([]AIShareTarget, int64, error) {
	owner, err := RequireAccountSuperadmin(s, actor)
	if err != nil {
		return nil, 0, err
	}
	scope := aiShareScope(owner.ID, sourceID)
	granted := builder.In("id", builder.Select("recipient_id").From("ai_connection_shares").Where(scope))
	eligible := builder.And(
		builder.Eq{"status": user.StatusActive},
		builder.IsNull{"deletion_scheduled_at"},
	)
	var filter = granted
	if !sharedOnly {
		filter = builder.Or(eligible, granted)
	}
	where := builder.And(
		builder.Neq{"id": owner.ID},
		builder.Or(builder.IsNull{"bot_owner_id"}, builder.Eq{"bot_owner_id": 0}),
		filter,
	)
	if needle := strings.TrimSpace(query); needle != "" {
		where = where.And(builder.Or(db.ILIKE("name", needle), db.ILIKE("username", needle)))
	}
	limit, start := getLimitFromPageIndex(page, perPage)
	var people []*user.User
	total, err := s.Select(shareIdentityColumns).Where(where).Asc("id").Limit(limit, start).FindAndCount(&people)
	if err != nil || len(people) == 0 {
		return nil, total, err
	}
	rows := make([]AIShareTarget, len(people))
	index := make(map[int64]int, len(people))
	ids := make([]int64, len(people))
	for i, person := range people {
		index[person.ID], ids[i] = i, person.ID
		rows[i] = AIShareTarget{
			AIShareRecipient: AIShareRecipient{
				ID:       person.ID,
				Username: person.Username,
			},
			Name:      person.Name,
			Available: shareAccountActive(person),
		}
	}
	var grants []AIConnectionShare
	if err := s.Where(scope).In("recipient_id", ids).Find(&grants); err != nil {
		return nil, 0, err
	}
	now := time.Now()
	for _, grant := range grants {
		row := &rows[index[grant.RecipientID]]
		row.GrantID = grant.ID
		row.Created = &grant.Created
		row.ExpiresAt = grant.ExpiresAt
		row.Expired = !grant.ActiveAt(now)
		row.AllowAutomations = grant.AllowAutomations
	}
	return rows, total, nil
}

func AIShareChangeConflict() error {
	return accountError("ai_share_changed", http.StatusConflict)
}

// GrantAIConnections runs in the caller's transaction under the settings writer
// lock. Reissuing an expired grant always gets a new reference, so old defaults,
// conversations and schedules cannot silently start sending content again.
func GrantAIConnections(s *xorm.Session, actor *user.User, sourceID string, recipients []AIShareRecipient, days int, allowAutomations bool) error {
	if actor == nil || sourceID == "" || len(recipients) == 0 || len(recipients) > 50 || days < 0 || days > 365 {
		return accountError("ai_share_invalid", http.StatusBadRequest)
	}
	if !accountadmin.Configured(actor.ID) || actor.HasResourceOnlyPermissions() || actor.CredentialScope().APITokenID != 0 {
		return accountError("account_management_forbidden", http.StatusForbidden)
	}
	ids := make([]int64, 0, len(recipients))
	claims := make(map[int64]string, len(recipients))
	for _, person := range recipients {
		if person.ID < 1 || person.ID == actor.ID || person.Username == "" || claims[person.ID] != "" {
			return accountError("ai_share_invalid", http.StatusBadRequest)
		}
		ids = append(ids, person.ID)
		claims[person.ID] = person.Username
	}
	if err := LockCredentialIssue(s, actor, ids...); err != nil {
		return err
	}
	if _, err := RequireAccountSuperadmin(s, actor); err != nil {
		return err
	}
	var targets []*user.User
	if err := routineCurrentRead(s).Select(shareIdentityColumns).In("id", ids).Find(&targets); err != nil {
		return err
	}
	if len(targets) != len(ids) {
		return AIShareChangeConflict()
	}
	for _, target := range targets {
		if !shareAccountActive(target) || claims[target.ID] != target.Username {
			return AIShareChangeConflict()
		}
	}
	scope := aiShareScope(actor.ID, sourceID)
	var previous []AIConnectionShare
	if err := routineCurrentRead(s).Where(scope).In("recipient_id", ids).Find(&previous); err != nil {
		return err
	}
	now := time.Now().UTC()
	for _, existing := range previous {
		if existing.ActiveAt(now) {
			return AIShareChangeConflict()
		}
	}
	if len(previous) != 0 {
		if _, err := s.Where(scope).In("recipient_id", ids).Delete(&AIConnectionShare{}); err != nil {
			return err
		}
	}
	var expires *time.Time
	if days > 0 {
		end := now.AddDate(0, 0, days)
		expires = &end
	}
	grants := make([]AIConnectionShare, len(ids))
	for i, id := range ids {
		grants[i] = AIConnectionShare{
			ID:               uuid.NewString(),
			OwnerID:          actor.ID,
			RecipientID:      id,
			SourceID:         sourceID,
			ExpiresAt:        expires,
			AllowAutomations: allowAutomations,
		}
	}
	_, err := s.Insert(&grants)
	return err
}

func RevokeAIConnectionShare(s *xorm.Session, actor *user.User, id string) (int64, error) {
	if err := LockCredentialIssue(s, actor); err != nil {
		return 0, err
	}
	if _, err := RequireAccountSuperadmin(s, actor); err != nil {
		return 0, err
	}
	filter := builder.Eq{
		"id":       id,
		"owner_id": actor.ID,
	}
	var grant AIConnectionShare
	has, err := routineCurrentRead(s).Where(filter).Get(&grant)
	if err != nil {
		return 0, err
	}
	if !has {
		return 0, accountError("ai_share_not_found", http.StatusNotFound)
	}
	n, err := s.Where(filter).Delete(&AIConnectionShare{})
	if err != nil {
		return 0, err
	}
	if n != 1 {
		return 0, AIShareChangeConflict()
	}
	return grant.RecipientID, nil
}

// ReceivedAIConnectionShares is always scoped to one recipient. Both sides
// must still be active people, and the owner must still be explicitly trusted.
func ReceivedAIConnectionShares(s *xorm.Session, uid int64, grantID string) ([]AIConnectionShare, map[int64]string, error) {
	if uid <= 0 {
		return nil, nil, nil
	}
	where := builder.Eq{"recipient_id": uid}
	if grantID != "" {
		where["id"] = grantID
	}
	var grants []AIConnectionShare
	if err := s.Where(where).Asc("created", "id").Find(&grants); err != nil || len(grants) == 0 {
		return nil, nil, err
	}
	ids := []int64{uid}
	seen := map[int64]bool{uid: true}
	for _, grant := range grants {
		if !seen[grant.OwnerID] && accountadmin.Configured(grant.OwnerID) {
			ids = append(ids, grant.OwnerID)
			seen[grant.OwnerID] = true
		}
	}
	var people []*user.User
	if err := s.Select(shareIdentityColumns).In("id", ids).Find(&people); err != nil {
		return nil, nil, err
	}
	names := make(map[int64]string, len(people))
	for _, person := range people {
		if shareAccountActive(person) {
			names[person.ID] = person.Username
		}
	}
	if names[uid] == "" {
		return nil, nil, nil
	}
	delete(names, uid)
	active := grants[:0]
	now := time.Now()
	for _, grant := range grants {
		if names[grant.OwnerID] != "" && grant.ActiveAt(now) {
			active = append(active, grant)
		}
	}
	return active, names, nil
}

// SyncAIShareSources finds recipients to refresh after a rename or removal.
// Cleanup is best effort. A detached source is already unusable.
func SyncAIShareSources(s *xorm.Session, ownerID int64, detached, renamed []string) ([]int64, error) {
	sources := slices.Concat(detached, renamed)
	if len(sources) == 0 {
		return nil, nil
	}
	var recipients []int64
	owned := builder.Eq{"owner_id": ownerID}
	err := s.Table(&AIConnectionShare{}).Distinct("recipient_id").Where(owned).In("source_id", sources).Find(&recipients)
	if err != nil || len(detached) == 0 {
		return recipients, err
	}
	_, err = s.Where(owned).In("source_id", detached).Delete(&AIConnectionShare{})
	return recipients, err
}

// AIShareSummary counts active grants in one query. MIN ignores open-ended
// grants, so an idle administrative view needs no timer unless a count can drop.
type AIShareSummary struct {
	SourceID   string
	Count      int
	NextExpiry *time.Time
}

func AIShareCounts(s *xorm.Session, ownerID int64) (map[string]AIShareSummary, error) {
	var rows []AIShareSummary
	err := s.Table(&AIConnectionShare{}).Select("source_id, COUNT(*) AS count, MIN(expires_at) AS next_expiry").
		Where(builder.Eq{"owner_id": ownerID}).
		And(builder.Or(builder.IsNull{"expires_at"}, builder.Gt{"expires_at": time.Now().UTC()})).
		GroupBy("source_id").Find(&rows)
	if err != nil {
		return nil, err
	}
	counts := make(map[string]AIShareSummary, len(rows))
	for _, row := range rows {
		counts[row.SourceID] = row
	}
	return counts, nil
}
