# Use

1. Open AIAS and choose Install or Start. When resources fit, the model starts using automatic defaults and opens its chat, image, or audio workspace. You can prepare input while it loads; sending remains disabled until it is ready. Progress follows runtime preparation, file download, model loading and warmup. The completion banner links directly to the model. If another model must stop first, confirm the listed resource plan. Manual runtime tuning belongs to advanced administration, not the ordinary launch flow.
2. Inspect runtime memory and disk usage in **Status**. Copy the inference API key directly from this page. Select a ready model in **Workspace**. Its capabilities determine whether chat, image, or audio controls appear.
3. Sign in with the development account `user` / `user`. Management requires a browser session. Applications use the single inference key, which cannot install or stop models. In **Models**, copy an endpoint or its ready-to-run curl test command. Audio upload commands require an `audio.wav` file; image commands save JSON to `image-response.json`; audio generation returns an asynchronous job.

```sh
curl https://qwen35.nvidia.aias.zyx.tw/v1/chat/completions \
  -H "Authorization: Bearer $AIAS_API_KEY" \
  -H 'Content-Type: application/json' \
  -d '{"model":"qwen35","messages":[{"role":"user","content":"Hello"}],"stream":true,"max_tokens":512}'
```

`GET /v1/models` lists ready aliases. A model hostname lists only its own model and rejects a mismatched `model` value. `/openapi.json` describes the supported inference API. This is a bounded OpenAI-compatible subset, not every parameter of every upstream engine.

| Endpoint | Behavior |
|---|---|
| `POST /v1/chat/completions` | Text or streaming chat; one uploaded PNG/JPEG for vision recipes |
| `POST /v1/images/generations` | One PNG as `data[0].b64_json`; optional image data URL |
| `POST /v1/audio/generations` | Asynchronous music or sound job |
| `POST /v1/audio/transcriptions` | Multipart file, up to 64 MiB; transcription or standalone `operation=diarization` |
| `GET /v1/jobs/{id}` | Job progress and result |
| `GET /v1/files/{name}` | Authenticated generated output, up to 24 hours and 1 GiB total |

Local MCP remains at `http://127.0.0.1:11400/mcp`. Its v0.2 tools use `recipe_id`: `status`, `hardware`, `model_list`, `model_pull`, `model_up`, `model_down`, `job_status`, `generate_image`, and `generate_audio`. `model_up` accepts `dry_run` and `approve_evict`, the list of models it may stop (normally the evict list of the dry run). The start plans again and refuses when it would stop any model not in that list. The public gateway blocks MCP.

The v0.2 Go API replaces the legacy Python tool arguments. URL-based audio download and combined transcript/diarization alignment from v0.1 have not been ported; use the upload workspaces or multipart API for the available audio operations. The [legacy reference](legacy-v0.1.md) describes the previous version.
