import { request } from "./api.js";
import { jpeg } from "./photo.js";
import { wallpapers, wallpaperName, photoLoader } from "./wallpaper.js";

export function wallpaperPicker(section, save) {
  const group = section.querySelector("#choices");
  const file = section.querySelector("#photoFile");
  const controls = section.querySelector("#photoControls");
  const wall = document.querySelector("#wall");
  const showPhoto = photoLoader(wall.firstChild);
  let family, pending;

  for (const name of wallpapers) {
    const button = document.createElement("button");
    button.setAttribute("role", "radio");
    button.value = name;
    button.innerHTML = `<span class="${name}" aria-hidden="true"></span><span data-t="${name}"></span>`;
    button.onclick = () => {
      if (pending || !family) return;
      if (name === "photo" && !family.photo) file.click();
      else change(name, () => request("wallpaper", "PUT", { wallpaper: name }));
    };
    group.append(button);
  }
  const preview = group.querySelector(".photo");
  preview.innerHTML = '<img alt="" hidden>';
  const load = photoLoader(preview.firstChild);
  group.onkeydown = event => {
    const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[event.key];
    if (!step) return;
    event.preventDefault();
    const index = wallpapers.indexOf(event.target.value);
    const button = group.children[(index + step + wallpapers.length) % wallpapers.length];
    button.focus();
    button.click();
  };

  function render(data) {
    family = data;
    const chosen = pending || wallpaperName(data);
    for (const button of group.children) {
      button.setAttribute("aria-checked", button.value === chosen);
      button.tabIndex = button.value === chosen ? 0 : -1;
    }
    wall.className = chosen;
    showPhoto(chosen === "photo" ? family.photo : null);
    controls.hidden = !family.photo;
    load(family.photo);
  }

  async function change(name, send) {
    if (pending) return;
    pending = name;
    render(family);
    group.setAttribute("aria-busy", "true");
    const focused = group.contains(document.activeElement);
    await save(async () => {
      try {
        const { value } = await send();
        Object.assign(family, value ?? { wallpaper: name, photo: null });
      } finally {
        pending = null;
        group.removeAttribute("aria-busy");
        render(family);
      }
    });
    if (focused && document.activeElement === document.body) group.querySelector("[aria-checked=true]").focus();
  }

  section.querySelector("#changePhoto").onclick = () => file.click();
  section.querySelector("#removePhoto").onclick = () => {
    const name = family.wallpaper === "photo" ? "plain" : wallpaperName(family);
    change(name, () => request("wallpaper/photo", "DELETE"));
  };
  file.onchange = () => {
    const selected = file.files[0];
    file.value = "";
    if (selected) change("photo", async () =>
      request("wallpaper/photo", "POST", await jpeg(selected), { timeout: 90000 }));
  };
  return render;
}
