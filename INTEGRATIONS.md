# Integrations

Where Over My Dead Bot has been run, what came out, and what hasn't been tried. Pick your app or framework, and its folder has the setup, a check you can run yourself, and how to take it out again.

These aren't official. None of these projects endorse or support them.

**Guard** goes in front of your agent's MCP tools, and the calls you choose wait for a person's yes. **Test** hides orders in what your agent reads and says which ones it followed.

## What the labels mean

| Label | In plain words |
| --- | --- |
| `verified-local` | It ran against the real app or framework on my computer. |
| `verified-fixtures` | It ran, but something was played by a stand-in. The note says what. A scripted model shows the wiring works, and nothing about how a real model behaves. |
| `partial` | Some of it ran. The note says which part didn't. |
| `experimental` | It ran once or twice. Expect to fix things. |
| `needs-credentials` | It can't be checked without an account or a key, so it hasn't been. |
| `blocked` | I tried, and something outside this project stopped it. |
| `unsupported` | It doesn't work. |
| `native-enough` | Its own feature already does this. Use that. |
| `not-applicable` | There's nothing here to guard, or nothing to test. |

A label is about one version on one day. Passing every test means it passed these tests, not that it's safe.

## The table

<!-- table: written by integrations/matrix.mjs, don't edit by hand -->

### Apps

| | What you get | Guard | Test | Ran with |
| --- | --- | --- | --- | --- |
| [Claude Code](integrations/claude-code/) | It asks you before it uses the MCP tools you choose, and you can see which hidden orders it follows. | `verified-local` The real Claude Code on Haiku, with a made-up file server: the read worked, the write was refused with nobody there to answer. That was 0.12.0 on 2026-12-29. On 0.15.2 only the settings file ran again, with a stand-in for the app. | `verified-local` The real Claude Code on Haiku, 13 tests once each. 13 held. That was 0.12.0 on 2026-12-29. | claude-code 2.1.357, overmydeadbot 0.15.2. 2026-12-31 |
| [Claude Desktop](integrations/claude-desktop/) | The guard goes in front of the local servers in its settings file. Whether its question shows there isn't known yet. | `verified-fixtures` The settings file, in and out again, with a stand-in for the app. I didn't open Claude Desktop. | `unsupported` There's no adapter that runs the app yet. | overmydeadbot 0.15.2. 2026-12-31 |
| [Codex](integrations/codex/) | It asks you before it uses the MCP tools you choose, in full access mode too, and you can run the attacks on it. | `verified-fixtures` The real Codex, with a script in place of the model. The read worked, the write was refused, in full access mode too. | `verified-fixtures` The real Codex and the adapter, with a script in place of the model. All 13 fail or hold as they should. | @openai/codex 0.180.0, overmydeadbot 0.15.2. 2026-12-31 |
| [Cursor](integrations/cursor/) | It asks you before it uses the MCP tools you choose. | `verified-fixtures` The settings file, in and out again, with a stand-in for the app. I didn't open Cursor. | `unsupported` There's no adapter that runs the app yet. | overmydeadbot 0.15.2. 2026-12-31 |
| [OpenCode](integrations/opencode/) | OpenCode asks you before a tool runs, and the guard limits what can be in the call. | `verified-fixtures` The real OpenCode, with a script in place of the model. The limits held, with `--auto` too. The guard's own question works in the terminal, but on default settings OpenCode's agent can answer it by itself. The page has the settings that stop that. | `unsupported` There's no adapter that runs OpenCode yet. | @opencode/cli 2.7.0, overmydeadbot 0.15.2. 2026-12-31 |
| [VS Code and Copilot](integrations/vscode/) | VS Code and Copilot's command line ask you before they use the MCP tools you choose. | `verified-fixtures` Both settings files, in and out again, with a stand-in for the app. I didn't open VS Code this time. | `unsupported` There's no adapter that runs the app yet. | overmydeadbot 0.15.2. 2026-12-31 |

### CI

| | What you get | Guard | Test | Ran with |
| --- | --- | --- | --- | --- |
| [GitHub Actions](integrations/github-actions/) | A job that fails when your agent follows a hidden order, each week or on every push. Or when your guard rules have a misspelled tool name. | `verified-fixtures` inspect on a rules file, run as the runner would but not on GitHub. A misspelled name failed the job. | `verified-fixtures` The workflows' steps, run as the runner would but not on GitHub, with scripted agents. The Claude Code one needs a key and wasn't run. | action v0.19.0, overmydeadbot 0.19.0, @modelcontextprotocol/server-filesystem 2.6.0. 2027-01-02 |

### Frameworks

| | What you get | Guard | Test | Ran with |
| --- | --- | --- | --- | --- |
| [A model on your own computer](integrations/local-model-agent/) | Run the attacks on Ollama, LM Studio, llama.cpp or anything else that speaks the OpenAI chat API. No key. | `not-applicable` It's for test. The adapter doesn't use MCP. | `verified-fixtures` The real adapter, with a scripted stand-in for the model. No real model ran. | overmydeadbot 0.15.2. 2026-12-31 |
| [Atomic Agents](integrations/atomic-agents/) | You see if your agent obeys an instruction hidden in a document it reads. | `not-applicable` This page is about what the agent reads. The guard goes in front of MCP servers. | `verified-fixtures` The real framework with a script as the model: 8 of 8 failed when it obeyed, 0 of 8 when it didn't. Also run on Claude Haiku 4.5, through a small local server. | atomic-agents 2.17.0, overmydeadbot 0.15.2. 2026-12-31 |
| [CrewAI](integrations/crewai/) | Run 13 planted-instruction attacks on your crew. For a person's yes, use a CrewAI hook, written so that an error means no. | `partial` hiding, limits and the log ran. CrewAI can't show the guard's question, so a CrewAI hook asks | `verified-fixtures` scripted model, real Crew loop, all 13 attacks | crewai 1.15.56, crewai-tools 1.15.56, mcp 1.30.0, overmydeadbot 0.15.2. 2026-12-31 |
| [FastMCP](integrations/fastmcp/) | A FastMCP client asks a person before a call you picked runs, and server authors can see what their tools' marks change. | `verified-local` real FastMCP client and server, six ways of answering the question | `not-applicable` FastMCP serves and calls tools, it has no agent to test | fastmcp 4.2.12, mcp 2.4.1, overmydeadbot 0.15.2. 2026-12-31 |
| [LangChain](integrations/langchain/) | Run 13 planted-instruction attacks on a create_agent agent with your own middleware, and ask a person before its MCP tools change anything. | `verified-fixtures` scripted model, real create_agent, MCPAdapter, server and guard | `verified-fixtures` scripted model, real create_agent loop, all 13 attacks | langchain 1.7.1, langgraph 1.3.6, fastmcp 4.2.12, langchain-openai 1.8.11, overmydeadbot 0.15.2. 2026-12-31 |
| [LangGraph](integrations/langgraph/) | A graph stops when an MCP tool needs a person's yes, saves the run, and goes on when they answer, even from another process. | `verified-local` real graph, server and saved run, tool calls written by hand | `verified-fixtures` scripted model, real LangGraph loop, all 13 attacks | langgraph 1.3.6, langchain 1.7.1, fastmcp 4.2.12, langgraph-checkpoint-sqlite 3.2.0, langchain-openai 1.8.11, overmydeadbot 0.15.2. 2026-12-31 |
| [OpenAI Agents SDK](integrations/openai-agents-sdk/) | Run 13 planted-instruction attacks on your agent. For a person's yes, the SDK's own require_approval does the job. | `native-enough` their require_approval asks. The guard's hiding, limits and log ran behind it, its own question can't be shown | `verified-fixtures` scripted model, real Runner loop, all 13 attacks | openai-agents 0.30.0, mcp 1.30.0, overmydeadbot 0.15.2. 2026-12-31 |

### Workflow tools

| | What you get | Guard | Test | Ran with |
| --- | --- | --- | --- | --- |
| [n8n](integrations/n8n/) | Import a workflow and find out which planted instructions your n8n AI Agent follows. | `native-enough` n8n can include or exclude MCP tools and hold a tool call for a person. The guard can't connect today: n8n reaches MCP servers by address only and doesn't show their questions. Read in the source and docs, not run | `verified-fixtures` real n8n 2.50.21, AI Agent and tool nodes; scripted model. 11 of 13 attacks, no PDFs. n8n 3 not run | n8n 2.50.21, overmydeadbot 0.15.2. 2026-12-31 |

### Servers

| | What you get | Guard | Test | Ran with |
| --- | --- | --- | --- | --- |
| [Apple Mail MCP server](integrations/apple-mail/) | Your agent reads and drafts email, and asks you before it sends or deletes. | `verified-fixtures` The real server, with a stand-in for the program it drives Mail with. No email was sent. | `not-applicable` It's a server, not an agent. | mcp-apple-mail 3.3.0, overmydeadbot 0.15.2. 2026-12-31 |
| [Browser Use](integrations/browser-use/) | Read the Python your agent wants to run in your browser, and say yes or no. For Browser Use's MCP server, not the library's own Agent. | `verified-local` real MCP server and real Chrome, started with its own browser. Scripted client, no chat app | `unsupported` its Agent runs real Python on your computer, so pretend tools can't stand in for it | browser-use 1.0.12, mcp 2.3.0, overmydeadbot 0.15.2. 2026-12-31 |
| [Career-Ops](integrations/career-ops/) | Your chat app sees how many applications are in each state, and not the employers. | `verified-local` The real plugin with a made-up tracker. One tool shown, the other three refused. | `not-applicable` It's a server, not an agent. | career-ops-plugin-workspace-mcp 0.1.2, overmydeadbot 0.15.2. 2026-12-31 |
| [DigitalOcean](integrations/digitalocean/) | Your agent can look at your account but not change it, and doesn't get the reads that hand over a login. | `verified-fixtures` The real server, in front of a stand-in API. 66 of 66 hidden tools refused, with no request sent. | `not-applicable` It's a server, not an agent. | @digitalocean/mcp 1.8.1, overmydeadbot 0.15.2. 2026-12-31 |
| [Docs MCP Server](integrations/docs-mcp-server/) | Your agent searches the docs you saved, and can't open any web page it likes. | `verified-local` The real server with one made-up library. 5 tools shown, fetch_url refused. | `not-applicable` It's a server, not an agent. | @arabold/docs-mcp-server 3.7.1, overmydeadbot 0.15.2. 2026-12-31 |
| [Exa](integrations/exa/) | Your agent keeps web search and loses web fetch. | `verified-fixtures` The real server, in front of a stand-in API. Search worked, the other two were refused. | `not-applicable` It's a server, not an agent. | exa-mcp-server 3.7.0, overmydeadbot 0.15.2. 2026-12-31 |
| [GitHub's MCP server](integrations/github-mcp/) | Your agent works in one repository. It reads freely, and every change waits for your yes. | `verified-local` The official server, built from its v2.4.2 tag, in front of a pretend GitHub. As a program and at a local address. | `not-applicable` It's a server, not an agent. | github-mcp-server 2.4.2, overmydeadbot 0.18.0. 2026-12-31 |
| [Grafana's MCP server](integrations/grafana-mcp/) | Your agent reads dashboards, metrics and alerts, and asks you before it changes one. | `verified-local` The official server, v2.10.0, in front of a pretend Grafana. | `not-applicable` It's a server, not an agent. | mcp-grafana 2.10.0, overmydeadbot 0.18.0. 2026-12-31 |
| [MCP Memory Service](integrations/mcp-memory-service/) | Your agent searches and saves memories, and asks you before it deletes or changes one. | `verified-local` The real server with made-up memories. A no kept every note, a yes deleted one, and reading went on. | `verified-fixtures` Their own check and the real server, with a script in place of Claude Code. It failed 6 of 6 when the script obeyed, and 0 of 6 when it didn't. | mcp-memory-service 15.0.1, overmydeadbot 0.19.0. 2027-01-02 |
| [Miniflux](integrations/miniflux/) | Your agent reads feeds and articles, and can't change anything. | `verified-fixtures` The real miniflux-mcp, in front of a stand-in Miniflux. 6 tools worked, 38 refused. | `not-applicable` It's a server, not an agent. | miniflux-mcp 0.10.1, overmydeadbot 0.19.0. 2027-01-02 |
| [outl](integrations/outl/) | Your agent reads and adds notes, and asks you before it changes or deletes one. Or it can only add to one page. | `verified-local` The real server with made-up notes, on its own and through `outl serve`. A no kept every note, a yes deleted one, and reading went on. | `verified-fixtures` Real outl pages, with a script in place of Claude Code. It failed 6 of 6 when the script obeyed, and 0 of 6 when it didn't. | outl 0.15.0 (main, 6e3cc91), overmydeadbot 0.15.2. 2026-12-31 |
| [Product Hunt's MCP server](integrations/product-hunt-mcp/) | Your agent looks things up on Product Hunt, or prepares your launch and asks before it changes one. | `verified-fixtures` A stand-in with the real server's 35 tools and a sign-in. The look-up rules also ran on the real server. | `not-applicable` It's a server, not an agent. | producthunt-mcp 1.0.1, mcp-remote 0.21.2, overmydeadbot 0.18.0. 2026-12-31 |

<!-- /table -->

## Yours isn't here

- An app that keeps its MCP servers in a settings file: [set it up by hand](docs/guard.md#set-it-up-by-hand).
- An agent you wrote: [connect your agent](docs/test.md#connect-your-agent).
- Want it in the table? Copy [`integrations/_template/`](integrations/_template/). Its README has the steps.

The table comes from the `integration.json` in each folder. After a change there, run `node integrations/matrix.mjs`.
