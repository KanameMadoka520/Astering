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

package tcyai

import (
	"context"
	"sync"
	"time"

	"github.com/KanameMadoka520/Astering/pkg/models"
	"github.com/KanameMadoka520/Astering/pkg/modules/tcylocale"
)

// Register before checking durable authorization. A concurrent revocation either
// cancels this exact request, or commits first and fails the admission check.
type sharedRequest struct {
	grant  models.AIConnectionShare
	cancel context.CancelFunc
}

var sharedRequests = struct {
	sync.Mutex
	active map[*sharedRequest]struct{}
}{active: make(map[*sharedRequest]struct{})}

func cancelSharedRequests(matches func(models.AIConnectionShare) bool) {
	sharedRequests.Lock()
	defer sharedRequests.Unlock()
	for request := range sharedRequests.active {
		if matches(request.grant) {
			request.cancel()
		}
	}
}

func (c Connection) currentGrant(ctx context.Context) bool {
	ref := c.share
	if !ref.grant.ActiveAt(time.Now()) || accountDeleted(ref.grant.OwnerID) || accountDeleted(ref.grant.RecipientID) {
		return false
	}
	check, cancel := context.WithTimeout(ctx, 2*time.Second)
	defer cancel()
	grants, _, err := receivedGrants(check, ref.grant.RecipientID, ref.grant.ID)
	if err != nil || len(grants) != 1 || grants[0].SourceID != ref.grant.SourceID || grants[0].OwnerID != ref.grant.OwnerID {
		return false
	}
	owner, err := read(ref.grant.OwnerID)
	if err != nil || owner.sources[ref.connection] != ref.grant.SourceID {
		return false
	}
	current, ok := owner.ownedShareSource(ref.connection)
	return ok && current.APIKey == c.APIKey && check.Err() == nil
}

func (c Connection) authorizeRequest(ctx context.Context) (context.Context, func(), error) {
	if c.share == nil {
		return ctx, func() {}, nil
	}
	grant := c.share.grant
	var run context.Context
	var cancel context.CancelFunc
	if grant.ExpiresAt != nil {
		run, cancel = context.WithDeadline(ctx, *grant.ExpiresAt)
	} else {
		run, cancel = context.WithCancel(ctx)
	}
	request := &sharedRequest{
		grant:  grant,
		cancel: cancel,
	}
	sharedRequests.Lock()
	sharedRequests.active[request] = struct{}{}
	sharedRequests.Unlock()
	release := func() {
		cancel()
		sharedRequests.Lock()
		delete(sharedRequests.active, request)
		sharedRequests.Unlock()
	}
	if !c.currentGrant(run) || run.Err() != nil {
		release()
		return ctx, nil, tcylocale.Error("sharedConnectionUnavailable")
	}
	// A CLI suspension or removal cannot signal this process directly.
	go func() {
		ticker := time.NewTicker(5 * time.Second)
		defer ticker.Stop()
		for {
			select {
			case <-run.Done():
				return
			case <-ticker.C:
				if !c.currentGrant(run) {
					cancel()
					return
				}
			}
		}
	}()
	return run, release, nil
}
