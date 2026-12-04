// A failed processing stays in sight: a banner pinned with the sub-tabs (Mluvčí, Přepis, Zápis), also after the page
// is opened again, with what to do when a cloud service refused its key; it goes with Skrýt or a run that succeeds.
// (2026-11-02: the ElevenLabs 401 was only in the status line, gone with the next message.)
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { BOARD_NEW, BOARD_OLD, openPage, server, waitFor } from "./page.mjs";

const OUT = process.env.RECORDINGZ_TEST_OUT;
const failNext = (stem, text) =>
  writeFileSync(join(OUT, stem.slice(0, 4), stem.slice(5, 7), stem, `${stem}.fail-next`), text, "utf8");
const REFUSED = 'error: ElevenLabs 401: {"detail":{"type":"authentication_error","code":"unauthorized","message":"Invalid API key"}}';

async function processNow(p) {
  const go = await waitFor(() => p.doc.querySelector("#main .procPanel button.primary-btn"), "the processing offer");
  go.click(); go.click();  // it asks first
}

test("a failed processing: a banner on every tab, kept after reopening, with the key hint; Skrýt removes it", async t => {
  failNext(BOARD_NEW, REFUSED);
  const p = await openPage(t, BOARD_NEW);
  await processNow(p);
  const banner = await waitFor(() => p.doc.getElementById("failBanner"), "the failure banner");
  assert.ok(p.$("subtabs").contains(banner), "pinned with the sub-tabs, not inside one tab");
  assert.match(banner.querySelector(".state").textContent, /⚠ zpracování selhalo/);
  assert.match(banner.querySelector(".hint").textContent, /ElevenLabs odmítl klíč API.*Nastavení → Klíče API/);
  assert.match(banner.querySelector(".why").textContent, /^ElevenLabs 401: .*Invalid API key/, "the service's words, without 'error:'");
  assert.ok([...banner.querySelectorAll("button")].some(b => b.textContent === "Otevřít Nastavení"));
  for (const tab of ["transcript", "summary", "speakers"]) {
    const b = p.doc.querySelector(`#subtabs [data-sub="${tab}"]`);
    if (b) b.click();
    assert.ok(p.doc.getElementById("failBanner"), `still there on ${tab}`);
  }

  const again = await openPage(t, BOARD_NEW);  // the window or the server restarted
  const kept = await waitFor(() => again.doc.getElementById("failBanner"), "the banner after reopening");
  [...kept.querySelectorAll("button")].find(b => b.textContent === "Skrýt").click();
  await waitFor(() => !again.doc.getElementById("failBanner"), "the banner hidden");
  assert.equal((await server(`/api/recordings/${BOARD_NEW}`)).failure, null, "hidden for good");
});

test("a run that succeeds clears the failure; a failure without a known cause has no hint", async t => {
  failNext(BOARD_NEW, "error: disk full");
  const p = await openPage(t, BOARD_NEW);
  await processNow(p);
  const banner = await waitFor(() => p.doc.getElementById("failBanner"), "the failure banner");
  assert.ok(!banner.querySelector(".hint") && !/Otevřít Nastavení/.test(banner.textContent), "no advice to guess");
  const retry = [...banner.querySelectorAll("button")].find(b => b.textContent === "Zkusit znovu");
  assert.ok(retry, "a failed processing can be run again from the banner");
  retry.click();
  await waitFor(() => p.$("status").textContent.startsWith("hotovo"), "the second run done");
  assert.ok(!p.doc.getElementById("failBanner"), "gone once processed");
  assert.equal((await server(`/api/recordings/${BOARD_NEW}`)).failure, null);
});

test("only the minutes failed (no credit): the hint says so and Přegenerovat zápis… picks another model", async t => {
  const dir = join(OUT, BOARD_OLD.slice(0, 4), BOARD_OLD.slice(5, 7), BOARD_OLD);
  writeFileSync(join(dir, `${BOARD_OLD}.failed.json`), JSON.stringify({ job: "process", at: "2026-12-03T13:36:00",
    text: "část se nepodařila – zápis se nepodařil: Error code: 400 - Your credit balance is too low to access the Anthropic API." }), "utf8");
  const p = await openPage(t, BOARD_OLD);
  const banner = await waitFor(() => p.doc.getElementById("failBanner"), "the failure banner");
  assert.match(banner.querySelector(".hint").textContent, /Anthropic nemá na účtu kredit/);
  const buttons = [...banner.querySelectorAll("button")].map(b => b.textContent);
  assert.ok(!buttons.includes("Zkusit znovu") && !buttons.includes("Otevřít Nastavení"), "not the whole processing, not the key");
  [...banner.querySelectorAll("button")].find(b => b.textContent === "Přegenerovat zápis…").click();
  await waitFor(() => p.$("minutesPick"), "the model chooser");
  p.$("minutesPick").remove();
  [...banner.querySelectorAll("button")].find(b => b.textContent === "Skrýt").click();
  await waitFor(() => !p.doc.getElementById("failBanner"), "the banner hidden");
});
