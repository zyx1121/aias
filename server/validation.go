package main

import (
	"bytes"
	"encoding/base64"
	"errors"
	"image"
	_ "image/jpeg"
	_ "image/png"
	"math"
	"strings"
)

func validateChatOptions(body map[string]any, recipe Recipe) error {
	allowed := map[string]bool{"model": true, "messages": true, "stream": true, "max_tokens": true, "temperature": true, "top_p": true, "seed": true, "stop": true, "stream_options": true, "reasoning_effort": true}
	for key := range body {
		if !allowed[key] {
			return errors.New("unsupported chat parameter: " + key)
		}
	}
	if value, ok := body["reasoning_effort"]; ok && value != "none" && value != "low" && value != "medium" && value != "high" {
		return errors.New("reasoning_effort must be none, low, medium, or high")
	}
	if value, ok := body["stream"]; ok {
		if _, ok = value.(bool); !ok {
			return errors.New("stream must be a boolean")
		}
	}
	for _, rule := range []struct {
		key       string
		low, high float64
		integer   bool
	}{{"max_tokens", 1, float64(recipe.Context / 2), true}, {"temperature", 0, 2, false}, {"top_p", 0, 1, false}, {"seed", 0, 2147483647, true}} {
		if value, ok := body[rule.key]; ok {
			n, ok := value.(float64)
			if !ok || math.IsNaN(n) || math.IsInf(n, 0) || n < rule.low || n > rule.high || (rule.integer && math.Trunc(n) != n) {
				return errors.New("invalid or out-of-range " + rule.key)
			}
		}
	}
	return nil
}

func validateImageDataURL(value string) error {
	if !strings.HasPrefix(value, "data:image/png;base64,") && !strings.HasPrefix(value, "data:image/jpeg;base64,") {
		return errors.New("upload a PNG or JPEG; remote image URLs are not fetched")
	}
	_, encoded, _ := strings.Cut(value, ",")
	if len(encoded) > 7<<20 {
		return errors.New("image exceeds 5 MB")
	}
	data, err := base64.StdEncoding.DecodeString(encoded)
	if err != nil || len(data) > 5<<20 {
		return errors.New("invalid or oversized image")
	}
	config, _, err := image.DecodeConfig(bytes.NewReader(data))
	if err != nil || config.Width < 1 || config.Height < 1 || int64(config.Width)*int64(config.Height) > 16_000_000 {
		return errors.New("invalid image or more than 16 megapixels")
	}
	return nil
}
