import * as api from "@murmur/shared";
import type { App } from "../scraping/types.js";
import { views, pagination, need, camel, resume, progress } from "./views.js";
import type { ServerResponse, IncomingMessage } from "node:http";
export function personalRoutes(
  app: App,
  req: IncomingMessage,
  res: ServerResponse,
  url: URL,
  user: string,
  device: string,
  body: unknown,
) {
  const { personal: p, library: l } = app.db,
    { playlist } = views(app, user),
    { page } = pagination(url, user);
  const path = url.pathname.slice("/api/v1/me/".length);
  const [, id, , item] = path.split("/");
  const route =
    req.method +
    " " +
    path
      .replace(/^(progress|favorites|playlists)\/[^/]+/, "$1/:id")
      .replace(/\/items\/[^/]+$/, "/items/:item");
  const show = (key: string) => {
    const v = playlist(key);
    res.setHeader("ETag", '"' + v.revision + '"');
    return v;
  };
  switch (route) {
    case "GET resume":
      return page(p.resume(user), resume, "work_id");
    case "GET progress": {
      const work = api.Work.shape.id.parse(url.searchParams.get("workId")),
        r = p.progress(user, work);
      return { items: r.items.map(progress), resume: resume(r.resume) };
    }
    case "PUT progress/:id": {
      const result = p.saveProgress(user, id, device, api.ProgressInput.parse(body));
      const r = p.progress(user, String(need(l.track(id)).work_id));
      return {
        ...result,
        progress: progress(r.items.find((x) => x.track_id === id)),
        resume: resume(r.resume),
      };
    }
    case "GET favorites":
      return page(p.favorites(user), (x) => api.Favorite.parse(camel(x)), "work_id");
    case "PUT favorites/:id":
    case "DELETE favorites/:id":
      need(l.work(id));
      p.favorite(user, id, req.method === "PUT");
      return;
    case "GET playlists":
      return page(p.playlists(user), (r) => playlist(String(r.id)));
    case "POST playlists":
      res.statusCode = 201;
      return show(p.createPlaylist(user, api.PlaylistInput.parse(body).name));
    case "GET playlists/:id":
      return show(id);
  }
  const revision = Number(req.headers["if-match"]?.match(/^"(\d+)"$/)?.[1]);
  let change: Parameters<typeof p.editPlaylist>[3];
  switch (route) {
    case "DELETE playlists/:id":
      change = { delete: true };
      break;
    case "PATCH playlists/:id":
      change = api.PlaylistInput.parse(body);
      break;
    case "POST playlists/:id/items":
      change = { add: api.ItemInput.parse(body).trackId };
      need(l.track(change.add));
      break;
    case "DELETE playlists/:id/items/:item":
      change = { remove: item };
      break;
    case "PUT playlists/:id/order":
      change = { order: api.OrderInput.parse(body).itemIds };
      break;
    default:
      throw Error("NOT_FOUND");
  }
  if (p.editPlaylist(user, id, revision, change)) return show(id);
}
