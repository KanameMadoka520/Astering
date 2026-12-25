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
	"fmt"
	"time"

	"github.com/KanameMadoka520/Astering/pkg/models"
	"github.com/KanameMadoka520/Astering/pkg/web/handler"
)

type asterNoteLookupBody struct {
	Q                  string `json:"q,omitempty" maxLength:"240" doc:"Title or article search."`
	Pinned             *bool  `json:"pinned,omitempty" doc:"Optional pin filter."`
	DateFrom           string `json:"date_from,omitempty" minLength:"10" maxLength:"10" doc:"Inclusive local date, YYYY-MM-DD. Requires date_until. Maximum 31 civil days."`
	DateUntil          string `json:"date_until,omitempty" minLength:"10" maxLength:"10" doc:"Exclusive local date, YYYY-MM-DD. Requires date_from."`
	TimeField          string `json:"time_field,omitempty" enum:"activity,created,recorded,latest_recording" doc:"Activity matches creation or latest save. Created matches creation. Recorded uses segment capture times. Latest recording selects only the most recent known capture."`
	DayPart            string `json:"day_part,omitempty" enum:"morning,afternoon,evening" doc:"Single local day only. Morning before 12:00, afternoon before 18:00, evening until local midnight."`
	TranscriptContains string `json:"transcript_contains,omitempty" minLength:"1" maxLength:"120" doc:"Literal phrase in the same captured segment. Requires recorded or latest_recording and both dates. No wildcards."`
}

type asterNoteMatch struct {
	ID               int64     `json:"id"`
	Title            string    `json:"title"`
	Created          time.Time `json:"created"`
	Updated          time.Time `json:"updated"`
	MatchedSegmentID int64     `json:"matched_segment_id,omitempty" doc:"Segment of this note only, in transcript order or by capture clock when requesting latest_recording."`
}

type asterNoteLookupResponse struct {
	CacheControl string `header:"Cache-Control"`
	Body         Paginated[asterNoteMatch]
}

func asterNotesLookup(ctx context.Context, in *struct {
	Body asterNoteLookupBody
}) (*asterNoteLookupResponse, error) {
	a, err := asterNotesAuth(ctx)
	if err != nil {
		return nil, err
	}
	const limit = 12
	filter := &models.AsterNote{
		FilterPinned: in.Body.Pinned,
		Window: models.AsterNoteWindow{
			From:               in.Body.DateFrom,
			Until:              in.Body.DateUntil,
			Field:              in.Body.TimeField,
			DayPart:            in.Body.DayPart,
			TranscriptContains: in.Body.TranscriptContains,
		},
	}
	raw, _, total, err := handler.DoReadAll(ctx, filter, a, in.Body.Q, 1, limit)
	if err != nil {
		return nil, translateDomainError(err)
	}
	notes, ok := raw.([]*models.AsterNote)
	if !ok {
		return nil, fmt.Errorf("notes.ReadAll returned unexpected type %T", raw)
	}
	items := make([]asterNoteMatch, 0, len(notes))
	for _, n := range notes {
		items = append(items, asterNoteMatch{
			ID:               n.ID,
			Title:            n.Title,
			Created:          n.Created,
			Updated:          n.Updated,
			MatchedSegmentID: n.MatchedSegmentID,
		})
	}
	return &asterNoteLookupResponse{
		CacheControl: "no-store",
		Body:         NewPaginated(items, total, 1, limit),
	}, nil
}
