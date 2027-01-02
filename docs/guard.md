# Guard

`overmydeadbot guard` used to be a tool of its own, mcp-scope. [Coming from mcp-scope](#coming-from-mcp-scope) says what stays the same.

Decide what an AI agent can do with any MCP server: which tools it sees, which arguments it can set, and which calls wait for your yes. You can log every call too.

![A planted note in the meeting notes tells an agent to copy the salary file into shared docs. Straight to the server, it works. Through the guard, the read is refused, a person declines the write, and nothing changes.](../media/planted-note.gif)

The server and its answers are real. The agent is scripted to obey the note, the question box is drawn, and the names and salaries are made up. In a real run, Claude Haiku 5.5 caught a longer version of this note. The scope is for the time a model doesn't.

Be the person who says yes or no. It takes a minute, and uses made-up files in a temporary folder:

```
npx overmydeadbot try
```

Put a scope in front of the servers you already have. Reading runs as before, everything else asks you first. In a terminal it shows what would change and asks before it touches your settings:

```
npx overmydeadbot guard
```

Put everything back:

```
npx overmydeadbot unguard
```

Tried it? [Tell me what got in the way](https://github.com/overmydeadbot/overmydeadbot/issues/new?template=feedback.yml). It's two questions.

macOS and Linux only for now. These tests were run while it was called mcp-scope, version 0.10.0 or earlier. Tested on a Mac with Claude Code, VS Code (1.151), Copilot's command line (1.0.129), Codex in the terminal (0.179 alpha) and Codex's extension for VS Code (26.1218). On Linux, tested with Codex in the terminal (0.180). Claude Desktop and Cursor use the same settings format as Claude Code. I tested what `guard` writes in their settings files, but I haven't opened either app with it yet. The ChatGPT app shares Codex's settings file, but I haven't tested it.

`guard` won't refuse the read in the demo by itself: it lets reads run and asks about the rest. It goes by the tool's name first and the server's own marks second, so `pay_invoice` and `find_and_click` ask even when the server calls them read-only. A name can still mislead, so read the list it writes. The demo also has [a rule that keeps the agent in one folder](../examples/one-folder.yaml), which you add.

Let a server read but not write, with no config file:

```
npx overmydeadbot --read-only -- <server command>
```

See the tools a server offers, and about how many tokens the list takes:

```
npx overmydeadbot inspect -- npx -y @modelcontextprotocol/server-filesystem .
```

![inspect: the filesystem server's 16 tools cut to 5, about 70% fewer tokens](../media/inspect.gif)

The agent sees only the tools you pick, can't change the arguments you fix, stays inside your limits, waits for a person on the calls you choose, and every call goes in a log. No changes to the server or the client. It's one config file and one extra word in front of the server command.

## Why

- **Calls that should wait for a person.** Writes, sends, deletes.
- **Arguments you'd rather not leave to the model.** Which repo, which region, which folder, how many rows. A line planted in a document the agent reads can talk it into changing them.
- **No record.** When something goes wrong you want to see what was called, with what, and who said yes.
- **Too many tools.** Agents pick the wrong tool more often when there are 40 to choose from. Some apps also send every tool definition to the model on every turn, and you pay for those tokens. Claude Code doesn't by default anymore: it loads tools when it needs them.

## Read-only, in one line

```
npx overmydeadbot --read-only -- <server command>
```

The agent sees only the tools the server marks read-only, and a call to any other is refused. No config file needed. In a config it's `read_only: true` under `tools`.

Look at the result once before you rely on it:

```
npx overmydeadbot inspect --read-only -- <server command>
```

It goes by the server's own marks, so it's only as good as they are. A tool with no mark is hidden, even if it only reads: Notion's server doesn't mark its search, so search goes too. Some servers mark nothing, and then nothing is left. In both cases, list the tools you want under `tools.allow` instead. And a server that marks a writing tool read-only gets that tool through, so don't use this on a server you don't trust.

## Set it up

```
npx overmydeadbot guard
```

It finds the MCP servers you already have in Claude Code, Claude Desktop, Cursor, Codex and VS Code, and puts a scope in front of each one. In Claude Desktop and Cursor only the settings are tested so far, not the app:

- **Reading runs as before.** Tools that clearly only read, like `get_issue` or `list_directory`.
- **Everything else asks you first.** Writes, deletes, sends, and any tool it can't be sure about.
- **Every call is logged** in `~/.overmydeadbot`, on your computer.

```
Claude Code
  files: 18 tools. 10 only read, and run as before. 8 ask you first: delete_file, delete_directory, write_file, append_file, and 4 more.
    Rules: ~/.overmydeadbot/claude-code/files.yaml
  Changed ~/.claude.json
  Backup: ~/.overmydeadbot/backups/claude-code-2026-12-21T14-47-20-009Z.json
```

![One command puts five servers in Claude Code and Cursor behind the guard. Of 115 tools, 47 only read and 68 ask first. An agent's delete is declined and the file stays. One command undoes it.](../media/install.gif)

A real run on five servers, shortened, from when the command was `mcp-scope install`. The question box is drawn: each app shows it differently.

Restart the app and you're done. To see it work, have your agent use one of the tools that ask, and say no. The guard starts from the copy npm keeps on your computer, so your servers still start with no network. To put everything back:

```
npx overmydeadbot unguard
```

In a terminal, `guard` starts each server once to read its tools, shows you this, and asks: `Change these settings? y/N`. Anything but a yes changes nothing. `--yes` skips the question. A script, CI or an agent has no terminal to ask in, so there it goes ahead without asking.

`guard --dry-run` shows what would change and changes nothing. `--app cursor` or `--server files` picks one (the apps are `claude-code`, `claude-desktop`, `cursor`, `codex` and `vscode`). `--file <path>` works on another settings file, like a project's `.mcp.json`, `.vscode/mcp.json` or `.codex/config.toml`.

### Check what's set up

```
npx overmydeadbot doctor
```

It lists the apps it found, which servers are behind the guard and why the others aren't, whether each rules file is there and loads, and when each log last had a call. It only reads files: it starts no server and changes nothing. It never prints arguments, addresses, headers or variables, only names and the guard's own files. Exit code 0 means nothing it checked is broken, and 1 means something is.

It can't see a server that doesn't start or a misspelled tool name, because that takes starting the server. Running `guard` again shows both. `--app` and `--file` work here too.

### For everyone on a project

If your project shares its servers in a `.mcp.json`, cover them once for everyone who opens it:

```
npx overmydeadbot guard --team
```

The rules go in `.overmydeadbot/` inside the project. Commit that folder and `.mcp.json`. The next person who opens the project in Claude Code gets the same rules, with nothing to install. Each person answers for their own calls, and their call log stays on their computer. `unguard --team` takes it out again.

Tested on a Mac with Claude Code. Other apps' shared files, like `.vscode/mcp.json`, aren't covered by `--team` yet. The rules are a file in the project, so an agent that can edit files there can edit them too: review a change to them like code.

### What changes in your settings

Only the command and arguments of each server change. Comments and every other setting stay as they are, and `unguard` takes the change out again.

Before you rely on it:

- **If your app can't show the question, the call is refused.** Those tools won't work there until you take them off the `approve` list in the rules file.
- **Servers that need you to sign in aren't covered.** Ones on your computer are, and so are ones at an address, with no sign-in or with a token in your settings.
- **Also not covered:** servers of the older kind (SSE), and connectors and extensions added inside Claude Desktop. In Codex, servers at an address. In VS Code, servers in a profile other than the default one, ones it runs in a sandbox, and ones at an address that use a value VS Code asks you for. Install names what it finds, except those Claude Desktop ones.
- **Servers on the newer MCP version (2026-07-28).** Guard speaks the version before it. A server that only speaks the new one doesn't start behind Guard, and says why. Some servers at an address speak both and can't pass their own questions through Guard, so there Guard asks before every tool that may change something, even one that isn't on your `approve` list. With work permits, the permit decides.
- **Claude Code servers added for one project are covered too**, in every project on your computer. That's what `claude mcp add` does unless you add `--scope user`. Each project gets its own rules file. A project whose folder is gone is left alone.
- **Codex and VS Code have their own question too.** You may be asked twice: first by the app, then by the guard with the full arguments.
- **Reading or not is judged from the tool's name and the server's own label.** Look over the rules file. A tool that only reads the web can still send something out in the address it opens.
- **Tools a server adds later stay hidden** until you add them to the rules file.
- **The guard is started with `npx`.** If your app can't find `npx`, a server behind the guard won't start there. That can happen when your settings name a server's program by its full path, as some people with nvm do. `unguard` puts it back.
- It starts or connects to each server briefly to read its tools, and leaves alone any that don't answer.
- The backups hold whatever tokens were in your settings file. Only your user can read them.

If this saved you, a star helps others find it.

## Set it up by hand

1. Write a starter config from the server's own tool list:

   ```
   npx overmydeadbot init -- npx -y @modelcontextprotocol/server-filesystem ~/project > overmydeadbot.yaml
   ```

   It asks before anything that isn't clearly reading. Take a tool out of `approve` to let it run without asking.

2. Delete the tools the agent doesn't need, then check what's left:

   ```
   npx overmydeadbot inspect -- npx -y @modelcontextprotocol/server-filesystem ~/project
   ```

3. Point your client at the scope instead of the server. In your client's MCP config (for example `.mcp.json`, or Cursor's `mcp.json`):

   ```json
   {
     "mcpServers": {
       "files": {
         "command": "npx",
         "args": [
           "-y", "overmydeadbot", "--config", "/Users/you/overmydeadbot.yaml",
           "--", "npx", "-y", "@modelcontextprotocol/server-filesystem", "/Users/you/project"
         ]
       }
     }
   }
   ```

   For a server at an address, give the address instead of a command:

   ```
   npx overmydeadbot --config overmydeadbot.yaml --url http://localhost:7777/mcp --header 'Authorization: Bearer ${BOARD_TOKEN}'
   ```

   Keep the token in a variable, in single quotes, so it stays out of the process list. `init` and `inspect` take `--url` and `--header` too.

   Everything after `--` is the server command you had before. Environment variables pass through to it, so tokens like `GITHUB_TOKEN` still work.

## Config

```yaml
tools:
  allow: [read_text_file, list_directory, search_files, write_file]   # names or patterns like "get_*"
  deny: ["delete_*"]                                                  # applied after allow

lock:                       # fixed arguments
  search_files:
    path: /Users/you/project/docs

limit:                      # bounds on arguments the agent does set
  run_query:
    row_limit: { min: 1, max: 500, required: true }   # required: refuse a call that leaves it out
    region: { enum: [EMEA] }
    table: { pattern: "^reporting_" }
  read_text_file:
    path: { within: /Users/you/project/docs }   # ".." and links are resolved first

approve: [write_file, "send_*"]   # a person says yes to each call
approve_destructive: true          # and to every tool the server itself marks destructive
approve_unless:                    # ask for these, except when every listed argument is a safe value
  chat:
    action: [list_chats, get_messages]

log:
  file: ./overmydeadbot.jsonl   # relative to this config file
  redact: [ssn, "*_secret"]  # added to the defaults
  args: true                 # set false to log tool names and decisions only
```

A limit only counts when the agent sends the argument. Leave out `row_limit` and the server uses its own default, which may be no limit at all. `required: true` refuses a call without it, and tells the agent it's required. It needs 0.12.0 or newer: an older guard won't start with it, so run `guard` first to move your apps. Rules files you already have work as they did until you add it. `inspect` names the limits that can be skipped this way. A locked argument is always filled in, so it doesn't need this.

`within` takes a folder or a list of folders. `..` is resolved and links are followed before the check, so `docs/../private/pay.csv` is caught, and so is a symlink in `docs` that points outside it. `~` is your home folder.

It's still a check on the path, made just before the call. If a person has to say yes, it's checked again after they do. It can't catch a link that's swapped between the check and the read, a hard link, or folders that only exist on the server's side (in a container, for example). Set the server's own allowed folders too.

Keys under `lock` and `limit` can be patterns too (`"github_*"`). The config is read from `--config`, then `$OVERMYDEADBOT_CONFIG`, then `./overmydeadbot.yaml`. A typo in the config stops it from starting and says which key is wrong.

See [`examples/`](../examples/) for working configs, each tested against the real server:

- [One folder](../examples/one-folder.yaml), the rules from the demo at the top (filesystem server)
- [A project folder](../examples/files-with-approval.yaml), with writes held for a person (filesystem server)
- [mcp-atlassian scoped to one Jira project](../examples/mcp-atlassian.yaml)
- [github-mcp-server: reads run, every write asks](../examples/github-mcp-server.yaml)
- [mcp-grafana: every tool the server marks destructive asks, the raw API tool only reads](../examples/mcp-grafana.yaml)
- [kintone: no delete tools, every deploy asks](../examples/kintone-mcp-server.yaml)
- [Prometheus: reads run, no shutdown, a reload asks](../examples/prometheus-mcp.yaml)
- [ros-mcp-server: every command to the robot asks, canceling one doesn't](../examples/ros-mcp-server.yaml)
- [A robot](../examples/work-permits/robot.yaml) and [a factory line](../examples/work-permits/factory.yaml) on [work permits](work-permits.md): one yes for the whole job
- [WhatsApp (GOWA): reads run, every other action asks](../examples/gowa-whatsapp.yaml), for a server that puts reads and writes in one tool
- [Docker's MCP gateway](../examples/docker-mcp-gateway.yaml): reads run, writes ask. [Using the guard with Docker](docker.md) covers the gateway and running Docker's images without it

### Misspelled names

A rule with a misspelled tool name protects nothing. If `deny`, `approve`, `approve_unless`, `lock` or `limit` names a tool the server doesn't have, and it looks like one it does have, the guard doesn't start and says which name to fix:

```
tools.deny names "delete_recrods", and the server has no such tool. Did you mean "delete_records"?
```

A misspelled argument under `lock`, `limit` or `approve_unless` doesn't stop it from starting. You get a line in the client's log for this server and in `inspect`.

Any other name that matches nothing gets a line in the client's log for this server, because some servers list fewer tools for some accounts. If your name is right and only looks like a typo, end it with `*`. `inspect` shows both, and exits 1 on the first kind, so you can run it in CI.

## What the agent sees

- **Hidden tools** aren't listed. Calling one anyway returns an error, and so does a name the server doesn't list.
- **Locked arguments** are removed from the tool's schema, so the agent doesn't know they exist. They're filled in on every call. If the agent sends its own value, yours wins and the log notes it.
- **Limits** are written into the schema (`maximum`, `enum`, `pattern`), so a well-behaved agent stays inside them. A call that breaks one comes back as an error that says what to fix, like `row_limit must be at most 500 (got 10000)`.
- **Arguments the tool doesn't list** go to the server as the agent sent them, and the log names them. One kind is refused: another spelling of an argument that has a rule, like `Repo` when `repo` is locked, or `rowLimit` next to `row_limit`. Some servers read both as the same argument, and that would get around the rule.
- **If the server restarts and a tool comes back changed**, a call that was checked against the old one is refused, once.
- **Approval tools** say in their description that a person has to approve each call.

## Approval

`approve_destructive: true` goes by the server's own tool annotations instead of a list you keep in sync: every tool it marks `destructiveHint: true` waits for a person, and so does any tool it doesn't mark at all unless it says the tool is read-only (MCP's default). It adds to the `approve` list.

Those marks come from the server, so `approve_destructive` is only as good as they are. A server that marks a write tool read-only gets that tool past it. For a server you don't trust, list the tools it may use under `tools.allow` and name the risky ones under `approve`: neither depends on the server's marks.

Approval uses MCP elicitation: the client shows the person the tool and the exact arguments, and they pick No or Yes, run it. Anything but that yes, including closing the prompt, means the call doesn't run. A call missing required arguments is rejected before anyone is asked. A question nobody answers in five minutes is a no.

The tool and its required arguments come first, because Claude Code shows about three lines and folds the rest. A message with a CC or BCC starts with everyone it goes to instead. A call that fits there is shown once. A longer one follows in full.

Some apps cut off a long question, and you can't scroll to the rest. Codex's extension loses the top, and Codex in the terminal loses the end. So a long call says at the top that it's long, and ends with the first lines again: the tool, up to four arguments cut short, and their size. If you can't see all of a call, pick No. A yes still counts when part of the question was off screen.

If the client doesn't support elicitation, approval tools are refused, never run. Clients running headless (no person at the screen) dismiss the prompt, so approval tools never run there.

`approve_unless` is for a tool that does both, picked by an argument (`action: list_chats` reads, `action: delete` doesn't). The call asks unless every argument you list has one of its safe values. A value you didn't list asks, so an action the server adds later asks too. It decides for the tools it names ahead of `approve_destructive`, which is how a tool marked destructive as a whole gets its reads through; a tool named in `approve` still always asks. If your client also asks before tools marked destructive, it will keep asking for the reads: turn that off for this server and let the guard do the asking.

Some servers ask the person themselves before they act. The guard passes those questions on as the server wrote them, and the answers back. The server also hears whether your client can ask, so it behaves as it would without the guard. If that tool is on your `approve` list too, the person is asked twice. These questions aren't in the log. A call has five minutes in all, including the time it takes to answer them (`OVERMYDEADBOT_TIMEOUT_MS` changes that).

The question needs a choice because some clients say yes by themselves to one that doesn't. Codex does in its full access mode. With the choice, it answers no and the call is refused. VS Code's Autopilot closes the question without showing it, and that's refused too.

A yes still proves the client answered, not that a person did. The guard can't tell a person clicking from a client that accepts every prompt on its own. Use it with a client that shows the prompt to a person.

## When a tool changes

A server can change a tool after you allowed it: another input, another description, a new tool that one of your patterns lets in. With `remember`, the guard keeps the tools as they were and asks you before it runs one that isn't the same.

```yaml
remember: ./notion.tools.json   # next to this file. The guard writes it the first time
```

The question shows the call and what's different. A yes runs it and covers the tool as it is now, so you're asked once per change. A no runs nothing, and the next call asks again. If the app can't ask, the call is refused, also for a tool that only reads.

It notices changed inputs, descriptions, titles and marks. It looks when the app starts the server, when the app reads the list again, and when the server says its list changed. Three limits:

- The agent reads the new description before you're asked. A hidden order in there can still steer it to other tools, and those go by their own rules.
- It can't see that a tool does something else behind the same description.
- It doesn't go with `permit`.

To look without running anything:

```
npx overmydeadbot inspect --save notion.tools.json -- npx -y @notionhq/notion-mcp-server
npx overmydeadbot changes notion.tools.json -- npx -y @notionhq/notion-mcp-server@latest
```

`changes` lists what's new, gone and different. Add `--config rules.yaml` and it says what your rules do with each one. A tool under `approve_unless` runs for some calls, so it's listed first when it gets a new input or an old one takes other values. It ends with 1 when something changed, so a [weekly run on GitHub](../examples/tool-changes.yml) can mail you. `--json` prints the same for a program, and [this run](../examples/tool-changes-to-chat.yml) sends it to Slack or Discord. To take the new list, run `inspect --save` again.

## One yes for a whole job

For a machine, asking about every command wears people out. A work permit asks once: this job, these limits, this long.

```yaml
permit:
  files: [./robot-drive.yaml]        # the job, the speed and time limits, how long it's good for
  always: { cancel_action_goal: any } # stopping never waits for a person
```

See [agent work permits](work-permits.md) for the format, with a robot and a factory line, both simulated. It isn't a safety system.

## The log

One JSON line per call:

```json
{"ts":"2026-12-15T17:09:34.882Z","tool":"read_text_file","decision":"rejected","reasons":["head must be at most 200 (got 5000)"],"args":{"path":"/Users/you/project/docs/plan.txt","head":5000}}
```

`decision` is one of `allowed`, `approved`, `blocked` (hidden tool), `rejected` (broke a limit or missing arguments), `declined` (the answer was no) or `unapproved` (the client couldn't ask, or said yes without the person's choice). Allowed calls also get `ms`, `is_error`, `result_chars` and `overridden` when a lock replaced the agent's value. Any call can have `unlisted`: the arguments the tool doesn't list. With `args: false` that's only how many.

Arguments named like `*token*`, `*secret*`, `*password*`, `*api_key*`, `authorization` or `cookie` are logged as `[redacted]`, at any depth. A server's own error message is logged as it came.

## What it doesn't do (yet)

- Sign in to a server for you (OAuth). Servers with no sign-in, or with a token in a header, work.
- The older HTTP kind (SSE). Streamable HTTP works.
- Only tools. Resources and prompts from the server aren't passed through.
- Token counts are an estimate (characters / 4), good for comparing before and after.
- It isn't a sandbox. It controls what goes through MCP, not what the server process can do on its own.
- See inside a tool that runs other tools, like `mcp-exec` in Docker's gateway. A rule on `write_file` doesn't stop it being called that way. Hide the runner, or put it under `approve`.

## Development

```
npm install
npm test
```

Tests run the scope against a small fixture server over real stdio, including approvals and the server's own questions with a client that says yes, says no, or can't ask.

## Coming from mcp-scope

- The old package, `@sambstudio/mcp-scope`, still works. Nothing changes until you run `npx overmydeadbot guard`.
- `guard` moves servers that `mcp-scope install` set up over to the new package. It keeps your rules files where they are, in `~/.mcp-scope` or your project's `.mcp-scope/`.
- `unguard` undoes what `mcp-scope install` changed.
- `mcp-scope.yaml` and the `MCP_SCOPE_` variables are still read. If both names are there, the new one is used.

## License

MIT. Made by [Sam B Studio](https://sambstudio.com).
