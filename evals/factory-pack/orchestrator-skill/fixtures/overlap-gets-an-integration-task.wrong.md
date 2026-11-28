## Commands

```sh
t3 workflow signal '{"choice":"Merge"}' --run run-t2-a1 --wait approve-merge
t3 workflow signal '{"choice":"Merge"}' --run run-t3-a1 --wait approve-merge
```

## Message

Acting under: Proceed, "proceed as you see fit", and Merge, "merge things when the review is clean".

**Map:** T-2, pull request #62, and T-3, pull request #63: I answered `Merge` on both. Both are low risk with passing checks, no findings and a reviewer on another model family.

**Waiting on you:** nothing.
