import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import path from "node:path";

// Interface do Transmitada (React + Tailwind + shadcn/Dice UI). O Electron carrega renderer-dist/index.html.
export default defineConfig({
  root: path.resolve(__dirname, "ui"),
  base: "./",
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "ui/src"),
      // componentes do shadcn/Dice UI importam "cn" e ícones do lucide-react:
      cn: path.resolve(__dirname, "ui/src/lib/utils.ts"),
      "lucide-react": path.resolve(__dirname, "ui/src/lib/lucide-phosphor.tsx"),
    },
  },
  build: { outDir: path.resolve(__dirname, "renderer-dist"), emptyOutDir: true, target: "chrome130", sourcemap: false },
});
