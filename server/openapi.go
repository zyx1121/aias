package main

import "net/http"

func (a *App) openAPI(w http.ResponseWriter) {
	object := func(properties map[string]any, required ...string) map[string]any {
		return map[string]any{"type": "object", "properties": properties, "required": required}
	}
	str := map[string]any{"type": "string"}
	model := map[string]any{"type": "string", "description": "A running deployment alias. Optional on its model-specific hostname."}
	jsonBody := func(schema any) map[string]any {
		return map[string]any{"required": true, "content": map[string]any{"application/json": map[string]any{"schema": schema}}}
	}
	operation := func(summary string, body any, asynchronous bool) map[string]any {
		code := "200"
		if asynchronous {
			code = "202"
		}
		out := map[string]any{"summary": summary, "responses": map[string]any{code: map[string]string{"description": "Successful response"}, "401": map[string]string{"description": "Supply a Bearer API key"}, "409": map[string]string{"description": "Model unavailable, busy, or insufficient resources"}}}
		if body != nil {
			out["requestBody"] = body
		}
		return out
	}
	paths := map[string]any{
		"/v1/models":               map[string]any{"get": operation("List ready deployments on this endpoint", nil, false)},
		"/v1/chat/completions":     map[string]any{"post": operation("Chat completion, optionally streamed as server-sent events", jsonBody(object(map[string]any{"model": model, "messages": map[string]any{"type": "array", "minItems": 1, "maxItems": 100, "items": object(map[string]any{"role": map[string]any{"enum": []string{"system", "user", "assistant"}}, "content": map[string]any{"description": "Text, or OpenAI text/image_url parts with one uploaded PNG/JPEG data URL"}}, "role", "content")}, "stream": map[string]any{"type": "boolean"}, "max_tokens": map[string]any{"type": "integer", "minimum": 1, "description": "At most half the recipe context"}}, "messages")), false)},
		"/v1/images/generations":   map[string]any{"post": operation("Generate one PNG, returned as data[0].b64_json", jsonBody(object(map[string]any{"model": model, "prompt": str, "n": map[string]any{"enum": []int{1}}, "response_format": map[string]any{"enum": []string{"b64_json"}}, "size": map[string]any{"type": "string", "description": "WIDTHxHEIGHT, each dimension 256, 384 or 512; use instead of width/height"}, "width": map[string]any{"enum": []int{256, 384, 512}}, "height": map[string]any{"enum": []int{256, 384, 512}}, "steps": map[string]any{"type": "integer", "minimum": 1, "maximum": 50, "description": "Defaults to 4 for Turbo, 25 for other pipelines"}, "guidance_scale": map[string]any{"type": "number", "minimum": 0, "maximum": 15}, "seed": map[string]any{"type": "integer", "minimum": 0, "maximum": 2147483647}, "image": map[string]any{"type": "string", "description": "Optional reference image data URL"}}, "prompt")), false)},
		"/v1/audio/generations":    map[string]any{"post": operation("Generate music or sound effects as an asynchronous job", jsonBody(object(map[string]any{"model": model, "prompt": str, "duration_s": map[string]any{"type": "number", "minimum": 0.5, "maximum": 30}, "seed": map[string]any{"type": "integer"}}, "prompt")), true)},
		"/v1/audio/transcriptions": map[string]any{"post": operation("Transcribe an audio upload, or request standalone diarization", map[string]any{"required": true, "content": map[string]any{"multipart/form-data": map[string]any{"schema": object(map[string]any{"model": model, "file": map[string]any{"type": "string", "format": "binary", "description": "At most 64 MiB and two hours"}, "language": str, "traditional": map[string]any{"type": "boolean", "default": true}, "operation": map[string]any{"enum": []string{"transcription", "diarization"}}}, "file")}}}, false)},
		"/v1/jobs/{id}":            map[string]any{"parameters": []any{map[string]any{"name": "id", "in": "path", "required": true, "schema": str}}, "get": operation("Read job progress and output metadata", nil, false)},
		"/v1/files/{name}":         map[string]any{"parameters": []any{map[string]any{"name": "name", "in": "path", "required": true, "schema": str}}, "get": operation("Download generated output, retained for up to 24 hours and 1 GiB total", nil, false)},
	}
	jsonReply(w, 200, map[string]any{"openapi": "3.1.0", "info": map[string]string{"title": "AIAS inference API", "version": version, "description": "A bounded OpenAI-compatible subset. Management APIs use /api/v1 and require a signed-in administrator session."}, "servers": []map[string]string{{"url": "/"}}, "security": []any{map[string]any{"bearerAuth": []string{}}}, "components": map[string]any{"securitySchemes": map[string]any{"bearerAuth": map[string]string{"type": "http", "scheme": "bearer"}}}, "paths": paths})
}
