# Automation Recipes

Recipes are **saved deterministic automation** for browser and desktop workflows: the same steps, tools and checkpoints every time.

## Recipes vs the planner loop

| Use a recipe when… | Use the planner loop (`computer action="task"`) when… |
|---|---|
| The user asks to save, reuse or schedule a workflow | You are doing interactive, visual or exploratory screen work |
| The path is known and repeatable, with stable controls or APIs | The screen may change and the agent needs to observe and adapt |
| Steps must be exact, auditable and cheap to replay in batch or from cron | A model should decide the next action and verify it on fresh screenshots |
| You want project/user-scoped automation scripts to share | It is a one-off task — no saved artifact is needed |

Explore and solve first with normal tools or the planner loop; write a recipe only once the workflow is clearly worth repeating or the user explicitly asks for one. Never auto-author a recipe for a one-off task.

When you do create a recipe, the flow is:

1. Confirm the URL, stable controls, tools and checkpoints by actually doing the work once (planner loop or direct browser/computer tools).
2. Write one `recipe` script that performs the repeatable steps.
3. Delegate only the expensive judgments — reading a screenshot, picking the right option, checking whether the page is ready — to local models with `models.chat` and `models.classify`.
4. Verify the outcome inside the script from fresh state before returning success.

Recipes run in the same QuickJS sandbox as `codemode`. Every action goes through the session's normal tool pipeline (`ctx.executeTool`), so tool validation, permission prompts, and the session record still apply. Scripts have no direct filesystem, network, process, or driver access.

## Tool

`recipe` is active by default. Its parameters:

- `action` — `run` (default when `code` or `name` is present), `save`, `list`, `show`, or `delete`.
- `name` — recipe name (`letters`, `digits`, `-`, `_`; max 64 characters).
- `code` — JavaScript source. Required for `save`; optional inline source for `run`.
- `args` — JSON object made available to the script as `args`.
- `scope` — `project` (default) or `user`; the default can be changed in settings.

## Settings

Recipes are configured in `settings.json` under `recipe` (Capabilities → Recipes in the desktop app):

| Setting | Default | Meaning |
|---|---|---|
| `recipe.enabled` | `true` | Allow the `recipe` tool to list, save, run, show or delete recipes. When off, the tool refuses calls with an explicit settings message. |
| `recipe.models` | `true` | Expose `models.chat` and `models.classify` inside recipe scripts. Turn off to run only browser/desktop actions and other tools. |
| `recipe.defaultScope` | `"project"` | Where `recipe save` writes when `scope` is omitted: `project` (`.a-coder-cli/recipes`) or `user` (`~/.a-coder/cli/agent/recipes`). |
| `recipe.chatModel` | blank | Local chat/vision model used when `models.chat` omits the model, as `provider/modelId`. Blank picks the first available keyless local model. |
| `recipe.decisionModel` | blank | System One decision model used when `models.classify` omits the model, as `provider/modelId`. Blank falls back to `decisions`, then the first available decision model. |

Scripts can still pass an explicit model object to override the settings for one call. Settings changes apply to the running session after the next turn (or immediately when changed from Settings in the desktop app).

Saved recipes live at:

- project: `<cwd>/.a-coder-cli/recipes/<name>.js`
- user: `~/.a-coder/cli/agent/recipes/<name>.js`

Project recipes win over user recipes with the same name. A saved script can start with a codemode options line; `args` is injected after it:

```js
// @options: {"max_output_tokens": 4000, "timeout_ms": 120000}
const url = args.url ?? "https://example.com";
```

## Portable browser helpers

`browser.*` auto-detects either:

- `chrome-devtools` — the Chrome DevTools MCP server (Chrome over CDP)
- `desktop-browser` — the desktop browser panel's MCP server

Call `await browser.use("chrome")` or `await browser.use("desktop")` to pin a backend for the rest of the script; `await browser.use("auto")` restores detection. Chrome is the default when both are connected. When Chrome DevTools MCP has more tools than the first-class budget and is exposed through its `mcp_chrome-devtools` gateway stub, `browser.*` detects and drives the gateway automatically.

| Helper | Result |
|---|---|
| `await browser.available()` | `{ browsers, default, selected, desktop }` |
| `await browser.use(name?)` | pins `auto`, `chrome`, `desktop`, or a full backend id |
| `await browser.open(url, { newTab? })` | navigates the active page |
| `await browser.snapshot({ fullPage?, verbose?, ref? })` | observation with normalized `elements` |
| `await browser.find(query, { role?, limit?, fullPage? })` | observation plus `matches` array |
| `await browser.click(ref)` | clicks an element ref from the latest snapshot |
| `await browser.clickAt(x, y)` | viewport-pixel click (Chrome requires its `click_at` tool) |
| `await browser.fill(ref, text, { submit? })` | replaces a field value and optionally presses Enter |
| `await browser.type(ref, text, { submit? })` | alias of `fill` |
| `await browser.select(ref, value)` | selects a dropdown option |
| `await browser.press(key)` | presses a key or chord |
| `await browser.scroll(direction?)` | scrolls `down`, `up`, or `top` |
| `await browser.screenshot({ fullPage? })` | observation whose `image` is an image block |
| `await browser.evaluate(expression)` | evaluates a JavaScript expression in the page |
| `await browser.tabs()` | lists tabs/pages |
| `await browser.waitFor(text, { timeoutMs?, visible? })` | waits for text, then returns a snapshot |

Browser observations have this shape:

```ts
interface BrowserObservation {
  backend: "chrome-devtools" | "desktop-browser";
  ok: boolean;
  text: string;                       // readable page/action text
  images: ImageContent[];             // usually zero or one screenshot
  image: ImageContent | null;         // images[0]
  elements: Array<{
    ref: string;                      // uid=... for Chrome, [rN] for desktop
    role: string;
    name: string;
    state: string;
    disabled?: boolean;
  }>;
  payload?: unknown;                  // structured payload when the backend supplied one
}
```

Refs are snapshot-scoped. Take a fresh snapshot after an action and resolve the control again with `browser.find(...)` instead of reusing a stale ref when the page may have changed.

## Desktop helpers

`desktop.*` wraps the cua-driver `computer` tool and preserves screenshots.

| Helper | Result |
|---|---|
| `await desktop.available()` | whether the `computer` tool is active |
| `await desktop.capture({ app?, mode?, pid?, window_id? })` | observation with screenshot and numbered `elements` |
| `await desktop.act(action, options?)` | any single `computer` action |
| `await desktop.batch(steps, options?)` | `run_steps`: 1–16 input actions on one captured target in order |

`desktop.batch` stops on the first failed step; earlier inputs are not undone. Pass `{ capture_after: true }` to take one fresh capture after the last step. Each step is checked with the same hard blocks and target guards as a normal `computer` call.

Besides input actions, a batch step can be a **state checkpoint**: `{ action: "expect" | "wait_for", state, element | label, timeout_ms? }`, where `state` is `selected` / `unselected` / `checked` / `unchecked` / `expanded` / `collapsed`. The checkpoint captures fresh accessibility state and fails the batch closed when the control is missing, the driver does not report that state, or the state does not match — so a recipe can assert a checkpoint (for example `wait_for checked` on a toggle before continuing) instead of trusting that a click landed. `expect` checks once; `wait_for` polls until `timeout_ms` (default 4000). See [computer use](./computer-use.md) for the full checkpoint contract.

## Local models

Both helpers use the session's model registry credentials and enforce local providers for `models.chat`. When the model argument is omitted, they use the recipe settings described above.

### `models.chat(model, prompt, options?)` / `models.chat(prompt, options?)`

Runs a local chat model (Ollama, LM Studio, llama.cpp, Unsloth, vLLM, SGLang) one-shot. Chat calls from scripts are local-only; cloud chat providers are rejected so a recipe cannot silently spend cloud tokens. Pass a model to override the recipe default:

```js
const shot = await browser.screenshot();
const reply = await models.chat(
  'Is the sign-in form visible? Reply with JSON only: {"visible": true|false, "submitLabel": string}',
  { system: "You inspect browser screenshots for an automation script.", images: [shot.image], maxTokens: 160, temperature: 0 },
);
if (reply.stopReason !== "stop") throw new Error(reply.errorMessage ?? "local vision model failed");
const verdict = JSON.parse(reply.text.replace(/^```(?:json)?\s*|\s*```$/g, ""));
```

Options: `system`, `images` (one image block or an array), `maxTokens` (1–65536), `temperature` (0–2). Large images are downscaled for local vision models; `reply.imageNotes` carries the coordinate scale note when that happens.

The result has `text`, `stopReason`, `errorMessage?`, `usage?`, `provider`, `model`, `responseModel?`, and `imageNotes?`.

### `models.classify(model, context)` / `models.classify(context)`

Runs a local System One decision model (for example Ollama `tev1`) for fast typed judgments without a chat round trip. See [decision models](./decision-models.md) and [codemode](./codemode.md) for the context shape.

```js
const decision = await models.classify({
  state: { page: snapshot.text.slice(0, 4000), vision: reply.text },
  questions: {
    next: {
      type: "choice",
      instructions: "What should the recipe do after the sign-in click?",
      criteria: {
        fill: "The sign-in form is visible and ready",
        stop: "Unexpected page, blocked, or not ready",
      },
    },
  },
});
if (decision.stopReason !== "stop") throw new Error(decision.errorMessage ?? "decision model failed");
if (decision.answers.next.choice === "stop") return { ok: false, reason: "Sign-in form not ready" };
```

## Example: scope once, replay cheaply

```js
const url = args.url;
const email = args.email;
await browser.open(url);
await browser.waitFor("Sign in", { timeoutMs: 10000 });

const link = await browser.find("sign in", { role: "link", limit: 3 });
if (link.matches.length !== 1) return { ok: false, reason: "sign-in link is ambiguous", matches: link.matches };
await browser.click(link.matches[0].ref);
await browser.waitFor("Email", { timeoutMs: 10000 });

const snapshot = await browser.snapshot();
const emailField = snapshot.elements.find((element) => element.role === "textbox" && /email/i.test(element.name));
if (!emailField) return { ok: false, reason: "email field not found" };

const shot = await browser.screenshot();
const vision = await models.chat("Is a password field visible? Reply JSON only.", {
  images: [shot.image],
  maxTokens: 80,
  temperature: 0,
});

await browser.fill(emailField.ref, email);
const decision = await models.classify({
  state: { url, inspection: vision.text },
  questions: {
    continue: {
      type: "bool",
      instructions: "Is the form ready for the password step?",
      criteria: { true: "Email accepted and password field expected", false: "Blocked or error shown" },
    },
  },
});
if (decision.answers.continue.probability < 0.8) return { ok: false, reason: "password step not ready", vision: vision.text };
return { ok: true, emailFilled: true };
```

## Local test models

A minimal Ollama setup for developing recipes:

```bash
ollama pull tev1:4b-nvfp4
ollama pull lfm3-vl:2b-nvfp4
```

`lfm3-vl:2b-nvfp4` is discovered as a local chat/vision model. `tev1:4b-nvfp4` advertises Ollama's `decision` capability and is discovered as a classifier model without a catalog release.

Use `await models.getAvailableOfType("chat", "ollama")` and `await models.getAvailableOfType("classifier", "ollama")` to see installed local models at runtime.
