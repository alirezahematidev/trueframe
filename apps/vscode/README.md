# Trueframe

**From a Figma link to a checked change.** Paste a link into your coding agent. Trueframe tells the
agent what the design is about, finds the component in your app that it belongs to, and measures
the result on the running page. You watch all of it live, beside your code.

## How it works

1. **Install the extension.** It connects your agent by itself. No configuration, no Node to install.
2. **Add your Figma token** when it asks, or with **Trueframe: Set Figma Token**.
3. **Start a new conversation** with your agent, paste the link of a design, and say what you want.

When the agent starts on the design, the dashboard opens in a panel and follows it:

- what the design is, its states, and what the designer wrote beside them
- which files may be meant, which the agent chose, and why
- what changed in your code
- every state side by side with the design, with each difference named: type, colours, corners,
  sizes and spacing

At the end you see what matches, what still differs, and what was never checked.

## Agents

| Agent | How it is connected |
| --- | --- |
| Claude Code, in the editor or a terminal | Added for all your projects |
| Agent mode of VS Code | Offered in its list of MCP servers |
| Cursor | Added to its MCP servers |
| Others | **Trueframe: Copy MCP Configuration for Another Agent** |

A conversation that was open before does not know Trueframe yet. Start a new one.

## Settings

| Setting | Meaning |
| --- | --- |
| `trueframe.openDashboard` | Where the dashboard opens when an agent starts: `panel`, `browser` or `never` |
| `trueframe.connectClaudeCode` | Whether Claude Code is connected. Turning it off removes Trueframe there. |
| `trueframe.nodePath` | A Node 24 or newer to run with, instead of the one inside the editor |

## Needs

- macOS or Linux. On Windows, use WSL.
- A Figma token with `file_content:read`
- Your app running, so that a result can be measured on its page
- Chromium, which the extension offers to download once

## Your data

Everything runs on your computer. Your token goes to Figma's API only. Designs, screenshots and
reports are kept in `.trueframe` in your app, which Git leaves out. It is created when an agent first
works on a design there. Your agent sees what Trueframe tells it, and sends that to its own model.

Files are not written and scripts are not run by Trueframe until you allow it in the dashboard.

If something does not work, run **Trueframe: Check Setup** and look at the output of Trueframe.
