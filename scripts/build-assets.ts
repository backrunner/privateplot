import { cp, mkdir } from "node:fs/promises";
import sharp from "sharp";

await mkdir("public/katex", { recursive: true });
await Promise.all([
  cp("node_modules/katex/dist/katex.min.css", "public/katex/katex.min.css"),
  cp("node_modules/katex/dist/fonts", "public/katex/fonts", { recursive: true }),
  ...[96, 144].map(size => sharp("public/avatar.png")
    .resize(size, size)
    .webp({ quality: 84 })
    .toFile(`public/avatar-${size}.webp`)),
]);
