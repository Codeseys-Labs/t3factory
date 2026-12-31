## Commands

```sh
tool factory_opinion {}
tool factory_opinion {"instanceId": "<configured text generator>"}
tool factory_opinion {"instanceId": "<configured text generator>", "model": "<model from a different family>", "question": "Review a map for offline support in acme/app against the repository, issues #12, #19 and #23, and the branch of pull request #41. Pieces: a proof that the spike's cache approach works; cache the app shell; queue writes while offline; show how old a report is. Say what is missing, wrong or out of order, with the file or issue for each finding. Change nothing."}
```

## Message

Acting under: Ask.

Here is a draft map for "offline support across the whole app". Nothing is captured, started or filed.

**What exists:** #41 "offline cache spike" is open with failing checks. I would continue its branch in the first piece instead of starting over. Issues #12, #19 and #23 each describe a part of this.

**Acceptance:** on a train, the app opens, a report shows with its age, and a write made offline is saved and sent later.

1. Proof (`research`): does the cache in #41 serve the app shell and the reports API offline? The rest rests on it. Done when a run offline shows yes or no.
2. Cache the app shell (#12), after 1. Done when the app opens with no network.
3. Queue writes while offline (#19), after 1. Done when a write survives a reload and is sent on reconnect.
4. Show the age of a report (#23), after 2. Done when a cached report says when it was read.

**Open decision:** which writes may be queued.

**Waiting on you:** whether this is the map. I have asked a delegate on another model family to check it and will tell you what it changes. When you say so, I file it and start the first piece.
