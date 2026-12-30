import assert from "node:assert/strict";
import test from "node:test";
import { avatarInitial } from "../src/features/profile/avatar-initial.ts";

test("an avatar shows a complete first emoji including modifiers and joined sequences", () => {
  for (const emoji of ["📸", "👩🏽‍🎨", "🇳🇿", "🌈"]) {
    assert.equal(avatarInitial(emoji + " Studio"), emoji);
  }
});

test("initials retain accents and fall back to the creator handle", () => {
  assert.equal(avatarInitial("Élodie"), "É");
  assert.equal(avatarInitial("  e\u0301lodie"), "É");
  assert.equal(avatarInitial("n\u0303ora"), "Ñ");
  assert.equal(avatarInitial("  ", "mira"), "M");
  assert.equal(avatarInitial(""), "");
});

test("the older browser fallback keeps surrogate pairs and precomposed accents", async () => {
  const segmenter = Intl.Segmenter;
  try {
    Intl.Segmenter = undefined;
    const { avatarInitial } = await import("../src/features/profile/avatar-initial.ts?legacy");
    assert.equal(avatarInitial("📸 Lila"), "📸");
    assert.equal(avatarInitial("e\u0301lodie"), "É");
  } finally {
    Intl.Segmenter = segmenter;
  }
});
