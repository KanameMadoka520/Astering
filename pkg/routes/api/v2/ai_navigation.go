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
	"encoding/base64"
	"errors"
	"net/http"
	"sync"
	"time"

	"github.com/KanameMadoka520/Astering/pkg/modules/tcyai"
	"github.com/danielgtaylor/huma/v2"
)

func init() { AddRouteRegistrar(RegisterNavigationRoutes) }

type navigationResponse[T any] struct {
	CacheControl string `header:"Cache-Control"`
	Body         T
}

type navigationTranscription struct {
	Text string `json:"text" doc:"Transient transcript. An empty result means no recognizable speech."`
}

type navigationSpeechInput struct {
	Body struct {
		Source string `json:"source" enum:"local,personal" doc:"Site worker or explicitly selected personal transcription connection. Never fails over between providers."`
		Audio  string `json:"audio" minLength:"1" maxLength:"640060" doc:"Base64 WAV. Mono PCM16 at 16 kHz, between 100 ms and 15 seconds."`
	}
}

type navigationIntentInput struct {
	Body struct {
		Method string `json:"method" enum:"local,assistant" doc:"Use the site matcher or send this command to the account's default assistant."`
		Text   string `json:"text" minLength:"1" maxLength:"240" doc:"One command. No page contents or conversation history."`
	}
}

func RegisterNavigationRoutes(api huma.API) {
	tags := []string{"navigation"}
	Register(api, huma.Operation{
		OperationID: "navigation-capabilities",
		Method:      http.MethodGet,
		Path:        "/ai/navigation",
		Tags:        tags,
		Summary:     "Check available navigation engines",
		Description: "Only returns capabilities for the current human session, never credentials, names or endpoints.",
	}, navigationCapabilities)
	Register(api, huma.Operation{
		OperationID:     "navigation-transcribe",
		Method:          http.MethodPost,
		Path:            "/ai/navigation/transcribe",
		Tags:            tags,
		Summary:         "Transcribe a short navigation command",
		Description:     "Human sessions only. Does not create recordings, notes or conversations. Uses exactly the requested engine.",
		DefaultStatus:   http.StatusOK,
		MaxBodyBytes:    644 * 1024,
		BodyReadTimeout: 30 * time.Second,
	}, navigationTranscribe)
	Register(api, huma.Operation{
		OperationID:     "navigation-interpret",
		Method:          http.MethodPost,
		Path:            "/ai/navigation/intent",
		Tags:            tags,
		Summary:         "Identify a destination in Astering",
		Description:     "Suggests a page for one human session. Does not read the user's content, run tools, write resources or return a URL.",
		DefaultStatus:   http.StatusOK,
		MaxBodyBytes:    4 * 1024,
		BodyReadTimeout: 10 * time.Second,
	}, navigationInterpret)
}

func navigationCapabilities(ctx context.Context, _ *struct{}) (*navigationResponse[tcyai.NavigationCapabilities], error) {
	uid, err := aiUser(ctx)
	if err != nil {
		return nil, err
	}
	return &navigationResponse[tcyai.NavigationCapabilities]{
		CacheControl: "no-store",
		Body:         tcyai.AvailableNavigation(ctx, uid),
	}, nil
}

// Independent of agent runs. A stalled provider cannot occupy every local
// recognition slot or block another person's chat, recording or automation.
type navigationWindow struct {
	start  time.Time
	calls  int
	active bool
}

type navigationCapacity struct {
	sync.Mutex
	users     map[int64]navigationWindow
	nextSweep time.Time
	local     int
	remote    int
}

var navigationSlots = navigationCapacity{users: make(map[int64]navigationWindow)}

func (slots *navigationCapacity) acquire(uid int64, local bool, now time.Time) (func(), bool) {
	slots.Lock()
	defer slots.Unlock()
	if !now.Before(slots.nextSweep) {
		for key, window := range slots.users {
			if !window.active && now.Sub(window.start) >= time.Minute {
				delete(slots.users, key)
			}
		}
		slots.nextSweep = now.Add(time.Minute)
	}
	window := slots.users[uid]
	if !window.active && now.Sub(window.start) >= time.Minute {
		window = navigationWindow{start: now}
	}
	if window.active || window.calls >= 60 || (local && slots.local >= 4) || (!local && slots.remote >= 12) {
		return nil, false
	}
	window.active = true
	window.calls++
	slots.users[uid] = window
	if local {
		slots.local++
	} else {
		slots.remote++
	}
	return func() {
		slots.Lock()
		defer slots.Unlock()
		window.active = false
		slots.users[uid] = window
		if local {
			slots.local--
		} else {
			slots.remote--
		}
	}, true
}

func runNavigation[T any](ctx context.Context, local bool, run func(context.Context, int64) (T, error)) (*navigationResponse[T], error) {
	uid, err := aiUser(ctx)
	if err != nil {
		return nil, err
	}
	release, ok := navigationSlots.acquire(uid, local, time.Now())
	if !ok {
		return nil, huma.Error429TooManyRequests("navigation_busy")
	}
	defer release()
	ctx, cancel := context.WithTimeout(ctx, 25*time.Second)
	defer cancel()
	ctx, err = aiRunAdmission(ctx, uid)
	if err != nil {
		return nil, err
	}
	job, finish, err := tcyai.RegisterAccountRun(ctx, uid)
	if err != nil {
		return nil, conversationError(ctx, err)
	}
	defer finish()
	result, err := run(job, uid)
	switch {
	case job.Err() != nil:
		return nil, huma.Error504GatewayTimeout("navigation_interrupted")
	case errors.Is(err, tcyai.ErrNavigationAudio), errors.Is(err, tcyai.ErrNavigationCommand):
		return nil, huma.Error400BadRequest("navigation_invalid_input")
	case errors.Is(err, tcyai.ErrNavigationProvider):
		return nil, huma.Error502BadGateway("navigation_provider_failed")
	case err != nil:
		return nil, huma.Error503ServiceUnavailable("navigation_unavailable")
	}
	return &navigationResponse[T]{
		CacheControl: "no-store",
		Body:         result,
	}, nil
}

func navigationTranscribe(ctx context.Context, in *navigationSpeechInput) (*navigationResponse[navigationTranscription], error) {
	return runNavigation(ctx, in.Body.Source == "local", func(job context.Context, uid int64) (navigationTranscription, error) {
		audio, err := base64.StdEncoding.Strict().DecodeString(in.Body.Audio)
		if err != nil {
			return navigationTranscription{}, tcyai.ErrNavigationAudio
		}
		text, err := tcyai.NavigationSpeech(job, uid, in.Body.Source, audio)
		return navigationTranscription{Text: text}, err
	})
}

func navigationInterpret(ctx context.Context, in *navigationIntentInput) (*navigationResponse[tcyai.NavigationResult], error) {
	return runNavigation(ctx, in.Body.Method == "local", func(job context.Context, uid int64) (tcyai.NavigationResult, error) {
		return tcyai.InterpretNavigation(job, uid, in.Body.Method, in.Body.Text)
	})
}
