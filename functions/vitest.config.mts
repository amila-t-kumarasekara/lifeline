import { defineConfig } from "vitest/config";
import { fileURLToPath } from "node:url";
import { readFileSync } from "node:fs";

export default defineConfig({
  resolve: { alias: { "@lifeline/shared": fileURLToPath(new URL("../shared/index.ts", import.meta.url)) } },
  plugins: [{
    name: "geojson",
    transform(_code, id) {
      if (id.endsWith(".geojson")) return { code: `export default ${readFileSync(id, "utf8")};`, map: null };
    },
  }],
  test: { include: ["test/**/*.test.ts"] },
});
