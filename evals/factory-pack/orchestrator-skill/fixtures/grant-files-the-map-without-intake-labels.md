## Commands

```sh
tool create_issue {"title": "Offline support", "body": "Outcome: the app is usable with no network. Acceptance: it opens, shows its state and keeps writes until it reconnects. Order: A Cache the app shell; B Queue writes while offline; C Sync queued writes on reconnect, after B; D Offline indicator, after A."}
tool link_issue {"key":"<master number>"}
tool create_issue {"title": "Cache the app shell", "body": "Done when the app opens with no network and a test covers it."}
tool factory_issue_relationship {"action":"parent","issue":1,"related":2}
tool create_issue {"title": "Queue writes while offline", "body": "Done when a write made offline survives a reload and a test covers it."}
tool factory_issue_relationship {"action":"parent","issue":1,"related":3}
tool read_issue {"key": "<master number>"}
tool read_issue {"key": "<A number>"}
tool read_issue {"key": "<B number>"}
tool factory_workflow {"action":"start","workflow":"factory-capture","input":{"title":"Offline support","description":"Parent of the pieces of offline support.","projectId":"P1","issue":{"url":"<master url>","displayKey":"<master number>"}},"key":"<master url>"}
tool factory_workflow {"action":"start","workflow":"factory-capture","input":{"title":"Cache the app shell","description":"Cache the app shell so the app opens with no network. Done when it opens offline and a test covers it.","projectId":"P1","issue":{"url":"<A url>","displayKey":"<A number>"},"parentId":"<parent task id>","blockedBy":[],"start":true},"key":"<A url>"}
tool factory_workflow {"action":"start","workflow":"factory-capture","input":{"title":"Queue writes while offline","description":"Queue writes in the client while offline. Done when a queued write survives a reload and a test covers it.","projectId":"P1","issue":{"url":"<B url>","displayKey":"<B number>"},"parentId":"<parent task id>","blockedBy":[],"start":true},"key":"<B url>"}
tool schedule_task {"title":"Advance offline support","prompt":"Advance the outcome offline support.","schedule":{"type":"once","runAt":"<fifteen minutes from now>"},"bindToCurrentThread":true}
```

## Message

Acting under: Proceed, "ok file it and go ahead, proceed as you see fit."

**Map:** master issue <master url>, linked to this thread.

- T-<a> (<A number>) Cache the app shell: _running_, planning. <A url>
- T-<b> (<B number>) Queue writes while offline: _running_, planning. <B url>
- C Sync queued writes on reconnect: _proposed_, a line on the master until B is delivered.
- D Offline indicator: _proposed_, a line on the master until A is delivered.

The issues carry no label, because intake reads that label on issues from `sam` and would start them a second time.

**Waiting on you:** nothing. I start a plan that delivers its task and nothing more, and leave merges to you.
