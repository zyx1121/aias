# Local Space packages

These are reviewed local adaptations of the following Hugging Face Spaces. They preserve the primary interaction while replacing unbounded or cloud-specific defaults with pinned local models, CPU execution, bounded input, one inference at a time, and a private Gradio service. They do not embed or proxy the hosted Hugging Face demo.

| Application | Source revision | Source license | Model revision |
|---|---|---|---|
| [MagicPrompt](https://huggingface.co/spaces/Gustavosta/MagicPrompt-Stable-Diffusion) | a01904effa26193f162b01766f5f15a2b08187bc | MIT, Gustavosta | Gustavosta/MagicPrompt-Stable-Diffusion, c2dfdbff1007791b5952aff9c02e622a0461f914 |
| [Anime Remove Background](https://huggingface.co/spaces/skytnt/anime-remove-background) | 0ee865394df7f9e5500a67974839f213669fc206 | Apache-2.0, SkyTNT | skytnt/anime-seg, 493cb60893f47441b26ec4fb9a306bce9e342982 |

Changes to the upstream behavior are in the reviewed Python workers. MagicPrompt bounds the prompt and output tokens and uses safetensors. Anime Remove Background retains RGB pixels under the resulting alpha mask and validates image dimensions. Both use CPU on NVIDIA and Intel hosts; neither claims CUDA, Arc, or NPU acceleration. Python and transitive dependencies are frozen in a shared Linux container. Each application has a private volume and a separate container with a read-only root filesystem, no Linux capabilities, no privilege escalation, four CPU cores, and a 4 GiB memory limit. The model and Space revisions are independent.

Popularity values are Hugging Face likes observed on 2026-10-03, not model download counts. Space source code and models keep their respective licenses. Package licenses are retained in their installed distributions. Full source licenses are in `licenses/`.
