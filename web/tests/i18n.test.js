import { test } from "node:test";
import assert from "node:assert/strict";
import { broadcastTitle, isNewYear, local, t } from "../static/i18n.js";

test("only New Year broadcasts get bells and fireworks", () => {
  for (const title of ["New Year", "happy new year 2027", "नया साल", "नए साल की शाम"]) assert.equal(isNewYear(title), true);
  for (const title of ["Family time", "Dadi's birthday", "नया घर", "", undefined]) assert.equal(isNewYear(title), false);
});

test("standard titles follow the language and custom titles stay as written", () => {
  assert.equal(broadcastTitle("परिवार का समय"), "Family time");
  assert.equal(broadcastTitle("नया साल", true), "Happy New Year");
  assert.equal(broadcastTitle("Dadi's birthday"), "Dadi's birthday");
});

test("the demo family reads in one language and typed names stay as typed", () => {
  assert.equal(local("पोता, पुणे"), "Grandson, Pune");
  assert.equal(local("आरव"), "Aarav");
  assert.equal(local("Grandson, Pune"), "Grandson, Pune");
  assert.equal(local("Grandson, Kochi"), "Grandson, Kochi");
  assert.equal(local(undefined), "");
  assert.equal(t("family", { name: "शर्मा" }), "Sharma family");
});
