# Local Space packages

These are reviewed local adaptations of the following Hugging Face Spaces. They preserve the primary interaction while replacing unbounded or cloud-specific defaults with pinned local models, CPU execution, bounded input, one inference at a time, and a private Gradio service. They do not embed or proxy the hosted Hugging Face demo.

| Application | Source revision | Source license | Model revision |
|---|---|---|---|
| [MagicPrompt](https://huggingface.co/spaces/Gustavosta/MagicPrompt-Stable-Diffusion) | a01904effa26193f162b01766f5f15a2b08187bc | MIT, Gustavosta | Gustavosta/MagicPrompt-Stable-Diffusion, c2dfdbff1007791b5952aff9c02e622a0461f914 |
| [Anime Remove Background](https://huggingface.co/spaces/skytnt/anime-remove-background) | 0ee865394df7f9e5500a67974839f213669fc206 | Apache-2.0, SkyTNT | skytnt/anime-seg, 493cb60893f47441b26ec4fb9a306bce9e342982 |

Changes to the upstream behavior are in the reviewed Python workers. MagicPrompt bounds the prompt and output tokens and uses safetensors. Anime Remove Background retains RGB pixels under the resulting alpha mask and validates image dimensions. Both use CPU on NVIDIA and Intel hosts; neither claims CUDA, Arc, or NPU acceleration. Python and transitive dependencies are frozen in a shared Linux container. Each application has a private volume and a separate container with a read-only root filesystem, no Linux capabilities, no privilege escalation, four CPU cores, and a 4 GiB memory limit. The model and Space revisions are independent.

The store's fonts in every application image are Inter (SIL Open Font License 1.1, `kit-fonts/LICENSE.txt`) and Noto Sans TC from `@fontsource-variable/noto-sans-tc` 5.3.0 (SIL Open Font License 1.1, `kit-fonts/LICENSE-noto-sans-tc`).

Popularity values are Hugging Face likes observed on 2026-10-03, not model download counts. Space source code and models keep their respective licenses. Package licenses are retained in their installed distributions. Full source licenses are in `licenses/`.

## Batch-validated pipeline adaptations

These applications use the packaged shared UI and inference worker. Upstream Space code is inspected as data and is not redistributed or executed. The catalog records pinned Space and model revisions, source fingerprints, reported license identifiers, and two-round inference evidence. Model weights download from their original repositories and remain subject to their own licenses.

| Space | Model | Reported license |
|---|---|---|
| [daspartho/prompt-extend](https://huggingface.co/spaces/daspartho/prompt-extend/tree/5f2d2574a42ffc8c14644fff75ea67e4559f3810) | [daspartho/prompt-extend](https://huggingface.co/daspartho/prompt-extend/tree/d6573fca022ae35e23a644afad4edc4ac27ff4d2) | apache-2.0 |
| [AlphamanKing/mental-health-sentiment](https://huggingface.co/spaces/AlphamanKing/mental-health-sentiment/tree/cf2c10ae7aa503c1ced7449611798fb4eaa528a2) | [SamLowe/roberta-base-go_emotions](https://huggingface.co/SamLowe/roberta-base-go_emotions/tree/d75048347613a25d77de8cf6412eaae9fa7b26be) | mit |
| [Subhajit01/simple_sentiment_analyser](https://huggingface.co/spaces/Subhajit01/simple_sentiment_analyser/tree/8154726997117eb30c353362e7d8bebf32627ca7) | [Subhajit01/distilbert-base-uncased-finetuned-emotion](https://huggingface.co/Subhajit01/distilbert-base-uncased-finetuned-emotion/tree/452de06d79d33e7a5a284ea0c084c62d44229210) | apache-2.0 |
| [CIRCL/vulnerability-severity-classification-RoBERTa-base](https://huggingface.co/spaces/CIRCL/vulnerability-severity-classification-RoBERTa-base/tree/c649ea509c68f83d076fd6eff8531cf2172ec846) | [CIRCL/vulnerability-severity-classification-roberta-base](https://huggingface.co/CIRCL/vulnerability-severity-classification-roberta-base/tree/9e5c95b01af33c88c3c608c90ad20e6dd7a16502) | cc-by-sa-4.0 |
| [Abdu-GH/Arabic-Reviews-Sentiment-Analysis](https://huggingface.co/spaces/Abdu-GH/Arabic-Reviews-Sentiment-Analysis/tree/d27e19ae9a84ee6178dbb41340835b2cda5cfcc3) | [Abdu-GH/AraRest-Arabic-Restaurant-Reviews-Sentiment-Analysis](https://huggingface.co/Abdu-GH/AraRest-Arabic-Restaurant-Reviews-Sentiment-Analysis/tree/2e78e4b49acd27ae7177b17591bbbec579d83a5b) | apache-2.0 |
| [siddqamar/SentimentReveal](https://huggingface.co/spaces/siddqamar/SentimentReveal/tree/5b6d211394ed5f742d0b8fc783fa64f99e4581a2) | [nlptown/bert-base-multilingual-uncased-sentiment](https://huggingface.co/nlptown/bert-base-multilingual-uncased-sentiment/tree/8f6f4e3a8f70be4b65d3a4a8762b6d781cda240d) | mit |
| [Walid-Ahmed/arabic-sentiment-classification](https://huggingface.co/spaces/Walid-Ahmed/arabic-sentiment-classification/tree/a38fe5fb6276c61fa0abc09df643092b2c21fac5) | [Walid-Ahmed/arabic-sentiment-model](https://huggingface.co/Walid-Ahmed/arabic-sentiment-model/tree/bb4073859bcca411c9414ab4b2ea65a00ccaab85) | apache-2.0 |
| [tharunayak14/Text-Summarization](https://huggingface.co/spaces/tharunayak14/Text-Summarization/tree/b0231d06d9061998007d9c59aca294bd7b50469e) | [sshleifer/distilbart-cnn-12-6](https://huggingface.co/sshleifer/distilbart-cnn-12-6/tree/a4f8f3ea906ed274767e9906dbaede7531d660ff) | apache-2.0 |

## Batch-validated original Spaces

These applications run the Space's own code at the pinned revision, in a container with no network while serving. The catalog records the exact packages and model commits that passed validation; installation reinstalls from that record. Space source code and models keep their respective licenses.

| Space | Reported license | Models downloaded at run time |
|---|---|---|
| [bookbot/Image-Upscaling-Playground](https://huggingface.co/spaces/bookbot/Image-Upscaling-Playground/tree/7a26731f0747b6e3ea2b47793c44c5c85e8b0a1b) | Apache-2.0 | None, weights ship in the Space |
| [awacke1/Image-to-Line-Drawings](https://huggingface.co/spaces/awacke1/Image-to-Line-Drawings/tree/d538a3f9fff7662a5685bce67848c5a16821507f) | MIT | None, weights ship in the Space |
| [ghostai1/CPU-only-Zero-Shot-Text-Classification](https://huggingface.co/spaces/ghostai1/CPU-only-Zero-Shot-Text-Classification/tree/a751845449e61904b999158f83e59236fa2e271a) | Apache-2.0 | [facebook/bart-large-mnli](https://huggingface.co/facebook/bart-large-mnli/tree/d7645e127eaf1aefc7862fd59a17a5aa8558b8ce), MIT |
