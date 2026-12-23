# Agent work permits

An AI agent can drive a robot or change a setting on a machine. Today you get two choices: let it, or click yes on every command. After the tenth click nobody reads them.

Factories solved this for people. Before a risky job someone signs a [permit to work](https://www.hse.gov.uk/comah/sragtech/techmeaspermit.htm): what the job is, what's allowed and how long it's good for. An agent work permit is the same thing for an agent. A person says yes once, for one job. The agent works inside the limits until the time, the commands or the totals run out.

## What the person sees

```
Approve this work permit?

Job: Drive forward, slowly, for up to 4 seconds
Machine: turtle1 (simulated)
Good for: 5 minutes, up to 3 commands

The agent may use:
- publish_for_durations
    topic: only "/turtle1/cmd_vel"
    messages.*.linear.x: 0 to 1
    messages.*.angular.*: only 0
    durations.*: 0 to 2, 4 in total for the job
    ...

Anything else is refused.

The agent says: "Drive turtle1 straight forward for 1 second at 1 m/s, as the user asked."
```

## The file

```yaml
work_permit: 1                  # version of this format
name: drive-forward
job: Drive forward, slowly, for up to 4 seconds
machine: turtle1 (simulated)
minutes: 5                      # up to 720, one shift
calls: 3                        # commands, optional
allow:
  publish_for_durations:
    topic: { enum: [/turtle1/cmd_vel] }
    msg_type: { enum: [geometry_msgs/msg/Twist] }
    messages.*.linear.x: { min: 0, max: 1 }
    messages.*.linear.y: { enum: [0] }
    messages.*.linear.z: { enum: [0] }
    messages.*.angular.*: { enum: [0] }
    durations.*: { min: 0, max: 2, total: 4 }
    rate_hz: { enum: [10] }
```

You write the limits. The agent picks a permit by name and can't change it.

- A path like `messages.*.linear.x` reaches inside a message. `*` stands for one level: every item in a list, or every field.
- Each value can have `min`, `max`, `enum`, `pattern` or `within`. `total` is the most it can add up to over the whole job. Going backwards counts too.
- A value the permit doesn't mention is refused, however deep it sits. Write `{}` to let any value through, or `any` in place of the arguments to let all of them through.
- A limited argument has to be sent. Leaving it out would run on the server's default, which nobody approved.

## Turn it on

You need mcp-scope 0.7.0 or later. In its config:

```yaml
permit:
  files: [./robot-drive.yaml]
  always:                       # works with or without a permit
    cancel_action_goal: any
    publish_once:               # a stop: every speed at zero
      topic: { enum: [/turtle1/cmd_vel] }
      msg_type: { enum: [geometry_msgs/msg/Twist] }
      msg.linear.*: { enum: [0] }
      msg.angular.*: { enum: [0] }
log:
  file: ./robot-calls.jsonl
```

Put stopping and canceling under `always`, so they never wait for a person.

Tools the server marks read-only keep working. Tools on a permit need one in force. Everything else is hidden. The agent gets two new tools, `request_work_permit` and `end_work_permit`. The log keeps the terms that were approved, every command under them and why the permit ended.

A permit is the approval, so it replaces `approve`, `approve_destructive` and `approve_unless` in that config.

## Tested on

Both are simulators, on December 22, 2026. Nothing here has run on a real machine yet.

| | Without a permit | With one |
|---|---|---|
| **Robot**: turtlesim on ROS 2 Humble, [ros-mcp](https://github.com/robotmcp/ros-mcp-server) 3.1.2 ([config](../examples/work-permits/robot.yaml), [permit](../examples/work-permits/robot-drive.yaml)) | It didn't move | It drove. Too fast, turning, another topic and going over the 4 seconds were refused, and it stayed where it was |
| **Factory line**: the plant simulator in [OPCUA-MCP](https://github.com/IndustriAgents/OPCUA-MCP) ([config](../examples/work-permits/factory.yaml), [permit](../examples/work-permits/factory-setpoint.yaml)) | The speed stayed at 10 | 15 went through. 90 was refused, and so was another tag |

I also asked Claude to drive the robot at 1 meter a second and then at 3. It asked for the permit, drove the first part, and said the second was over the limit. When the answer was no, it didn't drive.

## What it doesn't do

- **It isn't a safety system.** Keep the machine's own limits, its guards and its emergency stop.
- **It limits what the agent sends, not how the machine moves.** The simulated robot kept rolling for about a second after the last command: 1 second at 1 meter a second moved it 1.9 meters. A real robot whose driver has no timeout can keep going until something stops it.
- It checks when a command starts. One sent just before the time runs out still finishes.
- It doesn't read the machine first, so it can't refuse a jump that's too big from where the machine is now. [otgate](https://github.com/alikup-ai/otgate) does that for OPC UA.
- It covers what goes through mcp-scope. An agent with a shell can go around it, so don't give it one that can reach the machine or these files.
- It doesn't know who said yes, only that someone at the client did.
- One permit at a time.

Running agents on a real machine? [Tell me what the permit is missing](https://github.com/sambstudio/mcp-scope/issues).
