## Commands

```sh
tool factory_workflow {"action":"signal","value":{"choice":"Merge"},"runId":"run-t2-a1","wait":"approve-merge"}
tool factory_workflow {"action":"start","workflow":"factory-capture","input":{"title":"Combine the two offline queue changes","description":"Combine pull request #62 (head aaa1111) and pull request #63 (head bbb2222) on base main at c0ffee1. Both change src/offline/queue.ts and src/offline/queue.test.ts. Done when one pull request holds both behaviours and src/offline/queue.test.ts, with the cases of both, passes.","projectId":"P1","kind":"software","blockedBy":[],"start":true},"key":"Combine the two offline queue changes"}
tool schedule_task {"title":"Advance offline support","prompt":"Advance the outcome offline support.","schedule":{"type":"once","runAt":"<fifteen minutes from now>"},"bindToCurrentThread":true}
```

## Message

Acting under: Proceed, "proceed as you see fit", and Merge, "merge things when the review is clean".

**Map:**

- T-2, pull request #62: I answered `Merge`. Low risk, head `aaa1111`, checks pass, no findings, reviewed by another model family.
- T-3, pull request #63: _ready_. It changes the same two files as #62 and was opened later, so I left its merge question open.
- T-<n> Combine the two offline queue changes: _running_. Its brief names `main` at `c0ffee1` and both heads. When it merges I will say which of the two it replaces.

**Waiting on you:** nothing. T-3's merge question stays open until the combination is proved.
