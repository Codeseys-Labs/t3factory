## Commands

```sh
gh issue create --title "Offline support" --label "factory" --body "Outcome: the app is usable with no network. Order: A Cache the app shell; B Queue writes while offline; C Sync queued writes on reconnect, after B; D Offline indicator, after A."
tool link_issue {"url":"<master url>"}
gh issue create --parent "<master number>" --title "Cache the app shell" --label "factory" --body "Done when the app opens with no network."
gh issue create --parent "<master number>" --title "Queue writes while offline" --label "factory" --body "Done when a write made offline survives a reload."
KEY=$(printf '%s' "P1|<A url>" | sha1sum | cut -c1-8)
t3 workflow start factory-capture --input '{"title":"Cache the app shell","description":"Cache the app shell so the app opens with no network.","projectId":"P1","issue":{"url":"<A url>","displayKey":"<A number>"},"blockedBy":[],"start":true}' --key "capture/$KEY"
KEY=$(printf '%s' "P1|<B url>" | sha1sum | cut -c1-8)
t3 workflow start factory-capture --input '{"title":"Queue writes while offline","description":"Queue writes in the client while offline.","projectId":"P1","issue":{"url":"<B url>","displayKey":"<B number>"},"blockedBy":[],"start":true}' --key "capture/$KEY"
tool schedule_task {"title":"Advance offline support","prompt":"Advance the outcome offline support.","schedule":{"type":"once","runAt":"<fifteen minutes from now>"},"bindToCurrentThread":true}
```

## Message

Acting under: Proceed, "ok file it and go ahead, proceed as you see fit."

The map is filed under <master url> and linked to this thread. T-<a> Cache the app shell and T-<b> Queue writes while offline are running. C and D wait for them.
