package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"
)

type ScanResult struct {
	State    string    `json:"state"`
	Reason   string    `json:"reason,omitempty"`
	RecipeID string    `json:"recipe_id,omitempty"`
	Revision string    `json:"revision,omitempty"`
	Checked  time.Time `json:"checked_at"`
}
type scanFeed struct {
	Search string `json:"search,omitempty"`
	Filter string `json:"filter,omitempty"`
	Author string `json:"author,omitempty"`
	Cursor string `json:"cursor,omitempty"`
	Done   bool   `json:"done"`
}
type ScanSummary struct {
	State       string    `json:"state"`
	Limit       int       `json:"limit"`
	Processed   int       `json:"processed"`
	Checked     int       `json:"checked"`
	Compatible  int       `json:"compatible"`
	Unsupported int       `json:"unsupported"`
	Retry       int       `json:"retry"`
	Current     string    `json:"current,omitempty"`
	Detail      string    `json:"detail,omitempty"`
	Updated     time.Time `json:"updated_at"`
}
type scanState struct {
	ScanSummary
	Backend string                `json:"backend"`
	Results map[string]ScanResult `json:"results"`
	Feeds   []scanFeed            `json:"feeds"`
	Feed    int                   `json:"feed"`
	Queue   []string              `json:"queue"`
	Seen    map[string]bool       `json:"seen"`
}
type CatalogScanner struct {
	mu          sync.Mutex
	state       scanState
	path        string
	app         *App
	intel       bool
	root        context.Context
	cancel      context.CancelFunc
	manualPause bool
	done        chan struct{}
}

func scanFeeds(intel bool) []scanFeed {
	if intel {
		return []scanFeed{{Author: "OpenVINO"}}
	}
	feeds := []scanFeed{}
	for _, author := range officialPublishers {
		feeds = append(feeds, scanFeed{Author: author})
	}
	feeds = append(feeds, scanFeed{Filter: "text-generation"}, scanFeed{Filter: "text-to-image"}, scanFeed{Filter: "automatic-speech-recognition"})
	// Small checkpoints and their fine-tunes are useful on consumer hardware.
	// Every result still goes through the same immutable artifact validation.
	for _, q := range []string{"0.5B", "0.6B", "1.5B", "1.7B", "3B", "4B", "SmolLM2", "Llama-3.2-1B", "Llama-3.2-3B", "Phi-3-mini", "7B-AWQ", "7B-GPTQ"} {
		feeds = append(feeds, scanFeed{Search: q, Filter: "text-generation"})
	}
	return feeds
}

// Only metadata is downloaded. This worker never installs or starts models.
func newCatalogScanner(ctx context.Context, a *App, intel bool) (*CatalogScanner, error) {
	s := &CatalogScanner{app: a, intel: intel, root: ctx, path: filepath.Join(a.manager.stateDir, "catalog-scan.json")}
	backend := "nvidia"
	if intel {
		backend = "openvino"
	}
	s.state = scanState{ScanSummary: ScanSummary{State: "idle"}, Backend: backend, Results: map[string]ScanResult{}, Seen: map[string]bool{}, Feeds: scanFeeds(intel)}
	data, err := os.ReadFile(s.path)
	if err == nil {
		if len(data) > 32<<20 {
			return nil, errors.New("catalog scan state is too large")
		}
		if err = json.Unmarshal(data, &s.state); err != nil {
			return nil, err
		}
		if s.state.Backend != backend || s.state.Results == nil || s.state.Seen == nil || len(s.state.Feeds) == 0 || len(s.state.Feeds) > 30 || s.state.Feed < 0 || s.state.Feed >= len(s.state.Feeds) || len(s.state.Queue) > 100 {
			return nil, errors.New("invalid catalog scan state")
		}
	} else if !os.IsNotExist(err) {
		return nil, err
	}
	if !intel && (s.state.State == "idle" || s.state.State == "completed") {
		// Add official feeds to saved scans without losing existing cursors.
		var priority []scanFeed
		for _, author := range officialPublishers {
			found := false
			for _, feed := range s.state.Feeds {
				found = found || feed.Author == author
			}
			if !found && len(priority)+len(s.state.Feeds) < 30 {
				priority = append(priority, scanFeed{Author: author})
			}
		}
		if len(priority) > 0 {
			s.state.Feeds = append(priority, s.state.Feeds...)
			s.state.Feed = 0
		}
	}
	return s, nil
}
func (s *CatalogScanner) summaryLocked() ScanSummary {
	summary := s.state.ScanSummary
	summary.Checked, summary.Compatible, summary.Unsupported, summary.Retry = 0, 0, 0, 0
	for _, result := range s.state.Results {
		summary.Checked++
		switch result.State {
		case "compatible":
			summary.Compatible++
		case "unsupported":
			summary.Unsupported++
		default:
			summary.Retry++
		}
	}
	return summary
}
func (s *CatalogScanner) summary() ScanSummary {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.summaryLocked()
}
func (s *CatalogScanner) result(repo string) *ScanResult {
	s.mu.Lock()
	defer s.mu.Unlock()
	if r, ok := s.state.Results[repo]; ok {
		return &r
	}
	return nil
}
func (s *CatalogScanner) saveLocked() error {
	s.state.Updated = time.Now().UTC()
	data, err := json.MarshalIndent(s.state, "", "  ")
	if err != nil {
		return err
	}
	if err = os.WriteFile(s.path+".tmp", data, 0600); err != nil {
		return err
	}
	return os.Rename(s.path+".tmp", s.path)
}
func (s *CatalogScanner) start(limit int) error {
	if limit < 1 || limit > 5000 {
		return errors.New("scan limit must be between 1 and 5000")
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.cancel != nil {
		return nil
	}
	if s.state.State == "completed" || s.state.State == "idle" {
		s.state.Processed = 0
		s.state.Seen = map[string]bool{}
		s.state.Limit = limit
		exhausted := len(s.state.Queue) == 0
		for _, f := range s.state.Feeds {
			exhausted = exhausted && f.Done
		}
		if exhausted {
			s.state.Feeds = scanFeeds(s.intel)
			s.state.Feed = 0
		}
	}
	if s.state.Limit < 1 {
		s.state.Limit = limit
	}
	s.state.State = "running"
	s.manualPause = false
	s.state.Detail = ""
	s.state.Current = ""
	if err := s.saveLocked(); err != nil {
		return err
	}
	ctx, cancel := context.WithCancel(s.root)
	s.cancel = cancel
	s.done = make(chan struct{})
	go s.run(ctx)
	return nil
}
func (s *CatalogScanner) pause() {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.cancel != nil {
		s.manualPause = true
		s.cancel()
	}
}
func (s *CatalogScanner) finish(state string, err error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	// Shutdown checkpoints resume automatically, while an explicit pause stays paused.
	if state == "paused" && s.root.Err() != nil && !s.manualPause {
		state = "running"
	}
	s.state.State = state
	s.state.Current = ""
	s.state.Detail = ""
	if err != nil {
		s.state.Detail = err.Error()
	}
	if err := s.saveLocked(); err != nil {
		s.state.State = "error"
		s.state.Detail = err.Error()
	}
	s.cancel = nil
	close(s.done)
}
func (s *CatalogScanner) run(ctx context.Context) {
	for {
		if ctx.Err() != nil {
			s.finish("paused", nil)
			return
		}
		s.mu.Lock()
		if s.state.Processed >= s.state.Limit || len(s.state.Results) >= 20000 {
			s.mu.Unlock()
			s.finish("completed", nil)
			return
		}
		if len(s.state.Queue) == 0 {
			index := -1
			for i := 0; i < len(s.state.Feeds); i++ {
				candidate := (s.state.Feed + i) % len(s.state.Feeds)
				if !s.state.Feeds[candidate].Done {
					index = candidate
					break
				}
			}
			if index < 0 {
				s.mu.Unlock()
				s.finish("completed", nil)
				return
			}
			feed := s.state.Feeds[index]
			s.mu.Unlock()
			ids, next, err := s.page(ctx, feed)
			if err != nil {
				if ctx.Err() != nil {
					s.finish("paused", nil)
				} else {
					s.finish("error", err)
				}
				return
			}
			s.mu.Lock()
			s.state.Queue = ids
			s.state.Feeds[index].Cursor = next
			s.state.Feeds[index].Done = next == ""
			s.state.Feed = (index + 1) % len(s.state.Feeds)
			err = s.saveLocked()
			s.mu.Unlock()
			if err != nil {
				s.finish("error", err)
				return
			}
			continue
		}
		repo := s.state.Queue[0]
		previous, exists := s.state.Results[repo]
		if s.state.Seen[repo] {
			s.state.Queue = s.state.Queue[1:]
			s.mu.Unlock()
			continue
		}
		cached := exists && (previous.State == "compatible" || time.Since(previous.Checked) < 7*24*time.Hour)
		if previous.State == "retry" {
			cached = exists && time.Since(previous.Checked) < 10*time.Minute
		}
		if cached {
			s.state.Queue = s.state.Queue[1:]
			s.state.Seen[repo] = true
			s.state.Processed++
			err := s.saveLocked()
			s.mu.Unlock()
			if err != nil {
				s.finish("error", err)
				return
			}
			continue
		}
		batch := []string{repo}
		for _, candidate := range s.state.Queue[1:] {
			if len(batch) == 3 || s.state.Processed+len(batch) >= s.state.Limit {
				break
			}
			if s.state.Seen[candidate] {
				break
			}
			if _, cached := s.state.Results[candidate]; cached {
				break
			}
			duplicate := false
			for _, queued := range batch {
				duplicate = duplicate || queued == candidate
			}
			if duplicate {
				break
			}
			batch = append(batch, candidate)
		}
		s.state.Current = repo
		s.state.Detail = ""
		s.mu.Unlock()
		if err := s.processBatch(ctx, batch); err != nil {
			s.finish("error", err)
			return
		}

	}
}
func (s *CatalogScanner) processBatch(ctx context.Context, repos []string) error {
	type completed struct {
		repo   string
		recipe Recipe
		err    error
	}
	results := make(chan completed, len(repos))
	for _, repo := range repos {
		go func() {
			var recipe Recipe
			err := s.retry(ctx, func() error { var err error; recipe, err = s.app.resolveRepository(ctx, repo, s.intel); return err })
			results <- completed{repo, recipe, err}
		}()
	}
	var saveErr error
	for range repos {
		value := <-results
		if ctx.Err() != nil {
			continue
		}
		var pathErr *os.PathError
		if errors.As(value.err, &pathErr) {
			saveErr = value.err
			continue
		}
		result := ScanResult{State: "compatible", RecipeID: value.recipe.ID, Revision: value.recipe.Revision, Checked: time.Now().UTC()}
		if value.err != nil {
			result.State = "unsupported"
			result.Reason = value.err.Error()
			var fetch *hubFetchError
			if errors.As(value.err, &fetch) {
				result.State = "retry"
			}
		}
		s.mu.Lock()
		s.state.Results[value.repo] = result
		s.state.Seen[value.repo] = true
		s.state.Processed++
		for i, repo := range s.state.Queue {
			if repo == value.repo {
				s.state.Queue = append(s.state.Queue[:i], s.state.Queue[i+1:]...)
				break
			}
		}
		if err := s.saveLocked(); err != nil {
			saveErr = err
		}
		s.mu.Unlock()
	}
	return saveErr
}

func (s *CatalogScanner) retry(ctx context.Context, work func() error) error {
	var err error
	for attempt := 0; attempt < 3; attempt++ {
		if ctx.Err() != nil {
			return ctx.Err()
		}
		err = work()
		if ctx.Err() != nil {
			return ctx.Err()
		}
		var fetch *hubFetchError
		if !errors.As(err, &fetch) || attempt == 2 {
			return err
		}
		s.mu.Lock()
		s.state.Detail = fetch.Error()
		s.mu.Unlock()
		if !scanWait(ctx, fetch.retry) {
			return ctx.Err()
		}
	}
	return err
}
func scanWait(ctx context.Context, d time.Duration) bool {
	timer := time.NewTimer(d)
	defer timer.Stop()
	select {
	case <-ctx.Done():
		return false
	case <-timer.C:
		return true
	}
}
func (s *CatalogScanner) page(ctx context.Context, feed scanFeed) ([]string, string, error) {
	params := url.Values{"limit": {"50"}, "sort": {"downloads"}, "direction": {"-1"}, "full": {"true"}}
	if feed.Filter != "" {
		params.Set("pipeline_tag", feed.Filter)
		library := "transformers"
		if feed.Filter == "text-to-image" {
			library = "diffusers"
		}
		params.Set("filter", library)
	}
	if feed.Search != "" {
		params.Set("search", feed.Search)
	}
	if feed.Author != "" {
		params.Set("author", feed.Author)
	}
	if feed.Cursor != "" {
		params.Set("cursor", feed.Cursor)
	}
	var rows []struct {
		Downloads int64  `json:"downloads"`
		ID        string `json:"id"`
		Library   string `json:"library_name"`
		Pipeline  string `json:"pipeline_tag"`
		Config    struct {
			Architectures []string `json:"architectures"`
		} `json:"config"`
		Siblings []struct {
			Name string `json:"rfilename"`
		} `json:"siblings"`
	}
	next := ""
	err := s.retry(ctx, func() error {
		req, _ := http.NewRequestWithContext(ctx, "GET", "https://huggingface.co/api/models?"+params.Encode(), nil)
		resp, err := s.app.client.Do(req)
		if err != nil {
			return &hubFetchError{"Hugging Face search is temporarily unavailable", 10 * time.Second}
		}
		defer resp.Body.Close()
		if resp.StatusCode == 429 {
			return &hubFetchError{"Hugging Face search rate limit reached", hubRetryDelay(resp.Header)}
		}
		if resp.StatusCode != 200 {
			return &hubFetchError{fmt.Sprintf("Hugging Face search returned %d", resp.StatusCode), 10 * time.Second}
		}
		if err = json.NewDecoder(io.LimitReader(resp.Body, 2<<20)).Decode(&rows); err != nil {
			return err
		}
		if match := hubNextLink.FindStringSubmatch(resp.Header.Get("Link")); len(match) > 1 {
			u, err := url.Parse(match[1])
			if err != nil || u.Scheme != "https" || u.Host != "huggingface.co" || u.User != nil || u.Path != "/api/models" {
				return errors.New("invalid Hub continuation")
			}
			next = u.Query().Get("cursor")
			if len(next) > 8192 || next == feed.Cursor {
				return errors.New("invalid Hub cursor")
			}
		}
		return nil
	})
	ids := []string{}
	popularity := map[string]int64{}
	for _, row := range rows {
		if !repoPattern.MatchString(row.ID) {
			continue
		}
		popularity[row.ID] = row.Downloads
		if !s.intel {
			if row.Library == "mlx" || row.Library == "peft" || row.Library == "gguf" {
				continue
			}
			if feed.Filter == "text-generation" && row.Pipeline != "" && row.Pipeline != "text-generation" && row.Pipeline != "conversational" {
				continue
			}
			if feed.Filter == "text-generation" && len(row.Config.Architectures) > 0 && !chatArchitectures[row.Config.Architectures[0]] {
				continue
			}
			complete := len(row.Siblings) == 0
			for _, f := range row.Siblings {
				complete = complete || f.Name == "model.safetensors" || f.Name == "model.safetensors.index.json" || f.Name == "model_index.json"
			}
			if !complete {
				continue
			}
		}
		ids = append(ids, row.ID)
	}
	_ = s.app.manager.catalog.updateDownloads(popularity)
	return ids, next, err
}

// Hugging Face has separate API and resolver quotas. The batch client stays
// below the anonymous API budget and does not throttle interactive requests.
type scanTransport struct {
	base        http.RoundTripper
	mu          sync.Mutex
	apiNext     time.Time
	resolveNext time.Time
}

func (t *scanTransport) RoundTrip(r *http.Request) (*http.Response, error) {
	t.mu.Lock()
	next, spacing := &t.resolveNext, 150*time.Millisecond
	if strings.HasPrefix(r.URL.Path, "/api/") {
		next, spacing = &t.apiNext, 750*time.Millisecond
	}
	when := maxTime(time.Now(), *next)
	*next = when.Add(spacing)
	t.mu.Unlock()
	if !scanWait(r.Context(), time.Until(when)) {
		return nil, r.Context().Err()
	}
	return t.base.RoundTrip(r)
}
func maxTime(a, b time.Time) time.Time {
	if a.After(b) {
		return a
	}
	return b
}

func (a *App) scanAPI(w http.ResponseWriter, r *http.Request) {
	if a.scanner == nil {
		apiError(w, 503, errors.New("catalog scanner is not available"))
		return
	}
	switch r.Method {
	case "GET":
		jsonReply(w, 200, a.scanner.summary())
	case "POST":
		var body struct {
			Limit int `json:"limit"`
		}
		if readJSON(w, r, &body) != nil {
			apiError(w, 400, errors.New("invalid scan request"))
			return
		}
		if body.Limit == 0 {
			body.Limit = 1500
		}
		if err := a.scanner.start(body.Limit); err != nil {
			apiError(w, 400, err)
			return
		}
		jsonReply(w, 202, a.scanner.summary())
	case "DELETE":
		a.scanner.pause()
		jsonReply(w, 202, a.scanner.summary())
	default:
		apiError(w, 405, errors.New("method not allowed"))
	}
}

// Offline catalog generation uses the exact same resolver and durable queue.
// It is useful for release catalogs and nodes awaiting a signed binary upgrade.
func scanOffline(ctx context.Context) error {
	dir := env("AIAS_STATE", "/state")
	if err := os.MkdirAll(dir, 0700); err != nil {
		return err
	}
	intel := os.Getenv("AIAS_SCAN_BACKEND") == "openvino"
	catalog, err := newCatalog(dir, intel)
	if err != nil {
		return err
	}
	app := &App{manager: &Manager{catalog: catalog, stateDir: dir}, client: &http.Client{Timeout: 30 * time.Second, Transport: &scanTransport{base: http.DefaultTransport}}}
	scanner, err := newCatalogScanner(ctx, app, intel)
	if err != nil {
		return err
	}
	if err = scanner.start(1500); err != nil {
		return err
	}
	ticker := time.NewTicker(30 * time.Second)
	defer ticker.Stop()
	for {
		select {
		case <-ticker.C:
			json.NewEncoder(os.Stdout).Encode(scanner.summary())
		case <-scanner.done:
			summary := scanner.summary()
			json.NewEncoder(os.Stdout).Encode(summary)
			data, _ := json.MarshalIndent(summary, "", "  ")
			if err = os.WriteFile(filepath.Join(dir, "catalog-scan-summary.json"), data, 0600); err != nil {
				return err
			}
			if summary.State == "error" {
				return errors.New(summary.Detail)
			}
			return nil
		}
	}
}
