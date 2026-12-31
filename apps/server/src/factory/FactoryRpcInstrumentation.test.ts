import { assert, it } from "@effect/vitest";
import { FACTORY_WS_METHODS } from "@t3tools/contracts/factory";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import type * as Tracer from "effect/Tracer";
import * as Headers from "effect/http/Headers";
import * as Rpc from "effect/rpc/Rpc";
import * as RpcMessage from "effect/rpc/RpcMessage";

import {
  RpcInstrumentation,
  makeRpcInstrumentationLayer,
} from "../observability/RpcInstrumentation.ts";

it.effect("attributes the Work subscription to Factory and links its trace to the connection", () =>
  Effect.gen(function* () {
    const middleware = yield* RpcInstrumentation;
    let rpcSpan: Tracer.Span | undefined;
    const handler = Effect.gen(function* () {
      rpcSpan = yield* Effect.currentSpan;
    }).pipe(Effect.orDie, Effect.asVoid);

    const connection = yield* Effect.gen(function* () {
      const span = yield* Effect.currentSpan;
      yield* middleware(handler as never, {
        client: new Rpc.ServerClient(0),
        requestId: RpcMessage.RequestId(1),
        remoteParentSpan: undefined,
        rpc: Rpc.make(FACTORY_WS_METHODS.factoryTasksSubscribe),
        payload: {},
        headers: Headers.empty,
      });
      return span;
    }).pipe(Effect.withSpan("GET /ws"), Effect.orDie);

    assert.isDefined(rpcSpan);
    assert.equal(rpcSpan!.name, "ws.rpc.factory.tasks.subscribe");
    assert.equal(rpcSpan!.attributes.get("rpc.aggregate"), "factory");
    assert.equal(rpcSpan!.attributes.get("t3.client.surface"), "web");
    assert.isTrue(Option.isNone(rpcSpan!.parent));
    assert.notEqual(rpcSpan!.traceId, connection.traceId);
    assert.deepEqual(
      rpcSpan!.links.map((link) => link.span.spanId),
      [connection.spanId],
    );
  }).pipe(
    Effect.provide(makeRpcInstrumentationLayer({ userAgent: "Factory test", surface: "web" })),
  ),
);
