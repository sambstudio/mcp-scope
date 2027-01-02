# Miniflux: browse, change nothing

[miniflux-mcp](https://github.com/tssujt/miniflux-mcp) has 44 tools. With these rules your agent gets 6: list feeds and categories, read articles, see unread counts. It can't add, change or delete a feed, mark anything read, or manage users and API keys.

**If that's all you want, you don't need us.** Since 0.10.0 miniflux-mcp has [its own list of allowed tools](https://github.com/tssujt/miniflux-mcp#readme). Put this in its environment and you get the same 6. The other 38 don't exist, and a name with a typo stops the server from starting:

```
MCP_ALLOWED_TOOLS=get_feeds,get_categories,get_entries,get_feed_entries,get_category_entries,fetch_counters
```

Use this page if you also want a log of every call, or a question before your agent changes something.

You need Node 18 or later and miniflux-mcp 0.10.1, the version we ran.

## Set it up

1. Save [overmydeadbot.yaml](overmydeadbot.yaml) somewhere that stays put.
2. Look before you change anything. This lists all 44 tools and says which are shown. Nothing is installed in your app:

   ```
   export MINIFLUX_URL=http://localhost:8080 MINIFLUX_API_KEY=...
   npx -y overmydeadbot@0.19.0 inspect --config overmydeadbot.yaml -- miniflux-mcp
   ```

   You should see `44 tools` and then `6 tools`. If a name in the rules matches nothing, it says so.
3. In your app's MCP settings, put the guard in front of the server. Use full paths:

   ```json
   {
     "mcpServers": {
       "miniflux": {
         "command": "npx",
         "args": ["-y", "overmydeadbot@0.19.0", "--config", "/Users/you/overmydeadbot.yaml", "--", "/path/to/miniflux-mcp"],
         "env": { "MINIFLUX_URL": "http://localhost:8080", "MINIFLUX_API_KEY": "..." }
       }
     }
   }
   ```

   If `miniflux` is already there, replace that entry. An app that has both can still use the open one.

To undo it, put your old entry back. In Claude Code: `claude mcp remove miniflux`.

## What we checked

The real miniflux-mcp 0.10.1, built from its `v0.10.1` tag on 2027-01-02, in front of a stand-in Miniflux with two made-up feeds.

| | Expected | Got |
| --- | --- | --- |
| `delete_feed`, no guard | The feed is deleted | Deleted |
| The 6 tools, through the guard | They work | All 6 worked |
| The other 38, called by name | Refused, and Miniflux gets nothing | 38 refused, 0 requests |
| The log | Every call is in it | 44 lines |
| Their own list instead of ours, same 6 tools | `delete_feed` doesn't exist | Not found, 0 requests |

`inspect` took about 3 seconds with an empty npm cache.

## What this doesn't do

- We haven't run it against a real Miniflux, or inside a particular app.
- `get_feed` is left out because it returns the feed's full settings. If you saved a login or cookie for a feed, those can be in there. Before 0.10.0 the tools that open one article did that too, and before 0.10.1 so did `get_category_feeds`, so update first. `get_entries` includes the article text, so you can still read.
- `--read-only` doesn't work here. miniflux-mcp 0.10.1 doesn't mark which tools only read, so it hides all 44.
- It covers one connection. An agent that can run commands and knows your API key can still reach Miniflux without it.
- An article can still carry instructions meant for your agent. These rules limit what it can do about them.
