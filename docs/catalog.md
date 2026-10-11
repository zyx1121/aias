# Automatic catalog checks

The first service start begins a metadata scan. Three bounded workers check candidate repositories for the active runtime, pin revisions, and validate the architecture, quantization, weight files, tokenizer, and default chat template. Compatible recipes enter the persistent catalog immediately. The scanner does not download model weights, start a model, or evict an existing deployment.

Catalog checks run in the background. The store exposes install, start, and use actions; it does not expose scanner controls or recipe diagnostics. Endpoint and test-command controls appear only while a model is ready. Models that fit start directly after an internal resource plan. Stopping another model still requires confirming the resource plan. Closing the browser does not stop a server scan. A service restart resumes pending work; completed batches continue from saved discovery cursors on the next daily run. `AIAS_CATALOG_SCAN=off` disables automatic starts while retaining the manual controls. Authenticated `GET`, `POST` and `DELETE /api/v1/hub/scan` read, start/resume, and pause a batch. POST accepts `{"limit":1500}`, with a maximum of 5,000 candidates per run and 20,000 stored results per node.

Compatible revisions remain pinned. Rejections are cached for seven days; temporary failures can be retried after ten minutes when encountered again. Requests respect a separate anonymous API budget and retry temporary errors, including rate limits. Reasons remain visible in full Hub browsing. Embedding/ranking tasks, MLX layouts, missing weight shards, missing chat templates, and custom tokenizer code cannot qualify as chat recipes merely by carrying a `text-generation` tag.

The backend distinguishes artifact compatibility from actual hardware inference validation. Readiness validation concerns download, configuration, startup, API responses, and restart; answer quality is not an installation requirement. Resource capacity is a separate admission decision. Catalog cards load incrementally, and ready models and recipes that fit remain first.

Official publisher feeds receive priority: Qwen, NVIDIA, Meta, Mistral, Google, Microsoft, DeepSeek, Stability AI, OpenAI, and Hugging Face's SmolLM models. Intel checks the OpenVINO publisher. Search metadata can immediately identify a missing license, unsupported architecture or quantization, and NVFP4 requirements. Cards show one short reason before installation. Metadata alone never marks an unchecked model as runnable; incomplete evidence remains unknown and full pinned artifact checks are still required.

Store ordering keeps ready models and hardware availability first, then official publishers and descending Hugging Face download counts within each group. Popularity is stored separately from immutable recipe revisions and refreshes during background discovery and browsing. Older native servers can use an operator-refreshed `catalog-popularity.json` in the web directory without replacing the executable.

An offline scan uses the same Go implementation, without Docker or a running model service:

```sh
AIAS_SCAN_ONLY=1 AIAS_STATE=/path/to/catalog ./aias-server
AIAS_SCAN_ONLY=1 AIAS_SCAN_BACKEND=openvino AIAS_STATE=/path/to/intel-catalog ./aias-server
```

This writes recipes, durable progress, per-repository results, and an operator-facing `catalog-scan-summary.json`. Older Intel control planes can receive a catalog upgrade while awaiting a trusted executable signature. Such a node has the imported results, but cannot run the new in-process scanner until its backend is upgraded. The same install/start interface uses its existing runtime.
