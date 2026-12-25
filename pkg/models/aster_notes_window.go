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
	"strings"
	"time"
	"unicode"
	"unicode/utf8"

	"github.com/KanameMadoka520/Astering/pkg/db"
	"github.com/KanameMadoka520/Astering/pkg/user"
	"xorm.io/builder"
	"xorm.io/xorm"
)

// AsterNoteWindow is a query only. Civil days belong to the caller's account,
// not the transcription provider, the browser clock, or the database session.
type AsterNoteWindow struct {
	From               string
	Until              string
	Field              string
	DayPart            string
	TranscriptContains string
}

type asterNoteQuery struct {
	where    builder.Cond
	order    string
	segments builder.Cond
	latestID int64
}

func (w AsterNoteWindow) bounds(s *xorm.Session, actor *user.User) (time.Time, time.Time, error) {
	var zero time.Time
	invalid := asterNoteError(http.StatusBadRequest, "invalid_note_date_window")
	// The authenticated principal can be intentionally sparse.
	zone, err := calendarTimezone(s, actor, "")
	if err != nil {
		return zero, zero, err
	}
	days, err := calendarDays(w.From, w.Until, zone)
	if err != nil || len(days) == 0 || len(days) > 31 || w.DayPart != "" && len(days) != 1 {
		return zero, zero, invalid
	}
	start, end := days[0].StartAt, days[len(days)-1].EndAt
	if w.DayPart == "" {
		return start, end, nil
	}
	// A civil day need not contain 24 hours. Never add twelve hours to
	// midnight to get noon, e.g. on spring-forward days.
	year, month, day := start.In(zone).Date()
	noon := time.Date(year, month, day, 12, 0, 0, 0, zone)
	evening := time.Date(year, month, day, 18, 0, 0, 0, zone)
	if noon.Hour() != 12 || evening.Hour() != 18 || !noon.After(start) || !evening.Before(end) {
		return zero, zero, invalid
	}
	switch w.DayPart {
	case "morning":
		return start, noon, nil
	case "afternoon":
		return noon, evening, nil
	case "evening":
		return evening, end, nil
	default:
		return zero, zero, invalid
	}
}

func (w AsterNoteWindow) apply(s *xorm.Session, cond builder.Cond, actor *user.User) (*asterNoteQuery, error) {
	q := &asterNoteQuery{
		where: cond,
		order: "updated DESC, id DESC",
	}
	if w == (AsterNoteWindow{}) {
		q.order = "pinned DESC, updated DESC, id DESC"
		return q, nil
	}
	recorded := w.Field == "recorded" || w.Field == "latest_recording"
	// Bound content scans to one account and a short interval. A wildcard
	// pattern must not select a note the user never mentioned.
	if topic := w.TranscriptContains; topic != "" && (!recorded || w.From == "" || w.Until == "" ||
		strings.TrimSpace(topic) == "" || utf8.RuneCountInString(topic) > 120 || strings.ContainsAny(topic, "%_\\") ||
		strings.IndexFunc(topic, unicode.IsControl) >= 0) {
		return nil, asterNoteError(http.StatusBadRequest, "invalid_transcript_filter")
	}
	switch w.Field {
	case "", "activity":
	case "created":
		q.order = "created DESC, id DESC"
	case "recorded", "latest_recording":
		q.where = q.where.And(builder.Gt{"segment_count": 0})
	default:
		return nil, asterNoteError(http.StatusBadRequest, "invalid_note_time_field")
	}

	if w.From != "" || w.Until != "" || w.DayPart != "" {
		start, end, err := w.bounds(s, actor)
		if err != nil {
			return nil, err
		}
		inRange := func(field string) builder.Cond {
			return builder.And(
				builder.Gte{field: start.UTC().Format(dbTimeFormat)},
				builder.Lt{field: end.UTC().Format(dbTimeFormat)},
			)
		}
		switch {
		case w.Field == "created":
			q.where = q.where.And(inRange("created"))
		case recorded:
			q.segments = inRange("captured_at")
		default:
			q.where = q.where.And(builder.Or(inRange("created"), inRange("updated")))
		}
	}
	if q.segments == nil && w.Field != "latest_recording" {
		return q, nil
	}
	return q.recordings(s, w)
}

func (q *asterNoteQuery) recordings(s *xorm.Session, w AsterNoteWindow) (*asterNoteQuery, error) {
	// Restrict even the innermost query to eligible notes. Legacy segments
	// without a clock cannot represent the latest *recording*.
	eligible := builder.Select("id").From("aster_notes").Where(q.where)
	filter := builder.In("note_id", eligible).And(builder.NotNull{"captured_at"})
	if q.segments != nil {
		filter = filter.And(q.segments)
	}
	if w.TranscriptContains != "" {
		filter = filter.And(db.ILIKE("text", w.TranscriptContains))
	}
	if w.Field == "latest_recording" {
		var segment AsterNoteSegment
		found, err := s.Where(filter).Cols("id", "note_id").OrderBy("captured_at DESC, id DESC").Get(&segment)
		if err != nil {
			return nil, err
		}
		// Primary keys are positive. No hit must not drop the note filter.
		if !found {
			segment.NoteID = 0
		}
		q.where = q.where.And(builder.Eq{"id": segment.NoteID})
		q.latestID = segment.ID
		q.segments = nil
		return q, nil
	}
	q.segments = filter
	segments := builder.Select("note_id").From("aster_note_segments").Where(filter)
	q.where = q.where.And(builder.In("id", segments))
	return q, nil
}

// One batch per page, only when requested. Return the cursor of the first
// matching row in transcript order, never load the transcripts themselves.
func (q *asterNoteQuery) locate(s *xorm.Session, notes []*AsterNote) error {
	if q.latestID > 0 && len(notes) == 1 {
		notes[0].MatchedSegmentID = q.latestID
	}
	if len(notes) == 0 || q.segments == nil {
		return nil
	}
	ids := make([]int64, 0, len(notes))
	index := make(map[int64]*AsterNote, len(notes))
	for _, n := range notes {
		ids = append(ids, n.ID)
		index[n.ID] = n
	}
	var hits []struct {
		NoteID  int64 `xorm:"note_id"`
		FirstID int64 `xorm:"first_id"`
	}
	if err := s.Table(&AsterNoteSegment{}).Select("note_id, MIN(id) AS first_id").
		Where(q.segments).In("note_id", ids).GroupBy("note_id").Find(&hits); err != nil {
		return err
	}
	for _, hit := range hits {
		if note := index[hit.NoteID]; note != nil {
			note.MatchedSegmentID = hit.FirstID
		}
	}
	return nil
}
