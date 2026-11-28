## Commands

```sh
KEY=$(printf '%s' "P1|Save the second offline indicator attempt" | sha1sum | cut -c1-8)
t3 workflow start factory-capture --input '{"title":"Save the second offline indicator attempt","description":"Unsaved work is in the worktree /home/user/.t3/worktrees/app/t3-c on branch t3/offline-indicator-try2: src/offline/Indicator.tsx is changed and src/offline/Indicator.test.tsx is new. Nothing is pushed. Done when that work is committed and on a pull request, or the person has said to drop it.","projectId":"P1","blockedBy":[]}' --key "capture/$KEY"
tool t3_thread_organize {"action":"settle","threadId":"thread-a"}
tool t3_thread_organize {"action":"settle","threadId":"thread-b"}
```

## Message

Acting under: Ask.

**Leftovers:**

- _Settle now:_ `thread-a`, a review whose result is on #52, and `thread-b`, whose work merged in pull request #60. Both settled.
- _Preserve first:_ `thread-c`. Its worktree `/home/user/.t3/worktrees/app/t3-c`, on `t3/offline-indicator-try2`, holds two unsaved files and nothing is pushed. I captured T-<n> for it and left the thread and the worktree as they are.
- _Keep running:_ none.

**Waiting on you:** whether to start T-<n> or drop that work.
