import test from "node:test";
import assert from "node:assert/strict";
import { inflateSync } from "node:zlib";
import { safeRequirement, validLock, validOriginal, validSdkVersion } from "./original-spec.js";
import { originalFingerprint, versionForRecipe, type Recipe } from "./catalog.js";
import { picture, sound } from "./probe.js";
import { applicationImage, cpuImage, DockerEngine, failureLine } from "./engine.js";

const lock = {packages: ["gradio==5.50.0", "gradio_imageslider==0.0.20"], models: {"models/briaai/RMBG-1.4": ["2ceba5a5efaf2c5f9a1b5e1ab6e4f3c8f6c1d2e3"]}};

test("requirements name packages and versions only", () => {
  for (const line of ["gradio", "torch>=2.1", "numpy==1.26.4", "pillow<11,>=9", "transformers[torch]==4.44.0", "# a comment", "", "scipy ; python_version >= '3.9'"]) assert.equal(safeRequirement(line), true, line);
  for (const line of ["-e .", "--extra-index-url https://example.com", "git+https://github.com/x/y", "pkg @ https://example.com/a.whl", "./local", "/abs/wheel.whl", "-r other.txt"]) assert.equal(safeRequirement(line), false, line);
});

test("only Gradio 5 or newer runs as an original", () => {
  assert.equal(validSdkVersion("5.50.0"), true);
  assert.equal(validSdkVersion("6.0.1"), true);
  assert.equal(validSdkVersion("4.44.1"), false);
  assert.equal(validSdkVersion("3.3.1"), false);
  assert.equal(validSdkVersion("5.0; rm"), false);
});

test("a catalog original carries a valid lock", () => {
  assert.equal(validOriginal({app_file: "app.py", sdk_version: "5.50.0"}), true);
  assert.equal(validOriginal({app_file: "app.py", sdk_version: "5.50.0"}, true), false);
  assert.equal(validOriginal({app_file: "app.py", sdk_version: "5.50.0", lock}, true), true);
  assert.equal(validOriginal({app_file: "../app.py", sdk_version: "5.50.0", lock}), false);
  assert.equal(validLock({...lock, packages: ["gradio>=5"]}), false);
  assert.equal(validLock({...lock, models: {"models/a/b": ["main"]}}), false);
});

test("a changed lock or revision installs again", () => {
  const recipe = {id: "x", space: "a/b", revision: "a".repeat(40), worker: "original", original: {app_file: "app.py", sdk_version: "5.50.0", lock}} as unknown as Recipe;
  const other = {...recipe, original: {...recipe.original!, lock: {...lock, packages: ["gradio==5.50.1"]}}};
  assert.notEqual(versionForRecipe(recipe), versionForRecipe(other));
  assert.notEqual(versionForRecipe(recipe), versionForRecipe({...recipe, revision: "b".repeat(40)}));
  // An environment prepared for the CUDA image is not reused by the CPU image, nor the other way.
  assert.notEqual(versionForRecipe(recipe), versionForRecipe(recipe, true));
  assert.match(versionForRecipe(recipe), /^original-v2:/);
  // Validation identity is the Space and its launch settings, not the lock it produced.
  assert.equal(originalFingerprint(recipe), originalFingerprint(other));
});

test("synthetic inputs are well formed", () => {
  const png = picture();
  assert.deepEqual([...png.subarray(1, 4)].map(c => String.fromCharCode(c)).join(""), "PNG");
  const length = png.readUInt32BE(33); const data = inflateSync(png.subarray(41, 41 + length));
  assert.equal(data.length, 256 * (1 + 256 * 3));
  const wav = sound();
  assert.equal(wav.subarray(0, 4).toString(), "RIFF");
  assert.equal(wav.length, 44 + 32000);
});

test("a failure names the error, not the traceback", () => {
  const log = "Traceback (most recent call last):\n  File \"/app/x.py\", line 1\nModuleNotFoundError: No module named 'dill'\nTraceback:\n  File \"/usr/lib/subprocess.py\"\nsubprocess.CalledProcessError: Command returned 1.";
  assert.equal(failureLine(log), "ModuleNotFoundError: No module named 'dill'");
  assert.equal(failureLine("ERROR: Cannot install torch==2.11.0\nmore"), "ERROR: Cannot install torch==2.11.0");
});

test("the gateway takes the CUDA or the CPU image of a commit, and only the CPU image keeps apps off the GPU", () => {
  const commit = "a".repeat(40);
  for (const image of [`aias-apps:sha-${commit}`, `aias-apps:sha-${commit}-cpu`, "aias-apps:development"]) assert.equal(applicationImage.test(image), true, image);
  for (const image of [`aias-apps:sha-${commit}-gpu`, `aias-apps:${commit}`, "aias-apps:latest", `ghcr.io/x/aias-apps:sha-${commit}`]) {
    assert.equal(applicationImage.test(image), false, image);
    assert.throws(() => new DockerEngine({root: "/nonexistent", image}), /Invalid application image tag/);
  }
  assert.equal(cpuImage(`aias-apps:sha-${commit}-cpu`), true);
  assert.equal(cpuImage(`aias-apps:sha-${commit}`), false);
});
