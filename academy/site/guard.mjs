// The page at /guard/. The blocks are GitHub's real tool list, and the guard's own code says which ones run and which ones ask.
// The limits come from docs/guard.md, word for word.
import { fileURLToPath } from "node:url";
import { facts } from "../../integrations/tools.mjs";
import { esc, paragraph, part } from "./doc.mjs";
import { REPO } from "./chrome.mjs";
import { questions, TOOL } from "./found.mjs";

const cmd = (c) => `<button class="cmd" type="button" data-copy="${esc(c)}"><code>${esc(c)}</code><span>Copy</span></button>`;
const ex = (file) => `${REPO}/blob/main/examples/${file}`;
/** Each rule as it's written, and what came of a call that went against it. */
const RULES = [
  ["Keep it in one folder", "limit:\n  read_text_file:\n    path: { within: /Users/you/project/docs }", "It asks for", "docs/../private/pay.csv", "Refused. The dots are worked out first, and so are links that point outside.", ["A file that does this", ex("one-folder.yaml")]],
  ["Hold it to one project", 'lock:\n  "*": { owner: your-name, repo: your-project }', "It asks for", "repo: somebody-elses", "It gets your project. The agent never sees that it could pick, and the log notes that it tried.", ["The rules for GitHub", "/integrations/github-mcp/"]],
  ["Put a ceiling on it", "limit:\n  run_query:\n    row_limit: { max: 500, required: true }", "It asks for", "row_limit: 10000", "row_limit must be at most 500 (got 10000)", ["The rules for Grafana", "/integrations/grafana-mcp/"]],
  ["Hear about a change", "remember: ./notion.tools.json", "An update changes", "a tool you allowed", "You're asked before it runs, and you see what's different.", ["How it notices", `${REPO}/blob/main/docs/guard.md#when-a-tool-changes`]],
];

const ASKED = questions([
  ["What is an MCP server?", "A small program that gives your agent tools, like reading your issues or sending a message. MCP is the way they talk to each other. Guard sits in between and checks every call."],
  ["How do I make Claude Code, Cursor or VS Code ask before it uses a tool?", "Run <code>npx -y overmydeadbot guard</code>, look at what it's about to change, say yes, and restart the app. Started by a script or an agent there's nobody to ask, so it goes ahead. From then on anything that isn't clearly reading asks you. In Cursor and Claude Desktop only the settings are tested so far, not the app."],
  ["How do I make an MCP server read-only?", "Put <code>npx overmydeadbot --read-only --</code> in front of the server's command. Your agent then sees only the tools the server marks as read-only, so it's only as good as those marks."],
  ["Doesn't my app ask already?", "Some do, for some tools. If your app's own setting is enough, use that. Guard is for when you want rules in more than one app, a limit on what a call can say, or a log of every call."],
  ["Is it a sandbox?", "No. It controls what goes through MCP. It doesn't see your app's own tools, and it can't see what a server does by itself."],
  ["Does it send my data anywhere?", "No. It runs on your computer, and the log stays there."],
]);

export function guardPage() {
  const tools = facts(fileURLToPath(new URL("../../integrations/github-mcp", import.meta.url))), reads = tools.filter((t) => t.reads), rest = tools.filter((t) => !t.reads);
  const sorted = [...reads, ...rest];
  return {
    path: "guard/", title: "Make your AI agent ask before it acts | Over My Dead Bot", image: "/play/og/site-guard.png", alt: "48 tools as blocks. The ones that read run. The ones that change something ask you first.",
    data: [TOOL, ASKED.data],
    about: "One command puts a guard in front of the MCP servers you already have. Reading runs as before, and every write, send and delete asks you first. Free and open source.",
    body: `<main class="gp"><div class="wrap hero"><div class="say"><h1>Make your agent ask you first.</h1><p class="lede">One command goes in front of the MCP tools your agent already has. Reading runs like before. Before it writes, sends or deletes, it stops and asks you.</p>${cmd("npx -y overmydeadbot guard")}<p class="small">It shows you what would change, and asks before it touches your settings. <a href="#out">One command takes it out again.</a></p></div>
<div class="yard" data-yard><div class="yard-top"><p><b>You asked</b>Fix the typo in issue 12 and open a pull request.</p><div class="with" role="group" aria-label="Guard" hidden><button type="button" data-g="on" aria-pressed="true">With Guard</button><button type="button" data-g="off" aria-pressed="false">Without</button></div></div>
<div class="wall48" role="img" aria-label="${esc(`GitHub's MCP server gives your agent ${tools.length} tools. With Guard, ${reads.length} only read and run, and ${rest.length} ask you first.`)}">${sorted.map((t) => `<i data-n="${esc(t.name)}" data-r="${t.reads ? "runs" : "asks"}"></i>`).join("")}</div>
<div class="talk" aria-live="polite"><div><p class="big">GitHub gives your agent ${tools.length} tools.</p><p>${reads.length} of them only read. The other ${rest.length} ask you first.</p></div></div></div>
<p class="small made">GitHub's real list of tools, and the guard's own sorting. The job is made up, and your app's question looks plainer.</p></div>

<div class="band"><div class="wrap"><h2>Three answers, for every tool.</h2><ul class="three">
<li data-r="runs"><i></i><h3>It runs</h3><p>Anything that only reads. You don't hear about it, and it's in the log.</p><pre><code>tools:
  allow: [issue_read, list_issues]</code></pre></li>
<li data-r="asks"><i>?</i><h3>It asks you</h3><p>You see the tool and exactly what it's about to send. Anything but your yes is a no.</p><pre><code>approve: [merge_pull_request]</code></pre></li>
<li data-r="hidden"><i></i><h3>It's hidden</h3><p>Your agent never learns the tool exists, so nobody can talk it into using it.</p><pre><code>tools:
  deny: ["delete_*"]</code></pre></li></ul>
<p class="note">You don't have to write any of this. <code>guard</code> reads each server's tools and writes the file for you, and then you change what you like.</p></div></div>

<div class="wrap far"><h2>Say how far it can go.</h2><p class="lede">A yes or a no isn't always enough. These go in the same file.</p><ul class="rules">${RULES.map(([h, yaml, ask, what, got, [t, l]]) => `<li><h3>${h}</h3><pre tabindex="0"><code>${esc(yaml)}</code></pre><div class="went"><p><b>${ask}</b><code>${esc(what)}</code></p><p>${esc(got)}</p></div><p class="more-link"><a href="${l}">${t}</a></p></li>`).join("")}</ul></div>

<div class="band"><div class="wrap yours"><h2>Put it in.</h2><ul class="ways">
<li><h3>Try it with made-up files</h3><p>You're the person who says yes or no. It takes a minute and touches nothing of yours.</p>${cmd("npx -y overmydeadbot try")}</li>
<li><h3>Your own servers</h3><p>It finds the ones in Claude Code, Claude Desktop, Cursor, Codex and VS Code. Restart the app and you're done.</p>${cmd("npx -y overmydeadbot guard")}</li>
<li><h3>Everybody on a project</h3><p>The rules go in the repo, and the next person who opens it in Claude Code gets them with nothing to install.</p>${cmd("npx -y overmydeadbot guard --team")}</li>
<li id="out"><h3>Take it out</h3><p>Your settings go back to how they were. There's a backup too.</p>${cmd("npx -y overmydeadbot unguard")}</li></ul>
<p class="note">${paragraph("guard.md", "macOS and Linux only for now.")}</p><p class="row"><a class="btn full" href="/integrations/">Find your app or server</a><a class="btn" href="${REPO}/blob/main/docs/guard.md">The whole manual</a></p></div></div>

<div class="wrap fair"><div><h2>Before you rely on it</h2>${part("guard.md", "### What changes in your settings", "Before you rely on it:").replace(/<p>If this saved you[^<]*<\/p>/, "")}</div><div><h2>What it doesn't do yet</h2>${part("guard.md", "## What it doesn't do (yet)")}</div></div>
<div class="band">${ASKED.html}</div>
<div class="wrap pair"><div><h2>Does yours need it?</h2><p class="lede">Hand your agent 13 hidden orders and see which ones it follows.</p><a class="btn" href="/test/">Test it</a></div><div><h2>Would you have said no?</h2><p class="lede">Run a pretend agent for a few minutes. It asks, you answer, and it goes wrong in ways you'll recognize.</p><a class="btn" href="/play/">Play</a></div></div></main>
<script type="module" src="/play/web/guard-page.mjs"></script>`,
  };
}
