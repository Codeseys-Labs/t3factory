import type { ColorValue } from "react-native";
import Svg, { Path } from "react-native-svg";
import { withUniwind } from "uniwind";

const ThemedPath = withUniwind(Path);

// Built in place of upstream's mark. The export keeps upstream's name so its callers stay as they are.
export function T3Wordmark(props: {
  readonly height: number;
  readonly color?: ColorValue;
  readonly colorClassName?: string;
}) {
  const aspectRatio = 52 / 42;
  return (
    <Svg
      accessibilityLabel="T3 Factory"
      height={props.height}
      width={props.height * aspectRatio}
      viewBox="6 14 52 42"
    >
      <ThemedPath
        d="M6 56V14h10v20l14-10v10l14-10v10l14-10v32zM14 42v7h8v-7zM28 42v7h8v-7zM42 42v7h8v-7z"
        {...(props.color === undefined ? {} : { color: props.color })}
        {...(props.colorClassName === undefined ? {} : { colorClassName: props.colorClassName })}
        fill="currentColor"
        fillRule="evenodd"
      />
    </Svg>
  );
}
