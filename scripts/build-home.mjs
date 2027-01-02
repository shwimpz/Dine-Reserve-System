// The demo is self-contained. Render the same JSX at build time and hydrate
// only the preview with Preact to stay below the public route's JS budget.

import { mkdir, readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import tailwind from "@tailwindcss/postcss";
import { build } from "esbuild";
import postcss from "postcss";

const dir = "public/preview-assets";
await mkdir(dir, { recursive: true });
const shared = {
  bundle: true,
  minify: true,
  jsx: "automatic",
  alias: { react: "preact/compat", "react-dom": "preact/compat" },
  define: { "process.env.NODE_ENV": '"production"' },
};
const entry = (code) => ({
  contents: `import { Preview } from "./src/components/booking/preview";${code}`,
  resolveDir: process.cwd(),
  loader: "tsx",
});
const ssr = await build({
  ...shared,
  platform: "node",
  format: "cjs",
  write: false,
  stdin: entry('import {render} from "preact-render-to-string";module.exports=render(<Preview/>);'),
});
await mkdir(".next-preview", { recursive: true });
await writeFile(".next-preview/render.cjs", ssr.outputFiles[0].contents);
const { default: html } = await import("../.next-preview/render.cjs");
await build({
  ...shared,
  stdin: entry(
    'import {hydrate} from "preact";hydrate(<Preview/>,document.getElementById("preview"));',
  ),
  outfile: `${dir}/home.js`,
});
const from = resolve("src/app/globals.css");
const css = await postcss([tailwind({ base: resolve("src") })]).process(
  await readFile(from, "utf8"),
  { from },
);
// The English preview only needs Latin glyphs. Overlapping unicode ranges
// can otherwise trigger downloads of several additional subsets.
css.root.walkAtRules("font-face", (face) => {
  face.walkDecls("src", (src) => {
    if (!src.value.includes("-latin-wght-")) face.remove();
  });
});
// Keep the fallback if a font misses first paint to avoid late layout shifts.
css.root.walkDecls("font-display", (decl) => {
  decl.value = "optional";
});
await build({
  stdin: { contents: css.root.toString(), loader: "css", resolveDir: resolve("src/app") },
  bundle: true,
  external: ["/dining-room.avif"],
  loader: { ".woff2": "file" },
  minify: true,
  outfile: `${dir}/home.css`,
});
await writeFile(
  `${dir}/index.html`,
  `<!doctype html><html lang="en"><head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Dine Reserve | Dining preview</title><meta name="robots" content="noindex">
<link rel="icon" href="/icon.svg"><link rel="stylesheet" href="/preview-assets/home.css">
<script defer src="/preview-assets/home.js"></script></head>
<body><div id="preview">${html}</div></body></html>`,
);
