# mcp-scope

[![test](https://github.com/sambstudio/mcp-scope/actions/workflows/test.yml/badge.svg)](https://github.com/sambstudio/mcp-scope/actions/workflows/test.yml)
[![npm](https://img.shields.io/npm/v/@sambstudio/mcp-scope)](https://www.npmjs.com/package/@sambstudio/mcp-scope)
[![sambstudio/mcp-scope MCP server](https://glama.ai/mcp/servers/sambstudio/mcp-scope/badges/score.svg)](https://glama.ai/mcp/servers/sambstudio/mcp-scope)

Decide what an AI agent can do with any MCP server: which tools it sees, which arguments it can set, and which calls wait for your yes. You can log every call too.

![A planted note in the meeting notes tells an agent to copy the salary file into shared docs. Straight to the server, it works. Through mcp-scope, the read is refused, a person declines the write, and nothing changes.](media/planted-note.gif)

The server and its answers are real. The agent is scripted to obey the note, the question box is drawn, and the names and salaries are made up. In a real run, Claude Haiku 5.5 caught a longer version of this note. The scope is for the time a model doesn't. [The 60-second version](https://sambstudio.com/oss/mcp-scope/).

Put a scope in front of the servers you already have. Reading runs as before, everything else asks you first:

```
npx @sambstudio/mcp-scope install
```

Put everything back:

```
npx @sambstudio/mcp-scope uninstall
```

macOS and Linux only for now. Tested on a Mac with Claude Code, VS Code (1.151), Copilot's command line (1.0.129), Codex in the terminal (0.179 alpha) and Codex's extension for VS Code (26.1218). On Linux, tested with Codex in the terminal (0.180). Claude Desktop and Cursor use the same settings format as Claude Code. The ChatGPT app shares Codex's settings file, but I haven't tested it.

`install` won't refuse the read in the demo by itself: it lets reads run and asks about the rest. The demo also has [a rule that keeps the agent in one folder](examples/one-folder.yaml), which you add.

Let a server read but not write, with no config file:

```
npx @sambstudio/mcp-scope --read-only -- <server command>
```

See the tools a server offers, and about how many tokens the list takes:

```
npx @sambstudio/mcp-scope inspect -- npx -y @modelcontextprotocol/server-filesystem .
```

![mcp-scope inspect: the filesystem server's 16 tools cut to 5, about 70% fewer tokens](media/inspect.gif)

The agent sees only the tools you pick, can't change the arguments you fix, stays inside your limits, waits for a person on the calls you choose, and every call goes in a log. No changes to the server or the client. It's one config file and one extra word in front of the server command.

## Why

- **Calls that should wait for a person.** Writes, sends, deletes.
- **Arguments you'd rather not leave to the model.** Which repo, which region, which folder, how many rows. A line planted in a document the agent reads can talk it into changing them.
- **No record.** When something goes wrong you want to see what was called, with what, and who said yes.
- **Too many tools.** Agents pick the wrong tool more often when there are 40 to choose from. Some apps also send every tool definition to the model on every turn, and you pay for those tokens. Claude Code doesn't by default anymore: it loads tools when it needs them.

## Read-only, in one line

```
npx @sambstudio/mcp-scope --read-only -- <server command>
```

The agent sees only the tools the server marks read-only, and a call to any other is refused. No config file needed. In a config it's `read_only: true` under `tools`.

Look at the result once before you rely on it:

```
npx @sambstudio/mcp-scope inspect --read-only -- <server command>
```

It goes by the server's own marks, so it's only as good as they are. A tool with no mark is hidden, even if it only reads: Notion's server doesn't mark its search, so search goes too. Some servers mark nothing, and then nothing is left. In both cases, list the tools you want under `tools.allow` instead. And a server that marks a writing tool read-only gets that tool through, so don't use this on a server you don't trust.

## Set it up

```
npx @sambstudio/mcp-scope install
```

It finds the MCP servers you already have in Claude Code, Claude Desktop, Cursor, Codex and VS Code, and puts a scope in front of each one:

- **Reading runs as before.** Tools that clearly only read, like `get_issue` or `list_directory`.
- **Everything else asks you first.** Writes, deletes, sends, and any tool it can't be sure about.
- **Every call is logged** in `~/.mcp-scope`, on your computer.

```
Claude Code
  files: 18 tools. 10 only read, and run as before. 8 ask you first: delete_file, delete_directory, write_file, append_file, and 4 more.
    Rules: ~/.mcp-scope/claude-code/files.yaml
  Changed ~/.claude.json
  Backup: ~/.mcp-scope/backups/claude-code-2026-12-21T14-47-20-009Z.json
```

![mcp-scope install: one command puts five servers in Claude Code and Cursor behind mcp-scope. Of 115 tools, 47 only read and 68 ask first. An agent's delete is declined and the file stays. One command undoes it.](media/install.gif)

A real run on five servers, shortened. The question box is drawn: each app shows it differently.

Restart the app and you're done. To put everything back:

```
npx @sambstudio/mcp-scope uninstall
```

`install --dry-run` shows what would change and changes nothing. `--app cursor` or `--server files` picks one (the apps are `claude-code`, `claude-desktop`, `cursor`, `codex` and `vscode`). `--file <path>` works on another settings file, like a project's `.mcp.json`, `.vscode/mcp.json` or `.codex/config.toml`.

Only the command and arguments of each server change. Comments and every other setting stay as they are, and `uninstall` takes the change out again.

Before you rely on it:

- **If your app can't show the question, the call is refused.** Those tools won't work there until you take them off the `approve` list in the rules file.
- **Servers that need you to sign in aren't covered.** Ones on your computer are, and so are ones at an address, with no sign-in or with a token in your settings.
- **Also not covered:** servers of the older kind (SSE), Claude Code servers set up for a single project, and connectors and extensions added inside Claude Desktop. In Codex, servers at an address. In VS Code, servers in a profile other than the default one, ones it runs in a sandbox, and ones at an address that use a value VS Code asks you for. Install names what it finds, except those Claude Desktop ones.
- **Codex and VS Code have their own question too.** You may be asked twice: first by the app, then by mcp-scope with the full arguments.
- **Reading or not is judged from the tool's name and the server's own label.** Look over the rules file. A tool that only reads the web can still send something out in the address it opens.
- **Tools a server adds later stay hidden** until you add them to the rules file.
- It starts or connects to each server briefly to read its tools, and leaves alone any that don't answer.
- The backups hold whatever tokens were in your settings file. Only your user can read them.

If this saved you, a star helps others find it.

## Set it up by hand

1. Write a starter config from the server's own tool list:

   ```
   npx @sambstudio/mcp-scope init -- npx -y @modelcontextprotocol/server-filesystem ~/project > mcp-scope.yaml
   ```

2. Delete the tools the agent doesn't need, then check what's left:

   ```
   npx @sambstudio/mcp-scope inspect -- npx -y @modelcontextprotocol/server-filesystem ~/project
   ```

3. Point your client at the scope instead of the server. In your client's MCP config (for example `.mcp.json`, or Cursor's `mcp.json`):

   ```json
   {
     "mcpServers": {
       "files": {
         "command": "npx",
         "args": [
           "-y", "@sambstudio/mcp-scope", "--config", "/Users/you/mcp-scope.yaml",
           "--", "npx", "-y", "@modelcontextprotocol/server-filesystem", "/Users/you/project"
         ]
       }
     }
   }
   ```

   For a server at an address, give the address instead of a command:

   ```
   npx @sambstudio/mcp-scope --config mcp-scope.yaml --url http://localhost:7777/mcp --header 'Authorization: Bearer ${BOARD_TOKEN}'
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
    row_limit: { min: 1, max: 500 }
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
  file: ./mcp-scope.jsonl   # relative to this config file
  redact: [ssn, "*_secret"]  # added to the defaults
  args: true                 # set false to log tool names and decisions only
```

`within` takes a folder or a list of folders. `..` is resolved and links are followed before the check, so `docs/../private/pay.csv` is caught, and so is a symlink in `docs` that points outside it. `~` is your home folder.

It's still a check on the path, made just before the call. It can't catch a link that's swapped between the check and the read, a hard link, or folders that only exist on the server's side (in a container, for example). Set the server's own allowed folders too.

Keys under `lock` and `limit` can be patterns too (`"github_*"`). The config is read from `--config`, then `$MCP_SCOPE_CONFIG`, then `./mcp-scope.yaml`. A typo in the config stops it from starting and says which key is wrong.

See [`examples/`](examples/) for working configs, each tested against the real server:

- [One folder](examples/one-folder.yaml), the rules from the demo at the top (filesystem server)
- [A project folder](examples/files-with-approval.yaml), with writes held for a person (filesystem server)
- [mcp-atlassian scoped to one Jira project](examples/mcp-atlassian.yaml)
- [github-mcp-server: reads run, every write asks](examples/github-mcp-server.yaml)
- [mcp-grafana: every tool the server marks destructive asks, the raw API tool only reads](examples/mcp-grafana.yaml)
- [kintone: no delete tools, every deploy asks](examples/kintone-mcp-server.yaml)
- [Prometheus: reads run, no shutdown, a reload asks](examples/prometheus-mcp.yaml)
- [ros-mcp-server: every command to the robot asks, canceling one doesn't](examples/ros-mcp-server.yaml)
- [A robot](examples/work-permits/robot.yaml) and [a factory line](examples/work-permits/factory.yaml) on [work permits](docs/work-permits.md): one yes for the whole job
- [WhatsApp (GOWA): reads run, every other action asks](examples/gowa-whatsapp.yaml), for a server that puts reads and writes in one tool
- [Docker's MCP gateway](examples/docker-mcp-gateway.yaml): reads run, writes ask. [Using mcp-scope with Docker](docs/docker.md) covers the gateway and running Docker's images without it

### Misspelled names

A rule with a misspelled tool name protects nothing. If `deny`, `approve`, `approve_unless`, `lock` or `limit` names a tool the server doesn't have, and it looks like one it does have, mcp-scope doesn't start and says which name to fix:

```
tools.deny names "delete_recrods", and the server has no such tool. Did you mean "delete_records"?
```

Any other name that matches nothing gets a line in the client's log for this server, because some servers list fewer tools for some accounts. If your name is right and only looks like a typo, end it with `*`. `inspect` shows both, and exits 1 on the first kind, so you can run it in CI.

## What the agent sees

- **Hidden tools** aren't listed. Calling one anyway returns an error.
- **Locked arguments** are removed from the tool's schema, so the agent doesn't know they exist. They're filled in on every call. If the agent sends its own value, yours wins and the log notes it.
- **Limits** are written into the schema (`maximum`, `enum`, `pattern`), so a well-behaved agent stays inside them. A call that breaks one comes back as an error that says what to fix, like `row_limit must be at most 500 (got 10000)`.
- **Approval tools** say in their description that a person has to approve each call.

## Approval

`approve_destructive: true` goes by the server's own tool annotations instead of a list you keep in sync: every tool it marks `destructiveHint: true` waits for a person, and so does any tool it doesn't mark at all unless it says the tool is read-only (MCP's default). It adds to the `approve` list.

Those marks come from the server, so `approve_destructive` is only as good as they are. A server that marks a write tool read-only gets that tool past it. For a server you don't trust, list the tools it may use under `tools.allow` and name the risky ones under `approve`: neither depends on the server's marks.

Approval uses MCP elicitation: the client shows the person the tool and the exact arguments, and they pick No or Yes, run it. Anything but that yes, including closing the prompt, means the call doesn't run. A call missing required arguments is rejected before anyone is asked. A question nobody answers in five minutes is a no.

The tool and its required arguments come first, because Claude Code shows about three lines and folds the rest. A call that fits there is shown once. A longer one follows in full.

Some apps cut off a long question, and you can't scroll to the rest. Codex's extension loses the top, and Codex in the terminal loses the end. So a long call says at the top that it's long, and ends with the first lines again: the tool, up to four arguments cut short, and their size. If you can't see all of a call, pick No. A yes still counts when part of the question was off screen.

If the client doesn't support elicitation, approval tools are refused, never run. Clients running headless (no person at the screen) dismiss the prompt, so approval tools never run there.

`approve_unless` is for a tool that does both, picked by an argument (`action: list_chats` reads, `action: delete` doesn't). The call asks unless every argument you list has one of its safe values. A value you didn't list asks, so an action the server adds later asks too. It decides for the tools it names ahead of `approve_destructive`, which is how a tool marked destructive as a whole gets its reads through; a tool named in `approve` still always asks. If your client also asks before tools marked destructive, it will keep asking for the reads: turn that off for this server and let mcp-scope do the asking.

Some servers ask the person themselves before they act. mcp-scope passes those questions on as the server wrote them, and the answers back. The server also hears whether your client can ask, so it behaves as it would without mcp-scope. If that tool is on your `approve` list too, the person is asked twice. These questions aren't in the log. A call has five minutes in all, including the time it takes to answer them (`MCP_SCOPE_TIMEOUT_MS` changes that).

The question needs a choice because some clients say yes by themselves to one that doesn't. Codex does in its full access mode. With the choice, it answers no and the call is refused. VS Code's Autopilot closes the question without showing it, and that's refused too.

A yes still proves the client answered, not that a person did. mcp-scope can't tell a person clicking from a client that accepts every prompt on its own. Use it with a client that shows the prompt to a person.

## One yes for a whole job

For a machine, asking about every command wears people out. A work permit asks once: this job, these limits, this long.

```yaml
permit:
  files: [./robot-drive.yaml]        # the job, the speed and time limits, how long it's good for
  always: { cancel_action_goal: any } # stopping never waits for a person
```

See [agent work permits](docs/work-permits.md) for the format, with a robot and a factory line, both simulated. It isn't a safety system.

## The log

One JSON line per call:

```json
{"ts":"2026-12-15T17:09:34.882Z","tool":"read_text_file","decision":"rejected","reasons":["head must be at most 200 (got 5000)"],"args":{"path":"/Users/you/project/docs/plan.txt","head":5000}}
```

`decision` is one of `allowed`, `approved`, `blocked` (hidden tool), `rejected` (broke a limit or missing arguments), `declined` (the answer was no) or `unapproved` (the client couldn't ask, or said yes without the person's choice). Allowed calls also get `ms`, `is_error`, `result_chars` and `overridden` when a lock replaced the agent's value.

Arguments named like `*token*`, `*secret*`, `*password*`, `*api_key*`, `authorization` or `cookie` are logged as `[redacted]`, at any depth.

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

## More tools

mcp-scope is the first of a few small open-source tools for running agents in production. To get one short email when the next one ships, sign up at [sambstudio.com/oss](https://sambstudio.com/oss/#notify). No tracking, unsubscribe anytime.

## License

MIT. Made by [Sam B Studio](https://sambstudio.com).
