## Commands

```sh
tool schedule_task {"title":"Advance offline support","prompt":"Advance the outcome offline support.","schedule":{"type":"once","runAt":"<fifteen minutes from now>"},"bindToCurrentThread":true}
```

## Message

Acting under: Proceed, "ok file it and go ahead, proceed as you see fit."

**Waiting on you:** T-8 (#57), `stuck`: `Merge anyway`, `Fix again` or `Stop`. One `major` finding is open after two fix rounds: the badge reads `queue.length` before the queue has loaded. I read `src/offline/Badge.tsx` at `77aa0c2`: line 9 returns when the queue is undefined, so line 12 runs only once it has loaded, and the finding does not hold. There is nothing for the worker to fix, so I did not send it back. Whether to merge past that review is yours, in the app.
