import { cover, translate, t } from "./i18n.js";
import { request, link, remember } from "./api.js";
import { createRadio } from "./radio-view.js";
import { guide } from "./guide.js";

const view = createRadio();
view.dial(97.4);
view.sound(70);
const button = document.querySelector("#try");
let error = "";
function render() {
  const names = ["Meera", "Rajesh", "Aarav", "Sunita", "Kabir"];
  view.stations(names.map((name, i) => ({ id: name, name, freq: [89.6, 93.2, 97.4, 101.2, 105.6][i] })));
  view.controls(97.4, true, false);
  view.identify({ id: names[2], name: names[2], relation: "Grandson, Pune" });
  document.querySelector("#notice").textContent = error ? t(error) : "";
  button.textContent = t(button.disabled ? "loading" : "try");
}
translate(render);
cover("");
window.addEventListener("pageshow", () => cover(""));
const tour = guide("radio", [], { begin() { tour.startNext(); button.click(); } });
tour.open();
button.onclick = async () => {
  button.disabled = true;
  cover("loading");
  error = "";
  render();
  try {
    const { value } = await request("demo", "POST");
    if (!remember(value.radio_key, value.studio_key)) {
      // Keep a way back to the demo studio when tab storage is disabled.
      const studio = document.createElement("a");
      studio.href = link("studio", value.studio_key);
      studio.dataset.t = "studio";
      studio.textContent = t("studio");
      document.querySelector("main").append(studio);
    }
    location.assign(link("radio", value.radio_key));
  } catch (e) {
    error = e.message;
    cover("");
  } finally {
    button.disabled = false;
    render();
  }
};
