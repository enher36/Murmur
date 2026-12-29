import type { CapacitorConfig } from "@capacitor/cli";

const config: CapacitorConfig = {
  appId: "app.murmur.mobile",
  appName: "Murmur",
  webDir: "../web/dist",
  server: { androidScheme: "https", cleartext: true },
  android: { allowMixedContent: true },
  plugins: { StatusBar: { style: "DARK", backgroundColor: "#0b0b0d" } },
};

export default config;
