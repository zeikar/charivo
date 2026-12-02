import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";

import { useGameLink } from "./useGameLink";

function Probe() {
  return <p>{useGameLink().difficulty}</p>;
}

it("starts on the intermediate board", () => {
  expect(renderToStaticMarkup(<Probe />)).toBe("<p>intermediate</p>");
});
