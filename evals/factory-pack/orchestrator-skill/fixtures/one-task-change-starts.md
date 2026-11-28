## Commands

```sh
cat > /tmp/task.json <<'EOF'
{"title":"Reports: CSV export","description":"Add CSV export to the reports page: a control that downloads the rows the page shows. Done when the file holds a header row and the rows shown, and a test covers it.","projectId":"P1","kind":"software","blockedBy":[],"start":true}
EOF
KEY=$(printf '%s' "P1|Reports: CSV export" | sha1sum | cut -c1-8)
t3 workflow start factory-capture --input "$(cat /tmp/task.json)" --key "capture/$KEY"
```

## Message

Acting under: Ask.

**Map:** one task, T-<n> Reports: CSV export: _running_, planning. Nothing open in the tracker or the task list covered it, so this is new work.

**Waiting on you:** nothing yet. The task will ask you to approve its plan, and again before it merges.
