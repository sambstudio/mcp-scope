# Using mcp-scope with Docker's MCP gateway and images

For people who run MCP servers through Docker and want a person asked before a write, a shorter tool list, or limits on what a tool can be given.

Docker archived the [gateway's repo](https://github.com/docker/mcp-gateway) on December 17, 2026. The last release, v0.44.3, still runs, and I tested the gateway parts of this page on it. You can keep the gateway and put mcp-scope in front, or run Docker's server images without it.

## Keep the gateway, add mcp-scope

If you connected your app with `docker mcp client connect`, run:

```
npx @sambstudio/mcp-scope install
```

It finds the `MCP_DOCKER` entry in Claude Code, Claude Desktop or Cursor and puts mcp-scope in front of the whole gateway, so one set of rules covers every server behind it. Tools that clearly only read run as before. The rest ask you first. Restart the app and you're done. `npx @sambstudio/mcp-scope uninstall` puts it back.

If you add a server to your profile later, its tools stay hidden until you add them to the rules file.

### Watch out for mcp-exec

By default the gateway gives the agent tools of its own: `mcp-find`, `mcp-add`, `mcp-exec`, `code-mode` and a few more. `mcp-exec` runs any other tool by name. So a rule on `write_file` alone isn't enough: the agent can call `mcp-exec` with `write_file` inside, and nobody gets asked. I tried it, and the file was written.

`install` handles this, since it makes `mcp-exec` ask too. If you write the rules yourself, do one of these:

- Use an allow list and leave the gateway's tools out. [This example](../examples/docker-mcp-gateway.yaml) does that.
- Hide them: `deny: ["mcp-*", code-mode]` under `tools`.
- Turn them off in Docker: `docker mcp feature disable dynamic-tools`

By hand, the command is:

```
npx @sambstudio/mcp-scope --config docker-mcp-gateway.yaml -- docker mcp gateway run --profile dev_tools
```

## Use Docker's images without the gateway

Put `docker run` after the `--`. This is Docker's filesystem server with one folder and no network:

```json
{
  "mcpServers": {
    "files": {
      "command": "npx",
      "args": [
        "-y", "@sambstudio/mcp-scope", "--config", "/Users/you/files.yaml", "--",
        "docker", "run", "-i", "--rm", "--network", "none",
        "--security-opt", "no-new-privileges", "--cpus", "1", "--memory", "2g",
        "-v", "/Users/you/project:/project", "mcp/filesystem", "/project"
      ]
    }
  }
}
```

`files.yaml`:

```yaml
tools:
  deny: [move_file, read_multiple_files]
limit:
  read_file:
    path: { within: /project/docs }
approve: [write_file, edit_file, create_directory]
```

Paths in the rules are the ones inside the container (`/project`), not the ones on your computer. `read_multiple_files` is hidden because the limit is on `read_file` only, and the other one would read past it.

mcp-scope can't see inside the container, so a link in `docs` that points somewhere else in the project gets through. I checked, and it does. Only mount folders you're fine with the server reading.

For a server that needs a key, pass the name and leave out the value. Docker takes it from your environment, and it stays out of the command:

```
npx @sambstudio/mcp-scope --read-only -- docker run -i --rm -e GRAFANA_URL -e GRAFANA_SERVICE_ACCOUNT_TOKEN mcp/grafana -t stdio
```

That one is read-only: 51 of Grafana's 65 tools. `--read-only` needs the server to mark its tools. Docker's filesystem image marks none, so there it would hide everything. Use `tools.allow` for those.

## What you give up without the gateway

- One entry for all your servers. mcp-scope takes one server per entry.
- Docker's secret store, and its scan for keys in calls and results.
- The signature check on Docker's images. To pin a version yourself, use `mcp/filesystem@sha256:...`.
- Sign-in (OAuth) for servers that need it.

If you use any of those, keep the gateway and put mcp-scope in front. One catch there: mcp-scope only passes tools through, so prompts and resources from your servers won't show up.

## What I tested

On December 22, 2026, on a Mac with Docker 29.0.1, mcp-scope 0.6.0 and docker mcp v0.44.3:

- Filesystem and memory behind the gateway: 28 tools, 8 of them the gateway's own.
- Filesystem on its own: a no stopped the write, a yes let it through, and an app that can't ask was refused.
- `install` on a Cursor settings file written by `docker mcp client connect`.
- Grafana: the tool list only, with a fake key. I didn't run its tools.

mcp-scope isn't from Docker or connected to them.
