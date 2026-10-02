package main

import (
	"context"
	"encoding/json"
	"errors"
	"strings"
)

// Metadata compatibility includes artifacts the runtime needs for its API.
// Loading a causal LM alone does not establish that chat requests will work.
func (a *App) validateRepositoryFiles(ctx context.Context, meta hubDetails, r Recipe, intel bool) error {
	files := map[string]int64{}
	for _, file := range meta.Siblings {
		files[file.Name] = file.Size
	}
	base := "https://huggingface.co/" + meta.ID + "/resolve/" + meta.SHA + "/"
	if !intel {
		if files["model.safetensors.index.json"] > 0 {
			var index struct {
				Weights map[string]string `json:"weight_map"`
			}
			if err := a.hubJSON(ctx, base+"model.safetensors.index.json", &index); err != nil {
				return err
			}
			if len(index.Weights) == 0 {
				return errors.New("The safetensors shard index is empty.")
			}
			for _, file := range index.Weights {
				if strings.Contains(file, "/") || !strings.HasSuffix(file, ".safetensors") || files[file] <= 0 {
					return errors.New("The safetensors checkpoint is missing a required shard.")
				}
			}
		} else if files["model.safetensors"] <= 0 {
			return errors.New("A complete model.safetensors checkpoint or shard index is required.")
		}
	}
	if !hasCapability(r, "chat") {
		return nil
	}
	var tokenizer struct {
		Template json.RawMessage `json:"chat_template"`
		AutoMap  map[string]any  `json:"auto_map"`
	}
	if err := a.hubJSON(ctx, base+"tokenizer_config.json", &tokenizer); err != nil {
		return err
	}
	if len(tokenizer.AutoMap) > 0 {
		return errors.New("The tokenizer requires repository code; no reviewed runtime is available.")
	}
	if !intel && files["tokenizer.json"] <= 0 && files["tokenizer.model"] <= 0 {
		return errors.New("The chat tokenizer files are incomplete.")
	}
	if files["chat_template.jinja"] > 0 {
		return nil
	}
	var template string
	if json.Unmarshal(tokenizer.Template, &template) == nil && strings.TrimSpace(template) != "" {
		return nil
	}
	var templates []struct {
		Name     string `json:"name"`
		Template string `json:"template"`
	}
	if json.Unmarshal(tokenizer.Template, &templates) == nil {
		for _, value := range templates {
			if value.Name == "default" && strings.TrimSpace(value.Template) != "" {
				return nil
			}
		}
	}
	return errors.New("This model has no default chat template. A text completion model is not yet a chat recipe.")
}
