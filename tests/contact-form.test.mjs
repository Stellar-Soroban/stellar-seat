// Regression check for the contact form: the copy must not contain the
// `&quote;` typo, the submit button must be disabled by the pending flag, and
// the <form> must be the only submit path (type="submit" button, no click
// handler), so Enter in an input submits once and a click cannot double-submit.
// Dependency-free: it inspects the page source; it does not render the form.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const source = readFileSync(
  new URL("../src/app/contact/page.tsx", import.meta.url),
  "utf8",
);

// The submit <Button ...> element, from its opening tag to its closing tag.
const buttonMatch = source.match(/<Button\b[\s\S]*?<\/Button>/);
const button = buttonMatch ? buttonMatch[0] : "";

test("contact page copy has no &quote; entity typo", () => {
  assert.ok(
    !source.includes("&quote;"),
    "contact page must not contain the &quote; entity typo",
  );
});

test("submit button is disabled by the pending flag", () => {
  assert.ok(button, "submit <Button> must exist");
  assert.ok(
    /disabled=\{sendForm\.isPending\}/.test(button),
    "submit button must be disabled with sendForm.isPending",
  );
});

test("submit button is type=submit with no click handler", () => {
  assert.ok(button, "submit <Button> must exist");
  assert.ok(
    /type="submit"/.test(button),
    "submit button must have type=\"submit\"",
  );
  assert.ok(
    !/onClick=/.test(button),
    "submit button must not have an onClick handler (would double-submit with Enter)",
  );
});

test("form submits through its own onSubmit exactly once", () => {
  assert.ok(
    /<form[^>]*onSubmit=\{handleSubmit\(onSubmit\)\}/.test(source),
    "<form> must submit through onSubmit={handleSubmit(onSubmit)}",
  );
  const occurrences = source.split("handleSubmit(onSubmit)").length - 1;
  assert.equal(
    occurrences,
    1,
    "handleSubmit(onSubmit) must appear exactly once in the page",
  );
});
