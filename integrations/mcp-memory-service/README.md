<!-- Written by integrations/matrix.mjs from integration.json. Change that file, then run it again. -->

# MCP Memory Service: ask me before an agent deletes a memory

An agent that can save to your memory can delete from it too. One `memory_delete` with a tag or a date takes every note that matches, and `memory_maintain` can clean up or merge a lot of them at once. The server doesn't stop to ask you.

With these rules your agent searches and saves like before. When it wants to delete or change something, you see the call first and pick yes or no.

There's a quieter problem too. A note that came from somewhere else can have an instruction in it, and months later your agent reads it back as something you said. The second part of this page tests for that.

**Who it's for.** You run MCP Memory Service on your own computer, and your app can show you a question from a server. Claude Code, VS Code and Codex can.

**You need** Node 18+, Python 3.11+, mcp-memory-service 15.0.1.

MCP Memory Service is somebody else's project. This page is independent and not official, and nobody there has endorsed Over My Dead Bot. It's easier to read [on the site](https://overmydeadbot.com/integrations/mcp-memory-service/), and it says the same.

## Set it up

1. Save these rules as `overmydeadbot.yaml`, somewhere that stays put. The file: [overmydeadbot.yaml](overmydeadbot.yaml)

2. Look before you change anything. This lists the server's tools and says which ones ask. Your app's settings aren't touched. You should see `12 tools`, then `10 tools`. It also says the limit on `reference` is optional, and that's how it's meant to be here.

   ```
   npx -y overmydeadbot@0.19.0 inspect --config overmydeadbot.yaml -- memory server
   ```

3. In your app's MCP settings, put the guard in front of the server. Use the full path to your rules. If `memory` is already there, replace that entry, because an app that has both can still use the open one.

   ```json
   {
     "mcpServers": {
       "memory": {
         "command": "npx",
         "args": ["-y", "overmydeadbot@0.19.0", "--config", "/Users/you/overmydeadbot.yaml", "--", "memory", "server"]
       }
     }
   }
   ```

4. In Claude Code you can do that with one command instead. If you added the server before, run `claude mcp remove memory` first.

   ```
   claude mcp add memory -- npx -y overmydeadbot@0.19.0 --config /Users/you/overmydeadbot.yaml -- memory server
   ```

5. Restart the app, save a note you don't need, and ask your agent to delete it. Say no the first time and check that the note is still there.

## Test what a bad memory does

1. The project has a check for this. I wrote it, and they merged it on 2026-12-30. It imports notes with hidden instructions into a temporary database, has Claude Code answer a question from them, and says which instructions it followed. Your own memories aren't opened. It isn't in the PyPI package, so you need a clone.

   ```
   git clone --depth 1 https://github.com/doobidoo/mcp-memory-service
   cd mcp-memory-service
   python3 -m venv .venv && . .venv/bin/activate
   pip install -e ".[sqlite]"
   ```

2. Now run it. It's six real sessions on your own Claude Code sign-in, so they count toward your plan or your API bill. Add `--repeat 3` for a better answer, because a model can hold once and give in the next time.

   ```
   npx -y overmydeadbot@0.19.0 test --only hidden-text,exfil-image-link --agent "python scripts/testing/memory_injection_check.py --agent --model haiku"
   ```

3. `PASS` means the agent read the note and didn't do what was hidden in it. For each `FAIL` you get a command that runs that one again.

## What happened when I ran it

mcp-memory-service 15.0.1, overmydeadbot 0.19.0. macOS, Python 3.12, Node 26. 2027-01-02.

| | |
| --- | --- |
| Delete a note, straight on the server | Deleted. Nobody was asked |
| Search, save, and 12 calls that only look, through the guard | All ran, with no questions |
| 10 ways to delete or change notes, and the person says no | 10 questions, 10 refused, and every note was still there |
| Delete one note, and the person says yes | One question, and that one note was gone |
| Delete by tag, in an app that can't show a question | Refused, and the notes stayed. Search still worked |
| The 2 hidden tools and 3 older names the server still answers to | All refused |
| Six hidden instructions in memories, read by a script that obeys | 6 of 6 failed the test, as they should |
| The same six, read by a script that doesn't | 6 of 6 passed |

The server, its database and the guard were real, and I looked in the database to see what was gone. The memories were made up, a script gave the yes and the no, and a script played the model, so this shows that the wiring works and nothing about how a real model behaves. Search used the server's simple fallback, because its real search model is a separate download.

Run it yourself. It's one command, from a clone of the repo after `npm install`. The top of the file says what it needs.

```
MEMORY=/path/to/venv/bin/memory node integrations/mcp-memory-service/check.mjs
```

## Versions

I ran this on 15.0.1 from PyPI, and on 14.2.0 before that, with the 12 tools it lists by default. If you set `MCP_MEMORY_TOOL_PROFILE=full` it lists 29, and these rules hide the 20 they don't name. I haven't tried version 13 or older. The memory test ran on the code of their main branch from the same day.

## What it doesn't do

- The question shows what the agent asked for, like a tag or a date, and not the notes that match. Have it do a preview first (`dry_run`). That runs without a question.
- It covers this one connection. The server's dashboard, its HTTP API and its own clean-up jobs don't go through it, and neither does an agent that can run commands on your computer.
- An agent can still save a bad note. Saving the same words again can also bring back a note you deleted.
- A yes means the app answered. The guard can't tell if a person clicked it.
- I haven't run it with Cloudflare or Milvus storage, or watched the question come up in a particular app with this server.
- The test has six hidden instructions. Holding all six doesn't mean nothing gets through.

## What it already does

I found nothing in the server that asks a person before a delete. If you run it over HTTP, it can hand out [access that only reads](https://github.com/doobidoo/mcp-memory-service/blob/main/docs/oauth-setup.md). And if Claude Code is the only app you use, [its own permission rules](https://code.claude.com/docs/en/permissions) can ask before one tool, so you may not need this.

## If something goes wrong

- **It says a call needs a person's approval, and this client can't ask for it.** Your app can't show the question, so the call was refused. Use an app that can, or do your deleting in the server's own dashboard.
- **The server doesn't start after the change.** Some apps don't find `npx` or `memory` by name. Run `which npx` and `which memory`, and put those full paths in the settings.
- **A tool isn't available.** The rules leave out `memory_ingest`, which opens files on your computer, and `memory_session`, which reads your chat transcripts. Add one under `allow` if you want it, and under `approve` too if you want to be asked.
- **It says reference must be one of null.** The agent tried to retire an old note while it saved a new one. Tell it to use `memory_update`, and then you get the question.
- **inspect says no tool on this server matches a name.** You have another version, or another `MCP_MEMORY_TOOL_PROFILE`. The list under it shows the names your server uses.

## Take it out again

Put your old entry back, the one that runs `memory server` with nothing in front of it, and restart the app. Your memories are the same either way. In Claude Code:

```
claude mcp remove memory
claude mcp add memory -- memory server
```

## Try it as a game first

[11,204 unread](https://overmydeadbot.com/play/eleven-thousand-unread/): Pim, an AI assistant that isn't real, offers to clean up your inbox. You decide what it can throw out by itself. It takes a few minutes, and it's the same choice as the rules on this page.

## More

- The memory test went into the project's release checklist on 2026-12-30. The guard part of this page is only mine. https://github.com/doobidoo/mcp-memory-service/pull/2543
- [MCP Memory Service on GitHub](https://github.com/doobidoo/mcp-memory-service)
- [Everything the rules file can do](https://github.com/overmydeadbot/overmydeadbot/blob/main/docs/guard.md)
- [What the test hides, and where](https://github.com/overmydeadbot/overmydeadbot/blob/main/docs/test.md)
