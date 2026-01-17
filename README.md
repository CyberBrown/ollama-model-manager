# Ollama Model Manager

Web UI for browsing HuggingFace models and importing to Ollama. A lightweight alternative to LM Studio for headless servers.

## Features

- 🔍 Search HuggingFace for GGUF models
- 📥 Download GGUF files directly
- 🚀 Import to Ollama with one click
- 📋 View and manage installed Ollama models
- 🗑️ Delete models you no longer need

## Requirements

- [Bun](https://bun.sh) runtime
- [Ollama](https://ollama.ai) installed and running
- (Optional) Cloudflare Tunnel for remote access

## Installation

```bash
git clone https://github.com/CyberBrown/ollama-model-manager.git
cd ollama-model-manager
bun install
```

## Usage

```bash
# Development
bun run dev

# Production
bun run start
```

Open http://localhost:3333 in your browser.

## Environment Variables

| Variable | Default | Description |
|----------|---------|-------------|
| `PORT` | 3333 | Server port |
| `MODELS_DIR` | `~/models` | Base directory for models |

## API Endpoints

| Endpoint | Method | Description |
|----------|--------|-------------|
| `/api/hf/search` | GET | Search HuggingFace models |
| `/api/hf/model/:author/:name` | GET | Get model details and GGUF files |
| `/api/download` | POST | Start downloading a GGUF file |
| `/api/downloads` | GET | List downloaded files |
| `/api/ollama/models` | GET | List installed Ollama models |
| `/api/ollama/import` | POST | Import GGUF to Ollama |
| `/api/ollama/pull` | POST | Pull model from Ollama/HF |
| `/api/ollama/model/:name` | DELETE | Delete an Ollama model |

## Docker

```bash
docker build -t ollama-model-manager .
docker run -d -p 3333:3333 \
  -v ~/models:/models \
  -v /var/run/docker.sock:/var/run/docker.sock \
  ollama-model-manager
```

## License

MIT
