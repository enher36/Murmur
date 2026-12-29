import { existsSync } from "node:fs";
import { execSync } from "node:child_process";

const run = (command, cwd = ".") => execSync(command, { cwd, stdio: "inherit" });
if (!existsSync("android")) run("cap add android");
run("node scripts/patch-native.mjs android");
run("cap sync android");
run(process.platform === "win32" ? "gradlew.bat assembleDebug" : "./gradlew assembleDebug", "android");
