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
	"testing"
	"time"

	"github.com/KanameMadoka520/Astering/pkg/db"
	"github.com/KanameMadoka520/Astering/pkg/user"
	"github.com/stretchr/testify/require"
)

func TestAsterNoteActivityWindowUsesCivilDaysAndOwnerScope(t *testing.T) {
	db.LoadAndAssertFixtures(t)
	s := db.NewSession()
	defer s.Close()
	actor := &user.User{ID: 1}
	_, err := s.ID(actor.ID).Cols("timezone").Update(&user.User{Timezone: "America/New_York"})
	require.NoError(t, err)
	// The spring-forward day is 23 hours long. The next local midnight
	// must never be treated as part of this day.
	start := time.Date(2026, 3, 8, 5, 0, 0, 0, time.UTC)
	end := start.Add(23 * time.Hour)
	create := func(owner int64, created, updated time.Time, pinned bool) int64 {
		n := asterNoteTestCreate(t, s, owner)
		_, err := s.ID(n.ID).NoAutoTime().Cols("created", "updated", "pinned").Update(&AsterNote{
			Created: created,
			Updated: updated,
			Pinned:  pinned,
		})
		require.NoError(t, err)
		return n.ID
	}
	before := start.Add(-2 * time.Hour)
	old := create(1, before, before, true)
	a := create(1, start, end.Add(time.Minute), false)
	b := create(1, before, end.Add(-time.Second), false)
	c := create(1, end, end, false)
	other := create(2, start, start, true)
	segmentIDs := make(map[int64]int64)
	for id, when := range map[int64]time.Time{
		old:   start,
		other: start,
		a:     end,
		b:     end.Add(-time.Second),
	} {
		text := "Solid mechanics"
		if id == b {
			text = "Robotics"
		}
		segment := asterNoteTestSegment(text, 0, 4000)
		segment.NoteID = id
		segment.CapturedAt = &when
		_, err = s.Insert(segment)
		require.NoError(t, err)
		segmentIDs[id] = segment.ID
		_, err = s.ID(id).NoAutoTime().Cols("segment_count").Update(&AsterNote{SegmentCount: 1})
		require.NoError(t, err)
	}

	list := func(filter AsterNoteWindow) []int64 {
		rows, _, total, err := (&AsterNote{Window: filter}).ReadAll(s, actor, "", 1, 25)
		require.NoError(t, err)
		var ids []int64
		for _, row := range rows.([]*AsterNote) {
			require.Empty(t, row.Content)
			ids = append(ids, row.ID)
		}
		require.EqualValues(t, len(ids), total)
		return ids
	}
	require.Equal(t, []int64{old, a, c, b}, list(AsterNoteWindow{}))
	require.Equal(t, []int64{a, c, b, old}, list(AsterNoteWindow{Field: "activity"}))
	filter := AsterNoteWindow{From: "2026-03-08", Until: "2026-03-09"}
	require.Equal(t, []int64{a, b}, list(filter))
	filter.Field = "created"
	require.Equal(t, []int64{a}, list(filter))
	filter.Field = "recorded"
	require.Equal(t, []int64{b, old}, list(filter))
	// A second recording in a matching note but outside the requested
	// date must not make an unrelated topic appear to be from that day.
	late := asterNoteTestSegment("Solid mechanics", 5000, 7000)
	late.NoteID = b
	late.CapturedAt = &end
	_, err = s.Insert(late)
	require.NoError(t, err)
	filter.TranscriptContains = "mechanics"
	found, _, count, err := (&AsterNote{Window: filter}).ReadAll(s, actor, "", 1, 25)
	require.NoError(t, err)
	require.EqualValues(t, 1, count)
	require.Equal(t, old, found.([]*AsterNote)[0].ID)
	require.Empty(t, found.([]*AsterNote)[0].Content)
	require.Equal(t, segmentIDs[old], found.([]*AsterNote)[0].MatchedSegmentID)
	filter.TranscriptContains = ""
	filter.DayPart = "morning"
	require.Equal(t, []int64{old}, list(filter))
	filter.DayPart = "evening"
	require.Equal(t, []int64{b}, list(filter))
	filter.DayPart = "afternoon"
	require.Empty(t, list(filter))
	// The latest *recording* is determined by capture, never by note
	// modification, upload order or a different user's more recent segment.
	filter.DayPart = ""
	filter.Field = "latest_recording"
	for _, id := range []int64{other, old} {
		backfill := asterNoteTestSegment("Later upload", 8000, 9000)
		backfill.NoteID = id
		// A later upload with no clock and someone else's later capture
		// must both lose to this account's latest valid capture.
		if id == other {
			capture := end.Add(time.Hour)
			backfill.CapturedAt = &capture
		}
		_, err = s.Insert(backfill)
		require.NoError(t, err)
	}
	found, _, count, err = (&AsterNote{Window: filter}).ReadAll(s, actor, "", 1, 25)
	require.NoError(t, err)
	require.EqualValues(t, 1, count)
	require.Equal(t, b, found.([]*AsterNote)[0].ID)
	require.Equal(t, segmentIDs[b], found.([]*AsterNote)[0].MatchedSegmentID)
	filter = AsterNoteWindow{Field: "latest_recording"}
	found, _, count, err = (&AsterNote{Window: filter}).ReadAll(s, actor, "", 1, 25)
	require.NoError(t, err)
	require.EqualValues(t, 1, count)
	require.Equal(t, late.ID, found.([]*AsterNote)[0].MatchedSegmentID)
	// Ordinary notebook search remains a lightweight title/body query.
	_, _, count, err = (&AsterNote{}).ReadAll(s, actor, "mechanics", 1, 25)
	require.NoError(t, err)
	require.Zero(t, count)
	filter.TranscriptContains = ""
	filter.Field = "arbitrary"
	_, _, _, err = (&AsterNote{Window: filter}).ReadAll(s, actor, "", 1, 25)
	require.Error(t, err)
}
