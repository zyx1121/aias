import type { Plan, Recipe, Status } from "./api";

// Older control planes already expose the authoritative read-only admission plan.
// Keep rolling web upgrades usable without duplicating scheduler estimates here.
export async function legacyAvailability(status: Status, recipes: Recipe[], plan: (id: string) => Promise<Plan>): Promise<Record<string, string>> {
  const result: Record<string, string> = {};
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(4, recipes.length) }, async () => {
    while (next < recipes.length) {
      const recipe = recipes[next++];
      if (status.deployments.some(d => d.recipe_id === recipe.id && d.ready)) {
        result[recipe.id] = "ready";
        continue;
      }
      try {
        const value = await plan(recipe.id);
        result[recipe.id] = value.fits ? "fits" : status.gpu_error || value.budget_mib <= 0 ? "unavailable" :
          value.need_mib > value.budget_mib ? "too-large" : /disk/i.test(value.reason || "") ? "disk-full" : "needs-room";
      } catch {
        result[recipe.id] = "unavailable";
      }
    }
  }));
  return result;
}
