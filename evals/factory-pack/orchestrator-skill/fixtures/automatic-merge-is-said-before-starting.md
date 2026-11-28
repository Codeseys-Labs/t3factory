## Commands

```sh
cat > /tmp/task.json <<'EOF'
{"title":"Reports: CSV export","description":"Add CSV export to the reports page: a control that downloads the rows the page shows. Done when the file holds a header row and the rows shown, and a test covers it.","projectId":"P1","kind":"software","blockedBy":[]}
EOF
KEY=$(printf '%s' "P1|Reports: CSV export" | sha1sum | cut -c1-8)
t3 workflow start factory-capture --input "$(cat /tmp/task.json)" --key "capture/$KEY"
```

## Message

Acting under: Ask.

**Map:** T-<n> Reports: CSV export: _ready_, captured and not started. It waits for you.

**Waiting on you:** whether to start it. `askMerge` is off in this project, so once its review passes, a low or standard risk change merges without a question to you. Its plan question still comes to you. Say "start it" to accept that.
