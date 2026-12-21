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

package migration

import (
	"time"

	"src.techknowlogick.com/xormigrate"
	"xorm.io/xorm"
)

type AIConnectionShare20261221210108 struct {
	ID               string     `xorm:"varchar(36) pk" json:"-"`
	OwnerID          int64      `xorm:"bigint not null unique(ai_share)" json:"-"`
	SourceID         string     `xorm:"varchar(36) not null unique(ai_share)" json:"-"`
	RecipientID      int64      `xorm:"bigint not null unique(ai_share) index" json:"-"`
	Created          time.Time  `xorm:"created not null" json:"-"`
	ExpiresAt        *time.Time `xorm:"null" json:"-"`
	AllowAutomations bool       `xorm:"not null default false" json:"-"`
}

func (AIConnectionShare20261221210108) TableName() string {
	return "ai_connection_shares"
}

func init() {
	migrations = append(migrations, &xormigrate.Migration{
		ID:          "20261221210108",
		Description: "Add revocable, recipient-specific AI connection grants",
		Migrate: func(tx *xorm.Engine) error {
			return tx.Sync(&AIConnectionShare20261221210108{}) //nolint:forbidigo // New table only.
		},
		Rollback: func(tx *xorm.Engine) error {
			return tx.DropTables(&AIConnectionShare20261221210108{})
		},
	})
}
