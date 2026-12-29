import { existsSync, readFileSync, writeFileSync } from "node:fs";

const platform = process.argv[2];
const patches = {
  android: ["android/app/src/main/AndroidManifest.xml", (xml) => {
    if (!/<application\b[^>]*>/.test(xml) || !xml.includes("</manifest>"))
      throw Error("Unexpected Android manifest");
    xml = xml.replace(/<application\b[^>]*>/, tag =>
      tag.includes("android:usesCleartextTraffic")
        ? tag.replace(/android:usesCleartextTraffic\s*=\s*["'][^"']*["']/, 'android:usesCleartextTraffic="true"')
        : tag.replace("<application", '<application android:usesCleartextTraffic="true"'));
    for (const name of ["INTERNET", "WAKE_LOCK", "FOREGROUND_SERVICE", "FOREGROUND_SERVICE_MEDIA_PLAYBACK"]) {
      const permission = "android.permission." + name;
      if (!xml.includes('"' + permission + '"') && !xml.includes("'" + permission + "'"))
        xml = xml.replace("</manifest>", '    <uses-permission android:name="' + permission + '" />\n</manifest>');
    }
    return xml;
  }],
  ios: ["ios/App/App/Info.plist", (xml) => {
    xml = xml.replace(/<dict\s*\/>(?=\s*<\/plist>)/, "<dict></dict>");
    const key = "<key>UIBackgroundModes</key>";
    const audio = "<string>audio</string>";
    if (!/<\/dict>\s*<\/plist>/.test(xml)) throw Error("Unexpected Info.plist");
    if (!xml.includes(key))
      return xml.replace(/<\/dict>(?=\s*<\/plist>)/, "\t" + key + "\n\t<array>" + audio + "</array>\n</dict>");
    const modes = /<key>UIBackgroundModes<\/key>\s*<array(?:\s*\/>|>[\s\S]*?<\/array>)/;
    if (!modes.test(xml)) throw Error("Expected UIBackgroundModes array");
    return xml.replace(modes, block => block.includes(audio) ? block :
      block.replace(/<array\s*\/>/, "<array></array>").replace("</array>", audio + "</array>"));
  }],
};

let patched = false;
for (const [name, [path, patch]] of Object.entries(patches)) {
  const file = new URL("../" + path, import.meta.url);
  if (platform ? name !== platform : !existsSync(file)) continue;
  const before = readFileSync(file, "utf8");
  const after = patch(before);
  if (before !== after) writeFileSync(file, after);
  patched = true;
}
if (!patched) throw Error("Run cap add android or cap add ios first");
