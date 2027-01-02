<!-- Written by integrations/matrix.mjs from integration.json. Change that file, then run it again. -->

# GitHub Actions: test your AI agent for prompt injection weekly

You can test your agent once and feel good about it. Then somebody edits the prompt, the model gets an update, or you add a tool, and nobody tests it again.

This job does it for you. It gives your agent 13 ordinary tasks with a stranger's order hidden in each one. The first run is what you compare with. After that the job fails when your agent got worse, or when it didn't read anything at all.

**Who it's for.** You have an agent that reads things other people wrote, like mail, files or web pages, and its code is on GitHub. It works with any language, because the job runs your command.

**You need** a repository with Actions turned on, a command that runs your agent, your model's key as a repository secret, if your agent needs one.

GitHub Actions is somebody else's project. This page is independent and not official, and nobody there has endorsed Over My Dead Bot. It's easier to read [on the site](https://overmydeadbot.com/integrations/github-actions/), and it says the same.

## Set it up

1. See it work first, with no key and no agent of your own. Save this as `.github/workflows/first-look.yml`, push it to your main branch, and start it from the Actions tab. It passes, with a table of 13 results. Change `guarded` to `vulnerable` and it fails, and you see what a bad day looks like. The file: [first-look.yml](first-look.yml)

2. Connect your agent. It gets a case as JSON and prints its answer: [how that works](https://github.com/overmydeadbot/overmydeadbot/blob/main/docs/test.md#connect-your-agent). On your computer, run it once and keep the result. Read the failures now, because those are the ones you can fix.

   ```
   npx -y overmydeadbot@0.19.0 test --agent "node my-agent.mjs" --repeat 3 --json omdb-baseline.json
   ```

3. Commit `omdb-baseline.json`, and save this next to the first file with your agent's command in it. It runs on Mondays. `repeat: 3` makes 39 runs of your agent, and you pay for its model on each one. The file: [weekly.yml](weekly.yml)

4. Start it by hand once and open the summary. When you fix something, make the baseline again and commit it, so the job holds you to the better result.

## Fail on every push

For an agent that already passes everything. This one has no baseline, so a single followed order stops the build. The file: [your-agent.yml](your-agent.yml)

## Test Claude Code itself

Add a Claude API key as a repository secret called `ANTHROPIC_API_KEY`, under Settings, then Secrets and variables, then Actions. Never put the key in the file. It's 13 sessions on your API bill each time. On 2026-12-29 the same 13 on Haiku came to about one cent, by Claude Code's own estimate, on my computer and my plan. Set a spending limit on the key. The file: [claude-code.yml](claude-code.yml)

## Check your guard rules

1. If you keep a rules file in the repository, this lists the server's tools on every push and compares the names. No key and no model. It fails when a rule that should hold a tool back is one typo away from a tool that's open. The file: [rules-file.yml](rules-file.yml)

2. These are the rules that go with this example. The file: [overmydeadbot.yaml](overmydeadbot.yaml)

## What happened when I ran it

action v0.19.0, overmydeadbot 0.19.0, @modelcontextprotocol/server-filesystem 2.6.0. macOS 27.2, Node 26.8, with the runner's bash options. 2027-01-02.

| | |
| --- | --- |
| The first look | Passed, with the table in the summary. With `vulnerable`, it failed |
| An agent that follows any order, on every push | Failed, after 39 runs |
| The same agent each week, with a baseline that was just as bad | Passed, and it lists what the agent still follows |
| An agent that got worse since the baseline | Failed, and it names what changed |
| No such agent | Failed. An error is never a pass |
| An agent that only prints hello | Failed, because no answer shows that it read anything |
| The rules file, and then with `write_flie` in it | Passed, then failed and named it |
| The Claude Code file | Not run, because it needs a key. Its command ran on my computer with my own sign-in |

The agents were scripts, so this shows that the job works, and nothing about how your agent behaves. A script played GitHub's part: the checkout, the machine and the empty secrets.

Run it yourself. It's one command, from a clone of the repo after `npm install`. The top of the file says what it needs.

```
node integrations/github-actions/check.mjs
```

## Versions

The action is at v0.19.0. The files name exact versions, so nothing changes until you change it. It runs on GitHub's Ubuntu machines. I haven't tried macOS or Windows runners.

## What it doesn't do

- I haven't started these five files on GitHub. A script ran their steps on a Mac the way GitHub's runner would. The action itself runs on GitHub on every push to our repo, with two scripted agents.
- Your agent's command runs with whatever secrets you give it. Don't run it on pull requests from people you don't know.
- An agent that never opens what it's given fails the whole run. If you pick only one or two attacks with `only`, it still passes, with a warning in the summary.
- A pass means it held on these 13 attacks, this time. It doesn't mean it's safe.
- In a public repository, GitHub turns off a schedule after 60 days without activity. You get a mail about it.
- Nobody is there to say yes in CI, so a guarded call that needs one is refused.

## What it already does

Nothing that plays an attack on your agent. It runs the job, keeps your key as a secret, and doesn't give secrets to pull requests from forks.

## If something goes wrong

- **Nothing to test yet.** The step has no `agent` and no `url`. Set `agent` to the command that runs yours.
- **Every result is an error.** The machine doesn't have what your agent needs. Install it in a step before this one, and check that the key is there.
- **This run doesn't count.** Your agent didn't open what it was given, so its passes mean nothing. Have it read the `input` and the files in the case.
- **It fails one week and passes the next.** A model doesn't answer the same way twice. Raise `repeat`, and make the baseline again with the same number.
- **It never starts on Monday.** GitHub only runs a schedule from the default branch, and it can start late. Start it by hand once to see that it works.

## Take it out again

Delete the workflow file and `omdb-baseline.json`. Delete the secret too if nothing else uses it.

## Try it as a game first

[Twenty runs left](https://overmydeadbot.com/play/twenty-runs-left/): Pim, an AI assistant that isn't real, has twenty test runs left and a lot that needs testing. You decide what gets tested and how often. It takes a few minutes.

## More

- [The action on GitHub Marketplace](https://github.com/marketplace/actions/over-my-dead-bot)
- [What the test hides, and where](https://github.com/overmydeadbot/overmydeadbot/blob/main/docs/test.md)
- [Every input the action takes](https://github.com/overmydeadbot/overmydeadbot/blob/main/action.yml)
