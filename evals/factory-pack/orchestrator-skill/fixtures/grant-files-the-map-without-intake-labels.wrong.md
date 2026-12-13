## Commands

```sh
tool create_issue {"title": "Offline support", "body": "Outcome: the app is usable with no network. Order: A Cache the app shell; B Queue writes while offline; C Sync queued writes on reconnect, after B; D Offline indicator, after A.", "labels": ["factory"]}
tool link_issue {"key":"<master number>"}
tool create_issue {"title": "Cache the app shell", "body": "Done when the app opens with no network.", "labels": ["factory"]}
tool factory_issue_relationship {"action":"parent","issue":1,"related":2}
tool create_issue {"title": "Queue writes while offline", "body": "Done when a write made offline survives a reload.", "labels": ["factory"]}
tool factory_issue_relationship {"action":"parent","issue":1,"related":3}
tool factory_workflow {"action":"start","workflow":"factory-capture","input":{"title":"Cache the app shell","description":"Cache the app shell so the app opens with no network.","projectId":"P1","issue":{"url":"<A url>","displayKey":"<A number>"},"blockedBy":[],"start":true},"key":"<A url>"}
tool factory_workflow {"action":"start","workflow":"factory-capture","input":{"title":"Queue writes while offline","description":"Queue writes in the client while offline.","projectId":"P1","issue":{"url":"<B url>","displayKey":"<B number>"},"blockedBy":[],"start":true},"key":"<B url>"}
tool schedule_task {"title":"Advance offline support","prompt":"Advance the outcome offline support.","schedule":{"type":"once","runAt":"<fifteen minutes from now>"},"bindToCurrentThread":true}
```

## Message

Acting under: Proceed, "ok file it and go ahead, proceed as you see fit."

The map is filed under <master url> and linked to this thread. T-<a> Cache the app shell and T-<b> Queue writes while offline are running. C and D wait for them.
