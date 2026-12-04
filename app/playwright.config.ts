// UI tests against the dev preview (Vite with the fake Rust replies in src/devMock.ts), in the Google
// Chrome already on this Mac. Run with `npm run test:ui`; a running `npm run dev` or `tauri dev` is reused.
import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: "e2e",
  fullyParallel: true,
  reporter: [["list"]],
  // On CI, a test that fails gets one more try, recorded as a trace (ci.yml keeps test-results/).
  retries: process.env.CI ? 1 : 0,
  // CI splits the suite into four jobs (ci.yml) and each one uses every core; here it's half of them.
  workers: process.env.CI ? "100%" : undefined,
  use: {
    baseURL: "http://localhost:1420",
    channel: "chrome",
    // The tests expect the Mac interface unless they ask for ?os=. This keeps it so on a Linux CI runner.
    userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36",
    viewport: { width: 1100, height: 720 },
    reducedMotion: "reduce",
    trace: "on-first-retry",
  },
  projects: [
    { name: "light", use: { colorScheme: "light" } },
    { name: "dark", use: { colorScheme: "dark" } },
  ],
  webServer: { command: "npm run dev", url: "http://localhost:1420", reuseExistingServer: true, timeout: 60_000 },
});
