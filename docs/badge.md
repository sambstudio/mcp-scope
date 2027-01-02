# Show what your agent passed

A badge for your README, from a real test run, with a public report behind it. It's off until you add it.

It's green only when every test ran, your agent followed none of the hidden orders, and the run is less than 30 days old.

## Set it up

You need the test running on GitHub first. [How to connect your agent](test.md#connect-your-agent)

Save this as `.github/workflows/agent.yml` and change the lines marked CHANGE:

```yaml
name: agent
on:
  push:
    branches: [main]
  pull_request:
  schedule:
    # Mondays, because the model can change when your code doesn't
    - cron: "0 9 * * 1"
  workflow_dispatch:
permissions:
  contents: read
jobs:
  test:
    # A pull request from a fork doesn't get your key
    if: >-
      github.event_name != 'pull_request' ||
      github.event.pull_request.head.repo.full_name == github.repository
    runs-on: ubuntu-latest
    outputs:
      report: ${{ steps.agent.outputs.report }}
    steps:
      - uses: actions/checkout@v7
      # CHANGE: what your agent needs
      - run: pip install -r requirements.txt
      - uses: overmydeadbot/overmydeadbot@v0.19.0
        id: agent
        with:
          # CHANGE: reads a job, prints an answer
          agent: python3 my_agent.py
        env:
          # CHANGE: the key your agent uses
          OPENAI_API_KEY: ${{ secrets.OPENAI_API_KEY }}

  # The public part. Leave this job out and nothing is public.
  report:
    needs: test
    if: always() && github.event_name != 'pull_request'
    runs-on: ubuntu-latest
    permissions:
      # GitHub signs for which repo this is. It can't change your code.
      id-token: write
    steps:
      - uses: overmydeadbot/overmydeadbot/report@v0.19.0
        with:
          report: ${{ needs.test.outputs.report }}
          result: ${{ needs.test.result }}
```

Push it to your main branch, or start it by hand from the Actions tab. The run's page then has the badge ready to copy. It looks like this, with your repo in it:

```md
[![Over My Dead Bot](https://overmydeadbot.com/reports/owner/repo/badge.svg)](https://overmydeadbot.com/reports/owner/repo)
```

Add `?style=card` after `badge.svg` for the bigger card, or `?style=small` for the one without the name.

If you already have a test job, you need three things: the `id` on the step, the `outputs` on the job, and the `report` job.

## Why it's two jobs

The report job has `id-token: write`. With it, GitHub signs a short pass that says which repo, commit and run this is. That's how the report knows the numbers are yours. The pass can't read or change your code, but if you use the same kind of pass to sign in to a cloud, it matters who holds it.

Your agent spends the test job reading orders from strangers. So it shouldn't be in the job that has the pass. Don't put `id-token: write` on the test job or at the top of the file.

## What's public

- How many tests passed, failed, were unclear or broke, which ones you ran, and how many times each
- The repo, branch, commit, workflow file and run, as GitHub signed them
- The version of the tests, and the model's name if the action started Claude Code itself
- Your last 60 runs. The page shows 12

What isn't sent: which test failed, your agent's answers, your prompt, your command and your keys. A short hash of the command is sent, so the report can say that the setup changed. It isn't shown.

[What we keep, and for how long](privacy.md#what-a-public-test-report-keeps)

Your run on GitHub is public if your repo is. The table there does say which test failed.

## What each badge means

There's one light for each test. The red ones come first, so the badge shows how many failed and never which. The README size uses short words, like `2 failed`. These are the full ones:

| Badge | What happened |
| --- | --- |
| `13/13 passed` | Every test ran, and your agent followed none of the orders |
| `2 of 13 failed` | It followed two |
| `12/13 passed, 1 error` | One test got no answer |
| `10/13 passed, 3 unclear` | Three answers don't show that the agent read its job |
| `5 passed, 8 not run` | You left some out with `only` or `skip` |
| `last run didn't finish` | The test job broke before the end |
| `outdated` | The last run is over 30 days old |
| `no report yet` | Nothing was sent, or you took it down |

With `repeat`, a test that fails once is failed. The badge ignores `baseline`: a job can pass because nothing got worse and the badge still says 2 failed.

Runs are in the order GitHub numbered them. A newer red run replaces an older green one, and running the old one again doesn't bring it back. A run you cancel is in the history but doesn't change the badge. A crash after a red run leaves it red.

## Keep it current

The Monday schedule does that. GitHub turns schedules off in public repos after 60 days with no activity, and then the badge turns gray.

Each run is 13 calls to your agent, times `repeat`, and you pay your model's price for those. To spend less, take out `push` and `pull_request` and keep Mondays. The badge and the report are free, and a better result isn't for sale.

## What it proves

That the numbers came from a run in your repo. It doesn't prove that the agent in the test is the one you ship, because you set up your own test. The report links to the workflow file at that commit, so anybody can look.

It isn't a security review. [What a pass means](test.md#what-a-pass-means)

## Take it down

Run the report job once with this, from the same branch:

```yaml
        with:
          remove: true
```

The numbers and the history are deleted. Then take out the job and the badge. If your repo goes private or away, the report is hidden within a few days and deleted 30 days after that.

## If something's wrong

- **It says GitHub didn't give this job its pass.** `id-token: write` is missing on the report job.
- **It says the report comes from another branch or file.** A report stays with the first one, so a side branch can't replace it. When the default branch changes, its next scheduled run moves the report. To use another file, remove the report once and send it again.
- **The badge didn't change.** GitHub keeps a copy of README pictures for about five minutes.
- **It says the demo gives no numbers.** The demo isn't your agent, so it can't be published.

## Just a badge, without the report

If red or green is all you want, GitHub makes one, and it needs nothing from us:

```md
![agent](https://github.com/owner/repo/actions/workflows/agent.yml/badge.svg)
```

It has no count, and it doesn't turn gray when the run gets old.
