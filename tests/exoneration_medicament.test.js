// tests/exoneration_medicament.test.js — le % max d'exonération d'un médicament ne se règle qu'avec catalogue_gerer, entre 0 et 100 (Esdras, 08/12).
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const src = fs.readFileSync(path.join(__dirname, '..', 'routes', 'catalogue.js'), 'utf8');
const debut = src.indexOf("app.patch('/api/catalog/:type/champs'");
const bloc = src.slice(debut, src.indexOf('\napp.', debut + 10));

test("PATCH /api/catalog/:type/champs : exonerationMax exige catalogue_gerer, des médicaments, et 0 à 100 — avant l'écriture", () => {
  const garde = bloc.indexOf("hasOwnProperty.call(m.champs, 'exonerationMax')");
  const ecriture = bloc.indexOf("supabase.rpc('definir_champs_catalogue_lot'");
  assert.ok(garde > 0 && ecriture > garde, "le contrôle est placé avant l'écriture");
  assert.match(bloc, /type !== 'medicaments'[\s\S]{0,120}400/);
  assert.match(bloc, /!\(await aPermission\(req\.user\.id, 'catalogue_gerer'\)\)[\s\S]{0,200}403/);
  assert.match(bloc, />= 0 && Number\(m\.champs\.exonerationMax\) <= 100/);
});
