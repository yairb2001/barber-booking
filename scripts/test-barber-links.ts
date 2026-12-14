// npx tsx scripts/test-barber-links.ts — the pure logic behind /r/<code> and the links card.
import assert from "node:assert/strict";
import { cleanCode, cleanSlug, slugOfCode, isBot, linkRows, refOfAttribution, staffPixelOf } from "../src/lib/barber-links";

assert.equal(cleanCode(" TikTok Ad #2 "), "tiktok-ad-2");
assert.equal(cleanCode("סטורי"), "");
assert.equal(cleanSlug("Yair H"), "yairh");
assert.equal(slugOfCode("liam-story"), "liam");
assert.equal(slugOfCode("LIAM"), "liam");
assert.equal(slugOfCode("liam--x"), null);
assert.equal(slugOfCode("../admin"), null);
assert.equal(slugOfCode("a".repeat(61)), null);
assert.equal(isBot("WhatsApp/2.23.20.0 A"), true);
assert.equal(isBot("facebookexternalhit/1.1"), true);
assert.equal(isBot(null), true);
assert.equal(isBot("Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148 Instagram 350.0"), false);

// "yair" must not swallow "yairh"; the bare link always comes first, even with zeros.
const rows = linkRows("yair", ["yair", "yairh", "yair-story", "yair-story", "YAIR-tiktok"], ["yair-story", "yairh-story", "liam"]);
assert.deepEqual(rows, [
  { code: "yair", visits: 1, bookings: 0 },
  { code: "yair-story", visits: 2, bookings: 1 },
  { code: "yair-tiktok", visits: 1, bookings: 0 },
]);
assert.deepEqual(linkRows("oriya", [], []), [{ code: "oriya", visits: 0, bookings: 0 }]);

assert.equal(refOfAttribution('{"ref":"liam-story","ts":1}'), "liam-story");
assert.equal(refOfAttribution('{"source":"meta"}'), null);
assert.equal(refOfAttribution("not json"), null);
console.log("barber-links: all passed");
assert.equal(staffPixelOf('{"metaPixelId":"1234567890123456"}'), "1234567890123456");
assert.equal(staffPixelOf('{"metaPixelId":"12\');alert(1)//"}'), null);
assert.equal(staffPixelOf(null), null);
console.log("staffPixelOf: passed");
