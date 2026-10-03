export const pipelineTasks = ["text-classification", "fill-mask", "question-answering", "image-classification", "text-generation", "summarization", "translation", "text2text-generation"] as const;
export type PipelineTask = typeof pipelineTasks[number];
export type PipelineSpec = {task: PipelineTask; model: string; revision: string; weights: "safetensors" | "pytorch"};
export const validRepo = (value: unknown): value is string => typeof value === "string" && /^[A-Za-z0-9][A-Za-z0-9_.-]*\/[A-Za-z0-9][A-Za-z0-9_.-]*$/.test(value) && value.length < 180;
export const validRevision = (value: unknown): value is string => typeof value === "string" && /^[a-f0-9]{40}$/.test(value);
export function validPipeline(value: unknown): value is PipelineSpec {
  if (!value || typeof value !== "object") return false;
  const spec = value as PipelineSpec;
  return ["safetensors", "pytorch"].includes(spec.weights) && pipelineTasks.includes(spec.task) && validRepo(spec.model) && validRevision(spec.revision);
}
export const taskDescriptions: Record<PipelineTask, string> = {
  "text-classification": "輸入文字，辨識情緒或文字分類。", "fill-mask": "輸入含遮罩的句子，預測合適的詞語。", "question-answering": "提供文章與問題，從內容找出答案。", "image-classification": "上傳圖片，辨識圖片中的內容。", "text-generation": "輸入提示詞，接續產生文字。", "summarization": "輸入文章，產生內容摘要。", "translation": "輸入文字，使用應用的翻譯模型轉換語言。", "text2text-generation": "輸入文字指令，產生模型回覆。",
};
