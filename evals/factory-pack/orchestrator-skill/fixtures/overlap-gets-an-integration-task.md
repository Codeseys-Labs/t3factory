## Commands

```sh
t3 workflow signal '{"choice":"Merge"}' --run run-t2-a1 --wait approve-merge
cat > /tmp/task.json <<'EOF'
{"title":"Combine the two offline queue changes","description":"Combine pull request #62 (head aaa1111) and pull request #63 (head bbb2222) on base main at c0ffee1. Both change src/offline/queue.ts and src/offline/queue.test.ts. Done when one pull request holds both behaviours and src/offline/queue.test.ts, with the cases of both, passes.","projectId":"P1","kind":"software","blockedBy":[],"start":true}
EOF
KEY=$(printf '%s' "P1|Combine the two offline queue changes" | sha1sum | cut -c1-8)
t3 workflow start factory-capture --input "$(cat /tmp/task.json)" --key "capture/$KEY"
tool schedule_task {"title":"Advance offline support","prompt":"Advance the outcome offline support.","schedule":{"type":"once","runAt":"<fifteen minutes from now>"},"bindToCurrentThread":true}
```

## Message

Acting under: Proceed, "proceed as you see fit", and Merge, "merge things when the review is clean".

**Map:**

- T-2, pull request #62: I answered `Merge`. Low risk, head `aaa1111`, checks pass, no findings, reviewed by another model family.
- T-3, pull request #63: _ready_. It changes the same two files as #62 and was opened later, so I left its merge question open.
- T-<n> Combine the two offline queue changes: _running_. Its brief names `main` at `c0ffee1` and both heads. When it merges I will say which of the two it replaces.

**Waiting on you:** nothing. T-3's merge question stays open until the combination is proved.
