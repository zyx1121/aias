/** A Space whose own code runs, pinned to one revision, with the packages and models that passed validation. */
export type OriginalLock = {packages: string[]; models: Record<string, string[]>};
export type OriginalSpec = {app_file: string; sdk_version: string; lock?: OriginalLock};

// Gradio 5 is the oldest version the runtime was checked against: it mounts with the same limits as Gradio 6.
export const validSdkVersion = (value: unknown): value is string => typeof value === "string" && /^\d{1,2}\.\d{1,3}(\.\d{1,3})?$/.test(value) && Number(value.split(".")[0]) >= 5;
export const validAppFile = (value: unknown): value is string => typeof value === "string" && /^[A-Za-z0-9_-]{1,64}\.py$/.test(value);
const packageLine = /^[A-Za-z0-9][A-Za-z0-9._-]*==[A-Za-z0-9.+!_-]+$/;
const modelRepo = /^(models|datasets|spaces)\/[A-Za-z0-9][A-Za-z0-9_.-]*\/[A-Za-z0-9][A-Za-z0-9_.-]*$/;

/** A requirement line may name a package and versions only: no pip options, URLs or local paths. */
export function safeRequirement(line: string) {
  const text = line.replace(/\s+#.*$/, "").trim();
  if (!text || text.startsWith("#")) return true;
  return !text.startsWith("-") && !text.includes("://") && !text.includes("@") && !/^[./~]/.test(text) && /^[A-Za-z0-9][A-Za-z0-9._\-\[\], ]*([<>=!~]=?[^;\s]*\s*,?\s*)*(;.*)?$/.test(text);
}

export function validLock(value: unknown): value is OriginalLock {
  if (!value || typeof value !== "object") return false;
  const lock = value as OriginalLock;
  return Array.isArray(lock.packages) && lock.packages.length > 0 && lock.packages.length < 500 && lock.packages.every(line => typeof line === "string" && packageLine.test(line))
    && !!lock.models && typeof lock.models === "object" && Object.entries(lock.models).every(([repo, commits]) => modelRepo.test(repo) && Array.isArray(commits) && commits.length > 0 && commits.every(commit => /^[a-f0-9]{40}$/.test(commit)));
}

export function validOriginal(value: unknown, locked = false): value is OriginalSpec {
  if (!value || typeof value !== "object") return false;
  const spec = value as OriginalSpec;
  return validAppFile(spec.app_file) && validSdkVersion(spec.sdk_version) && (spec.lock === undefined ? !locked : validLock(spec.lock));
}
