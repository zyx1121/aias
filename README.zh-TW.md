<!-- 翻譯自 README.md @ docs/readme-template-v2。只翻 "For AI agents" 以上的章節，英文版更新時一起改。 -->

<div align="center">

<h1>aias</h1>

<p><strong>Windows 的 AI 應用與模型商店：在本機執行模型與精選的 Hugging Face Spaces，並透過 MCP 操作。</strong></p>

[![Go](https://img.shields.io/badge/Go-1.26-00ADD8?style=flat-square&logo=go&logoColor=white)](server)
[![Windows](https://img.shields.io/badge/Windows-11%20x64-0078D4?style=flat-square&logo=windows&logoColor=white)](installer)
[![Release](https://img.shields.io/badge/release-0.4.0--dev.3-6B7280?style=flat-square)](https://github.com/zyx1121/aias/releases/tag/v0.4.0-dev.3)
[![Private](https://img.shields.io/badge/repo-private-6B7280?style=flat-square)](#limits)

[English](README.md) | **繁體中文** | [简体中文](README.zh-CN.md)

</div>

```json
GET /health
{"backend":"go","ok":true,"version":"0.4.0-dev.3"}
```

AIAS 把一台 NVIDIA 或 Intel 的 Windows 電腦變成本機模型主機。你瀏覽 Hugging Face 模型、查看資源計畫，模型就緒後打開對話、圖片或音訊工作區。同樣的模型也透過需要驗證的 HTTP endpoint 與 MCP 提供。精選的 Spaces 會安裝成獨立的本機應用程式，各有自己的網頁介面。

## 功能

- **一個 MSI**：NVIDIA 使用可續傳的 WSL 佈建、Docker 與 CUDA 容器。Intel 使用內建的 OpenVINO 執行環境，直接存取 Arc GPU。模型執行環境需要時才下載。
- **硬體檢視**：CPU、GPU、NPU 候選、記憶體、磁碟，以及所選執行環境的限制。
- **模型商店**：來自 Hugging Face 的對話、圖片與音訊模型，revision 皆已固定。背景掃描器會檢查新的候選，符合硬體的模型排在前面。
- **應用程式**：審查過、版本固定的 Space 改編版(MagicPrompt、Anime Remove Background)，各自跑在自己的容器裡，NVIDIA 顯示卡有空間就用顯示卡，否則用 CPU。
- **共享資源**：准入檢查 GPU、RAM、磁碟與待處理工作。忙碌中的模型不會被移除，閒置模型要你核准計畫後才會停止。

## 快速開始

從 [Releases](https://github.com/zyx1121/aias/releases/tag/v0.4.0-dev.3) 下載 `aias-0.4.0-dev.3-x64.msi`，在有支援的 NVIDIA 或 Intel GPU 的 Windows 11 x64 上以系統管理員執行。從開始選單打開 **AIAS**，商店會在 `http://127.0.0.1:11402` 開啟。用開發帳號 `user` / `user` 登入。

[docs/install.md](docs/install.md) 說明無人值守安裝、WSL、升級、移除與節點設定。

## 使用方式

1. 打開 AIAS，選擇 Install 或 Start。模型就緒後會開啟它的工作區。
2. 在 **Status** 複製推論 API key。在 **Models** 複製 endpoint 或它的 curl 測試指令。
3. 呼叫 OpenAI 相容 API：

```sh
curl https://qwen35.nvidia.aias.zyx.tw/v1/chat/completions \
  -H "Authorization: Bearer $AIAS_API_KEY" \
  -H 'Content-Type: application/json' \
  -d '{"model":"qwen35","messages":[{"role":"user","content":"Hello"}],"stream":true,"max_tokens":512}'
```

本機 MCP 位於 `http://127.0.0.1:11400/mcp`，工具有 `status`、`hardware`、`model_list`、`model_pull`、`model_up`、`model_down`、`job_status`、`generate_image` 與 `generate_audio`。公開 gateway 會擋下 MCP。[docs/usage.md](docs/usage.md) 列出每個 endpoint。

## 設定

| 設定 | 用途 | 預設 |
|------|------|------|
| `AIAS_PUBLIC_DOMAIN` | 節點主機名稱與模型子網域 | 只限本機存取 |
| `AIAS_IMAGE` | 服務 image，或不可變的 `sha-<commit>` tag | `aias-server:0.4.0-dev.3` |
| `AIAS_ADMIN_USERNAME`、`AIAS_ADMIN_PASSWORD` | 第一個帳號 | `user` / `user` |
| `AIAS_CATALOG_SCAN` | 設為 `off` 停止自動掃描目錄 | 開啟 |

NVIDIA 讀取 WSL 裡的 `/opt/aias/.env`。Intel 讀取 `C:\ProgramData\aias\node.json`。完整表格在 [docs/install.md](docs/install.md)，公開 gateway 在 [docs/network.md](docs/network.md)。

## 運作方式

```mermaid
flowchart LR
    Browser[Next.js store and workspaces] --> Apps[TypeScript application gateway]
    Client[OpenAI-compatible client] --> Gateway[TLS gateway]
    Gateway --> Apps
    Apps --> Go[Go model API and scheduler]
    Apps --> Spaces[Space containers]
    Go --> Hub[Hugging Face recipe downloads]
    Go --> Docker[Docker inside WSL]
    Docker --> LLM[Ollama and vLLM]
    Docker --> Workers[Image and audio workers]
    Go --> Intel[Native OpenVINO workers on Intel Arc]
```

- Go 負責模型驗證、持久別名、資源保留、安裝工作、MCP 與推論路由。Next.js 輸出靜態檔，由 Go 提供。
- TypeScript gateway 管理應用程式，依 Go 的模型清單檢查資源，並路由各自隔離的網頁服務。
- Python 只在推論 worker 與這些執行環境的下載工具裡。
- AIAS 在本機產生推論 key 與 session 簽章密鑰。管理員密碼以加鹽的 PBKDF2-SHA256、600,000 次迭代雜湊儲存。
- 上傳的音訊在獨立的解碼容器處理：沒有網路、沒有 GPU、唯讀檔案系統，記憶體與時間都有上限。AIAS 從不把 Hub repo 的程式碼當成部署設定。

更多細節：[架構與完整限制](docs/architecture.md)、[應用程式](docs/applications.md)、[目錄檢查](docs/catalog.md)、[驗證](docs/validation.md)、[legacy v0.1](docs/legacy-v0.1.md)。

## 限制

- 單一擁有者的開發版，不是多租戶的公開推論服務。
- MSI 沒有程式碼簽章。即使安裝成功，Windows Application Control 也可能擋下原生執行檔。
- 共享 recipe 涵蓋常見的 safetensors 架構(Qwen、Llama、Mistral、Gemma、Phi3、Whisper、Stable Diffusion)。GGUF、FP8、adapter、gated 模型與未知架構需要另外支援。
- 服務重啟後，工作與對話紀錄不會保留，部署意圖會保留。
- 全新 Windows 安裝加上真的重開機，還需要另外驗證。AudioCraft 不支援 RTX 50 系列 GPU。

## 其他

給 AI agent 的結構化資訊與開發說明在[英文版](README.md#for-ai-agents)。

## 授權

[MIT](LICENSE)。模型授權屬於各自的作者。
