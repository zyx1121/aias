package main

import (
	"bytes"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
)

type rpcRequest struct {
	JSONRPC string          `json:"jsonrpc"`
	ID      json.RawMessage `json:"id"`
	Method  string          `json:"method"`
	Params  json.RawMessage `json:"params"`
}

func mcpTools() []map[string]any {
	object := func(properties map[string]any, required ...string) map[string]any {
		if required == nil {
			required = []string{}
		}
		return map[string]any{"type": "object", "properties": properties, "required": required, "additionalProperties": false}
	}
	str := map[string]string{"type": "string"}
	boolean := map[string]string{"type": "boolean"}
	definitions := []struct {
		name, description string
		schema            map[string]any
	}{
		{"status", "Running models, GPU budget and jobs.", object(map[string]any{})},
		{"model_list", "Reviewed model recipes and installed deployments.", object(map[string]any{})},
		{"hardware", "Windows inventory and live runtime resource limits.", object(map[string]any{})},
		{"model_pull", "Install a reviewed model recipe by recipe_id. Poll job_status.", object(map[string]any{"recipe_id": str}, "recipe_id")},
		{"model_up", "Start an installed recipe. dry_run returns its plan. approve_evict lists the models you permit it to stop, normally the plan's evict list; the start refuses when it would stop any other.", object(map[string]any{"recipe_id": str, "dry_run": boolean, "approve_evict": map[string]any{"type": "array", "items": str}}, "recipe_id")},
		{"model_down", "Stop one idle deployment. Serving requests prevents stopping.", object(map[string]any{"recipe_id": str}, "recipe_id")},
		{"job_status", "Read an asynchronous operation or generated output.", object(map[string]any{"job_id": str}, "job_id")},
		{"generate_image", "Generate an image using an already running image model.", object(map[string]any{"model": str, "prompt": str, "image": str, "seed": map[string]string{"type": "integer"}}, "model", "prompt")},
		{"generate_audio", "Generate music or sound effects using an already running audio model.", object(map[string]any{"model": str, "prompt": str, "duration_s": map[string]string{"type": "number"}, "seed": map[string]string{"type": "integer"}}, "model", "prompt")},
	}
	tools := make([]map[string]any, 0, len(definitions))
	for _, d := range definitions {
		tools = append(tools, map[string]any{"name": d.name, "description": d.description, "inputSchema": d.schema})
	}
	return tools
}

func (a *App) mcp(w http.ResponseWriter, r *http.Request) {
	host := hostname(r.Host)
	local := host == "localhost" || host == "127.0.0.1" || host == "::1"
	if !local && a.auth.Role(r) != "admin" {
		apiError(w, 401, errors.New("administrator authentication required"))
		return
	}
	if r.Method != "POST" {
		apiError(w, 405, errors.New("use stateless HTTP POST"))
		return
	}
	var request rpcRequest
	if readJSON(w, r, &request) != nil {
		jsonReply(w, 400, map[string]any{"jsonrpc": "2.0", "id": nil, "error": map[string]any{"code": -32700, "message": "Parse error"}})
		return
	}
	if len(request.ID) == 0 {
		w.WriteHeader(202)
		return
	}
	var result any
	switch request.Method {
	case "initialize":
		result = map[string]any{"protocolVersion": "2025-03-26", "serverInfo": map[string]string{"name": "aias", "version": version}, "capabilities": map[string]any{"tools": map[string]bool{"listChanged": false}}, "instructions": "Use model_list to choose a reviewed recipe. All mutations and inference share the Go scheduler. Model downloads and starts are asynchronous jobs."}
	case "ping":
		result = map[string]any{}
	case "tools/list":
		result = map[string]any{"tools": mcpTools()}
	case "tools/call":
		var call struct {
			Name      string         `json:"name"`
			Arguments map[string]any `json:"arguments"`
		}
		if json.Unmarshal(request.Params, &call) != nil {
			apiError(w, 400, errors.New("invalid tool call"))
			return
		}
		value, err := a.callTool(r, call.Name, call.Arguments)
		if err != nil {
			result = map[string]any{"isError": true, "content": []map[string]string{{"type": "text", "text": err.Error()}}}
		} else {
			data, _ := json.Marshal(value)
			result = map[string]any{"content": []map[string]string{{"type": "text", "text": string(data)}}}
		}
	default:
		jsonReply(w, 200, map[string]any{"jsonrpc": "2.0", "id": request.ID, "error": map[string]any{"code": -32601, "message": "Method not found"}})
		return
	}
	jsonReply(w, 200, map[string]any{"jsonrpc": "2.0", "id": request.ID, "result": result})
}

func (a *App) callTool(r *http.Request, name string, args map[string]any) (any, error) {
	id, _ := args["recipe_id"].(string)
	switch name {
	case "status":
		return a.manager.Snapshot(), nil
	case "model_list":
		return map[string]any{"recipes": recipes, "status": a.manager.Snapshot()}, nil
	case "hardware":
		return a.hardware(), nil
	case "model_pull":
		return a.manager.Install(id, false, nil)
	case "model_up":
		a.manager.Refresh(r.Context())
		if dry, _ := args["dry_run"].(bool); dry {
			return a.manager.Plan(id)
		}
		var approved []string
		if list, ok := args["approve_evict"].([]any); ok {
			for _, item := range list {
				if alias, ok := item.(string); ok {
					approved = append(approved, alias)
				}
			}
		}
		return a.manager.Start(id, approved)
	case "model_down":
		return a.manager.Stop(id)
	case "job_status":
		id, _ := args["job_id"].(string)
		job, ok := a.manager.Job(id)
		if !ok {
			return nil, errors.New("job not found")
		}
		return job, nil
	case "generate_image", "generate_audio":
		body, _ := json.Marshal(args)
		req, _ := http.NewRequestWithContext(r.Context(), "POST", "http://localhost/api/v1/generate", bytes.NewReader(body))
		req.Header.Set("Content-Type", "application/json")
		recorder := httptest.NewRecorder()
		a.generate(recorder, req, strings.TrimPrefix(name, "generate_"))
		var value map[string]any
		json.Unmarshal(recorder.Body.Bytes(), &value)
		if recorder.Code >= 400 {
			return nil, errors.New(recorder.Body.String())
		}
		return value, nil
	}
	return nil, errors.New("unknown tool")
}
