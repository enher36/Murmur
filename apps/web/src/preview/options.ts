const scenes = ["home","discover","library","work","me","sources","admin","users","proxies","settings","auth","auth-error","register"] as const;
const players = ["none","mini","cover","lyrics","error"] as const;

export function parsePreview(search: string) {
  const params = new URLSearchParams(search);
  if (params.get("preview") !== "1") return;
  const error = params.get("previewError") === "1";
  const scene = scenes.find(x => x === params.get("scene")) ?? (error ? "auth-error" : "home");
  return {
    scene,
    ...(params.get("desktop")==="1" ? {desktop:true}:{}),
    theme: params.get("theme") === "light" ? "light" : "dark",
    mobile: params.get("mobile") === "1" ? true : params.get("mobile") === "0" ? false : undefined,
    player: players.find(x => x === params.get("player")) ?? (error ? "error" : "mini"),
    error: error || scene === "auth-error",
  };
}

export const preview = typeof location === "undefined" ? undefined : parsePreview(location.search);
export type Preview = NonNullable<ReturnType<typeof parsePreview>>;
