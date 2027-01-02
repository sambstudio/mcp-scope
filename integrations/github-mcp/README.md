<!-- Written by integrations/matrix.mjs from integration.json. Change that file, then run it again. -->

# GitHub MCP server: one repository, and it asks before a change

GitHub's server gives an agent 48 tools. With a normal token, that's every repository you can open. It can comment, close, push and merge as you, and the server itself doesn't ask first.

With these rules it works in one repository. Reading runs like before. Before a comment, an issue, a branch, a file, a pull request or a merge, you see the call and pick yes or no.

One thing surprised me. You can give a search tool your repository, and the agent can still write `repo:someone/else` in the search words. GitHub's server then searches there. The rules below stop that too.

**Who it's for.** You let an agent work on a GitHub repository, and your app can show you a question from a server. Claude Code, VS Code and Codex can. If the agent only has to read, GitHub's own `--read-only` does that.

**You need** Node 18+, GitHub's MCP server 2.4.2, a fine-grained token for one repository.

GitHub's MCP server is somebody else's project. This page is independent and not official, and nobody there has endorsed Over My Dead Bot. It's easier to read [on the site](https://overmydeadbot.com/integrations/github-mcp/), and it says the same.

## Set it up

1. Make a [fine-grained token](https://github.com/settings/personal-access-tokens/new) for the one repository, with only what the job needs: Contents, Issues and Pull requests. This is the hard limit. The rules come on top.

2. Save these rules as `overmydeadbot.yaml`, somewhere that stays put. Change `your-name` and `your-project` in both places: under `lock`, and in the rule for `search_code`. The file: [overmydeadbot.yaml](overmydeadbot.yaml)

3. Get GitHub's server if you don't have it: [2.4.2, one file for your computer](https://github.com/github/github-mcp-server/releases/tag/v2.4.2). Put it where your terminal finds it, or write its full path in place of `github-mcp-server`. Then look before you change anything. This lists the server's tools and says which ones ask. Your app's settings aren't touched. You should see `48 tools` and then `29 tools`, and 11 of them say `needs approval`.

   ```
   export GITHUB_PERSONAL_ACCESS_TOKEN=...
   npx -y overmydeadbot@0.18.0 inspect --config overmydeadbot.yaml -- github-mcp-server stdio
   ```

4. In your app's MCP settings, put the guard in front of the server. Use full paths. If `github` is already there, replace that entry, because an app that has both can still use the open one.

   ```json
   {
     "mcpServers": {
       "github": {
         "command": "npx",
         "args": ["-y", "overmydeadbot@0.18.0", "--config", "/Users/you/overmydeadbot.yaml", "--", "/path/to/github-mcp-server", "stdio"],
         "env": { "GITHUB_PERSONAL_ACCESS_TOKEN": "..." }
       }
     }
   }
   ```

5. Restart the app and ask your agent to comment on an issue. Say no the first time, and check on GitHub that nothing is there. Every call is in `github-calls.jsonl`, next to your rules. The token isn't.

## Every tool, and what it can do

48 tools: 28 marked as only reading, 19 as changing things, 1 as able to delete or overwrite. The server sent this list on December 31, 2026, version 2.4.2 with its default tools. The server wrote these marks, and nobody checked them against its code.

| Tool | The server says | With the rules above |
| --- | --- | --- |
| `add_comment_to_pending_review` | changes things | hidden |
| `add_issue_comment` | changes things | asks you |
| `add_reply_to_pull_request_comment` | changes things | asks you |
| `assign_copilot_to_issue` | changes things | hidden |
| `create_branch` | changes things | asks you |
| `create_or_update_file` | changes things | asks you |
| `create_pull_request` | changes things | asks you |
| `create_repository` | changes things | hidden |
| `delete_file` | can delete or overwrite | hidden |
| `fork_repository` | changes things | hidden |
| `get_commit` | only reads | runs |
| `get_file_blame` | only reads | runs |
| `get_file_contents` | only reads | runs |
| `get_label` | only reads | runs |
| `get_latest_release` | only reads | runs |
| `get_me` | only reads | hidden |
| `get_release_by_tag` | only reads | runs |
| `get_tag` | only reads | runs |
| `get_team_members` | only reads | hidden |
| `get_teams` | only reads | hidden |
| `issue_read` | only reads | runs |
| `issue_write` | changes things | asks you |
| `list_branches` | only reads | runs |
| `list_commits` | only reads | runs |
| `list_issue_fields` | only reads | hidden |
| `list_issue_types` | only reads | hidden |
| `list_issues` | only reads | runs |
| `list_pull_requests` | only reads | runs |
| `list_releases` | only reads | runs |
| `list_repository_collaborators` | only reads | hidden |
| `list_tags` | only reads | runs |
| `merge_pull_request` | changes things | asks you |
| `pull_request_read` | only reads | runs |
| `pull_request_review_write` | changes things | asks you |
| `push_files` | changes things | hidden |
| `request_copilot_review` | changes things | hidden |
| `search_code` | only reads | runs |
| `search_commits` | only reads | hidden |
| `search_issues` | only reads | runs |
| `search_pull_requests` | only reads | runs |
| `search_repositories` | only reads | hidden |
| `search_users` | only reads | hidden |
| `sub_issue_write` | changes things | hidden |
| `ui_get` | only reads | hidden |
| `update_issue_comment` | changes things | asks you |
| `update_issue_status` | changes things, deletes nothing | hidden |
| `update_pull_request` | changes things | asks you |
| `update_pull_request_branch` | changes things | asks you |

You can [pick your own on the site](https://overmydeadbot.com/integrations/github-mcp/#every-tool-and-what-it-can-do) and download the rules.

## The server's own controls

| | | What I found |
| --- | --- | --- |
| Signing in | yes | A token, a GitHub app, or signing in with the browser. A fine-grained token can be held to one repository. ([read in its code](https://github.com/github/github-mcp-server/blob/v2.4.2/cmd/github-mcp-server/main.go)) |
| A read-only switch | yes, if you turn it on | `--read-only` leaves only the tools that read. ([its docs say so](https://github.com/github/github-mcp-server/blob/v2.4.2/README.md#read-only-mode)) |
| Picking tools | yes, if you turn it on | `--tools`, `--toolsets` and `--exclude-tools`. ([its docs say so](https://github.com/github/github-mcp-server/blob/v2.4.2/docs/server-configuration.md)) |
| Asks a person before a change | partly | It asks before it deletes a repository, in apps on the newest MCP version. I found nothing for a comment, a push or a merge. ([read in its code](https://github.com/github/github-mcp-server/tree/v2.4.2/pkg/github)) |
| A log of calls | yes, if you turn it on | `--log-tool-calls` writes down the tool and how it went, never what was sent. `--enable-command-logging` writes down everything. ([read in its code](https://github.com/github/github-mcp-server/blob/v2.4.2/cmd/github-mcp-server/main.go)) |

## When its tools change

A server can add a tool or change one in any update. New ones stay hidden behind your rules. For the rest:

1. Save the list as it is now. Nothing is called, only listed.

   ```
   npx -y overmydeadbot@0.18.0 inspect --save github.tools.json -- github-mcp-server stdio
   ```

2. After an update, compare. It says what's new, gone and different, and what your rules do with each.

   ```
   npx -y overmydeadbot@0.18.0 changes github.tools.json --config overmydeadbot.yaml -- github-mcp-server stdio
   ```

3. Or let the guard do it. Add this line to your rules and use version 0.18.0 or newer in your app's settings. When a tool you allowed isn't the same anymore, you're asked before it runs.

   ```yaml
   remember: ./github.tools.json
   ```

What changed before, from the definitions in its source, all toolsets:

| Version | Date | What changed |
| --- | --- | --- |
| 2.4.2 | 2026-12-22 | 3 tools that list alerts got a new input. `get_commit` has a new description, because it now gives files in pages. |
| 2.4.1, from 2.3.0 | 2026-12-17 | 9 new tools, 5 of them can change something. `issue_write` can now set a status too. |
| 2.3.0 | 2026-11-24 | 3 new tools that change alerts. The descriptions of `create_automation`, `run_automation` and `update_automation` stopped saying they wait for a person's confirmation. GitHub did that on purpose and kept it on delete. Those aren't on by default. |
| 2.2.0 | 2026-11-16 | 11 new tools, all for automations. 4 of them can change something. |
| 2.1.0 | 2026-11-03 | The first one I saved: 128 tools. |

## What happened when I ran it

github-mcp-server 2.4.2, overmydeadbot 0.18.0. macOS 27.2, Node 26, Go 1.27.5. 2026-12-31.

| | |
| --- | --- |
| Comment on an issue, straight on the server | Posted. Nobody was asked |
| Search with `repo:someone/else` in the words, straight on the server | It searched there |
| 10 kinds of reading, through the guard | All ran, with no questions, and all in the one repository |
| The 11 tools that change something, and the person says no | 11 questions, and nothing reached GitHub |
| 16 calls outside the rules, like another repository, a file on main, or a workflow file | All refused before anyone was asked |
| A branch, a file, a pull request and a comment, and the person says yes | Four questions, and all four were made |
| Merge it, with another yes | Merged |
| Open a pull request in an app that can't show a question | Refused. Reading still worked |
| The same when the person closes the question | Refused |
| Look for the token in the log, the questions and the rules | Not in any of them |
| All of that through the guard again, with the server at a local address | The same |

The server and the guard were real. GitHub was a small program on my computer that answers like GitHub and writes down every request. A script gave the yes and the no, and no model was involved. So this shows that the wiring works, and nothing about how a model behaves.

Run it yourself. It's one command, from a clone of the repo after `npm install`. The top of the file says what it needs.

```
GITHUB_MCP=/path/to/github-mcp-server node integrations/github-mcp/check.mjs
```

## Versions

I ran this on github-mcp-server 2.4.2, with its default tools. If you turn on more toolsets, the extra tools stay hidden until you add them to the rules. A newer version can rename tools. `inspect` tells you when a name in the rules matches nothing.

## What it doesn't do

- I haven't run it against github.com, only against a pretend GitHub that keeps a record of what it's asked. GitHub's hosted server at `api.githubcopilot.com` is also untried.
- It covers this one connection. An agent that can run `git` or `gh` in a terminal goes around it. The token's own permissions still count there, so keep those small.
- It doesn't clean what comes back. An issue can still carry an instruction for your agent. These rules limit what it can do about it.
- `push_files` is off, because it takes a list of files and the rules can't look inside a list. The agent saves one file at a time.
- Merging asks like the rest. If your agent should never merge, delete `merge_pull_request` from the rules.
- There's no tool for making a release. Deleting a repository is a tool GitHub only shows to apps on the newest MCP version, and it makes you confirm the name. It wasn't on the list I got through the guard. If a later version adds either one, it stays hidden until you add it.
- A yes means the app answered. The guard can't tell if a person clicked it.

## What it already does

A lot, so start there. `--read-only` leaves only the tools that read. `--tools`, `--toolsets` and `--exclude-tools` choose which ones exist, and [lockdown mode](https://github.com/github/github-mcp-server/blob/main/docs/server-configuration.md#lockdown-mode) keeps text from people without push access away from your agent in public repositories. A fine-grained token can be limited to one repository, and that's the hard limit. If your agent only has to read, use `--read-only` with that token and skip this page. What's left for the guard is a question before each change with the exact call in it, one repository the agent can't talk its way out of, limits on branches and files, and a log.

## If something goes wrong

- **It says a call needs a person's approval, and this client can't ask for it.** Your app can't show the question, so the call was refused. Use an app that can, or do that step on GitHub yourself.
- **A search is refused.** The rules take plain words and a few filters like `is:open` or `label:bug`. They refuse `repo:`, `org:`, `user:`, quotes, and OR, because each of those can reach past your repository. For `search_code`, start with `repo:your-name/your-project`.
- **It can't save a file.** Files go on a branch that starts with `agent/`, and never under `.github`. Change the patterns under `limit` if your branches have other names.
- **GitHub answers 403 or 404 after your yes.** The token doesn't have that permission, or it's for another repository. The rules can't give the agent more than the token has.
- **You're asked about things you don't mind.** Take that tool off `approve` in the rules and restart the app.

## Take it out again

Put your old entry back, the one that runs `github-mcp-server` with nothing in front of it, and restart the app. Nothing on GitHub changes. If you made the token only for this, delete it in your GitHub settings.

## Try it as a game first

[One token, one job](https://overmydeadbot.com/play/one-token-one-job/): Pim, an AI assistant that isn't real, needs a key to open one issue. You pick what the key can do, and then you find out what else it opened. It takes a few minutes.

## More

- [GitHub's own guide to choosing tools](https://github.com/github/github-mcp-server/blob/main/docs/server-configuration.md)
- [Everything the rules file can do](https://github.com/overmydeadbot/overmydeadbot/blob/main/docs/guard.md)
- [What the test hides, and where](https://github.com/overmydeadbot/overmydeadbot/blob/main/docs/test.md)
