# Local AI for the dashboard, on any device

Your models run on this PC (RTX 3060 12 GB, 32 GB RAM). The dashboard on your phone,
laptop, or this PC sends requests here over a private link, and this PC's GPU answers.

```
phone / laptop browser ──HTTPS (Tailscale, your devices only)──▶ this PC
   dashboard page                                                 gateway.mjs :11435 (token, CORS, chat only)
   runs the tools on its own data                                   └─▶ Ollama :11434 ─▶ gemma4:26b on the GPU
```

## Recommended model

Measured on this PC with `node local-ai/benchmark.mjs`, using dashboard tool-calling prompts (run it again after installing new models):

| Model | Tool calls right | Speed | Notes |
|---|---|---|---|
| **gemma4:26b** (default) | 6/6 | ~57 tok/s, 3–7 s per reply | Best answers. Mixture-of-experts, so it stays fast even though ~20% runs on the CPU. The first reply after it unloads takes ~30 s while it loads. |
| gemma4:12b | 6/6 | ~90 tok/s, ~1 s per reply | Fully on the GPU. Pick it for speed. |
| qwen3.5:9b | 6/6 | ~57 tok/s | Good backup. |
| ministral-3:14b | 3/6 | ~25 tok/s | Its tool calls come back in the wrong format; avoid. |

The gateway keeps the model loaded for 30 minutes after the last request.

## One-time setup

1. **Start the gateway at sign-in.** In PowerShell:
   ```powershell
   powershell -ExecutionPolicy Bypass -File "$HOME\OneDrive\Desktop\Dashboard\Dsashboard\local-ai\setup.ps1"
   ```
   This registers a hidden task called "WIT Dashboard AI gateway", starts it, and prints a pairing link.
   On this PC alone, that is enough: open the link and you're connected.

2. **Reach it from your other devices (Tailscale, free):**
   - Install it on this PC with `winget install Tailscale.Tailscale`, sign in, and turn on
     **HTTPS certificates** in the Tailscale admin console (DNS page).
   - Install the Tailscale app on your phone or laptop and sign in with the same account.
   - Run `setup.ps1` again. It publishes the gateway at `https://<this-pc>.<tailnet>.ts.net`,
     visible only to devices signed in to your Tailscale account, and prints a new pairing link.

3. **Pair each device.** Open the pairing link on the device and confirm. The link holds the
   address and the access token in its `#` fragment, which never reaches a server. Or enter
   them manually in Settings → Assistant → Local.

Print the link again with `node local-ai/gateway.mjs --pair`. Change the token (which un-pairs
every device) with `--rotate`. Remove everything with `setup.ps1 -Remove`.

## What the assistant can do

You can talk to it from the Assistant panel or straight from the **Quick add** bar on Home:
questions and requests ("what's new in my email?", "hide the inbox from my brief") go to the
assistant and the answer appears under the bar, while captures ("essay due friday", "$12
lunch") are still added instantly. Start with `+` to always add, or `?` to always ask.

- **Always (read):** your calendar for any date range (classes, events, deadlines), tasks,
  deadlines, quick links, the daily brief, budget transactions, and searching and reading
  loaded email.
- **With "Allow changes" on** (button under the assistant's message box):
  - add or delete calendar events, including repeating ones
  - add deadlines and tasks, and complete tasks
  - add, edit and remove quick links, including their **icon image**
  - change the daily brief: show or hide its sources, pin or clear a note at the top
  - log spending or income in the budget
  - put a reply draft into an email's composer

  Each reply lists what it changed, with **Undo changes**.
- **Never:** send email, delete mail, or touch grades or other settings. Sending still goes
  through the normal review-and-send dialog.
- If the assistant read email text during a reply, any change it then wants to make asks
  you first. Email can contain instructions written to trick an AI.

Each device runs the tools against the dashboard data in its own browser. To keep devices in
step, use the dashboard's encrypted sync (links, events, deadlines and tasks are included).

## Security notes

- The gateway listens on 127.0.0.1 only. Nothing is opened on your Wi-Fi or the internet. Tailscale
  carries traffic only between your own signed-in devices.
- Every request needs the token. Only `/api/chat`, `/api/show`, `/api/tags`, `/api/ps` and
  `/api/version` are forwarded, so pulling, deleting or creating models is refused. Only the
  dashboard's origins are allowed by CORS (edit `origins` in `%APPDATA%\wit-ai-gateway\config.json`).
- The token is stored in each paired browser as `wit_ai_local_token`. Backups and sync never include it.
