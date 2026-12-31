import * as Schema from "effect/Schema";

import { useLocalStorage } from "../hooks/useLocalStorage";
import { DEFAULT_HOME } from "./factoryHome.logic";

const HomePreference = Schema.Literals(["work", "thread"]);

export function useHomePreference() {
  return useLocalStorage("factory:home:v1", DEFAULT_HOME, HomePreference);
}
