import { promises as fs } from "node:fs";
import { gzipSync } from "node:zlib";
import { describe, expect, it } from "vitest";

const ASSETS = new URL("../../src/web/assets/", import.meta.url);
const INITIAL = ["index.html", "styles.css", "app.js"];
const GAMES = [
  "games/snake.js",
  "games/game2048.js",
  "games/tetris.js",
  "games/pong.js",
  "games/breakout.js",
  "games/tictactoe.js",
  "games/arcade.js",
  "games/rng.js",
];

async function gzipSize(name: string): Promise<number> {
  const buffer = await fs.readFile(new URL(name, ASSETS));
  return gzipSync(buffer).length;
}

async function source(name: string): Promise<string> {
  return fs.readFile(new URL(name, ASSETS), "utf8");
}

describe("web bundle budgets and local-only rule", () => {
  it("keeps the initial shell under the 80 KB gzip budget", async () => {
    const sizes = await Promise.all(INITIAL.map(gzipSize));
    expect(sizes.reduce((total, size) => total + size, 0)).toBeLessThan(80 * 1024);
  });

  it("keeps each game and the arcade controller under 30 KB gzip", async () => {
    for (const game of GAMES) {
      expect(await gzipSize(game)).toBeLessThan(30 * 1024);
    }
  });

  it("loads no remote assets and uses no inline scripts", async () => {
    for (const name of [...INITIAL, ...GAMES]) {
      const text = await source(name);
      expect(text).not.toMatch(/https?:\/\//);
      expect(text).not.toContain("dangerouslySetInnerHTML");
      expect(text).not.toContain("eval(");
    }
    const html = await source("index.html");
    expect(html).not.toMatch(/<script(?![^>]*src=)/i);
  });
});
