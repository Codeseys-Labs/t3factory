import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import {
  managedCapabilityDenial,
  type ManagedPolicySummary,
} from "@t3tools/contracts/managedPolicy";
import { managedPolicyPath, readManagedPolicyFile } from "@t3tools/shared/managedPolicyFile";
import { fromYaml } from "@t3tools/shared/schemaYaml";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

const ComposeService = Schema.Struct({
  image: Schema.String,
  user: Schema.optionalKey(Schema.String),
  init: Schema.optionalKey(Schema.Boolean),
  entrypoint: Schema.optionalKey(Schema.Array(Schema.String)),
  command: Schema.optionalKey(Schema.Array(Schema.String)),
  environment: Schema.optionalKey(Schema.Record(Schema.String, Schema.String)),
  working_dir: Schema.optionalKey(Schema.String),
  ports: Schema.optionalKey(Schema.Array(Schema.String)),
  volumes: Schema.optionalKey(Schema.Array(Schema.String)),
  networks: Schema.optionalKey(Schema.Array(Schema.String)),
  restart: Schema.optionalKey(Schema.String),
  stop_grace_period: Schema.optionalKey(Schema.String),
  security_opt: Schema.optionalKey(Schema.Array(Schema.String)),
  cap_drop: Schema.optionalKey(Schema.Array(Schema.String)),
  logging: Schema.optionalKey(Schema.Struct({ driver: Schema.String })),
});

const ComposeDocument = Schema.Struct({
  services: Schema.Record(Schema.String, ComposeService),
  networks: Schema.Record(Schema.String, Schema.Unknown),
  volumes: Schema.Record(Schema.String, Schema.Unknown),
});

const decodeCompose = Schema.decodeEffect(fromYaml(ComposeDocument));

const parseSystemdUnit = (
  text: string,
): ReadonlyMap<string, ReadonlyMap<string, ReadonlyArray<string>>> => {
  const sections = new Map<string, Map<string, Array<string>>>();
  let current: Map<string, Array<string>> | undefined;
  for (const [index, rawLine] of text.split(/\r?\n/).entries()) {
    const line = rawLine.trim();
    if (line.length === 0 || line.startsWith("#") || line.startsWith(";")) continue;
    const sectionMatch = /^\[([A-Za-z0-9_-]+)\]$/.exec(line);
    if (sectionMatch) {
      const name = sectionMatch[1]!;
      current = sections.get(name) ?? new Map();
      sections.set(name, current);
      continue;
    }
    const separator = line.indexOf("=");
    if (!current || separator <= 0) {
      throw new Error(`Invalid systemd INI line ${index + 1}: ${rawLine}`);
    }
    const key = line.slice(0, separator).trim();
    const value = line.slice(separator + 1).trim();
    const values = current.get(key) ?? [];
    values.push(value);
    current.set(key, values);
  }
  return sections;
};

const parseEnvFile = (text: string): ReadonlyMap<string, string> => {
  const entries = new Map<string, string>();
  for (const [index, rawLine] of text.split(/\r?\n/).entries()) {
    const line = rawLine.trim();
    if (line.length === 0 || line.startsWith("#")) continue;
    const separator = line.indexOf("=");
    if (separator <= 0) {
      throw new Error(`Invalid env line ${index + 1}: ${rawLine}`);
    }
    entries.set(line.slice(0, separator).trim(), line.slice(separator + 1).trim());
  }
  return entries;
};

const extractServeFlags = (commandSource: string, flagsSource: string): ReadonlySet<string> => {
  const flagDefs = new Map<string, string>();
  for (const match of flagsSource.matchAll(
    /(?:export\s+)?const\s+(\w+)\s*=\s*Flag\.\w+\(\s*"([^"]+)"/g,
  )) {
    flagDefs.set(match[1]!, match[2]!);
  }

  const sharedBlock = /export const sharedServerCommandFlags\s*=\s*\{([\s\S]*?)\}\s*as const;/.exec(
    flagsSource,
  )?.[1];
  assert.isDefined(
    sharedBlock,
    "sharedServerCommandFlags block should exist in cli/serverFlags.ts",
  );

  const sharedProps = new Map<string, string>();
  for (const line of sharedBlock.split(/\r?\n/)) {
    const propMatch = /^\s*(\w+)\s*:\s*(\w+)\s*,?\s*$/.exec(line);
    if (!propMatch) continue;
    const cliName = flagDefs.get(propMatch[2]!);
    if (cliName) sharedProps.set(propMatch[1]!, cliName);
  }

  const omittedMatch =
    /const\s*\{([\s\S]*?)\.\.\.serveCommandFlags\s*\}\s*=\s*sharedServerCommandFlags/.exec(
      commandSource,
    )?.[1];
  assert.isDefined(omittedMatch, "serveCommandFlags should derive from sharedServerCommandFlags");
  for (const match of omittedMatch.matchAll(/(\w+)\s*:/g)) {
    sharedProps.delete(match[1]!);
  }

  return new Set(sharedProps.values());
};

const cliFlagsIn = (argv: ReadonlyArray<string>): ReadonlyArray<string> =>
  argv.filter((token) => token.startsWith("--")).map((token) => token.slice(2).split("=")[0]!);

it.layer(NodeServices.layer)("Phase A direct-HTTPS self-hosting kit", (it) => {
  const repoRoot = Path.Path.pipe(Effect.map((path) => path.join(import.meta.dirname, "..")));

  const readRepoFile = Effect.fn("selfHostTest.readRepoFile")(function* (
    ...segments: Array<string>
  ) {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const root = yield* repoRoot;
    return yield* fs.readFileString(path.join(root, ...segments));
  });

  it.effect("docker-compose.yml satisfies syntax, security, and CLI flag invariants", () =>
    Effect.gen(function* () {
      const composeText = yield* readRepoFile("factory", "self-host", "docker-compose.yml");
      const commandSource = yield* readRepoFile("apps", "server", "src", "cli", "serverCommand.ts");
      const flagsSource = yield* readRepoFile("apps", "server", "src", "cli", "serverFlags.ts");

      assert.notMatch(composeText, /\bVITE_HTTP_URL\b|\bVITE_WS_URL\b/);
      assert.notInclude(composeText, "/var/run/docker.sock");

      const compose = yield* decodeCompose(composeText);
      const environment = compose.services.environment;
      const edge = compose.services.edge;
      assert.isDefined(environment);
      assert.isDefined(edge);

      assert.match(environment.image, /^\$\{T3_IMAGE:\?[^}]+\}$/);
      assert.strictEqual(environment.user, "10001:10001");
      assert.isTrue(environment.init);
      assert.isUndefined(environment.ports, "backend environment must not publish host ports");
      assert.include(environment.cap_drop ?? [], "ALL");
      assert.include(environment.security_opt ?? [], "no-new-privileges:true");
      assert.strictEqual(environment.logging?.driver, "none");
      assert.strictEqual(environment.environment?.HOME, "/state");
      assert.strictEqual(environment.environment?.T3CODE_TELEMETRY_ENABLED, "false");
      assert.include(environment.networks ?? [], "backend");
      assert.isDefined(compose.networks.backend);

      const linuxPolicyPath = managedPolicyPath("linux");
      assert.strictEqual(linuxPolicyPath, "/etc/t3code/policy.json");
      assert.include(environment.volumes ?? [], `./managed-policy.json:${linuxPolicyPath}:ro`);

      assert.deepStrictEqual(environment.entrypoint, ["/usr/local/bin/t3"]);
      assert.strictEqual(environment.command?.[0], "serve");
      const serveFlags = extractServeFlags(commandSource, flagsSource);
      const composeFlags = cliFlagsIn(environment.command ?? []);
      assert.includeMembers([...composeFlags], ["base-dir", "host", "port"]);
      for (const flag of composeFlags) {
        assert.isTrue(serveFlags.has(flag), `docker-compose t3 serve flag --${flag} must exist`);
      }

      assert.match(edge.image, /^\$\{CADDY_IMAGE:\?[^}]+\}$/);
      assert.deepStrictEqual(edge.ports, ["80:80", "443:443"]);
      assert.include(edge.volumes ?? [], "./Caddyfile:/etc/caddy/Caddyfile:ro");
      assert.include(edge.networks ?? [], "backend");
      assert.include(edge.security_opt ?? [], "no-new-privileges:true");
      assert.strictEqual(edge.logging?.driver, "none");
    }),
  );

  it.effect("Caddyfile enforces root-only TLS proxy and header invariants", () =>
    Effect.gen(function* () {
      const caddyfile = yield* readRepoFile("factory", "self-host", "Caddyfile");
      const uncommented = caddyfile
        .split(/\r?\n/)
        .filter((line) => !line.trim().startsWith("#"))
        .join("\n");

      assert.match(uncommented, /\badmin\s+(?:127\.0\.0\.1:2019|localhost:2019|off)\b/);
      assert.match(uncommented, /^\{\$T3_HOST\}\s*\{/m);
      assert.notMatch(uncommented, /\{\$T3_HOST:/);
      assert.notInclude(uncommented, "t3.example.net");
      assert.match(uncommented, /\bheader\s+Referrer-Policy\s+"no-referrer"/);
      assert.match(uncommented, /\breverse_proxy\s+environment:3773\s*\{/);
      assert.match(caddyfile, /#.*127\.0\.0\.1:3773/);
      assert.match(uncommented, /\bflush_interval\s+-1\b/);
      assert.match(uncommented, /\bheader_up\s+Host\s+\{host\}(?:\s|$)/);
      assert.match(uncommented, /\bheader_up\s+X-Forwarded-Host\s+\{host\}(?:\s|$)/);
      assert.match(uncommented, /\bheader_up\s+X-Forwarded-Proto\s+https\b/);
      assert.match(uncommented, /\bheader_up\s+-Forwarded\b/);
      assert.notMatch(uncommented, /\bheader_up\s+(?:Host|X-Forwarded-Host)\s+\{\$T3_HOST/);

      assert.notMatch(uncommented, /\bheader_up\s+-Origin\b/i);
      assert.notMatch(uncommented, /Access-Control-Allow-Origin/i);
      assert.notMatch(uncommented, /\b(?:basic_auth|basicauth|forward_auth)\b/);
      assert.notMatch(uncommented, /\b(?:handle_path|strip_prefix)\b/);
      assert.notMatch(uncommented, /^\s*log\b/m);
      assert.notMatch(uncommented, /^\s*[^\s{#]+\/\S+\s*\{/m);
    }),
  );

  it.effect("t3-factory.service satisfies systemd INI structure, hardening, and CLI flags", () =>
    Effect.gen(function* () {
      const serviceText = yield* readRepoFile("factory", "self-host", "t3-factory.service");
      const commandSource = yield* readRepoFile("apps", "server", "src", "cli", "serverCommand.ts");
      const flagsSource = yield* readRepoFile("apps", "server", "src", "cli", "serverFlags.ts");

      assert.notMatch(serviceText, /\bVITE_HTTP_URL\b|\bVITE_WS_URL\b/);

      const unit = parseSystemdUnit(serviceText);
      const unitSection = unit.get("Unit");
      const serviceSection = unit.get("Service");
      const installSection = unit.get("Install");
      assert.isDefined(unitSection);
      assert.isDefined(serviceSection);
      assert.isDefined(installSection);

      assert.deepStrictEqual(unitSection.get("After"), ["network-online.target"]);
      assert.deepStrictEqual(serviceSection.get("User"), ["t3"]);
      assert.deepStrictEqual(serviceSection.get("Group"), ["t3"]);
      assert.deepStrictEqual(serviceSection.get("StateDirectory"), ["t3factory"]);
      assert.deepStrictEqual(serviceSection.get("StateDirectoryMode"), ["0700"]);
      assert.deepStrictEqual(serviceSection.get("UMask"), ["0077"]);
      assert.deepStrictEqual(serviceSection.get("NoNewPrivileges"), ["true"]);
      assert.deepStrictEqual(serviceSection.get("StandardOutput"), ["null"]);
      assert.deepStrictEqual(serviceSection.get("StandardError"), ["null"]);
      assert.include(serviceSection.get("Environment") ?? [], "HOME=/var/lib/t3factory");
      assert.include(serviceSection.get("Environment") ?? [], "T3CODE_TELEMETRY_ENABLED=false");
      assert.deepStrictEqual(installSection.get("WantedBy"), ["multi-user.target"]);

      const execStart = serviceSection.get("ExecStart")?.[0];
      assert.isDefined(execStart);
      const tokens = execStart.split(/\s+/);
      assert.strictEqual(tokens[0], "/usr/local/bin/t3");
      assert.strictEqual(tokens[1], "serve");
      assert.include(execStart, "--host 127.0.0.1");
      assert.include(execStart, "--port 3773");
      assert.include(execStart, "--base-dir /var/lib/t3factory");

      const serveFlags = extractServeFlags(commandSource, flagsSource);
      for (const flag of cliFlagsIn(tokens.slice(2))) {
        assert.isTrue(serveFlags.has(flag), `systemd t3 serve flag --${flag} must exist`);
      }
    }),
  );

  it.effect("managed-policy.json decodes through the real ManagedPolicy schema parser", () =>
    Effect.gen(function* () {
      const path = yield* Path.Path;
      const root = yield* repoRoot;
      const policyFile = path.join(root, "factory", "self-host", "managed-policy.json");
      const raw = yield* readRepoFile("factory", "self-host", "managed-policy.json");

      assert.notMatch(raw, /\b(?:apiKey|token|secret|password)\b/i);

      const document = yield* readManagedPolicyFile(policyFile);
      assert.isDefined(document);
      assert.strictEqual(document.schemaVersion, 1);
      assert.isAbove(document.organization.length, 0);
      assert.isUndefined(document.settings);
      const limits = document.limits;
      assert.isDefined(limits);
      assert.strictEqual(limits.connect, false);
      assert.strictEqual(limits.previewTunnel, false);
      assert.strictEqual(limits.telemetry, false);

      const clients = limits.clients;
      if (clients !== undefined) {
        assert.include(clients, "remote");
        assert.include(clients, "local-browser");
      }

      const summary: ManagedPolicySummary = {
        organization: document.organization,
        lockedSettings: [],
        limits: {
          ...(limits.clients === undefined ? {} : { clients: limits.clients }),
          ...(limits.connect === undefined ? {} : { connect: limits.connect }),
          ...(limits.previewTunnel === undefined ? {} : { previewTunnel: limits.previewTunnel }),
          ...(limits.telemetry === undefined ? {} : { telemetry: limits.telemetry }),
        },
      };
      assert.isDefined(managedCapabilityDenial(summary, "connect"));
      assert.isDefined(managedCapabilityDenial(summary, "previewTunnel"));
      assert.isUndefined(managedCapabilityDenial(summary, "remoteClients"));
    }),
  );

  it.effect(
    ".env.example holds digest-pinned image placeholders without secrets or baked URLs",
    () =>
      Effect.gen(function* () {
        const envText = yield* readRepoFile("factory", "self-host", ".env.example");
        const entries = parseEnvFile(envText);

        assert.isDefined(entries.get("T3_HOST"));
        assert.match(entries.get("T3_IMAGE") ?? "", /@sha256:/);
        assert.match(entries.get("CADDY_IMAGE") ?? "", /@sha256:/);
        assert.notMatch(entries.get("T3_IMAGE") ?? "", /:latest\b/);
        assert.notMatch(entries.get("CADDY_IMAGE") ?? "", /:latest\b/);
        assert.isFalse(entries.has("VITE_HTTP_URL"));
        assert.isFalse(entries.has("VITE_WS_URL"));
        for (const key of entries.keys()) {
          assert.notMatch(key, /TOKEN|SECRET|PASSWORD|API_KEY/i);
        }
      }),
  );
});
