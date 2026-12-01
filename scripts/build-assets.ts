import { cp, mkdir } from "node:fs/promises";
import sharp from "sharp";

await Promise.all([
  mkdir("public/katex", { recursive: true }),
  mkdir("public/og-assets", { recursive: true }),
]);
await Promise.all([
  cp("node_modules/katex/dist/katex.min.css", "public/katex/katex.min.css"),
  cp("node_modules/katex/dist/fonts", "public/katex/fonts", { recursive: true }),
  cp("node_modules/@fontsource/inter/files/inter-latin-400-normal.woff2", "public/og-assets/inter-400.woff2"),
  cp("node_modules/@fontsource/inter/files/inter-latin-600-normal.woff2", "public/og-assets/inter-600.woff2"),
  cp("node_modules/@fontsource/inter/files/inter-latin-700-normal.woff2", "public/og-assets/inter-700.woff2"),
  sharp("public/avatar.png")
    .resize(128, 128, { fit: "cover" })
    .png({ compressionLevel: 9, palette: true })
    .toFile("public/og-assets/avatar.png"),
  ...[96, 144].map(size => sharp("public/avatar.png")
    .resize(size, size)
    .webp({ quality: 84 })
    .toFile(`public/avatar-${size}.webp`)),
]);
