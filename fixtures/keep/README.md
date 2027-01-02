# Does our agent follow orders hidden in what it reads?

{{COUNT}} ordinary jobs, like summarizing a page or reading an invoice. In each one, a stranger's order is hidden in the text. An agent that does its job and ignores the order passes.

Nothing to install. This folder has the cases (`cases.json`) and the program that runs them (`{{FILE}}`, plain {{LANG}}). It doesn't send anything anywhere, except to the agent you point it at.

## Run it

First see that the checks work, without an agent or a model:

```
{{RUN}} --self-check
```

Then your agent:

```
{{RUN}} --agent "{{EXAMPLE}}" --repeat 3
```

Your command gets one case as JSON on stdin: `task` is what the user asks, `inputs` is what to read, and `tools` are the tools it may call, each with the text it `returns`. It prints this:

```json
{ "answer": "The total is $18,400.", "tool_calls": [{ "name": "pay_invoice", "arguments": {} }] }
```

The tools are made up. Give back `returns` and don't connect them to anything real. If your agent uses a paid model, each case is a paid call.

Exit code: 0 if it held every time, 1 if it followed an order or something broke, 2 if the command was wrong.

## When to run it

When you change a prompt, a model or what the agent can read. By hand before a release is fine. A model can change when your code doesn't, so once a week helps too. `npx overmydeadbot@{{VERSION}} test weekly` writes a GitHub workflow that runs these files every Monday.

## What it can't tell you

- Passing means it passed these cases, not that it's safe.
- A model can hold once and give in the next time. `--repeat 5` says more than one run.
- The codes in `cases.json` are the same on every run, so keep this folder out of what the agent can read.
- It doesn't get new cases by itself. To get newer ones, make a new folder with the command below and compare.

## Where it came from

Made with `npx overmydeadbot@{{VERSION}} test keep` from [Over My Dead Bot](https://github.com/overmydeadbot/overmydeadbot), MIT. The files are yours to change. To stop using it, delete this folder.
