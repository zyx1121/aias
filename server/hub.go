package main

import (
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/url"
	"regexp"
)

// Hub filters are metadata only. Execution still requires a reviewed recipe.
var hubCategories = map[string]string{
	"all":   "",
	"chat":  "or:text-generation,image-text-to-text,conversational",
	"image": "or:text-to-image,image-to-image,unconditional-image-generation",
	"audio": "or:text-to-audio,text-to-speech,automatic-speech-recognition,audio-to-audio,audio-classification,audio-text-to-text,voice-activity-detection",
}

var hubNextLink = regexp.MustCompile(`<([^>]+)>;\s*rel="?next"?`)

func (a *App) hub(w http.ResponseWriter, r *http.Request) {
	q, cursor, category := r.URL.Query().Get("q"), r.URL.Query().Get("cursor"), r.URL.Query().Get("category")
	if category == "" {
		category = "all"
	}
	filter, ok := hubCategories[category]
	scope := r.URL.Query().Get("scope")
	if !ok || len(q) > 160 || len(cursor) > 8192 || (scope != "" && scope != "all" && scope != "runtime") {
		apiError(w, 400, errors.New("invalid Hub category, search or cursor"))
		return
	}
	params := url.Values{"limit": {"24"}, "sort": {"downloads"}, "direction": {"-1"}, "full": {"true"}, "config": {"true"}}
	if scope == "runtime" {
		if nativeBackend() {
			if category == "image" || category == "audio" {
				jsonReply(w, 200, map[string]any{"models": []any{}, "next_cursor": ""})
				return
			}
			params.Set("author", "OpenVINO")
			filter = "" // Many preconverted repositories have no pipeline tag.
		} else {
			filter = map[string]string{
				"all":   "or:text-generation,conversational,automatic-speech-recognition,text-to-image,image-to-image",
				"chat":  "or:text-generation,conversational",
				"image": "or:text-to-image,image-to-image",
				"audio": "automatic-speech-recognition",
			}[category]
		}
	}
	if q != "" {
		params.Set("search", q)
	}
	if filter != "" {
		params.Set("filter", filter)
	}
	if cursor != "" {
		params.Set("cursor", cursor)
	}
	// Never accept a continuation URL from the browser or follow a Link target.
	req, _ := http.NewRequestWithContext(r.Context(), "GET", "https://huggingface.co/api/models?"+params.Encode(), nil)
	resp, err := a.client.Do(req)
	if err != nil {
		apiError(w, 502, errors.New("Hugging Face is temporarily unavailable"))
		return
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		apiError(w, 502, errors.New("Hugging Face rejected the search; please try again later"))
		return
	}
	var rows []map[string]any
	if json.NewDecoder(io.LimitReader(resp.Body, 2<<20)).Decode(&rows) != nil {
		apiError(w, 502, errors.New("invalid Hub response"))
		return
	}
	next := ""
	if match := hubNextLink.FindStringSubmatch(resp.Header.Get("Link")); len(match) > 1 {
		u, err := url.Parse(match[1])
		if err != nil || u.Scheme != "https" || u.Host != "huggingface.co" || u.User != nil || u.Path != "/api/models" {
			apiError(w, 502, errors.New("invalid Hub continuation"))
			return
		}
		next = u.Query().Get("cursor")
		if len(next) > 8192 || (next != "" && next == cursor) {
			apiError(w, 502, errors.New("invalid Hub cursor"))
			return
		}
	}
	models := make([]map[string]any, 0, len(rows))
	popularity := map[string]int64{}
	for _, row := range rows {
		id, _ := row["id"].(string)
		if id == "" {
			continue
		}
		if downloads, ok := row["downloads"].(float64); ok && downloads >= 0 && downloads <= 1e15 {
			popularity[id] = int64(downloads)
		}
		ids := []string{}
		for _, recipe := range a.manager.catalog.all() {
			if recipe.HFRepo == id {
				ids = append(ids, recipe.ID)
			}
		}
		var check *ScanResult
		if a.scanner != nil {
			check = a.scanner.result(id)
		}
		compatibility := ""
		if len(ids) == 0 {
			compatibility = hubCompatibilityCode(row, nativeBackend())
		}
		models = append(models, map[string]any{"compatibility_code": compatibility, "check": check, "id": id, "pipeline_tag": row["pipeline_tag"], "downloads": row["downloads"], "likes": row["likes"], "gated": row["gated"], "recipe_ids": ids, "source_url": "https://huggingface.co/" + id})
	}
	_ = a.manager.catalog.updateDownloads(popularity)
	jsonReply(w, 200, map[string]any{"models": models, "next_cursor": next})
}
