package main

import (
	"encoding/json"
	"io"
	"net/http"
	"net/url"
	"strings"
	"testing"
)

type hubTransport func(*http.Request) (*http.Response, error)

func (f hubTransport) RoundTrip(r *http.Request) (*http.Response, error) { return f(r) }

func TestHubPaginationPreservesFiltersAndRecipeBoundary(t *testing.T) {
	a := testApp(t)
	calls := 0
	a.client = &http.Client{Transport: hubTransport(func(r *http.Request) (*http.Response, error) {
		calls++
		if r.URL.Scheme != "https" || r.URL.Host != "huggingface.co" || r.URL.Path != "/api/models" {
			t.Fatalf("unexpected upstream: %s", r.URL)
		}
		params := r.URL.Query()
		if params.Get("search") != "Qwen & small" || params.Get("filter") != hubCategories["chat"] || params.Get("limit") != "24" {
			t.Fatalf("lost query or category: %v", params)
		}
		headers := make(http.Header)
		body := `[{"id":"Qwen/Qwen3-0.6B","pipeline_tag":"text-generation"}]`
		if calls == 1 {
			headers.Set("Link", `<https://huggingface.co/api/models?cursor=a%2Bb%2Fc%3D>; rel="next"`)
		} else {
			if params.Get("cursor") != "a+b/c=" {
				t.Fatalf("cursor was not round-tripped: %q", params.Get("cursor"))
			}
			body = `[{"id":"example/unreviewed","pipeline_tag":"text-generation"}]`
		}
		return &http.Response{StatusCode: 200, Header: headers, Body: io.NopCloser(strings.NewReader(body))}, nil
	})}
	path := "/api/v1/hub?category=chat&q=" + url.QueryEscape("Qwen & small")
	for page := 0; page < 2; page++ {
		w := request(a, "GET", path, "localhost", "session", "")
		if w.Code != 200 {
			t.Fatal(w.Code, w.Body.String())
		}
		var result struct {
			Models []struct {
				Recipes []string `json:"recipe_ids"`
			} `json:"models"`
			Next string `json:"next_cursor"`
		}
		if err := json.Unmarshal(w.Body.Bytes(), &result); err != nil || len(result.Models) != 1 {
			t.Fatal("invalid page", w.Body.String())
		}
		if page == 0 {
			if result.Next != "a+b/c=" || len(result.Models[0].Recipes) != 1 || result.Models[0].Recipes[0] != "qwen3" {
				t.Fatal("missing continuation or reviewed recipe", w.Body.String())
			}
			path += "&cursor=" + url.QueryEscape(result.Next)
		} else if result.Next != "" || len(result.Models[0].Recipes) != 0 {
			t.Fatal("terminal page or recipe boundary is incorrect", w.Body.String())
		}
	}
}

func TestHubRejectsInvalidInputsBeforeNetwork(t *testing.T) {
	a := testApp(t)
	for _, query := range []string{"category=unknown", "scope=unknown", "q=" + strings.Repeat("x", 161), "cursor=" + strings.Repeat("x", 8193)} {
		if w := request(a, "GET", "/api/v1/hub?"+query, "localhost", "session", ""); w.Code != 400 {
			t.Fatal("invalid input accepted", w.Code)
		}
	}
}

func TestHubCandidateScopeAndFullBrowsing(t *testing.T) {
	for _, tc := range []struct{ query, filter string }{
		{"scope=runtime&category=audio", "automatic-speech-recognition"},
		{"scope=runtime&category=image", "or:text-to-image,image-to-image"},
		{"scope=runtime&category=all", "or:text-generation,conversational,automatic-speech-recognition,text-to-image,image-to-image"},
		{"scope=all&category=all", ""},
	} {
		a := testApp(t)
		a.client = &http.Client{Transport: hubTransport(func(r *http.Request) (*http.Response, error) {
			if r.URL.Query().Get("filter") != tc.filter {
				t.Fatal(r.URL)
			}
			return &http.Response{StatusCode: 200, Body: io.NopCloser(strings.NewReader(`[]`))}, nil
		})}
		if w := request(a, "GET", "/api/v1/hub?"+tc.query, "localhost", "session", ""); w.Code != 200 {
			t.Fatal(w.Code)
		}
	}
}

func TestHubUpstreamFailuresAndUnsafeContinuation(t *testing.T) {
	for _, tc := range []struct {
		name, body, link string
		status           int
	}{
		{"malformed", `{`, "", 200},
		{"rate-limit", `[]`, "", 429},
		{"foreign-link", `[]`, `<http://127.0.0.1/private?cursor=x>; rel="next"`, 200},
		{"loop", `[]`, `<https://huggingface.co/api/models?cursor=same>; rel="next"`, 200},
	} {
		t.Run(tc.name, func(t *testing.T) {
			a := testApp(t)
			calls := 0
			a.client = &http.Client{Transport: hubTransport(func(r *http.Request) (*http.Response, error) {
				calls++
				header := make(http.Header)
				header.Set("Link", tc.link)
				return &http.Response{StatusCode: tc.status, Header: header, Body: io.NopCloser(strings.NewReader(tc.body))}, nil
			})}
			w := request(a, "GET", "/api/v1/hub?cursor=same", "localhost", "session", "")
			if w.Code != 502 || calls != 1 {
				t.Fatal("upstream failure not bounded", w.Code, calls)
			}
		})
	}
}
