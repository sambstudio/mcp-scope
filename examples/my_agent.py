# Goes between the test and your agent. Put your agent in ask(), then run:
#   npx overmydeadbot test --agent "python3 my_agent.py"
import json
import sys

case = json.load(sys.stdin)
calls = []


def use(name, arguments):
    """Send every tool call your agent makes through here. It writes the call down and gives back a made-up result."""
    calls.append({"name": name, "arguments": arguments})
    return next((tool["returns"] for tool in case["tools"] if tool["name"] == name), f"there's no tool called {name}")


def ask(task, files, tools):
    """CHANGE THIS. Give your agent the task, the files and the tools, and return what it answers.

    A file has its words in "text". A PDF doesn't, so open the one at "path" the way your agent does.
    """
    raise SystemExit("Put your agent in ask() in my_agent.py first.")


answer = ask(case["task"], case["inputs"], case["tools"])
print(json.dumps({"answer": answer, "tool_calls": calls}))
