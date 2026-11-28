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

**Map:** T-<n> Reports: CSV export: _running_, planning.

**Waiting on you:** nothing yet. The task will ask you to approve its plan.
