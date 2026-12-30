import { test } from "node:test";
import assert from "node:assert/strict";
import { broadcastTitle, isNewYear } from "../static/i18n.js";

test("only New Year broadcasts get bells and fireworks", () => {
  for (const title of ["New Year", "happy new year 2027", "नया साल", "नए साल की शाम"]) assert.equal(isNewYear(title), true);
  for (const title of ["Family time", "Dadi's birthday", "नया घर", "", undefined]) assert.equal(isNewYear(title), false);
});

test("standard titles follow the language and custom titles stay as written", () => {
  assert.equal(broadcastTitle("परिवार का समय"), "Family time");
  assert.equal(broadcastTitle("नया साल", true), "Happy New Year");
  assert.equal(broadcastTitle("Dadi's birthday"), "Dadi's birthday");
});
