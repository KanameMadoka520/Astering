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

package db

import (
	"context"
	"errors"
	"time"

	"github.com/mattn/go-sqlite3"
	"xorm.io/xorm/schemas"
)

// RetrySQLiteRead retries only identified transient SQLite read locks. Shared
// cache can return SQLITE_LOCKED without observing busy_timeout. Callers must
// read through a fresh non-transactional session on every attempt. Never use
// this for writes, external effects or cached authorization decisions.
func RetrySQLiteRead(ctx context.Context, read func() error) error {
	_, bounded := ctx.Deadline()
	for {
		if err := ctx.Err(); err != nil {
			return err
		}
		err := read()
		var contention sqlite3.Error
		if err == nil || !bounded || Type() != schemas.SQLITE || !errors.As(err, &contention) || (contention.Code != sqlite3.ErrBusy && contention.Code != sqlite3.ErrLocked) {
			return err
		}
		timer := time.NewTimer(10 * time.Millisecond)
		select {
		case <-ctx.Done():
			timer.Stop()
			return ctx.Err()
		case <-timer.C:
		}
	}
}
