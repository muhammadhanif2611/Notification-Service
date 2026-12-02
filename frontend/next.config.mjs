import path from "path";
import { fileURLToPath } from "url";

// Folder tempat next.config.mjs berada (folder frontend/)
const frontendRoot = path.dirname(fileURLToPath(import.meta.url));
// Root monorepo: `next` terpasang (hoisted) di <root>/node_modules, bukan di frontend/node_modules
const monorepoRoot = path.resolve(frontendRoot, "..");

const isDev = process.env.NODE_ENV !== "production";

/** @type {import('next').NextConfig} */
const nextConfig = {
  output: "standalone",
  serverExternalPackages: ["nodemailer"],
  turbopack: {
    root: isDev ? monorepoRoot : frontendRoot,
  },
  async headers() {
    return [
      {
        source: "/(.*)",
        headers: [
          { key: "X-Frame-Options", value: "DENY" },
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
          { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=()" },
        ],
      },
    ];
  },
};

export default nextConfig;
