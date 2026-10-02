export const catalog = [
  {id: "magicprompt", title: "MagicPrompt", description: "將簡短想法延伸成英文圖片生成提示詞。", space: "Gustavosta/MagicPrompt-Stable-Diffusion", revision: "a01904effa26193f162b01766f5f15a2b08187bc", likes: 2077, license: "MIT", ram_mib: 4096, disk_mib: 5120, worker: "magicprompt", runtime: "CPU"},
  {id: "anime-background", title: "Anime Remove Background", description: "上傳插畫，產生透明背景 PNG 與遮罩。", space: "skytnt/anime-remove-background", revision: "0ee865394df7f9e5500a67974839f213669fc206", likes: 533, license: "Apache-2.0", ram_mib: 4096, disk_mib: 3072, worker: "anime", runtime: "CPU"},
] as const;
export type Recipe = typeof catalog[number];
export const getRecipe = (id: string) => catalog.find(app => app.id === id);
export const recipeVersion = "2";
