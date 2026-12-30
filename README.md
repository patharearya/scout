[![Scout demo: answering a permission request from another tab, then hearing when Claude Code finishes in VS Code](docs/demo.gif)](https://patharearya.github.io/scout/scout-demo.mp4)
*44-second demo. Scout is really running; the pages and editor are recreated. [Watch it with sound](https://patharearya.github.io/scout/scout-demo.mp4).*

# Scout

A small creature in the corner of Chrome that tells you when Claude needs you.

## Why I made it

I'd send Claude a prompt, switch tabs, and miss that it had finished or was stuck waiting for permission. The only way to know was to keep switching back. Now Scout tells me.

## What it does

| Claude is... | Scout... |
| --- | --- |
| Working | Bobs along to its headphones |
| Finished | Opens its mouth and says "Finished!" |
| Asking something | Says "I have a question!" |
| Waiting for permission | Shows the request with **Yes** and **No**, so you can answer without switching tabs |
| Not running | Sleeps |

It also:
- handles several chats at once and names the one that needs you
- stays quiet if you're already looking at that chat
- floats on top of other apps if you want
- lets you use your own pictures as the creature: normal, talking and sleeping

## Install

1. Download this repo (**Code** > **Download ZIP**) and unzip it somewhere you'll keep it.
2. Open `chrome://extensions` and turn on **Developer mode**.
3. Click **Load unpacked** and pick the `scout` folder inside, the one with `manifest.json`.

To float Scout above other apps, hover over it on claude.ai and click **Keep on top of all apps**. Keep that Claude tab open.

## Use it with Claude Code in VS Code (optional)

Scout can also tell you when Claude Code finishes in VS Code or a terminal, while you're in Chrome. You need [Node.js](https://nodejs.org) installed.

1. Open a terminal in the `scout` folder and run `node claude-code/setup.js`.
2. Restart VS Code.
3. Send Claude Code a prompt and switch to Chrome.

Click Scout's toolbar icon to check that **VS Code alerts** says "Connected". To undo it, run `node claude-code/setup.js --remove`.

Setup adds a few hooks to your Claude settings and keeps a backup next to them. The hooks report to a small helper that runs only on your computer. It passes on folder names and whether Claude is working, done or waiting, never your prompts, code or replies.

You answer questions and permission requests in VS Code, not in Scout. **Go to VS Code** in the bubble takes you there. On Windows, Scout also stays quiet about anything you've already seen in VS Code.

If Claude is waiting for background agents, Scout keeps looking busy and says "Finished!" only when the last one is done.

## Safety and privacy

- **Yes only allows something once.** It never presses "Always allow".
- **No blind approvals.** If a request is too long for the bubble, or its action can't be read, Scout sends you to Claude instead of showing Yes and No.
- **It checks before pressing.** The request in Claude must still match the one you saw.
- **Websites can't read the bubble or press its buttons.**
- **Nothing leaves your computer.** There's no server and no tracking. Chrome asks for access to all websites because Scout appears on every page.

## How it works

| File | Job |
| --- | --- |
| `detect.js` | Reads the claude.ai page to tell if Claude is working, done, asking or waiting |
| `background.js` | Tracks every Claude tab and decides what to show |
| `buddy.js` | Draws the creature and its speech bubble |
| `creature.js`, `trim.js` | Handle your own pictures |
| `popup.js`, `sound.js` | Settings and sounds |
| `claude-code/` | The optional helper for VS Code and the terminal |

It's plain JavaScript with no build step and no libraries.

## Bugs only the real site showed

- **"That didn't go through" when it had.** Scout waited for the permission box to close, but Chrome pauses animations in background tabs, so the box stayed on the page. Now it also checks whether Claude's reply moved on.
- **A permission request with no action.** The bubble said "Claude wants to use from Google Drive". The action's name is itself a button, and I was removing all button text.
- **Missed questions.** A list of ten questions followed by a normal sentence counted as finished. Now it checks lists near the end too.

## Limits

- It reads Claude's web page, so a redesign can break it. The rules are at the top of `detect.js`.
- Telling a question from a finished reply is a guess based on the text.
- It works with claude.ai in Chrome, in English, and with Claude Code if you set that up. It can't see normal chats in the Claude desktop app.
- Chrome doesn't let extensions draw on its own pages, such as the new tab page. You get a computer notification there instead.

## Tests

```
npm install
npx playwright install chromium
npm test
```

This loads the extension into Chromium and runs it against a mock Claude page.

---

Built with Claude. Unofficial, and not made by or connected to Anthropic. MIT licensed, see [LICENSE](LICENSE).
