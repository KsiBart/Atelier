# Using Atelier from agents and scripts

Atelier's local API is open to any program on this Mac: an AI agent, a script, a shortcut. Jobs go into the same queue as the app's, show live in the app, land in the Gallery, and run one at a time. Atelier (or `uv run python -m atelier.app --server`) must be running.

## MCP: for Claude Code, Codex, Cursor and other agents

```bash
claude mcp add --scope user atelier -- uv --directory ~/Documents/Atelier run atelier-mcp
```

Other agents: add an MCP server with the command `uv --directory <path to this repo> run atelier-mcp` (stdio).

| Tool | Does |
|---|---|
| `generate_image(prompt, width, height, count, negative_prompt, seed, steps, model, image_path, strength)` | 1–8 PNGs; `image_path` = image to image from a local file |
| `generate_video(prompt, seconds, width, height, fast, negative_prompt, seed, image_path)` | 2–10 s MP4 with sound; `image_path` = start image |
| `list_models()` | what is installed |

Each call waits for the result, reports progress, and returns `{job_id, files, seed, seconds}` with absolute paths. If the agent cancels the call, the job is cancelled too.

## REST

The address is in `~/Library/Application Support/Atelier/server.json` (`{"url": "http://127.0.0.1:<port>"}`), written at every start; the app window picks a new port each launch unless Settings → App → Port is set. `--server` uses 7860.

```bash
URL=$(python3 -c 'import json,os;print(json.load(open(os.path.expanduser("~/Library/Application Support/Atelier/server.json")))["url"])')
JOB=$(curl -s $URL/api/jobs -H 'Content-Type: application/json' \
  -d '{"kind":"image","model":"qwen-image-2.1","params":{"prompt":"a lighthouse at dusk","width":1360,"height":768}}' | jq -r .id)
curl -s "$URL/api/jobs/$JOB?wait=600" | jq .files      # waits until done, then lists the PNG paths
```

| Call | |
|---|---|
| `POST /api/jobs` `{kind, model, params}` | queue a job; `kind` is `image`, `video` or `faceswap` |
| `GET /api/jobs/{id}?wait=S` | the job, waiting up to S seconds (max 600) for it to finish; `files` = absolute output paths |
| `POST /api/jobs/{id}/cancel` | cancel |
| `PUT /api/uploads/{name}` (raw body) | upload an input file, returns `{name}` to use as `params.image` / `source` / `target` |
| `GET /api/models` | catalog and install state |

Image params: `prompt, negative_prompt, width, height, count (1-8), steps, guidance, seed, image, strength`. Video params: `prompt, negative_prompt, width, height, fps, frames (seconds × fps + 1), fast, seed, image`. The full route list is at the top of `atelier/server.py`.

## Security

The API listens on 127.0.0.1 only, so nothing on the network can reach it. Requests that carry another site's `Origin` are refused, so a web page in your browser cannot start jobs. Any program running as you on this Mac can use it, the same as it could use your files.
