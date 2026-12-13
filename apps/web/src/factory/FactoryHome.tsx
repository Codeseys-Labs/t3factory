import { useAtomValue } from "@effect/atom-react";
import { Navigate } from "@tanstack/react-router";
import { type ComponentType, useEffect, useState } from "react";

import { useProjects } from "../state/entities";
import type { EnvironmentPresentation } from "../state/environments";
import { primaryServerWelcomeAtom } from "../state/server";
import { resolveFactoryHome, resolveHomeBootstrap } from "./factoryHome.logic";
import { useHomePreference } from "./useHomePreference";

const WELCOME_WAIT_MS = 5_000;

const isPrimary = ({ entry }: EnvironmentPresentation) =>
  entry.target._tag === "PrimaryConnectionTarget";

export function FactoryHome({
  environments,
  fallback: DraftLanding,
}: {
  readonly environments: ReadonlyArray<EnvironmentPresentation> | null;
  readonly fallback: ComponentType;
}) {
  const [preference] = useHomePreference();
  const projects = useProjects();
  const welcome = useAtomValue(primaryServerWelcomeAtom);
  const [welcomedBeforeVisit] = useState(welcome !== null);
  const [waitedOut, setWaitedOut] = useState(false);
  const primary = environments?.find(isPrimary);
  const primaryPhase = primary?.entry.enabled === true ? primary.connection.phase : null;
  const awaitingWelcome =
    primaryPhase === "connected" && (welcome === null || welcome.bootstrapStatus === "pending");

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- timer stops waiting for a welcome a connected server never settles, so home cannot stay blank
  useEffect(() => {
    if (!awaitingWelcome) return;
    const timer = window.setTimeout(() => setWaitedOut(true), WELCOME_WAIT_MS);
    return () => window.clearTimeout(timer);
  }, [awaitingWelcome]);

  const home = resolveFactoryHome(
    preference,
    projects.filter((project) => project.archivedAt == null).length,
    environments?.map((environment) => ({
      id: environment.entry.target.environmentId,
      primary: isPrimary(environment),
      enabled: environment.entry.enabled,
      phase: environment.connection.phase,
      workflowsEnabled: environment.serverConfig?.settings.workflowsEnabled,
    })) ?? null,
    resolveHomeBootstrap({ welcomedBeforeVisit, welcome, primaryPhase, waitedOut }),
  );
  if (home === "pending") return null;
  if (home === "upstream") return <DraftLanding />;
  return <Navigate to="/work" search={home.work === null ? {} : { env: home.work }} replace />;
}
