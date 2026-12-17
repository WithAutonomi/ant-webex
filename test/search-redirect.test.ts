import { describe, expect, it } from "vitest";
import { parseStreamUrl, type AntSource } from "../src/shared/link.js";
import { searchRedirectRules } from "../src/shared/search-redirect.js";

const ADDRESS = "134e4537ad1b2e29f0dc48f8e025a560989e91055ebf1c66bca2208ca8bba889";
const ORIGIN = "chrome-extension://abcdefghijklmnopabcdefghijklmnop";
const FIREFOX_ORIGIN = "moz-extension://dae313cc-f862-434a-a7db-a56271fa3617";

/** Apply the highest-priority matching rule, as declarativeNetRequest does. */
function redirected(url: string, origin = ORIGIN): string | undefined {
  const rules = searchRedirectRules(origin).sort((a, b) => b.priority! - a.priority!);
  for (const rule of rules) {
    const pattern = new RegExp(rule.condition.regexFilter!, "i");
    const substitution = rule.action.redirect!.regexSubstitution!;
    if (pattern.test(url)) return url.replace(pattern, (_, body: string) => substitution.replace("\\1", () => body));
  }
  return undefined;
}

/** What the service worker reads from that file URL. */
function sourceOf(url: string | undefined): AntSource | undefined {
  return url ? parseStreamUrl(new URL(url))?.source : undefined;
}

describe("search redirect", () => {
  it("catches an ant:// link searched on common engines", () => {
    const encoded = `ant%3A%2F%2F${ADDRESS}`;
    for (const url of [
      `https://www.google.com/search?q=${encoded}&oq=${encoded}&sourceid=chrome&ie=UTF-8`,
      `https://www.bing.com/search?form=QBLH&q=${encoded}`,
      `https://duckduckgo.com/?q=${encoded}&t=h_`,
      `https://search.yahoo.com/search?p=${encoded}`,
      `https://www.startpage.com/do/search?query=${encoded}`,
      `https://yandex.com/search/?text=${encoded}`,
    ]) {
      const target = redirected(url);
      expect(target, url).toBe(`${ORIGIN}/ant/${ADDRESS}`);
      expect(sourceOf(target), url).toEqual({ link: `ant://${ADDRESS}` });
    }
  });

  it("redirects legacy address searches", () => {
    expect(redirected(`https://example.com/?q=autonomi%3A%2F%2F${ADDRESS}`)).toBe(`${ORIGIN}/ant/${ADDRESS}`);
  });

  it.each(["?name=dog&filetype=jpg", "&name=dog", "?filetype=jpg"])("drops legacy hints %s in both browsers", (hint) => {
    const link = `Autonomi://${ADDRESS}${hint}`;
    for (const query of [link, encodeURIComponent(link), encodeURIComponent(link).toLowerCase()]) {
      const url = `https://example.com/search?source=web&q=${query}&lang=en`;
      expect(redirected(url)).toBe(`${ORIGIN}/ant/${ADDRESS}`);
      expect(redirected(url, FIREFOX_ORIGIN)).toBe(`${FIREFOX_ORIGIN}/viewer.html#ant://${ADDRESS}`);
    }
  });

  it("keeps filename-like text in a selected entry", () => {
    const entry = "photos/dog&name=puppy.jpg";
    const query = encodeURIComponent(`ant://${ADDRESS}#${entry}`);
    expect(sourceOf(redirected(`https://example.com/?q=${query}`))).toEqual({ link: `ant://${ADDRESS}`, entry });
  });

  it("carries base64 links and entries through", () => {
    const url = "https://www.google.com/search?q=ANT%3A%2F%2FwUFO-_x%2B%2F8%3D%23b.png&ie=UTF-8";
    expect(sourceOf(redirected(url))).toEqual({ link: "ant://wUFO-_x+/8=", entry: "b.png" });
  });

  it("ignores searches that merely mention ant://", () => {
    expect(redirected(`https://www.google.com/search?q=what+is+ant%3A%2F%2F${ADDRESS}`)).toBeUndefined();
    expect(redirected(`https://www.google.com/search?q=ants`)).toBeUndefined();
    expect(redirected(`https://example.com/page#q=ant%3A%2F%2F${ADDRESS}`)).toBeUndefined();
  });
});
