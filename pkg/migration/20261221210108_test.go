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
	"testing"

	"github.com/KanameMadoka520/Astering/pkg/db"
	"github.com/google/uuid"
	"github.com/stretchr/testify/require"
)

func TestAIShareMigration20261221210108(t *testing.T) {
	x, err := db.CreateTestEngine()
	require.NoError(t, err)
	existing := &asterNotesSentinel20261108185654{}
	fresh := &AIConnectionShare20261221210108{}
	require.NoError(t, x.DropTables(fresh, existing))
	t.Cleanup(func() {
		require.NoError(t, x.DropTables(fresh, existing))
	})
	require.NoError(t, x.Sync2(existing))
	_, err = x.Insert(&asterNotesSentinel20261108185654{Value: "existing data"})
	require.NoError(t, err)
	before := asterNotesTable20261108185654(t, x, existing.TableName())
	require.NotEmpty(t, before.Indexes)
	for _, migration := range migrations {
		if migration.ID != "20261221210108" {
			continue
		}
		require.NoError(t, migration.Migrate(x))
		grant := &AIConnectionShare20261221210108{
			ID:          uuid.NewString(),
			OwnerID:     11,
			RecipientID: 22,
			SourceID:    uuid.NewString(),
		}
		_, err = x.Insert(grant)
		require.NoError(t, err)
		require.NoError(t, migration.Migrate(x))
		current := &AIConnectionShare20261221210108{}
		found, readErr := x.ID(grant.ID).Get(current)
		require.NoError(t, readErr)
		require.True(t, found)
		require.Nil(t, current.ExpiresAt)
		require.False(t, current.AllowAutomations)
		grant.ID = uuid.NewString()
		_, err = x.Insert(grant)
		require.Error(t, err, "only one grant per owner, connection and recipient")
		grant.RecipientID++
		_, err = x.Insert(grant)
		require.NoError(t, err)
		require.NoError(t, migration.Rollback(x))
		after := asterNotesTable20261108185654(t, x, existing.TableName())
		require.Equal(t, before.ColumnsSeq(), after.ColumnsSeq())
		for name, index := range before.Indexes {
			preserved, ok := after.Indexes[name]
			require.True(t, ok)
			require.Equal(t, index.Type, preserved.Type)
			require.Equal(t, index.Cols, preserved.Cols)
		}
		found, err = x.Where("value = ?", "existing data").Get(existing)
		require.NoError(t, err)
		require.True(t, found)
		return
	}
	t.Fatal("missing AI connection share migration")
}
