<!-- 翻译自 README.md @ docs/readme-template-v2。只翻 "For AI agents" 以上的章节，英文版更新时一起改。 -->

<div align="center">

<h1>aias</h1>

<p><strong>Windows 的 AI 应用与模型商店：在本机运行模型与精选的 Hugging Face Spaces，并通过 MCP 操作。</strong></p>

[![Go](https://img.shields.io/badge/Go-1.26-00ADD8?style=flat-square&logo=go&logoColor=white)](server)
[![Windows](https://img.shields.io/badge/Windows-11%20x64-0078D4?style=flat-square&logo=windows&logoColor=white)](installer)
[![Release](https://img.shields.io/badge/release-0.4.0--dev.2-6B7280?style=flat-square)](https://github.com/zyx1121/aias/releases/tag/v0.4.0-dev.2)
[![Private](https://img.shields.io/badge/repo-private-6B7280?style=flat-square)](#limits)

[English](README.md) | [繁體中文](README.zh-TW.md) | **简体中文**

</div>

```json
GET /health
{"backend":"go","ok":true,"version":"0.4.0-dev.2"}
```

AIAS 把一台 NVIDIA 或 Intel 的 Windows 电脑变成本机模型主机。你浏览 Hugging Face 模型、查看资源计划，模型就绪后打开对话、图片或音频工作区。同样的模型也通过需要认证的 HTTP endpoint 与 MCP 提供。精选的 Spaces 会安装成独立的本机应用程序，各有自己的网页界面。

## 功能

- **一个 MSI**：NVIDIA 使用可续传的 WSL 部署、Docker 与 CUDA 容器。Intel 使用内置的 OpenVINO 运行环境，直接访问 Arc GPU。模型运行环境需要时才下载。
- **硬件视图**：CPU、GPU、NPU 候选、内存、磁盘，以及所选运行环境的限制。
- **模型商店**：来自 Hugging Face 的对话、图片与音频模型，revision 均已固定。后台扫描器会检查新的候选，符合硬件的模型排在前面。
- **应用程序**：审查过、版本固定的 Space 改编版(MagicPrompt、Anime Remove Background)，各自运行在自己的容器里，NVIDIA 显卡有空间就用显卡，否则用 CPU。
- **共享资源**：准入检查 GPU、RAM、磁盘与待处理任务。忙碌中的模型不会被移除，闲置模型要你批准计划后才会停止。

## 快速开始

从 [Releases](https://github.com/zyx1121/aias/releases/tag/v0.4.0-dev.2) 下载 `aias-0.4.0-dev.2-x64.msi`，在有支持的 NVIDIA 或 Intel GPU 的 Windows 11 x64 上以管理员运行。从开始菜单打开 **AIAS**，商店会在 `http://127.0.0.1:11402` 打开。用开发账号 `user` / `user` 登录。

[docs/install.md](docs/install.md) 说明无人值守安装、WSL、升级、移除与节点设置。

## 使用方式

1. 打开 AIAS，选择 Install 或 Start。模型就绪后会打开它的工作区。
2. 在 **Status** 复制推理 API key。在 **Models** 复制 endpoint 或它的 curl 测试命令。
3. 调用 OpenAI 兼容 API：

```sh
curl https://qwen35.nvidia.aias.zyx.tw/v1/chat/completions \
  -H "Authorization: Bearer $AIAS_API_KEY" \
  -H 'Content-Type: application/json' \
  -d '{"model":"qwen35","messages":[{"role":"user","content":"Hello"}],"stream":true,"max_tokens":512}'
```

本机 MCP 位于 `http://127.0.0.1:11400/mcp`，工具有 `status`、`hardware`、`model_list`、`model_pull`、`model_up`、`model_down`、`job_status`、`generate_image` 与 `generate_audio`。公共 gateway 会拦截 MCP。[docs/usage.md](docs/usage.md) 列出每个 endpoint。

## 配置

| 设置 | 用途 | 默认 |
|------|------|------|
| `AIAS_PUBLIC_DOMAIN` | 节点主机名与模型子域名 | 仅限本机访问 |
| `AIAS_IMAGE` | 服务 image，或不可变的 `sha-<commit>` tag | `aias-server:0.4.0-dev.2` |
| `AIAS_ADMIN_USERNAME`、`AIAS_ADMIN_PASSWORD` | 第一个账号 | `user` / `user` |
| `AIAS_CATALOG_SCAN` | 设为 `off` 停止自动扫描目录 | 开启 |

NVIDIA 读取 WSL 里的 `/opt/aias/.env`。Intel 读取 `C:\ProgramData\aias\node.json`。完整表格在 [docs/install.md](docs/install.md)，公共 gateway 在 [docs/network.md](docs/network.md)。

## 工作原理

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

- Go 负责模型认证、持久别名、资源预留、安装任务、MCP 与推理路由。Next.js 导出静态文件，由 Go 提供。
- TypeScript gateway 管理应用程序，按 Go 的模型清单检查资源，并路由各自隔离的网页服务。
- Python 只在推理 worker 与这些运行环境的下载工具里。
- AIAS 在本机生成推理 key 与 session 签名密钥。管理员密码以加盐的 PBKDF2-SHA256、600,000 次迭代哈希存储。
- 上传的音频在独立的解码容器处理：没有网络、没有 GPU、只读文件系统，内存与时间都有上限。AIAS 从不把 Hub repo 的代码当成部署配置。

更多细节：[架构与完整限制](docs/architecture.md)、[应用程序](docs/applications.md)、[目录检查](docs/catalog.md)、[验证](docs/validation.md)、[legacy v0.1](docs/legacy-v0.1.md)。

## 限制

- 单一所有者的开发版，不是多租户的公共推理服务。
- MSI 没有代码签名。即使安装成功，Windows Application Control 也可能拦截原生可执行文件。
- 共享 recipe 覆盖常见的 safetensors 架构(Qwen、Llama、Mistral、Gemma、Phi3、Whisper、Stable Diffusion)。GGUF、FP8、adapter、gated 模型与未知架构需要另外支持。
- 服务重启后，任务与对话记录不会保留，部署意图会保留。
- 全新 Windows 安装加上真正的重启，还需要另外验证。AudioCraft 不支持 RTX 50 系列 GPU。

## 其他

给 AI agent 的结构化信息与开发说明在[英文版](README.md#for-ai-agents)。

## 许可证

[MIT](LICENSE)。模型许可证属于各自的作者。
