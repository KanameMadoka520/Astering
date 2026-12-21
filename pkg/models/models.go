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
	"time"

	"github.com/KanameMadoka520/Astering/pkg/config"
	"github.com/KanameMadoka520/Astering/pkg/db"
	"github.com/KanameMadoka520/Astering/pkg/log"
	_ "github.com/go-sql-driver/mysql" // Because.
	_ "github.com/jackc/pgx/v5/stdlib" // Because.
	"xorm.io/xorm"

	_ "github.com/mattn/go-sqlite3" // Because.
)

var (
	x *xorm.Engine

	testCreatedTime time.Time
	testUpdatedTime time.Time
)

func init() {
	db.RegisterTables(GetTables())
}

// GetTables returns all structs which are also a table.
func GetTables() []interface{} {
	return []interface{}{
		&Project{},
		&ProjectAncestor{},
		&ProjectLifecycleEvent{},
		&ProjectVersion{},
		&projectVersionCounter{},
		&projectVersionSchedule{},
		&projectVersionObject{},
		&projectVersionEntity{},
		&projectVersionTaskRef{},
		&ProjectAnnouncement{},
		&CompassSpace{},
		&CompassEntry{},
		&CompassRevision{},
		&compassMedia{},
		&compassEntryMedia{},
		&TaskRoutine{},
		&TaskRoutineCheckin{},
		&TaskRoutineProgress{},
		&Task{},
		&ProjectTaskCounter{},
		&TaskIndexAlias{},
		&Team{},
		&TeamMember{},
		&TeamProject{},
		&ProjectUser{},
		&TaskAssginee{},
		&Label{},
		&LabelTask{},
		&TaskReminder{},
		&LinkSharing{},
		&TaskRelation{},
		&TaskAttachment{},
		&TaskComment{},
		&Bucket{},
		&UnsplashPhoto{},
		&SavedFilter{},
		&Subscription{},
		&Favorite{},
		&APIToken{},
		&Webhook{},
		&Reaction{},
		&ProjectView{},
		&TaskPosition{},
		&TaskBucket{},
		&TaskUnreadStatus{},
		&Session{},
		&AsterAccountDevice{},
		&AsterRememberedAccount{},
		&AccountAdminEvent{},
		&AIConnectionShare{},
		&AsterNote{},
		&AsterNoteSegment{},
		&AsterNoteOrganization{},
		&OAuthCode{},
		&TimeEntry{},
		&UserInviteLink{},
		&UserInviteLinkTeam{},
	}
}

// SetEngine sets the xorm.Engine
func SetEngine() (err error) {
	x, err = db.CreateDBEngine()
	if err != nil {
		log.Criticalf("Could not connect to db: %v", err.Error())
		return
	}

	return nil
}

func getLimitFromPageIndex(page int, perPage int) (limit, start int) {

	// Get everything when page index is -1 or 0 (= not set)
	if page < 1 {
		return 0, 0
	}

	limit = config.ServiceMaxItemsPerPage.GetInt()
	if perPage > 0 {
		limit = perPage
	}

	start = limit * (page - 1)
	return
}

// GetTotalCount returns the total amount of something
func GetTotalCount(counting interface{}) (count int64, err error) {
	return x.Count(counting)
}
