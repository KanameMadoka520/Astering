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
	"testing"
	"time"

	"github.com/stretchr/testify/require"
)

func TestNavigationCapacity(t *testing.T) {
	now := time.Now()
	slots := navigationCapacity{users: make(map[int64]navigationWindow)}
	var releases []func()
	for user := int64(1); user <= 4; user++ {
		release, admitted := slots.acquire(user, true, now)
		require.True(t, admitted)
		releases = append(releases, release)
	}
	_, admitted := slots.acquire(5, true, now)
	require.False(t, admitted)
	_, admitted = slots.acquire(2, false, now)
	require.False(t, admitted)
	release, admitted := slots.acquire(5, false, now)
	require.True(t, admitted)
	release()
	for _, release := range releases {
		release()
	}
	for i := 1; i < 60; i++ {
		release, admitted := slots.acquire(2, true, now)
		require.True(t, admitted)
		release()
	}
	_, admitted = slots.acquire(2, true, now)
	require.False(t, admitted)
	release, admitted = slots.acquire(2, true, now.Add(time.Minute))
	require.True(t, admitted)
	release()
	require.Len(t, slots.users, 1)

	// A user's minute can expire in between two global sweeps. Never drop
	// an in-flight call even when it started in a previous window.
	held, admitted := slots.acquire(9, true, now.Add(85*time.Second))
	require.True(t, admitted)
	_, admitted = slots.acquire(9, false, now.Add(146*time.Second))
	require.False(t, admitted)
	held()
	release, admitted = slots.acquire(9, false, now.Add(147*time.Second))
	require.True(t, admitted)
	release()
	require.Equal(t, 1, slots.users[9].calls)
}
