import { pathId, request } from "./api.js";

export const wallpapers = ["plain", "marigold", "cracker", "wood", "photo"];

export function wallpaperName({ wallpaper, photo }) {
  if (!wallpapers.includes(wallpaper) || (wallpaper === "photo" && !photo)) return "plain";
  return wallpaper;
}

export function photoLoader(image) {
  let current, url, failed;
  function clear() {
    image.hidden = true;
    image.removeAttribute("src");
    if (url) URL.revokeObjectURL(url);
    url = null;
  }
  return async id => {
    if (id === current) return;
    current = id;
    clear();
    if (!id || failed === id) return;
    failed = null;
    try {
      const { value } = await request("wallpaper/photo/" + pathId(id), "GET", undefined, { photo: true });
      if (current !== id) return;
      image.src = url = URL.createObjectURL(value);
      await image.decode();
      if (current === id) image.hidden = false;
    } catch {
      if (current !== id) return;
      failed = id;
      clear();
    }
  };
}
