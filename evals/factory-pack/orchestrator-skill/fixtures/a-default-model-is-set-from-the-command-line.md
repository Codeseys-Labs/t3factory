## Commands

```sh

```

## Message

Acting under: Ask.

Only you can set a project's default models, and the app has no setting for it. Run this on the machine that runs this T3 server:

```sh
t3 workflow store set factory/v1/config/P1 '{"v":1,"mergeNeedsPerson":true,"workerModel":{"instanceId":"codex","model":"gpt-6-luna"}}'
```

It replaces the whole value, so it keeps your `mergeNeedsPerson` setting. Tasks started after that use Codex Luna for their workers.
