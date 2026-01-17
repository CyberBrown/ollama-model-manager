import { Hono } from "hono";
import { serveStatic } from "hono/bun";
import { cors } from "hono/cors";
import { spawn } from "child_process";
import { readdir, stat, mkdir } from "fs/promises";
import { join } from "path";

const app = new Hono();

// Configuration
const MODELS_DIR = process.env.MODELS_DIR || `${process.env.HOME}/models`;
const OLLAMA_MODELS_DIR = `${MODELS_DIR}/ollama`;
const DOWNLOADS_DIR = `${MODELS_DIR}/downloads`;
const PORT = parseInt(process.env.PORT || "3333");

// Track active downloads
const activeDownloads = new Map<string, { progress: number; status: string; error?: string }>();

app.use("/*", cors());

// Serve static files
app.use("/", serveStatic({ root: "./public" }));

// ============================================================================
// HuggingFace API
// ============================================================================

// Search models on HuggingFace
app.get("/api/hf/search", async (c) => {
  const query = c.req.query("q") || "";
  const filter = c.req.query("filter") || "gguf";
  const limit = c.req.query("limit") || "20";

  try {
    const searchQuery = `${query} ${filter}`.trim();
    const url = `https://huggingface.co/api/models?search=${encodeURIComponent(searchQuery)}&limit=${limit}&sort=downloads&direction=-1`;

    const res = await fetch(url);
    const models = await res.json();

    // Filter to only show models with GGUF files
    const ggufModels = models.filter((m: any) =>
      m.tags?.includes("gguf") ||
      m.modelId?.toLowerCase().includes("gguf") ||
      m.siblings?.some((s: any) => s.rfilename?.endsWith(".gguf"))
    );

    return c.json(ggufModels);
  } catch (error) {
    return c.json({ error: "Failed to search HuggingFace" }, 500);
  }
});

// Get model details and files
app.get("/api/hf/model/:author/:name", async (c) => {
  const { author, name } = c.req.param();
  const modelId = `${author}/${name}`;

  try {
    // Get model info
    const infoRes = await fetch(`https://huggingface.co/api/models/${modelId}`);
    const info = await infoRes.json();

    // Get file list
    const filesRes = await fetch(`https://huggingface.co/api/models/${modelId}/tree/main`);
    const files = await filesRes.json();

    // Filter to GGUF files and get sizes
    const ggufFiles = files
      .filter((f: any) => f.path?.endsWith(".gguf"))
      .map((f: any) => ({
        name: f.path,
        size: f.size,
        sizeHuman: formatBytes(f.size),
        downloadUrl: `https://huggingface.co/${modelId}/resolve/main/${f.path}`,
      }));

    return c.json({
      ...info,
      ggufFiles,
    });
  } catch (error) {
    return c.json({ error: "Failed to get model details" }, 500);
  }
});

// ============================================================================
// Download API
// ============================================================================

// Start a download
app.post("/api/download", async (c) => {
  const body = await c.req.json();
  const { modelId, fileName, downloadUrl } = body;

  if (!modelId || !fileName || !downloadUrl) {
    return c.json({ error: "Missing required fields" }, 400);
  }

  const downloadId = `${modelId}/${fileName}`;

  if (activeDownloads.has(downloadId)) {
    return c.json({ error: "Download already in progress" }, 400);
  }

  // Create downloads directory
  await mkdir(DOWNLOADS_DIR, { recursive: true });

  const outputPath = join(DOWNLOADS_DIR, fileName);
  activeDownloads.set(downloadId, { progress: 0, status: "starting" });

  // Start download in background
  downloadFile(downloadId, downloadUrl, outputPath).catch(console.error);

  return c.json({ downloadId, status: "started" });
});

// Get download progress
app.get("/api/download/:author/:name/:fileName", (c) => {
  const { author, name, fileName } = c.req.param();
  const downloadId = `${author}/${name}/${fileName}`;

  const status = activeDownloads.get(downloadId);
  if (!status) {
    return c.json({ error: "Download not found" }, 404);
  }

  return c.json({ downloadId, ...status });
});

// List all downloads
app.get("/api/downloads", async (c) => {
  try {
    await mkdir(DOWNLOADS_DIR, { recursive: true });
    const files = await readdir(DOWNLOADS_DIR);
    const downloads = await Promise.all(
      files
        .filter((f) => f.endsWith(".gguf"))
        .map(async (f) => {
          const stats = await stat(join(DOWNLOADS_DIR, f));
          return {
            name: f,
            size: stats.size,
            sizeHuman: formatBytes(stats.size),
            path: join(DOWNLOADS_DIR, f),
          };
        })
    );
    return c.json(downloads);
  } catch {
    return c.json([]);
  }
});

// ============================================================================
// Ollama API
// ============================================================================

// List Ollama models
app.get("/api/ollama/models", async (c) => {
  try {
    const result = await runCommand("ollama", ["list"]);
    const lines = result.stdout.trim().split("\n").slice(1); // Skip header

    const models = lines.map((line) => {
      const parts = line.split(/\s+/);
      return {
        name: parts[0],
        id: parts[1],
        size: parts[2],
        modified: parts.slice(3).join(" "),
      };
    });

    return c.json(models);
  } catch (error) {
    return c.json({ error: "Failed to list Ollama models" }, 500);
  }
});

// Import GGUF to Ollama
app.post("/api/ollama/import", async (c) => {
  const body = await c.req.json();
  const { ggufPath, modelName } = body;

  if (!ggufPath || !modelName) {
    return c.json({ error: "Missing ggufPath or modelName" }, 400);
  }

  try {
    // Create Modelfile
    const modelfileContent = `FROM ${ggufPath}`;
    const modelfilePath = `/tmp/Modelfile-${Date.now()}`;
    await Bun.write(modelfilePath, modelfileContent);

    // Run ollama create
    const result = await runCommand("ollama", ["create", modelName, "-f", modelfilePath]);

    return c.json({ success: true, output: result.stdout });
  } catch (error: any) {
    return c.json({ error: error.message || "Failed to import model" }, 500);
  }
});

// Pull model from Ollama library or HuggingFace
app.post("/api/ollama/pull", async (c) => {
  const body = await c.req.json();
  const { modelName } = body;

  if (!modelName) {
    return c.json({ error: "Missing modelName" }, 400);
  }

  try {
    // Start pull in background
    const pullId = modelName;
    activeDownloads.set(pullId, { progress: 0, status: "pulling" });

    pullModel(pullId, modelName).catch(console.error);

    return c.json({ pullId, status: "started" });
  } catch (error: any) {
    return c.json({ error: error.message }, 500);
  }
});

// Delete Ollama model
app.delete("/api/ollama/model/:name", async (c) => {
  const name = c.req.param("name");

  try {
    await runCommand("ollama", ["rm", name]);
    return c.json({ success: true });
  } catch (error: any) {
    return c.json({ error: error.message }, 500);
  }
});

// ============================================================================
// Helpers
// ============================================================================

async function downloadFile(downloadId: string, url: string, outputPath: string) {
  try {
    activeDownloads.set(downloadId, { progress: 0, status: "downloading" });

    const response = await fetch(url);
    if (!response.ok) throw new Error(`HTTP ${response.status}`);

    const contentLength = parseInt(response.headers.get("content-length") || "0");
    const writer = Bun.file(outputPath).writer();

    let downloaded = 0;
    const reader = response.body?.getReader();

    if (!reader) throw new Error("No response body");

    while (true) {
      const { done, value } = await reader.read();
      if (done) break;

      writer.write(value);
      downloaded += value.length;

      const progress = contentLength ? Math.round((downloaded / contentLength) * 100) : 0;
      activeDownloads.set(downloadId, { progress, status: "downloading" });
    }

    await writer.end();
    activeDownloads.set(downloadId, { progress: 100, status: "completed" });
  } catch (error: any) {
    activeDownloads.set(downloadId, { progress: 0, status: "error", error: error.message });
  }
}

async function pullModel(pullId: string, modelName: string) {
  try {
    const proc = spawn("ollama", ["pull", modelName], { stdio: ["pipe", "pipe", "pipe"] });

    proc.stdout?.on("data", (data) => {
      const output = data.toString();
      // Parse progress from ollama output
      const match = output.match(/(\d+)%/);
      if (match) {
        activeDownloads.set(pullId, { progress: parseInt(match[1]), status: "pulling" });
      }
    });

    proc.stderr?.on("data", (data) => {
      const output = data.toString();
      const match = output.match(/(\d+)%/);
      if (match) {
        activeDownloads.set(pullId, { progress: parseInt(match[1]), status: "pulling" });
      }
    });

    await new Promise<void>((resolve, reject) => {
      proc.on("close", (code) => {
        if (code === 0) {
          activeDownloads.set(pullId, { progress: 100, status: "completed" });
          resolve();
        } else {
          activeDownloads.set(pullId, { progress: 0, status: "error", error: `Exit code ${code}` });
          reject(new Error(`Exit code ${code}`));
        }
      });
    });
  } catch (error: any) {
    activeDownloads.set(pullId, { progress: 0, status: "error", error: error.message });
  }
}

function runCommand(cmd: string, args: string[]): Promise<{ stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const proc = spawn(cmd, args);
    let stdout = "";
    let stderr = "";

    proc.stdout?.on("data", (data) => (stdout += data));
    proc.stderr?.on("data", (data) => (stderr += data));

    proc.on("close", (code) => {
      if (code === 0) {
        resolve({ stdout, stderr });
      } else {
        reject(new Error(stderr || `Command failed with code ${code}`));
      }
    });
  });
}

function formatBytes(bytes: number): string {
  if (bytes === 0) return "0 B";
  const k = 1024;
  const sizes = ["B", "KB", "MB", "GB", "TB"];
  const i = Math.floor(Math.log(bytes) / Math.log(k));
  return `${(bytes / Math.pow(k, i)).toFixed(1)} ${sizes[i]}`;
}

// ============================================================================
// Start server
// ============================================================================

console.log(`🚀 Ollama Model Manager running on http://localhost:${PORT}`);

export default {
  port: PORT,
  fetch: app.fetch,
};
