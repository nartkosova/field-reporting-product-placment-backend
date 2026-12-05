import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { joinPhotoCategories, parsePhotoCategories } from "./photoCategories";

describe("parsePhotoCategories", () => {
  it("reads a JSON list of categories", () => {
    assert.deepEqual(parsePhotoCategories('["Supa","Vegeta"]', "Supa, Vegeta"), [
      "Supa",
      "Vegeta",
    ]);
  });

  it("reads a repeated form field", () => {
    assert.deepEqual(parsePhotoCategories(["Supa", "Vegeta"], undefined), ["Supa", "Vegeta"]);
  });

  it("falls back to the single category older clients send", () => {
    assert.deepEqual(parsePhotoCategories(undefined, "Supa"), ["Supa"]);
    assert.deepEqual(parsePhotoCategories("", "Supa"), ["Supa"]);
  });

  it("drops blanks and duplicates", () => {
    assert.deepEqual(parsePhotoCategories('["Supa"," ","Supa"]', undefined), ["Supa"]);
    assert.deepEqual(parsePhotoCategories(undefined, undefined), []);
  });
});

describe("joinPhotoCategories", () => {
  it("joins categories for display", () => {
    assert.equal(joinPhotoCategories(["Supa", "Vegeta"]), "Supa, Vegeta");
  });
});
