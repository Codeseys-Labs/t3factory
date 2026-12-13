import type { SVGProps } from "react";

// Built in place of upstream's mark. The export keeps upstream's name so its callers stay as they are.
export function T3Wordmark(props: SVGProps<SVGSVGElement>) {
  return (
    <svg {...props} viewBox="6 14 52 42" xmlns="http://www.w3.org/2000/svg">
      <path
        d="M6 56V14h10v20l14-10v10l14-10v10l14-10v32zM14 42v7h8v-7zM28 42v7h8v-7zM42 42v7h8v-7z"
        fill="currentColor"
        fillRule="evenodd"
      />
    </svg>
  );
}
