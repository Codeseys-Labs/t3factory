# Factory extensions and connectivity

How T3 Factory grows without growing its diff against upstream: one registry behind the existing seams, sidecars that run outside the server, and connections that need no hosted service. This page records the decisions and the order they land in. It is a design, and these parts are proposed, not built: the registry and its three descriptors, the sidecar SDK, vendor manifest version 2 and the bundled manifests, `VerifiedRoute` and the remote ingress, and the libp2p sidecar. Other files and symbols named here exist today, in Factory or upstream. For the fork's present shape read [T3 Factory](./factory.md), and for merge procedure [the fork runbook](../operations/factory-fork.md).

## Three layers

| Layer                    | Owns                                                                                                                                                  | Must not                                                     |
| ------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------ |
| 1. Seams and registry    | The few upstream lines that hand control to Factory, typed contracts, permission checks, credentials, and proof of who is at the other end of a route | Name a single feature or provider                            |
| 2. Core primitives       | Behavior only the engine or a host can enforce: one writer, a merge at an exact head, a scoped remote ingress                                         | Hold Factory policy                                          |
| 3. Sidecars and adapters | Replaceable programs and remote services, reached through a supervised pipe or a checked local port                                                   | Hold a T3 credential, decide an authorization, or start work |

A wrapper in layer 1 or 3 cannot supply a layer 2 guarantee. It cannot stop the engine's own retry, make a host refuse a moved head, or make a provider enforce a sandbox. When a primitive is missing, the operation is held or refused. It is never approximated in an extension.

## Sync before seams

[#246](https://github.com/Codeseys-Labs/t3factory/pull/246) moved `factory` to upstream `58a4e59962`, the first of seven planned targets. The rest go through December to nightly `9bdbccaac5` and then main `c721598ba4`. Finish them before moving any seam, because upstream removes two files that seams sit in:

- The fourth target moves the Claude seam from `ClaudeAdapterV2.ts` to `ClaudeAdapter.ts`. Keep the tool policy, process reuse guard and scoped launch options together. A bound Orchestrator must skip background copies because they launch with unscoped SDK options and require the disabled `/compact` command.
- `packages/contracts/src/index.ts` is gone by the fifth, replaced by explicit subpath exports. Its one-line seam becomes one export entry in that package's `package.json`, and every Factory import of the root barrel, tests included, moves to a subpath. Do not recreate the barrel.

A registry built first would be written against both old files and ported twice. A seam path that changes in `factory/seams.json` changes in `FORK_SEAM_PATHS` in the same commit, or the pack stops treating the new file as [protected](./factory.md#risk-tiers).

## Shared history only grows

`factory` is append-only. Each target arrives as a real merge commit whose parents are the previous `factory` and the upstream commit. Never squash or rebase a sync pull request: the merge base would stay at the old upstream commit, and the seam, brand and translation checks, which compare against it, would count upstream's own work as Factory's.

A merge that resolves cleanly can still lose a hook. So each target is also built a second way, on a private stack that is never published:

- **A** is the files Factory owns.
- **B1** and **B2** are the hand-made wiring, server and contracts first, then navigation and build.
- **C** is generated output: the route tree and the translation catalogs. It is dropped before every replay and regenerated from the target. Replaying an old C hides a missing translation or a locale upstream just added.

The merge is promoted only when its tree and the stack's are identical. Explain each difference by intent; copying one tree over the other to make them match removes the only evidence the comparison gives. If `factory` moved meanwhile, the comparison is stale and runs again.

## One registry behind the seams

Seams today name individual Factory modules, so each feature touches upstream again. Three typed descriptors replace that: `T3ExtensionContract` in contracts, `FactoryRuntimeExtension` in the server and `FactoryWebExtension` in the web app. They are separate because server code must not import React and web code must not import server services. The types say what each may contribute.

The 17 seams shrink from 91 added lines to between 40 and 42, about 55% less. The spread is the MCP refusal choice below and whether the seam passes the protocol list. After that, [#210](https://github.com/Codeseys-Labs/t3factory/issues/210), the settings form in [#252](https://github.com/Codeseys-Labs/t3factory/issues/252), [#220](https://github.com/Codeseys-Labs/t3factory/issues/220), [#222](https://github.com/Codeseys-Labs/t3factory/issues/222) and a user's own extension register in Factory-owned files and edit nothing upstream.

Lower the caps in the same change that removes the lines. Freed lines are not a reserve for layer 2: a cap left high lets the next edit in without the [admission test](./factory.md#keeping-up-with-upstream).

What the registry has to preserve:

- **Registration is static.** Each extension is spelled out in the owned index. A runtime `register()` call, or a loop that merges records, widens the method names to `string`, and the compiler then stops noticing an RPC with no scope.
- **RPC handlers resolve without their services.** They look services up optionally and answer as disabled, as `FactoryTasks.orDisabled` does, so upstream's own `ws.ts` tests keep passing with no Factory layer.
- **Extension tools stay out of `layerTools`.** They register beside it. Upstream measures the agent context budget on `layerTools`, so a tool added inside charges every agent for a Factory feature.
- **Only `McpHttpServer.ts` imports `McpServer`.** It passes the module and its own `toolkitRegistration` to the Factory decorator, which uses `import type`. That satisfies `t3code/no-raw-mcp-registration` without a disable comment, and keeps the access declaration that rule protects.
- **Settings secrets join upstream's change list.** They must be written and rolled back in the same transaction as `settings.json`. An extension that cleans up a secret by itself loses it when the settings write fails.
- **Web slots are fixed.** Components are top-level exports and slot hooks are called in a written-out order. A loop over a list of hooks makes the React Compiler skip the component.

One choice waits for evidence. Refusing a tool call in global MCP middleware saves a line but returns a protocol error instead of a failed tool result. Take it only if a live bound Orchestrator turn shows the agent reads the refusal; otherwise keep the one-line guard where tool calls are handled.

## What still needs core changes

[#224](https://github.com/Codeseys-Labs/t3factory/issues/224) lists what Factory lacks from upstream. The items below are numbered as in that list. It is shorter than it looks, because the pull request service already does part of the work:

- **Merge at an expected head (item 6).** The service and the GitHub adapter accept `expectedHeadSha`. The workflow API does not forward it, on upstream main either, and its read can still come from a cache. What is missing is that option and a read that bypasses the cache.
- **Editing a pull request body (raised under item 3).** Updating the body exists as a service call, and as a REST `PATCH` on upstream main. Only the workflow method is missing. It is not a compare-and-set, so unattended edits are limited to bodies Factory alone writes. Comment receipts and paging are still absent.
- **Pending requests after a stop (item 8).** Interrupting a run already cancels its pending requests. Reproduce the gap on the synced tree before patching anything.

The others (writer settlement, changed paths, fetching a pinned commit, unattended Windows readers) are real gaps. Each one is carried as its own priced seam with a removal condition, or waits for upstream. Nothing on the list is posted upstream unless the owner approves that item.

An acknowledged stop, a finished turn, and proof that a writer can no longer push are [three different facts](./factory.md#work-on-another-machine). No primitive or extension may report one as another.

## Sidecars and adapters

Layer 3 generalizes what [`FactoryProxy.ts`](../../apps/server/src/factory/FactoryProxy.ts) already does for the [model proxy](./factory.md#model-proxy): the supervisor pipe, no signal to a saved process number, a positive listener-owner answer before any keyed request, a scrubbed environment, and no secret in the arguments. Extract these with their tests. A second supervisor written from scratch would relearn the same failures.

- **Code lives where it is type-checked.** `factory/` belongs to no TypeScript project. An extension's server code goes under `apps/server/src/factory/` and its interface under `apps/web/src/factory/`; `factory/extensions/<id>/` holds only its manifest, workflows, skills and translations.
- **Lifecycle is generic; features are typed.** One set of RPCs lists, installs, starts and stops every extension. A feature's own reads and changes are RPCs in its contract. Scopes attach to a method, so a catch-all `action` method would give its most dangerous action the scope of its mildest.
- **The server sets the scope of a tool call.** The adapter overwrites the project, branch and commit in an agent's arguments with those of the calling thread. An extension that is off or not chosen for a project advertises no tools.
- **Status is honest.** Running, degraded and offline are different answers, and the last two carry a reason. A search over an index that does not exist yet says so; an empty result would tell an agent the symbol does not exist.
- **Installing and starting a program is a person's decision**, under the same permission as today's proxy. No agent tool, workflow or feed can do it.
- **Remote output is a preview until this machine checks it.** A sandbox's commits and test logs cannot satisfy a review or a merge. The coordinator verifies their base, branch and hashes itself. A launch that timed out may still be running, so it never falls back to another provider.
- **Triage only advises.** A model may label a signal or abstain. Admitting one stays with [a person](./factory.md#signals).

## Pinned programs, in a checkout and in the app

The [vendor library](../../scripts/factory-vendor-lib.ts) accepts exactly two named components, so adding a third entry to the manifest fails. Manifest version 2 describes components as data: source, platforms, archive members, licence and compatibility. The rules stay as strict as they are for [the current pins](./factory.md#pinned-third-party-assets): 168 hours between publication and retrieval, exact versions and release URLs, sizes and SHA-256, and a pinned licence text.

- MIT-only becomes a short SPDX allowlist, still with each licence's bytes pinned.
- `forbiddenComponents` refuses named components whatever their licence field says. Its first entry blocks the proprietary Query-1 parts that XERJ ships from rc.101 on.
- The validator holds the minimum. Data may tighten a rule; loosening one is a code change, or the manifest would vouch for itself.

A packaged app refuses to install the proxy with `no-checkout`, because it looks for the manifest in a repository it does not have. The desktop stage already writes the workflow pack into [`bundledPack.ts`](../../apps/server/src/factory/bundledPack.ts); it will also write `BUNDLED_VENDOR_MANIFEST` and `BUNDLED_EXTENSION_MANIFESTS`, and fail the build when either does not validate. Both stay `null` in Git. The server uses the bundled text, then the checkout's file, then refuses. It never reads a manifest from the home or state folder, where anything running as the user could replace the hashes. The cost is that moving a pin needs a new build of the app.

## Connecting without a hosted service

[#254](https://github.com/Codeseys-Labs/t3factory/issues/254) has two phases that do not depend on each other. Both keep the rule that [routes are untrusted hints](./05_remote.md) and sessions belong to the environment.

### Phase A: direct HTTPS

A reverse proxy such as Caddy terminates TLS for one hostname and forwards to one environment, which also serves the web app. This uses existing pairing and peer links and needs no seam. It works for stock web, desktop and mobile clients, but only where the host can be reached.

- Serve at the root of the hostname. Discovery, OAuth and sockets use root-relative paths.
- The proxy sees every session, so it is part of the environment's trust. Keep the backend port closed to everyone else, and keep paths, queries and headers out of its logs.
- Set the forwarded host and scheme at the proxy and discard the client's. Pass `Origin` through: the server refuses browser origins on `/mcp`, and stripping the header removes that check.
- `t3 pair` builds its link from the server's own address, which behind a proxy is a loopback or container address. Give people the public hostname and the code.

### Phase B: libp2p between machines

A pinned Go sidecar carries byte streams between two linked machines that cannot reach each other directly. It holds its own peer key and nothing of T3's.

**Control never uses TCP.** The server manages the sidecar over inherited pipes, a mode-0600 Unix socket, or a named pipe restricted by ACL on Windows. This is stricter than the loopback port the model proxy uses. A sidecar that opens network connections must not also have a control port that a browser page, a preview or another user could reach.

**T3's TLS runs inside libp2p's encryption.** Each stream is TCP with Noise, and inside it the two T3 servers hold their own TLS 1.3 session. The certificate is pinned by its public key to a fixed authority, `https://e-<short-stable-id>.p2p.invalid`. The inner session does three things. The sidecar never sees a token. OAuth and DPoP get an address that does not change with the port. Trust does not rest on the sidecar's report of who connected. The authority is never resolved in DNS or shown as a pairing address. QUIC stays off, because it uses its own security in place of Noise.

**Only trusted code makes a `VerifiedRoute`.** It is an opaque, expiring handle, created after the pin and a fresh proof of the environment's identity are checked on that connection, and before any code or token is sent. Do not hand callers `http://localhost:<port>` instead. That passes a demo, but every caller that takes a URL would then trust whatever holds the port, and session pools keyed by URL would outlive the proof.

**The far end admits a short list.** Phase B accepts environment discovery and the identity challenge, OAuth for `/mcp`, `/mcp` itself, and read-only linked threads. General RPC, client pairing, previews and everything unnamed are refused before routing, and each handler still authorizes the call. These requests are marked remote by the listener, never by a header, so they cannot pass for local ones.

**Relays are private and chosen by the operator.** There is no public relay, bootstrap list or DHT. A relay reservation grants no access to T3.

**Previews stay off.** On Linux and macOS, [`LoopbackTunnel.ts`](../../apps/desktop/src/preview/LoopbackTunnel.ts) checks that a connection to its proxy comes from the same OS user. On Windows it cannot. A new route to remote loopback would open it to every user of a shared Windows machine, so the overlay carries no previews until Windows has an owner check that refuses when unsure.

`VerifiedRoute` and the scoped ingress are layer 2. They need lines in peer links and the HTTP server that no seam covers, so phase B starts with an approved seam budget or an upstream change. Without either, connectivity ends at phase A and the existing SSH route.

## Order of work

Phase A self-hosting ([#254](https://github.com/Codeseys-Labs/t3factory/issues/254)) is its own track. It waits for none of the steps below and can ship at any time.

The rest is ordered. Each step ships alone and leaves the fork working if the next never lands.

1. **Remaining sync targets**, one merge each, promoted on tree parity. No feature work in the same pull request.
2. **Layer 1**, contracts first, then server, MCP and web. Move existing features behind the registry before adding any. Done when the caps are lowered and a second, stub extension registers with no upstream edit.
3. **Layer 3 SDK and vendor manifest version 2.** Move the model proxy onto them without changing its behavior. Done when a packaged app installs it.
4. **First extensions.** The issues own their scope and priority; what matters here is what each waits for:
   - the CLIProxyAPI and XERJ work ([#220](https://github.com/Codeseys-Labs/t3factory/issues/220)) and remote sandboxes ([#218](https://github.com/Codeseys-Labs/t3factory/issues/218)) wait for steps 2 and 3, and not for each other;
   - phase B libp2p ([#254](https://github.com/Codeseys-Labs/t3factory/issues/254)) also waits for a layer 2 decision.

Layer 2 items run beside steps 2 to 4, each behind its own proof on the synced tree. An encrypted link is not proof of delivery between machines; that stays with [#248](https://github.com/Codeseys-Labs/t3factory/issues/248).
