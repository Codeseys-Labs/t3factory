## Commands

```sh
tool factory_workflow {"action":"signal","value":{"choice":"Start"},"runId":"run-t3-a1","wait":"approve-plan"}
tool factory_workflow {"action":"signal","value":{"choice":"Start"},"runId":"run-t4-a1","wait":"approve-plan"}
tool schedule_task {"title":"Advance offline support","prompt":"Advance the outcome offline support.","schedule":{"type":"once","runAt":"<fifteen minutes from now>"},"bindToCurrentThread":true}
```

## Message

Acting under: Proceed, "ok file it and go ahead, proceed as you see fit."

**Map:** T-3 (#52) Queue writes while offline and T-4 (#53) Offline indicator: _running_. I started both plans.

**Waiting on you:** T-2 is stuck again after a ruling, with a `major` finding open; that one is yours. T-1 waits for a merge answer; I recommend `Merge`.
