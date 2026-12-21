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
	"errors"
	"net/http"

	"github.com/KanameMadoka520/Astering/pkg/db"
	"github.com/KanameMadoka520/Astering/pkg/models"
	"github.com/KanameMadoka520/Astering/pkg/modules/tcyai"
	"github.com/KanameMadoka520/Astering/pkg/user"
	"github.com/danielgtaylor/huma/v2"
)

func init() { AddRouteRegistrar(RegisterAIConnectionShareRoutes) }

type aiSharePage struct {
	CacheControl string `header:"Cache-Control"`
	Body         Paginated[models.AIShareTarget]
}

type aiShareResult struct {
	CacheControl string `header:"Cache-Control"`
	Body         struct {
		Added int `json:"added" required:"true" doc:"Number of newly authorized recipients."`
	}
}

func RegisterAIConnectionShareRoutes(api huma.API) {
	tags := []string{"tcymc-ai"}
	Register(api, huma.Operation{
		OperationID:   "ai-connection-share-choose",
		Method:        http.MethodPost,
		Path:          "/ai/settings/shared-choice",
		Tags:          tags,
		Summary:       "Use or clear one shared AI or speech default",
		Description:   "Changes a single personal default. Checks the previous assignment and the current grant. No credentials, editable connections or profiles are accepted.",
		DefaultStatus: http.StatusOK,
	}, aiShareChoose)
	Register(api, huma.Operation{
		OperationID: "ai-connection-share-targets",
		Method:      http.MethodGet,
		Path:        "/ai/connection-shares",
		Tags:        tags,
		Summary:     "Select recipients for an owned model or speech connection",
		Description: "Active deployment superadministrators only. Searches human accounts by username or display name and returns grants for this exact saved connection. Excludes contact details, account data and credentials.",
	}, aiShareTargets)
	Register(api, huma.Operation{
		OperationID: "ai-connection-share-grant",
		Method:      http.MethodPost,
		Path:        "/ai/connection-shares",
		Tags:        tags,
		Summary:     "Authorize selected people to use one saved connection",
		Description: "Active deployment superadministrators only. All selected users must still be eligible. No private settings, API keys, templates, tools or resource permissions are copied. This does not change anyone's defaults.",
	}, aiShareGrant)
	Register(api, huma.Operation{
		OperationID: "ai-connection-share-revoke",
		Method:      http.MethodDelete,
		Path:        "/ai/connection-shares/{id}",
		Tags:        tags,
		Summary:     "Revoke a single connection grant",
		Description: "Only the original, still authorized superadministrator can revoke this grant. A stale ID cannot remove a newer grant. Already sent data and completed results cannot be recalled.",
	}, aiShareRevoke)
}

func aiShareChoose(ctx context.Context, in *struct{ Body tcyai.SharedChoice }) (*aiSettingsResponse, error) {
	uid, err := aiUser(ctx)
	if err != nil {
		return nil, err
	}
	settings, err := tcyai.ChooseSharedConnection(ctx, uid, in.Body)
	if models.IsAccountAdminError(err) {
		return nil, translateDomainError(err)
	}
	if err != nil {
		return nil, aiError(ctx, err)
	}
	return &aiSettingsResponse{
		CacheControl: "no-store",
		Body:         settings,
	}, nil
}

func aiShareOperator(ctx context.Context) (*user.User, error) {
	actor, err := systemAccountHuman(ctx)
	if err != nil {
		return nil, err
	}
	gate := db.NewReadSession()
	defer gate.Close()
	db.SetSessionContext(ctx, gate)
	if _, err := models.RequireAccountSuperadmin(gate, actor); err != nil {
		return nil, accountManagementError(err)
	}
	return actor, nil
}

func aiShareError(err error) error {
	var denied models.ErrGenericForbidden
	if models.IsAccountAdminError(err) || errors.As(err, &denied) || user.IsErrUserDoesNotExist(err) {
		return translateDomainError(err)
	}
	return huma.Error503ServiceUnavailable("ai_sharing_unavailable")
}

func aiShareTargets(ctx context.Context, in *struct {
	ConnectionID string `query:"connection_id" required:"true" minLength:"1" maxLength:"80" doc:"Saved connection from this operator's own settings."`
	Version      string `query:"version" required:"true" minLength:"64" maxLength:"64" doc:"Expected saved connection version."`
	SharedOnly   bool   `query:"shared_only" doc:"Only return recipients with a grant, including expired and suspended users."`
	Q            string `query:"q" maxLength:"250" doc:"Username or display name. Email search is unavailable."`
	Page         int    `query:"page" default:"1" minimum:"1" maximum:"10000000" doc:"One-based page number."`
	PerPage      int    `query:"per_page" default:"25" minimum:"1" maximum:"100" doc:"Page size, capped at the service limit."`
}) (*aiSharePage, error) {
	actor, err := aiShareOperator(ctx)
	if err != nil {
		return nil, err
	}
	perPage := cappedAccountPageSize(in.PerPage)
	people, total, err := tcyai.ShareTargets(ctx, actor, in.ConnectionID, in.Version, in.Q, in.SharedOnly, in.Page, perPage)
	if err != nil {
		return nil, aiShareError(err)
	}
	return &aiSharePage{
		CacheControl: "no-store",
		Body:         NewPaginated(people, total, in.Page, perPage),
	}, nil
}

func aiShareGrant(ctx context.Context, in *struct{ Body tcyai.ShareRequest }) (*aiShareResult, error) {
	actor, err := aiShareOperator(ctx)
	if err != nil {
		return nil, err
	}
	if err := tcyai.ShareConnection(ctx, actor, in.Body); err != nil {
		return nil, aiShareError(err)
	}
	out := &aiShareResult{CacheControl: "no-store"}
	out.Body.Added = len(in.Body.Recipients)
	return out, nil
}

func aiShareRevoke(ctx context.Context, in *struct {
	ID string `path:"id" format:"uuid" doc:"Exact grant returned by the recipient picker."`
}) (*emptyBody, error) {
	actor, err := aiShareOperator(ctx)
	if err != nil {
		return nil, err
	}
	if err := tcyai.RevokeConnection(ctx, actor, in.ID); err != nil {
		return nil, aiShareError(err)
	}
	return &emptyBody{}, nil
}
