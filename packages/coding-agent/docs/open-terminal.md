# Open Terminal sandbox

[Open Terminal](https://github.com/open-webui/open-terminal) is a self-hosted REST API for a sandboxed computer: commands, files, a browser and a desktop. A-Coder can attach to one and expose it to the agent as the `sandbox_*` tools.

The sandbox is a **separate computer**, not the local project. The agent's `bash`/`read`/`edit` tools still operate on this machine; the sandbox tools only see the Open Terminal filesystem. That separation is deliberate: an existing Open WebUI terminal has its own `/home/user`, and pretending it is the project would make approvals and diffs lie about what is being changed.

## Configure

In settings.json:

```json
{
  "openTerminal": {
    "enabled": true,
    "url": "http://127.0.0.1:8000",
    "workspace": "/home/user"
  }
}
```

| Key | Meaning |
| --- | --- |
| `openTerminal.enabled` | Activate the sandbox tools. Needs a URL. |
| `openTerminal.url` | Base URL of the server. `OPEN_TERMINAL_URL` overrides it. |
| `openTerminal.workspace` | Working directory applied inside the sandbox. Blank uses the server default. |

The API key is **not** a settings value. Put it in `OPEN_TERMINAL_API_KEY`, or from the desktop’s Capabilities → Sandbox card, which writes `<agentDir>/open-terminal.json` with mode `0600`. The key grants command and file access inside the sandbox; treat it like a shell password.

Changing the connection takes effect immediately. The tools are removed from the tool list while the connection is off, so the model is never told about a sandbox it cannot reach.

## Tools

| Tool | What it does |
| --- | --- |
| `sandbox_command` | Run a command. Foreground runs stream output and return the exit code; `background: true` returns a process id. |
| `sandbox_process` | List processes, read output from an offset, send input, or kill one. |
| `sandbox_read` | Read a text file, or view an image. |
| `sandbox_write` | Write a file (parent directories are created). |
| `sandbox_edit` | Replace exact text; applies every edit in order, fails before writing if a target is missing or ambiguous. |
| `sandbox_files` | List, glob, grep, search names, or rank name+content matches. |
| `sandbox_browser` | List tabs, get an accessibility snapshot, take a screenshot, or run a batch of browser actions. |
| `sandbox_desktop` | Screenshot the sandbox desktop, or run a batch of mouse/keyboard actions and get the final screenshot. |

Paths are sandbox paths. A batch of browser/desktop actions stops at the first failure and does not roll back; inspect a fresh screenshot or snapshot before retrying.

`permissionMode` applies normally: `sandbox_command`, `sandbox_write` and `sandbox_edit` are mutating, so `ask` mode prompts and `read-only` mode refuses them. `sandbox_read` and `sandbox_files` are read-only and run without a prompt in `auto` mode.

## Running a local sandbox

The desktop’s Capabilities → Sandbox card can pull `ghcr.io/open-webui/open-terminal` and run a container with a generated key. By hand:

```bash
docker run -d --name open-terminal --restart unless-stopped \
  -p 127.0.0.1:8000:8000 \
  -v open-terminal:/home/user \
  -e OPEN_TERMINAL_API_KEY=your-secret-key \
  ghcr.io/open-webui/open-terminal:latest
```

`latest` includes the browser, desktop, Python, Node and build tools. `slim` and `alpine` are terminal-and-files only. Bind the port to localhost (or put TLS in front): the key is the only thing protecting the sandbox.

## Request shapes

The client speaks the documented OpenAPI endpoints with `Authorization: Bearer <key>` and `x-session-id: <A-Coder session id>`; the session header keeps command cwd and processes scoped to one chat. The desktop passes the same URL and key; the engine probes `/health` and `/api/config` for status and feature flags.
