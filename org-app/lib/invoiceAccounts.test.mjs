import { test } from "node:test";
import assert from "node:assert/strict";
import { accountName } from "./invoiceAccounts.ts";

test("the name NEXUS gives to the account comes before the standard one", () => {
  assert.equal(accountName("628.01"), "CH.CU ALTE SERVICII EXECUTATE DE TERTI");
  assert.equal(accountName("626"), "CH.POSTALE SI TAXE DE TELECOMUNICATII");
  assert.equal(accountName("371.01"), "MARFURI CU RIDICATA");
});

test("a sub-account without its own name takes its parent's", () => {
  assert.equal(accountName("628.02"), "Alte cheltuieli cu serviciile executate de terți");
  assert.equal(accountName("473.01"), "Decontări din operațiuni în curs de clarificare");
  assert.equal(accountName("624"), "Cheltuieli cu transportul de bunuri și personal");
  assert.equal(accountName("6123"), "Cheltuieli cu chiriile");
  assert.equal(accountName("618.01"), "Cheltuieli de consultanță");
});

test("NEXUS's name for one sub-account is not lent to its neighbours", () => {
  assert.equal(accountName("214.02"), "Mobilier, aparatură birotică, echipamente de protecție și alte active corporale");
  assert.equal(accountName("371.02"), "");
});

test("no name is made up", () => {
  for (const a of ["371", "371.02", "612", "62", "", ".", "constructor"]) assert.equal(accountName(a), "", a);
});

test("spaces in the number do not matter", () => {
  assert.equal(accountName("628 .01"), accountName("628.01"));
});
