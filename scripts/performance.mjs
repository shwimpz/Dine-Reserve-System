import { spawn } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import { setTimeout as wait } from "node:timers/promises";
import { gzipSync } from "node:zlib";
import { launch } from "chrome-launcher";
import lighthouse from "lighthouse";

const origin = "http://127.0.0.1:3118";
if (await fetch(origin).catch(() => null)) throw Error("Port 3118 in use");
const server = spawn(
  process.execPath,
  ["node_modules/next/dist/bin/next", "start", "-H", "127.0.0.1", "-p", "3118"],
  { stdio: "inherit" },
);
let chrome;
try {
  for (let i = 0; i < 40; i++) {
    if ((await fetch(origin).catch(() => null))?.ok) break;
    await wait(500);
  }
  chrome = await launch({ chromeFlags: ["--headless=new", "--disable-extensions"] });
  const { lhr } = await lighthouse(origin, {
    port: chrome.port,
    onlyCategories: ["performance", "accessibility"],
    logLevel: "error",
    throttlingMethod: "simulate",
  });
  await mkdir("test-results", { recursive: true });
  await writeFile("test-results/lighthouse.json", JSON.stringify(lhr));
  const audits = lhr.audits;
  const resources = audits["network-requests"].details.items.filter((r) =>
    r.url.startsWith("http"),
  );
  const js = [...new Set(resources.filter((r) => r.resourceType === "Script").map((r) => r.url))];
  async function bytes(url) {
    if (new URL(url).origin !== origin) throw Error("Unexpected external asset");
    const r = await fetch(url);
    if (!r.ok) throw Error(url);
    return gzipSync(await r.bytes()).length;
  }
  const metrics = {
    html: await bytes(origin),
    js: (await Promise.all(js.map(bytes))).reduce((a, b) => a + b, 0),
    total: audits["total-byte-weight"].numericValue,
    lcp: audits["largest-contentful-paint"].numericValue,
    cls: audits["cumulative-layout-shift"].numericValue,
    external: resources.filter((r) => new URL(r.url).origin !== origin).length,
    accessibility: lhr.categories.accessibility.score,
    performance: lhr.categories.performance.score,
  };
  console.log(metrics);
  if (
    !js.length ||
    !resources.length ||
    lhr.runtimeError ||
    !Object.values(metrics).every(Number.isFinite)
  )
    throw Error("Invalid audit");
  if (
    metrics.html >= 40000 ||
    metrics.js >= 50000 ||
    metrics.total >= 250000 ||
    metrics.lcp >= 1500 ||
    metrics.cls !== 0 ||
    metrics.external !== 0
  )
    throw Error("Homepage exceeds plan-performance.md budgets");
} finally {
  server.kill();
  await chrome?.kill();
}
