// @vitest-environment jsdom
// @vitest-environment-options {"url":"https://hosted.example.test/"}
import { expect, it } from "vitest";
import { getBundledThemes, getStoredActiveThemeId } from "dormouse-lib/lib/themes/store";
import { takeTheme } from "./theme";

it("goes on in the theme a link carries, when it is one this page has", () => {
  const light = getBundledThemes().find(({ type }) => type === "light")!.id;
  for (const theme of [light, "someones.installed-theme"]) {
    history.replaceState(null, "", `/checkout?plan=yearly&theme=${theme}&ref=home`);
    takeTheme();
    expect(location.pathname + location.search).toBe("/checkout?plan=yearly&ref=home");
    expect(getStoredActiveThemeId()).toBe(light);
  }
});
