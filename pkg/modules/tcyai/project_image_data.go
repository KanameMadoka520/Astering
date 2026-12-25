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
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"image"
	"image/color"
	"image/draw"
	"image/jpeg"
	"io"
	"net"
	"net/http"
	"path"
	"slices"
	"strings"
	"time"

	"code.dny.dev/ssrf"
	"github.com/disintegration/imaging"

	"github.com/KanameMadoka520/Astering/pkg/files"
	"github.com/KanameMadoka520/Astering/pkg/modules/imageutils"
)

// ProjectImage lives only for the current tool step. No full-size image or
// network address is ever serialized into an agent state, action or receipt.
type ProjectImage struct {
	ID          string
	Kind        string
	Host        string
	Name        string
	MIME        string
	ContentID   string
	DriveID     int64
	Width       int
	Height      int
	Bytes       []byte `json:"-"`
	PreviewJPEG string `json:"-"`
}

func dropProjectImagePreview(op *Operation) {
	if !usesProjectImageSource(op.Tool) || op.After == "" {
		return
	}
	var fields map[string]json.RawMessage
	if json.Unmarshal([]byte(op.After), &fields) != nil {
		op.After = ""
		return
	}
	delete(fields, "preview_jpeg")
	encoded, err := json.Marshal(fields)
	if err != nil {
		op.After = ""
		return
	}
	op.After = string(encoded)
}

// The server may intentionally allow local LLMs. Image links from the web
// never inherit that exception, proxy credentials, cookies or redirects.
func projectImageClient() *http.Client {
	dialer := &net.Dialer{
		Timeout: 5 * time.Second,
		Control: ssrf.New(ssrf.WithPorts(443)).Safe,
	}
	return &http.Client{
		Transport: &http.Transport{
			DialContext:            dialer.DialContext,
			TLSHandshakeTimeout:    5 * time.Second,
			ResponseHeaderTimeout:  8 * time.Second,
			MaxResponseHeaderBytes: 32768,
			DisableCompression:     true,
			MaxIdleConns:           4,
			IdleConnTimeout:        30 * time.Second,
		},
		Timeout:       15 * time.Second,
		CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
	}
}

var imageLinkClient = projectImageClient()
var imageDownloads = make(chan struct{}, 3)

func downloadProjectImage(ctx context.Context, client *http.Client, source projectImageSource) ([]byte, error) {
	checked, ok := projectImageLink(source.address)
	if !ok || checked.ID != source.ID {
		return nil, ErrAttachmentInvalid
	}
	select {
	case imageDownloads <- struct{}{}:
		defer func() { <-imageDownloads }()
	case <-ctx.Done():
		return nil, ctx.Err()
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, checked.address, nil)
	if err != nil {
		return nil, ErrAttachmentInvalid
	}
	req.Header.Set("Accept", "image/png,image/webp,image/jpeg,image/gif")
	resp, err := client.Do(req) //nolint:gosec // Only approved public links, guarded at dial time.
	if err != nil {
		if ctx.Err() != nil {
			return nil, ctx.Err()
		}
		return nil, ToolFailure("IMAGE_UNAVAILABLE", "Could not fetch the public image. Try another direct image or attach it to the conversation.")
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK || resp.Header.Get("Content-Encoding") != "" {
		return nil, ToolFailure("IMAGE_UNAVAILABLE", "The image host did not return a direct image. Try another source or attach the image.")
	}
	if resp.ContentLength > MaxChatAttachmentBytes || resp.ContentLength > 0 && files.ExceedsUploadLimit(uint64(resp.ContentLength)) {
		return nil, ErrAttachmentInvalid
	}
	data, err := io.ReadAll(io.LimitReader(resp.Body, MaxChatAttachmentBytes+1))
	if err != nil || len(data) == 0 || len(data) > MaxChatAttachmentBytes || files.ExceedsUploadLimit(uint64(len(data))) {
		return nil, ErrAttachmentInvalid
	}
	return data, nil
}

func (img *ProjectImage) validate(ctx context.Context, expected string) error {
	if len(img.Bytes) == 0 || len(img.Bytes) > MaxChatAttachmentBytes || files.ExceedsUploadLimit(uint64(len(img.Bytes))) {
		return ErrAttachmentInvalid
	}
	img.ContentID = fmt.Sprintf("%x", sha256.Sum256(img.Bytes))
	if expected != "" && img.ContentID != expected {
		return ErrAttachmentMissing
	}
	img.MIME = http.DetectContentType(img.Bytes)
	if !isChatImage(img.MIME) {
		return ErrAttachmentInvalid
	}
	if img.Kind == "web" {
		suffix := "." + strings.TrimPrefix(img.MIME, "image/")
		if suffix == ".jpeg" {
			suffix = ".jpg"
		}
		img.Name = strings.TrimSuffix(img.Name, path.Ext(img.Name)) + suffix
	}
	return imageutils.Decode(ctx, imageutils.BytesOpener(img.Bytes), func(src image.Image, format string) error {
		if "image/"+format != img.MIME {
			return ErrAttachmentInvalid
		}
		img.Width = src.Bounds().Dx()
		img.Height = src.Bounds().Dy()
		if img.Width > 16384 || img.Height > 16384 {
			return ErrAttachmentInvalid
		}
		thumb := imaging.Fit(src, 360, 240, imaging.Box)
		dst := image.NewRGBA(thumb.Bounds())
		draw.Draw(dst, dst.Bounds(), image.NewUniform(color.White), image.Point{}, draw.Src)
		draw.Draw(dst, dst.Bounds(), thumb, image.Point{}, draw.Over)
		buf := new(bytes.Buffer)
		if err := jpeg.Encode(buf, dst, &jpeg.Options{Quality: 80}); err != nil {
			return err
		}
		img.PreviewJPEG = base64.StdEncoding.EncodeToString(buf.Bytes())
		return nil
	})
}

func LoadProjectImage(ctx context.Context, owner int64, id string) (*ProjectImage, error) {
	identity := ChatImagesFromContext(ctx)
	if id == "" || identity.OwnerID != owner || owner <= 0 || identity.ConversationID == "" {
		return nil, ToolFailure("FORBIDDEN", "Choose an image visible in this account's current conversation.")
	}
	c, _ := ctx.Value(projectImageCatalogKey{}).(*projectImageCatalog)
	var source projectImageSource
	if c != nil {
		if c.cached != nil && c.cached.ID == id {
			return c.cached, nil
		}
		if i, ok := c.index[id]; ok {
			source = c.sources[i]
		}
	}
	img := &ProjectImage{
		ID:      id,
		Kind:    source.Kind,
		Host:    source.Host,
		Name:    source.Name,
		DriveID: source.fileID,
	}
	var err error
	switch source.Kind {
	case "web":
		img.Bytes, err = downloadProjectImage(ctx, imageLinkClient, source)
	case "drive":
		img.Name, img.Bytes, err = loadDriveFileForChat(owner, source.fileID)
	default:
		if !slices.Contains(identity.AttachmentIDs, id) {
			return nil, ToolFailure("INVALID_ARGUMENTS", "Select a source_id returned by list_project_background_images; guessed links and file IDs are not allowed.")
		}
		var attachment ChatAttachment
		attachment, img.Bytes, err = DownloadChatAttachment(owner, identity.ConversationID, id)
		img.Name, img.DriveID, img.Kind = attachment.Name, attachment.DriveFileID, "attachment"
		source.contentID = id
	}
	if err != nil {
		return nil, err
	}
	if err = img.validate(ctx, source.contentID); err != nil {
		if ctx.Err() != nil {
			return nil, ctx.Err()
		}
		return nil, ToolFailure("INVALID_IMAGE", "Use a valid PNG, JPEG, GIF or WebP image within the upload and pixel limits.")
	}
	if c != nil {
		c.cached = img
	}
	return img, nil
}
